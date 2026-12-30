import {trackCapture} from "./updateTasks";
import { useState, useRef, useEffect } from "react";
import { download } from "./review";
import { t } from "./i18n";
import { toast } from "./ui/Toast";
interface ElementCapture {
  CropTarget?: { fromElement(element: Element): Promise<unknown> };
}
interface CroppableTrack extends MediaStreamTrack {
  cropTo?(target: unknown): Promise<void>;
}
export function canCapturePanel() {
  return !!(window as ElementCapture).CropTarget && !!navigator.mediaDevices?.getDisplayMedia;
}
export function useTabCapture() {
  const [recording, set] = useState(false);
  const current = useRef<MediaRecorder | null>(null);
  const active = useRef<MediaStream | null>(null);
  const pending = useRef(false);
  const mounted = useRef(false);
  function release() {
    active.current?.getTracks().forEach((track) => track.stop());
    active.current = null;
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (current.current?.state === "recording") current.current.stop();
      release();
    };
  }, []);
  async function capture(video: boolean, region?: HTMLElement | null) {
    if (current.current?.state === "recording") {
      current.current.stop();
      return;
    }
    if (pending.current || active.current || (region && !canCapturePanel())) return;
    pending.current = true;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: "browser" },
        audio: false,
        preferCurrentTab: true,
      } as DisplayMediaStreamOptions);
      active.current = stream;
      if (!mounted.current) {
        release();
        return;
      }
      const track = stream.getVideoTracks()[0] as CroppableTrack;
      if (track.getSettings().displaySurface !== "browser") {
        release();
        toast(t("lab.pickTab"), "info");
        return;
      }
      if (region) {
        const cropTarget = (window as ElementCapture).CropTarget;
        if (!track.cropTo || !cropTarget || !region.isConnected) throw new Error("Panel capture unavailable");
        await track.cropTo(await cropTarget.fromElement(region));
      }
      if (video) {
        const chunks: Blob[] = [];
        const rec = (current.current = new MediaRecorder(stream));
        rec.ondataavailable = (e) => {
          if (e.data.size) chunks.push(e.data);
        };
        rec.onstop = () => {
          release();
          current.current = null;
          if (mounted.current) set(false);
          if (chunks.length)
            download(
              "traxis-" + Date.now() + (rec.mimeType.includes("mp4") ? ".mp4" : ".webm"),
              new Blob(chunks, { type: rec.mimeType }),
            );
        };
        track.onended = () => {
          if (rec.state === "recording") rec.stop();
        };
        rec.start(1000);
        trackCapture(rec);
        set(true);
      } else {
        const frame = document.createElement("video");
        frame.muted = true;
        frame.srcObject = stream;
        await frame.play();
        const canvas = document.createElement("canvas");
        canvas.width = frame.videoWidth;
        canvas.height = frame.videoHeight;
        canvas.getContext("2d")!.drawImage(frame, 0, 0);
        frame.srcObject = null;
        release();
        canvas.toBlob((data) => {
          if (data) download("traxis-" + Date.now() + ".png", data);
        });
      }
    } catch (err) {
      release();
      if (!(err instanceof DOMException && err.name === "NotAllowedError")) toast(t("lab.captureBlocked"), "danger");
    } finally {
      pending.current = false;
    }
  }
  return { recording, capture };
}
