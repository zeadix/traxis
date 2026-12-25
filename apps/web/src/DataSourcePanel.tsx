/** 数据源信息（对标 Foxglove Data Source info）：包元数据、通道/轨道统计、编码分布。 */
import { t, type StringKey } from "./i18n";
import type { LoadedPackage } from "./loader";

export interface DataSourcePanelProps {
  loaded: LoadedPackage;
  channels: { id: number; topic: string; encoding: string; kind?: string; schemaName?: string }[];
  projectName?: string;
  location?: string;
  live: boolean;
}

const trackNames = new Map<string, StringKey>([
  ["image","panel.image"], ["video","panel.video"], ["audio","panel.audio"], ["pointcloud","ds.pointcloud"],
  ["midrate","ds.midrate"], ["state","ds.state"], ["unknown","ds.unknown"],
]);

export function DataSourcePanel({ loaded, channels, projectName, location, live }: DataSourcePanelProps) {
  const byEncoding = new Map<string, number>();
  const byKind = new Map<string, number>();
  for (const c of channels) {
    byEncoding.set(c.encoding, (byEncoding.get(c.encoding) ?? 0) + 1);
    const k = c.kind || "unknown";
    byKind.set(k, (byKind.get(k) ?? 0) + 1);
  }
  const row = (key: string, value: string | number, id = key) => (
    <div key={id}><dt>{key}</dt><dd>{value}</dd></div>
  );
  return (
    <div className="xv-data-info">
      <dl>
        {projectName && row(t("layouts.pkgLabel"), projectName)}
        {location && row(t("ds.location"), location)}
        {row(t("stats.channels"), channels.length)}
        {!live && <>
          {row(t("stats.tracks"), loaded.info.trackCount)}
          {row(t("stats.messages"), loaded.info.messageCount.toLocaleString())}
          {row(t("stats.duration"), `${((loaded.info.endNs - loaded.info.startNs) / 1e9).toFixed(2)} s`)}
          {row(t("ds.packFiles"), loaded.packPaths.length)}
          {row(t("stats.videoTracks"), loaded.info.videoTracks.length)}
        </>}
      </dl>
      {channels.length > 0 && <>
        <h3>{t("ds.encodingDistribution")}</h3>
        <dl>{[...byEncoding].map(([k, v]) => row(k || t("ds.unknown"), v, k))}</dl>
        <h3>{t("ds.trackTypes")}</h3>
        <dl>{[...byKind].map(([k, v]) => {
          const label = trackNames.get(k);
          return row(label ? t(label) : k, v, k);
        })}</dl>
      </>}
    </div>
  );
}
