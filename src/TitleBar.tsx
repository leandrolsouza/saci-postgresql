import { t } from "./i18n";
import type { Window as DesktopWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import appIcon from "../src-tauri/icons/icon.png";
import { useEffect, useState, type ReactNode } from "react";

function reportWindowError(error: unknown) {
  console.error(t("Could not update the Saci window."), error);
}

export function TitleBar({ desktopWindow, sidebarAction, children }: {
  desktopWindow?: DesktopWindow;
  sidebarAction?: ReactNode;
  children: ReactNode;
}) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!desktopWindow) return;
    let active = true;
    const syncMaximized = () => {
      void desktopWindow.isMaximized().then((value) => {
        if (active) setMaximized(value);
      }, reportWindowError);
    };
    const listener = desktopWindow.onResized(syncMaximized);
    void listener.then(syncMaximized, reportWindowError);
    return () => {
      active = false;
      void listener.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [desktopWindow]);

  const maximizeLabel = maximized ? t("Restore window") : t("Maximize window");

  return (
    <header className="topbar" data-tauri-drag-region={desktopWindow ? "deep" : undefined}>
      <div className="topbar-start">
        {sidebarAction}
        <div className="brand">
          <img className="brand-icon" src={appIcon} alt="" draggable={false} />
          <span><strong>Saci</strong><small>PostgreSQL</small></span>
        </div>
      </div>
      {children}
      {desktopWindow && (
        <div className="window-controls" role="group" aria-label={t("Window controls")}>
          <button type="button" aria-label={t("Minimize window")} title={t("Minimize window")}
            onClick={() => void desktopWindow.minimize().catch(reportWindowError)}>
            <Minus size={15} aria-hidden="true" />
          </button>
          <button type="button" aria-label={maximizeLabel} title={maximizeLabel}
            onClick={() => void desktopWindow.toggleMaximize().catch(reportWindowError)}>
            {maximized ? <Copy size={13} aria-hidden="true" /> : <Square size={13} aria-hidden="true" />}
          </button>
          <button className="window-close" type="button" aria-label={t("Close window")} title={t("Close window")}
            onClick={() => void desktopWindow.close().catch(reportWindowError)}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}
    </header>
  );
}
