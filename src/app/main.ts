// Viewer page: instance hierarchy on the left, 3D view in the middle, details and joint
// sliders on the right. Selection works both ways between tree and view.
//
// On its own, the page opens ?aml=<url> (default data/robotcell/AmlDocument.aml).
// Inside a host (the AutomationML Editor plugin) it waits for the host to send the
// document, leaves the tree to the editor, and reports selections back (see host.ts).
import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { parseAml, type AmlDocument, type AmlElement } from '../aml/reader';
import { ColladaStore, decodeName } from '../collada/store';
import { WorkerPool } from '../collada/pool';
import { buildCell, elementOf, type Cell, type CellElement, type CellJoint, type Mechanism } from '../scene/cell';
import { isHosted, onHostMessage, post } from './host';
import { Live, PendingValues, type ValueChange } from '../scene/live';
import { shownInWorld } from '../scene/parts';

const $ = (id: string) => document.getElementById(id)!;

// ---- 3D setup (Z up, metres) ------------------------------------------------------------
const canvas = $('view') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
camera.up.set(0, 0, 1);
camera.position.set(8, -14, 9);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(10, -15, 25);
scene.add(sun);
let grid: THREE.GridHelper | null = null;

// The view is drawn when something changed, not in every frame: inside the editor it may
// stay open for hours, and a large cell keeps the GPU busy.
let dirty = true;
function redraw() { dirty = true; }
controls.addEventListener('change', redraw);
THREE.DefaultLoadingManager.onProgress = redraw;               // textures arrive after the scene
THREE.DefaultLoadingManager.onLoad = redraw;

function setTheme(theme: 'dark' | 'light') {
  document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark';
  scene.background = new THREE.Color(dark ? 0x23262d : 0xe9ecf1);
  if (grid) { scene.remove(grid); grid.dispose(); }
  grid = new THREE.GridHelper(40, 40, dark ? 0x4a4f59 : 0xb9bec8, dark ? 0x353a43 : 0xd3d7de);
  grid.rotation.x = Math.PI / 2;
  scene.add(grid);
  redraw();
}
setTheme(matchMedia('(prefers-color-scheme: dark)').matches && !isHosted ? 'dark' : 'light');

function resize() {
  const { clientWidth: w, clientHeight: h } = canvas.parentElement!;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  redraw();
}
new ResizeObserver(resize).observe(canvas.parentElement!);
renderer.setAnimationLoop(() => {
  controls.update();
  // Joints on their way are placed from the clock; a hidden page draws nothing and is right on return.
  if (live?.tick()) {
    for (const s of live.sources) shownSliders.get(s.joint)?.();
    updateHelper();
    dirty = true;
  }
  if (!dirty) return;
  dirty = false;
  renderer.render(scene, camera);
});

function focus(object: THREE.Object3D, factor = 1.6) {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3()).length();
  const dir = camera.position.clone().sub(controls.target).normalize();
  controls.target.copy(center);
  camera.position.copy(center).addScaledVector(dir, Math.max(size * factor, 0.5));
  redraw();
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

// ---- State --------------------------------------------------------------------------------
let cell: Cell | null = null;
const rows = new Map<string, { row: HTMLElement; box: HTMLElement; el: AmlElement }>();
let selected: string | null = null;
let helper: THREE.BoxHelper | null = null;
/** Joints following values and alarm frames of the document shown; values that came while it loaded. */
let live: Live | null = null;
/** How many problems the live values had when the document was shown; later ones go to the live part of the status line. */
let liveProblemsAtLoad = 0;
const pendingValues = new PendingValues();
/** The sliders shown, to follow their joints when values move them. */
const shownSliders = new Map<CellJoint, () => void>();
/** Inside the editor: the element the editor has selected, shown again after every load. */
let hostSelection: string | null = null;

// ---- Tree ---------------------------------------------------------------------------------
function badgeFor(el: AmlElement) {
  const entry = cell!.elements.get(el.id);
  if (cell!.mechanisms.some(m => m.element === el)) return '<span class="badge kin">joints</span>';
  if (entry?.instance) return '<span class="badge geo">3D</span>';
  if (entry?.mapped) return '<span class="badge impl">part</span>';
  return '';
}

