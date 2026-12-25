/**
 * 探测 XVP 数据包是否可访问。
 *
 * 不能只看 HTTP 状态：Vite dev server 对未知路径会回退到首页并返回 200，
 * 只看状态码会把「包不存在」当成「包存在」，随后页面空等到超时才失败。
 * 所以这里要求响应确实是 XVP 的 manifest.json。
 */
export async function packageAvailable(base, pkg) {
  try {
    const resp = await fetch(`${base}${pkg}/manifest.json`, { signal: AbortSignal.timeout(10000) });
    if (!resp.ok) return false;
    if (!(resp.headers.get("content-type") ?? "").includes("json")) return false;
    const m = await resp.json();
    return !!m && typeof m === "object" && ("channels" in m || "format_version" in m);
  } catch {
    return false;
  }
}
