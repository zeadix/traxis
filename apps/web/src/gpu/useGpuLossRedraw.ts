/**
 * 共享 GPU device 每丢一次就变一个数：画完就不管的 2D 画布面板把它放进绘制 effect 的依赖里。
 *
 * device 丢失意味着 GPU 上下文正在出问题，接着整页的加速画布（accelerated canvas）都可能被清空——
 * 而浏览器不为 2D 画布发任何事件（contextlost 只有 WebGL 有），面板无从得知自己被擦掉了。
 * 只能拿 device 丢失当信号。清空比这个信号晚一拍（实测发生在信号之后一秒之内），
 * 所以丢一次分三个时刻各重画一遍，宁可多画。
 */
import { useEffect, useRef, useState } from "react";
import { onSharedDeviceLost } from "./video-pipeline";

/** 丢失后多少毫秒各重画一次 */
const REDRAW_AT_MS = [300, 1000, 2500];

export function useGpuLossRedraw(): number {
  const [epoch, setEpoch] = useState(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    const unsubscribe = onSharedDeviceLost(() => {
      // 连着丢：之前排下的重画作废，按这一次重新排
      timers.current.forEach(clearTimeout);
      timers.current = REDRAW_AT_MS.map((ms) => setTimeout(() => setEpoch((e) => e + 1), ms));
    });
    return () => {
      unsubscribe();
      timers.current.forEach(clearTimeout);
      timers.current = [];
    };
  }, []);
  return epoch;
}
