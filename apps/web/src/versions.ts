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
  video: () => Promise<FrameSource>;
  dispose: () => void;
}
let nextVersion = 1;
export async function openVersion(
  url: string,
  lazy: boolean,
  nudge: (id: number, pkg: DataSource) => void,
): Promise<Version> {
  const mod = await loadXvModule();
  const bundle =
    /\.xvp(?:\?|$)/i.test(url) && mod.bundle_dir ? await openXvpBundle(url, mod.XvpPackage, mod.bundle_dir) : null;
  const lp = bundle ?? (await openXvpDirPackage(url, mod.XvpPackage));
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
