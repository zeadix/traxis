/** 工具菜单与命令面板共用的本地 XVP 服务指南。 */
import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { Button } from "./ui/Button";

/** `xvdata serve` 的默认监听地址（crates/xv-cli 的 cmd_serve：127.0.0.1:8080） */
export const SERVE_ORIGIN = "http://localhost:8080";

/** Serving the output directory directly puts the package at the server root. */
export function serveUrlFor(pkgName: string): string {
  const name = pkgName.trim().replace(/^\/+|\/+$/g, "");
  return name ? `${SERVE_ORIGIN}/${name}` : SERVE_ORIGIN;
}

export function CopyCommand({ command, label }: { command: string; label: string }) {
  const [message, setMessage] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setMessage(t("app.cmdCopied"));
    } catch {
      // 没给剪贴板权限（http 的非本机页面、隐私设置）：告诉用户怎么办，不是悄悄失败
      setMessage(t("app.copyFailed"));
    }
  };
  return (
    <>
      <div className="xv-qs-command">
        <code>{command}</code>
        <Button variant="ghost" size="sm" icon="copy" onClick={() => void copy()} title={t("app.copyCmdTitle")} aria-label={t("app.copyCmdAria", { label })} />
      </div>
      {message && <span className="xv-qs-feedback" role="status">{message}</span>}
    </>
  );
}

export function QuickStart({ desktop, onOpen, onClose }: { desktop: boolean; onClose: () => void; onOpen: (url: string) => void }) {
  const [pkgName, setPkgName] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const open = () => onOpen(serveUrlFor(pkgName));
  return (
    <dialog ref={dialog} className="xv-quickstart" data-xv-quickstart aria-labelledby="xv-guide-title"
      onCancel={e => { e.preventDefault(); onClose(); }} onKeyDown={e => e.stopPropagation()}>
      <header>
        <h2 id="xv-guide-title">{t("app.quickStartTitle")}</h2>
        <Button icon="close" variant="ghost" aria-label={t("device.close")} onClick={onClose} />
      </header>
      {desktop && <p className="xv-qs-desktop">{t("app.quickStartDesktop")}</p>}
      <ol className="xv-qs-steps">
        <li>
          <span className="xv-qs-n" aria-hidden="true">1</span>
          <div className="xv-qs-body">
            <div className="xv-qs-label">{t("app.stepConvert")}</div>
            <CopyCommand command={t("app.stepConvertCmd")} label={t("app.stepConvert")} />
          </div>
        </li>
        <li>
          <span className="xv-qs-n" aria-hidden="true">2</span>
          <div className="xv-qs-body">
            <div className="xv-qs-label">{t("app.stepServe")}</div>
            <CopyCommand command={t("app.stepServeCmd")} label={t("app.stepServe")} />
          </div>
        </li>
        <li>
          <span className="xv-qs-n" aria-hidden="true">3</span>
          <div className="xv-qs-body">
            <div className="xv-qs-label">{t("app.stepOpen")}</div>
            <div className="xv-qs-note">{t("app.stepOpenBody")}</div>
            <div className="xv-qs-open">
              <span className="xv-qs-origin">{SERVE_ORIGIN}/</span>
              <input
                className="xv-input"
                value={pkgName}
                onChange={(e) => setPkgName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) open();
                }}
                placeholder={t("app.stepOpenPlaceholder")}
                aria-label={t("app.stepOpenPlaceholder")}
                spellCheck={false}
              />
              <Button variant="primary" size="sm" onClick={open} data-xv-qs-open>
                {t("app.open")}
              </Button>
            </div>
          </div>
        </li>
      </ol>
      <div className="xv-qs-more">
        <span className="xv-qs-label">{t("app.quickStartMore")}</span>
        <CopyCommand command={t("app.stepBatchCmd")} label={t("app.quickStartMore")} />
      </div>
      <p className="xv-qs-note">{t("app.quickStartNote")}</p>
    </dialog>
  );
}
