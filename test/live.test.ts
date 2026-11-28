import * as THREE from 'three';
import { parseAml } from '../src/aml/reader';
import { buildCell, type Cell, type CellJoint } from '../src/scene/cell';
import { Live } from '../src/scene/live';
import { fixtureUrl, newStore, readFixture } from './helpers';

// Live values (2026-11-28): joints follow values of the document, by name or by an InternalLink
// between a COLLADAInterface on the joint (Part 3) and a SignalInterface of the value; elements
// whose alarm (OPC 10000-9 alarm elements, as AMLOpcUa writes them) is active get a frame.

const COLLADA = 'AutomationMLInterfaceClassLib/AutomationMLBaseInterface/ExternalDataConnector/COLLADAInterface';
const SIGNAL = 'AutomationMLInterfaceClassLib/AutomationMLBaseInterface/Communication/SignalInterface';
const attr = (name: string, value: string) => `<Attribute Name="${name}"><Value>${value}</Value></Attribute>`;
const valueElement = (name: string, id: string, value: string, extra = '') =>
  `<InternalElement Name="${name}" ID="${id}">${attr('Value', value)}${extra}</InternalElement>`;

/** The fixture cell with more inside the flat arm and the cell. */
async function cellWith(inArm: string, inCell = ''): Promise<Cell> {
  const text = readFixture('cell.aml')
    .replace('<InternalElement Name="Link2" ID="flat-link2">', `${inArm}<InternalElement Name="Link2" ID="flat-link2">`)
    .replace('<InternalElement Name="Gripper" ID="gripper">', `${inCell}<InternalElement Name="Gripper" ID="gripper">`);
  return buildCell(parseAml(text), fixtureUrl('cell.aml'), newStore());
}

const joint = (cell: Cell, name: string): CellJoint =>
  cell.mechanisms.find(m => m.element.name === 'FlatArm')!.joints.find(j => j.name === name)!;

const linked = (factor = '', offset = '') => `
  <ExternalInterface Name="J2" ID="flat-j2" RefBaseClassPath="${COLLADA}">
    <Attribute Name="refURI"><Value>arm_flat.dae#j2</Value></Attribute>${factor ? attr('Factor', factor) : ''}${offset ? attr('Offset', offset) : ''}
  </ExternalInterface>
  ${valueElement('Feed', 'feed', '5', `<ExternalInterface Name="Signal" ID="feed-signal" RefBaseClassPath="${SIGNAL}" />`)}
  <InternalLink Name="J2Feed" RefPartnerSideA="flat-j2" RefPartnerSideB="feed-signal" />`;

describe('joints following values', () => {
  it('a joint follows a value of its name below its element, from the value the document holds', async () => {
    const cell = await cellWith(valueElement('j1', 'arm-j1', '30'));
    const live = new Live(cell);

    expect(joint(cell, 'j1').value).toBeCloseTo(30, 9);
    expect(live.sources.map(s => [s.joint.name, s.elementId, s.how])).toEqual([['j1', 'arm-j1', 'name']]);

    live.apply([{ id: 'arm-j1', path: 'Value', value: '-45.5' }]);
    expect(joint(cell, 'j1').value).toBeCloseTo(-45.5, 9);
  });

  it('a value past the joint limits is held at the limit', async () => {
    const cell = await cellWith(valueElement('j2', 'arm-j2', '500'));
    new Live(cell);

    expect(joint(cell, 'j2').value).toBeCloseTo(135, 9);
  });

  it('a joint linked to a signal follows its value, scaled by Factor and Offset', async () => {
    const cell = await cellWith(linked('2', '10'));
    const live = new Live(cell);

    expect(cell.problems).toEqual([]);
    expect(joint(cell, 'j2').value).toBeCloseTo(20, 9);
    expect(live.sources.map(s => [s.joint.name, s.elementId, s.how])).toEqual([['j2', 'feed', 'link']]);
  });

  it('true and false are 1 and 0', async () => {
    const cell = await cellWith(linked('90'));
    const live = new Live(cell);

    live.apply([{ id: 'feed', path: 'Value', value: 'true' }]);
    expect(joint(cell, 'j2').value).toBeCloseTo(90, 9);
    live.apply([{ id: 'feed', path: 'Value', value: 'false' }]);
    expect(joint(cell, 'j2').value).toBeCloseTo(0, 9);
  });

  it('a value that is no number leaves the joint where it is', async () => {
    const cell = await cellWith(valueElement('j1', 'arm-j1', '30'));
    const live = new Live(cell);

    live.apply([{ id: 'arm-j1', path: 'Value', value: 'broken' }]);
    expect(joint(cell, 'j1').value).toBeCloseTo(30, 9);
  });

  it('a COLLADAInterface that names a joint draws nothing', async () => {
    const plain = await cellWith('');
    const cell = await cellWith(linked());

    const count = (c: Cell) => { let n = 0; c.world.traverse(o => { if ((o as THREE.Mesh).isMesh) n++; }); return n; };
    expect(count(cell)).toBe(count(plain));
  });
});

const alarm = (name: string, input: string, kind: 'HighLimit' | 'LowLimit' | 'NormalValue', limit: string, severity: string) => `
  <InternalElement Name="${name}" ID="${name}" RefBaseSystemUnitPath="SUC_http://opcfoundation.org/UA//ExclusiveLevelAlarmType">
    <InternalElement Name="InputNode" ID="${name}-in">${attr('refNode', input)}</InternalElement>
    <InternalElement Name="${kind}" ID="${name}-limit">${attr('Value', limit)}</InternalElement>
    <InternalElement Name="Severity" ID="${name}-sev">${attr('Value', severity)}</InternalElement>
    <InternalElement Name="Message" ID="${name}-msg">${attr('Value', `${name} is on`)}</InternalElement>
  </InternalElement>`;

describe('alarms', () => {
  it('an alarm whose limit is passed frames the element it belongs to, red from severity 500', async () => {
    const cell = await cellWith(valueElement('Speed', 'speed', '1300') + alarm('SpeedHigh', 'speed', 'HighLimit', '1400', '700'));
    const live = new Live(cell);
    expect(live.active()).toEqual([]);

    live.apply([{ id: 'speed', path: 'Value', value: '1500' }]);

    expect(live.active().map(a => [a.ownerId, a.color, a.message])).toEqual([['flat-arm', 'red', 'SpeedHigh is on']]);
    expect(live.frames().map(f => f.userData.alarmOf)).toEqual(['flat-arm']);
  });

  it('a low limit and a state alarm, orange below severity 500', async () => {
    const cell = await cellWith(
      valueElement('Pressure', 'pressure', '2') + alarm('PressureLow', 'pressure', 'LowLimit', '3', '300')
      + valueElement('Door', 'door', 'false') + alarm('DoorOpen', 'door', 'NormalValue', 'false', '800'));
    const live = new Live(cell);

    expect(live.active().map(a => [a.name, a.color])).toEqual([['PressureLow', 'orange']]);
    live.apply([{ id: 'pressure', path: 'Value', value: '4' }, { id: 'door', path: 'Value', value: 'true' }]);
    expect(live.active().map(a => [a.name, a.color])).toEqual([['DoorOpen', 'red']]);
  });

  it('when the alarm ends the frame goes', async () => {
    const cell = await cellWith(valueElement('Speed', 'speed', '1500') + alarm('SpeedHigh', 'speed', 'HighLimit', '1400', '700'));
    const live = new Live(cell);
    expect(live.frames()).toHaveLength(1);

    live.apply([{ id: 'speed', path: 'Value', value: '100' }]);
    expect(live.frames()).toHaveLength(0);
  });
});
