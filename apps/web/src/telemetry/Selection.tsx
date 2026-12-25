import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { DemoId } from "./projects";

export function initialSelection(project?: DemoId) {
  return {
    tires: 0,
    track: project === "aeb" ? 2 : project === "steering" ? 1 : 0,
    cell: 71,
    cells: 0,
    gauges: project === "can" ? 1 : 0,
    joint: 2,
    frame: 0,
    signal: 0,
  };
}
export type Selection = ReturnType<typeof initialSelection>;

interface State {
  project?: DemoId;
  selection: Selection;
  select: (patch: Partial<Selection>) => void;
}

const Context = createContext<State | null>(null);

/** Sibling panels inspect the same joint, CAN identifier and payload bytes. */
export function TelemetryProvider({ project, children }: { project?: DemoId; children: ReactNode }) {
  const [entry, set] = useState(() => ({ project, selection: initialSelection(project) }));
  const select = useCallback(
    (patch: Partial<Selection>) => {
      set((prev) => ({
        project,
        selection: { ...(project === prev.project ? prev.selection : initialSelection(project)), ...patch },
      }));
    },
    [project],
  );
  const value = useMemo(
    () => ({
      project,
      selection: entry.project === project ? entry.selection : initialSelection(project),
      select,
    }),
    [entry, project, select],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export const useTelemetrySelection = () => useContext(Context);

export function useTelemetryMoment() {
  const state = useTelemetrySelection();
  const project = state?.project,
    select = state?.select;
  return useCallback(
    (index: number) => {
      if (!Number.isInteger(index) || index < 0 || index > 2) return;
      if (project === "can")
        select?.({
          frame: index === 2 ? 1 : 0,
          signal: [0, 3, 2][index],
          gauges: index === 2 ? 0 : 1,
        });
      if (project === "force") select?.({ joint: [3, 1, 4][index] });
    },
    [project, select],
  );
}
