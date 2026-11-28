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
//  - else by its name: an element below the mechanism's element named as the joint, with a Value,
//    taken as it is (degrees, or the unit of the COLLADA file).
// true and false are 1 and 0; a value past the joint's limits is held at the limit; a value that
// is no number leaves the joint where it is.
//
// Alarms are the alarm elements of OPC 10000-9 as AMLOpcUa writes them (OPC 10000-83 Annex A):
// an element with an InputNode (attribute refNode: the ID of the element whose Value it watches),
// a HighLimit, LowLimit or NormalValue, a Severity and a Message. The alarm belongs to the element
// it lies in; that element is framed, red from severity 500, orange below.

import * as THREE from 'three';
import type { AmlAttribute, AmlElement } from '../aml/reader';
import type { Cell, CellJoint } from './cell';

export interface ValueChange { id: string; path: string; value: string | null }

export interface JointSource {
  joint: CellJoint;
  elementId: string;
  /** The element's name, for the slider. */
  label: string;
  how: 'link' | 'name';
  factor: number;
  offset: number;
}

interface AlarmRule {
  name: string;
  owner: AmlElement;
  input: string;
  kind: 'high' | 'low' | 'state';
  limit: number | null;
  normal: boolean | null;
  severity: number;
  message: string;
}

export interface ActiveAlarm { name: string; ownerId: string; color: 'red' | 'orange'; severity: number; message: string }

const key = (id: string, path: string) => `${id}\u0000${path}`;
const child = (el: AmlElement, name: string) => el.children.find(c => c.name === name);
const attr = (el: AmlElement | undefined, name: string) => el?.attributes.find(a => a.name === name)?.value ?? null;

function number(text: string | null): number | null {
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

function* below(el: AmlElement): Generator<AmlElement> {
  for (const c of el.children) {
    yield c;
    yield* below(c);
  }
}

export class Live {
  readonly sources: JointSource[] = [];
  readonly problems: string[] = [];
  private readonly values = new Map<string, string | null>();
  private readonly rules: AlarmRule[] = [];
  private shown: THREE.BoxHelper[] = [];

  constructor(private readonly cell: Cell) {
    for (const el of cell.aml.byId.values()) flatten(el.attributes, '', (path, value) => this.values.set(key(el.id, path), value));
    this.findSources();
    this.findAlarms();
    for (const s of this.sources) this.follow(s);
    this.showAlarms();
  }

  /** Takes new values: joints follow, frames change. */
  apply(changes: ValueChange[]): void {
    const changed = new Set<string>();
    for (const c of changes) {
      this.values.set(key(c.id, c.path), c.value);
      if (c.path === 'Value') changed.add(c.id);
    }
    for (const s of this.sources) if (changed.has(s.elementId)) this.follow(s);
    this.showAlarms();
  }

  /** The alarms active now, the highest severity first. */
  active(): ActiveAlarm[] {
    const on: ActiveAlarm[] = [];
    for (const r of this.rules) {
      const raw = this.values.get(key(r.input, 'Value')) ?? null;
      const v = number(raw);
      if (v == null) continue;
      const active = r.kind === 'high' ? r.limit != null && v > r.limit
        : r.kind === 'low' ? r.limit != null && v < r.limit
          : r.normal != null && (v !== 0) !== r.normal;
      if (active) on.push({ name: r.name, ownerId: r.owner.id, color: r.severity >= 500 ? 'red' : 'orange', severity: r.severity, message: r.message });
    }
    return on.sort((a, b) => b.severity - a.severity);
  }

  /** The frames shown now, one per element with an active alarm. */
  frames(): THREE.BoxHelper[] { return [...this.shown]; }

  /** After joints moved the frames fit their elements again. */
  updateFrames(): void { for (const f of this.shown) f.update(); }

  private follow(s: JointSource): void {
    const v = number(this.values.get(key(s.elementId, 'Value')) ?? null);
    if (v == null) return;
    let value = v * s.factor + s.offset;
    if (s.joint.min != null) value = Math.max(s.joint.min, value);
    if (s.joint.max != null) value = Math.min(s.joint.max, value);
    this.cell.setJoint(s.joint, value);
    this.updateFrames();
  }

  private findSources(): void {
    const taken = new Set<CellJoint>();
    for (const link of this.cell.aml.jointLinks) {
      const name = (link.joint.fragment ?? '').split('/').pop() ?? '';
      const mechanism = this.cell.mechanisms.find(m => m.element === link.owner);
      const joint = mechanism?.joints.find(j => j.sid === name || j.name === name || j.key === link.joint.fragment);
      if (!joint) {
        this.problems.push(`${link.owner.name}: no joint "${link.joint.fragment}" follows ${link.value.name}`);
        continue;
      }
      taken.add(joint);
      this.sources.push({ joint, elementId: link.value.id, label: link.value.name, how: 'link', factor: link.joint.factor, offset: link.joint.offset });
    }
    for (const m of this.cell.mechanisms) {
      for (const joint of m.joints) {
        if (taken.has(joint)) continue;
        const named = [...below(m.element)].find(e => (e.name === joint.name || e.name === joint.sid) && attr(e, 'Value') != null);
        if (named) this.sources.push({ joint, elementId: named.id, label: named.name, how: 'name', factor: 1, offset: 0 });
      }
    }
  }

  private findAlarms(): void {
    for (const el of this.cell.aml.byId.values()) {
      const input = attr(child(el, 'InputNode'), 'refNode');
      const severity = number(attr(child(el, 'Severity'), 'Value'));
      if (!input || severity == null || !el.parent) continue;
      const high = number(attr(child(el, 'HighLimit'), 'Value'));
      const low = number(attr(child(el, 'LowLimit'), 'Value'));
      const normalOf = attr(child(el, 'NormalState'), 'refNode');
      const normalText = normalOf ? this.values.get(key(normalOf, 'Value')) ?? null : attr(child(el, 'NormalValue'), 'Value');
      const normal = number(normalText);
      const kind = high != null ? 'high' : low != null ? 'low' : normal != null ? 'state' : null;
      if (!kind) continue;
      this.rules.push({
        name: el.name, owner: el.parent, input, kind, limit: high ?? low, normal: normal == null ? null : normal !== 0,
        severity, message: attr(child(el, 'Message'), 'Value') ?? el.name,
      });
    }
  }

  private showAlarms(): void {
    for (const f of this.shown) f.removeFromParent();
    this.shown = [];
    const framed = new Set<string>();
    for (const a of this.active()) {
      if (framed.has(a.ownerId)) continue;
      framed.add(a.ownerId);
      const target = this.cell.elements.get(a.ownerId)?.group;
      if (!target) continue;
      const frame = new THREE.BoxHelper(target, a.color === 'red' ? 0xe0201c : 0xf08c00);
      frame.userData.alarmOf = a.ownerId;
      frame.userData.message = a.message;
      this.cell.world.add(frame);
      this.shown.push(frame);
    }
  }
}
