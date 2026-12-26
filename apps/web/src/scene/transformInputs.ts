import type { FrameResolver, FrameXform } from "./parse";

type Snapshot = ReadonlyMap<string, FrameXform>;

// Reuse individual frame identities even when a sibling in the TF tree moved.
// Snapshots are immutable once published. Translation keeps double precision.
export function reconcileTransforms(previous: Snapshot, next: Map<string, FrameXform>) {
  let changed = previous.size !== next.size;
  for (const [name, frame] of next) {
    const old = previous.get(name);
    if (old && frame.t.every((v,i) => v === old.t[i]) && frame.m.every((v,i) => v === old.m[i]))
      next.set(name, old);
    else changed = true;
  }
  return changed;
}

// Retain only the transforms used by a layer, including unresolved references.
// An absent resolver and a broken chain have different diagnostic semantics.
export class TransformInputs {
  private active = false;
  private used = new Map<string, FrameXform | undefined>();

  resolver(frames: Snapshot): FrameResolver | undefined {
    if (!frames.size) return;
    this.active = true;
    return name => {
      const frame = frames.get(name);
      this.used.set(name, frame);
      return frame ?? null;
    };
  }

  matches(frames: Snapshot) {
    if (this.active !== (frames.size !== 0)) return false;
    for (const [name, frame] of this.used)
      if (frame !== frames.get(name)) return false;
    return true;
  }
}
