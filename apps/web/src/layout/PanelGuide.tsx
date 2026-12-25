import { memo } from "react";
import { version } from "../../package.json";
import { t } from "../i18n";
import { isDesktop, openPanelGuide } from "../tauri-bridge";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { toast } from "../ui/Toast";
import { guideTitle } from "./panelLibrary";
import { guideLocale, panelGuideUrl } from "./tutorialLinks";

export const PanelGuide = memo(function PanelGuide({id, locale}: {id: string; locale?: string}) {
  const title = guideTitle(id);
  if (!title) return null;
  const label = t("tutorial.open", { name: t(title) });
  const lang = guideLocale(locale);
  const desktop = isDesktop();
  const href = panelGuideUrl(id, lang, version, desktop ? undefined : {
    location, configured: import.meta.env.VITE_DOCS_URL, development: import.meta.env.DEV,
  });
  if (!href) return null;
  if (desktop) {
    const open = async () => {
      try {
        await openPanelGuide(id, lang);
      } catch {
        try {
          await navigator.clipboard.writeText(href);
          toast(t("tutorial.copied"));
        } catch {
          window.prompt(t("ux.copy"), href);
        }
      }
    };
    return <Button variant="ghost" size="sm" icon="book-open" data-panel-guide={id}
      aria-label={label} title={label} onClick={open}/>;
  }
  return <a className="xv-btn xv-btn--ghost xv-btn--sm xv-btn--icon" data-panel-guide={id}
    href={href} target="_blank" rel="noopener noreferrer" aria-label={label} title={label}
    draggable={false} onPointerDown={event => event.stopPropagation()}>
    <Icon name="book-open" size={14}/>
  </a>;
});
