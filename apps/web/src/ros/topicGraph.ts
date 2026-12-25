export interface Endpoints {
  publishers: string[];
  subscribers: string[];
  services?: string[];
}

// Scope graph state to a workspace. The bridge sends deltas after the first snapshot.
export class TopicGraph {
  private listeners = new Set<() => void>();
  private source?: (enabled: boolean) => void;
  private rows = new Map<string, Endpoints>();
  snapshot = () => this.rows;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    if (this.listeners.size === 1) this.source?.(true);
    return () => {
      this.listeners.delete(notify);
      if (!this.listeners.size) {
        this.source?.(false);
        this.rows = new Map();
      }
    };
  };
  attach(source: (enabled: boolean) => void) {
    this.source?.(false);
    this.source = source;
    this.replace(new Map());
    if (this.listeners.size) source(true);
    return () => {
      if (this.source !== source) return;
      this.source = undefined;
      this.replace(new Map());
    };
  }
  private replace(rows: Map<string, Endpoints>) {
    this.rows = rows;
    for (const notify of this.listeners) notify();
  }
  update(delta: Record<string, unknown>) {
    if (!this.listeners.size) return;
    const next = new Map(this.rows);
    for (const [field, side, ids] of [
      ["publishedTopics", "publishers", "publisherIds"],
      ["subscribedTopics", "subscribers", "subscriberIds"],
    ] as const) {
      const entries = delta[field];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (typeof entry?.name !== "string" || !Array.isArray(entry[ids])) continue;
        const row = next.get(entry.name) ?? { publishers: [], subscribers: [] };
        next.set(entry.name, { ...row, [side]: entry[ids].filter((v: unknown) => typeof v === "string") });
      }
    }
    if (Array.isArray(delta.advertisedServices)) {
      for (const entry of delta.advertisedServices) {
        if (typeof entry?.name !== "string" || !Array.isArray(entry.providerIds)) continue;
        next.set("srv " + entry.name, {
          publishers: [],
          subscribers: [],
          services: entry.providerIds.filter((id: unknown) => typeof id === "string"),
        });
      }
    }
    if (Array.isArray(delta.removedServices)) for (const name of delta.removedServices) next.delete("srv " + name);
    if (Array.isArray(delta.removedTopics)) for (const name of delta.removedTopics) next.delete(name);
    this.replace(next);
  }
}
