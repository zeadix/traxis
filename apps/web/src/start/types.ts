import type { useSamples } from "./catalog";

export type LaunchTarget =
  | { kind: "file" | "directory" | "live" }
  | { kind: "url" | "recent" | "sample"; url: string };

export interface LaunchProps extends ReturnType<typeof useSamples> {
  source: string;
  recent: { name: string; url: string; ts: number; local?: boolean }[];
  canDirectory: boolean;
  desktop: boolean;
  skip: boolean;
  onSkip: (value: boolean) => void;
  onClose: () => void;
  onAbout: () => void;
  onOpen: (target: LaunchTarget) => void;
}
