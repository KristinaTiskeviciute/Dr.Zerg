import { BOARD_COLS, CpuSkill, MAX_GARBAGE_PER_ATTACK, MIN_CLEARS_FOR_GARBAGE } from '../config';
import { Board } from './board';
import { Capsule, capsuleHalves } from './capsule';
import { Game, StepInput } from './game';
import { Rng } from './rng';
import { Color } from './types';

/** A spot the current capsule can end up in, and the orientation/column to steer it to. */
export interface Placement {
  orientation: Capsule['orientation'];
  col: number;
  final: Capsule;
  score: number;
  /** Garbage pieces locking here would send right away. */
  sends: number;
}

/** How many of the best first moves get a look-ahead with the next capsule. */
const LOOKAHEAD_CANDIDATES = 8;
/** Extra value per garbage piece a move would send (chains / multi-line clears). */
const ATTACK_BONUS = 120;
/** How many of the best moves get checked for leaving a chain set up. */
const CHAIN_CANDIDATES = 40;
/** Value per extra line of a chain that's ready to go (scaled by skill.chainBuilding). Kept below cashing in. */
const CHAIN_SETUP_BONUS = 60;
/** When an attack is overdue, attack and setup values are multiplied by up to 1 + this. */
const URGENCY_BOOST = 4;
/** Capsule pieces this close to the top put the CPU in panic mode: survive first, no chain building. */
const PANIC_ROWS = 6;
const PANIC_HEIGHT_WEIGHT = 5;
/** Most time per game step (per CPU) spent working ahead on a decision while it thinks. */
const THINK_SLICE_MS = 3;

function spawnCapsule(colors: readonly [Color, Color]): Capsule {
  return { row: 0, col: Math.floor(BOARD_COLS / 2) - 1, orientation: 0, colors };
}

export type Move = 'left' | 'right' | 'cw' | 'ccw' | 'down';

const stateKey = (c: Capsule) => `${c.row},${c.col},${c.orientation}`;

/**
 * Same cells + colors = same result (e.g. a red-red capsule turned 180°). A number, not a
 * string: the search computes this for every state it visits.
 */
function resultKey(c: Capsule): number {
  return resultKeyAt(c.row, c.col, c.orientation, c.colors);
}

/** resultKey from row/col/orientation (halves placed as capsuleHalves places them). */
function resultKeyAt(row: number, col: number, o: number, colors: readonly [Color, Color]): number {
  // Half a, then half b: orientation 0 a=here b=right, 1 a=above b=here, 2 a=right b=here, 3 a=here b=above.
  const ar = o === 1 ? row - 1 : row, ac = o === 2 ? col + 1 : col;
  const br = o === 3 ? row - 1 : row, bc = o === 0 ? col + 1 : col;
  const ka = ((ar + 2) * 64 + ac) * 4 + colors[0];
  const kb = ((br + 2) * 64 + bc) * 4 + colors[1];
  return ka < kb ? ka * 1e5 + kb : kb * 1e5 + ka;
}

/** Does a capsule fit here? Same as fits() in capsule.ts, without building objects. */
function fitsAt(board: Board, row: number, col: number, o: number): boolean {
  if (!board.isFree(row, col)) return false;
  return o % 2 === 0 ? board.isFree(row, col + 1) : board.isFree(row - 1, col);
}

/**
 * Breadth-first search over every way the capsule can move (down, sideways and rotating
 * at any height), so tucks and slide-unders are found too. Calls `visit` for each state
 * (row, col, orientation); stop early by returning true.
 *
 * Moves are tried in this order: left, right, cw, ccw, down. Sideways moves and rotations
 * come before 'down', so among equally short paths the search prefers lining up high and
 * dropping, and only tucks in late when it has to. Rotating works like tryRotate: if the
 * turned capsule doesn't fit, it tries one column to the left (wall kick).
 */
