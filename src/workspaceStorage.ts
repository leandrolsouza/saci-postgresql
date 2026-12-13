import { t } from "./i18n";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { ConnectionTarget } from "./ConnectionManager";
import type { RelationTarget } from "./catalog";

type SavedColumnWidths = [statementIndex: number, columns: [columnKey: string, width: number][]][];
type SavedColumnOrders = [statementIndex: number, columnKeys: string[]][];
export type ExpandedPane = "editor" | "output";

export type LibraryEntry = {
  id: string; name: string; folder: string; tags: string; description: string;
  favorite: boolean; snippet: boolean; sql: string;
  profileId?: string | null; connectionTarget?: ConnectionTarget | null;
};

export type SavedWorkspace = {
  library?: LibraryEntry[];
  favoriteProfiles?: string[];
  favoriteObjects?: [profileId: string, schema: string, name: string][];
  recentProfiles?: string[];
  version: 1;
  encrypted?: boolean;
  activeId: number;
  nextId: number;
  sidebarOpen?: boolean;
  sidebarWidth?: number;
  connectionProfiles?: string[];
  selectedProfileId?: string;
  tabs: {
    id: number;
    pinned?: boolean;
    title?: string | null;
    sql: string;
    dataView?: RelationTarget;
    profileId?: string | null;
    connectionTarget?: ConnectionTarget;
    editorPercent?: number;
    expandedPane?: ExpandedPane;
    columnWidths?: SavedColumnWidths;
    columnOrders?: SavedColumnOrders;
  }[];
};

export function useWorkspaceStorage(readWorkspace: () => SavedWorkspace, workspaceLayout: string, loadError: string, beforeClose: () => Promise<boolean>) {
  const check = useEffectEvent(beforeClose);
  const read = useEffectEvent(readWorkspace);
  const schedule = useRef<(() => void) | null>(null);
  const lastLayout = useRef(workspaceLayout);
  const [error, setError] = useState(loadError);
  const [closeFailed, setCloseFailed] = useState(false);
  const markDirty = useCallback(() => schedule.current?.(), []);

  useLayoutEffect(() => {
    if (lastLayout.current === workspaceLayout) return;
    lastLayout.current = workspaceLayout;
    markDirty();
  }, [workspaceLayout, markDirty]);

  useEffect(() => {
    if (!isTauri()) return;
    const desktop = getCurrentWindow();
    let timer: number | undefined;
    let revision = 0;
    let savedRevision = 0;
    let pending = Promise.resolve();
    let closing = false;

    async function flush() {
      window.clearTimeout(timer);
      // Read the newest snapshot after any older write finishes.
      const write = pending.then(async () => {
        if (savedRevision === revision) return;
        const savingRevision = revision;
        await invoke("save_workspace", { workspace: read() });
        savedRevision = savingRevision;
        setError("");
        setCloseFailed(false);
      });
      pending = write.catch(() => {});
      await write;
    }

    function report(error: unknown) {
      setError(t("Could not save tabs. {0}", String(error)));
    }

    if (!loadError) schedule.current = () => {
      revision += 1;
      if (closing) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void flush().catch(report), 400);
    };

    const listener = desktop.onCloseRequested(async (event) => {
      event.preventDefault();
      if (closing) return;
      closing = true;
      try {
        if (!await check()) {
          closing = false;
          if (revision !== savedRevision) schedule.current?.();
          return;
        }
        do {
          await flush();
        } while (savedRevision !== revision);
        await desktop.destroy();
      } catch (error) {
        closing = false;
        report(error);
        setCloseFailed(true);
      }
    });
    void listener.catch((error) => {
      setError(t("Could not enable saving on close. {0}", String(error)));
    });

    return () => {
      window.clearTimeout(timer);
      schedule.current = null;
      void listener.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [loadError]);

  async function closeWithoutSaving() {
    try {
      if (await beforeClose()) await getCurrentWindow().destroy();
    } catch (error) {
      setError(t("Could not close the app. {0}", String(error)));
    }
  }

  return { markDirty, error, closeFailed, closeWithoutSaving };
}