function buildTree(aml: AmlDocument) {
  const tree = $('tree');
  tree.innerHTML = '';
  rows.clear();
  const make = (el: AmlElement, parentBox: HTMLElement, depth: number) => {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<span class="twist">${el.children.length ? (depth < 2 ? '▾' : '▸') : ''}</span><span class="name"></span> ${badgeFor(el)}`;
    row.querySelector('.name')!.textContent = el.name;
    row.title = el.roles.join(', ');
    parentBox.appendChild(row);
    const box = document.createElement('div');
    box.className = 'children';
    box.hidden = depth >= 2;
    parentBox.appendChild(box);
    rows.set(el.id, { row, box, el });
    row.querySelector('.twist')!.addEventListener('click', ev => { ev.stopPropagation(); toggle(el.id); });
    row.addEventListener('click', () => select(el.id, { fromTree: true }));
    row.addEventListener('dblclick', () => { const e = cell?.elements.get(el.id); if (e) focus(e.mapped ?? e.group); });
    for (const c of el.children) make(c, box, depth + 1);
  };
  for (const ih of aml.hierarchies) for (const el of ih.children) make(el, tree, 0);
}

function toggle(id: string, open?: boolean) {
  const r = rows.get(id);
  if (!r || !r.el.children.length) return;
  r.box.hidden = open === undefined ? !r.box.hidden : !open;
  r.row.querySelector('.twist')!.textContent = r.box.hidden ? '▸' : '▾';
}

$('search').addEventListener('input', ev => {
  if (!cell) return;
  const q = (ev.target as HTMLInputElement).value.trim().toLowerCase();
  const visit = (el: AmlElement): boolean => {
    const kids = el.children.map(visit).some(Boolean);
    const hit = !q || el.name.toLowerCase().includes(q) || kids;
    rows.get(el.id)!.row.style.display = hit ? '' : 'none';
    if (q && kids) toggle(el.id, true);
    return hit;
  };
  for (const ih of cell.aml.hierarchies) ih.children.forEach(visit);
});

// ---- Selection ----------------------------------------------------------------------------
function hasGeometry(object: THREE.Object3D) { let found = false; object.traverse(o => { if ((o as THREE.Mesh).isMesh) found = true; }); return found; }

/**
 * Selects an element in tree, view and details. A selection made here is reported to the
 * host; one that came from the host is not sent back.
 */
function select(id: string | null, { fromTree = false, fromHost = false } = {}) {
  const changed = id !== selected;
  if (selected) rows.get(selected)?.row.classList.remove('selected');
  selected = id;
  if (helper) { scene.remove(helper); helper.dispose(); helper = null; }
  redraw();
  const entry = id ? cell?.elements.get(id) : undefined;
  if (!fromHost && changed) {
    post({ type: 'selected', id: entry ? id : null });
    if (entry) hostSelection = id;
  }
  if (!entry) { selected = null; $('details').innerHTML = '<div class="sub">Nothing selected.</div>'; return; }
  const r = rows.get(entry.el.id);
  if (r) {
    r.row.classList.add('selected');
    for (let p = r.el.parent; p; p = p.parent) toggle(p.id, true);
    if (!fromTree && !isHosted) r.row.scrollIntoView({ block: 'center' });
  }
  const object = entry.mapped ?? (entry.instance || hasGeometry(entry.group) ? entry.group : null);
  if (object) { helper = new THREE.BoxHelper(object, 0x2f6fdb); scene.add(helper); updateHelper(); }
  showDetails(entry);
}

/** The selection frame fits its element again, and is not shown while the element is hidden (a free part). */
function updateHelper() {
  if (!helper) return;
  helper.update();
  helper.visible = !!helper.object && shownInWorld(helper.object);
}

function mechanismFor(el: AmlElement): Mechanism | undefined {
  return cell!.mechanisms.find(m => m.element === el)
    ?? cell!.mechanisms.find(m => { for (let p = el.parent; p; p = p.parent) if (m.element === p) return true; return false; });
}

function showDetails(entry: CellElement) {
  const el = entry.el;
  const rowsHtml: string[] = [];
  const add = (k: string, v: unknown) => rowsHtml.push(`<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`);
  add('ID', el.id);
  if (el.roles.length) add('Role', el.roles.join(', '));
  if (el.systemUnit) add('System unit class', el.systemUnit);
  if (el.frame) add('Frame', `x ${el.frame.x}, y ${el.frame.y}, z ${el.frame.z} m; rx ${el.frame.rx}, ry ${el.frame.ry}, rz ${el.frame.rz}°`);
  for (const c of el.collada) add(`COLLADA (${c.refType})`, c.uri + (c.target ? ` → ${c.target}` : ''));
  for (const a of el.attachments) add('Attachment', a.name);
  for (const a of el.attributes.filter(a => a.name !== 'Frame')) add(a.name ?? '', a.value ?? a.children.map(c => `${c.name}=${c.value}`).join(', '));
  const details = $('details');
  details.innerHTML = `<h2>${esc(el.name)}</h2><div class="sub">${el.children.length} children</div><table>${rowsHtml.join('')}</table>`;
  const mech = mechanismFor(el);
  if (mech) details.appendChild(jointPanel(mech));
}

// ---- Joints -------------------------------------------------------------------------------
/** Joints that can move: collada_urdf writes URDF's fixed joints as revolute ones from 0 to 0. */
const movable = (mech: Mechanism) => mech.joints.filter(j => !(j.min !== null && j.max !== null && j.min === j.max));

function jointPanel(mech: Mechanism) {
  const box = document.createElement('div');
  shownSliders.clear();
  const joints = movable(mech);
  const main = joints.filter(j => /(^|_)(joint|axis|achse)[ _]?\d+$/i.test(j.name));
  const primary = main.length ? main : joints.slice(0, 12);
  const rest = joints.filter(j => !primary.includes(j));
  box.innerHTML = `<div class="section-title" style="padding-left:0">Joints of ${esc(mech.element.name)}</div>`;
  primary.forEach(j => box.appendChild(slider(j)));
  if (rest.length) {
    const more = document.createElement('details');
    more.innerHTML = `<summary>${rest.length} further joints</summary>`;
    rest.forEach(j => more.appendChild(slider(j)));
    box.appendChild(more);
  }
  const reset = document.createElement('button');
  reset.textContent = 'Back to stored pose';
  reset.addEventListener('click', () => { cell!.resetJoints(mech); updateHelper(); live?.updateFrames(); redraw(); if (selected) showDetails(cell!.elements.get(selected)!); });
  box.appendChild(reset);
  return box;
}

/**
 * A slider in degrees or millimetres. Values of slide joints are in the file's units
 * (millimetres in the robot cell, metres in files from OpenRAVE or URDF), shown in mm.
 */
function slider(j: CellJoint) {
  const revolute = j.type === 'revolute';
  const scale = revolute ? 1 : (j.mechanism.entry.doc?.unit ?? 1) * 1000;
  const unit = revolute ? '°' : ' mm';
  const span = revolute ? 180 : 1000;
  const shown = (x: number) => x * scale;
  const min = j.min !== null ? shown(j.min) : shown(j.initial) - span;
  const max = j.max !== null ? shown(j.max) : shown(j.initial) + span;
  const fmt = (x: number) => `${+x.toFixed(1)}${unit}`;
  const div = document.createElement('div');
  div.className = 'joint';
  div.innerHTML = `<label><span>${esc(j.name)}</span><span class="v"></span></label>
    <input type="range" min="${Math.min(min, shown(j.value))}" max="${Math.max(max, shown(j.value))}" step="${max - min < 20 ? 0.01 : 0.1}" value="${shown(j.value)}">
    <div class="limits"><span>${fmt(min)}</span><span>stored ${fmt(shown(j.initial))}</span><span>${fmt(max)}</span></div>`;
  const v = div.querySelector('.v')!;
  const input = div.querySelector('input')!;
  v.textContent = fmt(shown(j.value));
  const source = live?.sources.find(s => s.joint === j);
  if (source) {
    const tag = document.createElement('span');
    tag.className = 'source';
    tag.textContent = `\u26D3 ${source.label}`;
    tag.title = source.how === 'link'
      ? `Follows the value of ${source.label} (linked; x ${source.factor} + ${source.offset})`
      : `Follows the value of ${source.label} (same name)`;
    div.querySelector('label')!.insertBefore(tag, v);
  }
  shownSliders.set(j, () => { input.value = String(shown(j.value)); v.textContent = fmt(shown(j.value)); });
  input.addEventListener('input', () => {
    live?.stop(j);
    cell!.setJoint(j, +input.value / scale);
    v.textContent = fmt(+input.value);
    updateHelper();
    live?.updateFrames();
    redraw();
  });
  return div;
}

function buildMechanismList() {
  const box = $('mechs');
  box.innerHTML = '';
  for (const m of cell!.mechanisms) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<span class="name"></span> <span class="badge kin">${movable(m).length}</span>`;
    row.querySelector('.name')!.textContent = m.element.name;
    row.addEventListener('click', () => select(m.element.id));
    row.addEventListener('dblclick', () => focus(m.entry.group));
    box.appendChild(row);
  }
}

