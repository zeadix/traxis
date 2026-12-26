import { Component, createElement, lazy, type ComponentType } from "react";
import { t } from "../i18n";
import { Button } from "./Button";

// A failed import may be cached by the browser as well as React.lazy.
// Only retry this tool's own sibling chunk. Never import an arbitrary URL
// supplied by an error, or reload a shared dependency under a new identity.
export function lazyTool<P extends object>(
  name: string,
  load: () => Promise<ComponentType<P>>,
  close?: (props: P) => void,
) {
  let retryPath: string | undefined;
  let attempt = 0;
  const mount = () => lazy(async () => {
    try {
      if (!retryPath) return {default:await load()};
      const mod = await import(/* @vite-ignore */ retryPath + "?retry=" + ++attempt);
      return {default:mod[name] as ComponentType<P>};
    } catch (error) {
      if (!retryPath && error instanceof TypeError) {
        const base = new URL(import.meta.env.DEV ? "../" : "./", import.meta.url).href + name;
        const suffix = error.message.split(base)[1];
        const file = suffix?.match(/^(?:-[a-zA-Z0-9_-]+\.js|\.tsx)(?=\?|$)/)?.[0];
        if (file) retryPath = base + file;
      }
      throw error;
    }
  });
  let current = mount();
  return class Tool extends Component<P> {
    state = { failed:false, panel:current };
    static getDerivedStateFromError() { return {failed:true}; }
    render() {
      if (!this.state.failed) return createElement(this.state.panel as ComponentType<P>, this.props);
      return <div className="xv-panel-placeholder" role="alert">
        {t("app.toolFailed")}
        <Button size="sm" onClick={() => {
          current = mount();
          this.setState({failed:false, panel:current});
        }}>{t("neterr.retry")}</Button>
        {close && <Button size="sm" onClick={() => close(this.props)}>{t("device.close")}</Button>}
      </div>;
    }
  };
}
