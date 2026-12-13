// Free parts: elements without joints that the plant places, shows and hides (pallets and
// workpieces of the MPS 500). See "Free parts" in docs/live-values.md.
//
// An element is a free part when it has a child InternalElement `Pose`, `Visible` or `Template`
// with a Value attribute:
//  - Pose `x;y;z;rx;ry;rz`, read exactly as a Frame (metres, degrees about the parent's fixed
//    axes), relative to the parent element; it replaces the element's Frame while it has one;
//  - Visible `true` or `false`; absent or empty is shown;
//  - Template, a node id in the file of the element's explicit COLLADAInterface, shown instead
//    of the node its refURI names; empty is the refURI node;
//  - Motion below Pose, `startMs;durationMs;P0;…;Pn` with P = `x,y,z,rx,ry,rz`: a path run at
//    constant speed by its length, turning evenly along each segment; the timing rules are the
//    joints' ones (timing.ts).
//
// Riding: a seventh field of Pose names a sibling free part, the carrier; the pose is then
// relative to the carrier and the part moves with it, and is hidden with it. A path (always in
// the parent element's frame) that starts after the riding Pose arrived ends the ride (lifting
// off); one that started before it runs, and the ride resumes at its end, as does a riding Pose
// arriving while a path goes (setting down), so the two may arrive in either order.

import * as THREE from 'three';
import type { AmlElement } from '../aml/reader';
import type { Cell, CellElement } from './cell';
import { frameMatrix } from './frame';
import { HOLD_MS, Timeline, parseTiming, type Timed } from './timing';

export interface FreePart {
  entry: CellElement;
  label: string;
  poseId: string | null;
  visibleId: string | null;
  templateId: string | null;
  motionId: string | null;
}

interface Point { p: THREE.Vector3; q: THREE.Quaternion }
interface Path extends Timed { points: Point[]; /** Cumulative length at each point. */ at: number[]; /** False when the text left startMs empty. */ timed: boolean }
interface Pose { point: Point; carrier: string | null }

interface Ride { carrier: State; rel: THREE.Matrix4; /** When its Pose arrived (wall-clock ms). */ since: number }

interface State {
  part: FreePart;
  /** Where the part stands in its parent element now, when it does not ride. */
  point: Point;
  /** Its own Visible; a hidden carrier hides it too. */
  shown: boolean;
  /** Counts template swaps, so a late one does not undo a newer one. */
  ticket: number;
  ride: Ride | null;
  /** A ride that starts when the path going now ends. */
  pendingRide: Ride | null;
}

const ONE = new THREE.Vector3(1, 1, 1);
const matrixOf = (at: Point) => new THREE.Matrix4().compose(at.p, at.q, ONE);

const child = (el: AmlElement, name: string) => el.children.find(c => c.name === name && c.attributes.some(a => a.name === 'Value'));

function numbers(text: string, separator: string, count: number): number[] | null {
  const fields = text.split(separator);
  if (fields.length !== count) return null;
  const values = fields.map(f => (f.trim() ? Number(f) : NaN));
  return values.every(Number.isFinite) ? values : null;
}

/** The two rotations and positions of a path point or pose, as a Frame reads them. */
function point(v: number[], order: 'fixed' | 'moving'): Point {
  const p = new THREE.Vector3(), q = new THREE.Quaternion();
  frameMatrix({ x: v[0], y: v[1], z: v[2], rx: v[3], ry: v[4], rz: v[5] }, order).decompose(p, q, new THREE.Vector3());
  return { p, q };
}

/** True when the object and every object above it are shown. */
export function shownInWorld(object: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}

export class FreeParts {
  readonly parts: FreePart[] = [];
  private readonly states = new Map<FreePart, State>();
  private readonly timeline = new Timeline<State, Path>((_, run) => run);
  private readonly named = new Set<string>();
  private pending: Promise<void>[] = [];
  private readonly order: 'fixed' | 'moving';

  constructor(private readonly cell: Cell, private readonly valueOf: (id: string) => string | null, private readonly problems: string[], now = Date.now()) {
    this.order = cell.frameOrder;
    for (const el of cell.aml.byId.values()) {
      const pose = child(el, 'Pose'), visible = child(el, 'Visible'), template = child(el, 'Template');
      const entry = cell.elements.get(el.id);
      if (!entry || !(pose || visible || template)) continue;
      const part: FreePart = { entry, label: el.name, poseId: pose?.id ?? null, visibleId: visible?.id ?? null, templateId: template?.id ?? null, motionId: (pose && child(pose, 'Motion')?.id) || null };
      this.parts.push(part);
      this.states.set(part, { part, point: { p: entry.group.position.clone(), q: entry.group.quaternion.clone() }, shown: true, ticket: 0, ride: null, pendingRide: null });
    }
    const all = new Set(this.parts.flatMap(p => [p.poseId, p.visibleId, p.templateId].filter((id): id is string => !!id)));
    this.take(all, now, true);
  }

