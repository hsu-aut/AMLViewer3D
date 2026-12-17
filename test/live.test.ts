import * as THREE from 'three';
import { parseAml } from '../src/aml/reader';
import { buildCell, type Cell, type CellJoint } from '../src/scene/cell';
import { Live, PendingValues } from '../src/scene/live';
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

// Review 2026-11-28.
describe('after the review', () => {
  it('I1: a frame stays the same object while its alarm stays, and is disposed when it ends', async () => {
    const cell = await cellWith(valueElement('Speed', 'speed', '1500') + alarm('SpeedHigh', 'speed', 'HighLimit', '1400', '700'));
    const live = new Live(cell);
    const frame = live.frames()[0];
    const disposed = vi.spyOn(frame.geometry, 'dispose');

    live.apply([{ id: 'speed', path: 'Value', value: '1600' }]);
    expect(live.frames()[0]).toBe(frame);
    live.apply([{ id: 'speed', path: 'Value', value: '100' }]);
    expect(disposed).toHaveBeenCalled();
    expect(frame.parent).toBeNull();
  });

  it('I4: the name rule takes the nearest value and none inside a nested mechanism', async () => {
    const doc = new DOMParser().parseFromString(readFixture('cell.aml'), 'application/xml');
    const byId = (id: string) => [...doc.getElementsByTagName('InternalElement')].find(e => e.getAttribute('ID') === id)!;
    const flat = byId('flat-arm');
    flat.insertBefore(byId('nested-arm'), byId('flat-link2'));   // the nested arm now lies inside the flat arm
    const add = (parent: Element, xml: string) =>
      parent.insertBefore(new DOMParser().parseFromString(`<r xmlns="http://www.dke.de/CAEX">${xml}</r>`, 'application/xml').documentElement.firstElementChild!, parent.querySelector('InternalElement'));
    add(byId('nested-arm'), valueElement('j1', 'nested-j1', '10'));
    add(byId('flat-link2'), valueElement('j2', 'deep-j2', '20'));
    add(flat, valueElement('j2', 'near-j2', '30'));
    const cell = await buildCell(parseAml(new XMLSerializer().serializeToString(doc)), fixtureUrl('cell.aml'), newStore());

    const live = new Live(cell);
    const of = (arm: string, j: string) => live.sources.find(s => s.joint.mechanism.element.name === arm && s.joint.name === j)?.elementId;
    expect(of('FlatArm', 'j1')).toBeUndefined();
    expect(of('NestedArm', 'j1')).toBe('nested-j1');
    expect(of('FlatArm', 'j2')).toBe('near-j2');
  });

  it('I4: two values of the joint name equally near follow none and say so', async () => {
    const cell = await cellWith(valueElement('j1', 'one', '10') + valueElement('j1', 'two', '20'));
    const live = new Live(cell);

    expect(live.sources).toEqual([]);
    expect(live.problems.join()).toContain('j1');
  });

  it('I5: an alarm in an element without geometry frames the nearest element with geometry', async () => {
    const cell = await cellWith(`<InternalElement Name="Signals" ID="signals">${valueElement('Speed', 'speed', '1500') + alarm('SpeedHigh', 'speed', 'HighLimit', '1400', '700')}</InternalElement>`);
    const live = new Live(cell);

    const frame = live.frames()[0];
    expect(frame.userData.around).toBe('flat-arm');
    expect(new THREE.Box3().setFromObject(frame).isEmpty()).toBe(false);
  });

  it('M1: a limit changed meanwhile counts', async () => {
    const cell = await cellWith(valueElement('Speed', 'speed', '1300') + alarm('SpeedHigh', 'speed', 'HighLimit', '1400', '700'));
    const live = new Live(cell);

    live.apply([{ id: 'SpeedHigh-limit', path: 'Value', value: '1200' }]);
    expect(live.active().map(a => a.name)).toEqual(['SpeedHigh']);
  });

  it('M5: a geometry interface without a joint stays geometry, even when linked to a signal', async () => {
    const plain = await cellWith('');
    const cell = await cellWith(`${valueElement('Feed', 'feed', '5', `<ExternalInterface Name="Signal" ID="feed-signal" RefBaseClassPath="${SIGNAL}" />`)}
      <InternalLink Name="GeoFeed" RefPartnerSideA="flat-arm-geo" RefPartnerSideB="feed-signal" />`);

    const count = (c: Cell) => { let n = 0; c.world.traverse(o => { if ((o as THREE.Mesh).isMesh) n++; }); return n; };
    expect(count(cell)).toBe(count(plain));
  });

  it('M6: a value still empty at load is followed once it comes', async () => {
    const cell = await cellWith('<InternalElement Name="j1" ID="arm-j1"><Attribute Name="Value" /></InternalElement>');
    const live = new Live(cell);

    live.apply([{ id: 'arm-j1', path: 'Value', value: '15' }]);
    expect(joint(cell, 'j1').value).toBeCloseTo(15, 9);
  });

  it('M8: an alarm whose input is named by a NodeId only is named as not followed', async () => {
    const cell = await cellWith(valueElement('Speed', 'speed', '1500')
      + alarm('SpeedHigh', 'speed', 'HighLimit', '1400', '700').replace(/<Attribute Name="refNode">.*?<\/Attribute>/, '<Attribute Name="Value"><Value>ns=1;i=5</Value></Attribute>'));
    const live = new Live(cell);

    expect(live.problems.join()).toContain('SpeedHigh');
  });

  it('a state alarm follows the value its NormalState names', async () => {
    const cell = await cellWith(valueElement('Door', 'door', 'true') + valueElement('DoorNormal', 'door-normal', 'false')
      + alarm('DoorOpen', 'door', 'NormalValue', 'x', '800').replace(/<InternalElement Name="NormalValue" ID="DoorOpen-limit"><Attribute Name="Value"><Value>x<\/Value><\/Attribute><\/InternalElement>/,
        '<InternalElement Name="NormalState" ID="DoorOpen-limit"><Attribute Name="refNode"><Value>door-normal</Value></Attribute></InternalElement>'));
    const live = new Live(cell);

    expect(live.active().map(a => a.name)).toEqual(['DoorOpen']);
    live.apply([{ id: 'door-normal', path: 'Value', value: 'true' }]);
    expect(live.active()).toEqual([]);
  });
});

