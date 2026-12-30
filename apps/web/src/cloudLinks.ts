const media = /^\/cloud\/media\/[a-f0-9]{32}\/recording\.(xvp|mcap)$/;
const idPattern = /^[a-f0-9]{32}$/;
const limit = 31 * 24 * 60 * 60;

export const isCloudMedia = (path: unknown): path is string => typeof path === "string" && media.test(path);
const isPosition = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= limit;

export function clipPlayback(data: unknown) {
  if (!data || typeof data !== "object") return;
  const { url, start, end } = data as Record<string, unknown>;
  if (!isCloudMedia(url) || !isPosition(start) || !isPosition(end) || end <= start) return;
  return { url, start, end };
}

export function clipUrl(value: unknown) {
  if (typeof value !== "string" || !idPattern.test(value)) return;
  const link = new URL(location.pathname, location.origin);
  link.searchParams.set("clip", value);
  const locale = new URLSearchParams(location.search).get("lang");
  if (locale) link.searchParams.set("lang", locale);
  return link;
}

export async function openCloudClip(value: string) {
  if (!idPattern.test(value)) throw new Error("invalid clip");
  const response = await fetch("/cloud/api/clips/" + value,
    { credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store" });
  if (!response.ok) throw new Error("unavailable clip");
  const clip = clipPlayback(await response.json());
  if (!clip) throw new Error("invalid clip");
  const target = new URL(location.pathname, location.origin);
  target.searchParams.set("pkg", clip.url);
  target.searchParams.set("t", String(clip.start));
  target.searchParams.set("clipEnd", String(clip.end));
  return target;
}