  /** Takes the values whose elements changed. True when something must be drawn again. */
  apply(changedIds: Set<string>, now = Date.now()): boolean {
    return this.take(changedIds, now, false);
  }

  /** Places the parts on their paths at `now`. True when a part was placed. */
  tick(now = Date.now()): boolean {
    this.timeline.promote(now);
    let moved = false;
    for (const [state, path] of this.timeline.runs) {
      if (now < path.start) continue;
      if (state.ride) this.leave(state);                     // lifted off
      this.place(state, this.along(path, now));
      moved = true;
      if (now < path.end) continue;
      this.timeline.runs.delete(state);
      const ride = state.pendingRide;
      const queued = this.timeline.queuedOf(state);
      // The ride begins now, unless a queued path sets the part down later (a lift-off queued
      // behind ends the ride at its own start).
      if (ride && (!queued || !this.setsDown(queued, ride))) {
        state.pendingRide = null;
        if (this.reaches(ride.carrier, state)) this.problem(state.part.poseId!, `${state.part.label}: riding on "${ride.carrier.part.label}" comes back to ${state.part.label}`);
        else state.ride = ride;
      }
    }
    if (moved) this.settle();
    return moved;
  }

  /** Resolves when the template swaps asked for so far are done. */
  async settled(): Promise<void> {
    while (this.pending.length) {
      const now = this.pending;
      this.pending = [];
      await Promise.all(now);
    }
  }

  private take(ids: Set<string>, now: number, atLoad: boolean): boolean {
    let changed = false;
    for (const state of this.states.values()) {
      const p = state.part;
      if (p.templateId && ids.has(p.templateId)) this.swap(state);
      if (p.visibleId && ids.has(p.visibleId)) changed = this.show(state) || changed;
      // The path first: a Pose written at its start is then held.
      if (p.motionId && (ids.has(p.motionId) || atLoad)) this.startPath(state, now, atLoad);
      if (p.poseId && ids.has(p.poseId)) changed = this.pose(state, now) || changed;
    }
    const moved = this.tick(now);
    if (changed) this.settle();
    return changed || moved;
  }

  private pose(state: State, now: number): boolean {
    const text = this.valueOf(state.part.poseId!)?.trim() ?? '';
    if (!text) return false;
    const pose = this.readPose(text);
    if (!pose) return this.problem(state.part.poseId!, `${state.part.label}: Pose "${text}" is not x;y;z;rx;ry;rz`);
    if (pose.carrier) return this.board(state, pose, now);
    if (this.timeline.held(state, now)) return false;
    state.ride = state.pendingRide = null;
    this.place(state, pose.point);
    return true;
  }

  /** A riding Pose: rides at once, or when the path going now ends. Not held. */
  private board(state: State, pose: Pose, now: number): boolean {
    const { label, poseId } = state.part;
    const parent = state.part.entry.el.parent;
    const carrier = [...this.states.values()].find(s => s !== state && s.part.label === pose.carrier && s.part.entry.el.parent === parent);
    if (!carrier) return this.problem(poseId!, `${label}: Pose rides on "${pose.carrier}", which is no free part beside it`);
    if (this.reaches(carrier, state)) return this.problem(poseId!, `${label}: riding on "${pose.carrier}" comes back to ${label}`);
    const ride: Ride = { carrier, rel: matrixOf(pose.point), since: now };
    if (this.timeline.runs.has(state) || this.timeline.queuedOf(state)) {
      state.pendingRide = ride;
      return false;
    }
    state.ride = ride;
    state.pendingRide = null;
    return true;
  }

  /**
   * True when the path sets the part down onto the ride rather than lifting it off: it started
   * before the riding Pose came. A path without startMs starts when it arrives, so it counts as
   * the set-down when it arrives within HOLD_MS (a sampling turn or so) after the riding Pose.
   */
  private setsDown(path: Path, ride: Ride, now = path.start): boolean {
    return path.timed ? path.start <= ride.since : now - ride.since <= HOLD_MS;
  }

  /** True when `from` is `target` or rides on it, directly or through others. */
  private reaches(from: State, target: State): boolean {
    let s: State | null = from;
    for (let i = 0; s && i <= this.states.size; i++, s = s.ride?.carrier ?? null) if (s === target) return true;
    return false;
  }

  /** The ride ends; the part stands where it is, in its parent element. */
  private leave(state: State): void {
    const g = state.part.entry.group;
    state.point = { p: g.position.clone(), q: g.quaternion.clone() };
    state.ride = null;
  }

  /** Riders onto their carriers (carriers first), and everyone's visibility. */
  private settle(): void {
    const done = new Set<State>();
    const resolve = (s: State, depth: number): void => {
      if (done.has(s)) return;
      done.add(s);
      const g = s.part.entry.group;
      const ride = depth <= this.states.size ? s.ride : null;
      let shown = s.shown;
      if (ride) {
        resolve(ride.carrier, depth + 1);
        const c = ride.carrier.part.entry.group;
        new THREE.Matrix4().compose(c.position, c.quaternion, ONE).multiply(ride.rel).decompose(g.position, g.quaternion, new THREE.Vector3());
        g.updateMatrixWorld(true);
        shown = shown && c.visible;
      }
      g.visible = shown;
    };
    for (const s of this.states.values()) resolve(s, 0);
  }

