import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { PanelInstance } from "./registry";

interface Controls {
  win: PanelInstance;
  packEpoch: number;
  bind: (id: number | null) => void;
  set: (key: string, value: unknown) => void;
}

/** The persisted instance is authoritative. Standalone previews have local state. */
export const PanelControls = createContext<Controls | null>(null);

export function PanelControlsProvider({win, packEpoch, bind, set, children}: {
  win: PanelInstance;
  packEpoch: number;
  bind: (panel: string, id: number | null) => void;
  set: (panel: string, key: string, value: unknown) => void;
  children: ReactNode;
}) {
  // Updating playback time must not invalidate memoized panel controls.
  const controls = useMemo<Controls>(() => ({
    win, packEpoch,
    bind: id => bind(win.id, id),
    set: (key, value) => set(win.id, key, value),
  }), [win, packEpoch, bind, set]);
  return <PanelControls.Provider value={controls}>{children}</PanelControls.Provider>;
}

/** In-place pack loads need to refresh readers without tearing down their open pickers. */
export function usePanelPackEpoch() {
  return useContext(PanelControls)?.packEpoch ?? 0;
}

export function usePanelBinding(initial: number | null = null, owner?: PanelInstance["type"]): [number | null, Controls["bind"]] {
  const controls = useContext(PanelControls);
  const local = useState(initial);
  return controls && (!owner || owner === controls.win.type) ? [controls.win.bindId, controls.bind] : local;
}

export function usePanelText(key: string, initial = ""): [string, (value: string) => void] {
  const controls = useContext(PanelControls);
  const local = useState(initial);
  const value = controls?.win.settings?.[key];
  return controls ? [typeof value === "string" ? value : initial, text => controls.set(key, text)] : local;
}
