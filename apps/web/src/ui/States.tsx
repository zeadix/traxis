/**
 * 面板状态三件套（U3）：空态、错误、加载占位。
 *
 * 空态不是"空白"：一句话说明这里缺什么、下一步做什么（Foxglove 语义）。
 * 错误要可操作：能重试的给重试按钮。骨架屏用 .xv-skeleton（纯 CSS）。
 */
import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";
import { t } from "../i18n";

export function EmptyState({
  icon,
  title,
  hint,
  children,
}: {
  icon?: IconName;
  title: string;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <div className="xv-empty">
      {icon && (
        <span className="xv-empty__icon">
          <Icon name={icon} size={22} />
        </span>
      )}
      <div className="xv-empty__title">{title}</div>
      {hint && <div className="xv-empty__hint">{hint}</div>}
      {children}
    </div>
  );
}

export function ErrorNote({ children, onRetry, retryLabel }: { children: ReactNode; onRetry?: () => void; retryLabel?: string }) {
  return (
    <div
      className="xv-errornote"
      role="alert"
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--xv-space-8)",
        padding: "var(--xv-space-6) var(--xv-space-8)",
        borderRadius: "var(--xv-radius-md)",
        border: "1px solid color-mix(in srgb, var(--xv-danger) 40%, transparent)",
        background: "color-mix(in srgb, var(--xv-danger) 8%, transparent)",
        color: "var(--xv-danger)",
        fontSize: "var(--xv-font-size-2xs)",
      }}
    >
      <Icon name="warning" size={14} />
      <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{children}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          style={{
            flex: "none",
            border: "1px solid color-mix(in srgb, var(--xv-danger) 45%, transparent)",
            background: "transparent",
            color: "inherit",
            borderRadius: "var(--xv-radius-sm)",
            padding: "2px 8px",
            cursor: "pointer",
            fontSize: "var(--xv-font-size-2xs)",
          }}
        >
          {retryLabel ?? t("neterr.retry")}
        </button>
      )}
    </div>
  );
}
