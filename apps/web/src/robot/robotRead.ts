import { useEffect, useMemo, useRef, useState } from "react";
import { localText, getLang } from "../i18n";
import { message, type Channel, type ReviewProps } from "../review";
import { obj, previousNs, sampleCursor, type Row, type Sample } from "./robotData";
import { isJointFeedback, robotChannels, robotCompanion, robotMatch } from "./robotSignals";
import words from "./robotWords.json";

export type Label = keyof typeof words;
export const word = (label: Label) => (getLang() === "zh" ? words[label][0] : localText(words[label][1]));
export type Props = ReviewProps & {url: string; playing: boolean};
export type Input = ReturnType<typeof useInput>;
export type Main = Props & {input: Input; expanded:boolean};

export function useInput(props: Props, type = String(props.win.type), key = "channel", primary?: Channel, at = props.timeNs) {
  const { ds, channels, win } = props;
  const options = useMemo(() => robotChannels(type, channels), [type, channels]);
  const automatic = useMemo(() => key === "channel" ? robotMatch(type,channels)
    : key==="jointChannel" && primary && isJointFeedback(primary) ? primary
    : robotCompanion(type,channels,primary), [key, type, channels, primary]);
  const id = key === "channel" ? (win.settings?.unbound ? -1 : win.settings?.channel ?? win.bindId ?? automatic?.id ?? -1) : win.settings?.[key];
  const channel = id == null ? automatic : options.find(c=>c.id===id);
  const lookup = useMemo(() => {
    if (!ds || !channel || at<0) return;
    try {
      return sampleCursor(ds,channel.id,at);
    } catch { return; }
  }, [ds, channel, at]);
  const latest = lookup?.ns;
  // Resolve against the original cursor. Feeding a rounded epoch stamp back as
  // the query can pick the sample immediately before the one we wanted.
  const snapshot = useMemo((): {value: Row; issue?: Label} => {
    if (!channel) return {value:{}, issue:"noMatch"};
    if (!ds || !lookup) return {value:{}, issue:"empty"};
    try {
      const value = obj(message(ds,channel,lookup.cursor));
      return Object.keys(value).length ? {value} : {value, issue:"invalid"};
    } catch { return {value:{}, issue:"decode"}; }
  }, [ds, channel, latest]);
  return {key, channel, automatic, id, options, ns: latest, ...snapshot};
}

const maxPoints = 1024;
type Cache<T> = { key: object; id: number; project: (v:Row)=>T; points: Sample<T>[] };
/** Walk actual log timestamps instead of polling at the display rate. Merge the
 * previous interval on overlap and discard future points on reverse seek.
 * Only the projected fields are retained. Stop on sparse misses; a replacement
 * data source facade restarts the read once the requested block is available. */
export function useHistory<T>({ds, timeNs, t0}: Props, input: Input, seconds:number, project:(v:Row)=>T) {
  const cache = useRef<Cache<T> | null>(null);
  const [history, publish] = useState<Cache<T> | null>(null);
  const channel = input.channel;
  const key = ds?.info ?? ds;
  const start = Math.max(t0,timeNs - seconds * 1e9);
  useEffect(() => {
    if (!ds || !key || !channel || !ds.latest_log_time || input.ns===undefined) {
      cache.current=null;
      publish(null);
      return;
    }
    const old = cache.current;
    const keep = old && old.key===key && old.id===channel.id && old.project===project
      ? old.points.filter(p=>p.ns>=start && p.ns<=timeNs) : [];
    let timer = 0;
    let cursor = timeNs;
    const points: Sample<T>[] = [];
    let mayOverlap = true;
    const collect = () => {
      const deadline = performance.now()+2;
      while (cursor>=start && points.length<maxPoints) {
        try {
          const hit=sampleCursor(ds,channel.id,cursor);
          if (!hit || hit.ns<start) break;
          const ns=hit.ns;
          if (mayOverlap && keep.length && ns===keep[keep.length-1].ns) {
            const from=Math.max(0,keep.length-(maxPoints-points.length));
            for (let i=keep.length-1; i>=from; i--) points.push(keep[i]);
            cursor=previousNs(keep[from].ns);
            mayOverlap=false;
          } else {
            const value = project(obj(message(ds,channel,hit.cursor)));
            points.push({ns,value});
            cursor=previousNs(ns);
          }
        } catch { break; }
        if (performance.now()>=deadline && cursor>=start) {
          timer = requestAnimationFrame(collect);
          break;
        }
      }
      cache.current={key,id:channel.id,project,points:points.slice().reverse()};
      publish(cache.current);
    };
    collect();
    return ()=>cancelAnimationFrame(timer);
  }, [ds, key, channel, input.ns, seconds, t0, project]);
  const samples = history && history.key===key && history.id===channel?.id && history.project===project ?
    history.points.filter(p=>p.ns>=start && p.ns<=timeNs) : [];
  return {samples,limited:samples.length>=maxPoints};
}
