import { useQueryParameters } from "./QueryParameters";
import { BulkImport } from "./BulkImport";
import { parseParameters, type Field } from "./sqlParameters";
import { defaults, environmentColor, environmentLabel, GridContext, useProtectionDialog, type GridWork } from "./protection";
import { SchemaCompare } from "./schemaCompare/SchemaCompare";
import { ArrowLeftRight, BookOpen, ChevronRight, Command as CommandIcon, Settings, ListFilter, Pin, Star } from "lucide-react";
import { l } from "./ai/settings";
import { Panel as AiPanel, suggestions, type AiExecution, type AiOutcome, type Conversations } from "./ai/Panel";
import type { Turn } from "./ai/Report";
import { Minus, Sparkles } from "lucide-react";
import { About } from "./About";
import { AlignLeft, Copy, PenLine, PinOff, Search, SquareCheck, XCircle } from "lucide-react";
import { ContextMenu, menuPoint, type MenuAction, type MenuPoint } from "./ContextMenu";
import { editActions } from "./editorMenu";
import { openSearchPanel } from "@codemirror/search";
import { Commands, Compare, Library, Rename, type Command } from "./Productivity";
import { formatEditor, clearDiagnostic, markError } from "./editorTools";
import type { LibraryEntry } from "./workspaceStorage";
import { t, language, changeLanguage } from "./i18n";
import type { EditorView } from "@codemirror/view";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { Window as DesktopWindow } from "@tauri-apps/api/window";
import { AlertCircle, ChevronDown, Database, ExternalLink, FileCode2, History, ListTree, LoaderCircle, Maximize2, Minimize2, PanelLeft, Play, Plus, Settings2, Square, Table2, X } from "lucide-react";
import { useMemo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { CatalogRelation, CatalogScope, RelationTarget } from "./catalog";
import { ExplorerDatabase } from "./ExplorerDatabase";
import { ConnectionManager, useConnectionProfiles, type ConnectionRequest, type ConnectionTarget, type ProfileConnectionStatus } from "./ConnectionManager";
import { ExplorerPanel } from "./ExplorerPanel";
import { ObjectCatalog, type ObjectCatalogView, type ObjectSelection, type ObjectSource } from "./ObjectCatalog";
import { PlanViewer, type ExplainMode } from "./PlanViewer";
import { QueryHistory, type HistoryEntry } from "./QueryHistory";
import { QueryResults, PanelAction, type QueryResult, type TransactionState } from "./QueryResults";
import { RelationData } from "./RelationData";
import { clampPaneSize, PaneResizeHandle } from "./PaneResizeHandle";
import { exampleSql, sqlRange, SqlEditor, type SqlExecutionScope } from "./SqlEditor";
import { resolveSqlDefinition } from "./sqlCompletion";
import { TitleBar } from "./TitleBar";
import { defaults as preferenceDefaults, PreferencesContext, readPreferences, scales, storePreferences, type Preferences } from "./preferences";
import { SettingsDialog } from "./SettingsDialog";
import { applyTheme, readMode, readTheme, saveTheme, type ThemeMode, type Theme } from "./theme";
import { useWorkspaceStorage, type ExpandedPane, type SavedWorkspace } from "./workspaceStorage";

type Output = { planSql?:string; aiSource?:string; result?: QueryResult; error: string; database?: string; sessionId?: number; scope?: CatalogScope };
type RunMode = "query" | ExplainMode;
type ConnectionInfo = { version: string; schema?: string; encoding:string; id: string; target: ConnectionTarget; profileName: string | null };
type DatabaseConnection = {
  key: string;
  session: CatalogScope;
  info: ConnectionInfo;
  profileId?: string;
  catalogRevision: number;
};

const noSnippets: LibraryEntry[] = [];
const editorSize = { min: 22, max: 65, step: 4, unit: "%" } as const;
const defaultEditorPercent = 40;
const sidebarSize = { min: 196, max: 380, step: 16, unit: "px" } as const;
const defaultSidebarWidth = 260;

type TabConnection = { profileId: string } | { target: ConnectionTarget };

type PlanSample={sql:string;connection:string;at:number;plan:NonNullable<QueryResult["plan"]>};
type QueryTab = {
  aiTurn?: { id:string; session:string };
  aiPrivateThread?: number;
  samples?:PlanSample[];
  performance?: boolean;
  limits?: {rows:number;mib:number;quick:boolean};
  progress?:QueryResult["progress"];
  id: number;
  initialSql: string;
  privateTab?: boolean;
  title?: string;
  pinned?: boolean;
  cursor?: [number,number];
  connection?: TabConnection;
  dataView?: RelationTarget;
  transactionNotice?: { key: string; catalogTabId: number; name: string };
  transactions?: ReadonlyMap<number, TransactionState>;
  transactionError?: { key: string; message: string };
  query: Output;
  plan?: Output & { mode: ExplainMode };
  view: "grid" | "chart" | "plan";
  resultIndex: number;
  editorPercent?: number;
  expandedPane?: ExpandedPane;
  columnWidths?: ReadonlyMap<number, ReadonlyMap<string, number>>;
  columnOrders?: ReadonlyMap<number, string[]>;
  activity: "running" | "closing" | "transaction" | null;
  runningMode?: RunMode;
  cancellation?: "available" | "requested";
};

function profileKey(id: string) {
  return `profile:${id}`;
}

function directKey({ host, port, database, user, tls }: ConnectionTarget) {
  return `direct:${JSON.stringify([host.toLowerCase(), port, database, user, tls])}`;
}

function boundProfileId(key?: string) {
  return key?.startsWith("profile:") ? key.slice("profile:".length) : undefined;
}

function tabConnectionKey(connection?: TabConnection) {
  if (!connection) return undefined;
  return "profileId" in connection ? profileKey(connection.profileId) : directKey(connection.target);
}

function tabConnection(database: DatabaseConnection): TabConnection {
  return database.profileId ? { profileId: database.profileId } : { target: database.info.target };
}

function connectionEndpoint({ user, host, port }: ConnectionTarget) {
  return `${user}@${host}:${port}`;
}

type RunningQuery = { databaseKey: string; session?: CatalogScope; executionId?: string; cancelling: boolean; mode: RunMode };
type TransactionAction = "commit" | "rollback";
type TransactionResult = { transaction: TransactionState; error: string | null; historyError: string | null };
const transactionLabels: Record<TransactionState, string> = {
  get idle() { return t("No transaction"); }, get open() { return t("Open transaction"); }, get aborted() { return t("Aborted transaction"); }, get unknown() { return t("Transaction status unavailable"); },
};

function historyConnectionKey({ profileId, target }: HistoryEntry["connection"]) {
  return profileId ? profileKey(profileId) : directKey(target);
}

type QueryWorkspace = {
  activeId: number;
  nextId: number;
  tabs: QueryTab[];
};

function aiResult(grid: NonNullable<Turn["grid"]>, elapsedMs: number, executionId:string): QueryResult {
  return {
    aiPreview:true, elapsedMs, executionId,
    statements:[{ ...grid, rowCount:grid.rows.length, csvError:null }],
    transaction:"idle", error:null, cancelled:false, historyError:null, plan:null, editTarget:null, csvId:null,
  };
}

function newTab(id: number, connection?: TabConnection, dataView?: RelationTarget, initialSql = id === 1 ? exampleSql : ""): QueryTab {
  return { id, initialSql, connection, dataView, query: { error: "" }, view: "grid", resultIndex: 0, activity: null };
}

export function App({ savedWorkspace, loadError, desktopWindow, initialTheme }: {
  savedWorkspace: SavedWorkspace | null;
  loadError: string;
  desktopWindow?: DesktopWindow;
  initialTheme: Theme;
}) {
  const profiles = useConnectionProfiles();
  const [, setLocale] = useState(language);
  const [theme, setTheme] = useState(initialTheme);
  const [mode, setMode] = useState(readMode);
  const [prefs, setPrefs] = useState(readPreferences);
  const [settingsError, setSettingsError] = useState(false);
  const gridLimits = { rows: prefs.rows, mib: prefs.mib, quick: false };
  function changePreferences(next: Preferences) {
    setPrefs(next);
    try { storePreferences(next); setSettingsError(false); }
    catch { setSettingsError(true); }
  }
  function changeMode(next: ThemeMode) {
    saveTheme(next);
    setMode(next);
  }
  useLayoutEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    function refresh() {
      const resolved = readTheme(mode);
      applyTheme(resolved);
      setTheme(resolved);
    }
    refresh();
    if (mode !== "system") return;
    media.addEventListener("change", refresh);
    return () => media.removeEventListener("change", refresh);
  }, [mode]);
  const [sidebarOpen, setSidebarOpen] = useState(() => savedWorkspace?.sidebarOpen ?? window.matchMedia("(min-width: 601px)").matches);
  const [sidebarWidth, setSidebarWidth] = useState(() => clampPaneSize(savedWorkspace?.sidebarWidth ?? defaultSidebarWidth, sidebarSize));
  const [workspace, setWorkspace] = useState<QueryWorkspace>(() => savedWorkspace && prefs.restoreTabs
    ? {
      activeId: savedWorkspace.activeId,
      nextId: savedWorkspace.nextId,
      tabs: savedWorkspace.tabs.map(({ id, sql, title, pinned, profileId = savedWorkspace.selectedProfileId, connectionTarget, dataView, editorPercent, expandedPane, columnWidths, columnOrders }) => ({
        ...newTab(id, connectionTarget ? { target: connectionTarget } : profileId ? { profileId } : undefined, dataView, sql),
        title: title ?? undefined, pinned,
        editorPercent: editorPercent === undefined ? undefined : clampPaneSize(editorPercent, editorSize),
        expandedPane,
        columnWidths: columnWidths && new Map(columnWidths.map(([index, widths]) => [index, new Map(widths)])),
        columnOrders: columnOrders && new Map(columnOrders),
      })),
    }
    : { activeId: 1, nextId: 2, tabs: [newTab(1, undefined, undefined, prefs.restoreTabs ? exampleSql : "")] });
  const editors = useRef(new Map<number, EditorView>());
  const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeId)!;
  const [databases, setDatabases] = useState<DatabaseConnection[]>([]);
  const [connectionProfiles, setConnectionProfiles] = useState(() => {
    const savedProfiles = savedWorkspace?.connectionProfiles ?? savedWorkspace?.tabs.flatMap((tab) => tab.profileId ? [tab.profileId] : []) ?? [];
    const legacySelection = savedWorkspace?.selectedProfileId;
    return [...new Set(legacySelection ? [...savedProfiles, legacySelection] : savedProfiles)];
  });
  const [connectionManager, setConnectionManager] = useState<{ initialProfileId?: string; initialTarget?: ConnectionTarget; initialName?: string } | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [objectCatalog, setObjectCatalog] = useState<ObjectCatalogView>();
  const [objectNotice, setObjectNotice] = useState("");
  const [menu, setMenu] = useState<{ kind: "tab" | "editor"; point: MenuPoint; tabId: number }>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const objectRequest = useRef(0);
  const selectionChecks = useRef(new Map<number, symbol>());
  const [disconnecting, setDisconnecting] = useState<string>();
  const connectionPending = useRef(false);
  const disconnectingKey = useRef<string | undefined>(undefined);
  const nextSessionId = useRef(1);
  const querySessions = useRef(new Map<number, Map<string, CatalogScope>>());
  const sleeping = useRef(new Set<number>());
  const selectedKey = tabConnectionKey(activeTab.connection);
  const databasesByKey = new Map(databases.map((database) => [database.key, database]));
  const selectedDatabase = selectedKey ? databasesByKey.get(selectedKey) : undefined;
  const profilesById = new Map(profiles.profiles.map((profile) => [profile.id, profile]));
  const connected = selectedDatabase !== undefined;
  const pendingTabs = useRef(new Map<number, RunningQuery | { databaseKey: string; cancelAi?: () => void } | null>());
  const restoredConnections = useRef(false);
  const focusActiveTab = useRef(false);
  const focusConnectedEditor = useRef<number | null>(null);
  const tabButtons = useRef(new Map<number, HTMLButtonElement>());
  const executionOptions = useRef<HTMLDivElement>(null);
  const analysisOptions = useRef<HTMLDivElement>(null);
  const analyzeDialog = useRef<HTMLDialogElement>(null);
  const analyzeRequest = useRef<{ id: number; sql: string; start:number; database: DatabaseConnection } | null>(null);
  const [analyzeDatabase, setAnalyzeDatabase] = useState("");
  const [comparison, setComparison] = useState<{id:string; schema:string}>();
  const [comparing, setComparing] = useState(false);
  const synchronizing = useRef(false);
  function openComparison(database = selectedDatabase, schema = "") {
    if (schema || !comparison) setComparison({id:database?.session.connectionId ?? "", schema});
    setComparing(true);
  }
  useEffect(() => { setComparing(false); }, [workspace.activeId]);
  useEffect(() => { if (comparing) document.getElementById("schema-tab")?.focus(); }, [comparing]);
  const [tool,setTool] = useState<"palette"|"library"|"compare"|"format"|"settings"|"ai"|"tabs"|"rename"|"sessions"|"import"|"about">();
  const [library,setLibrary] = useState(savedWorkspace?.library ?? []);
  const [editing,setEditing] = useState<LibraryEntry>();
  const [imports,setImports] = useState<{ name:string; target:ConnectionTarget }[]>([]);
  const [favoriteProfiles,setFavoriteProfiles] = useState(savedWorkspace?.favoriteProfiles ?? []);
  const [favoriteObjects, setFavoriteObjects] = useState(savedWorkspace?.favoriteObjects ?? []);
  const [recentObjects, setRecentObjects] = useState<Record<string, RelationTarget[]>>({});
  function rememberObject(key: string, { schema, name }: RelationTarget) {
    setRecentObjects(previous => ({ ...previous, [key]: [{ schema, name },
      ...(previous[key] ?? []).filter(item => item.schema !== schema || item.name !== name)].slice(0, 6) }));
  }
  const [recentProfiles,setRecentProfiles] = useState(savedWorkspace?.recentProfiles ?? []);
  const [changes,setChanges] = useState<Record<number,number>>({});
  const report = useCallback((id:number,count:number) => setChanges(prev => ({...prev,[id]:count})),[]);
  const closedTabs = useRef<Pick<QueryTab,"title"|"initialSql"|"dataView"|"connection">[]>([]);
  const dragging = useRef<number | null>(null);
  const snippets = useMemo(() => library.filter(item => item.snippet &&
    (item.profileId ? selectedKey === profileKey(item.profileId) :
      !item.connectionTarget || selectedKey === directKey(item.connectionTarget))),[library,selectedKey]);
  const gridWork = useRef(new Map<number, GridWork>());
  const queryParameters = useQueryParameters();
  const { ask, dialog } = useProtectionDialog();
  const checking = useRef(false);
  const [checkingClose, setCheckingClose] = useState(false);
  const [encrypted, setEncrypted] = useState(!!savedWorkspace?.encrypted);
  function policyFor(tab: QueryTab) {
    const key = tabConnectionKey(tab.connection);
    if (!key) return defaults;
    const target = databasesByKey.get(key)?.info.target ??
      (tab.connection && "target" in tab.connection ? tab.connection.target : profilesById.get(boundProfileId(key) ?? "")?.target);
    return target?.policy ?? defaults;
  }
  // A tab that held private SQL stays private even if its profile is deleted.
  const privateIds = workspace.tabs.filter(tab => !tab.privateTab && policyFor(tab).private).map(tab => tab.id);
  useLayoutEffect(() => {
    if (!privateIds.length) return;
    setWorkspace(current => ({ ...current,
      tabs: current.tabs.map(tab => privateIds.includes(tab.id) ? { ...tab, privateTab: true } : tab),
    }));
  }, [privateIds.join(",")]);
  const policy = policyFor(activeTab);
  const privateTab = (tab: QueryTab) => !!tab.privateTab || policyFor(tab).private;
  const workspaceLayout = {
    encrypted, library, favoriteProfiles, recentProfiles, favoriteObjects,
    activeId: workspace.activeId,
    nextId: workspace.nextId,
    sidebarOpen,
    sidebarWidth,
    connectionProfiles,
    tabs: workspace.tabs.map(({ id, title, pinned, connection, dataView, editorPercent, expandedPane, columnWidths, columnOrders }, index): Omit<SavedWorkspace["tabs"][number], "sql"> & { hidden: boolean } => ({
      id,
      title, pinned, hidden: !prefs.restoreTabs || privateTab(workspace.tabs[index]),
      dataView:dataView && {schema:dataView.schema,name:dataView.name},
      ...connection && ("profileId" in connection ? { profileId: connection.profileId } : { connectionTarget: connection.target }),
      editorPercent,
      expandedPane,
      columnWidths: columnWidths && Array.from(columnWidths, ([index, widths]) => [index, [...widths]]),
      columnOrders: columnOrders && [...columnOrders],
    })),
  };
  const storage = useWorkspaceStorage(
    () => {
      const tabs: SavedWorkspace["tabs"] = workspaceLayout.tabs.flatMap(({ hidden, ...tab }, index) => hidden ? [] : [{
        ...tab,
        sql: tab.dataView ? "" : editors.current.get(tab.id)?.state.doc.toString() ?? workspace.tabs[index].initialSql,
      }]);
      if (!tabs.length) tabs.push({ id: activeTab.id, sql: "" });
      return { ...workspaceLayout, version: 1, tabs, activeId: tabs.some(tab => tab.id === activeTab.id) ? activeTab.id : tabs[0].id };
    },
    JSON.stringify({ ...workspaceLayout, library: undefined }),
    loadError, () => protectClose(),
  );

  useLayoutEffect(() => {
    const editorId = focusConnectedEditor.current;
    focusConnectedEditor.current = null;
    if (editorId === workspace.activeId) {
      if (window.matchMedia("(max-width: 600px)").matches) setSidebarOpen(false);
      if (activeTab.expandedPane !== "output") editors.current.get(editorId)?.focus();
    }

    if (!focusActiveTab.current) return;
    focusActiveTab.current = false;
    tabButtons.current.get(workspace.activeId)?.focus();
  }, [workspace, selectedDatabase]);

  useLayoutEffect(()=>{tabButtons.current.get(workspace.activeId)?.scrollIntoView({block:"nearest",inline:"nearest"});},[workspace.activeId]);

  type TabChanges = Partial<Omit<QueryTab, "id">>;

  function updateTab(id: number, changes: TabChanges | ((tab: QueryTab) => TabChanges)) {
    setWorkspace((current) => ({
      ...current,
      tabs: current.tabs.map((tab) => tab.id === id
        ? { ...tab, ...(typeof changes === "function" ? changes(tab) : changes) } : tab),
    }));
  }

  function updateOutput(id: number, mode: RunMode, output: Partial<Output>, changes: TabChanges = {}) {
    updateTab(id, (tab) => mode === "query"
      ? { ...changes, query: { ...tab.query, ...output } }
      : { ...changes, plan: { error: "", ...tab.plan, ...output, mode } });
  }

  function resizeResultColumns(tabId: number, statementIndex: number, widths: [string, number][]) {
    updateTab(tabId, (tab) => {
      const columnWidths = new Map(tab.columnWidths);
      const statementWidths = new Map(columnWidths.get(statementIndex));
      for (const [key, width] of widths) statementWidths.set(key, width);
      columnWidths.set(statementIndex, statementWidths);
      return { columnWidths };
    });
  }

  function addTab(connection = activeTab.connection, monitoredSql?: string) {
    focusActiveTab.current = true;
    setWorkspace((current) => ({
      activeId: current.nextId,
      nextId: current.nextId + 1,
      tabs: [...current.tabs, { ...newTab(current.nextId, connection, undefined, monitoredSql), performance: monitoredSql !== undefined }],
    }));
  }

  function restoreHistoryEntry(entry: HistoryEntry) {
    const database = databasesByKey.get(historyConnectionKey(entry.connection));
    const profileId = entry.connection.profileId;
    const connection = database ? tabConnection(database)
      : profileId && profilesById.has(profileId) ? { profileId } : { target: entry.connection.target };
    focusActiveTab.current = true;
    setWorkspace((current) => ({
      activeId: current.nextId,
      nextId: current.nextId + 1,
      tabs: [...current.tabs, newTab(current.nextId, connection, undefined, entry.sql)],
    }));
    setHistoryOpen(false);
  }

  const [bulk, setBulk] = useState<{database: DatabaseConnection; relation: RelationTarget}>();
  function openRelation(database: DatabaseConnection, relation: RelationTarget) {
    if (relation.bulkColumns) {
      setBulk({ database, relation });
      return;
    }
    rememberObject(database.session.connectionId, relation);
    focusActiveTab.current = true;
    setWorkspace((current) => {
      const existing = current.tabs.find((tab) => tab.activity !== "closing" &&
        !relation.importRows && !relation.filters && !tab.dataView?.filters && tab.dataView?.schema === relation.schema && tab.dataView.name === relation.name &&
        tabConnectionKey(tab.connection) === database.key);
      if (existing) return { ...current, activeId: existing.id };
      return {
        activeId: current.nextId,
        nextId: current.nextId + 1,
        tabs: [...current.tabs, newTab(current.nextId, tabConnection(database), relation)],
      };
    });
  }

  function selectTab(id: number, focus = false) {
    setComparing(false);
    if (id === workspace.activeId) return;
    focusActiveTab.current = focus;
    setWorkspace((current) => ({ ...current, activeId: id }));
  }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const total = workspace.tabs.length + (comparison ? 1 : 0);
    const nextByKey: Record<string, number | undefined> = {
      ArrowLeft: (index - 1 + total) % total,
      ArrowRight: (index + 1) % total,
      Home: 0,
      End: total - 1,
    };
    const next = nextByKey[event.key];
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (next === workspace.tabs.length) setComparing(true);
    else {
      selectTab(workspace.tabs[next].id, true);
      tabButtons.current.get(workspace.tabs[next].id)?.focus();
    }
  }

  async function openDatabase(request: ConnectionRequest): Promise<DatabaseConnection> {
    const tabId = nextSessionId.current++;
    const profileId = "profileId" in request ? request.profileId : undefined;
    const info = "profileId" in request
      ? await invoke<ConnectionInfo>("connect_profile", { tabId, profileId })
      : await invoke<ConnectionInfo>("connect", { tabId, options: request.options });
    return {
      key: profileId ? profileKey(profileId) : directKey(info.target), info,
      session: { tabId, connectionId: info.id },
      profileId,
      catalogRevision: 0,
    };
  }

  function selectDatabase(database?: DatabaseConnection) {
    if (activeTab.dataView) return;
    if (database?.key === selectedKey) return;
    const id = activeTab.id;
    selectionChecks.current.delete(id);
    updateTab(id, { connection: database && tabConnection(database), transactionNotice: undefined, aiTurn:undefined, aiPrivateThread:undefined,
      privateTab: privateTab(activeTab) || database?.info.target.policy?.private });
    const previous = selectedDatabase;
    const session = previous && querySessions.current.get(id)?.get(previous.key);
    if (!session) return;
    const check = Symbol();
    selectionChecks.current.set(id, check);
    void invoke<boolean>("has_open_transactions", { catalogTabId: previous.session.tabId, tabIds: [session.tabId] }).then((hasOpen) => {
      if (hasOpen && selectionChecks.current.get(id) === check) updateTab(id, {
        transactionNotice: { key: previous.key, catalogTabId: previous.session.tabId, name: connectionLabel(previous) },
      });
    }).catch((error) => console.warn(t("Could not check transaction status."), error)).finally(() => {
      if (selectionChecks.current.get(id) === check) selectionChecks.current.delete(id);
    });
  }

  async function connectDatabase(request: ConnectionRequest) {
    if (!isTauri()) throw new Error(t("Open the desktop app to connect to PostgreSQL."));
    if (connectionPending.current || disconnectingKey.current) throw new Error(t("Wait for the current connection attempt to finish."));
    connectionPending.current = true;
    setConnecting(true);
    setConnectionError("");
    try {
      const opened = await openDatabase(request);
      const existing = databasesByKey.get(opened.key);
      if (existing) {
        await invoke("close_sessions", { tabIds: [opened.session.tabId] });
        if (directKey(existing.info.target) !== directKey(opened.info.target) || JSON.stringify(existing.info.target.policy) !== JSON.stringify(opened.info.target.policy)) {
          throw new Error(t("Disconnect the profile in Explorer before connecting with the new settings."));
        }
      } else {
        setDatabases((current) => [...current, opened]);
      }
      const profileId = opened.profileId;
      if (profileId) setRecentProfiles(prev => [profileId,...prev.filter(p => p !== profileId)].slice(0,8));
      if (profileId) setConnectionProfiles((current) => current.includes(profileId) ? current : [...current, profileId]);
      selectDatabase(opened);
      const focused = document.activeElement;
      if (focused === document.body || focused?.closest(".connection-manager, .connection-picker")) {
        focusConnectedEditor.current = activeTab.id;
      }
    } finally {
      connectionPending.current = false;
      setConnecting(false);
    }
  }

  function chooseConnection(value: string) {
    const database = databasesByKey.get(value);
    if (value === "new") {
      setConnectionManager({ initialProfileId: "" });
    } else if (value === "reconnect") {
      setConnectionManager({ initialProfileId: "", initialTarget: activeTarget });
    } else if (value && !database) {
      const profileId = boundProfileId(value);
      if (!profileId) return;
      void connectDatabase({ profileId }).catch((error) => {
        const profileName = profiles.profiles.find((profile) => profile.id === profileId)?.name;
        setConnectionError(t("Could not connect{0}. {1}", profileName ? t(" to {0}", profileName) : "", String(error)));
      });
    } else {
      selectDatabase(database);
    }
  }

  const reconnectDatabases = useEffectEvent(async () => {
    if (!prefs.reconnect || !savedWorkspace || !isTauri() || restoredConnections.current) return;
    restoredConnections.current = true;
    const ids = connectionProfiles;
    if (!ids.length) return;
    connectionPending.current = true;
    setConnecting(true);
    try {
      const outcomes = await Promise.allSettled(ids.map((id) => openDatabase({ profileId: id })));
      const opened: DatabaseConnection[] = [];
      const errors: string[] = [];
      for (const result of outcomes) {
        if (result.status === "rejected") errors.push(String(result.reason));
        else opened.push(result.value);
      }
      setDatabases(opened);
      if (errors.length) setConnectionError(t("Could not reconnect to all databases. {0}", errors.join(" ")));
    } catch (error) {
      setConnectionError(String(error));
    } finally {
      connectionPending.current = false;
      setConnecting(false);
    }
  });

  useEffect(() => { void reconnectDatabases(); }, [savedWorkspace]);

  async function disconnectDatabase(database: DatabaseConnection) {
    if (connectionPending.current || disconnectingKey.current ||
      Array.from(pendingTabs.current.values()).some((query) => query?.databaseKey === database.key) ||
      workspace.tabs.some((tab) => tab.activity === "closing")) {
      throw new Error(t("Wait for database operations to finish before disconnecting."));
    }
    if (!await protectClose(undefined, database.key)) return;
    disconnectingKey.current = database.key;
    setDisconnecting(database.key);
    try {
      const tabIds = [database.session.tabId];
      for (const sessions of querySessions.current.values()) {
        const session = sessions.get(database.key);
        if (session) tabIds.push(session.tabId);
      }
      await invoke("close_sessions", { tabIds });
      queryParameters.forget(database.info.id);
      for (const sessions of querySessions.current.values()) sessions.delete(database.key);
      for (const id of tabIds) sleeping.current.delete(id);
      const closedIds = new Set(tabIds);
      setWorkspace((current) => ({
        ...current,
        tabs: current.tabs.map((tab) => ({
          ...tab,
          query: tab.query.sessionId !== undefined && closedIds.has(tab.query.sessionId)
            ? { ...tab.query, sessionId: undefined } : tab.query,
          transactions: tab.transactions && new Map([...tab.transactions].filter(([id]) => !closedIds.has(id))),
          transactionError: tab.transactionError?.key === database.key ? undefined : tab.transactionError,
        })),
      }));
      setDatabases((current) => current.filter((item) => item.key !== database.key));
      setConnectionProfiles((current) => current.filter((id) => id !== database.profileId));
    } finally {
      disconnectingKey.current = undefined;
      setDisconnecting(undefined);
    }
  }

  const releaseIdle = useEffectEvent(async () => {
    if (checking.current || disconnectingKey.current) return;
    const candidates = new Map<number, number>();
    for (const [id, sessions] of querySessions.current) {
      if (pendingTabs.current.has(id) || gridWork.current.has(id)) continue;
      for (const [key, scope] of sessions) {
        if (databasesByKey.get(key)?.info.target.policy?.idleMinutes && !sleeping.current.has(scope.tabId)) {
          candidates.set(scope.tabId, id);
        }
      }
    }
    if (!candidates.size) return;
    for (const id of candidates.values()) pendingTabs.current.set(id, null);
    try {
      const ids = await invoke<number[]>("release_idle", { tabIds: [...candidates.keys()] });
      for (const id of ids) sleeping.current.add(id);
      if (ids.length) setWorkspace(current => ({ ...current }));
    } catch (error) { setConnectionError(String(error)); }
    finally { for (const id of candidates.values()) pendingTabs.current.delete(id); }
  });
  useEffect(() => {
    if (!isTauri()) return;
    const timer = window.setInterval(() => void releaseIdle(), 15000);
    return () => window.clearInterval(timer);
  }, []);

  async function sessionForQuery(id: number, database: DatabaseConnection): Promise<CatalogScope> {
    const sessions = querySessions.current.get(id) ?? new Map<string, CatalogScope>();
    querySessions.current.set(id, sessions);
    const existing = sessions.get(database.key);
    if (existing && !sleeping.current.has(existing.tabId)) return existing;
    const tabId = existing?.tabId ?? nextSessionId.current++;
    const connection = await invoke<ConnectionInfo>("connect_query_tab", {
      tabId, sourceTabId: database.session.tabId, sourceConnectionId: database.session.connectionId,
    });
    const session = { tabId, connectionId: connection.id };
    sleeping.current.delete(tabId);
    sessions.set(database.key, session);
    return session;
  }

  async function execute(id: number, {sql,start}: ReturnType<typeof sqlRange>, mode: RunMode, database?: DatabaseConnection) {
    if (!database || disconnectingKey.current === database.key || pendingTabs.current.has(id)) return;
    if (checking.current) return;
    const tab = workspace.tabs.find(item => item.id === id);
    if (!tab || tab.activity) return;
    if (mode === "query" && gridWork.current.has(id)) {
      setConnectionError(t("Review or discard grid changes before replacing this result."));
      return;
    }
    setConnectionError("");
    const viewAtRun = editors.current.get(id);
    const original = viewAtRun?.state.doc;
    if (viewAtRun) clearDiagnostic(viewAtRun);
    const parsed = parseParameters(sql);
    if (parsed.multiple) {
      setConnectionError(t("Select one statement at a time to use named parameters."));
      return;
    }
    if (parsed.mixed) {
      setConnectionError(t("Use named or positional parameters separately."));
      return;
    }
    let values: Field[] | undefined;
    let confirmation: string | undefined;
    if (sql.trim()) {
      pendingTabs.current.set(id, { databaseKey: database.key });
      try {
        if (parsed.fields.length) {
          values = await queryParameters.prompt(database.info.id, sql, parsed.fields);
          if (!values) return;
        }
        const risks = await invoke<string[]>("inspect_sql", { ...database.session, sql: parsed.sql });
        if (risks.length) {
          const target = database.info.target;
          const decision = await ask({
            title: t("Confirm SQL execution"), detail: [environmentLabel(target.policy), connectionLabel(database), database.profileId && connectionEndpoint(target)].filter(Boolean).join(" · ") + "\n" + risks.join(", "),
            sql, requiredName: target.policy?.requireName ? target.database : undefined,
            actions: [["continue", t("Run")]],
          });
          if (decision !== "continue") return;
          confirmation = target.database;
        }
      } catch (error) {
        setConnectionError(String(error));
        return;
      } finally { pendingTabs.current.delete(id); }
    }
    const view = mode === "query" ? "grid" : "plan";
    const outputTarget = { aiSource: undefined, database: database.info.target.database, sessionId: undefined, scope: undefined };
    if (!sql.trim()) {
      updateOutput(id, mode, {
        ...outputTarget,
        error: t("Enter or select a SQL statement."),
        result: undefined,
      }, { view });
      return;
    }

    const running: RunningQuery = { databaseKey: database.key, cancelling: false, mode };
    pendingTabs.current.set(id, running);
    updateOutput(id, mode, { ...outputTarget, result: undefined, error: "" }, {
      aiTurn: undefined, view, progress:undefined, runningMode: mode, activity: "running", cancellation: undefined, transactionError: undefined,
      ...(mode === "query" ? { resultIndex: 0 } : {}),
    });
    const started = new Channel<string>((executionId) => {
      if (pendingTabs.current.get(id) !== running) return;
      running.executionId = executionId;
      updateTab(id, { cancellation: "available" });
    });
    const finished = { activity: null, runningMode: undefined, cancellation: undefined } as const;
    try {
      const session = await sessionForQuery(id, database);
      running.session = session;
      const response = await invoke<QueryResult>("execute_sql", {
        limits:tab.limits ?? gridLimits, progress:new Channel<QueryResult["progress"]>(progress=>{
          if(pendingTabs.current.get(id)===running) updateTab(id,{progress});
        }),
        tabId: session.tabId, connectionId: session.connectionId, sql: parsed.sql,
        ...(values && { template: sql, parameters: values.map(({ kind, value, nullable }) => ({ kind, value: nullable ? null : value })) }),
        started, confirmation, privateTab: privateTab(tab), explain: mode === "query" ? null : mode,
      });
      if(response.plan && response.historyRecorded && !privateTab(tab)){
        const sample={sql,connection:session.connectionId,at:Date.now(),plan:response.plan};
        updateTab(id,current=>({samples:[sample,...(current.samples??[])].slice(0,10)}));
      }
      if (response.error && response.errorPosition && viewAtRun && viewAtRun.state.doc === original
        && viewAtRun.state.sliceDoc(start,start+sql.length) === sql) {
        markError(viewAtRun,sql,start,parsed.originalPosition(response.errorPosition),response.error);
        updateTab(id,current=>current.expandedPane === "output" ? {expandedPane:undefined} : {});
      }
      updateOutput(id, mode, { planSql: response.plan ? sql : undefined, result: response, error: response.error ?? "", sessionId: session.tabId, scope: session }, finished);
      updateTab(id, (tab) => ({ transactions: new Map(tab.transactions).set(session.tabId, response.transaction) }));
      if (response.historyError) setHistoryError(response.historyError);
    } catch (error) {
      updateOutput(id, mode, { error: String(error) }, finished);
      const session = running.session;
      if (session) updateTab(id, (tab) => ({ transactions: new Map(tab.transactions).set(session.tabId, "unknown") }));
    } finally {
      pendingTabs.current.delete(id);
    }
  }

  function executeFromEditor(mode: RunMode, scope: SqlExecutionScope = "statement") {
    if (mode !== "query") analysisOptions.current?.hidePopover();
    if (scope === "script") executionOptions.current?.hidePopover();
    const id = activeTab.id;
    const editor = editors.current.get(id);
    if (!editor || !selectedDatabase) return;
    const range = sqlRange(editor, scope);
    const {sql} = range;
    if (mode === "analyze" && sql.trim()) {
      analyzeRequest.current = { id, ...range, database: selectedDatabase };
      setAnalyzeDatabase(connectionLabel(selectedDatabase));
      analyzeDialog.current?.showModal();
    } else {
      void execute(id, range, mode, selectedDatabase);
    }
  }

  async function cancelQuery(id: number) {
    const running = pendingTabs.current.get(id);
    if (running && "cancelAi" in running && running.cancelAi) {
      updateTab(id, { cancellation:"requested" });
      running.cancelAi();
      return;
    }
    if (!running || !("mode" in running) || !running.executionId || !running.session || running.cancelling) return;
    running.cancelling = true;
    updateOutput(id, running.mode, { error: "" }, { cancellation: "requested" });
    try {
      const requested = await invoke<boolean>("cancel_query", { tabId: running.session.tabId, executionId: running.executionId });
      if (!requested && pendingTabs.current.get(id) === running) {
        running.cancelling = false;
        updateTab(id, { cancellation: "available" });
      }
    } catch (error) {
      if (pendingTabs.current.get(id) !== running) return;
      running.cancelling = false;
      updateOutput(id, running.mode, { error: t("Could not cancel the query. {0}", String(error)) }, { cancellation: "available" });
    }
  }

  async function completeTransaction(id: number, database: DatabaseConnection, action: TransactionAction) {
    const scope = querySessions.current.get(id)?.get(database.key);
    if (!scope || disconnectingKey.current === database.key || pendingTabs.current.has(id)) return false;
    pendingTabs.current.set(id, { databaseKey: database.key });
    updateTab(id, { activity: "transaction", transactionError: undefined });
    try {
      const result = await invoke<TransactionResult>("complete_transaction", {
        tabId: scope.tabId, connectionId: scope.connectionId, action, privateTab: privateTab(workspace.tabs.find(tab => tab.id === id)!),
      });
      updateTab(id, (tab) => ({
        transactions: new Map(tab.transactions).set(scope.tabId, result.transaction),
        transactionError: result.error ? { key: database.key, message: result.error } : undefined,
        activity: null,
      }));
      if (result.historyError) setHistoryError(result.historyError);
      return !result.error && result.transaction === "idle";
    } catch (error) {
      updateTab(id, { transactionError: { key: database.key, message: String(error) }, activity: null });
      return false;
    } finally {
      pendingTabs.current.delete(id);
    }
  }

  async function protectClose(tabIds?: Set<number>, key?: string): Promise<boolean> {
    if (synchronizing.current) return false;
    if (checking.current) return false;
    if (connectionPending.current || disconnectingKey.current || (tabIds
      ? [...tabIds].some(id => pendingTabs.current.has(id)) : !key ? pendingTabs.current.size : [...pendingTabs.current.values()].some(item => !item || item.databaseKey === key))) {
      setConnectionError(t("Wait for database operations to finish before closing."));
      return false;
    }
    checking.current = true;
    setCheckingClose(true);
    try {
      const discard: GridWork[] = [];
      for (const tab of workspace.tabs) {
        if (tabIds && !tabIds.has(tab.id)) continue;
        const label = titleOf(tab);
        const sessions = querySessions.current.get(tab.id);
        const grid = gridWork.current.get(tab.id);
        if (grid && (!key || grid.sessionId === databasesByKey.get(key)?.session.tabId || grid.sessionId === sessions?.get(key)?.tabId)) {
          if (grid.saving) throw new Error(t("Wait for database operations to finish before closing."));
          const decision = await ask({ title: t("Unsaved grid changes"),
            detail: label + " · " + (tab.query.database ?? databasesByKey.get(tabConnectionKey(tab.connection) ?? "")?.info.target.database ?? "") +
              "\n" + (grid.count === 1 ? t("One local change has not been applied.") : t("{0} local changes have not been applied.", grid.count)),
            actions: [["review", t("Review")], ["continue", t("Discard all")]] });
          if (decision === "review") {
            selectTab(tab.id);
            updateTab(tab.id, { view: "grid", expandedPane: undefined });
            requestAnimationFrame(grid.review);
          }
          if (decision !== "continue") return false;
          discard.push(grid);
        }
        for (const [dbKey, session] of sessions ?? []) {
          if (key && dbKey !== key) continue;
          const db = databasesByKey.get(dbKey);
          if (!db) continue;
          const status = await invoke<TransactionState>("session_status", { ...session });
          updateTab(tab.id, current => ({ transactions: new Map(current.transactions).set(session.tabId, status) }));
          if (status === "idle") continue;
          const decision = await ask({
            title: transactionLabels[status],
            detail: label + " · " + connectionLabel(db) + "\n" + t("Closing this session discards uncommitted changes."),
            actions: status === "unknown" ? [["continue", t("Close anyway")]] :
              status === "aborted" ? [["rollback", "Rollback"]] : [["rollback", "Rollback"], ["commit", "Commit"]],
          });
          if (decision === "back") return false;
          if ((decision === "commit" || decision === "rollback") && !await completeTransaction(tab.id, db, decision)) {
            selectTab(tab.id);
            updateTab(tab.id, { connection: tabConnection(db) });
            throw new Error(t("Could not finish the transaction. Check its status before closing."));
          }
        }
      }
      for (const item of discard) item.discard();
      return true;
    } catch (error) {
      setConnectionError(String(error));
      return false;
    } finally {
      checking.current = false;
      setCheckingClose(false);
    }
  }

  function rememberClosed(tab:QueryTab) {
    if (!privateTab(tab)) {
      closedTabs.current.unshift({title:tab.title,connection:tab.connection,dataView:tab.dataView,initialSql:textOf(tab)});
      closedTabs.current.length = Math.min(closedTabs.current.length,20);
    }
    for (const scope of querySessions.current.get(tab.id)?.values() ?? []) sleeping.current.delete(scope.tabId);
    querySessions.current.delete(tab.id);
    selectionChecks.current.delete(tab.id);
  }

  async function closeTab(id: number):Promise<boolean> {
    if (pendingTabs.current.has(id) || disconnectingKey.current) return false;
    if (!await protectClose(new Set([id]))) return false;
    const closingTab = workspace.tabs.find(tab=>tab.id===id);
    const closeButton = document.activeElement?.id === `close-tab-${id}` ? document.activeElement : null;
    pendingTabs.current.set(id, null);
    updateTab(id, { activity: "closing" });
    try {
      const sessions = querySessions.current.get(id);
      if (sessions?.size) await invoke("close_sessions", { tabIds: [...sessions.values()].map((session) => session.tabId) });
      if (closingTab) rememberClosed(closingTab);
      if (closeButton && (document.activeElement === closeButton || document.activeElement === document.body)) {
        focusActiveTab.current = true;
      }
      setWorkspace((current) => {
        const index = current.tabs.findIndex((tab) => tab.id === id);
        const tabs = current.tabs.filter((tab) => tab.id !== id);
        if (!tabs.length) {
          return { activeId: current.nextId, nextId: current.nextId + 1, tabs: [newTab(current.nextId, current.tabs[index].connection)] };
        }
        const activeId = current.activeId === id ? tabs[Math.min(index, tabs.length - 1)].id : current.activeId;
        return { ...current, activeId, tabs };
      });
      return true;
    } catch (error) {
      updateOutput(id, "query", { error: String(error) }, { view: "grid", activity: null });
      return false;
    } finally {
      pendingTabs.current.delete(id);
    }
  }

  const actionsDisabled = !connected || disconnecting === selectedKey || activeTab.activity !== null;
  const databaseName = selectedDatabase?.info.target.database;
  const activeProfileId = boundProfileId(selectedKey);
  const activeProfile = activeProfileId ? profilesById.get(activeProfileId) : undefined;
  const activeTarget = activeTab.connection && "target" in activeTab.connection ? activeTab.connection.target : undefined;
  const offlineLabel = activeTarget ? `${activeTarget.database} · ${connectionEndpoint(activeTarget)}` : activeProfile?.name ?? t("Saved profile");
  const activeConnectionLabel = selectedDatabase && connectionLabel(selectedDatabase);
  const historyConnection = selectedKey ? { key: selectedKey, label: activeConnectionLabel ?? offlineLabel } : undefined;
  const transactionNotice = activeTab.transactionNotice;
  const transactionError = activeTab.transactionError;
  const [lost,setLost] = useState<Set<string>>(new Set());
  const scope = selectedKey ? querySessions.current.get(activeTab.id)?.get(selectedKey) : undefined;
  const disconnected = scope && lost.has(scope.connectionId);
  const activeTransaction = disconnected ? "unknown" : transactionFor(activeTab);
  const sessionTabs = workspace.tabs.filter(tab => {
    const session = selectedKey && querySessions.current.get(tab.id)?.get(selectedKey);
    return session && !sleeping.current.has(session.tabId);
  });
  const sessionCount = sessionTabs.length;
  const idleTabs = sessionTabs.filter(tab => {
    const session = selectedKey && querySessions.current.get(tab.id)?.get(selectedKey);
    return session && !lost.has(session.connectionId) && !tab.activity && tab.transactions?.get(session.tabId) === "idle";
  });
  const profileStatuses = new Map<string, ProfileConnectionStatus>();
  for (const database of databases) {
    if (database.profileId) profileStatuses.set(database.profileId, database.key === selectedKey ? "active" : "connected");
  }
  const availableProfiles = profiles.profiles.filter((profile) => !profileStatuses.has(profile.id));
  const pickerDatabases = activeTab.dataView ? (selectedDatabase ? [selectedDatabase] : []) : databases;
  const pickerProfiles = activeTab.dataView ? availableProfiles.filter((profile) => profile.id === activeProfileId) : availableProfiles;
  const expandedPane = activeTab.expandedPane;
  const hasOutput = connected || Boolean(activeTab.query.database || activeTab.query.error || activeTab.plan) || expandedPane === "output";
  const showSplit = hasOutput && expandedPane === undefined;
  const percent = activeTab.editorPercent ?? defaultEditorPercent;
  const sidebarLabel = sidebarOpen ? t("Collapse Explorer") : t("Show Explorer");
  const result = activeTab.query.result;
  const statement = result?.statements[activeTab.resultIndex];
  const canChart = !!statement?.columns?.length && !!statement.rows.length;
  const viewSwitch = (activeTab.plan || canChart) && (
    <div className="output-switch" role="group" aria-label={t("Query output")}>
      <button type="button" aria-pressed={activeTab.view === "grid"} onClick={() => updateTab(activeTab.id, { view: "grid" })}>{t("Results")}</button>
      {canChart && <button type="button" aria-pressed={activeTab.view === "chart"} onClick={() => updateTab(activeTab.id, { view: "chart" })}>{l("Chart","Gráfico")}</button>}
      {activeTab.plan && <button type="button" aria-pressed={activeTab.view === "plan"} onClick={() => updateTab(activeTab.id, { view: "plan" })}>{t("Plan")}</button>}
    </div>
  );
  const expandOutput = (
    <PanelAction label={expandedPane === "output" ? t("Return to split view") : t("Expand results")}
      icon={expandedPane === "output" ? Minimize2 : Maximize2}
      disabled={expandedPane !== "output" && activeTab.activity === "running"}
      onClick={() => togglePane("output")} />
  );

  function connectionLabel({ info, profileId }: DatabaseConnection) {
    const profile = profileId ? profilesById.get(profileId) : undefined;
    return `${info.target.database} · ${profile?.name ?? info.profileName ?? connectionEndpoint(info.target)}`;
  }

  function transactionFor(tab: QueryTab): TransactionState {
    const key = tabConnectionKey(tab.connection);
    const session = key ? querySessions.current.get(tab.id)?.get(key) : undefined;
    return session ? tab.transactions?.get(session.tabId) ?? "unknown" : "idle";
  }

  function objectSource(database: DatabaseConnection): ObjectSource {
    const policy = database.info.target.policy;
    const profile = database.profileId ? profilesById.get(database.profileId) : undefined;
    return {
      key: database.key, scope: database.session, label: connectionLabel(database),
      environment: environmentLabel(policy), color: environmentColor(policy) ?? profile?.color ?? undefined,
    };
  }

  function openObjectSearch(database?: DatabaseConnection) {
    if (!databases.length) return false;
    ++objectRequest.current;
    setObjectNotice("");
    setObjectCatalog({ sources: (database ? [database] : databases).map(objectSource) });
    return true;
  }

  function showObject(selection: ObjectSelection) {
    rememberObject(selection.source.scope.connectionId, selection.relation);
    ++objectRequest.current;
    setObjectNotice("");
    setObjectCatalog(selection);
  }

  function goToDefinition(editor?: EditorView, database?: DatabaseConnection) {
    if (!editor || !database) return false;
    const request = ++objectRequest.current;
    const state = editor.state;
    const source = objectSource(database);
    setObjectNotice("");
    void resolveSqlDefinition(state, source.scope).then((definition) => {
      if (objectRequest.current !== request) return;
      if (definition) showObject({ source, ...definition });
      else setObjectNotice(t("Place the cursor on a table, view, or column the catalog can identify."));
    }).catch((error) => {
      if (objectRequest.current === request) setObjectNotice(t("Could not load the definition. {0}", String(error)));
    });
    return true;
  }

  function togglePane(pane: ExpandedPane) {
    updateTab(activeTab.id, (tab) => ({ expandedPane: tab.expandedPane === pane ? undefined : pane }));
  }

  function toggleTheme() {
    changeMode(theme === "dark" ? "light" : "dark");
  }

  function textOf(tab: QueryTab) {
    return editors.current.get(tab.id)?.state.doc.toString() ?? tab.initialSql;
  }
  function titleOf(tab: QueryTab) {
    return tab.title || (tab.dataView ? tab.dataView.schema + "." + tab.dataView.name : t("Query {0}", tab.id));
  }
  function openCopy(copy: Pick<QueryTab, "initialSql" | "title" | "connection" | "dataView" | "privateTab">) {
    focusActiveTab.current = true;
    setWorkspace((current) => ({
      activeId: current.nextId,
      nextId: current.nextId + 1,
      tabs: [
        ...current.tabs,
        {
          ...newTab(current.nextId, copy.connection, copy.dataView, copy.initialSql),
          title: copy.title,
          privateTab: copy.privateTab,
        },
      ],
    }));
  }
  function reopen() {
    const last = closedTabs.current.shift();
    if (last) openCopy(last);
  }
  async function closeGroup(right: boolean) {
    const targets = workspace.tabs
      .slice(right ? workspace.tabs.indexOf(activeTab) + 1 : 0)
      .filter((tab) => !tab.pinned && tab !== activeTab);
    if (!targets.length || !(await protectClose(new Set(targets.map((tab) => tab.id))))) return;
    // Close all sessions in a single backend operation after every tab has passed review.
    const ids = new Set(targets.map((tab) => tab.id));
    for (const id of ids) pendingTabs.current.set(id, null);
    setCheckingClose(true);
    try {
      const tabIds = targets.flatMap((tab) => Array.from(querySessions.current.get(tab.id)?.values() ?? [], (s) => s.tabId));
      if (tabIds.length) await invoke("close_sessions", { tabIds });
      for (const tab of targets) rememberClosed(tab);
      setWorkspace((current) => ({
        ...current,
        activeId: activeTab.id,
        tabs: current.tabs.filter((tab) => !ids.has(tab.id)),
      }));
    } catch (error) {
      setConnectionError(String(error));
    } finally {
      for (const id of ids) pendingTabs.current.delete(id);
      setCheckingClose(false);
    }
  }
  function moveTab(id: number, target: number) {
    if (id === target) return;
    setWorkspace((current) => {
      const tabs = [...current.tabs];
      const from = tabs.findIndex((tab) => tab.id === id);
      const to = tabs.findIndex((tab) => tab.id === target);
      if (from < 0 || to < 0 || !!tabs[from].pinned !== !!tabs[to].pinned) return current;
      tabs.splice(to, 0, ...tabs.splice(from, 1));
      return { ...current, tabs };
    });
  }
  function pin() {
    setWorkspace((current) => ({
      ...current,
      tabs: current.tabs
        .map((tab) => (tab.id === activeTab.id ? { ...tab, pinned: !tab.pinned } : tab))
        .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned)),
    }));
  }
  function linked(connection?: TabConnection) {
    return {
      profileId: connection && "profileId" in connection ? connection.profileId : undefined,
      connectionTarget: connection && "target" in connection ? connection.target : undefined,
    };
  }
  function entry(sql: string, name: string, connection?: TabConnection): LibraryEntry {
    return {
      id: crypto.randomUUID(),
      name,
      sql,
      folder: "",
      description: "",
      tags: "",
      snippet: false,
      favorite: false,
      ...linked(connection),
    };
  }
  function libraryDialog(draft?: LibraryEntry) {
    if (loadError) {
      setConnectionError(loadError);
      return;
    }
    setEditing(draft);
    setTool("library");
  }
  function favorite(entryToSave: HistoryEntry) {
    const { profileId, target } = entryToSave.connection;
    setHistoryOpen(false);
    libraryDialog({
      ...entry(entryToSave.sql, entryToSave.sql.trim().slice(0, 45), profileId ? { profileId } : { target }),
      favorite: true,
    });
  }
  function openSaved(item: LibraryEntry) {
    const connection = item.profileId
      ? { profileId: item.profileId }
      : item.connectionTarget
        ? { target: item.connectionTarget }
        : activeTab.connection;
    openCopy({ initialSql: item.sql, title: item.name, connection });
    setTool(undefined);
  }
  const editor = editors.current.get(activeTab.id);
  function showEditor() {
    if (activeTab.expandedPane === "output") updateTab(activeTab.id, { expandedPane: undefined });
    requestAnimationFrame(() => editors.current.get(activeTab.id)?.focus());
  }
  function insert(text: string) {
    setTool(undefined);
    showEditor();
    if (editor) editor.dispatch(editor.state.replaceSelection(text));
  }
  function runTool(action: () => Promise<unknown>) {
    setObjectNotice("");
    void action().catch((reason) => setConnectionError(String(reason)));
  }
  function format() {
    const view = editors.current.get(activeTab.id);
    if (view) {
      showEditor();
      runTool(() => formatEditor(view));
    }
  }
  function find() {
    showEditor();
    requestAnimationFrame(() => {
      const view = editors.current.get(activeTab.id);
      if (view) openSearchPanel(view);
    });
  }
  function validate() {
    const view = editors.current.get(activeTab.id);
    if (!view || !isTauri()) return;
    const { from, to, empty } = view.state.selection.main;
    const sql = empty ? view.state.doc.toString() : view.state.sliceDoc(from, to);
    runTool(async () => {
      const count = await invoke<number>("validate_sql", { sql });
      setObjectNotice(t("Local parser accepted {0} statement(s).", count));
    });
  }
  function openFile() {
    if (!isTauri()) return;
    runTool(async () => {
      const file = await invoke<[string, string] | null>("open_sql_file");
      if (file)
        openCopy({
          initialSql: file[1],
          title: file[0],
          connection: activeTab.connection,
          privateTab: privateTab(activeTab),
        });
    });
  }
  function saveFile() {
    if (!isTauri() || activeTab.dataView) return;
    runTool(async () => {
      const name = await invoke<string | null>("save_sql_file", { sql: textOf(activeTab) });
      if (name) {
        updateTab(activeTab.id, { title: name });
        setObjectNotice(t("Saved {0}", name));
      }
    });
  }
  function importSettings() {
    if (!isTauri()) return;
    runTool(async () => {
      const list = await invoke<typeof imports>("import_settings");
      if (list.length) {
        setImports(list);
        setTool("import");
      }
    });
  }
  function showCommand() {
    setTool("palette");
  }
  const scaleIndex = scales.indexOf(prefs.scale);
  function zoom(step: -1 | 0 | 1) {
    const scale = step === 0 ? preferenceDefaults.scale : scales[scaleIndex + step];
    if (scale !== undefined && scale !== prefs.scale) changePreferences({ ...prefs, scale });
  }
  const shortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    let action: (() => void) | undefined;
    if (mod && !event.altKey && (key === "+" || key === "=")) action = () => zoom(1);
    else if (mod && !event.altKey && (key === "-" || key === "_")) action = () => zoom(-1);
    else if (mod && !event.altKey && key === "0") action = () => zoom(0);
    else if (document.querySelector("dialog[open], .context-menu")) return;
    else if (comparing && !(mod && key === ",")) return;
    else if (mod && event.shiftKey && !event.altKey) {
      if (key === "p") action = showCommand;
      if (key === "t") action = reopen;
      if (key === "h" && isTauri()) action = () => setHistoryOpen(true);
      if (key === "l") action = () => libraryDialog();
      if (key === "a") action = () => setTool("tabs");
    } else if (mod && !event.altKey) {
      if (key === ",") action = () => setTool("settings");
      if (key === "o" && isTauri()) action = openFile;
      if (key === "s" && isTauri() && !activeTab.dataView) action = saveFile;
      if (key === "f" && !activeTab.dataView) action = find;
    } else if (event.shiftKey && event.altKey && key === "f" && !activeTab.dataView) action = format;
    if (action) {
      event.preventDefault();
      event.stopPropagation();
      action();
    }
  });
  useEffect(() => {
    const listen = (e: globalThis.KeyboardEvent) => shortcut(e);
    window.addEventListener("keydown", listen, true);
    return () => window.removeEventListener("keydown", listen, true);
  }, []);
  useEffect(() => {
    if (!scope || !isTauri()) return;
    let active = true;
    const check = async () => {
      const sessions = Array.from(querySessions.current.values()).flatMap((map) => Array.from(map.values()));
      const statuses = await Promise.all(
        sessions.map(async (s) => {
          const closed = await invoke<boolean>("connection_lost", { ...s }).catch(() => false);
          return closed ? s.connectionId : null;
        }),
      );
      if (!active) return;
      const ids = statuses.filter((id) => id !== null);
      setLost((previous) => (previous.size === ids.length && ids.every((id) => previous.has(id)) ? previous : new Set(ids)));
    };
    void check();
    const timer = window.setInterval(() => void check(), 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [scope]);

  const [aiOpen,showAi]=useState(false);
  const [draftAi,setDraftAi]=useState<{text:string;session:string}>();
  const chats=useRef(new Map<string,Conversations>());
  const aiKey=selectedDatabase?selectedDatabase.key+"|"+directKey(selectedDatabase.info.target):"";
  const privateThread=privateTab(activeTab) ? activeTab.aiPrivateThread ?? activeTab.id : undefined;
  const aiSession=(selectedDatabase?.session.connectionId??"")+(privateThread ? "-"+privateThread : "");
  useEffect(()=>{
    const valid=new Set(databases.map(db=>db.session.connectionId));
    for(const key of chats.current.keys()){
      const id=key.slice(0,36);
      if(!valid.has(id)||(key!==id&&!workspace.tabs.some(tab=>key===id+"-"+(tab.aiPrivateThread??tab.id)&&privateTab(tab))))chats.current.delete(key);
    }
  },[databases,workspace.tabs]);
  const currentSession=querySessions.current.get(activeTab.id)?.get(selectedKey??"")?.connectionId;
  const sameSource=activeTab.query.aiSource===aiSession || (!!currentSession&&currentSession===activeTab.query.scope?.connectionId);
  function openAiQuery(turn:Turn, run?:AiExecution) {
    const db=selectedDatabase;
    if (!db || disconnectingKey.current || checking.current) return;
    const findTurn=(turnId?:string)=>turnId ? workspace.tabs.find(tab=>
      tab.aiTurn?.session===aiSession && tab.aiTurn.id===turnId &&
      tabConnectionKey(tab.connection)===db.key && privateTab(tab)===privateTab(activeTab) &&
      !tab.activity && !pendingTabs.current.has(tab.id) && !gridWork.current.has(tab.id) &&
      transactionFor(tab)==="idle" && textOf(tab)===tab.initialSql
    ) : undefined;
    const exact=findTurn(turn.id);
    if (!run && exact) {
      selectTab(exact.id,true);
      updateTab(exact.id,{expandedPane:undefined});
      return;
    }
    // Only an execution can replace its direct parent. Opening a past result restores a snapshot.
    const parent=run ? findTurn(turn.parentId) : undefined;
    const reuse=exact ?? (parent?.pinned ? undefined : parent);
    const id=reuse?.id ?? workspace.nextId;
    const title=turn.title || turn.question.split("\n")[0].trim().slice(0,48) || "Saci AI";
    const tab:QueryTab={
      ...newTab(id,tabConnection(db),undefined,turn.sql),
      title:exact?.title ?? title,
      privateTab:privateTab(activeTab),aiPrivateThread:privateThread,
      aiTurn:{session:aiSession,id:turn.id},
      pinned:reuse?.pinned,editorPercent:reuse?.editorPercent,
      query: {
        database:db.info.target.database,aiSource:aiSession,error:run?"":turn.error??"",
        result:!run && turn.grid ? aiResult(turn.grid,turn.elapsedMs??0,turn.id):undefined,
      },
      ...(run?{activity:"running",runningMode:"query",cancellation:"available"}:{}),
    };
    if (run) pendingTabs.current.set(id,{databaseKey:db.key,cancelAi:run.cancel});
    setWorkspace(current=>({
      activeId:id,nextId:reuse?current.nextId:id+1,
      tabs:reuse?current.tabs.map(item=>item.id===id?tab:item):[...current.tabs,tab],
    }));
    storage.markDirty();
    if (!run) return;
    return ({grid,error,elapsedMs,cancelled}:AiOutcome)=>{
      pendingTabs.current.delete(id);
      const result=grid ? aiResult(grid,elapsedMs,run.token):undefined;
      updateTab(id,current=>({
        activity:null,runningMode:undefined,cancellation:undefined,
        query:{...current.query,result,error:cancelled?t("Query canceled."):error??""},
      }));
    };
  }

  function prepareAi(index:number){
    const plan=activeTab.plan;
    const currentEditor=editors.current.get(activeTab.id);
    const extra=index===1&&sameSource?activeTab.query.error:index===3&&currentSession&&plan?.scope?.connectionId===currentSession?JSON.stringify(plan.result?.plan):"";
    const sql=index===3&&extra ? plan?.planSql : currentEditor&&index<7?sqlRange(currentEditor,"statement").sql:"";
    const optimize=index===3&&extra ? suggestions()[2] : "";
    setDraftAi({session:aiSession,text:[suggestions()[index],optimize,sql,extra].filter(Boolean).join("\n")});
    showAi(true);
  }
  const tabActions: MenuAction[] = [
    { label: t("Rename tab"), icon: PenLine, run: () => setTool("rename") },
    { label: activeTab.pinned ? t("Unpin tab") : t("Pin tab"), icon: activeTab.pinned ? PinOff : Pin, run: pin },
    { label: t("Duplicate tab"), icon: Copy, run: () => openCopy({
      title: titleOf(activeTab), initialSql: textOf(activeTab), connection: activeTab.connection,
      dataView: activeTab.dataView, privateTab: privateTab(activeTab),
    }) },
  ];
  const closeActions: MenuAction[] = [
    { label: t("Close other tabs"), icon: XCircle, run: () => void closeGroup(false),
      disabled: !workspace.tabs.some(tab => tab !== activeTab && !tab.pinned) },
    { label: t("Close tabs to the right"), icon: XCircle, run: () => void closeGroup(true),
      disabled: !workspace.tabs.slice(workspace.tabs.indexOf(activeTab) + 1).some(tab => !tab.pinned) },
    { label: t("Reopen closed tab"), hint: "Ctrl+Shift+T", run: reopen, disabled: !closedTabs.current.length },
  ];
  const commands: Command[] = [
    { label: t("Format SQL"), hint: "Shift+Alt+F", run: format, disabled: !!activeTab.dataView },
    { label: t("Formatting preferences"), run: () => setTool("format") },
    { label: t("Find and replace"), hint: "Ctrl+F", run: find, disabled: !!activeTab.dataView },
    { label: t("Validate SQL"), run: validate, disabled: !isTauri() || !!activeTab.dataView },
    { label: t("Compare schemas"), run: () => openComparison(selectedDatabase ?? databases[0]) },
    { label: t("Compare scripts"), run: () => setTool("compare") },
    { label: t("Open SQL file"), hint: "Ctrl+O", run: openFile, disabled: !isTauri() },
    { label: t("Save SQL as…"), hint: "Ctrl+S", run: saveFile, disabled: !isTauri() || !!activeTab.dataView },
    { label: t("Query library"), hint: "Ctrl+Shift+L", run: () => libraryDialog() },
    {
      label: t("Save query"),
      run: () => libraryDialog(entry(textOf(activeTab), titleOf(activeTab), activeTab.connection)),
      disabled: !!activeTab.dataView || !!loadError,
    },
    { label: t("Query history"), hint: "Ctrl+Shift+H", run: () => setHistoryOpen(true), disabled: !isTauri() },
    { label: t("New connection"), run: () => chooseConnection("new") },
    { label: t("Import profiles"), run: importSettings, disabled: !isTauri() },
    { label: t("Find objects"), hint: "Ctrl+K", run: () => openObjectSearch(), disabled: !databases.length },
    {
      label: t("Export CSV"),
      disabled: !result?.csvId || !activeTab.query.sessionId || !statement?.columns || !!statement.csvError,
      run: () =>
        runTool(async () => {
          if (
            await invoke<boolean>("export_csv", {
              tabId: activeTab.query.sessionId,
              resultId: result?.csvId,
              statementIndex: activeTab.resultIndex,
            })
          )
            setObjectNotice(t("CSV saved"));
        }),
    },
    { label: t("Toggle theme"), run: toggleTheme },
    { label: t("Zoom in"), hint: "Ctrl++", run: () => zoom(1), disabled: scaleIndex === scales.length - 1 },
    { label: t("Zoom out"), hint: "Ctrl+-", run: () => zoom(-1), disabled: scaleIndex === 0 },
    { label: t("Reset zoom"), hint: "Ctrl+0", run: () => zoom(0) },
    { label: t("Query sessions"), run: () => setTool("sessions") },
    { label: t("Search tabs"), hint: "Ctrl+Shift+A", run: () => setTool("tabs") },
    ...tabActions, ...closeActions,
    { label: "Saci AI", run: () => showAi(true) },
    { label: t("Settings"), hint: "Ctrl+,", run: () => setTool("settings") },
    { label: t("About Saci"), run: () => setTool("about") },
  ];
  function closeTool() {
    setTool(undefined);
  }
  const explorerDatabases = [...databases].sort((a, b) =>
    Number(!!b.profileId && favoriteProfiles.includes(b.profileId)) -
    Number(!!a.profileId && favoriteProfiles.includes(a.profileId)));
  const recentRank = new Map(recentProfiles.map((id, index) => [id, index]));
  const savedProfiles = [...availableProfiles].sort(
    (a, b) =>
      Number(favoriteProfiles.includes(b.id)) - Number(favoriteProfiles.includes(a.id)) ||
      (recentRank.get(a.id) ?? recentRank.size) - (recentRank.get(b.id) ?? recentRank.size),
  );
  function profileStar({ id, name }: { id: string; name: string }) {
    const starred = favoriteProfiles.includes(id);
    const label = t("Favorite") + " · " + name;
    return <button type="button" className="icon-button profile-star" title={label} aria-label={label}
      aria-pressed={starred} onClick={() => setFavoriteProfiles(ids =>
        ids.includes(id) ? ids.filter(item => item !== id) : [id, ...ids])}>
      <Star size={14} fill={starred ? "currentColor" : "none"} aria-hidden="true" />
    </button>;
  }

  return (
    <PreferencesContext.Provider value={prefs}>
    <div className="app-shell" style={{ zoom: prefs.scale / 100, height: `calc(100dvh / ${prefs.scale / 100})` }}>
      <TitleBar desktopWindow={desktopWindow} sidebarAction={
        <button className="sidebar-toggle" type="button" aria-label={sidebarLabel} aria-expanded={sidebarOpen}
          aria-controls="catalog-sidebar" title={sidebarLabel} onClick={() => setSidebarOpen((open) => !open)}>
          <PanelLeft size={18} aria-hidden="true" />
        </button>
      }>
        <div className="connection-picker">
          <Database size={15} aria-hidden="true" />
          <label htmlFor="active-connection">{t("Tab connection")}</label>
          <select id="active-connection" aria-label={t("Tab connection")} value={connected ? selectedKey : selectedKey ? "offline" : ""}
            disabled={comparing || connecting || profiles.loading || Boolean(disconnecting) || Boolean(activeTab.dataView && connected)}
            title={activeConnectionLabel ?? t("Select a connection")}
            onChange={(event) => chooseConnection(event.target.value)}>
            {!activeTab.dataView && <option value="">{connecting ? t("Connecting…") : profiles.loading ? t("Loading profiles…") : t("No connection")}</option>}
            {selectedKey && !connected && <option value="offline" disabled>
              {offlineLabel} · {connecting ? t("Connecting…") : t("Disconnected")}
            </option>}
            {activeTarget && !connected && <option value="reconnect">{t("Reconnect")} {activeTarget.database}…</option>}
            {pickerDatabases.length > 0 && <optgroup label={t("Connected")}>
              {pickerDatabases.map((database) => (
                <option key={database.key} value={database.key}>{connectionLabel(database)}</option>
              ))}
            </optgroup>}
            {pickerProfiles.length > 0 && <optgroup label={t("Saved profiles")}>
              {pickerProfiles.map((profile) => (
                  <option key={profile.id} value={profileKey(profile.id)}>{profile.name}</option>
              ))}
            </optgroup>}
            {!activeTab.dataView && <option value="new">{t("New connection…")}</option>}
          </select>
          <button className="icon-button manage-connections" type="button" aria-label={t("Manage connections")} title={t("Manage connections")}
            aria-haspopup="dialog" onClick={() => setConnectionManager({ initialProfileId: activeTarget ? "" : activeProfileId, initialTarget: activeTarget })}>
            <Settings2 size={16} aria-hidden="true" />
          </button>
        </div>
        <span className="topbar-divider" aria-hidden="true" />
        <button className="icon-button" type="button" aria-label={t("Command palette")} title={t("Command palette")+" · Ctrl+Shift+P"} onClick={showCommand}><CommandIcon size={17}/></button>
        <button className="icon-button" type="button" aria-label={t("Query library")} title={t("Query library")+" · Ctrl+Shift+L"} onClick={()=>libraryDialog()}><BookOpen size={17}/></button>
        <button className="icon-button" type="button" aria-label={t("Compare schemas")} title={t("Compare schemas")}
          onClick={() => openComparison(selectedDatabase ?? databases[0])}><ArrowLeftRight size={17}/></button>
        <button className="icon-button history-toggle" type="button" aria-label={t("Query history")} title={t("Query history")}
          aria-haspopup="dialog" disabled={!isTauri()} onClick={() => setHistoryOpen(true)}>
          <History size={16} aria-hidden="true" />
        </button>
        <span className="topbar-divider" aria-hidden="true" />
        <button className="icon-button ai-toggle" type="button" title="Saci AI" aria-label="Saci AI" aria-expanded={aiOpen}
          onClick={()=>{setDraftAi(undefined);showAi(!aiOpen)}}><Sparkles size={17}/></button>
        <button className="icon-button" type="button" aria-label={t("Settings")} title={t("Settings") + " · Ctrl+,"}
          aria-haspopup="dialog" onClick={() => setTool("settings")}>
          <Settings size={17} aria-hidden="true" />
        </button>
      </TitleBar>

      <div className="layout" data-ai={aiOpen} data-sidebar-open={sidebarOpen} style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}>
        <aside className="sidebar" id="catalog-sidebar" aria-label={t("Database explorer")} hidden={!sidebarOpen}>
          <ExplorerPanel onSearch={databases.length ? () => openObjectSearch() : undefined}
            onRefresh={() => setDatabases(items => items.map(item => ({ ...item, catalogRevision: item.catalogRevision + 1 })))}>
            {databases.length === 0 && <div className="start-connection">
              <button className="button button-primary" onClick={()=>chooseConnection("new")}><Plus size={15}/>{t("New connection")}</button>
              <button className="button button-secondary" onClick={()=>setConnectionManager({})}>{t("Manage connections")}</button>
              {isTauri() && <button className="button button-secondary" onClick={importSettings}>{t("Import profiles")}</button>}
            </div>}
            <div className="explorer-connections">
              {explorerDatabases.map((database) => {
                const profile = database.profileId ? profilesById.get(database.profileId) : undefined;
                const savedId = database.info.target.policy?.private ? undefined : database.profileId;
                return <ExplorerDatabase key={database.key} compareSchema={schema=>openComparison(database,schema)} target={database.info.target} profileName={profile?.name ?? database.info.profileName}
                  profileStar={profile && profileStar(profile)}
                  revision={database.catalogRevision}
                  current={selectedKey === database.key ? activeTab.dataView : undefined}
                  recent={recentObjects[database.session.connectionId] ?? []}
                  favorites={savedId ? favoriteObjects.filter(([id]) => id === savedId).map(([, schema, name]) => ({ schema, name })) : undefined}
                  toggleFavorite={({schema, name}) => {
                    if (!savedId) return;
                    setFavoriteObjects(items => {
                      const rest = items.filter(([id, s, n]) => id !== savedId || s !== schema || n !== name);
                      return rest.length === items.length ? [...items, [savedId, schema, name]] : rest;
                    });
                  }}
                  profileColor={profile?.color ?? undefined}
                  active={selectedKey === database.key} visible={sidebarOpen}
                  busy={connecting || Boolean(disconnecting) || workspace.tabs.some((tab) => tab.activity === "closing") ||
                    Array.from(pendingTabs.current.values()).some((query) => query?.databaseKey === database.key)}
                  disconnecting={disconnecting === database.key}
                  onActivate={() => { if (!connecting && !disconnecting) selectDatabase(database); }}
                  onNewQuery={!disconnecting ? (sql) => addTab(tabConnection(database), sql) : undefined}
                  onOpenRelation={disconnecting !== database.key ? (relation) => openRelation(database, relation) : undefined}
                  onShowRelation={disconnecting !== database.key ? (relation: CatalogRelation) => showObject({ source: objectSource(database), relation }) : undefined}
                  onDisconnect={() => disconnectDatabase(database)}
                  onRefresh={() => setDatabases((current) => current.map((item) => item.key === database.key
                    ? { ...item, catalogRevision: item.catalogRevision + 1 } : item))}
                  scope={database.session} />;
              })}
            </div>
            {savedProfiles.length > 0 && <details className="saved-connections">
              <summary><ChevronRight size={13} aria-hidden="true" />{t("Saved connections")}<small>{savedProfiles.length}</small></summary>
              {savedProfiles.map(profile => (
                <div className="saved-connection" key={profile.id}>
                  <button type="button" disabled={connecting || !!disconnecting || !!activeTab.dataView}
                    title={profile.name + " · " + profile.target.database} onClick={() => chooseConnection(profileKey(profile.id))}>
                    <Database size={14} aria-hidden="true" />
                    <span data-connection-color={environmentColor(profile.target.policy) ?? profile.color ?? undefined}>{profile.name}</span>
                  </button>
                  {profileStar(profile)}
                </div>
              ))}
            </details>}
          </ExplorerPanel>
        </aside>
        {sidebarOpen && (
          <PaneResizeHandle orientation="vertical" label={t("Explorer width")} controls="catalog-sidebar"
            value={sidebarWidth} size={sidebarSize} onChange={setSidebarWidth} onReset={() => setSidebarWidth(defaultSidebarWidth)} />
        )}

        <main className="workspace" aria-label={t("Queries and data")}>
          {objectNotice && <div className="transaction-notice" role="status">
            <AlertCircle size={15} aria-hidden="true" /><span>{objectNotice}</span>
            <button className="icon-button" type="button" aria-label={t("Dismiss definition notice")} onClick={() => setObjectNotice("")}><X size={14} /></button>
          </div>}

          {connectionError && (
            <div className="error workspace-error" role="alert">
              <AlertCircle size={16} /><span>{connectionError}</span>
              <button className="icon-button" type="button" aria-label={t("Dismiss connection error")} onClick={() => setConnectionError("")}><X size={14} /></button>
            </div>
          )}
          {transactionNotice && databasesByKey.get(transactionNotice.key)?.session.tabId === transactionNotice.catalogTabId && (
            <div className="transaction-notice" role="status">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{t("There is an open transaction on")} {transactionNotice.name}{t(". Switch back to that connection in this tab to finish it.")}</span>
              <button className="icon-button" type="button" aria-label={t("Dismiss notice")} onClick={() => updateTab(activeTab.id, { transactionNotice: undefined })}><X size={14} /></button>
            </div>
          )}
          {selectedDatabase && transactionError && transactionError.key === selectedKey && <div className="error workspace-error" role="alert">
            <AlertCircle size={16} aria-hidden="true" /><span>{transactionError.message}</span>
            <button className="icon-button" type="button" aria-label={t("Dismiss transaction error")}
              onClick={() => updateTab(activeTab.id, { transactionError: undefined })}><X size={14} /></button>
          </div>}
          {historyError && <div className="error workspace-error" role="alert">
            <AlertCircle size={16} aria-hidden="true" /><span>{t("Could not record the query.")} {historyError}</span>
            <button className="icon-button" type="button" aria-label={t("Dismiss history error")} onClick={() => setHistoryError("")}><X size={14} /></button>
          </div>}
          {storage.error && (
            <div className="error workspace-error" role="alert">
              <AlertCircle size={16} /><span>{storage.error}</span>
              {storage.closeFailed && (
                <button className="button button-secondary" type="button" onClick={() => void storage.closeWithoutSaving()}>
                  {t("Close without saving")}
                </button>
              )}
            </div>
          )}

          <div className="query-tabs-bar">
            <div className="query-tabs" role="tablist" aria-label={t("Queries and data")}>
              {workspace.tabs.map((tab, index) => {
                const key = tabConnectionKey(tab.connection);
                const profileId = boundProfileId(key);
                const profile = profileId ? profilesById.get(profileId) : undefined;
                const database = key ? databasesByKey.get(key) : undefined;
                const target = tab.connection && "target" in tab.connection ? tab.connection.target : database?.info.target;
                const label = [environmentLabel(policyFor(tab)), profile?.name ?? database?.info.profileName ?? target?.database].filter(Boolean).join(" · ");
                const tabLabel = titleOf(tab);
                const transaction = transactionFor(tab);
                const otherTransaction = [...(tab.transactions?.values() ?? [])].find(state=>state==="aborted" || state==="open");
                const hasTransaction = transaction === "open" || transaction === "aborted" || !!otherTransaction;
                return (
                  <div className="query-tab" draggable onDragStart={e=>{dragging.current=tab.id;e.dataTransfer.setData("text/plain",String(tab.id));}}
                    onDragOver={e=>{if(dragging.current!==null)e.preventDefault();}} onDragEnd={()=>{dragging.current=null;}}
                    onDrop={e=>{e.preventDefault();if(dragging.current!==null)moveTab(dragging.current,tab.id);dragging.current=null;}}
                    data-active={!comparing && tab.id === activeTab.id} key={tab.id} role="presentation">
                    <button className="query-tab-label" type="button" role="tab" id={`query-tab-${tab.id}`}
                      aria-selected={!comparing && tab.id === activeTab.id} aria-controls={`query-panel-${tab.id}`}
                      aria-label={`${tab.dataView ? t("Data for {0}", tabLabel) : tabLabel}${label ? ` · ${label}${database ? "" : ` · ${t("Disconnected")}`}` : ""}${hasTransaction ? ` · ${transactionLabels[otherTransaction ?? transaction]}` : ""}`}
                      aria-busy={tab.activity === "running"} tabIndex={!comparing && tab.id === activeTab.id ? 0 : -1}
                      ref={(button) => { if (button) tabButtons.current.set(tab.id, button); else tabButtons.current.delete(tab.id); }}
                      onClick={() => selectTab(tab.id)} onDoubleClick={()=>{selectTab(tab.id);setTool("rename");}}
                      onContextMenu={event => {
                        selectTab(tab.id);
                        setMenu({ kind: "tab", tabId: tab.id, point: menuPoint(event) });
                      }} onKeyDown={(event) => navigateTabs(event, index)}>
                      {tab.activity === "running" ? <LoaderCircle className="tab-spinner" size={14} /> : tab.dataView ? <Table2 size={14} /> : tab.aiTurn ? <Sparkles size={14} /> : <FileCode2 size={14} />}
                      {tab.pinned && <Pin size={12} aria-label={t("Pinned")}/>}
                      <span className="query-tab-text">{tabLabel}{!!changes[tab.id] && <b title={t("Unsaved grid changes")}> · {changes[tab.id]}</b>}
                        {label && <small title={label} data-connected={Boolean(database)} data-connection-color={environmentColor(policyFor(tab)) ?? profile?.color ?? undefined}>{label}</small>}
                        {hasTransaction && <span className="tab-transaction-dot" data-transaction={otherTransaction ?? transaction}
                          title={transactionLabels[otherTransaction ?? transaction]} aria-hidden="true" />}
                      </span>
                    </button>
                    <button className="tab-close" type="button" id={`close-tab-${tab.id}`}
                      aria-label={t("Close {0}", tabLabel)} title={tab.activity === "running" ? t("Query running") : t("Close {0}", tabLabel)}
                      disabled={tab.activity !== null || Boolean(disconnecting)} tabIndex={!comparing && tab.id === activeTab.id ? 0 : -1}
                      onClick={() => void closeTab(tab.id)}>
                      <X size={14} />
                    </button>
                  </div>
                );
              })}
              {comparison && <div className="query-tab" data-active={comparing} role="presentation">
                <button className="query-tab-label" id="schema-tab" role="tab" aria-controls="schema-comparison"
                  aria-selected={comparing} tabIndex={comparing?0:-1} onClick={()=>setComparing(true)}
                  onKeyDown={e=>navigateTabs(e,workspace.tabs.length)}>
                  <ArrowLeftRight size={15}/>{t("Compare schemas")}
                </button>
                <button className="tab-close" aria-label={t("Close {0}",t("Compare schemas"))}
                  onClick={()=>{setComparison(undefined);selectTab(activeTab.id);tabButtons.current.get(activeTab.id)?.focus()}}><X size={14}/></button>
              </div>}
            </div>
            <button className="tab-add" type="button" aria-label={t("New query")}
              title={databaseName ? t("New query on {0}", databaseName) : t("New query")}
              onClick={() => addTab()}>
              <Plus size={18} />
            </button>
            <button className="tab-add" title={t("Search tabs")} aria-label={t("Search tabs")} onClick={()=>setTool("tabs")}><ListFilter size={16}/></button>
            {!comparing && selectedDatabase && !activeTab.dataView && <div className="query-transaction" role="group" aria-label={t("Tab transaction")}>
              <span className="transaction-state" data-transaction={activeTransaction} role="status">
                {activeTab.activity === "transaction" ? t("Finishing transaction…") : transactionLabels[activeTransaction]}
              </span>
              {(activeTransaction === "open" || activeTransaction === "aborted") && <>
                <button className="button button-secondary" type="button" disabled={actionsDisabled || activeTransaction === "aborted"}
                  title={t("Commit this tab's transaction")} onClick={() => void completeTransaction(activeTab.id, selectedDatabase, "commit")}>Commit</button>
                <button className="button button-secondary" type="button" disabled={actionsDisabled}
                  title={t("Roll back this tab's transaction")} onClick={() => void completeTransaction(activeTab.id, selectedDatabase, "rollback")}>Rollback</button>
              </>}
            </div>}
          </div>

          {comparison && <div className="sc-host" hidden={!comparing}>
            <SchemaCompare key={JSON.stringify(comparison)} initial={comparison}
              sources={databases.map(db=>({...objectSource(db),database:db.info.target.database,
                aiKey:db.key+"|"+directKey(db.info.target),private:db.info.target.policy?.private,
                endpoint:connectionEndpoint(db.info.target),readOnly:db.info.target.policy?.readOnly}))}
              onRunning={running=>{synchronizing.current=running}}
              onCommit={id=>setDatabases(items=>items.map(item=>item.session.connectionId===id
                ? {...item,catalogRevision:item.catalogRevision+1} : item))}
              open={(id,sql,sourceId)=>{
                const db=databases.find(d=>d.session.connectionId===id);
                if(db) openCopy({initialSql:sql,title:t("Migration")+" · "+connectionLabel(db),connection:tabConnection(db),
                  privateTab:privateTab(activeTab)||databases.some(d=>(d.session.connectionId===sourceId || d===db) && d.info.target.policy?.private)});
              }}/>
          </div>}
          {workspace.tabs.map((tab) => {
            const key = tabConnectionKey(tab.connection);
            const tabDatabase = key ? databasesByKey.get(key) : undefined;
            if (tab.dataView) return (
              <div className="query-panel" key={tab.id} role="tabpanel" hidden={comparing || tab.id !== activeTab.id}
                id={`query-panel-${tab.id}`} aria-labelledby={`query-tab-${tab.id}`}>
                <GridContext.Provider value={{ id: tab.id, work: gridWork.current, report }}><RelationData onRelated={relation=>tabDatabase && openRelation(tabDatabase,relation)} relation={tab.dataView} active={tab.id === activeTab.id}
                  scope={tabDatabase?.session} database={tabDatabase && connectionLabel(tabDatabase)}
                  columnWidths={tab.columnWidths?.get(0)} onColumnWidthsChange={(widths) => resizeResultColumns(tab.id, 0, widths)}
                  columnOrder={tab.columnOrders?.get(0)} onColumnOrderChange={(order) => updateTab(tab.id, (current) => ({
                    columnOrders: new Map(current.columnOrders).set(0, order),
                  }))} /></GridContext.Provider>
              </div>
            );
            return (
              <div className="query-panel" key={tab.id} role="tabpanel" hidden={comparing || tab.id !== activeTab.id}
                data-layout={showSplit ? "split" : expandedPane ?? "editor"}
                style={{ "--editor-track": `${percent}fr`, "--output-track": `${100 - percent}fr` } as CSSProperties}
                id={`query-panel-${tab.id}`} aria-labelledby={`query-tab-${tab.id}`}>
                <section className="panel editor-panel" aria-label={t("SQL editor")} id={`sql-editor-${tab.id}`}
                  hidden={tab.id === activeTab.id && expandedPane === "output"}>
                  <div className="panel-header editor-header">
                    <button className="panel-title sql-tools" type="button" onClick={showCommand} title={t("Command palette")}><FileCode2 size={16} /> SQL <ChevronDown size={13}/></button>
                    {tab.id === activeTab.id && (
                      <div className="editor-actions">
                        {tab.activity === "running" ? (
                          <button className="button button-cancel" type="button" disabled={tab.cancellation !== "available"}
                            onClick={() => void cancelQuery(tab.id)}>
                            <Square size={15} />{tab.cancellation === "requested" ? t("Canceling…") : t("Cancel")}
                          </button>
                        ) : !connected ? (
                          <span className="editor-hint">{connecting ? t("Connecting…") : t("Select a database to run SQL")}</span>
                        ) : (
                          <>
                            <div className="execution-control" role="group" aria-label={t("SQL execution")}>
                              <button className="button button-primary run-query" type="button" disabled={actionsDisabled}
                                aria-label={t("Run on {0}", activeConnectionLabel)}
                                title={t("Run the selection or current statement on {0} (Ctrl / ⌘ + Enter)", activeConnectionLabel)}
                                aria-keyshortcuts="Control+Enter Meta+Enter" onClick={() => executeFromEditor("query")}>
                                <Play size={16} aria-hidden="true" />{tab.limits?.quick?t("Quick preview"):t("Run")} <span className="run-database" data-connection-color={environmentColor(policy) ?? activeProfile?.color ?? undefined}>{environmentLabel(policy)} {activeConnectionLabel}</span>
                              </button>
                              <button className="button button-primary execution-trigger" type="button" disabled={actionsDisabled}
                                aria-label={t("Run options")} title={t("Run options")} popoverTarget="execution-options">
                                <ChevronDown size={14} aria-hidden="true" />
                              </button>
                              <div id="execution-options" className="query-options execution-options" popover="auto" ref={executionOptions}>
                                <div className="read-options">
                                  <label><input type="checkbox" checked={tab.limits?.quick??false} onChange={e=>updateTab(tab.id,{limits:{...gridLimits,...tab.limits,quick:e.target.checked}})}/>{t("Quick preview")}</label>
                                  <small>{t("Simple SELECT only. The server and exports stop at the row limit.")}</small>
                                  {(["rows","mib"] as const).map(key=><label key={key}>{key==="rows"?t("Grid rows"):t("Grid MiB")}
                                    <input type="number" min={1} max={key==="rows"?5000:16} value={tab.limits?.[key]??gridLimits[key]}
                                      onChange={e=>updateTab(tab.id,{limits:{...gridLimits,...tab.limits,[key]:Math.min(key==="rows"?5000:16,Math.max(1,Math.trunc(+e.target.value)))}})}/>
                                  </label>)}
                                </div>
                                <button type="button" aria-keyshortcuts="Control+Shift+Enter Meta+Shift+Enter"
                                  onClick={() => executeFromEditor("query", "script")}>
                                  {t("Run script")} <kbd aria-hidden="true">Ctrl / ⌘ + Shift + Enter</kbd>
                                </button>
                              </div>
                            </div>
                            <kbd>Ctrl / ⌘ + Enter</kbd>
                            <button className="button button-analysis" type="button" disabled={actionsDisabled}
                              popoverTarget="analysis-options">
                              <ListTree size={16} />{t("Analyze")}<ChevronDown size={13} />
                            </button>
                            <div id="analysis-options" className="query-options analysis-options" popover="auto" ref={analysisOptions}>
                              <button type="button" onClick={() => executeFromEditor("explain")}>EXPLAIN</button>
                              <button type="button" onClick={() => executeFromEditor("analyze")}>EXPLAIN ANALYZE</button>
                            </div>
                          </>
                        )}
                        {(connected || expandedPane === "editor") && (
                          <PanelAction label={expandedPane === "editor" ? t("Return to split view") : t("Expand editor")}
                            icon={expandedPane === "editor" ? Minimize2 : Maximize2} onClick={() => togglePane("editor")} />
                        )}
                      {connected && <PanelAction label={t("Go to definition (Ctrl / ⌘ + B)")} icon={ExternalLink}
                        onClick={() => goToDefinition(editors.current.get(tab.id), tabDatabase)} />}
                      </div>
                    )}
                  </div>
                  <SqlEditor snippets={tab.id===activeTab.id ? snippets : noSnippets} onCursor={(line,column)=>updateTab(tab.id,{ cursor:[line,column] })} active={tab.id === activeTab.id && expandedPane !== "output"} initialSql={tab.initialSql} theme={theme}
                    catalogScope={tabDatabase?.session} catalogRevision={tabDatabase?.catalogRevision}
                    onDocumentChange={()=>{
                      storage.markDirty();
                      if (tab.aiTurn) updateTab(tab.id,{aiTurn:undefined});
                    }}
                    onMenu={point => setMenu({ kind: "editor", tabId: tab.id, point })}
                    onFindObject={() => openObjectSearch(tabDatabase)}
                    onGoToDefinition={(editor) => goToDefinition(editor, tabDatabase)}
                    onReady={(view) => { if (view) editors.current.set(tab.id, view); else editors.current.delete(tab.id); }}
                    onRun={(sql) => void execute(tab.id, sql, "query", tabDatabase)} />
                </section>
                {tab.id === activeTab.id && showSplit && (
                  <PaneResizeHandle orientation="horizontal" label={t("SQL editor height")} controls={`sql-editor-${tab.id}`}
                    value={percent} size={editorSize}
                    onChange={(value) => updateTab(tab.id, { editorPercent: value })}
                    onReset={() => updateTab(tab.id, { editorPercent: defaultEditorPercent })} />
                )}
                {((tab.id === activeTab.id && hasOutput) || tab.query.result?.editTarget) && (
                  <div className="query-output" hidden={expandedPane === "editor"}>
                    {tab.id === activeTab.id && tab.view === "plan" && tab.plan && (
                      <PlanViewer samples={!privateTab(tab)&&tab.samples?.[0]?.plan===tab.plan.result?.plan?
                        tab.samples?.filter(s=>s.connection===tab.samples?.[0].connection&&(tab.performance||s.sql===tab.samples[0].sql)):undefined} mode={tab.plan.mode} database={tab.plan.database}
                        analyze={currentSession && currentSession===tab.plan.scope?.connectionId ? ()=>prepareAi(3) : undefined}
                        plan={tab.plan.result?.plan} error={tab.plan.error} cancelled={tab.plan.result?.cancelled ?? false}
                        running={tab.runningMode !== undefined && tab.runningMode !== "query"}
                        cancelling={tab.cancellation === "requested"} viewSwitch={viewSwitch} layoutAction={expandOutput} />
                    )}
                    {((tab.id === activeTab.id && (tab.view !== "plan" || !tab.plan)) || tab.query.result?.editTarget) && (
                      <GridContext.Provider value={{ id: tab.id, work: gridWork.current, report }}><QueryResults chart={tab.view==="chart"} progress={tab.progress} onRelated={relation=>{
                        const origin=databases.find(db=>querySessions.current.get(tab.id)?.get(db.key)===tab.query.scope && tab.query.scope);
                        if(origin) openRelation(origin,relation);
                      }} key={tab.query.result?.executionId ?? undefined} sessionId={tab.query.sessionId} scope={tab.query.scope} database={tab.query.database}
                        visible={tab.id === activeTab.id && (tab.view !== "plan" || !tab.plan)}
                        editDisabled={tab.activity !== null || !tab.query.scope || Boolean(disconnecting) ||
                          !Array.from(querySessions.current.get(tab.id)?.values() ?? []).some((session) => session === tab.query.scope) ||
                          tab.transactions?.get(tab.query.scope.tabId) !== "idle"}
                        result={tab.query.result} index={tab.resultIndex} error={tab.query.error}
                        running={tab.runningMode === "query"} cancelling={tab.cancellation === "requested"}
                        viewSwitch={viewSwitch} layoutAction={expandOutput}
                        emptyHint={expandedPane === "output" ? t("Return to split view to run a query.") : undefined}
                        columnWidths={tab.columnWidths?.get(tab.resultIndex)}
                        onColumnWidthsChange={(widths) => resizeResultColumns(tab.id, tab.resultIndex, widths)}
                        columnOrder={tab.columnOrders?.get(tab.resultIndex)}
                        onColumnOrderChange={(order) => updateTab(tab.id, (current) => ({
                          columnOrders: new Map(current.columnOrders).set(tab.resultIndex, order),
                        }))}
                        onResetColumnWidths={tab.columnWidths?.size ? () => updateTab(tab.id, { columnWidths: undefined }) : undefined}
                        onIndexChange={(index) => updateTab(tab.id, { resultIndex: index, view:"grid" })} /></GridContext.Provider>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <footer className="safety-status" hidden={comparing}>
            {selectedDatabase && <span title={connectionLabel(selectedDatabase)}>PG {selectedDatabase.info.version?.split(" ")[0]} · {selectedDatabase.info.schema ?? "—"} · {selectedDatabase.info.encoding}</span>}
            {!activeTab.dataView && <span>{t("Ln {0}, Col {1}",...(activeTab.cursor ?? [1,1]))}</span>}
            {result && <span>{result.elapsedMs} ms {statement && " · "+statement.rowCount+" "+(statement.rowCount===1?t("row"):t("rows"))}</span>}
            {(disconnected || selectedKey && !connected && !connecting) && <strong role="alert">{t("Disconnected")}</strong>}
            {(activeTransaction==="open" || activeTransaction==="aborted") && <strong>{transactionLabels[activeTransaction]}</strong>}
            {!!changes[activeTab.id] && <strong>{t("Pending: {0}",changes[activeTab.id])}</strong>}
            <span data-connection-color={environmentColor(policy)}>{environmentLabel(policy)} {policy.readOnly && t("Read-only")}</span>
            {selectedDatabase && <span title={idleTabs.map(titleOf).join(", ")}>{t("Query sessions: {0} · Idle: {1}", sessionCount, idleTabs.length)}{policy.maxSessions > 0 && " / " + policy.maxSessions}</span>}
            {isTauri() && !activeTab.dataView && <label><input type="checkbox" checked={privateTab(activeTab)} disabled={policy.private || !!activeTab.activity}
              onChange={e => updateTab(activeTab.id, { privateTab: e.target.checked,samples:undefined,aiTurn:undefined,aiPrivateThread:undefined })}/>{t("Private tab")}</label>}
            {isTauri() && <label><input type="checkbox" checked={encrypted} disabled={!!loadError} onChange={e => setEncrypted(e.target.checked)}/>{t("Encrypt workspace")}</label>}
            <div className="status-zoom" role="group" aria-label={t("Interface scale")}>
              <button type="button" className="icon-button" aria-label={t("Zoom out")} title={t("Zoom out")}
                disabled={scaleIndex === 0} onClick={() => zoom(-1)}><Minus size={14} /></button>
              <button type="button" className="icon-button zoom-value" title={t("Reset zoom")}
                aria-label={`${prefs.scale}% · ${t("Reset zoom")}`} onClick={() => zoom(0)}>{prefs.scale}%</button>
              <button type="button" className="icon-button" aria-label={t("Zoom in")} title={t("Zoom in")}
                disabled={scaleIndex === scales.length - 1} onClick={() => zoom(1)}><Plus size={14} /></button>
            </div>
          </footer>
        </main>
        {bulk && <BulkImport relation={bulk.relation} label={connectionLabel(bulk.database)}
          target={bulk.database.info.target} close={() => setBulk(undefined)}
          run={async (sql, execute) => {
            const {database} = bulk;
            if (disconnectingKey.current || databasesByKey.get(database.key)?.session !== database.session)
              throw new Error(t("Disconnected"));
            const id = workspace.nextId;
            pendingTabs.current.set(id, {databaseKey: database.key});
            setComparing(false);
            setWorkspace(current => ({activeId:id, nextId:id+1,
              tabs:[...current.tabs,newTab(id,tabConnection(database),undefined,sql)]}));
            try {
              const scope = await sessionForQuery(id, database);
              const summary = await execute(scope);
              updateTab(id, tab => ({transactions:new Map(tab.transactions).set(scope.tabId,"idle")}));
              return summary;
            } finally { pendingTabs.current.delete(id); }
          }} />}
        {aiOpen&&<AiPanel key={aiSession} scope={selectedDatabase?.session} revision={selectedDatabase?.catalogRevision}
          name={selectedDatabase?connectionLabel(selectedDatabase):""} connection={aiKey} profile={selectedDatabase?.profileId}
          memory={chats.current} session={aiSession} privateTab={privateTab(activeTab)} draft={draftAi} prepare={prepareAi}
          source={sameSource&&statement?.columns?{...statement,columns:statement.columns}:undefined}
          settings={()=>setTool("ai")} close={()=>{showAi(false);setDraftAi(undefined)}}
          open={openAiQuery}
          save={sql=>libraryDialog(entry(sql,"Saci AI",activeTab.connection))}/>}
        {checkingClose && <div className="closing-shield" />}
        {queryParameters.dialog}
        {dialog}
      </div>
      {menu?.tabId === activeTab.id && menu.kind === "tab" &&
        <ContextMenu label={t("Tab options")} point={menu.point} close={closeMenu} items={[
          ...tabActions, null,
          { label: t("Close tab"), icon: X, disabled: !!activeTab.activity || !!disconnecting, run: () => void closeTab(activeTab.id) },
          ...closeActions,
        ]} />}
      {menu?.tabId === activeTab.id && menu.kind === "editor" && editor &&
        <ContextMenu label={t("SQL editor")} point={menu.point} close={closeMenu} items={[
          { label: editor.state.selection.main.empty ? t("Run statement") : t("Run selection"), icon: Play,
            hint: "Ctrl+Enter", disabled: actionsDisabled, run: () => executeFromEditor("query") },
          { label: "EXPLAIN", icon: ListTree, disabled: actionsDisabled, run: () => executeFromEditor("explain") },
          null, ...editActions(editor, setObjectNotice), null,
          ...suggestions().slice(0,7).map((label,i)=>({label,icon:Sparkles,run:()=>prepareAi(i),disabled:!selectedDatabase||!isTauri()})),null,
          { label: t("Find and replace"), icon: Search, hint: "Ctrl+F", run: find },
          { label: t("Format SQL"), icon: AlignLeft, hint: "Shift+Alt+F", run: format },
          { label: t("Validate SQL"), icon: SquareCheck, disabled: !isTauri(), run: validate },
          { label: t("Command palette"), icon: CommandIcon, hint: "Ctrl+Shift+P", run: showCommand },
        ]} />}
      {tool==="palette" && <Commands key={tool} title={t("Command palette")} close={closeTool} items={commands}/>}
      {tool === "about" && <About close={closeTool} />}
      {tool==="tabs" && <Commands key={tool} title={t("Search tabs")} close={closeTool} items={workspace.tabs.map(tab=>({
        label:titleOf(tab),hint:tab.id===activeTab.id?"✓":"",run:()=>selectTab(tab.id,true)
      }))}/>}
      {tool==="sessions" && <Commands key={tool} title={t("Query sessions")} close={closeTool} items={workspace.tabs.flatMap(tab=>
        Array.from(querySessions.current.get(tab.id) ?? [],([key,session])=>({
          label:titleOf(tab)+" · "+(databasesByKey.get(key)?.info.target.database ?? key),
          hint:lost.has(session.connectionId)?t("Disconnected"):sleeping.current.has(session.tabId)?t("Released"):tab.activity==="running"?t("Query running"):transactionLabels[tab.transactions?.get(session.tabId) ?? "unknown"],
          run:()=>selectTab(tab.id,true)
        })))}/>}
      {tool==="import" && <Commands key={tool} title={t("Import profiles")} close={closeTool} items={imports.map(profile=>({
        label:profile.name+" · "+profile.target.database+" · "+connectionEndpoint(profile.target),
        run:()=>setConnectionManager({initialProfileId:"",initialName:profile.name,initialTarget:profile.target})
      }))}/>}
      {tool==="rename" && <Rename title={titleOf(activeTab)} close={closeTool} save={title=>updateTab(activeTab.id,{title})}/>}
      {(tool === "settings" || tool === "ai" || tool === "format") && <SettingsDialog
        close={closeTool} initial={tool === "settings" ? "general" : tool} commands={commands}
        aiConnection={activeConnectionLabel ? { key: aiKey, name: activeConnectionLabel } : undefined}
        mode={mode} changeMode={changeMode} changeLocale={value => setLocale(changeLanguage(value))}
        change={changePreferences} storageError={settingsError} encrypted={encrypted}
        changeEncrypted={loadError ? undefined : setEncrypted}
        profiles={() => { closeTool(); setConnectionManager({}); }}
        history={() => { closeTool(); setHistoryOpen(true); }}
        about={() => setTool("about")} />}
      {tool==="compare" && <Compare close={closeTool} scripts={[activeTab,...workspace.tabs.filter(tab=>tab!==activeTab)].filter(tab=>!tab.dataView).map(tab=>({title:titleOf(tab),sql:textOf(tab)}))}/>}
      {tool==="library" && <Library close={closeTool} items={library} edit={editing} connected={activeConnectionLabel ?? offlineLabel} profileName={id=>profilesById.get(id)?.name ?? t("Saved profile")}
        initial={entry(activeTab.dataView ? "" : textOf(activeTab),titleOf(activeTab),activeTab.connection)}
        open={openSaved} insert={editor?insert:undefined} change={items=>{setLibrary(items);storage.markDirty();}}/>}
      {connectionManager && (
        <ConnectionManager initialName={connectionManager.initialName} initialProfileId={connectionManager.initialProfileId} initialTarget={connectionManager.initialTarget}
          operation={connecting ? "connect" : disconnecting ? "disconnect" : null} library={profiles}
          profileStatuses={profileStatuses} activeDatabase={databaseName}
          onClose={() => setConnectionManager(null)} onConnection={connectDatabase} />
      )}
      {objectCatalog && <ObjectCatalog view={objectCatalog} onSelect={showObject} onClose={() => setObjectCatalog(undefined)}
        onOpen={(source, details) => {
          const database = databasesByKey.get(source.key);
          openCopy({
            initialSql: details.ddl, title: `DDL · ${details.schema}.${details.name}`,
            connection: database && tabConnection(database),
            privateTab: privateTab(activeTab) || database?.info.target.policy?.private,
          });
          setObjectCatalog(undefined);
        }} />}
      {historyOpen && <QueryHistory onPrune={()=>setWorkspace(w=>({...w,tabs:w.tabs.map(tab=>({...tab,samples:undefined}))}))} onFavorite={favorite} initialConnection={historyConnection} connectionKey={historyConnectionKey}
        onRestore={restoreHistoryEntry} onClose={() => setHistoryOpen(false)} />}
      <dialog className="analyze-dialog" ref={analyzeDialog} aria-labelledby="analyze-title" aria-describedby="analyze-description"
        onClose={() => { analyzeRequest.current = null; }}>
        <form method="dialog" onSubmit={(event) => {
          const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
          const request = analyzeRequest.current;
          if (submitter?.value === "analyze" && request) void execute(request.id, request, "analyze", request.database);
        }}>
          <h2 id="analyze-title">{t("Run EXPLAIN ANALYZE?")}</h2>
          <p id="analyze-description">{t("PostgreSQL will run the statement on")} <strong>{analyzeDatabase}</strong> {t("to measure performance. Any data changes made by the SQL will take effect.")}</p>
          <div className="dialog-actions">
            <button className="button button-secondary" type="submit" value="cancel">{t("Back")}</button>
            <button className="button button-primary" type="submit" value="analyze">{t("Run ANALYZE")}</button>
          </div>
        </form>
      </dialog>
    </div>
    </PreferencesContext.Provider>
  );
}
