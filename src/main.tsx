import { t, syncLanguage } from "./i18n";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { TitleBar } from "./TitleBar";
import { Startup, type Versions } from "./Startup";
import { applyTheme, readTheme } from "./theme";
import type { SavedWorkspace } from "./workspaceStorage";
import { readPreferences } from "./preferences";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);
const initialTheme = readTheme();
applyTheme(initialTheme);

// Keep system editing services in form fields, but hide browser commands in the app.
document.addEventListener("contextmenu", event => {
  if (!(event.target instanceof Element && event.target.closest("input, textarea, [contenteditable=true]:not(.cm-content)"))) {
    event.preventDefault();
  }
});

async function start() {
  await syncLanguage();
  let savedWorkspace: SavedWorkspace | null = null;
  let loadError = "";
  const nativeWindow = isTauri() ? getCurrentWindow() : undefined;
  const decorated = await nativeWindow?.isDecorated().catch(() => true);
  const desktopWindow = decorated === false ? nativeWindow : undefined;
  if (nativeWindow) {
    const titleBar = <TitleBar desktopWindow={desktopWindow}><span style={{ flex: 1 }} /></TitleBar>;
    if (readPreferences().autoUpdate) {
      root.render(<>{titleBar}<Startup phase="checking" /></>);
      const versions = await invoke<Versions | null>("check_for_updates", { manual: false }).catch(() => null);
      if (versions) {
        await new Promise<void>((resolve) => {
          root.render(<>{titleBar}<Startup phase="available" versions={versions} onLater={resolve} /></>);
        });
      }
    }
    root.render(<>{titleBar}<Startup phase="restoring" /></>);
    try {
      savedWorkspace = await invoke<SavedWorkspace | null>("load_workspace");
    } catch (error) {
      loadError = t("Could not restore tabs. The existing file was preserved. {0}", String(error));
    }
  }
  root.render(<App savedWorkspace={savedWorkspace} loadError={loadError} desktopWindow={desktopWindow} initialTheme={initialTheme} />);
}

void start();
