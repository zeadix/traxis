/**
 * 对象存储直连（V2）：把 s3:// 地址接进取数层（xfetch 的 resolver），SigV4 签名见 sigv4.ts。
 * 只处理 GET/HEAD；匿名桶（无凭据）发普通请求。预签名 URL 不在这里：它本身就是普通 https 地址。
 */
import { httpBytes, setResolver, type XResponse } from "../xfetch";
import { parseS3Url, signRequest } from "./sigv4";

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
    return httpBytes(resp);
  });
}
