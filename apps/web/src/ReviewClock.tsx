import { useEffect, useRef } from "react";

export interface ReviewPlaybackState {
  timeNs: number;
  playing: boolean;
  speed: number;
}

interface ReviewClockProps {
  session: string;
  source: string;
  leader: boolean;
  follow: boolean;
  startNs: number;
  endNs: number;
  read: () => ReviewPlaybackState;
  apply: (state: ReviewPlaybackState) => void;
}

interface Snapshot extends ReviewPlaybackState {
  startNs: number;
  endNs: number;
  sent: number;
}

function snapshot(value: unknown, startNs: number, endNs: number): Snapshot | undefined {
  if (!value || typeof value !== "object") return;
  const state = value as Snapshot;
  if (state.startNs !== startNs || state.endNs !== endNs ||
      !Number.isFinite(state.timeNs) || state.timeNs < startNs || state.timeNs > endNs ||
      typeof state.playing !== "boolean" || !Number.isFinite(state.speed) || state.speed < .05 || state.speed > 32 ||
      !Number.isFinite(state.sent) || Math.abs(Date.now() - state.sent) > 2000) return;
  return state;
}

/** An unguessable per-open same-origin channel carries playback state only. */
export default function ReviewClock(props: ReviewClockProps) {
  const latest = useRef(props);
  latest.current = props;
  const boundSource = useRef(props.source);
  const { session, source, leader, follow, startNs, endNs } = props;

  useEffect(() => {
    if (source !== boundSource.current || (!leader && !follow) || typeof BroadcastChannel === "undefined") return;
    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel("traxis-review-clock:" + session);
    } catch { return; }

    let previous: ReviewPlaybackState | undefined;
    let requestedUntil = 0;
    const send = (force: boolean) => {
      const state = latest.current.read();
      if (!force && previous?.timeNs === state.timeNs && previous.playing === state.playing && previous.speed === state.speed) return;
      previous = state;
      channel.postMessage({ ...state, startNs, endNs, sent: Date.now() });
    };
    channel.onmessage = ({ data }) => {
      if (leader) {
        if (data === "request") {
          requestedUntil = Date.now() + 7500;
          send(true);
        }
      } else {
        const state = snapshot(data, startNs, endNs);
        if (state) latest.current.apply(state);
      }
    };
    const request = () => channel.postMessage("request");
    const interval = leader ? setInterval(() => {
      if (Date.now() < requestedUntil) send(false);
    }, 200) : setInterval(request, 2500);
    if (!leader) {
      request();
      document.addEventListener("visibilitychange", request);
    }
    return () => {
      clearInterval(interval);
      if (!leader) document.removeEventListener("visibilitychange", request);
      channel.close();
    };
  }, [session, source, leader, follow, startNs, endNs]);

  return null;
}
