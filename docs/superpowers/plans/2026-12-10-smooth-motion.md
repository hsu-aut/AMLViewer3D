# Smooth Joint Motion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Joints move smoothly to a target announced by a `Motion` value; without one, a switch chooses Jump or Glide.

**Architecture:** `Live` (src/scene/live.ts) keeps one running motion per joint, computed from the wall clock; `tick(now)` places the joints each frame. `main.ts` calls `tick` in its animation loop and shows the switch.

**Tech Stack:** TypeScript, three.js 0.186.1, vitest; C# probe (WebView2) for the end-to-end check.

**Spec:** docs/superpowers/specs/2026-12-10-smooth-motion-design.md

## Global Constraints

- Motion text: `target;durationMs;startMs`, startMs optional, Unix ms wall clock.
- Plain values held during a motion and for `HOLD_MS = 1500` after its end.
- Glide duration: time since that element's previous value, clamped to 100..2000 ms; first value after load jumps.
- Switch default Jump; local storage key `aml3d.withoutMotion` (`jump` | `glide`), every access in try/catch.
- Commits one line, English, imperative, with scope; no AI or Co-Authored-By lines; nothing pushed.

## Review Focus

- Motion value written at load time for a motion already over: the joint stands on `Value`, no motion. (Task 1 test)
- A Motion text with a bad number: joint stays, one problem line, no exception. (Task 1 test)
- A start in the future: the joint holds until the start. (Task 1 test)
- A plain value sampled mid-motion arriving after the end (within HOLD_MS): ignored. (Task 1 test)
- A slider moved by hand during a motion: motion ends, the joint stays where the hand put it. (Task 2, `Live.stop(joint)` test)

---

### Task 1: Motions in Live

**Files:**
- Modify: `src/scene/live.ts`
- Test: `test/live.test.ts` (new `describe('motion')`)

**Interfaces:**
- Produces:
  - `JointSource.motionId: string | null` (id of the child element `Motion` of the value element)
  - `Live.apply(changes: ValueChange[], now = Date.now()): void`
  - `Live.tick(now = Date.now()): boolean` (true while anything moves; places the joints, updates frames)
  - `Live.glide: boolean` (false = Jump)
  - `Live.stop(joint: CellJoint): void`
  - constructor `new Live(cell, now = Date.now())`

- [ ] **Step 1: Write failing tests** (fixture helper: `valueElement('j1','arm-j1','0', valueElement('Motion','arm-j1-m', text))`)
  - `a Motion moves the joint over its duration`: apply Motion `90;1000;10000` at now=10000; tick(10500) → j1 ≈ 45; tick(11000) → 90; tick(11001) returns false.
  - `a late Motion is joined where it is now`: apply `90;1000;10000` at now 10800, tick(10800) → ≈ 72.
  - `a start in the future holds the joint`: apply `90;1000;20000` at 10000; tick(15000) → 0; tick(20500) → 45.
  - `Factor, Offset and limits apply to the target` (linked j2, Factor 2, Motion `100;0;` → held at 135).
  - `plain values are held during a motion and HOLD_MS after it`: Value 30 at 10500 → ignored; Value 40 at 12000 (end 11000 + 1000) → ignored; Value 50 at 12600 → 50.
  - `a Motion over at load time is ignored`: document Motion `90;1000;1000`, Value 10, new Live(cell, 50000) → 10, tick false.
  - `a Motion still running at load is joined`: Motion `90;1000;49500`, Value 0, new Live(cell, 50000), tick(50000) → ≈ 45.
  - `a Motion that does not parse leaves the joint and is named once`: `abc;x` twice → j1 unchanged, problems contains one line with `Motion`.
  - `Glide moves over the time since the previous value`: glide=true, no Motion element; Value 0 at 1000 (jumps, first), Value 100 at 2000 → tick(2500) ≈ 50, tick(3000) = 100.
  - `Glide clamps to 2000 ms and Jump sets at once` (Value at 1000 then at 10000 → duration 2000; glide=false → immediate).
  - `stop ends the motion of a joint`: Motion running, `setJoint(j1, 5)`, `stop(j1)`, tick → 5 and false.

- [ ] **Step 2: Run** `npx vitest run test/live.test.ts` → the new tests FAIL.

- [ ] **Step 3: Implement** in live.ts: a `Map<CellJoint, {from, to, start, end}>` of runs; `apply` stores values, starts runs for changed Motion ids, holds plain values per HOLD rule, starts glides or sets at once; `tick` places every run's joint by `from + (to−from)·clamp((now−start)/(end−start),0,1)`, drops finished runs, calls `setJoints` and `updateFrames` once. Parse problem goes to `problems` once per element id.

- [ ] **Step 4: Run** `npx vitest run` and `npm run typecheck` → all PASS.

- [ ] **Step 5: Commit** `git commit -m "feat(live): Move joints smoothly to the target of a Motion value"`

### Task 2: The page: loop, sliders, switch

**Files:**
- Modify: `src/app/main.ts`, `src/app/style.css`, `index.html`

**Interfaces:**
- Consumes: `Live.tick`, `Live.glide`, `Live.stop`, `JointSource.motionId` from Task 1.

- [ ] **Step 1:** Animation loop: `if (live?.tick()) { moved sliders follow; helper?.update(); dirty = true; }`; values handler passes no clock (defaults).
- [ ] **Step 2:** Slider input calls `live?.stop(j)` before `setJoint`.
- [ ] **Step 3:** Switch above `#mechs`: `<div id="motion-switch">Without motion data: <button>Jump</button><button>Glide</button></div>`, hidden unless some source has `motionId === null`; state from and to local storage key `aml3d.withoutMotion`; sets `live.glide` on load and on click.
- [ ] **Step 4:** `npm run typecheck`, `npx vitest run`, `npm run build` → PASS; dev page check with `test/fixtures/cell.aml` in the browser: switch shows, Glide moves visibly.
- [ ] **Step 5: Commit** `git commit -m "feat(app): Draw while joints move and offer Jump or Glide without motion data"`

### Task 3: Probe and documentation

**Files:**
- Modify: `plugin/Aml.Editor.Plugin.Viewer3D.Probe/Program.cs`, `docs/live-values.md`, `CHANGELOG.md`, `README.md` (probe sentence)

- [ ] **Step 1:** Probe step after the live-value step: add a `Motion` child to the value element it already changes (if the document has none, the step creates it in the in-memory document), write `target;1000;<now>`, read the joint through `window.live` after ~500 ms (between 25 % and 75 % of the way) and after 1200 ms (at target ± 0.01).
- [ ] **Step 2:** Run the probe on the robot cell .aml and .amlx and on CIROS → all checks ok.
- [ ] **Step 3:** live-values.md section "Smooth motion" with the format, the hold rule, the switch; CHANGELOG Unreleased Added.
- [ ] **Step 4: Commit** `git commit -m "test(probe): Check a Motion value moves a joint over time"` and `docs: Describe the Motion value for plant writers`.