function explore(
  board: Board, start: Capsule,
  visit: (row: number, col: number, o: number, path: () => Move[]) => boolean | void,
): void {
  // States are numbered by row/col/orientation (rows and cols from -2: a capsule can poke one
  // row above the bottle). Plain numbers and arrays, no objects: this search runs a dozen
  // times per CPU decision and again on every step the capsule moves.
  const width = board.cols + 4;
  const id = (row: number, col: number, o: number) => ((row + 2) * width + col + 2) * 4 + o;
  const from = new Int32Array((board.rows + 4) * width * 4).fill(UNSEEN);
  const via: Move[] = [];
  const pathTo = (k: number) => {
    const moves: Move[] = [];
    for (let p = k; from[p] !== START; p = from[p]) moves.push(via[p]);
    return moves.reverse();
  };
  const queue: number[] = [id(start.row, start.col, start.orientation)];
  from[queue[0]] = START;
  let k = 0;
  /** Queue the state if the capsule fits there; true if it fits (seen before or not). */
  const reach = (row: number, col: number, o: number, move: Move) => {
    if (!fitsAt(board, row, col, o)) return false;
    const nk = id(row, col, o);
    if (from[nk] === UNSEEN) {
      from[nk] = k;
      via[nk] = move;
      queue.push(nk);
    }
    return true;
  };
  for (let i = 0; i < queue.length; i++) {
    k = queue[i];
    const o = k & 3;
    const cell = k >> 2;
    const col = (cell % width) - 2;
    const row = Math.floor(cell / width) - 2;
    const here = k;
    if (visit(row, col, o, () => pathTo(here))) return;
    reach(row, col - 1, o, 'left');
    reach(row, col + 1, o, 'right');
    const cw = (o + 1) & 3;
    if (!reach(row, col, cw, 'cw')) reach(row, col - 1, cw, 'cw');
    const ccw = (o + 3) & 3;
    if (!reach(row, col, ccw, 'ccw')) reach(row, col - 1, ccw, 'ccw');
    reach(row + 1, col, o, 'down');
  }
}
const UNSEEN = -2;
const START = -1;

/** Every resting spot the capsule can reach from where it is now. */
export function reachablePlacements(board: Board, start: Capsule): Placement[] {
  const out: Placement[] = [];
  const seen = new Set<number>();
  explore(board, start, (row, col, o) => {
    if (fitsAt(board, row + 1, col, o)) return; // not resting
    const key = resultKeyAt(row, col, o, start.colors);
    if (seen.has(key)) return;
    seen.add(key);
    const final: Capsule = { row, col, orientation: o as Capsule['orientation'], colors: start.colors };
    out.push({ orientation: final.orientation, col, final, score: 0, sends: 0 });
  });
  return out;
}

/** Shortest list of moves from `start` to a resting spot equivalent to `target`, or null if unreachable. */
export function findPath(board: Board, start: Capsule, target: Capsule): Move[] | null {
  const want = resultKey(target);
  let found: Move[] | null = null;
  explore(board, start, (row, col, o, path) => {
    if (resultKeyAt(row, col, o, start.colors) === want && !fitsAt(board, row + 1, col, o)) {
      found = path();
      return true;
    }
  });
  return found;
}

/**
 * What locking a capsule somewhere leads to, kept apart from the CPU's current priorities
 * (`gainOf`/`scoreOf` add those) so it can be worked out early and re-scored exactly later.
 */
interface Result {
  /** Germs cleared and lines, before the bonus for garbage sent. */
  base: number;
  /** Garbage pieces this move sends. */
  sent: number;
  won: boolean;
  /** The parts of evaluateBoard for the board afterwards. */
  outlook: number;
  height: number;
  breaks: number;
}

/** A Result that also keeps the board afterwards (for looking ahead from it). */
interface Played extends Result {
  board: Board;
}

/** Value of what happened right away: germs cleared, lines, garbage sent, winning. */
const gainOf = (r: Result, prio: Priorities) => r.base + r.sent * prio.attack + (r.won ? 1e5 : 0);
/** Same sum, in the same order, as gain + evaluateBoard. */
const scoreOf = (r: Result, prio: Priorities) => gainOf(r, prio) + (r.outlook - r.height * prio.height - r.breaks * 8);

/** What the CPU cares about right now: attacking (rises the longer it goes without) vs. staying alive. */
export interface Priorities {
  attack: number; // per garbage piece sent
  setup: number; // per extra line of a chain left ready to go
  height: number; // multiplier on the tall-stack penalty (raised in panic mode)
}

