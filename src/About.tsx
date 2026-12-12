import { getVersion } from "@tauri-apps/api/app";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Bug, Check, Copy, ExternalLink, GitBranch, ScrollText } from "lucide-react";
import { useEffect, useState, type MouseEvent } from "react";
import { version as buildVersion } from "../package.json";
import logo from "../src-tauri/icons/icon.png";
import { t } from "./i18n";
import { Modal } from "./Productivity";

const repository = "https://github.com/leandrolsouza/saci-postgresql";

export function About({ close }: { close: () => void }) {
  const [version, setVersion] = useState(buildVersion);
  const [status, setStatus] = useState<"Copied" | "Copy failed" | "Could not open the link.">();

  useEffect(() => {
    if (isTauri()) void getVersion().then(setVersion).catch(console.error);
  }, []);

  async function copyVersion() {
    try {
      await navigator.clipboard.writeText(version);
      setStatus("Copied");
    } catch {
      setStatus("Copy failed");
    }
  }

  function openLink(event: MouseEvent<HTMLAnchorElement>) {
    if (!isTauri()) return;
    event.preventDefault();
    setStatus(undefined);
    void invoke("open_project_link", { url: event.currentTarget.href })
      .catch(() => setStatus("Could not open the link."));
  }

  const links = [
    { label: "GitHub", path: "", Icon: GitBranch },
    { label: t("Release notes"), path: "/releases", Icon: ScrollText },
    { label: t("Report an issue"), path: "/issues/new", Icon: Bug },
  ];

  return (
    <Modal title={t("About Saci")} close={close}>
      <div className="about">
        <div className="about-art"><img src={logo} width="94" alt="" draggable={false} /></div>
        <h3>Saci PostgreSQL</h3>
        <button className="about-version" type="button" onClick={copyVersion} title={t("Copy version")}
          aria-label={t("Copy version") + " · " + version}>
          {t("Version {0}", version)}
          {status === "Copied" ? <Check size={14} /> : <Copy size={14} />}
        </button>
        <p>{t("Explore PostgreSQL databases, write SQL and review query results.")}</p>
        <nav aria-label={t("About Saci")}>
          {links.map(({ label, path, Icon }) => (
            <a key={path} href={repository + path} onClick={openLink} target="_blank" rel="noopener noreferrer">
              <Icon size={17} aria-hidden="true" />{label}<ExternalLink size={14} aria-hidden="true" />
            </a>
          ))}
        </nav>
        <small role="status">{status ? t(status) : t("Built with Tauri, React and CodeMirror")}</small>
      </div>
    </Modal>
  );
}
