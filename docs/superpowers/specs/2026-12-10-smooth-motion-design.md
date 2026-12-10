# Smooth joint motion: design

Approved by the user on 2026-12-10 ("ja passt, leg los"). The format was agreed with the MPS 500
project, which writes the plant side.

## Why

Live values reach the document about once per second (AMLOpcUa samples at that rate). A joint
that follows a value jumps once per second. The MPS 500 plant simulation knows each movement
before it happens (start, target, duration). With that the viewer can move a joint smoothly and
on time, without polling faster.

## Goals

- A joint moves from where it is to a target over a given time when the plant announces the
  motion.
- A motion announced late, as the sampling makes it, is joined where it is now, not started
  again.
- Without announcements, a switch in the viewer chooses between **Jump** (as today, the default)
  and **Glide** (over the time since the previous value, so up to one interval behind).
- A slider moved by hand stops that joint's motion.

## Non-goals

- Faster sampling in AMLOpcUa (asked there separately, maybe not needed).
- Free parts (pallets, workpieces): their own design, built after this.
- Paths other than a straight run in joint space; easing.

## Anti-goals

- A joint jumping back to a stale sampled value at the end of a motion.
- Drawing every frame while nothing moves.

## Approaches

1. **Motion element (chosen).** The plant writes one value per motion; the viewer computes the
   joint's position from the wall clock. On time, no lag, one string arrives as a whole.
2. Two attributes Target and DurationMs on the joint's value element: they can arrive in
   different samples; dropped.
3. Interpolate only from observed values: always one interval behind; kept only as the Glide
   option for documents without motion data.

## Format

The joint's value element (the element it follows by link or by name, see
`docs/live-values.md`) gets a child InternalElement named `Motion` with one `Value` attribute:

```
target;durationMs;startMs
```

- `target`: in the unit of the joint's value; `Factor` and `Offset` apply as for `Value`; held at
  the joint's limits.
- `durationMs`: the time the motion takes, ≥ 0.
- `startMs`: optional, the motion's start as Unix milliseconds on the wall clock. Absent: the
  moment the value arrives.
- Bound to its own NodeId like any other value. Text that does not parse leaves the joint as it
  is, and the problems of the status line name it (once).

## Behaviour

- A new Motion value starts a motion from the joint's position now. Its position at time t is
  `from + (target − from) × clamp((t − startMs) / durationMs, 0, 1)`; a start in the future holds
  the joint until then; a duration of 0 or a start long past puts it at the target at once.
- While a motion runs, and for 1.5 s after its end (my call: one sampling interval plus slack),
  plain `Value` changes of that joint are kept but not applied, so a sample taken during the
  motion cannot pull it back. A plain value after that applies as today.
- When the document loads, a Motion value whose end lies in the future is joined; an older one is
  ignored and the joint stands on its `Value`.
- Joints without a `Motion` element follow the switch: Jump sets the value at once; Glide moves
  from the current position to the new value over the time since that element's previous value,
  between 0.1 s and 2 s (my call); the first value after loading jumps.
- A slider moved by hand ends the joint's motion or glide; the next value counts again.
- The position is computed from the clock at every frame. When the page is hidden the browser
  stops drawing, and on return each joint stands where it belongs.

## The switch

Above the mechanism list on the right: `Without motion data: [Jump | Glide]`, shown only when
some joint follows a value without a `Motion` element. The choice is kept in the page's local
storage (per viewer profile; the plugin's WebView2 profile keeps it across editor runs), default
Jump.

## Where

- `src/scene/live.ts`: finds the Motion element per source at load, keeps motions and glides,
  `tick(now)` advances them and says whether anything still moves.
- `src/app/main.ts`: calls `tick` in the animation loop, redraws while something moves, moves the
  shown sliders, the switch.
- `docs/live-values.md`: the format for plant writers.
- Tests in `test/live.test.ts` (clock passed in); the probe writes a Motion into the document and
  checks the joint halfway and at the end.

## Left to the builder

Names, the layout of the switch within the existing styles, how the probe measures "halfway".