const CALM: Priorities = { attack: ATTACK_BONUS, setup: 0, height: 1 };

/**
 * Lock `final` on a copy of the board and play out all clears and chains. Null if it tops out,
 * including leaving the cells where the next capsule appears filled (that loses the round too).
 */
function play(board: Board, final: Capsule): Played | null {
  const halves = capsuleHalves(final);
  if (halves.some(h => h.pos.row < 0)) return null;
  const b = board.clone();
  b.placeCapsule(halves[0].pos, halves[0].color, halves[1].pos, halves[1].color);
  const germsBefore = b.germCount();
  let lines = 0;
  for (let m = b.findMatches(); m.length > 0; m = b.findMatches()) {
    lines += m.length;
    b.clear(m.flatMap(x => x.cells));
    while (b.gravityStep());
  }
  const won = b.germCount() === 0;
  if (!won && spawnBlocked(b)) return null;
  const sent = lines >= MIN_CLEARS_FOR_GARBAGE ? Math.min(lines, MAX_GARBAGE_PER_ATTACK) : 0;
  return {
    board: b, base: (germsBefore - b.germCount()) * 150 + lines * 20, sent, won,
    outlook: germOutlook(b), height: heightPenalty(b), breaks: colorBreaks(b),
  };
}

/** How good is it to lock `final` here (one move, no look-ahead)? Higher is better. */
export function scorePlacement(board: Board, final: Capsule, prio: Priorities = CALM): number {
  const r = play(board, final);
  return r ? scoreOf(r, prio) : -1e9;
}

/** Static judgement of a board at rest. */
export function evaluateBoard(b: Board, heightWeight = 1): number {
  return germOutlook(b) - heightPenalty(b) * heightWeight - colorBreaks(b) * 8;
}

/**
 * Panic when capsule pieces are piled within PANIC_ROWS of the top. (Germs don't count:
 * at high levels they start near the top by design.)
 */
export function isPanicking(b: Board): boolean {
  for (let row = 0; row < PANIC_ROWS; row++) {
    for (let col = 0; col < b.cols; col++) if (b.get(row, col)?.kind === 'pill') return true;
  }
  return false;
}

/**
 * How promising the board is for the germs that are left: reward same-colored
 * runs through a germ (closer to 4), punish anything piled on top of it,
 * and count loose capsule halves as junk.
 */
function germOutlook(b: Board): number {
  const RUN_BONUS = [0, 0, 25, 60];
  // A germ hanging over empty space can only be reached by building up under it.
  // That matters most at the end, when the last few germs are all that's left.
  const gapWeight = b.germCount() <= 3 ? 12 : 3;
  let s = 0;
  for (let row = 0; row < b.rows; row++) {
    for (let col = 0; col < b.cols; col++) {
      const cell = b.get(row, col);
      if (!cell) continue;
      if (cell.kind === 'pill') { s -= 3; continue; }

      // Vertical run through this germ, then whatever is piled on top of it.
      let top = row;
      while (b.get(top - 1, col)?.color === cell.color) top--;
      let bottom = row;
      while (b.get(bottom + 1, col)?.color === cell.color) bottom++;
      s += RUN_BONUS[Math.min(3, bottom - top + 1)];
      let blockers = 0;
      for (let r = top - 1; r >= 0 && b.get(r, col); r--) blockers++;
      s -= blockers * 15;
      let gap = 0;
      for (let r = bottom + 1; r < b.rows && !b.get(r, col); r++) gap++;
      s -= gap * gapWeight;

      let left = col;
      while (b.get(row, left - 1)?.color === cell.color) left--;
      let right = col;
      while (b.get(row, right + 1)?.color === cell.color) right++;
      s += RUN_BONUS[Math.min(3, right - left + 1)] / 2;
    }
  }
  return s;
}

/** Places in each column where a color sits on a different color (germ-on-germ doesn't count). */
function colorBreaks(b: Board): number {
  let n = 0;
  for (let col = 0; col < b.cols; col++) {
    for (let row = 0; row < b.rows - 1; row++) {
      const a = b.get(row, col);
      const c = b.get(row + 1, col);
      if (a && c && a.color !== c.color && !(a.kind === 'germ' && c.kind === 'germ')) n++;
    }
  }
  return n;
}

