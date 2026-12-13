import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import {
  Settings,
  Plus,
  History,
  Ellipsis,
  Download,
  Trash2,
  X,
  ArrowUp,
  ArrowUpRight,
  Sparkles,
  ShieldCheck,
  Database,
  Play,
  CheckCircle2,
  Paperclip,
  Square,
  LockKeyhole,
  RefreshCw,
} from "lucide-react";
import type { CatalogScope } from "../catalog";
import { catalog, full, metadata, needsReview, splitReply, type Table } from "./context";
import { defaults, l, updatePolicy, useSettings, type Policy, type Provider } from "./settings";
import { report, type Grid, type Turn } from "./Report";
import { Answer, ChatPane, SqlSnippet, Tools, Welcome } from "./ChatContent";
import "./ai.css";

export function suggestions() {
  return [
    l("Explain SQL", "Explicar SQL"),
    l("Fix SQL and explain the error", "Corrigir SQL e explicar o erro"),
    l("Optimize SQL and suggest indexes", "Otimizar SQL e sugerir índices"),
    l("Analyze execution plan", "Analisar plano de execução"),
    l("Comment SQL", "Comentar SQL"),
    l("Continue SQL", "Continuar SQL"),
    l("Question about selection", "Perguntar sobre a seleção"),
    l("Document tables", "Documentar tabelas"),
    l("Suggest joins", "Sugerir JOINs"),
  ];
}
export type AiExecution = { token: string; cancel: () => void };
export type AiOutcome = { grid?: Grid; error?: string; elapsedMs: number; cancelled?: boolean };
export type Conversations = { activeId: string; turns: Turn[] };
const conversationOf = (turn: Turn) => turn.conversationId ?? "legacy";
type Props = {
  scope?: CatalogScope;
  revision?: number;
  name: string;
  connection: string;
  privateTab: boolean;
  profile?: string;
  memory: Map<string, Conversations>;
  session: string;
  close: () => void;
  settings: () => void;
  open: (turn: Turn, run?: AiExecution) => ((outcome: AiOutcome) => void) | undefined;
  save: (sql: string) => void;
  draft?: { text: string; session: string };
  prepare: (index: number) => void;
  source?: Grid;
};
type Usage = { answer: string; input: number | null; output: number | null };
export function Panel(p: Props) {
  const settings = useSettings();
  const policy = settings.connections[p.connection] ?? defaults;
  const set = (patch: Partial<Policy>) => updatePolicy(p.connection, { ...policy, ...patch });
  const configured = settings.providers.find((x) => x.id === (policy.provider || settings.preferred));
  const provider = configured && {
    ...configured,
    model: policy.models?.[configured.id] || configured.model,
  };

  const cached = p.memory.get(p.session);
  const [all, replace] = useState<Turn[]>(() => cached?.turns ?? []);
  const [activeId, selectChat] = useState(() => cached?.activeId ?? crypto.randomUUID());
  const turns = useMemo(() => all.filter((t) => conversationOf(t) === activeId), [all, activeId]);
  const [menu, showMenu] = useState<"history" | "more" | "delete" | null>(null);
  const actions = useRef<HTMLDivElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const drafts = useRef(new Map<string, { question: string; tool: boolean; attachment?: Grid }>());

  const [tables, store] = useState<Table[]>([]);
  const [question, write] = useState("");
  const [toolDraft, setToolDraft] = useState(false);

  const [busy, wait] = useState(false);
  const [loadingCatalog, loading] = useState(false);
  const [error, fail] = useState("");

  const [attachment, attach] = useState<Grid>();
  const reviewOnly = !!attachment || toolDraft || needsReview(question);
  const [ready, loaded] = useState(
    !isTauri() || !policy.history || !p.profile || p.privateTab || p.memory.has(p.session),
  );
  const job = useRef<string | null>(null);
  const executing = useRef<string | null>(null);
  const revealResult = useRef(false);
  // A generation may finish after tabs have been edited, moved or closed.
  const open = useRef(p.open);
  useLayoutEffect(() => {
    open.current = p.open;
  }, [p.open]);
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = input.current;
    if (!field || window.CSS?.supports("field-sizing", "content")) return;
    field.style.height = "auto";
    field.style.height = field.scrollHeight + "px";
  }, [question]);
  const thread = useRef<HTMLDivElement>(null);
  const scope = p.scope;
  const context = useMemo(() => (scope ? metadata(scope) : null), [scope, p.revision]);
  const inSchema = tables.filter((t) => !policy.schema || t.schema === policy.schema);
  const allowed = inSchema.filter((t) => !policy.tables?.length || policy.tables.includes(full(t)));
  const active = settings.enabled && isTauri() && !!scope && policy.access !== "off";
  const remember = isTauri() && policy.history && !!p.profile && !p.privateTab;
  const mention = question.match(/@([^\s@]*)$/)?.[1];
  const previous = turns.filter((t) => t.grid).at(-1)?.grid;
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const cloudDialog = useRef<HTMLDialogElement>(null);
  const [pendingProvider, selectPending] = useState("");
  const isExternal = (source?: Provider) =>
    !!source && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(source.url);
  const restricted = policy.access === "local" && isExternal(configured);
  function requestCloud(id: string) {
    selectPending(id);
    cloudDialog.current?.showModal();
  }
  function selectProvider(id: string) {
    const next = settings.providers.find((x) => x.id === (id || settings.preferred));
    if (policy.access === "local" && isExternal(next)) requestCloud(id);
    else set({ provider: id });
  }
  function cancel() {
    if (job.current) {
      const id = job.current;
      patch(executing.current ?? id, { error: l("Cancelled", "Cancelado") });
      executing.current = null;
      void invoke("ai_cancel", { id }).catch((e) => fail(String(e)));
    }
    job.current = null;
    wait(false);
  }
  useLayoutEffect(
    () => () => {
      if (job.current) void invoke("ai_cancel", { id: job.current }).catch(() => {});
      job.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!active) cancel();
    let ignore = false;
    store([]);
    loading(!!scope && active && policy.metadata);
    if (scope && active && policy.metadata)
      catalog(scope)
        .then(
          (data) => {
            if (!ignore) store(data);
          },
          (e) => {
            if (!ignore) fail(String(e));
          },
        )
        .finally(() => {
          if (!ignore) loading(false);
        });
    return () => {
      ignore = true;
    };
  }, [scope, p.revision, active, policy.metadata]);
  useEffect(() => {
    if (!ready && remember) {
      let ignore = false;
      invoke<string>("ai_history", { id: p.profile })
        .then((raw) => {
          if (ignore) return;
          const saved = raw ? JSON.parse(raw) : [];
          if (saved.connection === p.connection && saved.turns?.length) {
            replace(saved.turns);
            selectChat(saved.activeId ?? conversationOf(saved.turns.at(-1)));
          }
          loaded(true);
        })
        .catch((e) => {
          if (!ignore) fail(String(e));
        });
      return () => {
        ignore = true;
      };
    }
  }, [ready, remember, p.profile, p.connection]);
  useEffect(() => {
    if (!ready || busy || !scope) return;
    p.memory.set(p.session, { activeId, turns: all });
    if (remember) {
      const history = all
        .filter((t) => !t.shared)
        .slice(-50)
        .map(({ grid, elapsedMs, ...t }) => t);
      void invoke("ai_history", {
        id: p.profile,
        save: history.length ? JSON.stringify({ connection: p.connection, activeId, turns: history }) : "",
      }).catch((e) => fail(String(e)));
    }
  }, [all, activeId, busy, ready, remember, p.profile]);
  useEffect(() => {
    if (p.draft?.session === p.session) {
      attach(undefined);
      write(p.draft.text);
      setToolDraft(true);
      showMenu(null);
      input.current?.focus();
    }
  }, [p.draft]);
  useEffect(() => {
    if (thread.current && busy) thread.current.scrollTop = thread.current.scrollHeight;
    if (!busy && revealResult.current) {
      revealResult.current = false;
      if (window.innerWidth < 980) p.close();
      else if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
    }
  }, [turns, busy]);
  function patch(id: string, data: Partial<Turn>) {
    replace((old) => old.map((t) => (t.id === id ? { ...t, ...data } : t)));
  }
  async function execute(turn: Turn) {
    const { id, sql } = turn;
    if (!active || !scope) return;
    const token = crypto.randomUUID();
    const finish = open.current(turn, { token, cancel });
    if (!finish) return;
    const start = performance.now();
    job.current = token;
    executing.current = id;
    wait(true);
    patch(id, { error: undefined, grid: undefined, elapsedMs: undefined });
    let output: Partial<AiOutcome> = {};
    try {
      const grid = await invoke<Grid>("ai_query", {
        id: token,
        request: {
          scope,
          sql,
          rows: settings.rows,
          seconds: settings.seconds,
          record: !!policy.record && !p.privateTab,
        },
      });
      output = { grid };
    } catch (e) {
      output = { error: String(e) };
    } finally {
      const elapsedMs = Math.round(performance.now() - start);
      if (job.current !== token) finish({ cancelled: true, elapsedMs });
      else {
        finish({ ...output, elapsedMs });
        revealResult.current = !!output.grid;
        patch(id, { ...output, elapsedMs });
        job.current = null;
        executing.current = null;
        wait(false);
      }
    }
  }
  async function send() {
    if (!active || !provider || !context || busy || loadingCatalog || !question.trim() || restricted || !ready)
      return;
    const id = crypto.randomUUID();
    job.current = id;
    wait(true);
    fail("");
    showMenu(null);
    const promptText = question.trim();
    const fingerprint = JSON.stringify([
      provider.id,
      provider.model,
      policy.metadata,
      policy.schema,
      policy.tables,
    ]);
    const turn: Turn = {
      conversationId: activeId,
      context: fingerprint,
      question: promptText,
      id,
      at: Date.now(),
      answer: "",
      model: provider.name + " · " + provider.model,
      sql: "",
      shared: !!attachment,
    };
    replace((old) => [...old.slice(-49), turn]);
    write("");
    setToolDraft(false);
    attach(undefined);
    try {
      const history = turns
        .filter((t) => !t.shared && t.context === fingerprint && !t.error)
        .slice(-6)
        .map(({ question, answer, sql }) => ({ question, answer: answer.slice(0, 2500), sql }));
      const schema = policy.metadata
        ? await context(allowed, promptText + " " + history.map((t) => t.sql).join(" "))
        : undefined;
      if (job.current !== id) return;
      let answer = "";
      const channel = new Channel<string>();
      channel.onmessage = (chunk) => {
        if (job.current === id) {
          answer += chunk;
          patch(id, { answer });
        }
      };
      const prompt = JSON.stringify({
        reviewOnly,
        rules: policy.rules,
        schema,
        history,
        sample: attachment
          ? {
              columns: attachment.columns,
              rows: attachment.rows.slice(0, 50),
              limited: attachment.truncated || attachment.rows.length > 50,
            }
          : undefined,
        question: promptText,
      });
      const usage = await invoke<Usage>("ai_chat", {
        id,
        provider,
        channel,
        prompt,
        localOnly: policy.access === "local",
      });
      if (job.current !== id) return;
      const { dataRequest, followUp, ...reply } = splitReply(usage.answer);
      const previousQuery = turns
        .filter((t) => t.sql && t.context === fingerprint && !t.shared && !t.error)
        .at(-1);
      const refinement =
        followUp ||
        (dataRequest &&
          /^(e (por|se|s[oó]|apenas|agora por)|apenas|somente|agrupe|ordene|filtre|group by|sort by|only|and by)\b/i.test(
            promptText,
          ));
      const completed: Turn = {
        ...turn,
        parentId: refinement ? previousQuery?.id : undefined,
        ...reply,
        tokens:
          usage.input != null || usage.output != null
            ? (usage.input ?? "—") + " ↑ " + (usage.output ?? "—") + " ↓"
            : undefined,
      };
      patch(id, completed);
      if (reply.sql && dataRequest && policy.auto && !reviewOnly) await execute(completed);
    } catch (e) {
      if (job.current === id) patch(id, { error: String(e) });
    } finally {
      if (job.current === id) {
        job.current = null;
        wait(false);
      }
    }
  }

  const canChat = isTauri() && settings.enabled && settings.providers.length > 0 && !!scope;
  const recent = new Map<string, Turn>();
  if (menu === "history") {
    for (const turn of all) {
      const id = conversationOf(turn);
      const first = recent.get(id) ?? turn;
      recent.delete(id);
      recent.set(id, first);
    }
  }
  function switchChat(id: string, remove = false) {
    if (remove) {
      replace((old) => old.filter((t) => conversationOf(t) !== activeId));
      drafts.current.delete(activeId);
    } else if (turns.length) {
      drafts.current.set(activeId, { question, tool: toolDraft, attachment });
    }
    const draft = drafts.current.get(id);
    selectChat(id);
    write(draft?.question ?? "");
    setToolDraft(draft?.tool ?? false);
    attach(draft?.attachment);
    fail("");
    showMenu(null);
    input.current?.focus();
  }
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = turns.length ? thread.current.scrollHeight : 0;
  }, [activeId]);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: Event) => {
      if (!actions.current?.contains(event.target as Node)) showMenu(null);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [menu]);
  return (
    <ChatPane>
      <aside id="saci-ai" className="ai-panel" aria-label="Saci AI">
        <header className="ai-row">
          <strong>
            <Sparkles size={18} /> Saci AI
          </strong>
          {canChat ? (
            <div
              className="ai-conversations"
              ref={actions}
              onKeyDown={(event) => {
                if (menu && event.key === "Escape") {
                  event.stopPropagation();
                  (menu === "history" ? historyButton : moreButton).current?.focus();
                  showMenu(null);
                }
              }}
            >
              <button
                disabled={busy || !ready || !turns.length}
                title={l("New conversation", "Nova conversa")}
                aria-label={l("New conversation", "Nova conversa")}
                onClick={() => switchChat(crypto.randomUUID())}
              >
                <Plus size={16} />
              </button>
              <button
                ref={historyButton}
                disabled={busy || !ready}
                aria-expanded={menu === "history"}
                title={l("Recent conversations", "Conversas recentes")}
                aria-label={l("Recent conversations", "Conversas recentes")}
                onClick={() => showMenu(menu === "history" ? null : "history")}
              >
                <History size={16} />
              </button>
              <button
                ref={moreButton}
                disabled={busy}
                aria-expanded={menu === "more" || menu === "delete"}
                title={l("More options", "Mais opções")}
                aria-label={l("More options", "Mais opções")}
                onClick={() => showMenu(menu === "more" || menu === "delete" ? null : "more")}
              >
                <Ellipsis size={16} />
              </button>
              {menu && (
                <div className="ai-chat-menu">
                  {menu === "history" ? (
                    <>
                      <strong>{l("Recent conversations", "Conversas recentes")}</strong>
                      {!recent.size && <small>{l("No conversations yet.", "Nenhuma conversa ainda.")}</small>}
                      {[...recent].reverse().map(([id, first]) => (
                        <button
                          key={id}
                          aria-current={id === activeId ? "true" : undefined}
                          title={first.question}
                          onClick={() => switchChat(id)}
                        >
                          <span>{first.question}</span>
                          <small>{new Date(first.at).toLocaleString()}</small>
                        </button>
                      ))}
                      <small>
                        {remember
                          ? l(
                              "Encrypted history · last 50 turns",
                              "Histórico criptografado · últimas 50 interações",
                            )
                          : l("This session only · last 50 turns", "Só nesta sessão · últimas 50 interações")}
                      </small>
                    </>
                  ) : menu === "delete" ? (
                    <>
                      <strong>{l("Delete this conversation?", "Excluir esta conversa?")}</strong>
                      <button onClick={() => showMenu("more")}>{l("Cancel", "Cancelar")}</button>
                      <button onClick={() => switchChat(crypto.randomUUID(), true)}>
                        <Trash2 size={14} />
                        {l("Confirm deletion", "Confirmar exclusão")}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        disabled={!turns.length}
                        onClick={() => {
                          showMenu(null);
                          void invoke("ai_export", { content: report(turns) }).catch((e) => fail(String(e)));
                        }}
                      >
                        <Download size={14} />
                        {l("Export report", "Exportar relatório")}
                      </button>
                      <button disabled={!turns.length} onClick={() => showMenu("delete")}>
                        <Trash2 size={14} />
                        {l("Delete conversation", "Excluir conversa")}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          ) : (
            <button aria-label={l("AI settings", "Configurar IA")} onClick={p.settings}>
              <Settings size={16} />
            </button>
          )}
          <button aria-label={l("Close AI", "Fechar IA")} onClick={p.close}>
            <X size={16} />
          </button>
        </header>
        {!isTauri() ? (
          <p>{l("Available in the desktop app.", "Disponível no aplicativo desktop.")}</p>
        ) : !settings.enabled || !settings.providers.length ? (
          <button className="button button-primary" onClick={p.settings}>
            {l("Set up Saci AI", "Configurar Saci AI")}
          </button>
        ) : !scope ? (
          <p>{l("Connect a database to get started.", "Conecte um banco para começar.")}</p>
        ) : (
          <>
            <div className="ai-connection">
              <Database size={15} />
              <span title={p.name}>{p.name}</span>
              <button
                aria-controls="ai-privacy"
                aria-expanded={privacyOpen}
                title={l("Context & privacy", "Contexto e privacidade")}
                aria-label={l("Context & privacy", "Contexto e privacidade")}
                onClick={() => setPrivacyOpen(!privacyOpen)}
              >
                <ShieldCheck size={16} />
              </button>
              <button
                disabled={busy}
                aria-label={l("AI settings", "Configurar IA")}
                title={l("AI settings", "Configurar IA")}
                onClick={p.settings}
              >
                <Settings size={16} />
              </button>
            </div>
            <div className="ai-privacy" id="ai-privacy" hidden={!privacyOpen}>
              <fieldset disabled={busy}>
                <label className="ai-access">
                  {l("Access", "Acesso")}
                  <select
                    value={policy.access}
                    onChange={(e) => {
                      const access = e.target.value as Policy["access"];
                      if (access === "any") requestCloud(policy.provider);
                      else set({ access });
                    }}
                  >
                    <option value="off">{l("Disabled", "Desativado")}</option>
                    <option value="local">{l("Local only", "Somente local")}</option>
                    <option value="any">{l("Allow cloud", "Permitir nuvem")}</option>
                  </select>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={policy.metadata}
                    onChange={(e) => set({ metadata: e.target.checked })}
                  />
                  {l("Share relevant metadata", "Enviar metadados relevantes")}
                </label>
                <select
                  value={policy.schema}
                  aria-label="Schema"
                  onChange={(e) => set({ schema: e.target.value, tables: [] })}
                >
                  <option value="">{l("All user schemas", "Todos os schemas de usuário")}</option>
                  {[...new Set(tables.map((t) => t.schema))].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                {policy.metadata && inSchema.length > 0 && (
                  <label>
                    {l("Tables · empty selects automatically", "Tabelas · vazio seleciona automaticamente")}
                    <select
                      multiple
                      size={Math.min(5, inSchema.length + 1)}
                      value={policy.tables ?? []}
                      onChange={(e) => set({ tables: Array.from(e.target.selectedOptions, (o) => o.value) })}
                    >
                      {inSchema.map((t) => (
                        <option key={t.oid} value={full(t)}>
                          {full(t)}
                        </option>
                      ))}
                    </select>
                    {!!policy.tables?.length && (
                      <button onClick={() => set({ tables: [] })}>{l("Reset selection", "Limpar seleção")}</button>
                    )}
                  </label>
                )}
                <label>
                  {l("Business rules · saved locally", "Regras de negócio · salvas localmente")}
                  <textarea value={policy.rules} onChange={(e) => set({ rules: e.target.value })} />
                </label>

                {!p.privateTab && (
                  <label>
                    <input
                      type="checkbox"
                      checked={!!policy.record}
                      onChange={(e) => set({ record: e.target.checked })}
                    />
                    {l(
                      "Log executed SQL in plain text query history",
                      "Registrar SQL executado no histórico em texto simples",
                    )}
                  </label>
                )}
                {p.profile && !p.privateTab && (
                  <label>
                    <input
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => {
                        const history = e.target.checked;
                        if (!history) {
                          loaded(true);
                          void invoke("ai_history", { id: p.profile, save: "" }).catch((e) => fail(String(e)));
                        }
                        set({ history });
                      }}
                    />
                    {l(
                      "Encrypted history · last 50 turns. Uncheck to erase.",
                      "Histórico criptografado · últimas 50 perguntas. Desmarque para apagar.",
                    )}
                  </label>
                )}
                <small>
                  {l(
                    "Questions, rules, selected metadata and recent messages go to the provider. Results require attachment.",
                    "Perguntas, regras, metadados selecionados e mensagens recentes vão para o provedor. Resultados exigem anexo.",
                  )}
                </small>
              </fieldset>
            </div>
            <dialog
              ref={cloudDialog}
              className="analyze-dialog"
              aria-labelledby="cloud-title"
              aria-describedby="cloud-description"
            >
              <h2 id="cloud-title">{l("Allow cloud AI?", "Permitir o uso de IA na nuvem?")}</h2>
              <p id="cloud-description">
                <strong>{p.name}</strong> ·{" "}
                {l(
                  "External providers can receive your questions, recent messages, business rules and selected metadata. Results are shared only when attached. This applies to all cloud providers on this connection.",
                  "Provedores externos podem receber perguntas, mensagens recentes, regras de negócio e metadados selecionados. Resultados só são enviados quando anexados. A permissão vale para todos os provedores externos desta conexão.",
                )}
              </p>
              <div className="dialog-actions">
                <button className="button button-secondary" onClick={() => cloudDialog.current?.close()}>
                  {l("Cancel", "Cancelar")}
                </button>
                <button
                  className="button button-primary"
                  onClick={() => {
                    cloudDialog.current?.close();
                    set({ access: "any", provider: pendingProvider });
                  }}
                >
                  {l("Allow for this connection", "Permitir nesta conexão")}
                </button>
              </div>
            </dialog>
            {restricted && (
              <div className="ai-row">
                <small>
                  {l(
                    "Select a local provider or allow cloud access.",
                    "Escolha um provedor local ou permita a nuvem.",
                  )}
                </small>
                <button disabled={busy} onClick={() => requestCloud(policy.provider)}>
                  {l("Allow cloud", "Permitir nuvem")}
                </button>
              </div>
            )}
            {policy.access === "off" && (
              <small>{l("AI disabled in Context & privacy.", "IA desativada em Contexto e privacidade.")}</small>
            )}
            {error && <p role="alert">{error}</p>}
            <div ref={thread} className="ai-thread">
              {!turns.length && (
                <Welcome
                  choose={(q) => {
                    setToolDraft(false);
                    write(q);
                    input.current?.focus();
                  }}
                />
              )}
              {turns.map((t) => (
                <article key={t.id}>
                  <div className="ai-question">{t.question}</div>
                  <div className="ai-byline">
                    <Sparkles size={15} />
                    <strong>Saci AI</strong>
                    <small title={t.model}>{modelLabel(t.model)}</small>
                    <small title={t.tokens}>
                      {new Date(t.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </small>
                  </div>
                  <Answer text={t.answer} />
                  {t.sql && (
                    <>
                      <SqlSnippet sql={t.sql} fail={fail} />
                      {t.grid && (
                        <div className="ai-summary" role="status">
                          <strong>
                            <CheckCircle2 size={14} />
                            {t.title || l("Query complete", "Consulta concluída")}
                          </strong>
                          {t.grid.rows.length === 1 && t.grid.columns.length === 1 && !t.grid.truncated && (
                            <span>
                              {t.grid.columns[0].replaceAll("_", " ")} · <b>{t.grid.rows[0][0] ?? "NULL"}</b>
                            </span>
                          )}
                          <small>
                            {t.grid.rows.length}
                            {t.grid.truncated ? "+" : ""}{" "}
                            {t.grid.rows.length === 1 ? l("row", "linha") : l("rows", "linhas")} · {t.elapsedMs} ms
                          </small>
                        </div>
                      )}
                      <div className="ai-row">
                        <button disabled={busy || !active} onClick={() => execute(t)}>
                          <Play size={13} />
                          {t.grid ? l("Run again", "Executar novamente") : l("Run", "Executar")}
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => {
                            p.open(t);
                            if (window.innerWidth < 980) p.close();
                          }}
                        >
                          <ArrowUpRight size={14} />
                          {t.grid ? l("View query", "Ver consulta") : l("Open in editor", "Abrir no editor")}
                        </button>
                        <details className="ai-sql">
                          <summary>{l("SQL actions", "Ações de SQL")}</summary>
                          <div className="ai-row">
                            <button onClick={() => p.save(t.sql)}>{l("Library", "Biblioteca")}</button>
                            <button
                              onClick={() => {
                                write(suggestions()[0] + "\n" + t.sql);
                                setToolDraft(true);
                              }}
                            >
                              {l("Explain", "Explicar")}
                            </button>
                          </div>
                        </details>
                      </div>
                    </>
                  )}
                  {t.error && <p role="alert">{t.error}</p>}
                  {t.error && t.sql && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        setToolDraft(true);
                        attach(undefined);
                        write([suggestions()[1], t.sql, t.error].join("\n"));
                        input.current?.focus();
                      }}
                    >
                      {l("Review error with AI", "Revisar erro com IA")}
                    </button>
                  )}
                  {t.grid && (
                    <div className="ai-row">
                      <button
                        onClick={() => {
                          attach(t.grid);
                          write(
                            l(
                              "Analyze these results and identify trends",
                              "Analise os resultados e identifique tendências",
                            ),
                          );
                          input.current?.focus();
                        }}
                      >
                        <Paperclip size={13} />
                        {l("Attach for analysis", "Anexar para análise")}
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
            <div className="ai-compose">
              <div className="ai-composer-box">
                {attachment && (
                  <button onClick={() => attach(undefined)}>
                    {l("Sending up to 50 rows", "Enviando até 50 linhas")} ×
                  </button>
                )}
                {mention !== undefined && (
                  <div className="ai-row">
                    {allowed
                      .filter((t) => full(t).toLowerCase().includes(mention.toLowerCase()))
                      .slice(0, 6)
                      .map((t) => (
                        <button
                          key={t.oid}
                          onClick={() => {
                            write(question.slice(0, question.length - mention.length) + full(t) + " ");
                            input.current?.focus();
                          }}
                        >
                          {full(t)}
                        </button>
                      ))}
                  </div>
                )}
                <textarea
                  ref={input}
                  rows={2}
                  aria-label={l("Message Saci AI", "Mensagem para o Saci AI")}
                  value={question}
                  placeholder={l("Ask Saci… @table", "Pergunte ao Saci… @tabela")}
                  onChange={(e) => {
                    write(e.target.value);
                    if (!e.target.value.trim()) setToolDraft(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void send();
                    }
                  }}
                />
                <div className="ai-compose-actions">
                  <Tools
                    disabled={busy}
                    items={[
                      ...(p.source
                        ? [
                            {
                              text: l("Attach editor results", "Anexar resultados do editor"),
                              run: () => {
                                attach(p.source);
                                input.current?.focus();
                              },
                            },
                          ]
                        : []),
                      ...(previous
                        ? [
                            {
                              text: l("Attach last result", "Anexar último resultado"),
                              run: () => {
                                attach(previous);
                                input.current?.focus();
                              },
                            },
                          ]
                        : []),
                      ...suggestions().map((text, i) => ({ text, run: () => p.prepare(i) })),
                    ]}
                  />
                  <label className="ai-auto">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={policy.auto}
                      disabled={busy || !active}
                      onChange={(e) => set({ auto: e.target.checked })}
                    />
                    {l("Auto-run", "Execução automática")}
                  </label>

                  {busy ? (
                    <button
                      className="button button-primary ai-send"
                      aria-label={l("Cancel", "Cancelar")}
                      title={l("Cancel", "Cancelar")}
                      onClick={cancel}
                    >
                      <Square size={14} />
                    </button>
                  ) : (
                    <button
                      className="button button-primary ai-send"
                      aria-label={l("Send", "Enviar")}
                      title={l("Send", "Enviar")}
                      disabled={
                        !active || !provider || !!restricted || !ready || loadingCatalog || !question.trim()
                      }
                      onClick={send}
                    >
                      <ArrowUp size={19} />
                    </button>
                  )}
                </div>
              </div>
              <div className="ai-models">
                <select
                  disabled={busy}
                  aria-label={l("Provider", "Provedor")}
                  title={
                    policy.provider
                      ? configured?.name
                      : l("Default provider", "Provedor padrão") + " · " + configured?.name
                  }
                  value={policy.provider}
                  onChange={(e) => selectProvider(e.target.value)}
                >
                  <option value="">★ {settings.providers.find((x) => x.id === settings.preferred)?.name}</option>
                  {(settings.providers.length > 1 || policy.provider ? settings.providers : []).map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
                {configured && provider && (
                  <ModelPicker
                    key={configured.id}
                    source={configured}
                    active={active && !restricted}
                    busy={busy}
                    value={provider.model}
                    choose={(model) => {
                      const models = { ...policy.models };
                      if (model === configured.model) delete models[configured.id];
                      else models[configured.id] = model;
                      set({ models });
                    }}
                  />
                )}
              </div>
              {policy.auto && !busy && question.trim() && (
                <small>
                  {reviewOnly
                    ? l("This message will not run SQL.", "Esta mensagem não executará SQL.")
                    : l(
                        "Only requests for data run automatically.",
                        "Só pedidos de dados executam consultas automaticamente.",
                      )}
                </small>
              )}
              {busy && (
                <span className="ai-working" role="status">
                  {executing.current ? l("Running query…", "Executando consulta…") : l("Generating…", "Gerando…")}
                </span>
              )}
              <small className="ai-safety">
                <LockKeyhole size={12} />
                {l("Read only", "Somente leitura")} · {settings.rows} {l("rows", "linhas")} · {settings.seconds}s
              </small>
            </div>
          </>
        )}
      </aside>
    </ChatPane>
  );
}

function modelLabel(id: string) {
  return id
    .replace(/(^| · )models\//, "$1")
    .replace(
      /(^| · )gemini-([0-9.]+)-(flash|pro)(?=-|$)/i,
      (_, prefix, version, name) => prefix + "Gemini " + version + " " + name[0].toUpperCase() + name.slice(1),
    );
}

function ModelPicker({
  source,
  active,
  busy,
  value,
  choose,
}: {
  source: Provider;
  active: boolean;
  busy: boolean;
  value: string;
  choose: (model: string) => void;
}) {
  const [models, list] = useState<string[]>([]);
  const [revision, refresh] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("ready");
  useEffect(() => {
    if (!active) return;
    let ignore = false;
    setStatus("loading");
    invoke<string[]>("ai_models", { provider: source, key: null })
      .then((ids) => {
        if (ignore) return;
        list(ids);
        setStatus(ids.length ? "ready" : "failed");
      })
      .catch(() => {
        if (!ignore) setStatus("failed");
      });
    return () => {
      ignore = true;
    };
  }, [source, active, revision]);
  const loading = active && status === "loading";
  const label = loading ? l("Loading models…", "Carregando modelos…") : l("Refresh models", "Atualizar modelos");
  return (
    <>
      <select
        aria-label={l("Model", "Modelo")}
        title={value}
        value={value}
        disabled={busy || !active}
        onChange={(e) => choose(e.target.value)}
      >
        {[...new Set([source.model, ...models, value])].map((id) => (
          <option key={id} value={id}>
            {modelLabel(id)}
          </option>
        ))}
      </select>
      <button
        type="button"
        title={label}
        aria-label={label}
        disabled={!active || busy || loading}
        onClick={() => refresh((n) => n + 1)}
      >
        <RefreshCw size={14} />
      </button>
      {active && status === "failed" && (
        <small role="status">
          {l(
            "Model list unavailable. You can still use the selected model.",
            "Lista indisponível. Você ainda pode usar o modelo selecionado.",
          )}
        </small>
      )}
    </>
  );
}
