/**
 * 取数失败的引导（W2）：原因、建议、重试按钮；原始错误文字收在「技术细节」里。
 * 认不出来的错误原样当原因显示，不给建议——技术性的失败不该被吞成一句客套话。
 */
import { Button } from "./Button";
import { Icon } from "./Icon";
import { t } from "../i18n";
import { netErrorPresentation } from "../netErrorText";

export function NetErrorBox({
  message,
  urlHint,
  onRetry,
  children,
}: {
  /** 原始错误文字（取数链路抛出来的） */
  message: string;
  /** 这次取数的目标地址：错误文字里没带地址时（网络错误）用它判断跨域与混合内容、报出主机 */
  urlHint?: string;
  onRetry?: () => void;
  children?: React.ReactNode;
}) {
  const { kind, reason, suggestion, detail } = netErrorPresentation(message, urlHint);
  return (
    <div className="xv-neterror" role="alert" data-neterror-kind={kind}>
      <div className="xv-neterror__reason">
        <Icon name="warning" size={14} />
        <span>{reason}</span>
      </div>
      {children ?? (suggestion && <div className="xv-neterror__hint">{suggestion}</div>)}
      {detail && detail !== reason && (
        <details className="xv-neterror__detail">
          <summary>{t("neterr.detail")}</summary>
          <pre>{detail}</pre>
        </details>
      )}
      {onRetry && (
        <div className="xv-neterror__actions">
          <Button size="sm" onClick={onRetry}>
            {t("neterr.retry")}
          </Button>
        </div>
      )}
    </div>
  );
}