  private readPose(text: string): Pose | null {
    const fields = text.split(';');
    if (fields.length !== 6 && fields.length !== 7) return null;
    const v = numbers(fields.slice(0, 6).join(';'), ';', 6);
    if (!v) return null;
    return { point: point(v, this.order), carrier: fields[6]?.trim() || null };
  }

  private startPath(state: State, now: number, atLoad: boolean): void {
    const id = state.part.motionId!;
    const text = this.valueOf(id)?.trim() ?? '';
    if (!this.timeline.fresh(id, text)) return;
    const path = this.readPath(text, now);
    if (!path) {
      this.problem(id, `${state.part.label}: Motion "${text}" is not startMs;durationMs;x,y,z,rx,ry,rz;…`);
      return;
    }
    const ride = state.ride, waiting = state.pendingRide;
    if (!this.timeline.announce(state, path, now, atLoad)) return;
    // Started before the riding Pose came: the set-down path came late; the ride resumes at its end.
    if (ride && this.setsDown(path, ride, now)) {
      this.leave(state);
      state.pendingRide = ride;
    }
    // A lift-off that replaces the set-down going now: the waiting ride is off.
    else if (waiting && !this.setsDown(path, waiting, now) && this.timeline.runs.get(state) === path) state.pendingRide = null;
  }

  private readPath(text: string, now: number): Path | null {
    const [start, duration, ...rest] = text.split(';');
    const timing = parseTiming(start, duration, now);
    if (!timing || !rest.length) return null;
    const points: Point[] = [];
    for (const r of rest) {
      const v = numbers(r, ',', 6);
      if (!v) return null;
      points.push(point(v, this.order));
    }
    const at = [0];
    for (let i = 1; i < points.length; i++) at.push(at[i - 1] + points[i].p.distanceTo(points[i - 1].p));
    return { ...timing, points, at, timed: !!start?.trim() };
  }

  /** Where a path is at `now`: by length at constant speed; a path without length gives each segment the same time. */
  private along(path: Path, now: number): Point {
    const { points, at } = path;
    const f = path.end > path.start ? Math.min(1, Math.max(0, (now - path.start) / (path.end - path.start))) : 1;
    const segments = points.length - 1;
    if (!segments) return points[0];
    const total = at[segments];
    let i: number, u: number;
    if (total > 1e-12) {
      const d = f * total;
      i = 0;
      while (i < segments - 1 && at[i + 1] < d) i++;
      const length = at[i + 1] - at[i];
      u = length > 0 ? Math.min(1, Math.max(0, (d - at[i]) / length)) : 1;
    } else {
      const s = f * segments;
      i = Math.min(Math.floor(s), segments - 1);
      u = s - i;
    }
    const a = points[i], b = points[i + 1];
    return { p: a.p.clone().lerp(b.p, u), q: new THREE.Quaternion().slerpQuaternions(a.q, b.q, u) };
  }

  private place(state: State, at: Point): void {
    state.point = { p: at.p.clone(), q: at.q.clone() };
    const g = state.part.entry.group;
    g.position.copy(at.p);
    g.quaternion.copy(at.q);
    g.updateMatrixWorld(true);
  }

  private show(state: State): boolean {
    const text = (this.valueOf(state.part.visibleId!) ?? '').trim().toLowerCase();
    const shown = text === '' || text === 'true' || text === '1' ? true : text === 'false' || text === '0' ? false : null;
    if (shown == null) return this.problem(state.part.visibleId!, `${state.part.label}: Visible "${text}" is not true or false`);
    state.shown = shown;
    const changed = state.part.entry.group.visible !== shown;
    state.part.entry.group.visible = shown;
    return changed;
  }

  private swap(state: State): void {
    const { entry, label, templateId } = state.part;
    const text = this.valueOf(templateId!)?.trim() ?? '';
    const explicit = entry.el.collada.find(c => c.refType === 'explicit' && !c.joint);
    if (!entry.instance || !entry.doc || !explicit) {
      if (text) this.problem(templateId!, `${label}: Template needs an explicit COLLADAInterface with geometry`);
      return;
    }
    const ticket = ++state.ticket;
    const doc = entry.doc, instance = entry.instance;
    const id = text || explicit.fragment;
    this.pending.push((async () => {
      const source = id ? await doc.node(id) : doc.root;
      if (ticket !== state.ticket) return;                   // a newer swap came meanwhile
      if (!source) {
        this.problem(templateId!, `${label}: Template "${text}" names no node in ${doc.name}`);
        return;
      }
      instance.clear();
      instance.add(source.clone(true));
      instance.updateMatrixWorld(true);
    })());
  }

  /** Names a problem once per value element. Returns false (nothing to draw). */
  private problem(id: string, text: string): false {
    if (!this.named.has(id)) this.problems.push(text);
    this.named.add(id);
    return false;
  }
}
