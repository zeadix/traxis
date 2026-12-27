import { Component, type ReactNode } from "react";
import { t } from "../i18n";
import { Button } from "./Button";

// Keep the failed panel isolated until the user retries or changes its input.
// In particular, a playback tick must not remount a crashing renderer.
export class PanelBoundary extends Component<{
  children:ReactNode; source:string; binding:unknown; kind:string;
}> {
  state = { failed:false };
  static getDerivedStateFromError() { return { failed:true }; }
  componentDidUpdate(previous:Readonly<PanelBoundary["props"]>) {
    if (this.state.failed && (previous.source!==this.props.source ||
        previous.binding!==this.props.binding || previous.kind!==this.props.kind)) {
      this.setState({failed:false});
    }
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="xv-panel-placeholder" role="alert">
      {t("app.toolFailed")}
      <Button size="sm" onClick={()=>this.setState({failed:false})}>{t("neterr.retry")}</Button>
    </div>;
  }
}
