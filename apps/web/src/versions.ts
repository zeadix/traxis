import { xvpDataSource, type DataSource } from "./datasource";
import { openXvpDirPackage, openXvpBundle, ensurePack } from "./loader";
import { loadXvModule } from "./wasm";
import { isolateRanges, sparseBudgetBytes } from "./sparsePack";
import type { ChannelLike } from "./panels/registry";
import { createFrameSource, type FrameSource } from "./frame-source";

export interface Version {
  id: number;
  label: string;
  channels: ChannelLike[];
  pkg: DataSource;
  offsetMs: number;
  partial?: boolean;
  video: () => Promise<FrameSource>;
  dispose: () => void;
}
let nextVersion = 1;
export async function openVersion(
  url: string,
  lazy: boolean,
  nudge: (id: number, pkg: DataSource) => void,
): Promise<Version> {
  const module = loadXvModule();
  const bundle =
    /\.xvp(?:\?|$)/i.test(url) ? await openXvpBundle(url, module) : null;
  const lp = bundle ?? (await openXvpDirPackage(url, module.then(mod => mod.XvpPackage)));
  const id = nextVersion++,
    cancel = isolateRanges(lp.pkg, url);
  let released = false,
    source: Promise<FrameSource> | undefined;
  if (lazy) {
    lp.pkg.set_sparse_budget(sparseBudgetBytes());
    lp.pkg.set_block_lazy(true);
  }
  const wrap = (): DataSource =>
    xvpDataSource(lp.pkg, url, lp.packPaths, lp.info, (p) => ensurePack(lp, url, p), {
      lazy,
      onNudge: () => {
        if (!released) nudge(id, wrap());
      },
    });
  return {
    id,
    pkg: wrap(),
    offsetMs: 0,
    label: url.split("?")[0].split("/").filter(Boolean).pop() ?? "B",
    channels: JSON.parse(lp.pkg.channels_json()),
    video: () => (source ??= createFrameSource(lp.pkg, url, lp.info, lp, lazy)),
    dispose() {
      released = true;
      cancel();
      void source?.then(
        (s) => s.dispose?.(),
        () => {},
      );
    },
  };
}

// Compare one independently loaded MCAP window. Its in-memory packs never
// replace the active recording's mem: resolver.
export async function openMcapVersion(input: File | string, seconds: number, signal: AbortSignal): Promise<Version> {
  const [{ prepareMcapWindow }, { XvpPackage }] = await Promise.all([import("./convertClient"), loadXvModule()]);
  const converted = await prepareMcapWindow(input, { seconds }, signal);
  const loaded = converted.open(XvpPackage, true);
  const { pkg, info, packPaths } = loaded;
  const label = typeof input === "string" ? input.split(/[?#]/)[0].split("/").pop() || "MCAP" : input.name;
  let video: Promise<FrameSource> | undefined;
  return {
    id: nextVersion++,
    pkg: xvpDataSource(pkg, converted.base, packPaths, info),
    channels: JSON.parse(pkg.channels_json()),
    label,
    offsetMs: 0,
    partial: !!converted.info && (converted.info.first > 0 || converted.info.next < converted.info.total),
    video: () => (video ??= createFrameSource(pkg, converted.base, info, undefined, false)),
    dispose() {
      void video?.then(source => source.dispose?.(), () => {});
    },
  };
}
