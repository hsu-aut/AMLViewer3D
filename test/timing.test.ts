import { HOLD_MS, Timeline, parseTiming, type Timed } from '../src/scene/timing';

// The timing rules joints and free parts share (smooth motion, free parts): a start and a
// duration, the same text written again, late join, a run queued behind another, the hold.

interface R extends Timed { from: number }

describe('timing', () => {
  it('reads a start and a duration; no start is now', () => {
    expect(parseTiming('', '1000', 5)).toEqual({ start: 5, end: 1005 });
    expect(parseTiming(undefined, '0', 5)).toEqual({ start: 5, end: 5 });
    expect(parseTiming(' 100 ', '50', 5)).toEqual({ start: 100, end: 150 });
  });

  it('a negative duration, or a start or duration that is no number, does not read', () => {
    expect(parseTiming('100', '-1', 5)).toBeNull();
    expect(parseTiming('x', '10', 5)).toBeNull();
    expect(parseTiming('100', '', 5)).toBeNull();
    expect(parseTiming('100', '1,5', 5)).toBeNull();
  });

  it('the same text again, or an empty one, is not fresh', () => {
    const t = new Timeline<string, R>((_, r) => r);
    expect(t.fresh('m', '')).toBe(false);
    expect(t.fresh('m', 'a')).toBe(true);
    expect(t.fresh('m', 'a')).toBe(false);
    expect(t.fresh('m', 'b')).toBe(true);
    expect(t.fresh('other', 'a')).toBe(true);
  });

  it('at load a run already over is dropped', () => {
    const t = new Timeline<string, R>((_, r) => r);
    expect(t.announce('j', { from: 0, start: 0, end: 1000 }, 2000, true)).toBe(false);
    expect(t.runs.size).toBe(0);
    expect(t.held('j', 2000)).toBe(false);
  });

  it('a run begins now, from where begin says', () => {
    const t = new Timeline<string, R>((_, r, at) => ({ ...r, from: at }));
    expect(t.announce('j', { from: -1, start: 0, end: 1000 }, 300, false)).toBe(true);
    expect(t.runs.get('j')).toEqual({ from: 300, start: 0, end: 1000 });
  });

  it('a run announced while another runs and starting later waits and begins at its start', () => {
    const begun: number[] = [];
    const t = new Timeline<string, R>((_, r, at) => { begun.push(at); return { ...r, from: at }; });
    t.announce('j', { from: 0, start: 0, end: 1000 }, 0, false);
    t.announce('j', { from: 0, start: 1000, end: 2000 }, 500, false);
    expect(t.runs.get('j')!.start).toBe(0);
    t.promote(900);
    expect(t.runs.get('j')!.start).toBe(0);
    t.promote(1100);
    expect(t.runs.get('j')).toEqual({ from: 1000, start: 1000, end: 2000 });
    expect(begun).toEqual([0, 1000]);
  });

  it('plain values are held until HOLD_MS after the end', () => {
    const t = new Timeline<string, R>((_, r) => r);
    t.announce('j', { from: 0, start: 0, end: 1000 }, 0, false);
    expect(t.held('j', 500)).toBe(true);
    expect(t.held('j', 1000 + HOLD_MS - 1)).toBe(true);
    expect(t.held('j', 1000 + HOLD_MS + 1)).toBe(false);
    expect(HOLD_MS).toBe(1500);
  });

  it('stop drops the run, the queued run and the hold', () => {
    const t = new Timeline<string, R>((_, r) => r);
    t.announce('j', { from: 0, start: 0, end: 1000 }, 0, false);
    t.announce('j', { from: 0, start: 1000, end: 2000 }, 500, false);
    t.stop('j');
    t.promote(1500);
    expect(t.runs.size).toBe(0);
    expect(t.held('j', 500)).toBe(false);
  });
});
