export type Signals = Record<string, unknown>;
export type Point = { t: number; data: Signals };
export type ProProps = Point & {
  kind: string;
  history: Point[];
  duration: number;
  seek: (seconds: number) => void;
  selected: string;
  set: (key: string, value: unknown) => void;
  select: (id: string) => void;
  en: boolean;
  settings: Signals;
  live?: boolean;
};