/** The next capsule can't appear: its cells in the top row are taken. */
function spawnBlocked(b: Board): boolean {
  const col = Math.floor(BOARD_COLS / 2) - 1; // as in spawnCapsule
  return b.get(0, col) !== null || b.get(0, col + 1) !== null;
}

/** Tall stacks are risky, and anything near the spawn is deadly. */
function heightPenalty(b: Board): number {
  let p = 0;
  for (let c = 0; c < b.cols; c++) {
    let top = b.rows;
    for (let r = 0; r < b.rows; r++) if (b.get(r, c)) { top = r; break; }
    const h = b.rows - top;
    p += h * h * 0.15;
    // Right under the spawn: keep at least two rows free there. (At level 20 the germs
    // already reach row 3, so the 2000 alone can't tell boards apart.)
    if ((c === 3 || c === 4) && top <= 1) p += 4000;
    else if ((c === 3 || c === 4) && top <= 3) p += 2000;
    else if (top <= 1) p += 300;
  }
  return p;
}

/**
 * Is a chain set up? Tries dropping one capsule half of each color onto each column and
 * returns the most lines any single drop would clear (2+ means a chain is ready to go).
 */
export function chainPotential(board: Board): number {
  // On a settled board (no lines waiting to clear) any new line must run through the dropped
  // half, so drops that don't make a run of 4 with their neighbours can be skipped without
  // copying the board. That's most of them, and this check runs a lot.
  const settled = board.findMatches().length === 0;
  let best = 0;
  for (let col = 0; col < board.cols; col++) {
    let row = board.rows - 1;
    while (row >= 0 && board.get(row, col)) row--;
    if (row < 2) continue; // too close to the top to count on
    for (const color of [Color.Red, Color.Yellow, Color.Blue]) {
      if (settled && !makesRun(board, row, col, color)) continue;
      const b = board.clone();
      b.set(row, col, { kind: 'pill', color, link: 'none' });
      let lines = 0;
      for (let m = b.findMatches(); m.length > 0; m = b.findMatches()) {
        lines += m.length;
        b.clear(m.flatMap(x => x.cells));
        while (b.gravityStep());
      }
      best = Math.max(best, lines);
    }
  }
  return best;
}

/** Would a half of `color` at (row, col) complete a run of 4+ across or down? */
function makesRun(board: Board, row: number, col: number, color: Color): boolean {
  const run = (dr: number, dc: number) => {
    let n = 0;
    for (let r = row + dr, c = col + dc; board.get(r, c)?.color === color; r += dr, c += dc) n++;
    return n;
  };
  return 1 + run(0, -1) + run(0, 1) >= 4 || 1 + run(-1, 0) + run(1, 0) >= 4;
}

/**
 * Pick where to put the current capsule. With `next` known, the best few first
 * moves are re-scored by the best follow-up with the next capsule.
 */
export function choosePlacement(
  board: Board, active: Capsule, rng: Rng, skill: CpuSkill, next?: readonly [Color, Color],
  prio: Priorities = { attack: ATTACK_BONUS, setup: CHAIN_SETUP_BONUS * skill.chainBuilding, height: 1 },
  /** Work already done on this capsule (see CpuController); ignored if the board has changed since. */
  analysis?: Analysis,
): Placement | null {
  const a = analysis?.fits(board, next) ? analysis : new Analysis(board, next);
  const steps = rank(a, active, prio);
  let r = steps.next();
  while (!r.done) r = steps.next();
  const options = r.value;
  if (options.length === 0) return null;
  const pick = rng.next() < skill.mistakeChance
    ? options[1 + rng.int(Math.min(skill.topChoices, options.length - 1))] ?? options[0]
    : options[0];
  return { orientation: pick.orientation, col: pick.col, final: pick.final, score: pick.score, sends: pick.sends };
}

/**
 * Everything one capsule's decision works out about one board, saved as it goes. The CPU fills
 * it in small steps during its think time, so the decision itself is mostly look-ups. Results
 * leave out the CPU's priorities, which can shift a little while it thinks.
 */
