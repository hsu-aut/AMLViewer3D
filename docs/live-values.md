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
  `COLLADAInterface` (1 and 0 when absent). These two attributes are this viewer's own.

A `COLLADAInterface` linked to a `SignalInterface` names a joint and draws nothing.

```xml
<InternalElement Name="ST20" ID="st20">
  <ExternalInterface Name="Geometry" ID="st20-geo" RefBaseClassPath="…/COLLADAInterface">
    <Attribute Name="refURI"><Value>geometry/ST20.dae</Value></Attribute>
  </ExternalInterface>
  <ExternalInterface Name="AxisX" ID="st20-axisx" RefBaseClassPath="…/COLLADAInterface">
    <Attribute Name="refURI"><Value>geometry/ST20.dae#AxisX</Value></Attribute>
    <Attribute Name="Factor"><Value>2.48</Value></Attribute>      <!-- 0..100 % to 0..248 mm -->
  </ExternalInterface>
  <InternalElement Name="Position" ID="st20-pos">
    <Attribute Name="Value" AttributeDataType="xs:double"><Value>0</Value></Attribute>
    <ExternalInterface Name="Signal" ID="st20-pos-signal" RefBaseClassPath="…/SignalInterface"/>
  </InternalElement>
  <InternalLink Name="AxisXFollowsPosition" RefPartnerSideA="st20-axisx" RefPartnerSideB="st20-pos-signal"/>
</InternalElement>
```

**By its name.** A joint without a link follows an element below the mechanism's element that is
named as the joint (or its sid) and has a `Value`, taken as it is: degrees for a revolute joint,
the unit of the COLLADA file for a prismatic one.

For both: `true` and `false` are 1 and 0, so a cylinder's "extended" moves it by `Factor`. A value
past the joint's limits is held at the limit. A value that is no number leaves the joint where it
is. The slider of a joint that follows a value shows ⛓ and the value's element; it can still be
moved by hand until the next value comes.

## Alarms

Alarms are the alarm elements of OPC 10000-9 as AMLOpcUa writes them ("Create alarm…",
OPC 10000-83 Annex A): an element with the children `InputNode` (attribute `refNode`: the ID of
the element whose `Value` it watches), `HighLimit`, `LowLimit` or `NormalValue` (or `NormalState`
with `refNode`), `Severity` and `Message`. It is active when the watched value is above the high
limit, below the low limit, or not the normal state. The element the alarm lies in gets a frame:
red from severity 500, orange below. The status line names the alarm. An `InputNode` that names
its element only by a NodeId (no `refNode`) is not followed.

## How values reach the page

`Bridge/ValueWatch.cs` listens to the XML of the document the editor handed over (CAEX 3.0 and
2.15) and reports the attributes whose value changed, gathered per turn of the UI thread. The
plugin sends them as `values` to the page (see "Message protocol" in [plan.md](plan.md)); the page
(`src/scene/live.ts`) moves the joints and changes the frames. The page reads the document's
values when it loads it, so joints show the value of the moment at once.
