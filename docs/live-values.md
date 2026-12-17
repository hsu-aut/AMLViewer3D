# Live values

The viewer follows the values of the open document: joints move with values, and elements
whose alarm is active get a frame. Where a value comes from does not matter to it. It may be
typed in the editor's attribute panel, or written by another plugin into the same document,
such as [AMLOpcUa](https://github.com/hsu-aut/AMLOpcUa) while its live values run. The two
plugins share no code and no channel, only the document the editor hands both of them.

## A joint follows a value

**By a link.** Part 3 (Whitepaper Geometry and Kinematics 2.0.0, clause 6) lets a
`COLLADAInterface` point at an element of the kinematics scene. Part 4 (Whitepaper Logic 1.6.0,
Table 30 and C.3) links a variable to the plant with an `InternalLink`. Neither says that a joint
follows a signal; this combines the two:

- the element that carries the mechanism gets a `COLLADAInterface` whose `refURI` names the
  joint after `#` (its sid, as `file.dae#j2`, or a path whose last part is the sid or the name);
- the element holding the value gets a `SignalInterface`
  (`AutomationMLInterfaceClassLib/AutomationMLBaseInterface/Communication/SignalInterface`);
- an `InternalLink` joins the two, in either direction;
- the joint takes the value of that element's `Value` attribute as
  `joint = value × Factor + Offset`, where `Factor` and `Offset` are attributes of the
  `COLLADAInterface` (1 and 0 when absent). These two attributes are this viewer's own. The
  joint value is in degrees for a revolute joint and in the unit of the COLLADA file for a
  prismatic one (the slider shows millimetres), so `Factor` is too.

A `COLLADAInterface` with a fragment that is linked to a `SignalInterface` names a joint and
draws nothing; one without a fragment stays the element's geometry. Two links to one joint: the
first counts, and the status line names the problem.

```xml
<InternalElement Name="ST20" ID="st20">
  <ExternalInterface Name="Geometry" ID="st20-geo" RefBaseClassPath="…/COLLADAInterface">
    <Attribute Name="refURI"><Value>geometry/ST20.dae</Value></Attribute>
  </ExternalInterface>
  <ExternalInterface Name="AxisX" ID="st20-axisx" RefBaseClassPath="…/COLLADAInterface">
    <Attribute Name="refURI"><Value>geometry/ST20.dae#AxisX</Value></Attribute>
    <Attribute Name="Factor"><Value>2.48</Value></Attribute>      <!-- 0..100 % to 0..248 (the file is in mm) -->
  </ExternalInterface>
  <InternalElement Name="Position" ID="st20-pos">
    <Attribute Name="Value" AttributeDataType="xs:double"><Value>0</Value></Attribute>
    <ExternalInterface Name="Signal" ID="st20-pos-signal" RefBaseClassPath="…/SignalInterface"/>
  </InternalElement>
  <InternalLink Name="AxisXFollowsPosition" RefPartnerSideA="st20-axisx" RefPartnerSideB="st20-pos-signal"/>
</InternalElement>
```

**By its name.** A joint without a link follows the nearest element below the mechanism's element
that is named as the joint (or its sid) and has a `Value` attribute (empty is fine), taken as it
is: degrees for a revolute joint, the unit of the COLLADA file for a prismatic one. Elements inside
another mechanism do not count. Two equally near: the joint follows none, and the status line says
so.

For both: `true` and `false` are 1 and 0, so a cylinder's "extended" moves it by `Factor`. A value
past the joint's limits is held at the limit. A value that is no number leaves the joint where it
is. The slider of a joint that follows a value shows ⛓ and the value's element; it can still be
moved by hand until the next value comes.

## Smooth motion

Values often come about once per second (AMLOpcUa samples at that rate), so a joint that follows
them jumps. A plant that knows its motions beforehand can announce them, and the joint moves on
time between the samples.

**Motion.** The joint's value element (the one it follows, by link or by name) gets a child
InternalElement named `Motion` with one `Value`:

```
target;durationMs;startMs;from
```

- `target` is in the unit of the joint's value; `Factor`, `Offset` and the limits apply as for
  `Value`.
- `durationMs` is how long the motion takes (0 or more).
- `startMs` is when it starts, as Unix milliseconds on the wall clock (the plant and the editor
  run on the same computer, or on synchronised clocks). Without it, the motion starts when the
  value arrives.
- `from` (may be left out) is where the joint stands when the motion starts, in the unit of
  `target`; `Factor`, `Offset` and the limits apply to it too.

```xml
<InternalElement Name="SwivelArm" ID="dist-swivel">
  <Attribute Name="Value" AttributeDataType="xs:double"><Value>0</Value></Attribute>
  <ExternalInterface Name="Signal" ID="dist-swivel-signal" RefBaseClassPath="…/SignalInterface"/>
  <InternalElement Name="Motion" ID="dist-swivel-motion">
    <Attribute Name="Value" AttributeDataType="xs:string"><Value>180;1200;1765360800000</Value></Attribute>
  </InternalElement>
</InternalElement>
```

Bind `Motion` to its own NodeId, as any value; a new text starts a new motion. The joint runs
from where it is to the target at constant speed. A motion that arrives late, as sampling makes
it, is joined where it is now: 0.8 s into a 1 s motion the joint stands at 80 % and runs the rest.
A start still to come holds the joint until then. A motion announced while another still runs
and starting later takes over at its start, from where the running one is then, so the plant can
announce the next motion early; one starting at once starts from where the joint is. The same text
written again is no new motion, so give each motion its own `startMs`.

**With `from`.** Sampling once per second keeps only the newest text, so a motion shorter than
the interval is often seen only after its end; without `from` the joint then jumps to the target.
With `from` the viewer still shows it: a motion that ended at most 2 s before its text arrives is
played from that moment, from `from` to `target` over `durationMs`, so it shows up to about a
second late. One still going is joined at its place between `from` and `target` (0.8 s into a 1 s
motion: 80 % of the way from `from`), and a queued one begins at `from`. A newer motion counts
at once, also while an older one is played. A motion that ended longer ago (after a reconnect,
say) jumps to its target, and at load one already over is ignored, as without `from`. The viewer
delays nothing else: free parts and plain values stay on time, so a played motion may end a
little after a part it carries has moved on.
 While a motion runs, and for 1.5 s after its end, the joint's plain `Value` is
taken but not shown, so a sample taken during the motion cannot pull it back; a value after that
counts as usual, so the plant should write the end position to `Value` too. When the document is
loaded, a motion still on its way is joined and an older one is ignored. A text that does not
read as `target;durationMs;startMs;from` (a decimal comma, say) leaves the joint where it is, and the
status line names it.

**Without motion data.** For joints whose value element has no `Motion`, a switch above the list
of mechanisms chooses: **Jump** (the default) puts the joint on each new value at once; **Glide**
moves it there over the time since the previous value of that element (0.1 to 2 s), so it runs up
to one interval behind. The first value after loading jumps. The choice is kept in the viewer
(in the plugin, across editor runs).

Moving a slider by hand ends the joint's motion or glide; the next value counts again. The view
is drawn only while something moves. In a hidden panel nothing is drawn; when it is shown again,
every joint stands where it belongs at that moment.

## Free parts

Pallets and workpieces have no joints: the plant knows where each one is and says so. Any element
with a child InternalElement named `Pose`, `Visible` or `Template` that has a `Value` attribute is
a free part. Bind each child to its own NodeId.

- **Pose** `x;y;z;rx;ry;rz`: the element's pose relative to its parent element, read exactly as a
  `Frame` (metres, then degrees about the parent's fixed x, y and z axes). It replaces the
  element's `Frame` while it has a value.
- **Visible** `true` or `false` (also `1` or `0`); absent or empty is shown. A hidden part is not
  picked and has no selection frame.
- **Template**: the id of a node in the file the element's explicit `COLLADAInterface` references;
  the element shows that node instead of the one its `refURI` names. Empty: the `refURI` node.
  The node keeps its own transform from the file, so write templates with their origin where the
  part's origin is.

```xml
<InternalElement Name="Workpiece_1" ID="wp1">
  <ExternalInterface Name="Geometry" ID="wp1-geo" RefBaseClassPath="…/COLLADAInterface">
    <Attribute Name="refURI"><Value>geometry/workpieces.dae#housing_red</Value></Attribute>
    <Attribute Name="refType"><Value>explicit</Value></Attribute>
  </ExternalInterface>
  <InternalElement Name="Pose" ID="wp1-pose">
    <Attribute Name="Value" AttributeDataType="xs:string"><Value>1.2500;0.4000;0.9000;0;0;90.0</Value></Attribute>
    <InternalElement Name="Motion" ID="wp1-motion">
      <Attribute Name="Value" AttributeDataType="xs:string"><Value></Value></Attribute>
    </InternalElement>
  </InternalElement>
  <InternalElement Name="Visible" ID="wp1-visible">
    <Attribute Name="Value" AttributeDataType="xs:boolean"><Value>true</Value></Attribute>
  </InternalElement>
  <InternalElement Name="Template" ID="wp1-template">
    <Attribute Name="Value" AttributeDataType="xs:string"><Value>housing_black</Value></Attribute>
  </InternalElement>
</InternalElement>
```

Parts are not created while the viewer runs: keep a fixed pool in the document and show the ones
in play.

**Paths.** Values come about once per second, so a pallet on a curved conveyor needs its way
announced. `Pose` gets a child `Motion` with one `Value`:

```
startMs;durationMs;x,y,z,rx,ry,rz;x,y,z,rx,ry,rz;…
```

The part runs along the points at constant speed by path length, turning evenly along each
segment (the shortest way); a path without length (turning on the spot) gives each segment the
same time. Points are in the units of `Pose`, in the parent element's frame. The timing is the
joints' one (see "Smooth motion"): `startMs` is Unix milliseconds on the wall clock (empty: when the
text arrives); a path that arrives late is joined where it is now; a start still to come leaves
the part where it is until then; a path announced while another runs and starting later takes
over at its start; the same text again is no new path. While a path runs and for 1.5 s after its
end, a plain `Pose` is taken but not shown, so write the end pose to `Pose` from the path's start.
Without a path a part stands on each new pose; there is no Glide for parts.

**Riding.** A workpiece on a pallet rides on it: a seventh field of `Pose` names a sibling free
part (same parent element), `x;y;z;rx;ry;rz;Carrier_3`. The pose is then relative to that part,
and the part moves with it, also through the conveyor's curves, while nothing is written; a hidden
carrier hides what it carries, and a part may ride on a part that rides.

- Lifting off: write a plain `Pose` and a path as usual; a path whose `startMs` lies after the
  riding `Pose` arrived ends the ride at its start.
- Setting down: write the riding `Pose` and the path that sets the part down at the same moment.
  They may arrive in either order: a path that started before the riding `Pose` arrived runs, and
  a riding `Pose` arriving while a path goes waits; either way the ride begins at the path's end,
  and the 1.5 s hold does not apply to it. A set-down path without `startMs` counts as starting when
  it arrives; it sets the part down when it arrives within 1.5 s after the riding `Pose`. A lift-off
  announced while a set-down still goes ends the waiting ride: at once if it replaces the set-down,
  at its own start if it starts later.
- A name that is no sibling free part, or a ride that would come back to the part itself, leaves
  the part where it is.

A `Pose`, `Motion`, `Visible` or `Template` text that does not read (a decimal comma, a node the
file lacks) leaves the part as it is and is named in the status line, once per element. The status
line counts the parts that follow values.

## Alarms

Alarms are the alarm elements of OPC 10000-9 as AMLOpcUa writes them ("Create alarm…",
OPC 10000-83 Annex A): an element with the children `InputNode` (attribute `refNode`: the ID of
the element whose `Value` it watches), `HighLimit`, `LowLimit` or `NormalValue` (or `NormalState`
with `refNode`), `Severity` and `Message`. It is active when the watched value is above the high
limit, below the low limit, or not the normal state; with both limits present, the high one
counts, as in AMLOpcUa. Limits, severity and message are read at each new value, so a limit
changed in the editor counts at once. The element the alarm lies in gets a frame, or the nearest
element above it that has geometry: red from severity 500, orange below. The status line names
the alarm. An `InputNode` that names its element only by a NodeId (no `refNode`) is not followed,
and the problems of the status line say so.

## How values reach the page

`Bridge/ValueWatch.cs` listens to the XML of the document the editor handed over (CAEX 3.0 and
2.15) and reports the attributes of InternalElements whose value was set, emptied or removed,
gathered per turn of the UI thread. Attributes of interfaces and roles, and changes of a unit or
data type, are not reported. The plugin sends the values as `values` to the page (see "Message
protocol" in [plan.md](plan.md)), and only for the document the page shows or loads; the page
(`src/scene/live.ts`) moves the joints and changes the frames, and keeps values that come while it
loads (the newest per attribute). The page reads the document's values when it loads it, so joints
show the value of the moment at once.

Which values exist, which joint follows which, and which alarms there are, is read when the page
loads the document. A value element, link or alarm added later counts after **Reload**.
