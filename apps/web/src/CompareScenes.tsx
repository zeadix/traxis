import { lazy, Suspense, useMemo, useState } from "react";
import type { DataSource } from "./datasource";
import { t } from "./i18n";
import { isSceneChannel, type ChannelLike } from "./panels/registry";
import type { ObjectRef } from "./scene/parse";
import { DetectionComparison, detectionText } from "./DetectionComparison";
import { Button } from "./ui/Button";
import { TopicSelect } from "./ui/TopicSelect";
import { reviewRole } from "./telemetry/reviewBindings";
import "./compareScenes.css";

const View = lazy(async () => ({ default: (await import("./Scene3DPanel")).Scene3DPanel }));

interface Props {
  a: DataSource;
  b: DataSource;
  channelsA: ChannelLike[];
  channelsB: ChannelLike[];
  timeA: number;
  timeB: number;
  inRange: boolean;
  object?: ObjectRef | null;
  onObject?: (object: ObjectRef | null) => void;
  playing?: boolean;
}

export function CompareScenes({ a, b, channelsA, channelsB, timeA, timeB, inRange, object, onObject, playing }: Props) {
  const [group] = useState(() => ({}));
  const [inspect, setInspect] = useState(false);
  const [highlight, setHighlight] = useState<{ a:ObjectRef|null; b:ObjectRef|null; timeA:number; timeB:number;
    sourceA:object; sourceB:object }>();
  const [sync, setSync] = useState(true);
  const preset=reviewRole(a)==="regression" && reviewRole(b)==="candidate" ? "/perception/objects" : "";
  // Both synthetic lists use the same base_link. Framing each independently
  // makes an intentionally missing object look like motion of the observer.
  const comparisonCamera = useMemo(() => ({
    group,enabled:sync,initial:preset ? {yaw:-2.48,pitch:.75,dist:21,target:[4,0,1]} : undefined,
  }), [group,sync,preset]);
  const [topics, setTopics] = useState({ A: preset, B: preset });
  const [grids, setGrids] = useState({ A: true, B: true });
  const left = channelsA.filter(isSceneChannel);
  const right = channelsB.filter(isSceneChannel);
  const selected = left.find(c => c.id === object?.channel);
  const first = left.find(c => c.topic === topics.A) ?? selected ?? left[0];
  const second = right.find(c => c.topic === topics.B) ?? right.find(c => c.topic === first?.topic) ?? right[0];
  // Only transfer an ID across identical topic names or an explicitly mapped B topic.
  const sameTopic = first && second && (first.topic === second.topic || topics.B === second.topic);
  const other = object && selected && sameTopic && selected.id === first.id ? { channel: second.id, id: object.id } : null;

  const focused = highlight?.timeA === timeA && highlight.timeB === timeB && highlight.sourceA === (a.recordingIdentity ?? a.info) &&
    highlight.sourceB === (b.recordingIdentity ?? b.info) && !playing ? highlight : undefined;

  return <section className="xv-compare-scenes" data-regression={!!preset || undefined} aria-label={t("compare.scenes")}>
    <label><input type="checkbox" checked={sync} onChange={e => setSync(e.target.checked)} /> {t("compare.syncScenes")}</label>
    <Button size="sm" aria-expanded={inspect} onClick={() => {
      setInspect(!inspect);
      setHighlight(undefined);
    }}>{detectionText("compare.detectionTitle")}</Button>
    {inspect && <DetectionComparison a={{ds:a, channels:channelsA, preferred:first?.id, time:timeA}}
      b={{ds:b, channels:channelsB, preferred:second?.id, time:timeB}} inRange={inRange} playing={playing}
      onHighlight={(left, right) => {
        setHighlight({ a:left, b:right, timeA, timeB, sourceA:a.recordingIdentity ?? a.info, sourceB:b.recordingIdentity ?? b.info });
        const sceneA = left && channelsA.find(c => c.id === left.channel && isSceneChannel(c));
        const sceneB = right && channelsB.find(c => c.id === right.channel && isSceneChannel(c));
        setTopics(cur => ({ A:sceneA ? sceneA.topic : cur.A, B:sceneB ? sceneB.topic : cur.B }));
        if (sceneA) onObject?.(left);

      }} />}
    <div className="xv-compare-scenes__views">
      {(["A", "B"] as const).map(side => {
        const primary = side === "A";
        const pack = primary ? a : b;
        const channel = primary ? first : second;
        const list = primary ? left : right;
        return <div key={side} className="xv-compare-scenes__side">
          <TopicSelect className="xv-select" aria-label={primary ? t("compare.sceneA") : t("compare.sceneB")}
            value={channel?.topic ?? ""} onChange={e => setTopics(cur => ({ ...cur, [side]: e.target.value }))}>
            {!channel && <option value="">{t("compare.pickChannel")}</option>}
            {list.map(c => <option key={c.id} value={c.topic} data-topic={c.topic}>{c.topic}</option>)}
          </TopicSelect>
          <div className="xv-compare-scenes__view" data-compare-scene={side}>
            <Suspense fallback={<span>{t("app.loading")}</span>}>
              {channel && (primary || inRange) ? <View
                ds={pack} channels={primary ? channelsA : channelsB} channelId={channel.id}
                timeNs={primary ? timeA : timeB} comparisonCamera={comparisonCamera}
                panelId={"compare-" + side} pkgUrl={pack.baseUrl}
                linkedObject={focused ? primary ? focused.a : focused.b : primary ? object : other}
                onLinkObject={primary ? next => { setHighlight(undefined); onObject?.(next); } : undefined}
                visibility={{ grid: grids[side] }} onGridChange={grid => setGrids(cur => ({ ...cur, [side]: grid }))}
                onTopicSolo={id => {
                  const chosen = list.find(c => c.id === id);
                  if (chosen) setTopics(cur => ({ ...cur, [side]: chosen.topic }));
                }}
                playing={playing}
              /> : <span>{t(!primary && !inRange ? "ux.outside" : "compare.channelMissing")}</span>}
            </Suspense>
          </div>
        </div>;
      })}
    </div>
  </section>;
}
