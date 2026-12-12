import { Channel, invoke } from "@tauri-apps/api/core";
import { ArrowRight, Download, RefreshCw, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import logo from "../src-tauri/icons/icon.png";
import { t } from "./i18n";
import "./startup.css";

export type Versions = { current: string; available: string };
type Progress =
  | { stage: "downloading"; received: number; total: number | null }
  | { stage: "verifying" | "installing" };

type Props =
  | { phase: "checking" | "restoring" }
  | { phase: "available"; versions: Versions; onLater: () => void };

export function Startup(props: Props) {
  return (
    <main className="startup">
      {props.phase === "available" ? <UpdatePrompt {...props} /> : (
        <div className="startup-loading" role="status">
          <img src={logo} width="80" alt="" />
          {props.phase === "checking" ? t("Checking for updates…") : t("Restoring queries…")}
          <progress aria-hidden="true" />
        </div>
      )}
    </main>
  );
}

function UpdatePrompt({ versions, onLater }: { versions: Versions; onLater: () => void }) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [failed, setFailed] = useState(false);
  const busy = progress !== null;
  useEffect(() => {
    if (busy) return;
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") onLater();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [busy, onLater]);

  async function install() {
    setFailed(false);
    setProgress({ stage: "downloading", received: 0, total: null });
    const channel = new Channel<Progress>();
    channel.onmessage = setProgress;
    try {
      await invoke("install_update", { version: versions.available, progress: channel });
    } catch {
      channel.onmessage = () => {};
      setProgress(null);
      setFailed(true);
    }
  }

  return (
    <section className="update-panel" aria-labelledby="update-title">
      <div className="update-art"><img src={logo} width="104" alt="" draggable={false} /></div>
      <h1 id="update-title">{failed ? t("Update failed") : t("Update available")}</h1>
      <div className="update-versions">
        <div>{t("Current version")}<strong>{versions.current}</strong></div>
        <ArrowRight size={20} aria-hidden="true" />
        <div>{t("New version")}<strong>{versions.available}</strong></div>
      </div>
      {failed ? <p role="alert">{t("Try again or continue using your current version.")}</p> :
        <p><ShieldCheck size={17} aria-hidden="true" />{t("Saci will close during installation.")}</p>}
      {progress ? <DownloadStatus progress={progress} /> : (
        <div className="update-actions">
          <button className="button button-secondary" onClick={onLater}>{t("Later")}</button>
          <button className="button button-primary" onClick={install} autoFocus>
            {failed ? <RefreshCw size={16} aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
            {failed ? t("Try again") : t("Install now")}
          </button>
        </div>
      )}
    </section>
  );
}

function DownloadStatus({ progress }: { progress: Progress }) {
  const label = progress.stage === "verifying" ? t("Verifying signature…")
    : progress.stage === "installing" ? t("Starting installer…") : t("Downloading update…");
  const percent = progress.stage === "downloading" && progress.total
    ? Math.min(100, Math.floor(100 * progress.received / progress.total)) : undefined;
  return (
    <div className="update-progress">
      <span role="status">{label}</span>
      {percent !== undefined && <strong>{percent}%</strong>}
      <progress max={100} value={percent} aria-label={label} />
    </div>
  );
}
