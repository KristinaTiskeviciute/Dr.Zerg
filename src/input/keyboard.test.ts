import { describe, expect, it } from 'vitest';
import { DAS_DELAY_MS, DAS_REPEAT_MS, FAST_DAS_DELAY_MS, FAST_DAS_REPEAT_MS, MIN_FALL_INTERVAL_MS, SOFT_DROP_CARRY_MS } from '../config';
import { dasTimings, KeyboardInput } from './keyboard';

const STEP = 1000 / 60;

function setup() {
  const target = new EventTarget();
  const kb = new KeyboardInput();
  kb.attach(target as unknown as Window);
  kb.enabled = true;
  const key = (type: 'keydown' | 'keyup', code: string) =>
    target.dispatchEvent(Object.assign(new Event(type), { code, repeat: false }));
  /** Poll for `ms` and count how many right moves came out. */
  const movesOver = (ms: number) => {
    let n = 0;
    for (let t = 0; t < ms; t += STEP) if (kb.poll(STEP).right) n++;
    return n;
  };
  return { kb, key, movesOver };
}

describe('dasTimings', () => {
  it('uses the NES timings at normal speeds and the fast ones at the fastest fall', () => {
    expect(dasTimings(800)).toEqual({ delay: DAS_DELAY_MS, repeat: DAS_REPEAT_MS });
    expect(dasTimings(500)).toEqual({ delay: DAS_DELAY_MS, repeat: DAS_REPEAT_MS });
    expect(dasTimings(MIN_FALL_INTERVAL_MS)).toEqual({ delay: FAST_DAS_DELAY_MS, repeat: FAST_DAS_REPEAT_MS });
    const mid = dasTimings(300);
    expect(mid.delay).toBeLessThan(DAS_DELAY_MS);
    expect(mid.delay).toBeGreaterThan(FAST_DAS_DELAY_MS);
  });

  it('a held direction auto-repeats sooner when the capsules fall fast', () => {
    const kb = new KeyboardInput();
    kb.enabled = true;
    kb.press('right');
    let n = 0;
    for (let t = 0; t < 180; t += STEP) if (kb.poll(STEP, MIN_FALL_INTERVAL_MS).right) n++;
    expect(n).toBe(2); // the press, then the first repeat at 150 ms (slow speeds: not until 267 ms)
  });
});

describe('KeyboardInput', () => {
  it('moves once on press, then auto-repeats after the DAS delay', () => {
    const { key, movesOver } = setup();
    key('keydown', 'ArrowRight');
    expect(movesOver(DAS_DELAY_MS - 20)).toBe(1);
    expect(movesOver(300)).toBeGreaterThan(2);
  });

  it('a direction held into a new capsule restarts its auto-repeat (no instant move)', () => {
    const { kb, key, movesOver } = setup();
    key('keydown', 'ArrowRight');
    movesOver(500); // fully auto-repeating
    kb.onNewCapsule();
    expect(movesOver(DAS_DELAY_MS - 20)).toBe(0);
    expect(movesOver(300)).toBeGreaterThan(2);
  });

  it('a fresh press right after the spawn moves at once', () => {
    const { kb, key, movesOver } = setup();
    key('keydown', 'ArrowRight');
    movesOver(500);
    kb.onNewCapsule();
    key('keyup', 'ArrowRight');
    key('keydown', 'ArrowRight');
    expect(movesOver(STEP)).toBe(1);
  });

  it('soft drop held into a new capsule waits, then drops; a fresh press drops at once', () => {
    const { kb, key } = setup();
    key('keydown', 'ArrowDown');
    expect(kb.poll(STEP).softDrop).toBe(true);
    kb.onNewCapsule();
    expect(kb.poll(STEP).softDrop).toBe(false);
    key('keyup', 'ArrowDown');
    key('keydown', 'ArrowDown');
    expect(kb.poll(STEP).softDrop).toBe(true);
  });

  it('soft drop still held after the carry pause starts dropping the new capsule', () => {
    const { kb, key } = setup();
    key('keydown', 'ArrowDown');
    kb.poll(STEP);
    kb.onNewCapsule();
    let t = 0;
    for (; t < SOFT_DROP_CARRY_MS - 20; t += STEP) expect(kb.poll(STEP).softDrop).toBe(false);
    for (; t < SOFT_DROP_CARRY_MS + 20; t += STEP) kb.poll(STEP);
    expect(kb.poll(STEP).softDrop).toBe(true);
  });

  it('letting go of down during the carry pause cancels it', () => {
    const { kb, key } = setup();
    key('keydown', 'ArrowDown');
    kb.poll(STEP);
    kb.onNewCapsule();
    kb.poll(STEP);
    key('keyup', 'ArrowDown');
    for (let t = 0; t < SOFT_DROP_CARRY_MS + 50; t += STEP) expect(kb.poll(STEP).softDrop).toBe(false);
  });

  it('keys pressed after the spawn are not blocked', () => {
    const { kb, key, movesOver } = setup();
    kb.onNewCapsule();
    key('keydown', 'ArrowRight');
    expect(movesOver(STEP)).toBe(1);
  });
});

describe('touch input (via KeyboardInput)', () => {
  it('queued one-column moves come out one per step, in order', () => {
    const kb = new KeyboardInput();
    kb.enabled = true;
    kb.nudge('right'); kb.nudge('right'); kb.nudge('left');
    const moves = [1, 2, 3, 4].map(() => { const s = kb.poll(16); return s.left ? 'L' : s.right ? 'R' : '-'; });
    expect(moves).toEqual(['R', 'R', 'L', '-']);
  });

  it('a touch push holds that way without auto-repeating', () => {
    const kb = new KeyboardInput();
    kb.enabled = true;
    kb.setTouchHold('left');
    let moves = 0;
    for (let i = 0; i < 60; i++) {
      const s = kb.poll(16);
      expect(s.holdLeft).toBe(true);
      if (s.left) moves++;
    }
    expect(moves).toBe(0);
    kb.setTouchHold(null);
    expect(kb.poll(16).holdLeft).toBe(false);
  });
});