// ---- Picking ------------------------------------------------------------------------------
const raycaster = new THREE.Raycaster();
// Lines and points are hit within this distance in their file's units (default 1, which is
// a metre in many files); faces go first anyway.
raycaster.params.Line.threshold = 0.01;
raycaster.params.Points.threshold = 0.01;
let down: [number, number] | null = null;
canvas.addEventListener('pointerdown', ev => { down = [ev.clientX, ev.clientY]; });
function pick(ev: MouseEvent) {
  if (!cell) return null;
  const rect = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObject(cell.world, true).filter(h => shownInWorld(h.object));   // hidden parts are not picked
  const hit = hits.find(h => (h.object as THREE.Mesh).isMesh) ?? hits[0];
  return hit ? elementOf(hit.object) : null;
}
canvas.addEventListener('pointerup', ev => {
  if (!down || Math.hypot(ev.clientX - down[0], ev.clientY - down[1]) > 4) return;
  const id = pick(ev);
  // Inside the editor, the editor's tree holds the selection: a click on empty space
  // does not clear it there, so it does not clear it here either.
  if (id || !isHosted) select(id);
});
canvas.addEventListener('dblclick', ev => {
  const id = pick(ev);
  const e = id ? cell?.elements.get(id) : undefined;
  if (e) focus(e.mapped ?? e.group);
});

