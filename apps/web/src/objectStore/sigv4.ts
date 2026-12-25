/**
 * 对象存储直连（V2）：S3 兼容（AWS SigV4）的最小实现——只实现带 Range 的 GET 与 HEAD，
 * 不引 AWS SDK，守住首屏体积不变量。地址形如：
 *
 *   s3://bucket/key          → 凭据来自 URL 参数或本页会话（见 parseS3Url）
 *   s3://bucket/key?region=…&ak=…&sk=…&endpoint=…
 *
 * 匿名桶（公共读）不需要凭据：没有 ak/sk 时直接发普通 GET。
 * CORS：桶必须允许 GET/HEAD 与 `range`、`x-amz-content-sha256`、`authorization`、
 * `x-amz-date` 请求头；缓存头建议 `Cache-Control: public, max-age=31536000, immutable`
 * （对象不可变，块永远不变——见部署文档）。
 */

export interface S3Target {
  bucket: string;
  key: string;
  region: string;
  accessKey: string | null;
  secretKey: string | null;
  /** 兼容 MinIO / 本地对象存储；缺省 AWS 全局 */
  endpoint: string | null;
  token?: string | null;
}

// Keep credentials in the current page only. Never inherit credentials for another endpoint.
const connections = new Map<string, Omit<S3Target, "key">>();
export function parseS3Url(url: string): S3Target | null {
  if (!url.startsWith("s3://")) return null;
  const u = new URL(url);
  const bucket = u.host;
  if (!bucket) return null;
  const key = u.pathname.replace(/^\//, "");
  const q = u.searchParams;
  const saved = connections.get(bucket);
  if (saved && !u.search) return { ...saved, key };
  return { bucket, key, region: q.get("region") ?? "us-east-1",
    accessKey: q.get("ak"), secretKey: q.get("sk"), token: q.get("token"), endpoint: q.get("endpoint") };
}

export function openS3Session(url: string, target = parseS3Url(url)) {
  if (!target) return url;
  const { key, ...connection } = target;
  connections.set(target.bucket, connection);
  return "s3://" + target.bucket + (key ? "/" + key : "");
}

const sha256Hex = async (data: ArrayBuffer | Uint8Array): Promise<string> => {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

const hmac = async (key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> => {
  const k = await crypto.subtle.importKey("raw", key instanceof Uint8Array ? (key as BufferSource) : key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
};

const hexOf = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** SigV4 的 URI 编码（RFC 3986，保留字符更少） */
const uriEncode = (s: string, encodeSlash = true): string =>
  [...s]
    .map((c) => {
      if (/[A-Za-z0-9\-._~]/.test(c)) return c;
      if (c === "/" && !encodeSlash) return "/";
      return [...new TextEncoder().encode(c)].map((b) => `%${b.toString(16).toUpperCase()}`).join("");
    })
    .join("");

export interface SignedRequest {
  url: string;
  headers: Record<string, string>;
}

/** 为 GET/HEAD 签名（payload = 空，请求体为空） */
export async function signRequest(target: S3Target, method: "GET" | "HEAD", range: [number, number] | null): Promise<SignedRequest> {
  // endpoint（MinIO / 本地对象存储）给完整 origin；缺省 AWS 虚拟主机式
  const origin = target.endpoint ? new URL(target.endpoint).origin : `https://${target.bucket}.s3.${target.region}.amazonaws.com`;
  const o = new URL(origin);
  const host = o.host;
  const pathForCanonical = target.endpoint ? `/${target.bucket}/${uriEncode(target.key, false)}` : `/${uriEncode(target.key, false)}`;
  const url = `${o.protocol}//${host}${pathForCanonical}`;
  if (!target.accessKey || !target.secretKey) {
    return {url, headers: range ? {range: "bytes=" + range[0] + "-" + (Number.isFinite(range[1]) ? range[1] : "")} : {}};
  }
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = await sha256Hex(new Uint8Array(0));
  const headers: Record<string, string> = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (target.token) headers["x-amz-security-token"] = target.token;
  if (range) headers.range = `bytes=${range[0]}-${Number.isFinite(range[1]) ? range[1] : ""}`;
  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k].trim()}\n`).join("");
  const signedHeaders = sortedKeys.join(";");
  const canonicalRequest = [method, pathForCanonical, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${target.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(new TextEncoder().encode(canonicalRequest))].join("\n");
  const kDate = await hmac(new TextEncoder().encode(`AWS4${target.secretKey}`), dateStamp);
  const kRegion = await hmac(kDate, target.region);
  const kService = await hmac(kRegion, "s3");
  const kSigning = await hmac(kService, "aws4_request");
  const signature = hexOf(await hmac(kSigning, stringToSign));
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${target.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { url, headers };
}
