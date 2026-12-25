import {
  DAS_DELAY_MS, DAS_REPEAT_MS, FAST_DAS_DELAY_MS, FAST_DAS_REPEAT_MS, fastFeel,
  FAST_HELD_CARRY_MS, FAST_SOFT_DROP_CARRY_MS, SOFT_DROP_CARRY_MS,
} from '../config';
import { StepInput } from '../core/game';
import { isTyping } from '../ui/chat';

export type Action = 'left' | 'right' | 'softDrop' | 'rotateCW' | 'rotateCCW';

/** Action → KeyboardEvent.code values. Rebindable later. */
export type Bindings = Record<Action, string[]>;

export const DEFAULT_BINDINGS: Bindings = {
  left: ['ArrowLeft'],
  right: ['ArrowRight'],
  softDrop: ['ArrowDown', 'Space'],
  rotateCW: ['ArrowUp', 'KeyX'],
  rotateCCW: ['KeyZ'],
};

/** Auto-repeat timings for a fall speed: NES values at normal speeds, quicker as the capsules fall faster. */
export function dasTimings(fallIntervalMs?: number): { delay: number; repeat: number } {
  if (fallIntervalMs === undefined) return { delay: DAS_DELAY_MS, repeat: DAS_REPEAT_MS };
  const f = fastFeel(fallIntervalMs);
  return {
    delay: DAS_DELAY_MS + (FAST_DAS_DELAY_MS - DAS_DELAY_MS) * f,
    repeat: DAS_REPEAT_MS + (FAST_DAS_REPEAT_MS - DAS_REPEAT_MS) * f,
  };
}

/** How long down held into a new capsule waits before dropping it: shorter as the capsules fall faster. */
export function softDropCarryMs(fallIntervalMs?: number): number {
  if (fallIntervalMs === undefined) return SOFT_DROP_CARRY_MS;
  return SOFT_DROP_CARRY_MS + (FAST_SOFT_DROP_CARRY_MS - SOFT_DROP_CARRY_MS) * fastFeel(fallIntervalMs);
}

/**
 * How long left/right held into a new capsule waits before moving it. The usual auto-repeat
 * delay at normal speeds; shrinks faster than that as the fall speeds up (square root of
 * fastFeel), so it's already clearly shorter at the start of Speed Hi.
 */
export function heldCarryMs(fallIntervalMs?: number): number {
  if (fallIntervalMs === undefined) return DAS_DELAY_MS;
  return DAS_DELAY_MS + (FAST_HELD_CARRY_MS - DAS_DELAY_MS) * Math.sqrt(fastFeel(fallIntervalMs));
}

/**
 * Turns key events into per-step game input, with DAS for sideways movement:
 * one move on press, then auto-repeat (see dasTimings).
 */
export class KeyboardInput {
  private readonly held = new Set<Action>();
  private readonly pressed = new Set<Action>(); // pressed since last poll (catches very short taps)
  private readonly codeToAction = new Map<string, Action>();
  private horizontal: 'left' | 'right' | null = null;
  private dasTimer = 0;
  private repeating = false;
  private freshPress = false;
  /** The held direction was carried over into a new capsule: its first move waits heldCarryMs. */
  private carried = false;
  /**
   * Keys held over from the previous capsule (soft drop): ignored until pressed again, or
   * until it has been held for softDropCarryMs.
   */
  private readonly blocked = new Set<Action>();
  private carryHeld = 0;
  /** While false, keys pass through untouched (so Space still works on menu buttons). */
  enabled = false;
  /** Touch controls: one-column moves waiting their turn (a quick drag can ask for several at once). */
  private nudges: ('left' | 'right')[] = [];
  /** Touch controls: the finger keeps pushing this way (like holding a key, but no auto-repeat). */
  private touchHold: 'left' | 'right' | null = null;

  constructor(bindings: Bindings = DEFAULT_BINDINGS) {
    for (const [action, codes] of Object.entries(bindings) as [Action, string[]][]) {
      for (const code of codes) this.codeToAction.set(code, action);
    }
  }

  attach(target: Window = window): () => void {
    const down = (e: KeyboardEvent) => this.onKeyDown(e);
    const up = (e: KeyboardEvent) => this.onKeyUp(e);
    const blur = () => this.reset();
    target.addEventListener('keydown', down);
    target.addEventListener('keyup', up);
    target.addEventListener('blur', blur);
    return () => {
      target.removeEventListener('keydown', down);
      target.removeEventListener('keyup', up);
      target.removeEventListener('blur', blur);
    };
  }