describe('values that come while no document is shown', () => {
  it('are kept only while loading, once per attribute', () => {
    const pending = new PendingValues();
    pending.add([{ id: 'a', path: 'Value', value: '1' }]);
    expect(pending.take()).toEqual([]);

    pending.loading = true;
    pending.add([{ id: 'a', path: 'Value', value: '1' }, { id: 'a', path: 'Value', value: '2' }, { id: 'b', path: 'Value', value: '3' }]);
    expect(pending.take()).toEqual([{ id: 'a', path: 'Value', value: '2' }, { id: 'b', path: 'Value', value: '3' }]);
    expect(pending.take()).toEqual([]);
  });
});

describe('motion', () => {
  // The joint's value element j1 with a Motion child; times are wall-clock ms passed in.
  const withMotion = (value: string, motion: string) =>
    valueElement('j1', 'arm-j1', value, valueElement('Motion', 'arm-j1-m', motion));
  const motion = (text: string) => ({ id: 'arm-j1-m', path: 'Value', value: text });
  const value = (text: string) => ({ id: 'arm-j1', path: 'Value', value: text });

  it('a Motion moves the joint over its duration', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;1000;10000')], 10000);
    expect(live.tick(10500)).toBe(true);
    expect(joint(cell, 'j1').value).toBeCloseTo(45, 9);
    live.tick(11000);
    expect(joint(cell, 'j1').value).toBeCloseTo(90, 9);
    expect(live.tick(11001)).toBe(false);
  });

  it('a late Motion is joined where it is now', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;1000;10000')], 10800);
    live.tick(10800);
    expect(joint(cell, 'j1').value).toBeCloseTo(72, 9);
  });

  it('a start in the future holds the joint until then', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;1000;20000')], 10000);
    expect(live.tick(15000)).toBe(false);
    expect(joint(cell, 'j1').value).toBeCloseTo(0, 9);
    live.tick(20500);
    expect(joint(cell, 'j1').value).toBeCloseTo(45, 9);
  });

  it('a Motion without a start starts when it arrives', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;1000')], 10000);
    live.tick(10250);
    expect(joint(cell, 'j1').value).toBeCloseTo(22.5, 9);
  });

  it('Factor, Offset and the limits apply to the target', async () => {
    const cell = await cellWith(linked('2').replace(`${attr('Value', '5')}`, `${attr('Value', '0')}${valueElement('Motion', 'feed-m', '')}`));
    const live = new Live(cell, 9000);

    live.apply([{ id: 'feed-m', path: 'Value', value: '100;0;10000' }], 10000);
    live.tick(10000);
    expect(joint(cell, 'j2').value).toBeCloseTo(135, 9);
  });

  it('plain values are held during a motion and 1.5 s after it', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;1000;10000')], 10000);
    live.apply([value('30')], 10500);
    live.tick(10500);
    expect(joint(cell, 'j1').value).toBeCloseTo(45, 9);
    live.tick(11000);
    live.apply([value('40')], 12000);
    expect(joint(cell, 'j1').value).toBeCloseTo(90, 9);
    live.apply([value('50')], 12600);
    expect(joint(cell, 'j1').value).toBeCloseTo(50, 9);
  });

  it('a Motion over at load time is ignored', async () => {
    const cell = await cellWith(withMotion('10', '90;1000;1000'));
    const live = new Live(cell, 50000);

    expect(live.tick(50000)).toBe(false);
    expect(joint(cell, 'j1').value).toBeCloseTo(10, 9);
  });

  it('a Motion still running at load is joined', async () => {
    const cell = await cellWith(withMotion('0', '90;1000;49500'));
    const live = new Live(cell, 50000);

    live.tick(50000);
    expect(joint(cell, 'j1').value).toBeCloseTo(45, 9);
  });

  it('a Motion that does not parse leaves the joint and is named once', async () => {
    const cell = await cellWith(withMotion('30', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('abc;x')], 10000);
    live.apply([motion('abc;y')], 10100);
    expect(live.tick(10100)).toBe(false);
    expect(joint(cell, 'j1').value).toBeCloseTo(30, 9);
    expect(live.problems.filter(p => p.includes('Motion'))).toHaveLength(1);
  });

  it('Glide moves over the time since the previous value', async () => {
    const cell = await cellWith(valueElement('j1', 'arm-j1', '0'));
    const live = new Live(cell, 0);
    live.glide = true;

    live.apply([value('0')], 1000);
    live.apply([value('100')], 2000);
    expect(joint(cell, 'j1').value).toBeCloseTo(0, 9);
    live.tick(2500);
    expect(joint(cell, 'j1').value).toBeCloseTo(50, 9);
    live.tick(3000);
    expect(joint(cell, 'j1').value).toBeCloseTo(100, 9);
  });

  it('Glide takes at most 2 s, the first value after loading jumps, and Jump sets at once', async () => {
    const cell = await cellWith(valueElement('j1', 'arm-j1', '0'));
    const live = new Live(cell, 0);
    live.glide = true;

    live.apply([value('20')], 1000);
    expect(joint(cell, 'j1').value).toBeCloseTo(20, 9);
    live.apply([value('120')], 10000);
    live.tick(11000);
    expect(joint(cell, 'j1').value).toBeCloseTo(70, 9);
    live.glide = false;
    live.apply([value('-10')], 11000);
    expect(joint(cell, 'j1').value).toBeCloseTo(-10, 9);
    expect(live.tick(11001)).toBe(false);
  });

  it('a motion announced to start after the running one follows it (review I2)', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 900);

    live.apply([motion('90;1000;1000')], 1000);
    live.apply([motion('0;1000;2000')], 1500);
    live.tick(1750);
    expect(joint(cell, 'j1').value).toBeCloseTo(67.5, 9);
    live.tick(2000);
    expect(joint(cell, 'j1').value).toBeCloseTo(90, 9);
    live.tick(2500);
    expect(joint(cell, 'j1').value).toBeCloseTo(45, 9);
  });

  it('the same Motion text again does not restart the motion (review M4)', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 900);

    live.apply([motion('90;1000;1000')], 1000);
    live.apply([motion('90;1000;1000')], 1250);
    live.tick(1500);
    expect(joint(cell, 'j1').value).toBeCloseTo(45, 9);
  });

  it('stop ends the motion of a joint where the hand put it', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;1000;10000')], 10000);
    cell.setJoint(joint(cell, 'j1'), 5);
    live.stop(joint(cell, 'j1'));
    expect(live.tick(10500)).toBe(false);
    expect(joint(cell, 'j1').value).toBeCloseTo(5, 9);
  });
});

