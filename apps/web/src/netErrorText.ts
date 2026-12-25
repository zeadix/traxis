/**
 * 取数失败的原因与建议（W2）：把 netError.ts 的分类结果翻译成界面文字。
 * i18n 键在 neterr.*。
 */
import { getLang, t } from "./i18n";
import { classifyNetError, errorText, isMixedContent, type NetErrorKind } from "./netError";

export interface NetErrorPresentation {
  kind: NetErrorKind;
  /** 给用户看的原因 */
  reason: string;
  /** 建议；没有就 undefined */
  suggestion?: string;
  /** 原始错误文字与出错的地址（「技术细节」） */
  detail: string;
}

function isCrossOrigin(url?: string): boolean {
  if (!url || typeof location === "undefined") return false;
  try {
    return new URL(url, location.href).origin !== location.origin;
  } catch {
    return false;
  }
}

/** 地址的短写法：同源只留路径，跨源留主机加路径（查询串不要；片段短才留）。 */
function shortUrl(url?: string): string {
  if (!url) return "";
  try {
    const u = new URL(url, typeof location !== "undefined" ? location.href : undefined);
    const path = `${u.pathname}${u.hash && u.hash.length < 40 ? u.hash : ""}`;
    return isCrossOrigin(url) ? `${u.host}${path}` : path;
  } catch {
    return url.length > 80 ? `${url.slice(0, 77)}…` : url;
  }
}

function joinSentences(a: string, b: string): string {
  return getLang() === "zh" ? `${a}。${b}` : `${a}. ${b}`;
}

/**
 * 错误 → 原因 + 建议。`urlHint` 是这次取数的目标地址：错误文字里没带地址时（网络错误）用它判断
 * 跨域与混合内容。认不出来的错误原样当原因（没有建议）——技术性的失败不该被吞成一句客套话。
 */
export function netErrorPresentation(err: unknown, urlHint?: string): NetErrorPresentation {
  const detail = errorText(err);
  const info = classifyNetError(err);
  const url = info.url ?? urlHint;
  const base: NetErrorPresentation = { kind: info.kind, reason: detail, detail: [detail, url && detail !== url ? url : ""].filter(Boolean).join("\n") };
  switch (info.kind) {
    case "offline":
      return { ...base, reason: t("neterr.offline"), suggestion: t("neterr.offlineHint") };
    case "unreachable": {
      if (isMixedContent(url)) {
        return { ...base, kind: "mixed-content", reason: t("neterr.mixedContent"), suggestion: t("neterr.mixedContentHint") };
      }
      const host = shortUrl(url);
      let suggestion = t("neterr.unreachableHint");
      if (isCrossOrigin(url)) suggestion = joinSentences(suggestion, t("neterr.corsHint"));
      return { ...base, reason: host ? t("neterr.unreachableHost", { host }) : t("neterr.unreachable"), suggestion };
    }
    case "not-found":
      return { ...base, reason: t("neterr.notFoundStatus", { status: info.status }), suggestion: t("neterr.notFoundHint") };
    case "forbidden":
      return { ...base, reason: t("neterr.forbiddenStatus", { status: info.status }), suggestion: t("neterr.forbiddenHint") };
    case "server":
      return { ...base, reason: t("neterr.serverStatus", { status: info.status }), suggestion: t("neterr.serverHint") };
    case "range":
      return { ...base, reason: t("neterr.rangeStatus", { status: info.status }), suggestion: t("neterr.rangeHint") };
    case "not-package":
      return { ...base, reason: t("neterr.notPackage"), suggestion: t("neterr.notPackageHint") };
    case "pack":
      return { ...base, reason: t("neterr.pack"), suggestion: t("neterr.packHint") };
    default:
      return base;
  }
}