// ---- Loading ------------------------------------------------------------------------------

/**
 * Frees the GPU and memory of the scene shown so far: geometries and materials of meshes,
 * lines and points, and the materials' textures. Copies share them.
 */
function disposeCell() {
  if (!cell) return;
  select(null, { fromHost: true });
  scene.remove(cell.world);
  const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>(), textures = new Set<THREE.Texture>();
  cell.world.traverse(o => {
    const m = o as THREE.Mesh;
    if (m.geometry) geometries.add(m.geometry);
    if (m.material) for (const mat of [m.material].flat()) materials.add(mat);
  });
  for (const mat of materials) for (const value of Object.values(mat)) if ((value as THREE.Texture | null)?.isTexture) textures.add(value);
  geometries.forEach(g => g.dispose());
  materials.forEach(m => m.dispose());
  textures.forEach(t => t.dispose());
  cell = null;
  live?.dispose();
  live = null;
  (window as unknown as { live: Live | null }).live = null;
  shownSliders.clear();
  (window as unknown as { cell: Cell | null }).cell = null;
  $('tree').innerHTML = '';
  $('mechs').innerHTML = '';
  $('motion-switch').hidden = true;
  $('status').textContent = '';
  redraw();
}

let opening = 0;
/** The load in progress: a newer document stops it, so that loads do not pile up. */
let loading: { pool?: WorkerPool; progress: ReturnType<typeof setInterval> } | null = null;

function stopLoading() {
  if (!loading) return;
  clearInterval(loading.progress);
  loading.pool?.dispose();                                // its files fail at once; nothing is reported for them
  loading = null;
}

function showWaiting(text: string) {
  $('loading').style.display = '';
  $('loading-text').textContent = text;
  ($('loading-bar') as HTMLElement).style.width = '0';
}

/**
 * Shows an AML document. `amlUrl` is where the text came from, or would have come from:
 * COLLADA references are resolved against it. `hostTicket` goes back with "loaded";
 * `drive` is the drive the host serves (see buildCell).
 */
