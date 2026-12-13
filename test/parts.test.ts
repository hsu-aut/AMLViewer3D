import * as THREE from 'three';
import { parseAml } from '../src/aml/reader';
import { buildCell, type Cell } from '../src/scene/cell';
import { frameMatrix } from '../src/scene/frame';
import { Live } from '../src/scene/live';
import { shownInWorld } from '../src/scene/parts';
import { bounds, fixtureUrl, meshes, newStore, readFixture, worldPosition } from './helpers';

// Free parts (2026-12-10, for the MPS 500): an element with a child Pose, Visible or Template
// follows it; a Motion below Pose announces a path; a seventh field of Pose lets it ride on a
// sibling part. See docs/superpowers/specs/2026-12-10-free-parts-design.md.

const COLLADA = 'AutomationMLInterfaceClassLib/AutomationMLBaseInterface/ExternalDataConnector/COLLADAInterface';
const attr = (name: string, value: string) => `<Attribute Name="${name}"><Value>${value}</Value></Attribute>`;
const frame = (x: number) => `<Attribute Name="Frame">${attr('x', String(x))}${attr('y', '0')}${attr('z', '0')}${attr('rx', '0')}${attr('ry', '0')}${attr('rz', '0')}</Attribute>`;

interface PartText { pose?: string; visible?: string; template?: string; motion?: string }
const part = (name: string, id: string, p: PartText = {}) => `
  <InternalElement Name="${name}" ID="${id}">
    <ExternalInterface Name="Geometry" ID="${id}-geo" RefBaseClassPath="${COLLADA}">
      ${attr('refURI', 'merge.dae#outer_a')}${attr('refType', 'explicit')}
    </ExternalInterface>
    <InternalElement Name="Pose" ID="${id}-pose">${attr('Value', p.pose ?? '')}
      <InternalElement Name="Motion" ID="${id}-motion">${attr('Value', p.motion ?? '')}</InternalElement>
    </InternalElement>
    <InternalElement Name="Visible" ID="${id}-visible">${attr('Value', p.visible ?? '')}</InternalElement>
    <InternalElement Name="Template" ID="${id}-template">${attr('Value', p.template ?? '')}</InternalElement>
  </InternalElement>`;

/** The fixture cell with an element Movables (at x = 10) holding the given parts. */
async function cellWith(parts: string): Promise<Cell> {
  const text = readFixture('cell.aml').replace('<InternalElement Name="Gripper" ID="gripper">',
    `<InternalElement Name="Movables" ID="movables">${frame(10)}${parts}</InternalElement><InternalElement Name="Gripper" ID="gripper">`);
  return buildCell(parseAml(text), fixtureUrl('cell.aml'), newStore());
}

const group = (cell: Cell, id: string) => cell.elements.get(id)!.group;
const local = (o: THREE.Object3D) => [o.position.x, o.position.y, o.position.z].map(v => Math.round(v * 1e6) / 1e6 + 0);
const rz = (o: THREE.Object3D) => THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(o.quaternion, 'ZYX').z);
const value = (id: string, v: string) => ({ id, path: 'Value', value: v });

