# xv-layer-box

Demonstrates the two background contribution points:

- **3D layer** `marker-box`: a translucent box that orbits a point in the `base_link` frame. The
  host calls `build({ timeNs })` whenever the playhead moves and merges the entities into the
  next scene rebuild.
- **Message transform** `upper`: for messages on `/vehicle/state`, replaces the raw bytes (here
  just upper-cased JSON; in practice mapping a private schema onto `foxglove.*`).

Background contributions run in a hidden sandbox; a panel instance of the same extension would
run in its own sandbox and not share module state with it.