async function openDocument(amlText: string, amlUrl: string, { hostTicket, drive }: { hostTicket?: number; drive?: string | null } = {}) {
  const ticket = ++opening;
  stopLoading();
  disposeCell();
  pendingValues.loading = true;
  showWaiting('Reading the document…');
  const t0 = performance.now();
  const pool = typeof Worker !== 'undefined' ? new WorkerPool() : undefined;
  const store = new ColladaStore({ offload: pool });
  const progress = setInterval(() => {
    const known = store.known, done = store.stats.files;
    $('loading-text').textContent = `Loading COLLADA files: ${done} of ${known} (${(store.stats.bytes / 1e6).toFixed(0)} MB)`;
    ($('loading-bar') as HTMLElement).style.width = known ? `${((100 * done) / known).toFixed(0)}%` : '0';
  }, 150);
  const mine = { pool, progress };
  loading = mine;
  try {
    const aml = parseAml(amlText);
    $('file').textContent = `${decodeName(amlUrl.split('/').pop() ?? '')} · CAEX ${aml.schemaVersion}`;
    const built = await buildCell(aml, amlUrl, store, { drive });
    if (ticket !== opening) return;                       // a newer document was sent meanwhile
    cell = built;
    (window as unknown as { cell: Cell }).cell = cell;   // for the console and browser tests
    scene.add(cell.world);
    live = new Live(cell);
    liveProblemsAtLoad = live.problems.length;
    (window as unknown as { live: Live }).live = live;   // for the console and the probe
    showMotionSwitch();
    pendingValues.loading = false;
    const meanwhile = pendingValues.take();
    if (meanwhile.length) live.apply(meanwhile);
    focus(cell.world, 0.9);
    buildTree(aml);
    buildMechanismList();
    let tris = 0;
    cell.world.traverse(o => {
      const g = (o as THREE.Mesh).isMesh ? (o as THREE.Mesh).geometry : null;
      if (g) tris += (g.index?.count ?? g.attributes.position?.count ?? 0) / 3;
    });
    const issues = [...new Set([...store.stats.missing, ...cell.problems, ...live.problems])];
    const seconds = (performance.now() - t0) / 1000;
    // Two parts: the counts give way in a narrow panel, the live part (it changes) stays whole.
    $('status').innerHTML = '<span class="counts">' + [
      `${aml.byId.size} elements`,
      `${store.stats.files} COLLADA files, ${(store.stats.bytes / 1e6).toFixed(0)} MB${pool ? `, ${pool.size} workers` : ''}`,
      `${Math.round(tris).toLocaleString()} triangles`,
      `${cell.mechanisms.length} mechanisms, ${cell.attachments.length} attached parts`,
      `ready in ${seconds.toFixed(1)} s`,
      issues.length ? `<span style="color:var(--warn)" title="${esc(issues.slice(0, 30).join('\n'))}">${issues.length} problems</span>` : 'no problems',
    ].join(' · ') + '</span><span id="live-status"></span>';
    showLiveStatus();
    afterSwaps();
    $('loading').style.display = 'none';
    redraw();
    post({
      type: 'loaded',
      ticket: hostTicket,
      summary: {
        elements: aml.byId.size, files: store.stats.files, megabytes: Math.round(store.stats.bytes / 1e6),
        triangles: Math.round(tris), mechanisms: cell.mechanisms.length, attached: cell.attachments.length, seconds: +seconds.toFixed(1),
      },
      problems: issues.slice(0, 200),
    });
    // What the editor selected before or while loading.
    if (isHosted && hostSelection) select(hostSelection, { fromHost: true });
  } catch (e) {
    if (ticket !== opening) return;
    console.error(e);
    pendingValues.loading = false;                          // nothing will take them
    pendingValues.take();
    $('loading-text').textContent = `Failed: ${(e as Error).message}`;
    post({ type: 'error', message: `Could not show the document: ${(e as Error).message}` });
  } finally {
    clearInterval(progress);
    pool?.dispose();
    if (loading === mine) loading = null;
  }
}

/** Values of the document changed: joints that follow them move, alarm frames change. */
function takeValues(changes: ValueChange[]) {
  if (!live) {
    pendingValues.add(changes);                             // kept only while a document loads
    return;
  }
  live.apply(changes);
  for (const s of live.sources) shownSliders.get(s.joint)?.();
  updateHelper();
  showLiveStatus();
  redraw();
  afterSwaps();
}

