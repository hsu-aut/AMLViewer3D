// The timing rules joints (Motion) and free parts (paths) share, so a plant writer learns them
// once (docs/live-values.md):
//  - a run has a start and an end on the wall clock (Unix ms); without a start it starts when
//    its text arrives;
//  - the same text written again is no new run;
//  - at load, a run already over is history and dropped; one still on its way is joined;
//  - a run announced while another runs and starting later waits and begins at its start;
//    anything else begins now (a joint's Motion with `from` that is already over may be played
//    from now, live.ts REPLAY_MS);
//  - plain values are held while a run goes and for HOLD_MS after its end, so a sample taken
//    during the run cannot pull the thing back.

/** Plain values are held this long after a run ends: a sample taken during the run may come late. */
export const HOLD_MS = 1500;

export interface Timed { start: number; end: number }

function number(text: string | undefined): number | null {
  const t = text?.trim() ?? '';
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** A start and a duration (ms) as a run's moments; no start is now. Null when they do not read or the duration is negative. */
export function parseTiming(startText: string | undefined, durationText: string | undefined, now: number): Timed | null {
  const duration = number(durationText);
  const start = startText?.trim() ? number(startText) : now;
  if (duration == null || duration < 0 || start == null) return null;
  return { start, end: start + duration };
}

export class Timeline<K, R extends Timed> {
  /** What is on its way now. */
  readonly runs = new Map<K, R>();
  /** Runs announced to start while another still goes: they take over at their start. */
  private readonly queued = new Map<K, R>();
  private readonly texts = new Map<string, string>();
  private readonly holdUntil = new Map<K, number>();

  /** `begin` fills in where a run starts from, at the moment `at` it begins. */
  constructor(private readonly begin: (k: K, run: R, at: number) => R) {}

  /** False for an empty text or the same text as last time for this id; records it. */
  fresh(id: string, text: string): boolean {
    if (!text || this.texts.get(id) === text) return false;
    this.texts.set(id, text);
    return true;
  }

  /** Takes an announced run. False when it is dropped (at load, already over). */
  announce(k: K, run: R, now: number, atLoad: boolean): boolean {
    if (atLoad && run.end <= now) return false;
    const running = this.runs.get(k);
    if (running && running.end > now && run.start > now) this.queued.set(k, run);
    else {
      this.queued.delete(k);
      this.runs.set(k, this.begin(k, run, now));
    }
    this.holdUntil.set(k, Math.max(this.holdUntil.get(k) ?? -Infinity, run.end + HOLD_MS));
    return true;
  }

  /** True while plain values of `k` are held. */
  held(k: K, now: number): boolean {
    return (this.holdUntil.get(k) ?? -Infinity) > now;
  }

  /** Queued runs whose start has come begin, from where the running one is then. */
  promote(now: number): void {
    for (const [k, run] of this.queued) {
      if (now < run.start) continue;
      this.runs.set(k, this.begin(k, run, run.start));
      this.queued.delete(k);
    }
  }

  /** A queued run of `k`, if any. */
  queuedOf(k: K): R | undefined { return this.queued.get(k); }

  /** Drops the run, the queued run and the hold of `k`. */
  stop(k: K): void {
    this.runs.delete(k);
    this.queued.delete(k);
    this.holdUntil.delete(k);
  }
}
