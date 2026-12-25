/**
 * Plot 面板第一次打开、还没有曲线清单时画哪一条。
 *
 * 优先画一条真正的数值曲线：画第一个带「标量」数值路径的通道的第一个标量路径（如 speed_kph）。
 * 带数组下标的路径（frameTransforms.0.rotation.w）只是某个数组元素，不算。转换时推荐画 Plot 的
 * 通道排在其它通道前面——场景、点云这类通道的数值字段多是颜色和尺寸，画出来没有意义。
 * 字段路径是转换时预计算进 manifest 的；包里没有（早先转的包、纯图像包）就退回 `__size`：
 * 消息字节数，任何通道都画得出来。
 */
export interface SeedChannel {
  id: number;
  paths?: string[];
  recommendedPanel?: string;
}

export interface SeedSeries {
  channelId: number;
  path: string;
}

/** 路径里带数组下标：a.0、a.0.b。 */
export function isIndexedPath(path: string): boolean {
  return /(^|\.)\d+(\.|$)/.test(path);
}

/**
 * 路径的「主信号」打分：挑初始曲线时优先有物理含义的字段（速度、位置、踏板、电压这类），
 * 元数据字段（时间戳、序号、状态位、帧 id）排后面。分数越高越优先；返回 -1 的不参与。
 */
export function pathScore(path: string): number {
  const p = path.toLowerCase();
  if (/(^|\.)(sec|nsec|stamp|seq|frame_id|id|status|flags?|error_code)$/.test(p)) return -1;
  let score = 0;
  if (/(speed|vel|throttle|brake|steer|accel|gear|rpm|soc|volt|current|power|temp|pressure|altitude|range|distance|yaw_rate)/.test(p)) score += 4;
  if (/(^|\.)(x|y|z|lat|lon|lng|latitude|longitude|yaw|pitch|roll|heading)$/.test(p)) score += 2;
  if (/position|pose|odometry|odom/.test(p)) score += 1;
  if (/header/.test(p)) score -= 2;
  if (/(covariance|uncertainty|dbs|quality|diagnostic)/.test(p)) score -= 1;
  return score;
}

export function seedSeries(channels: SeedChannel[]): SeedSeries | null {
  const first = channels[0];
  if (!first) return null;
  // 每个通道挑「分数最高的标量路径」；通道之间推荐 Plot 的优先
  const bestOf = (c: SeedChannel) => {
    const scalars = (c.paths ?? []).filter((p) => !isIndexedPath(p));
    let best: { path: string; score: number } | null = null;
    for (const p of scalars) {
      const score = pathScore(p);
      if (score < 0) continue;
      if (!best || score > best.score) best = { path: p, score };
    }
    return best;
  };
  const hit =
    channels.find((c) => c.recommendedPanel === "plot" && bestOf(c) !== null) ??
    channels.find((c) => bestOf(c) !== null);
  if (hit) return { channelId: hit.id, path: bestOf(hit)!.path };
  // 全是元数据字段：退回第一个标量路径；再不行按消息大小画
  const anyScalar = channels.find((c) => (c.paths ?? []).some((p) => !isIndexedPath(p)));
  return anyScalar
    ? { channelId: anyScalar.id, path: (anyScalar.paths ?? []).find((p) => !isIndexedPath(p))! }
    : { channelId: first.id, path: "__size" };
}