describe('motion with a start position', () => {
  // Motion as target;durationMs;startMs;from: the plant says where the run began, so a run the
  // sampling saw only after its end can still be shown.
  const withMotion = (value: string, motion: string) =>
    valueElement('j1', 'arm-j1', value, valueElement('Motion', 'arm-j1-m', motion));
  const motion = (text: string) => ({ id: 'arm-j1-m', path: 'Value', value: text });
  const value = (text: string) => ({ id: 'arm-j1', path: 'Value', value: text });

  it('a run over when it arrives is played from its start position from that moment', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;800;10000;30')], 11000);
    live.tick(11000);
    expect(joint(cell, 'j1').value).toBeCloseTo(30, 9);
    live.tick(11400);
    expect(joint(cell, 'j1').value).toBeCloseTo(60, 9);
    live.tick(11800);
    expect(joint(cell, 'j1').value).toBeCloseTo(90, 9);
    expect(live.tick(11801)).toBe(false);
  });

  it('a run still going is joined between its start position and its target', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;1000;10000;50')], 10500);
    live.tick(10500);
    expect(joint(cell, 'j1').value).toBeCloseTo(70, 9);
  });

  it('a newer Motion counts while an older run is played', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;800;10000;30')], 11000);
    live.apply([motion('0;500;11100;80')], 11200);
    live.tick(11200);
    expect(joint(cell, 'j1').value).toBeCloseTo(64, 9);
  });

  it('a run that ended more than 2 s before it arrives jumps to its target', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;800;7000;30')], 11000);
    live.tick(11000);
    expect(joint(cell, 'j1').value).toBeCloseTo(90, 9);
  });

  it('plain values are held while the played run goes and 1.5 s after it', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;800;10000;30')], 11000);
    live.tick(11800);
    live.apply([value('10')], 13200);
    expect(joint(cell, 'j1').value).toBeCloseTo(90, 9);
    live.apply([value('20')], 13400);
    expect(joint(cell, 'j1').value).toBeCloseTo(20, 9);
  });

  it('a queued run begins at its start position', async () => {
    const cell = await cellWith(withMotion('0', ''));
    const live = new Live(cell, 900);

    live.apply([motion('90;1000;1000')], 1000);
    live.apply([motion('0;1000;2000;80')], 1500);
    live.tick(2000);
    expect(joint(cell, 'j1').value).toBeCloseTo(80, 9);
    live.tick(2500);
    expect(joint(cell, 'j1').value).toBeCloseTo(40, 9);
  });

  it('at load a run on its way is joined from its start position, one over is ignored', async () => {
    const going = await cellWith(withMotion('0', '90;1000;49500;50'));
    new Live(going, 50000).tick(50000);
    expect(joint(going, 'j1').value).toBeCloseTo(70, 9);

    const over = await cellWith(withMotion('10', '90;800;49000;30'));
    expect(new Live(over, 50000).tick(50000)).toBe(false);
    expect(joint(over, 'j1').value).toBeCloseTo(10, 9);
  });

  it('Factor, Offset and the limits apply to the start position', async () => {
    const cell = await cellWith(linked('2').replace(`${attr('Value', '5')}`, `${attr('Value', '0')}${valueElement('Motion', 'feed-m', '')}`));
    const live = new Live(cell, 9000);

    live.apply([{ id: 'feed-m', path: 'Value', value: '60;1000;10000;10' }], 10500);
    live.tick(10500);
    expect(joint(cell, 'j2').value).toBeCloseTo(70, 9);
  });

  it('a start position that is no number leaves the joint and is named', async () => {
    const cell = await cellWith(withMotion('30', ''));
    const live = new Live(cell, 9000);

    live.apply([motion('90;800;10000;x')], 10200);
    expect(live.tick(10200)).toBe(false);
    expect(joint(cell, 'j1').value).toBeCloseTo(30, 9);
    expect(live.problems.some(p => p.includes('target;durationMs;startMs;from'))).toBe(true);
  });
});
