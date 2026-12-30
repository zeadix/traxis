import type {WorkspaceLayoutV2} from "../panels/registry";

export interface LayoutRevision {
  updatedAt: number;
  layout: WorkspaceLayoutV2;
}

export interface NamedLayoutState extends LayoutRevision {
  revisions?: LayoutRevision[];
}

const historyLimit = 8;
const historyBudget = 512 * 1024;

export function nextNamedLayout(previous: NamedLayoutState | undefined, layout: WorkspaceLayoutV2, now: number): NamedLayoutState {
  if (previous?.layout && JSON.stringify(previous.layout) === JSON.stringify(layout)) return previous;

  const revisions: LayoutRevision[] = [];
  if (previous?.layout) {
    const earlier = Array.isArray(previous.revisions) ? previous.revisions : [];
    const candidates = [{updatedAt:previous.updatedAt,layout:previous.layout}, ...earlier];
    let size = 0;
    for (const candidate of candidates.slice(0,historyLimit)) {
      if (!candidate?.layout || !Number.isFinite(candidate.updatedAt)) continue;
      size += JSON.stringify(candidate).length;
      if (size > historyBudget) break;
      revisions.push(candidate);
    }
  }
  return revisions.length ? {updatedAt:now,layout,revisions} : {updatedAt:now,layout};
}
