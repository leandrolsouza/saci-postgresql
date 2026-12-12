import { t } from "./i18n";
import { AlertCircle, ChevronRight, Database, Ellipsis, FilePlus2, RefreshCw, Unplug } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { CatalogExplorer } from "./CatalogExplorer";
import type { CatalogRelation, CatalogScope, RelationTarget } from "./catalog";
import type { ConnectionTarget, ProfileColor } from "./ConnectionManager";

import {Administration} from "./Admin";
export function ExplorerDatabase({ target, profileName, profileColor, active, busy, disconnecting, visible, onActivate, onNewQuery, onOpenRelation, onShowRelation, onRefresh, onDisconnect, scope }: {
  target: ConnectionTarget;
  profileName: string | null;
  profileColor?: ProfileColor;
  active: boolean;
  busy: boolean;
  disconnecting: boolean;
  visible: boolean;
  onActivate: () => void;
  onNewQuery?: () => void;
  onOpenRelation?: (target: RelationTarget) => void;
  onShowRelation?: (relation: CatalogRelation) => void;
  onRefresh: () => void;
  onDisconnect: () => Promise<void>;
  scope: CatalogScope;
}) {
  const [open, setOpen] = useState(true);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const menuId = useId();
  const treeId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const endpoint = `${target.user}@${target.host}:${target.port}`;
  const connectionLabel = profileName ?? endpoint;
  const databaseLabel = `${target.database} · ${endpoint}`;

  useEffect(() => {
    if (!visible) menu.current?.hidePopover();
  }, [visible]);

  async function disconnect() {
    menu.current?.hidePopover();
    setError("");
    try {
      await onDisconnect();
    } catch (reason) {
      setError(String(reason));
    }
  }

  return (
    <div className="explorer-database" role="group" aria-label={databaseLabel}
      style={{ "--connection-anchor": `--connection-menu-${menuId.replace(/[^\w-]/g, "")}` } as CSSProperties}>
      <div className="explorer-connection" data-active={active} onContextMenu={event => {
        event.preventDefault();
        menu.current?.showPopover();
      }}>
        <button className="icon-button database-disclosure" type="button" aria-controls={treeId} aria-expanded={open}
          aria-label={`${open ? t("Collapse") : t("Expand")} ${databaseLabel}`} onClick={() => setOpen(!open)}>
          <ChevronRight size={13} aria-hidden="true" />
        </button>
        <button className="database-select" type="button" aria-current={active ? "true" : undefined}
          aria-label={t("Activate {0}", databaseLabel)} onClick={() => { setOpen(true); onActivate(); }}>
          <Database size={16} aria-hidden="true" />
          <span className="explorer-connection-label">
            <strong title={target.database}>{target.database}</strong>
            <small title={connectionLabel} data-connection-color={profileColor}>{connectionLabel}</small>
          </span>
        </button>
        <button className="icon-button explorer-menu-trigger" type="button" popoverTarget={menuId}
          aria-label={t("Connection options")} title={t("Connection options")}>
          <Ellipsis size={17} aria-hidden="true" />
        </button>
        <div className="explorer-menu" id={menuId} popover="auto" ref={menu}>
          <p className="profile-summary">{endpoint}/{target.database}</p>
          <button className="button button-secondary" type="button" disabled={!onNewQuery} onClick={() => {
            menu.current?.hidePopover();
            onNewQuery?.();
          }}><FilePlus2 size={15} aria-hidden="true" /> {t("New query")}</button>
          <button className="button button-secondary" type="button" onClick={() => {
            menu.current?.hidePopover();
            setOpen(true);
            setRevision((current) => current + 1);
            onRefresh();
          }}><RefreshCw size={15} aria-hidden="true" /> {t("Refresh explorer")}</button>
          <button className="button button-secondary" type="button" disabled={busy} onClick={() => void disconnect()}>
            <Unplug size={15} aria-hidden="true" /> {disconnecting ? t("Disconnecting…") : t("Disconnect")}
          </button>
        </div>
      </div>
      {error && <div className="error" role="alert"><AlertCircle size={16} /><span>{error}</span></div>}
      <div className="explorer-database-tree" id={treeId} hidden={!open}>
        {open&&<Administration scope={scope} label={endpoint+"/"+target.database} database={target.database} onOpen={onOpenRelation}/>}
        <CatalogExplorer scope={scope} revision={revision} onOpenRelation={onOpenRelation} onShowRelation={onShowRelation} />
      </div>
    </div>
  );
}
