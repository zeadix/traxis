import { useEffect, useMemo, useRef, useState } from "react";
import type { DataSource } from "../datasource";
import type { PlotPanelProps } from "../PlotPanel";
import type { ChannelLike } from "../panels/registry";
import { gpsTrack, type GpsBinding, type GpsTrack } from "./gps.ts";
import { gpsOwner, gpsRange, gpsRequest, joinGpsTrack, subscribeGps } from "./gpsReader.ts";

export type { GpsBinding, GpsTrack } from "./gps.ts";
export { gpsWindowNs } from "./gps.ts";

interface TrackOptions {
  ds: DataSource | null;
  channels: readonly ChannelLike[];
  bindings: readonly GpsBinding[];
  timeNs: number;
  t0: number;
  t1: number;
  worker?: PlotPanelProps["worker"];
  overview?: boolean;
}

interface State {
  owner: object | null;
  source: string;
  keys: string[];
  first: number;
  last: number;
  tracks: GpsTrack[];
}

const missing: GpsTrack = { ...gpsTrack([], []), error: "missing" };
const pending = gpsTrack([], [], true);

export function useGpsTracks({ ds, channels, bindings, timeNs, t0, t1, worker, overview }: TrackOptions): GpsTrack[] {
  // Lazy-query nudges rebuild a facade. Only a new package should invalidate
  // an in-flight range request. A live source owns its own moving window.
  const owner = gpsOwner(ds);
  const source = ds?.baseUrl ?? "";
  const [first, last] = ds?.kind === "live" ? [0, 0]
    : ds?.windowSeries ? [ds.start_time_ns(), ds.end_time_ns()]
      : gpsRange(t0, t1, timeNs, overview);
  const selected = useMemo(() => {
    const byId = new Map(channels.map(ch => [ch.id, ch]));
    return bindings.map(b => byId.get(b.channel));
  }, [channels, bindings]);
  const keys = useMemo(() => selected.map((c, i) =>
    JSON.stringify([bindings[i], c && [c.topic, c.encoding, c.schemaName, c.paths]])
  ), [bindings, selected]);
  const signature = JSON.stringify(keys);
  const [state, setState] = useState<State>();
  const prior = useRef<State | undefined>(undefined);

  // An edit to one comparison row must not clear other rows. A seek out of
  // the old time range must not temporarily display the previous last fix.
  function retained(previous?: State) {
    if (!previous || previous.source !== source) return;
    if (previous.owner !== owner && !ds?.continuousWindow) return;
    if (ds?.kind !== "live" && !ds?.windowSeries && (previous.first !== first || previous.last !== last)
      && (timeNs < previous.first || timeNs > previous.last)) return;
    return previous;
  }

  useEffect(() => {
    const previous = retained(prior.current);
    const tracks = bindings.map((_, i) => ds && selected[i] ? pending : missing);
    const publish = () => {
      const next = { owner, source, keys, first, last, tracks: tracks.slice() };
      prior.current = next;
      setState(next);
    };
    if (!ds || !bindings.length) { publish(); return; }
    let initializing = true;
    const stop = bindings.map((binding, i) => {
      const channel = selected[i];
      if (!channel) return;
      const request = gpsRequest(channel, binding, first, last);
      const old = previous?.tracks[previous.keys.indexOf(keys[i])];
      return subscribeGps(ds, worker, request, timeNs, track => {
        if (ds.windowSeries && old) tracks[i] = joinGpsTrack(old, track);
        else if (track.loading && old?.points.length && old.points[0].t <= timeNs && old.points.at(-1)!.t >= timeNs)
          tracks[i] = { ...old, loading: true };
        else tracks[i] = track;
        if (!initializing) publish();
      });
    });
    initializing = false;
    publish();
    return () => { for (const unsubscribe of stop) unsubscribe?.(); };
    // 'signature' represents binding + channel metadata, [first,last] is a
    // discrete playback bucket. Inline worker adapters can change every tick.
  }, [owner, source, signature, first, last]);

  const current = retained(state);
  if (current && current.keys.length === keys.length && keys.every((key, i) => current.keys[i] === key))
    return current.tracks;
  return keys.map((key, i) => current?.tracks[current.keys.indexOf(key)] ?? (ds && selected[i] ? pending : missing));
}
