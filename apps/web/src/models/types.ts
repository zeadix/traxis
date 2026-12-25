export type Triple = [number, number, number];
export interface ModelSpec {
  id: string;
  name: string;
  zh: string;
  category: string;
  shape: string;
  size: Triple;
  color?: string;
  kit?: string;
  joints?: string[];
  pack?: string;
  version?: string;
  bytes?: number;
  author?: string;
  license?: string;
}

export interface ModelBinding {
  id: string;
  /** primary replaces demo body/URDF/default car. extra adds a TF-bound body. entity targets a single message slot. */
  target: "primary" | "extra" | "entity";
  topic?: string;
  entity?: string;
  slot?: number;
  source: "auto" | "recording" | "builtin" | "pack" | "local" | "off";
  model?: string;
  pack?: string;
  version?: string;
  frame?: string;
  size?: Triple;
  offset?: Triple;
  rotation?: Triple; // degrees
  color?: string;
  opacity?: number;
  style?: "solid" | "wire";
  shadow?: boolean;
  staticPose?: boolean;
  jointMap?: Record<string,string>;
  jointTopic?: string;
  poseTopic?: string;
}
export const defaultModel:ModelBinding={id:"primary",target:"primary",source:"auto"};