export class Analysis {
  private readonly board: Board;
  private readonly signature: string;
  private readonly spots = new Map<string, Placement[]>();
  private readonly played = new Map<number, Played | null>();
  private readonly followUps = new Map<number, (Result | null)[]>();
  private readonly chains = new Map<number, number>();

  constructor(board: Board, readonly next?: readonly [Color, Color]) {
    this.board = board.clone();
    this.signature = boardSignature(board);
  }

  /** Still the same board and next capsule? (They don't change while a capsule falls, but check.) */
  fits(board: Board, next?: readonly [Color, Color]): boolean {
    return next?.[0] === this.next?.[0] && next?.[1] === this.next?.[1] && boardSignature(board) === this.signature;
  }

  placements(start: Capsule): Placement[] {
    return cached(this.spots, stateKey(start), () => reachablePlacements(this.board, start));
  }

  play(final: Capsule): Played | null {
    return cached(this.played, resultKey(final), () => play(this.board, final));
  }

  /** Every spot for the next capsule after locking `final` (which led to `after`). */
  followUpsAfter(final: Capsule, after: Played): (Result | null)[] {
    return cached(this.followUps, resultKey(final), () =>
      reachablePlacements(after.board, spawnCapsule(this.next!)).map(q => {
        const r = play(after.board, q.final);
        return r && { base: r.base, sent: r.sent, won: r.won, outlook: r.outlook, height: r.height, breaks: r.breaks };
      }));
  }

  chainAfter(final: Capsule, after: Played): number {
    return cached(this.chains, resultKey(final), () => chainPotential(after.board));
  }
}

function cached<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  if (map.has(key)) return map.get(key)!;
  const v = make();
  map.set(key, v);
  return v;
}

function boardSignature(b: Board): string {
  let s = '';
  for (const c of b.cells) s += c ? `${c.kind[0]}${c.color}${c.kind === 'pill' ? c.link[0] : ''},` : '.';
  return s;
}

/**
 * Rank every spot the capsule can reach, best first: score each, re-score the best few by
 * the best follow-up with the next capsule, then reward leaving a chain ready. Yields between
 * the expensive pieces so the work can be spread over several steps.
 */
function* rank(a: Analysis, active: Capsule, prio: Priorities) {
  const options = a.placements(active).map(p => {
    const r = a.play(p.final);
    return { ...p, score: r ? scoreOf(r, prio) : -1e9, sends: r?.sent ?? 0, result: r };
  });
  yield;
  options.sort((x, y) => y.score - x.score);

  if (a.next) {
    for (const p of options.slice(0, LOOKAHEAD_CANDIDATES)) {
      const r = p.result;
      if (!r || r.won) continue;
      let best = -1e9;
      for (const q of a.followUpsAfter(p.final, r)) best = Math.max(best, q ? scoreOf(q, prio) : -1e9);
      p.score = gainOf(r, prio) + best;
      yield;
    }
    options.sort((x, y) => y.score - x.score);
  }

  if (prio.setup > 0) {
    for (const p of options.slice(0, CHAIN_CANDIDATES)) {
      const r = p.result;
      if (!r || r.won) continue;
      const lines = a.chainAfter(p.final, r);
      if (lines >= 2) p.score += (lines - 1) * prio.setup;
    }
    options.sort((x, y) => y.score - x.score);
  }
  return options;
}

/**
 * Plays a Game like a person at a keyboard: thinks for a moment, then presses
 * rotate/left/right at its own pace until the capsule is lined up.
 */
export class CpuController {
  private readonly rng: Rng;
  private pieceIndex = -1;
  private target: Capsule | null = null;
  private thinkLeft = 0;
  private actionTimer = 0;
  private giveUp = false;
  /** Path from the capsule state it was planned at (re-planned only when the capsule moves). */
  private path: Move[] | null = null;
  private pathFrom = '';
  /** Time since it last sent garbage; the longer, the harder it goes for chains. */
  private sinceAttack = 0;
  private attackPlanned = false;
  /** Work on the current capsule's decision, done a slice at a time while it thinks. */
  private analysis: Analysis | null = null;
  private thinking: ReturnType<typeof rank> | null = null;

