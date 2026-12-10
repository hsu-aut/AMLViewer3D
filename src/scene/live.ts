// Live values: joints follow values of the document, and elements whose alarm is active get a
// coloured frame. The values come from wherever the document changes (the host sends them):
// the editor's attribute panel, or another plugin writing into the same document, such as
// AMLOpcUa while its live values run. Nothing here knows where a value comes from.
//
// A joint follows a value
//  - by a link: an InternalLink between a COLLADAInterface that names the joint (Part 3 lets a
//    COLLADAInterface point into the kinematics scene) and a SignalInterface of an element; the
//    joint follows that element's Value, as joint = value * Factor + Offset (attributes of the
//    COLLADAInterface, 1 and 0 when absent);
//  - else by its name: the nearest element below the mechanism's element named as the joint
//    (or its sid) with a Value attribute, not inside another mechanism, taken as it is (degrees,
//    or the unit of the COLLADA file). Two equally near: none, and a problem says so.
// true and false are 1 and 0; a value past the joint's limits is held at the limit; a value that
// is no number leaves the joint where it is.
//
// Alarms are the alarm elements of OPC 10000-9 as AMLOpcUa writes them (OPC 10000-83 Annex A):
// an element with an InputNode (attribute refNode: the ID of the element whose Value it watches),
// a HighLimit, LowLimit, NormalValue or NormalState (refNode), a Severity and a Message. Limits,
// severity and message are read at each evaluation, so a changed limit counts at once. The alarm
// belongs to the element it lies in; that element is framed, or the nearest one above it that
// has geometry: red from severity 500, orange below. A frame stays the same object while its
// alarm stays.
//
// Which values exist, which joints follow which, and which alarms there are, is read when the
// document is loaded; new elements, links or alarms count after the next load.

import * as THREE from 'three';
import type { AmlAttribute, AmlElement } from '../aml/reader';
import type { Cell, CellElement, CellJoint, Mechanism } from './cell';

export interface ValueChange { id: string; path: string; value: string | null }

export interface JointSource {
  joint: CellJoint;
  elementId: string;
  /** The element's name, for the slider. */
  label: string;
  how: 'link' | 'name';
  factor: number;
  offset: number;
  /** The child element `Motion` of the value's element, which announces the joint's motions; null without one. */
  motionId: string | null;
}

/** A joint on its way: from where it was to its target, between two moments (wall-clock ms). */
interface Run { from: number; to: number; start: number; end: number }

/** Plain values of a joint are held this long after its motion ends: a sample taken during the motion may come late. */
const HOLD_MS = 1500;
/** Glide moves over the time since the previous value, within these bounds. */
const GLIDE_MIN_MS = 100;
const GLIDE_MAX_MS = 2000;

interface AlarmRule {
  name: string;
  owner: AmlElement;
  input: string;
  kind: 'high' | 'low' | 'state';
  /** The element whose Value is the limit or the normal state; null for a state without one. */
  limitOf: string | null;
  severityOf: string | null;
  messageOf: string | null;
}

export interface ActiveAlarm { name: string; ownerId: string; color: 'red' | 'orange'; severity: number; message: string }

const key = (id: string, path: string) => `${id}\u0000${path}`;
const child = (el: AmlElement, name: string) => el.children.find(c => c.name === name);
const attr = (el: AmlElement | undefined, name: string) => el?.attributes.find(a => a.name === name)?.value ?? null;
const hasValue = (el: AmlElement) => el.attributes.some(a => a.name === 'Value');

