import { t, syncLanguage } from "./i18n";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { TitleBar } from "./TitleBar";
import { applyTheme, readTheme } from "./theme";
import type { SavedWorkspace } from "./workspaceStorage";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);
const initialTheme = readTheme();
applyTheme(initialTheme);

async function start() {
  await syncLanguage();
  let savedWorkspace: SavedWorkspace | null = null;
  let loadError = "";
  const nativeWindow = isTauri() ? getCurrentWindow() : undefined;
  const decorated = await nativeWindow?.isDecorated().catch(() => true);
  const desktopWindow = decorated === false ? nativeWindow : undefined;
  if (nativeWindow) {
    if (import.meta.env.PROD) {
      root.render(<TitleBar desktopWindow={desktopWindow}><span className="status" role="status">{t("Checking for updates…")}</span></TitleBar>);
      await invoke("check_for_updates").catch(console.error);
    }
    root.render(<TitleBar desktopWindow={desktopWindow}><span className="status" role="status">{t("Restoring queries…")}</span></TitleBar>);
    try {
      savedWorkspace = await invoke<SavedWorkspace | null>("load_workspace");
    } catch (error) {
      loadError = t("Could not restore tabs. The existing file was preserved. {0}", String(error));
    }
  }
  root.render(<App savedWorkspace={savedWorkspace} loadError={loadError} desktopWindow={desktopWindow} initialTheme={initialTheme} />);
}

void start();
