# Free parts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Elements follow live `Pose`, `Visible` and `Template` values, run announced paths on time, and ride on carriers.

**Architecture:** The timing rules joints already follow (repeated text, late join, queued next, hold) move into `src/scene/timing.ts` so joints and parts share one copy. A new `FreeParts` in `src/scene/parts.ts` finds parts at load, places their groups (local matrix in the parent element's group; riders composed from their carrier, a sibling), runs paths, hides and swaps templates. `Live` owns it and passes value changes and ticks on; `main.ts` counts parts, keeps hidden parts out of picking and the selection frame.

**Tech Stack:** TypeScript, three.js 0.186.1, vitest.

**Spec:** `docs/superpowers/specs/2026-12-10-free-parts-design.md`

## Global Constraints

- Pose `x;y;z;rx;ry;rz[;Carrier]`: metres, degrees, read exactly as `Frame` (`frameMatrix(f, cell.frameOrder)`), relative to the parent element; the 7th field is the name of a sibling free part.
- Motion under Pose: `startMs;durationMs;P0;…;Pn`, P = `x,y,z,rx,ry,rz`; empty startMs = when the text arrives; constant speed by path length; rotation slerped per segment; a path without length gives each segment the same time.
- HOLD_MS = 1500 for plain Poses after a path, as for joints. No Glide for poses.
- Visible: `true`/`false` (case-insensitive, also `1`/`0`); absent or empty = shown.
- Template: node id in the file of the element's explicit COLLADAInterface; empty = the refURI node.
- Problems: once per element, pushed to `Live.problems` (the status line shows later ones).
- Commits: one line, English, imperative, with scope; no Co-Authored-By, no AI mention (CLAUDE.md).

## Review Focus

1. A riding Pose and its set-down path arriving in either order end with the part riding after the path (spec "Riding"); Task 3 tests both orders.
2. A carrier that is hidden, moved without a path, or itself riding: riders follow in the same tick (chain order), never one frame behind; Task 3 test "chain".
3. A Template swap that arrives twice quickly: the last one wins even though `doc.node` is async; Task 2 test.
4. Picking and the selection frame ignore hidden parts, including parts hidden through their carrier; Task 4.
5. A Pose with a carrier name that loops back (A on B, B on A): the second Pose is refused, named, nothing hangs; Task 3 test.

---

### Task 1: Shared timing rules

**Files:**
- Create: `src/scene/timing.ts`
- Modify: `src/scene/live.ts` (use it; behaviour unchanged)
- Test: `test/timing.test.ts`, existing `test/live.test.ts` stays green unchanged

**Interfaces:**
- Produces:
  ```ts
  export const HOLD_MS = 1500;
  export interface Timed { start: number; end: number }
  /** startText empty or missing → now; null when duration or start does not read or duration < 0. */
  export function parseTiming(startText: string | undefined, durationText: string | undefined, now: number): Timed | null;
  export class Timeline<K, R extends Timed> {
    constructor(begin: (k: K, run: R, at: number) => R);   // fills in where a run starts from, at the moment it begins
    readonly runs: Map<K, R>;
    fresh(id: string, text: string): boolean;               // false for empty or the same text as last time; records it
    announce(k: K, run: R, now: number, atLoad: boolean): boolean; // false if dropped (atLoad and over); queues if one runs and run.start > now, else begins now; extends hold to end + HOLD_MS
    held(k: K, now: number): boolean;
    promote(now: number): void;                             // queued runs whose start has come begin (begin(k, run, run.start))
    stop(k: K): void;                                       // drops run, queued run, hold
  }
  ```

- [ ] **Step 1: Write `test/timing.test.ts`**: `parseTiming('', '1000', 5)` → `{start: 5, end: 1005}`; `parseTiming('100', '-1', 5)` → null; `parseTiming('x', '10', 5)` → null; Timeline: `fresh` false for repeat and empty; `announce` at load of a run over → false and no run; queued run begins at its start via `promote` with `begin` called at `run.start`; `held` true until end + 1500, false after.
- [ ] **Step 2: Run** `npx vitest run test/timing.test.ts`. Expected: FAIL, module missing.
- [ ] **Step 3: Implement `timing.ts`; rewrite `Live.startMotion`, `tick`, `stop`, the hold check in `apply` on a `Timeline<CellJoint, Run>` whose `begin` sets `from = this.position(k, at)`.** Glide keeps writing `timeline.runs.set(...)` directly.
- [ ] **Step 4: Run** `npx vitest run`. Expected: all pass (110 + new).
- [ ] **Step 5: Commit** `refactor(live): share motion timing rules in timing.ts`

### Task 2: Free parts: Pose, Visible, Template, paths

**Files:**
- Create: `src/scene/parts.ts`
- Modify: `src/scene/cell.ts` (Cell gets `frameOrder: 'fixed' | 'moving'`), `src/scene/live.ts` (owns `parts`, forwards)
- Test: `test/parts.test.ts`

**Interfaces:**
- Consumes: Task 1 `Timeline`, `parseTiming`, `HOLD_MS`.
- Produces:
  ```ts
  export interface FreePart { entry: CellElement; label: string; poseId: string | null; visibleId: string | null; templateId: string | null; motionId: string | null }
  export class FreeParts {
    readonly parts: FreePart[];
    constructor(cell: Cell, valueOf: (id: string) => string | null, problems: string[], now?: number);
    apply(changedIds: Set<string>, now?: number): boolean;  // true if something must be drawn
    tick(now?: number): boolean;
    settled(): Promise<void>;                               // pending template swaps done (tests, probe)
  }
  // Live: readonly parts: FreeParts; apply passes the ids whose Value changed; tick returns joints || parts.
  ```
  A part is an element with a child named `Pose`, `Visible` or `Template` holding a `Value` attribute; `Motion` is the child of `Pose`.

- [ ] **Step 1: Write `test/parts.test.ts`** with a fixture built in the test (as `cellWith` in live.test.ts): element `Movables` (Frame x=10) holding `Part_A` and `Part_B`, each with an explicit COLLADAInterface `merge.dae#outer_a` and children `Pose`, `Visible`, `Template`, Pose with `Motion`. Tests:
  - `Pose "1;2;3;0;0;90"` at load: group position `[1,2,3]` in Movables, world x = 11; quaternion equals `frameMatrix` of the same frame.
  - `apply` of a new Pose moves the group at once; `"1,5;2;3;0;0;0"` leaves it and pushes one problem naming `Part_A` and `Pose`, a second bad text pushes none.
  - `Visible "false"` hides the group, `""` shows it.
  - `Template "outer_b"`: after `settled()`, bounds of the instance are 5 higher in z than with `outer_a`; `""` back to `outer_a`; `"nope"` keeps it, problem named. Two swaps applied back to back: the last wins.
  - Path `"1000;1000;0,0,0,0,0,0;3,0,0,0,0,0;3,1,0,0,0,90"` (length 4): at 1500 ms x = 2; at 1750 → `[3, 0, 0]`, rotation between; at 2000 → `[3,1,0]`, rz 90. Late at load (now = 1500): joined at x = 2. Future start: stands until then. Zero length path of two segments turning 0→90→180: halfway rz = 90.
  - Plain Pose during the path and within 1500 ms after the end is ignored; at end + 1600 it counts.
  - Repeated path text is no new path; a path announced during another starting later takes over at its start.
- [ ] **Step 2: Run** `npx vitest run test/parts.test.ts`. Expected: FAIL, module missing.
- [ ] **Step 3: Implement `FreeParts`** (no riding yet; a 7th field is ignored here). Path placement: cumulative segment lengths, find segment, lerp position, `Quaternion.slerpQuaternions` of the two points' `frameMatrix` rotations. Template: `doc.node(id)` then replace the instance's child with a clone; a per-part counter drops stale swaps. Hidden: `group.visible = false`. `Live` constructs `new FreeParts(cell, id => values.get(key(id,'Value')), this.problems, now)`.
- [ ] **Step 4: Run** `npx vitest run`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(live): free parts follow Pose, Visible, Template and paths`

### Task 3: Riding on carriers

**Files:**
- Modify: `src/scene/parts.ts`
- Test: `test/parts.test.ts` (`describe('riding')`)

**Interfaces:**
- Consumes: Task 2 `FreeParts`.
- Produces: no new API; a part's state gains `ride` and `pendingRide` (`{ carrier: FreePart; rel: Matrix4; since: number }`).

- [ ] **Step 1: Write the riding tests** (Part_B rides on Part_A):
  - `Part_B Pose "0.1;0;0.05;0;0;0;Part_A"`, then Part_A runs a path with a 90° turn: at every tick Part_B's world matrix equals Part_A's world × rel (within 1e-9).
  - Part_A hidden → Part_B hidden; shown again → shown.
  - Lift off: a path for Part_B whose start is after the riding Pose arrived ends the ride from its start; Part_A moving afterwards leaves Part_B.
  - Set down, Pose first: riding Pose at t=0, then (t=500) a path with start 0, duration 1000: Part_B runs the path, at 1000 rides (moves with Part_A).
  - Set down, path first: path at t=0, riding Pose at t=500: path runs, ride from 1000; the 1500 ms hold does not delay it.
  - Unknown carrier `"…;Nobody"` and a loop (Part_A on Part_B while Part_B rides on Part_A): part stays, one problem each.
  - Chain: Part_C (third part) on Part_B on Part_A follows in the same tick.
- [ ] **Step 2: Run** `npx vitest run test/parts.test.ts`. Expected: the riding tests FAIL.
- [ ] **Step 3: Implement**: riders' local matrix = carrier's local × rel (siblings), resolved in chain order after all parts are placed, in `apply` and `tick`; effective visibility = own && carrier's; rules from the spec section "Riding".
- [ ] **Step 4: Run** `npx vitest run`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(live): parts ride on carriers`

### Task 4: Page, docs, probe

**Files:**
- Modify: `src/app/main.ts`, `docs/live-values.md`, `CHANGELOG.md`, `README.md`, `plugin/Aml.Editor.Plugin.Viewer3D.Probe/Program.cs`
- Test: `test/parts.test.ts` (one test for `shownInWorld`), probe

**Interfaces:**
- Consumes: `Live.parts.parts`, `Live.tick`.
- Produces: `export function shownInWorld(o: THREE.Object3D): boolean` in `src/scene/parts.ts` (the object and all ancestors visible).

- [ ] **Step 1: Test** `shownInWorld` false for a mesh under a hidden part's group. Run, FAIL, implement, PASS.
- [ ] **Step 2: main.ts**: `pick` filters hits by `shownInWorld(h.object)`; the selection frame is hidden while its object is not `shownInWorld` (checked where `helper.update()` runs); status line adds `N part(s) follow(s) values`; `takeValues` keeps redrawing.
- [ ] **Step 3: Docs**: section "Free parts" in `docs/live-values.md` for plant writers (format, XML example, rules incl. riding and the order rule); CHANGELOG Unreleased; README bullet.
- [ ] **Step 4: Probe** (after 7c, step 7d): add to an element with explicit geometry a `Pose` child (its own Frame moved by 0.5 m in x) and check its group position; `Visible false` hides it; a two-point path of 1 s puts it 25–75 % of the way at 0.5 s; a bad Pose is named in the status line. Template is covered by the unit tests (the robot cell's files have no spare nodes to swap to). Run the probe on the robot cell .aml and .amlx and on the CIROS model. Expected: all checks OK.
- [ ] **Step 5: Run** `npx vitest run` and `npx tsc --noEmit`. Expected: pass, no errors.
- [ ] **Step 6: Commit** `feat(viewer): count free parts, keep hidden parts out of picking; docs and probe`