/** Template swaps of free parts load their node first; then the view and the status line follow. */
function afterSwaps() {
  const shown = live;
  shown?.parts.settled().then(() => {
    if (live !== shown) return;
    updateHelper();
    showLiveStatus();
    redraw();
  });
}

// ---- Without motion data: Jump or Glide ----------------------------------------------------
const MOTION_KEY = 'aml3d.withoutMotion';
function storedGlide(): boolean {
  try { return localStorage.getItem(MOTION_KEY) === 'glide'; } catch { return false; }
}
/** The switch, shown while some joint follows a value that announces no motions. */
function showMotionSwitch() {
  const box = $('motion-switch');
  box.hidden = !live?.sources.some(s => !s.motionId);
  if (live) live.glide = storedGlide();
  for (const b of box.querySelectorAll('button')) b.classList.toggle('on', (b.dataset.mode === 'glide') === storedGlide());
}
for (const b of $('motion-switch').querySelectorAll('button')) {
  b.addEventListener('click', () => {
    try { localStorage.setItem(MOTION_KEY, b.dataset.mode!); } catch { /* the choice lasts this page only */ }
    if (live) live.glide = b.dataset.mode === 'glide';
    for (const o of $('motion-switch').querySelectorAll('button')) o.classList.toggle('on', o === b);
  });
}

/** "Live: 3 joints follow values · alarm: Speed too high" at the end of the status line. */
function showLiveStatus() {
  const box = document.getElementById('live-status');
  if (!box || !live) return;
  const alarms = live.active();
  const parts: string[] = [];
  if (live.sources.length) parts.push(`${live.sources.length} joint${live.sources.length === 1 ? '' : 's'} follow${live.sources.length === 1 ? 's' : ''} values`);
  const free = live.parts.parts.length;
  if (free) parts.push(`${free} part${free === 1 ? '' : 's'} follow${free === 1 ? 's' : ''} values`);
  const later = live.problems.slice(liveProblemsAtLoad);
  if (later.length) parts.push(`<span style="color:var(--warn)" title="${esc(later.slice(-30).join('\n'))}">${later.length} value problem${later.length === 1 ? '' : 's'}</span>`);
  if (alarms.length) parts.push(`<span style="color:${alarms[0].color === 'red' ? '#e0201c' : '#f08c00'}">${alarms.length === 1 ? `alarm: ${esc(alarms[0].message)}` : `${alarms.length} alarms`}</span>`);
  box.innerHTML = parts.length ? ` · Live: ${parts.join(' · ')}` : '';
}

/** No document (the editor closed it). */
function clearDocument() {
  ++opening;
  stopLoading();
  disposeCell();
  pendingValues.loading = false;
  pendingValues.take();
  hostSelection = null;
  $('file').textContent = '';
  showWaiting('Waiting for a document…');
}

if (isHosted) {
  document.body.classList.add('embedded');
  $('loading-text').textContent = 'Waiting for a document…';
  window.addEventListener('error', e => post({ type: 'error', message: String(e.message) }));
  window.addEventListener('unhandledrejection', e => post({ type: 'error', message: String((e.reason as Error)?.message ?? e.reason) }));
  onHostMessage(message => {
    if (message.type === 'open') {
      hostSelection = null;                                   // the host sends its selection after the document
      pendingValues.take();                                   // the text holds the values as they are now
      openDocument(message.aml, new URL(message.name, message.base).href, { hostTicket: message.ticket, drive: message.drive });
    }
    else if (message.type === 'clear') clearDocument();
    else if (message.type === 'select') {
      hostSelection = message.id;
      if (cell) select(message.id, { fromHost: true });   // else after loading
    } else if (message.type === 'setTheme') setTheme(message.theme);
    else if (message.type === 'values') takeValues(message.changes);
  });
  post({ type: 'ready', url: location.href });
} else {
  const url = new URL(new URLSearchParams(location.search).get('aml') || 'data/robotcell/AmlDocument.aml', location.href).href;
  fetch(url)
    .then(r => { if (!r.ok) throw new Error(`${r.status} ${url}`); return r.text(); })
    .then(text => openDocument(text, url))
    .catch(e => { $('loading-text').textContent = `Failed: ${(e as Error).message}`; });
}
