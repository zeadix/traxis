/**
 * 对象存储直连（V2）：把 s3:// 地址接进取数层（xfetch 的 resolver），SigV4 签名见 sigv4.ts。
 * 只处理 GET/HEAD；匿名桶（无凭据）发普通请求。预签名 URL 不在这里：它本身就是普通 https 地址。
 */
import { setResolver, type XResponse } from "../xfetch";
import { parseS3Url, signRequest } from "./sigv4";

const toResponse = (status: number, body: ArrayBuffer, length: number | null, contentRange: string): XResponse => ({
  ok: status >= 200 && status < 300,
  status,
  arrayBuffer: () => Promise.resolve(body),
  length,
  contentRange,
});

/** 安装 s3:// 的 resolver；幂等（重复调用无害）。 */
export function installObjectStoreResolver(): void {
  setResolver(async (url, init): Promise<XResponse | null> => {
    const target = parseS3Url(url);
    if (!target) return null;
    const signed = await signRequest(target, init.method === "HEAD" ? "HEAD" : "GET", init.range);
    const headers: Record<string, string> = { ...signed.headers };
    delete headers.host;
    if (init.rangeHeader) headers.range = init.rangeHeader;
    const resp = await fetch(signed.url, { method: init.method === "HEAD" ? "HEAD" : "GET", headers, signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000) });
    if (init.method === "HEAD") {
      const len = resp.headers.get("content-length");
      return toResponse(resp.status, new ArrayBuffer(0), len ? Number(len) : null, resp.headers.get("content-range") ?? "");
    }
    const body = await resp.arrayBuffer();
    const rangeHeader = resp.headers.get("content-range") ?? "";
    // 总长从 Content-Range 的 "/total" 段取
    const total = /\/(\d+)$/.exec(rangeHeader);
    return toResponse(resp.status, body, total ? Number(total[1]) : body.byteLength, rangeHeader);
  });
}