  reset(): void {
    this.held.clear();
    this.pressed.clear();
    this.horizontal = null;
    this.repeating = false;
    this.freshPress = false;
    this.blocked.clear();
    this.nudges = [];
    this.touchHold = null;
  }

  /** Touch: move one column (one per step, in order). */
  nudge(dir: 'left' | 'right'): void {
    if (this.enabled && this.nudges.length < 8) this.nudges.push(dir);
  }

  /** Touch: keep pushing that way (so a blocked capsule slides in when a gap lines up), or stop. */
  setTouchHold(dir: 'left' | 'right' | null): void {
    this.touchHold = dir;
  }

  /**
   * Call when a new capsule spawns. A held soft drop waits softDropCarryMs (or a fresh press);
   * a held left/right restarts its auto-repeat: no instant move, a pause (heldCarryMs), then
   * auto-repeat as usual.
   */
  onNewCapsule(): void {
    if (this.held.has('softDrop')) {
      this.blocked.add('softDrop');
      this.carryHeld = 0;
    }
    if (this.horizontal && this.held.has(this.horizontal)) {
      this.freshPress = false;
      this.repeating = false;
      this.dasTimer = 0;
      this.carried = true;
    }
  }

  /** Call once per simulation step. Pass the board's fall interval so auto-repeat speeds up with it. */
  poll(dt: number, fallIntervalMs?: number): StepInput {
    const das = dasTimings(fallIntervalMs);
    if (this.blocked.has('softDrop') && this.held.has('softDrop')) {
      this.carryHeld += dt;
      if (this.carryHeld >= softDropCarryMs(fallIntervalMs)) this.blocked.delete('softDrop');
    }
    const out: StepInput = {
      rotateCW: this.pressed.has('rotateCW'),
      rotateCCW: this.pressed.has('rotateCCW'),
      softDrop: !this.blocked.has('softDrop') && (this.held.has('softDrop') || this.pressed.has('softDrop')),
      downHeld: this.held.has('softDrop') || this.pressed.has('softDrop'),
      holdLeft: (this.horizontal === 'left' && this.held.has('left')) || this.touchHold === 'left',
      holdRight: (this.horizontal === 'right' && this.held.has('right')) || this.touchHold === 'right',
    };

    if (this.horizontal) {
      if (this.freshPress) {
        out[this.horizontal] = true;
        this.freshPress = false;
        this.dasTimer = 0;
        this.repeating = false;
        this.carried = false;
      } else if (this.held.has(this.horizontal)) {
        this.dasTimer += dt;
        const delay = this.carried ? heldCarryMs(fallIntervalMs) : das.delay;
        if (!this.repeating && this.dasTimer >= delay) {
          out[this.horizontal] = true;
          this.repeating = true;
          this.carried = false;
          this.dasTimer = 0;
        } else if (this.repeating && this.dasTimer >= das.repeat) {
          out[this.horizontal] = true;
          this.dasTimer -= das.repeat;
        }
      }
      if (!this.held.has(this.horizontal)) {
        // Released: fall back to the other direction if it's still held.
        const other = this.horizontal === 'left' ? 'right' : 'left';
        this.horizontal = this.held.has(other) ? other : null;
        this.dasTimer = 0;
        this.repeating = false;
        this.carried = false;
      }
    }

    if (!out.left && !out.right && this.nudges.length > 0) out[this.nudges.shift()!] = true;
    this.pressed.clear();
    return out;
  }

  /** An action's button went down (keyboard or controller). */
  press(action: Action): void {
    if (!this.enabled) return;
    this.held.add(action);
    this.pressed.add(action);
    this.blocked.delete(action);
    if (action === 'left' || action === 'right') {
      this.horizontal = action;
      this.freshPress = true;
    }
  }

  /** An action's button came up. */
  release(action: Action): void {
    this.held.delete(action);
    this.blocked.delete(action);
  }

  private onKeyDown(e: KeyboardEvent): void {
    const action = this.codeToAction.get(e.code);
    if (!action || !this.enabled || isTyping(e)) return; // typing in the chat box
    e.preventDefault();
    if (!e.repeat) this.press(action);
  }

  private onKeyUp(e: KeyboardEvent): void {
    const action = this.codeToAction.get(e.code);
    if (!action || !this.enabled) return;
    if (isTyping(e)) return this.release(action);
    e.preventDefault(); // also stops Space from "clicking" a focused button on release
    this.release(action);
  }
}
