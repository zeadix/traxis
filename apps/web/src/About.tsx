import { useState, type ReactNode } from "react";
import license from "../../../LICENSE?raw";
import { t, type StringKey } from "./i18n";
import { isDesktop, openAboutLink } from "./tauri-bridge";
import { Button } from "./ui/Button";
import { Icon } from "./ui/Icon";

const author = "Kunpeng Wang";
const email = "msr.rsm@qq.com";
const repository = "github.com/zeadix/traxis";
const site = "traxis.zeadix.com";
const links = {
  email: "mailto:" + email,
  website: "https://" + site + "/",
  source: "https://" + repository,
  issues: "https://" + repository + "/issues",
} satisfies Record<Parameters<typeof openAboutLink>[0], string>;

type LinkKey = keyof typeof links;

export function About() {
  const [notice, setNotice] = useState<{ message: StringKey; address?: string }>();
  async function copyEmail() {
    try {
      await navigator.clipboard.writeText(email);
      setNotice({ message: "about.copied" });
    } catch {
      setNotice({ message: "about.copyFailed", address: email });
    }
  }
  async function open(key: LinkKey) {
    setNotice(undefined);
    try {
      await openAboutLink(key);
    } catch {
      setNotice({ message: "about.openFailed", address: key === "email" ? email : links[key] });
    }
  }
  function link(key: LinkKey, label: ReactNode) {
    return <a href={links[key]} data-about-link={key} target={key === "email" ? undefined : "_blank"}
      rel="noopener noreferrer" onClick={event => {
        if (!isDesktop()) return;
        event.preventDefault();
        void open(key);
      }}>
      {label}
      {key !== "email" && <Icon name="detach" size={13}/>}
    </a>;
  }
  return <section className="xv-about" aria-label={t("about.title")}>
    <p>{t("about.description")}</p>
    <dl>
      <dt>{t("about.author")}</dt>
      <dd>{author}</dd>
      <dt>{t("about.email")}</dt>
      <dd>
        {link("email", email)}
        <Button variant="ghost" icon="copy" aria-label={t("about.copy")} title={t("about.copy")}
          onClick={copyEmail}/>
      </dd>
      <dt>{t("about.website")}</dt>
      <dd>{link("website", site)}</dd>
      <dt>{t("about.source")}</dt>
      <dd>{link("source", repository)}</dd>
      <dt>{t("about.feedback")}</dt>
      <dd>{link("issues", "GitHub Issues")}</dd>
    </dl>
    <div className="xv-about-notice" role="status">{notice && <>
      {t(notice.message)} {notice.address && <code>{notice.address}</code>}
    </>}</div>
    <details>
      <summary>
        <Icon name="book-open" size={15}/>
        {t("about.license")}
        <Icon name="chevron-down" size={14}/>
      </summary>
      <pre tabIndex={0} lang="en" dir="ltr">{license.trim()}</pre>
    </details>
  </section>;
}
