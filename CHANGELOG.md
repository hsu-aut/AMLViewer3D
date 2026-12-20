# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0]

### Added

- Smooth motion: a joint moves to its target over time when the document announces the motion
  in a `Motion` element below the joint's value (`target;durationMs;startMs`); a motion that
  arrives late is joined where it is now. For values without motion data a switch chooses
  between Jump (as before) and Glide. An optional fourth field `from` (where the joint stood at
  the start) lets a motion the sampling saw only after its end be played late instead of
  jumping. See `docs/live-values.md`.
- Free parts: an element with a child `Pose`, `Visible` or `Template` follows it live (pose as a
  Frame, shown or hidden, which node of its file it shows); a `Motion` below `Pose` announces a
  path the part runs on time, and a seventh field of `Pose` lets a workpiece ride on its pallet.
  Hidden parts are not picked. See "Free parts" in `docs/live-values.md`.

## [0.2.2]

### Added

- Textures written as COLLADA 1.5 (`<instance_image>` in the sampler, `<ref>` in the
  image's `<init_from>`). Before, such a file did not load at all.

### Fixed

- Plugin: texture images load. The page cannot fetch from the host that serves the
  document's folder (only workers can), so the images now come through a worker; before,
  textured parts were drawn black.

## [0.2.1]

### Added

- Plugin: if WebView2 does not start, or its browser process ends, the panel says so and
  offers **Try again**, which starts a new WebView2 and shows the open document again.
  Before, the panel stayed empty until the view was reopened.

## [0.2.0]

The first version released as a package; 0.1.0 was never published.

### Added

- Live values: the view follows the values of the open document as they change, in the
  editor or written by another plugin into the same document (AMLOpcUa while its live values
  run). A joint follows a value named like it, or one linked to it by an `InternalLink` between
  a `COLLADAInterface` naming the joint and a `SignalInterface` (with `Factor` and `Offset`).
  Its slider shows the value it follows. An element whose alarm (OPC 10000-9, as AMLOpcUa
  writes it) is active gets a red or orange frame, and the status line names it. See
  `docs/live-values.md`.

- Plugin: a line at the top of the view names the AutomationML edition of the open
  document. A document of another edition than Edition 2 is left alone: the plugin keeps
  no reference to it, the 3D view is emptied and the line says why. Edition 1
  (CAEX 2.15) is worked with as before.

### Changed

- Plugin: Reload is a plain button; in the editor's dark themes the toolbar style drew it
  without a border. In a narrow panel the status line now cuts the counts and keeps its
  live part whole.

## [0.1.0]

First version: a page for the browser and a plugin for the AutomationML Editor 6.4.

### Added

- The CAEX instance hierarchy with the COLLADA geometry it references
  (AutomationML Part 3): explicit and implicit references, `Frame`, `target`
  points, parts mounted through attachment interfaces. `.aml` files and `.amlx`
  containers, CAEX 2.15 and 3.0.
- Joints read from the COLLADA kinematics and moved with sliders, for files of
  the CATIA plug-in, the OpenRAVE writer and `collada_urdf`.
- Six gaps of three.js' COLLADA loader closed (references into other files,
  merged nodes, nodes without id, strips and fans, polygons, joints), each with
  a test file.
- Loading in a pool of Web Workers: the AutomationML e.V. robot cell (233 MB,
  7.6 million triangles) opens in about 5 s.
- Plugin: the document as the editor holds it, saved or not; selection both ways
  between the editor's tree and the 3D view; the editor's light and dark themes.