describe('free parts', () => {
  it('a part stands on its Pose, read as a Frame relative to its parent element', async () => {
    const cell = await cellWith(part('Part_A', 'a', { pose: '1;2;3;10;20;30' }));
    const live = new Live(cell);

    const g = group(cell, 'a');
    expect(local(g)).toEqual([1, 2, 3]);
    expect(worldPosition(g)).toEqual([11, 2, 3]);
    const q = new THREE.Quaternion();
    frameMatrix({ x: 1, y: 2, z: 3, rx: 10, ry: 20, rz: 30 }).decompose(new THREE.Vector3(), q, new THREE.Vector3());
    expect(g.quaternion.angleTo(q)).toBeLessThan(1e-9);
    expect(live.parts.parts.map(p => p.label)).toEqual(['Part_A']);
  });

  it('a new Pose moves the part at once', async () => {
    const cell = await cellWith(part('Part_A', 'a', { pose: '1;2;3;0;0;0' }));
    const live = new Live(cell, 0);

    live.apply([value('a-pose', '4;5;6;0;0;90')], 100);
    expect(local(group(cell, 'a'))).toEqual([4, 5, 6]);
    expect(rz(group(cell, 'a'))).toBeCloseTo(90, 6);
  });

  it('a Pose that does not read leaves the part and is named once', async () => {
    const cell = await cellWith(part('Part_A', 'a', { pose: '1;2;3;0;0;0' }));
    const live = new Live(cell, 0);
    const before = live.problems.length;

    live.apply([value('a-pose', '1,5;2;3;0;0;0')], 100);
    expect(local(group(cell, 'a'))).toEqual([1, 2, 3]);
    expect(live.problems.length).toBe(before + 1);
    expect(live.problems.at(-1)).toMatch(/Part_A.*Pose/);
    live.apply([value('a-pose', 'broken')], 200);
    expect(live.problems.length).toBe(before + 1);
  });

  it('Visible false hides the part, empty shows it', async () => {
    const cell = await cellWith(part('Part_A', 'a', { visible: 'false' }));
    const live = new Live(cell, 0);

    expect(group(cell, 'a').visible).toBe(false);
    live.apply([value('a-visible', '')], 100);
    expect(group(cell, 'a').visible).toBe(true);
    live.apply([value('a-visible', 'FALSE')], 200);
    expect(group(cell, 'a').visible).toBe(false);
    live.apply([value('a-visible', 'true')], 300);
    expect(group(cell, 'a').visible).toBe(true);
  });

  it('Template shows another node of the same file; empty goes back; an unknown one is named', async () => {
    const cell = await cellWith(part('Part_A', 'a'));
    const live = new Live(cell, 0);
    const instance = () => cell.elements.get('a')!.instance!;
    const zOf = () => bounds(instance()).min[2];
    const z0 = zOf();

    live.apply([value('a-template', 'outer_b')], 100);
    await live.parts.settled();
    expect(zOf()).toBeCloseTo(z0 + 5, 6);

    live.apply([value('a-template', '')], 200);
    await live.parts.settled();
    expect(zOf()).toBeCloseTo(z0, 6);

    const before = live.problems.length;
    live.apply([value('a-template', 'nope')], 300);
    await live.parts.settled();
    expect(zOf()).toBeCloseTo(z0, 6);
    expect(live.problems.length).toBe(before + 1);
    expect(live.problems.at(-1)).toMatch(/Part_A.*nope/);
  });

  it('of two Template swaps back to back the last wins', async () => {
    const cell = await cellWith(part('Part_A', 'a'));
    const live = new Live(cell, 0);
    const zOf = () => bounds(cell.elements.get('a')!.instance!).min[2];
    const z0 = zOf();

    live.apply([value('a-template', 'outer_b')], 100);
    live.apply([value('a-template', 'outer_a')], 101);
    await live.parts.settled();
    expect(zOf()).toBeCloseTo(z0, 6);
    expect(cell.elements.get('a')!.instance!.children.length).toBe(1);
  });

  it('a mesh of a hidden part is not shown in the world, though it is visible itself', async () => {
    const cell = await cellWith(part('Part_A', 'a', { visible: 'false' }));
    new Live(cell, 0);
    const mesh = meshes(cell.elements.get('a')!.instance!)[0];

    expect(mesh.visible).toBe(true);
    expect(shownInWorld(mesh)).toBe(false);
    expect(shownInWorld(meshes(cell.elements.get('gripper')!.instance!)[0])).toBe(true);
  });

  describe('paths', () => {
    const path = '1000;1000;0,0,0,0,0,0;3,0,0,0,0,0;3,1,0,0,0,90';

    it('a part runs along its path at constant speed, turning along each segment', async () => {
      const cell = await cellWith(part('Part_A', 'a', { pose: '9;9;9;0;0;0' }));
      const live = new Live(cell, 0);
      const g = group(cell, 'a');

      live.apply([value('a-motion', path)], 0);
      expect(local(g)).toEqual([9, 9, 9]);                   // a start still to come: it stays
      live.tick(1500);
      expect(local(g)).toEqual([2, 0, 0]);
      live.tick(1750);
      expect(local(g)).toEqual([3, 0, 0]);
      live.tick(1875);
      expect(local(g)).toEqual([3, 0.5, 0]);
      expect(rz(g)).toBeCloseTo(45, 6);
      live.tick(2000);
      expect(local(g)).toEqual([3, 1, 0]);
      expect(rz(g)).toBeCloseTo(90, 6);
      expect(live.tick(2100)).toBe(false);                   // over: nothing to draw
    });

    it('a path still on its way at load is joined', async () => {
      const cell = await cellWith(part('Part_A', 'a', { pose: '3;1;0;0;0;90', motion: path }));
      new Live(cell, 1500);

      expect(local(group(cell, 'a'))).toEqual([2, 0, 0]);
    });

    it('a path over at load leaves the part on its Pose', async () => {
      const cell = await cellWith(part('Part_A', 'a', { pose: '3;1;0;0;0;90', motion: path }));
      new Live(cell, 5000);

      expect(local(group(cell, 'a'))).toEqual([3, 1, 0]);
    });

    it('a path without length gives each segment the same time', async () => {
      const cell = await cellWith(part('Part_A', 'a'));
      const live = new Live(cell, 0);

      live.apply([value('a-motion', '1000;1000;0,0,0,0,0,0;0,0,0,0,0,90;0,0,0,0,0,180')], 0);
      live.tick(1250);
      expect(rz(group(cell, 'a'))).toBeCloseTo(45, 6);
      live.tick(1750);
      expect(Math.abs(rz(group(cell, 'a')))).toBeCloseTo(135, 6);
    });

    it('a plain Pose during the path and within 1.5 s after it is not shown', async () => {
      const cell = await cellWith(part('Part_A', 'a'));
      const live = new Live(cell, 0);
      const g = group(cell, 'a');

      live.apply([value('a-motion', path)], 0);
      live.apply([value('a-pose', '7;7;7;0;0;0')], 1200);
      live.tick(2000);
      expect(local(g)).toEqual([3, 1, 0]);
      live.apply([value('a-pose', '8;8;8;0;0;0')], 3400);
      expect(local(g)).toEqual([3, 1, 0]);
      live.apply([value('a-pose', '6;6;6;0;0;0')], 3600);
      expect(local(g)).toEqual([6, 6, 6]);
    });

    it('the same path text again is no new path', async () => {
      const cell = await cellWith(part('Part_A', 'a'));
      const live = new Live(cell, 0);
      const text = ';1000;0,0,0,0,0,0;4,0,0,0,0,0';

      live.apply([value('a-motion', text)], 0);
      live.apply([value('a-motion', text)], 500);
      live.tick(1000);
      expect(local(group(cell, 'a'))).toEqual([4, 0, 0]);
    });

    it('a path announced during another and starting later takes over at its start', async () => {
      const cell = await cellWith(part('Part_A', 'a'));
      const live = new Live(cell, 0);
      const g = group(cell, 'a');

      live.apply([value('a-motion', '0;1000;0,0,0,0,0,0;3,0,0,0,0,0')], 0);
      live.apply([value('a-motion', '1000;1000;3,0,0,0,0,0;3,3,0,0,0,0')], 500);
      live.tick(900);
      expect(local(g)).toEqual([2.7, 0, 0]);
      live.tick(1500);
      expect(local(g)).toEqual([3, 1.5, 0]);
    });

    it('a path that does not read is named once and leaves the part', async () => {
      const cell = await cellWith(part('Part_A', 'a', { pose: '1;1;1;0;0;0' }));
      const live = new Live(cell, 0);
      const before = live.problems.length;

      live.apply([value('a-motion', '0;1000;0,0,0;1,1,1,0,0,0')], 0);
      live.tick(500);
      expect(local(group(cell, 'a'))).toEqual([1, 1, 1]);
      expect(live.problems.length).toBe(before + 1);
      expect(live.problems.at(-1)).toMatch(/Part_A.*Motion/);
    });
  });
  describe('riding', () => {
    const turn = '0;1000;0,0,0,0,0,0;1,0,0,0,0,0;1,1,0,0,0,90';
    /** Part_B's world matrix equals Part_A's world times the riding pose. */
    function onCarrier(cell: Cell, rider: string, carrier: string, rel: number[]) {
      const want = group(cell, carrier).matrixWorld.clone()
        .multiply(frameMatrix({ x: rel[0], y: rel[1], z: rel[2], rx: rel[3], ry: rel[4], rz: rel[5] }));
      group(cell, rider).updateWorldMatrix(true, false);
      const got = group(cell, rider).matrixWorld.elements;
      want.elements.forEach((v, i) => expect(got[i]).toBeCloseTo(v, 9));
    }

    it('a part rides on its carrier, also through a turn', async () => {
      const cell = await cellWith(part('Part_A', 'a', { pose: '0;0;0;0;0;0' }) + part('Part_B', 'b', { pose: '0.1;0;0.05;0;0;0;Part_A' }));
      const live = new Live(cell, 0);

      onCarrier(cell, 'b', 'a', [0.1, 0, 0.05, 0, 0, 0]);
      live.apply([value('a-motion', turn)], 0);
      for (const t of [100, 400, 700, 900, 1000]) {
        live.tick(t);
        onCarrier(cell, 'b', 'a', [0.1, 0, 0.05, 0, 0, 0]);
      }
      live.apply([value('a-pose', '5;5;0;0;0;180')], 3000);  // a plain carrier Pose too
      onCarrier(cell, 'b', 'a', [0.1, 0, 0.05, 0, 0, 0]);
    });

    it('a hidden carrier hides what it carries', async () => {
      const cell = await cellWith(part('Part_A', 'a') + part('Part_B', 'b', { pose: '0;0;1;0;0;0;Part_A' }));
      const live = new Live(cell, 0);

      live.apply([value('a-visible', 'false')], 100);
      expect(group(cell, 'b').visible).toBe(false);
      live.apply([value('a-visible', 'true')], 200);
      expect(group(cell, 'b').visible).toBe(true);
    });

    it('a path starting after the ride began lifts the part off', async () => {
      const cell = await cellWith(part('Part_A', 'a') + part('Part_B', 'b', { pose: '0;0;1;0;0;0;Part_A' }));
      const live = new Live(cell, 0);

      live.apply([value('b-motion', '2000;1000;0,0,1,0,0,0;0,0,3,0,0,0')], 1500);
      live.apply([value('a-pose', '1;0;0;0;0;0')], 1600);   // still riding before the path starts
      expect(local(group(cell, 'b'))).toEqual([1, 0, 1]);
      live.tick(2500);
      expect(local(group(cell, 'b'))).toEqual([0, 0, 2]);
      live.tick(3000);
      live.apply([value('a-pose', '4;0;0;0;0;0')], 6000);
      expect(local(group(cell, 'b'))).toEqual([0, 0, 3]);   // left behind
    });

    it('set down, riding Pose first: the path runs, then the part rides', async () => {
      const cell = await cellWith(part('Part_A', 'a', { pose: '2;0;0;0;0;0' }) + part('Part_B', 'b', { pose: '0;0;3;0;0;0' }));
      const live = new Live(cell, 0);

      live.apply([value('b-pose', '0;0;1;0;0;0;Part_A')], 0);
      live.apply([value('b-motion', '0;1000;0,0,3,0,0,0;2,0,1,0,0,0')], 500);
      expect(local(group(cell, 'b'))).toEqual([1, 0, 2]);
      live.tick(1000);
      expect(local(group(cell, 'b'))).toEqual([2, 0, 1]);
      live.apply([value('a-pose', '5;0;0;0;0;0')], 1100);
      expect(local(group(cell, 'b'))).toEqual([5, 0, 1]);
    });

    it('set down, path first: the riding Pose counts at the path end, without the hold', async () => {
      const cell = await cellWith(part('Part_A', 'a', { pose: '2;0;0;0;0;0' }) + part('Part_B', 'b', { pose: '0;0;3;0;0;0' }));
      const live = new Live(cell, 0);

      live.apply([value('b-motion', '0;1000;0,0,3,0,0,0;2,0,1,0,0,0')], 0);
      live.apply([value('b-pose', '0;0;1;0;0;0;Part_A')], 500);
      expect(local(group(cell, 'b'))).toEqual([1, 0, 2]);
      live.tick(1000);
      live.apply([value('a-pose', '5;0;0;0;0;0')], 1100);
      expect(local(group(cell, 'b'))).toEqual([5, 0, 1]);
    });

    it('a set-down path without startMs, one sampling turn after its riding Pose, still sets down', async () => {
      const cell = await cellWith(part('Part_A', 'a', { pose: '2;0;0;0;0;0' }) + part('Part_B', 'b', { pose: '0;0;3;0;0;0' }));
      const live = new Live(cell, 0);

      live.apply([value('b-pose', '0;0;1;0;0;0;Part_A')], 0);
      live.apply([value('b-motion', ';1000;0,0,3,0,0,0;2,0,1,0,0,0')], 900);
      live.tick(1900);
      live.apply([value('a-pose', '5;0;0;0;0;0')], 2000);
      expect(local(group(cell, 'b'))).toEqual([5, 0, 1]);
    });

    it('a lift-off announced while a set-down waits: the part rides from the set-down end until the lift-off', async () => {
      const cell = await cellWith(part('Part_A', 'a', { pose: '2;0;0;0;0;0' }) + part('Part_B', 'b', { pose: '0;0;3;0;0;0' }));
      const live = new Live(cell, 0);

      live.apply([value('b-motion', '0;1000;0,0,3,0,0,0;2,0,1,0,0,0')], 0);
      live.apply([value('b-pose', '0;0;1;0;0;0;Part_A')], 500);
      live.apply([value('b-motion', '5000;1000;3,0,1,0,0,0;0,0,9,0,0,0')], 900);
      live.tick(1000);
      live.apply([value('a-pose', '3;0;0;0;0;0')], 2000);
      expect(local(group(cell, 'b'))).toEqual([3, 0, 1]);   // rides after the set-down
      live.tick(6000);
      live.apply([value('a-pose', '7;0;0;0;0;0')], 8000);
      expect(local(group(cell, 'b'))).toEqual([0, 0, 9]);   // lifted off, stays off
    });

    it('a lift-off starting now replaces a set-down still running: no ride afterwards', async () => {
      const cell = await cellWith(part('Part_A', 'a', { pose: '2;0;0;0;0;0' }) + part('Part_B', 'b', { pose: '0;0;3;0;0;0' }));
      const live = new Live(cell, 0);

      live.apply([value('b-motion', '0;1000;0,0,3,0,0,0;2,0,1,0,0,0')], 0);
      live.apply([value('b-pose', '0;0;1;0;0;0;Part_A')], 500);
      live.apply([value('b-motion', '600;1000;1.2,0,1.8,0,0,0;0,0,9,0,0,0')], 600);
      live.tick(1600);
      live.apply([value('a-pose', '7;0;0;0;0;0')], 4000);
      expect(local(group(cell, 'b'))).toEqual([0, 0, 9]);
    });

    it('an unknown carrier, or one that comes back to the part, leaves it and is named', async () => {
      const cell = await cellWith(part('Part_A', 'a', { pose: '0;0;0;0;0;0' }) + part('Part_B', 'b', { pose: '0;0;1;0;0;0;Part_A' }));
      const live = new Live(cell, 0);
      const before = live.problems.length;

      live.apply([value('a-pose', '7;0;0;0;0;0;Nobody')], 100);
      expect(local(group(cell, 'a'))).toEqual([0, 0, 0]);
      live.apply([value('a-pose', '7;0;0;0;0;0;Part_B')], 200);
      expect(local(group(cell, 'a'))).toEqual([0, 0, 0]);
      expect(live.problems.length).toBe(before + 1);        // once per element
      expect(live.problems.at(-1)).toMatch(/Part_A.*Nobody/);
      expect(live.tick(300)).toBe(false);                   // nothing hangs
    });

    it('a part may ride on a part that rides: all follow in the same tick', async () => {
      const cell = await cellWith(part('Part_C', 'c', { pose: '0;0;0.5;0;0;0;Part_B' }) + part('Part_B', 'b', { pose: '0;0;1;0;0;0;Part_A' }) + part('Part_A', 'a'));
      const live = new Live(cell, 0);

      live.apply([value('a-motion', turn)], 0);
      live.tick(700);
      onCarrier(cell, 'b', 'a', [0, 0, 1, 0, 0, 0]);
      onCarrier(cell, 'c', 'b', [0, 0, 0.5, 0, 0, 0]);
      live.apply([value('a-visible', 'false')], 800);
      expect(group(cell, 'c').visible).toBe(false);
    });
  });
});
