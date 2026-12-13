# Free parts: design

For the MPS 500 project (pallets on the conveyor, workpieces), asked on 2026-12-09; the user agreed
to build it after smooth motion ("Beides, Bewegungen zuerst"). The format was worked out with the
MPS 500 instance, which writes the plant side; this document waits for the user's approval.

## Why

Pallets and workpieces have no joints. The plant knows where each one is and publishes it. The
viewer should show them there, hide those not in play, and show each workpiece as its kind. Values
come about once per second, so moves along the conveyor's curves need a path, not a straight line
between two samples.

## Goals

- An element's pose follows a value, live.
- An element is shown or hidden by a value.
- A workpiece shows the template its value names.
- A part moves along an announced path at constant speed, on time, also when the announcement
  arrives late, as joints do since smooth motion.
- A workpiece rides on a carrier: it stays exactly on its spot while the carrier moves, also in
  the conveyor's curves.

## Non-goals

- Creating elements at run time: a fixed pool in the document (elements added later count after
  Reload, as for all live values).
- Parts riding on joints: the plant sends a held part's swing as a path. (Parts riding on other
  free parts are a goal, see "Riding".)
- Hiding nodes inside a COLLADA file: the MPS 500 build writes its own files without the carriers
  and start workpieces.
- Collision, physics, picking parts up in the viewer.

## Anti-goals

- A part jumping back to a stale sampled pose at the end of a path.
- Drawing every frame while nothing moves.

## Approaches

1. **Child elements with one Value each (chosen).** AMLOpcUa binds only an element's `Value`
   attribute, so every live quantity is its own child element with its own NodeId; a pose is one
   string so it arrives whole.
2. Live `Frame` attributes: AML's own way, but AMLOpcUa cannot bind them; dropped.
3. Straight interpolation between sampled poses: cuts the conveyor's corners and runs a second
   behind; dropped in favour of announced paths.

## Format

A free part is any element with a child InternalElement named `Pose`, `Visible` or `Template`
that has a `Value` attribute. Each is bound to its own NodeId.

- `Pose`: `x;y;z;rx;ry;rz`, the element's pose relative to its parent element, read exactly as a
  `Frame`: metres, then degrees about the parent's fixed x, y, z axes (my call: the same unit and
  reading as `Frame`, so a document has one convention; the plant converts from mm). It replaces
  the element's `Frame` while it has a value. For the MPS 500 the parts lie under
  `MPS500_FMS57/Movables`, whose frame is the world, so Pose is a world pose.
- `Visible`: `true` or `false` (xs:boolean); absent or empty means shown.
- `Template`: the id of a node in the file the element's explicit `COLLADAInterface` references;
  the element then shows that node instead of the one its `refURI` names. Empty: the `refURI` node.
- `Motion`, a child of `Pose`: `startMs;durationMs;P0;P1;…;Pn`, each `P` being
  `x,y,z,rx,ry,rz` in the Pose's units. The part runs along the polyline P0…Pn at constant speed
  by path length; its rotation turns evenly along each segment (shortest way). A path without
  length (turning on the spot) gives each segment the same time.

## Riding

Found by the MPS 500 instance while building the plant side: a workpiece sent the carrier's path
shifted by its spot runs a longer polyline in the conveyor's 90° curves (1158 mm against 1078 mm
over line, arc, line) and, at constant speed along each polyline, is up to about 37 mm off its spot
at curve entry and exit. Three ways were weighed: (a) the part rides on the carrier, (b) a time per
path point, (c) leave the drift. (a) is chosen: the part cannot leave its spot, the plant sends
nothing while it rides, and a carrier path lost between two samples (AMLOpcUa samples about once
per second, so of two texts within a second one can be lost) cannot separate the two, which (b)
cannot promise.

- `Pose` takes an optional seventh field, the name of a sibling free part (same parent element):
  `x;y;z;rx;ry;rz;Carrier_3`. The pose is then relative to that part's frame and the part moves
  with it. My call: a field of `Pose`, not an own `Parent` element, so the carrier and the relative
  pose arrive together; two NodeIds can be sampled in different turns, and a carrier arriving
  before its pose would put the part somewhere wrong for up to a second.
- A path (`Motion`) is always in the parent element's frame; when it starts, a ride ends (lifting
  off). A `Pose` naming a carrier that arrives while a path runs takes effect at the path's end
  (setting down: the plant writes the riding pose when it starts the path that sets the part down);
  the 1.5 s hold after the end does not apply to it. The two can arrive in either order (two
  NodeIds): a path ends a ride only if its `startMs` lies after the moment the riding `Pose`
  arrived; a path that started earlier (the set-down path arriving one sampling turn after its
  riding Pose) runs, and the ride resumes at its end.
- A carrier that is hidden hides what it carries. A part may ride on a part that rides (a chain).
- A name that is no sibling free part, or a chain that comes back to the part itself: the part
  stays where it is, and the status line names it.

The geometry an element references with `file#node` keeps that node's own transform from its
file, as today; the MPS 500 templates and carriers are written with the origin in the node, so
Pose is where the part's origin goes.

## Behaviour

The same rules as joint motions, so a plant writer learns them once:

- A path is placed from the wall clock: late, the part is where the path is now; a start still to
  come leaves it where it is until then; a path announced while another runs and starting later
  takes over at its start; the same text written again is no new path.
- While a path runs and for 1.5 s after its end, plain `Pose` values are kept but not shown; the
  plant writes the end pose to `Pose` from the path's start.
- At load: `Pose`, `Visible`, `Template` are applied as the document holds them; a path still on
  its way is joined.
- `Visible` and `Template` act at once. A hidden part is not picked and has no selection frame.
- A text that does not read leaves the part as it is and is named in the live part of the status
  line, once per element.
- No Glide for poses: without a path a part stands on each new pose (my call: the Glide switch is
  for joints of documents without motion data; poses without paths cut corners anyway).
- The status line counts the parts that follow values ("6 parts follow values").

## Where

- `src/scene/parts.ts` (new): finds the free parts at load, applies Pose, Visible, Template, runs
  paths; `apply(changes, now)` and `tick(now)` like `Live`.
- `src/scene/timing.ts` (new, my call): the rules joints and parts share (parse a start and
  duration, late join, queued next run, hold, repeated text), taken out of `live.ts` so both use
  one copy.
- `src/scene/live.ts`: owns a `FreeParts` and passes values and ticks on.
- `src/app/main.ts`: status line count; the selection frame follows a moving part.
- `docs/live-values.md`: a section "Free parts" for plant writers.
- Tests: `test/parts.test.ts` with a small fixture (two parts from one template file); the probe
  writes a Pose, a Visible, a Template and a path into the document and checks the part.

## Left to the builder

Names inside the code, how the template swap reuses the loaded file, the probe's tolerances.