  constructor(private readonly skill: CpuSkill, seed: number) {
    this.rng = new Rng(seed);
  }

  /** 0 right after an attack, rising to 1 when it's overdue (skill.attackEveryS). */
  get urgency(): number {
    return Math.min(1, this.sinceAttack / (this.skill.attackEveryS * 1000));
  }

  private priorities(board: Board): Priorities {
    const boost = 1 + URGENCY_BOOST * this.urgency;
    return isPanicking(board)
      ? { attack: ATTACK_BONUS, setup: 0, height: PANIC_HEIGHT_WEIGHT }
      : { attack: ATTACK_BONUS * boost, setup: CHAIN_SETUP_BONUS * this.skill.chainBuilding * boost, height: 1 };
  }

  /**
   * While it "thinks", do a slice of the decision's work each step and keep the results,
   * so the decision itself is quick. It still decides at the same moment and the same way.
   */
  private thinkAhead(game: Game, c: Capsule, next?: readonly [Color, Color]): void {
    if (!this.analysis) this.analysis = new Analysis(game.board, next);
    if (!this.thinking) this.thinking = rank(this.analysis, c, this.priorities(game.board));
    const until = performance.now() + THINK_SLICE_MS;
    while (performance.now() < until) {
      if (this.thinking.next().done) break;
    }
  }

  poll(game: Game, dt: number): StepInput {
    this.sinceAttack += dt;
    if (game.phase === 'garbage') return { softDrop: this.skill.softDrop };
    const c = game.active;
    if (game.phase !== 'falling' || !c) return {};

    if (game.pieceIndex !== this.pieceIndex) {
      if (this.attackPlanned) this.sinceAttack = 0; // the capsule it aimed at a chain has locked
      this.attackPlanned = false;
      this.pieceIndex = game.pieceIndex;
      this.target = null;
      this.giveUp = false;
      // Reaction time varies a little; sometimes (mostly on Easy) it hesitates and lets the capsule fall a while.
      this.thinkLeft = this.skill.thinkMs * (0.6 + 0.8 * this.rng.next());
      if (this.rng.next() < this.skill.hesitateChance) this.thinkLeft += 500 + 1000 * this.rng.next();
      this.actionTimer = 0;
      this.path = null;
      this.pathFrom = '';
      this.analysis = null;
      this.thinking = null;
    }

    if (!this.target && !this.giveUp) {
      this.thinkLeft -= dt;
      const next = this.skill.lookahead ? game.nextColors : undefined;
      if (this.thinkLeft > 0) {
        this.thinkAhead(game, c, next);
        return {};
      }
      const p = choosePlacement(game.board, c, this.rng, this.skill, next, this.priorities(game.board), this.analysis ?? undefined);
      this.analysis = null;
      this.thinking = null;
      if (p) {
        this.target = p.final;
        this.attackPlanned = p.sends > 0;
      } else this.giveUp = true;
    }
    this.actionTimer -= dt;
    if (this.giveUp || !this.target) return { softDrop: this.skill.softDrop };

    // Re-plan from where the capsule really is (it keeps falling while we press keys).
    if (stateKey(c) !== this.pathFrom) {
      this.path = findPath(game.board, c, this.target);
      this.pathFrom = stateKey(c);
    }
    const path = this.path;
    if (!path) {
      // Fell past the window for that spot: just let it land.
      this.giveUp = true;
      return { softDrop: this.skill.softDrop };
    }
    const nextMove = path.find(m => m !== 'down');
    if (!nextMove) return { softDrop: this.skill.softDrop }; // only falling left
    // A tuck or slide-under later in the path: drop to the right height first. Soft drop moves at
    // most one row per step and we re-plan every step, so it stops in time for the maneuver.
    if (path[0] === 'down') return { softDrop: this.skill.softDrop };
    if (this.actionTimer > 0) return {};
    this.actionTimer = this.skill.moveMs;
    switch (nextMove) {
      case 'left': return { left: true };
      case 'right': return { right: true };
      case 'cw': return { rotateCW: true };
      case 'ccw': return { rotateCCW: true };
    }
  }
}
