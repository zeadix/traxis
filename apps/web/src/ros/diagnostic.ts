export interface Diagnostic {
  key: string;
  name: string;
  hardware: string;
  level: number;
  text: string;
  values: [string, string][];
  time: number;
  channel: number;
}
export function diagnostics(value: unknown, time: number, channel: number): Diagnostic[] {
  if (!value || typeof value !== "object") return [];
  const entries = (value as { status?: unknown }).status;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((s) => {
    if (!s || typeof s !== "object" || typeof s.name !== "string") return [];
    const hardware = String(s.hardware_id ?? s.hardwareId ?? "");
    const level =
      typeof s.level === "string" && s.level.length === 1 && s.level.charCodeAt(0) < 4
        ? s.level.charCodeAt(0)
        : Number(s.level);
    const pairs = Array.isArray(s.values)
      ? s.values
          .filter((p: unknown) => p && typeof p === "object")
          .map((p: { key?: string; value?: unknown }) => [String(p.key ?? ""), String(p.value ?? "")])
      : [];
    return [
      {
        key: JSON.stringify([channel, hardware, s.name]),
        name: s.name,
        hardware,
        level: [0, 1, 2, 3].includes(level) ? level : 3,
        text: String(s.message ?? ""),
        values: pairs,
        time,
        channel,
      },
    ];
  });
}
