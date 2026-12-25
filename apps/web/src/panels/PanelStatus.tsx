import { useEffect, useState } from "react";

// Data availability never determines toolbar geometry. Suppress a transient
// read miss, but disable data actions immediately in the owning panel.
export function PanelStatus({ message, detail, className = "" }: { message?: string; detail?: string; className?: string }) {
  const pending = !!message;
  const [visible, show] = useState(false);
  useEffect(() => {
    if (!pending) { show(false); return; }
    const timer = setTimeout(() => show(true), 240);
    return () => clearTimeout(timer);
  }, [pending]);
  return <span role="status" className={"xv-panel-status " + className} title={detail || message}>{visible && message}</span>;
}
