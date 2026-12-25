/**
 * 按钮。全站的按钮都用它：外观只有三级（见 workspace.css 的 .xv-btn），尺寸三档，
 * 图标走统一的图标集。开关类按钮用 `active` 表示按下态。
 *
 * - 只有图标、没有可见文字的按钮必须有无障碍名称（`aria-label`），缺了在开发模式下会告警。
 * - `type` 默认是 "button"：表单里的按钮不会被当成提交键。
 */
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  /** primary：当前语境里唯一的主操作；secondary：普通操作（默认）；ghost：工具条与窗口标题栏 */
  variant?: "primary" | "secondary" | "ghost";
  size?: "sm" | "md" | "lg";
  /** 画在文字前面的图标 */
  icon?: IconName;
  /** 画在文字后面的图标（如「已选择」的对勾） */
  iconAfter?: IconName;
  /** 开关类按钮的按下态 */
  active?: boolean;
  /** 默认 "button" */
  type?: "button" | "submit" | "reset";
  children?: ReactNode;
}

export function Button({ variant = "secondary", size = "md", icon, iconAfter, active, type = "button", className, children, ...rest }: ButtonProps) {
  const iconOnly = !children;
  if (import.meta.env.DEV && iconOnly && !rest["aria-label"] && !rest.title) {
    console.warn("[traxis] 只有图标的按钮需要 aria-label 或 title，否则读屏软件念不出它是什么");
  }
  const cls = [
    "xv-btn",
    // 不带修饰类的 .xv-btn 就是 secondary；写出来是为了让类名自己说明是哪一级
    `xv-btn--${variant}`,
    size !== "md" && `xv-btn--${size}`,
    iconOnly && "xv-btn--icon",
    active && "xv-btn--active",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button type={type} className={cls} {...rest}>
      {icon && <Icon name={icon} size={13} className="xv-btn__icon" />}
      {children}
      {iconAfter && <Icon name={iconAfter} size={13} className="xv-btn__icon" />}
    </button>
  );
}
