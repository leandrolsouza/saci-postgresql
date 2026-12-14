import { t } from "./i18n";
import { AlertCircle, ChevronRight, Database, Ellipsis, FilePlus2, RefreshCw, Unplug } from "lucide-react";
import { useContext, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ExplorerContext } from "./ExplorerPanel";
import { environmentColor, environmentLabel } from "./protection";
import { CatalogExplorer, type ExplorerObjects } from "./CatalogExplorer";
import type { CatalogRelation, CatalogScope, RelationTarget } from "./catalog";
import type { ConnectionTarget, ProfileColor } from "./ConnectionManager";

import { Archive, Zap } from "lucide-react";
import { BackupDialog } from "./BackupDialog";
import {Administration} from "./Admin";
export function ExplorerDatabase({ compareSchema, revision, current, recent, favorites, toggleFavorite, target, profileName, profileColor, profileStar, active, busy, disconnecting, visible, onActivate, onNewQuery, onOpenRelation, onShowRelation, onRefresh, onDisconnect, scope }: ExplorerObjects & {
  revision: number;
  target: ConnectionTarget;
  profileName: string | null;
  profileColor?: ProfileColor;
  profileStar?: ReactNode;
  active: boolean;
  busy: boolean;
  disconnecting: boolean;
  visible: boolean;
  onActivate: () => void;
  onNewQuery?: (sql?: string) => void;
  onOpenRelation?: (target: RelationTarget) => void;
  onShowRelation?: (relation: CatalogRelation) => void;
  onRefresh: () => void;
  onDisconnect: () => Promise<void>;
  scope: CatalogScope;
}) {
  const [backup, setBackup] = useState<"quick" | "setup" | null>(null);
  const [open, setOpen] = useState(true);
  const { collapse } = useContext(ExplorerContext);
  const [temporary, setTemporary] = useState<RelationTarget[]>([]);
  const [expandedAt, setExpandedAt] = useState(collapse);
  const expanded = open && expandedAt === collapse;
  function expand() {
    setExpandedAt(collapse);
    setOpen(true);
  }
  const environment = environmentLabel(target.policy);
  const [error, setError] = useState("");
  const menuId = useId();
  const treeId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const endpoint = `${target.user}@${target.host}:${target.port}`;
  const secondary = [environment, profileName ? target.database : endpoint].filter(Boolean).join(" · ");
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
        <button className="icon-button database-disclosure" type="button" aria-controls={treeId} aria-expanded={expanded}
          aria-label={`${expanded ? t("Collapse") : t("Expand")} ${databaseLabel}`} onClick={() => expanded ? setOpen(false) : expand()}>
          <ChevronRight size={13} aria-hidden="true" />
        </button>
        <button className="database-select" type="button" aria-current={active ? "true" : undefined}
          aria-label={t("Activate {0}", databaseLabel)} onClick={() => { expand(); onActivate(); }}>
          <Database size={16} aria-hidden="true" />
          <span className="explorer-connection-label">
            <strong title={profileName ?? target.database} data-connection-color={environmentColor(target.policy) ?? profileColor}>{profileName ?? target.database}</strong>
            <small title={secondary}>{secondary}</small>
          </span>
        </button>
        {profileStar}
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
            expand();
            onRefresh();
          }}><RefreshCw size={15} aria-hidden="true" /> {t("Refresh explorer")}</button>
          <button className="button button-secondary" type="button" disabled={disconnecting} onClick={() => {
            menu.current?.hidePopover();
            setBackup("quick");
          }}><Zap size={15} aria-hidden="true" /> {t("Quick backup")}</button>
          <button className="button button-secondary" type="button" disabled={disconnecting} onClick={() => {
            menu.current?.hidePopover();
            setBackup("setup");
          }}><Archive size={15} aria-hidden="true" /> {t("Backup and restore")}</button>
          <button className="button button-secondary" type="button" disabled={busy} onClick={() => void disconnect()}>
            <Unplug size={15} aria-hidden="true" /> {disconnecting ? t("Disconnecting…") : t("Disconnect")}
          </button>
        </div>
      </div>
      {backup && <BackupDialog key={scope.connectionId} quick={backup === "quick"} scope={scope} target={target}
        close={() => setBackup(null)} refresh={onRefresh} />}
      {error && <div className="error" role="alert"><AlertCircle size={16} /><span>{error}</span></div>}
      <div className="explorer-database-tree" id={treeId} hidden={!expanded}>
        {expandedAt === collapse && <CatalogExplorer onQuery={onNewQuery} compareSchema={compareSchema} scope={scope} revision={revision} current={current} recent={recent}
          favorites={favorites ?? temporary} toggleFavorite={favorites ? toggleFavorite : item => setTemporary(items => {
            const rest = items.filter(entry => entry.schema !== item.schema || entry.name !== item.name);
            return rest.length === items.length ? [...items, item] : rest;
          })}
          onRefresh={onRefresh} onOpenRelation={onOpenRelation} onShowRelation={onShowRelation} />}
        {expanded && <Administration scope={scope} label={endpoint+"/"+target.database} database={target.database} onOpen={onOpenRelation} onQuery={onNewQuery}/>}
      </div>
    </div>
  );
}