function number(text: string | null | undefined): number | null {
  if (text == null) return null;
  const t = text.trim().toLowerCase();
  if (t === 'true') return 1;
  if (t === 'false') return 0;
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function flatten(attributes: AmlAttribute[], prefix: string, into: (path: string, value: string | null) => void): void {
  for (const a of attributes) {
    const path = prefix ? `${prefix}/${a.name ?? ''}` : a.name ?? '';
    into(path, a.value);
    flatten(a.children, path, into);
  }
}

function hasGeometry(object: THREE.Object3D): boolean {
  let found = false;
  object.traverse(o => { if ((o as THREE.Mesh).isMesh) found = true; });
  return found;
}

/**
 * Values that arrive while a document is loading, kept until it is shown, the newest per
 * attribute; at any other time there is nothing to give them to, and they are dropped.
 */
export class PendingValues {
  loading = false;
  private readonly values = new Map<string, ValueChange>();

  add(changes: ValueChange[]): void {
    if (!this.loading) return;
    for (const c of changes) {
      const k = key(c.id, c.path);
      this.values.delete(k);                                  // newest last
      this.values.set(k, c);
    }
  }

  take(): ValueChange[] {
    const all = [...this.values.values()];
    this.values.clear();
    return all;
  }
}

export class Live {
  readonly sources: JointSource[] = [];
  readonly problems: string[] = [];
  private readonly values = new Map<string, string | null>();
  private readonly rules: AlarmRule[] = [];
  private readonly shown = new Map<string, THREE.BoxHelper>();
  /** Joints on their way, by a Motion or gliding. */
  private readonly runs = new Map<CellJoint, Run>();
  /** Motions announced to start while another still runs: they take over at their start. */
  private readonly next = new Map<CellJoint, Omit<Run, 'from'>>();
  /** The last text of each Motion element: the same text written again is no new motion. */
  private readonly motionTexts = new Map<string, string>();
  /** Joints whose plain values are held until then (a motion runs or just ended). */
  private readonly holdUntil = new Map<CellJoint, number>();
  /** When each followed element's value last came, for Glide. */
  private readonly lastValueAt = new Map<string, number>();
  /** Motion elements whose text did not parse, named once. */
  private readonly badMotions = new Set<string>();
  /** Without a Motion element: false jumps to a new value, true glides to it. */
  glide = false;

  constructor(private readonly cell: Cell, now = Date.now()) {
    for (const el of cell.aml.byId.values()) flatten(el.attributes, '', (path, value) => this.values.set(key(el.id, path), value));
    this.findSources();
    this.findAlarms();
    this.follow(this.sources);
    // A motion still on its way when the document is loaded is joined; an older one is history.
    for (const s of this.sources) {
      if (s.motionId) this.startMotion(s, now, true);
    }
    this.showAlarms();
  }

  /** Takes new values: joints follow or start their motions, frames change. `now` is wall-clock ms. */
  apply(changes: ValueChange[], now = Date.now()): void {
    const changed = new Set<string>();
    for (const c of changes) {
      this.values.set(key(c.id, c.path), c.value);
      if (c.path === 'Value') changed.add(c.id);
    }
    for (const s of this.sources) {
      if (s.motionId && changed.has(s.motionId)) this.startMotion(s, now, false);
    }
    const direct: JointSource[] = [];
    for (const s of this.sources.filter(s => changed.has(s.elementId))) {
      const previous = this.lastValueAt.get(s.elementId);
      this.lastValueAt.set(s.elementId, now);
      if ((this.holdUntil.get(s.joint) ?? -Infinity) > now) continue;
      const v = number(this.values.get(key(s.elementId, 'Value')));
      if (v != null && this.glide && !s.motionId && previous !== undefined) {
        const ms = Math.min(GLIDE_MAX_MS, Math.max(GLIDE_MIN_MS, now - previous));
        this.runs.set(s.joint, { from: this.position(s.joint, now), to: this.target(s, v), start: now, end: now + ms });
        continue;
      }
      if (v != null) this.runs.delete(s.joint);
      direct.push(s);
    }
    this.follow(direct);
    this.showAlarms();
  }

  /**
   * Places the joints on their way at the moment `now` (wall-clock ms) and lets finished ones go.
   * True when a joint was placed, so the view must be drawn again.
   */
  tick(now = Date.now()): boolean {
    for (const [joint, n] of this.next) {
      if (now < n.start) continue;
      this.runs.set(joint, { ...n, from: this.position(joint, n.start) });
      this.next.delete(joint);
    }
    const moves: [CellJoint, number][] = [];
    for (const [joint, run] of this.runs) {
      if (now < run.start) continue;
      moves.push([joint, this.at(run, now)]);
      if (now >= run.end) this.runs.delete(joint);
    }
    if (!moves.length) return false;
    this.cell.setJoints(moves);
    this.updateFrames();
    return true;
  }

  /** The hand took the joint (its slider): its motion or glide ends, the next value counts again. */
  stop(joint: CellJoint): void {
    this.runs.delete(joint);
    this.next.delete(joint);
    this.holdUntil.delete(joint);
  }

  /** Starts the motion its Motion element announces: `target;durationMs;startMs`. At load only one still on its way. */
  private startMotion(s: JointSource, now: number, atLoad: boolean): void {
    const text = this.values.get(key(s.motionId!, 'Value'))?.trim() ?? '';
    if (!text || this.motionTexts.get(s.motionId!) === text) return;
    this.motionTexts.set(s.motionId!, text);
    const [t, d, st] = text.split(';');
    const target = number(t), duration = number(d);
    const start = st?.trim() ? number(st) : now;
    if (target == null || duration == null || duration < 0 || start == null) {
      if (!this.badMotions.has(s.motionId!)) this.problems.push(`${s.label}: Motion "${text}" is not target;durationMs;startMs`);
      this.badMotions.add(s.motionId!);
      return;
    }
    const end = start + duration;
    if (atLoad && end <= now) return;
    const running = this.runs.get(s.joint);
    // Announced while another motion runs and starting later: it takes over at its start, from
    // where the running one is then; anything else starts from where the joint is now.
    if (running && running.end > now && start > now) this.next.set(s.joint, { to: this.target(s, target), start, end });
    else {
      this.next.delete(s.joint);
      this.runs.set(s.joint, { from: this.position(s.joint, now), to: this.target(s, target), start, end });
    }
    this.holdUntil.set(s.joint, Math.max(this.holdUntil.get(s.joint) ?? -Infinity, end + HOLD_MS));
  }

  /** Where the joint is at `now`: on its way, or where it stands. */
  private position(joint: CellJoint, now: number): number {
    const run = this.runs.get(joint);
    return run ? this.at(run, now) : joint.value;
  }

  private at(run: Run, now: number): number {
    const f = run.end > run.start ? Math.min(1, Math.max(0, (now - run.start) / (run.end - run.start))) : 1;
    return run.from + (run.to - run.from) * f;
  }

  /** A value of the source as a joint value: scaled, held within the joint's limits. */
  private target(s: JointSource, v: number): number {
    let value = v * s.factor + s.offset;
    if (s.joint.min != null) value = Math.max(s.joint.min, value);
    if (s.joint.max != null) value = Math.min(s.joint.max, value);
    return value;
  }

  /** The alarms active now, the highest severity first. */
  active(): ActiveAlarm[] {
    const on: ActiveAlarm[] = [];
    const valueOf = (id: string | null) => (id ? this.values.get(key(id, 'Value')) ?? null : null);
    for (const r of this.rules) {
      const v = number(valueOf(r.input));
      if (v == null) continue;
      const limit = number(valueOf(r.limitOf));
      const active = r.kind === 'high' ? limit != null && v > limit
        : r.kind === 'low' ? limit != null && v < limit
          : limit != null && (v !== 0) !== (limit !== 0);
      if (!active) continue;
      const severity = number(valueOf(r.severityOf)) ?? 0;
      on.push({ name: r.name, ownerId: r.owner.id, color: severity >= 500 ? 'red' : 'orange', severity, message: valueOf(r.messageOf) || r.name });
    }
    return on.sort((a, b) => b.severity - a.severity);
  }

  /** The frames shown now, one per element with an active alarm. */
  frames(): THREE.BoxHelper[] { return [...this.shown.values()]; }

  /** After joints moved the frames fit their elements again. */
  updateFrames(): void { for (const f of this.shown.values()) f.update(); }

  /** Takes the frames away for good (the document is closed). */
  dispose(): void {
    for (const f of this.shown.values()) this.drop(f);
    this.shown.clear();
  }

  private follow(sources: JointSource[]): void {
    const moves: [CellJoint, number][] = [];
    for (const s of sources) {
      const v = number(this.values.get(key(s.elementId, 'Value')));
      if (v == null) continue;
      moves.push([s.joint, this.target(s, v)]);
    }
    if (!moves.length) return;
    this.cell.setJoints(moves);
    this.updateFrames();
  }

  private findSources(): void {
    const taken = new Set<CellJoint>();
    for (const link of this.cell.aml.jointLinks) {
      const fragment = decode(link.joint.fragment ?? '');
      const name = fragment.split('/').pop() ?? '';
      const joints = this.cell.mechanisms.find(m => m.element === link.owner)?.joints ?? [];
      const joint = joints.find(j => j.key === fragment) ?? joints.find(j => j.sid === name) ?? joints.find(j => j.name === name);
      if (!joint) {
        this.problems.push(`${link.owner.name}: no joint "${fragment}" to follow ${link.value.name}`);
        continue;
      }
      if (taken.has(joint)) {
        this.problems.push(`${link.owner.name}: joint "${joint.name}" is linked to more than one value; the first counts`);
        continue;
      }
      taken.add(joint);
      this.sources.push({ joint, elementId: link.value.id, label: link.value.name, how: 'link', factor: link.joint.factor, offset: link.joint.offset, motionId: child(link.value, 'Motion')?.id ?? null });
    }
    const mechanismElements = new Set(this.cell.mechanisms.map(m => m.element));
    for (const m of this.cell.mechanisms) {
      for (const joint of m.joints) {
        if (taken.has(joint)) continue;
        const named = this.nearest(m, mechanismElements, e => (e.name === joint.name || e.name === joint.sid) && hasValue(e));
        if (named.length > 1) this.problems.push(`${m.element.name}: ${named.length} values named "${joint.name}" equally near; the joint follows none`);
        else if (named.length === 1) this.sources.push({ joint, elementId: named[0].id, label: named[0].name, how: 'name', factor: 1, offset: 0, motionId: child(named[0], 'Motion')?.id ?? null });
      }
    }
  }

  /** The matches nearest below a mechanism's element, level by level, not inside another mechanism. */
  private nearest(m: Mechanism, mechanisms: Set<AmlElement>, match: (e: AmlElement) => boolean): AmlElement[] {
    let level = m.element.children.filter(c => !mechanisms.has(c));
    while (level.length) {
      const found = level.filter(match);
      if (found.length) return found;
      level = level.flatMap(e => e.children).filter(c => !mechanisms.has(c));
    }
    return [];
  }

  private findAlarms(): void {
    for (const el of this.cell.aml.byId.values()) {
      const inputNode = child(el, 'InputNode');
      const severity = child(el, 'Severity');
      if (!inputNode || !severity) continue;
      const input = attr(inputNode, 'refNode');
      if (!input) {
        this.problems.push(`alarm ${el.name}: its InputNode names the value by NodeId only; not followed`);
        continue;
      }
      if (!el.parent) {
        this.problems.push(`alarm ${el.name}: lies in no element; not shown`);
        continue;
      }
      const high = child(el, 'HighLimit'), low = child(el, 'LowLimit');
      const normalState = child(el, 'NormalState'), normalValue = child(el, 'NormalValue');
      const kind = high ? 'high' : low ? 'low' : normalState || normalValue ? 'state' : null;
      if (!kind) continue;
      const limitOf = high?.id ?? low?.id ?? (normalState ? attr(normalState, 'refNode') : normalValue?.id) ?? null;
      this.rules.push({ name: el.name, owner: el.parent, input, kind, limitOf, severityOf: severity.id, messageOf: child(el, 'Message')?.id ?? null });
    }
  }

  /** What a frame is drawn around: the element's own node or geometry, else the nearest element above it with geometry. */
  private around(id: string): CellElement | null {
    for (let el = this.cell.aml.byId.get(id) ?? null; el; el = el.parent) {
      const entry = this.cell.elements.get(el.id);
      if (entry && (entry.mapped || entry.instance || hasGeometry(entry.group))) return entry;
    }
    return null;
  }

  private showAlarms(): void {
    const wanted = new Map<string, 'red' | 'orange'>();
    for (const a of this.active()) if (!wanted.has(a.ownerId)) wanted.set(a.ownerId, a.color);
    for (const [owner, frame] of this.shown) {
      if (wanted.has(owner)) continue;
      this.drop(frame);
      this.shown.delete(owner);
    }
    for (const [owner, color] of wanted) {
      const hex = color === 'red' ? 0xe0201c : 0xf08c00;
      const existing = this.shown.get(owner);
      if (existing) {
        (existing.material as THREE.LineBasicMaterial).color.setHex(hex);
        continue;
      }
      const target = this.around(owner);
      if (!target) continue;
      const frame = new THREE.BoxHelper(target.mapped ?? target.group, hex);
      frame.userData.alarmOf = owner;
      frame.userData.around = target.el.id;
      frame.raycast = () => {};                               // a frame is not picked
      this.cell.world.add(frame);
      this.shown.set(owner, frame);
    }
  }

  private drop(frame: THREE.BoxHelper): void {
    frame.removeFromParent();
    frame.geometry.dispose();
    (frame.material as THREE.Material).dispose();
  }
}

function decode(text: string): string {
  try { return decodeURIComponent(text); } catch { return text; }
}
