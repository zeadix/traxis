import type { ButtonProps } from "../ui/Button";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import type { SelectHTMLAttributes } from "react";
import "./panel.css";

import { TopicSelect } from "../ui/TopicSelect";

export function ScenePicker({ icon, display, className, children, searchable, ...props }:
  SelectHTMLAttributes<HTMLSelectElement> & { icon?: IconName; display: string; searchable?: boolean }) {
  const Control = searchable ? TopicSelect : "select";
  return (
    <label className={"xv-scene-picker " + className}>
      {icon && <Icon name={icon} size={15} />}
      <span aria-hidden="true">{display}</span>
      <Icon name="chevron-down" className="xv-scene-caret" size={11} />
      <Control className="xv-select" {...props}>{children}</Control>
    </label>
  );
}

export function SceneTool({ label, ...props }: ButtonProps & { label: string }) {
  return (
    <Button variant="ghost" size="sm" className="xv-scene-tool" aria-label={label} {...props}>
      <span aria-hidden="true" className="xv-scene-tip">{label}</span>
    </Button>
  );
}
