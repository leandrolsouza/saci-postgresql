import { useState, useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { language } from "../i18n";

export const l = (en: string, pt: string) => (language() === "en" ? en : pt);
const bedrockUrl = (region: string) => "https://bedrock-runtime." + region + ".amazonaws.com";
const bedrockRegions = [
  "us-east-1",
  "us-east-2",
  "us-west-2",
  "sa-east-1",
  "eu-central-1",
  "eu-west-1",
  "eu-west-2",
  "ap-southeast-1",
  "ap-northeast-1",
];
export const urls = {
  "Amazon Bedrock": bedrockUrl("us-east-1"),
  Ollama: "http://127.0.0.1:11434/v1",
  "LM Studio": "http://127.0.0.1:1234/v1",
  OpenAI: "https://api.openai.com/v1",
  Gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  Claude: "https://api.anthropic.com/v1",
  Grok: "https://api.x.ai/v1",
  OpenRouter: "https://openrouter.ai/api/v1",
  "OpenAI compatible": "",
};
type Kind = keyof typeof urls;
export type Provider = { id: string; name: string; kind: Kind; url: string; model: string };
export type AiConnection = { key: string; name: string };

export function isExternalProvider(provider?: Provider) {
  return !!provider && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(provider.url.trim());
}

export function cloudDisclosure() {
  return l(
    "External providers can receive your questions, recent messages, business rules and selected metadata. Results are shared only when attached. This applies to all cloud providers on this connection.",
    "Provedores externos podem receber perguntas, mensagens recentes, regras de negócio e metadados selecionados. Resultados só são enviados quando anexados. A permissão vale para todos os provedores externos desta conexão.",
  );
}

export type Policy = {
  access: "off" | "local" | "any";
  rules: string;
  schema: string;
  tables?: string[];
  metadata: boolean;
  history: boolean;
  record?: boolean;
  auto: boolean;
  provider: string;
  models?: Record<string, string>;
};
export const defaults: Policy = {
  access: "local",
  rules: "",
  schema: "",
  metadata: true,
  history: false,
  auto: false,
  provider: "",
};
type Settings = {
  enabled: boolean;
  providers: Provider[];
  preferred: string;
  rows: number;
  seconds: number;
  connections: Record<string, Policy>;
};
const storage = "saci.ai.v1";
const initial: Settings = {
  enabled: false,
  providers: [],
  preferred: "",
  rows: 500,
  seconds: 30,
  connections: {},
};
function load(): Settings {
  try {
    const saved: Settings = { ...initial, ...JSON.parse(localStorage.getItem(storage) ?? "{}") };
    for (const [key, value] of Object.entries(saved.connections)) {
      const { mode, ...policy } = value as Policy & { mode?: string };
      // Preserve effective auto-run consent from the previous three-mode UI.
      saved.connections[key] = { ...policy, auto: policy.auto && (!mode || mode === "query") };
    }
    return saved;
  } catch {
    return initial;
  }
}
let current = load();
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const useSettings = () => useSyncExternalStore(subscribe, () => current);
export function change(patch: Partial<Settings>) {
  const next = { ...current, ...patch };
  localStorage.setItem(storage, JSON.stringify(next));
  current = next;
  listeners.forEach((fn) => fn());
}
export function updatePolicy(key: string, policy: Policy) {
  change({ connections: { ...current.connections, [key]: policy } });
}
function create(kind: Kind = "Ollama"): Provider {
  return { id: crypto.randomUUID(), name: kind, kind, url: urls[kind], model: "" };
}
export function AiSettings({ connection }: { connection?: AiConnection }) {
  const s = useSettings();
  const [draft, set] = useState(() => s.providers.find((p) => p.id === s.preferred) ?? create());
  const existing = s.providers.find((p) => p.id === draft.id);
  const bedrock = draft.kind === "Amazon Bedrock";
  const region = bedrock ? draft.url.slice("https://bedrock-runtime.".length, -".amazonaws.com".length) : "";
  const [key, secret] = useState("");
  const [models, list] = useState<string[]>([]);
  const [message, note] = useState("");
  const [busy, wait] = useState(false);
  const [removing, confirm] = useState(false);
  const [cloudConnection, allowCloud] = useState<string>();
  const external = !!draft.url.trim() && isExternalProvider(draft);
  const connectionPolicy = connection ? s.connections[connection.key] : undefined;
  const cloudAlreadyEnabled = connectionPolicy?.access === "any"
    && (connectionPolicy.provider || s.preferred) === draft.id;
  const allowOnSave = external && connection && cloudConnection === connection.key && !cloudAlreadyEnabled;
  function select(p: Provider) {
    confirm(false);
    set(p);
    allowCloud(undefined);
    secret("");
    list([]);
    note("");
  }
  async function action(type: "save" | "test" | "remove") {
    wait(true);
    note("");
    confirm(false);
    try {
      const provider = { ...draft, url: draft.url.trim(), name: draft.name.trim(), model: draft.model.trim() };
      if (type !== "remove") {
        if (bedrock) {
          if (!/^[a-z]{2}(-[a-z]+)+-\d+$/.test(region) || provider.url !== bedrockUrl(region))
            throw Error(l("Enter a valid AWS region.", "Informe uma região AWS válida."));
          if (!existing && !key.trim())
            throw Error(l("Enter a Bedrock API key.", "Informe a chave de API do Bedrock."));
        }
        const u = new URL(provider.url);
        if (
          u.username ||
          u.password ||
          u.search ||
          u.hash ||
          !(
            u.protocol === "https:" ||
            (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
          )
        )
          throw Error(
            l("Use HTTPS or loopback without credentials.", "Use HTTPS ou endereço local sem credenciais."),
          );
      }
      if (type === "test") {
        const ids = await invoke<string[]>("ai_models", { provider, key: key.trim() || null });
        list(ids);
        note(l("Connected · Models", "Conectado · Modelos") + " " + ids.length);
        if (!provider.model && ids.length) set({ ...provider, model: ids[0] });
        return;
      }
      if (type === "remove") {
        const remaining = s.providers.filter((p) => p.id !== provider.id);
        await invoke("ai_key", { provider, key: "" });
        change({
          providers: remaining,
          connections: Object.fromEntries(
            Object.entries(s.connections).map(([id, p]) => [
              id,
              p.provider === provider.id ? { ...p, provider: "", access: "off" } : p,
            ]),
          ),
          preferred: s.preferred === provider.id ? (remaining[0]?.id ?? "") : s.preferred,
          enabled: s.enabled && !!remaining.length,
        });
        select(remaining[0] ?? create());
      } else {
        if (!provider.model || !provider.name) throw Error(l("Enter a name and model.", "Informe nome e modelo."));
        if (bedrock && /(?:^|[/.])amazon\.nova(?:-\d+)*-sonic(?:$|[-:])/.test(provider.model)) {
          throw Error(l(
            "Nova Sonic uses bidirectional audio. Choose a text model compatible with Converse.",
            "O Nova Sonic usa áudio bidirecional. Escolha um modelo de texto compatível com a API Converse.",
          ));
        }
        if (key.trim()) await invoke("ai_key", { provider, key: key.trim() });
        const { connections, providers, preferred, enabled } = current;
        const authorized = allowOnSave ? connection : undefined;
        change({
          providers: [...providers.filter((p) => p.id !== provider.id), provider],
          preferred: preferred || provider.id,
          enabled: providers.length ? enabled : true,
          ...(authorized && {
            connections: {
              ...connections,
              [authorized.key]: { ...(connections[authorized.key] ?? defaults), access: "any", provider: provider.id },
            },
          }),
        });
        set(provider);
        allowCloud(undefined);
        secret("");
        note(l("Provider saved", "Provedor salvo"));
      }
    } catch (e) {
      note(e instanceof Error ? e.message : String(e));
    } finally {
      wait(false);
    }
  }
  if (!isTauri()) return <p>{l("Available in the desktop app.", "Disponível no aplicativo desktop.")}</p>;
  return (
    <div className="ai-config">
      <label>
        <input type="checkbox" checked={s.enabled} onChange={(e) => change({ enabled: e.target.checked })} />{" "}
        {l("Enable Saci AI", "Ativar Saci AI")}
      </label>
      <label>
        {l("Default provider", "Provedor padrão")}
        <select value={s.preferred} onChange={(e) => change({ preferred: e.target.value })}>
          {s.providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.model}
            </option>
          ))}
        </select>
      </label>
      <fieldset disabled={busy}>
        <legend>{l("Providers", "Provedores")}</legend>
        <select
          aria-label={l("Edit provider", "Editar provedor")}
          value={existing?.id ?? ""}
          onChange={(e) => select(s.providers.find((p) => p.id === e.target.value) ?? create())}
        >
          <option value="">{l("+ Add provider", "+ Adicionar provedor")}</option>
          {s.providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <label>
          API
          <select
            value={draft.kind}
            disabled={!!existing}
            onChange={(e) => select(create(e.target.value as Kind))}
          >
            {Object.keys(urls).map((k) => (
              <option key={k} value={k}>
                {k === "Amazon Bedrock" ? l("Amazon Bedrock (API key)", "Amazon Bedrock (chave de API)") : k}
              </option>
            ))}
          </select>
        </label>
        <label>
          {l("Name", "Nome")}
          <input value={draft.name} onChange={(e) => set({ ...draft, name: e.target.value })} />
        </label>
        {bedrock ? (
          <>
            <label>
              {l("AWS region", "Região AWS")}
              <input
                list="ai-aws-regions"
                readOnly={!!existing}
                value={region}
                onChange={(e) => {
                  set({ ...draft, url: bedrockUrl(e.target.value.trim().toLowerCase()), model: "" });
                  allowCloud(undefined);
                  list([]);
                  note("");
                }}
              />
            </label>
            <datalist id="ai-aws-regions">
              {bedrockRegions.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
            <small>
              {l(
                "Use a Bedrock API key for this region. Choose a Converse model or enter its model or inference profile ID manually.",
                "Use uma chave de API do Bedrock para esta região. Escolha um modelo compatível com Converse ou digite o ID do modelo ou perfil de inferência.",
              )}
            </small>
          </>
        ) : (
          <label>
            URL
            <input
              readOnly={!!existing}
              value={draft.url}
              onChange={(e) => {
                set({ ...draft, url: e.target.value });
                allowCloud(undefined);
              }}
            />
          </label>
        )}
        <label>
          {bedrock ? l("Bedrock API key", "Chave de API do Bedrock") : l("API key", "Chave de API")}
          <input
            type="password"
            autoComplete="off"
            placeholder={existing ? l("Empty keeps current key", "Em branco mantém a chave") : ""}
            value={key}
            onChange={(e) => secret(e.target.value)}
          />
        </label>
        <label>
          {l("Model", "Modelo")}
          <input list="ai-models" value={draft.model} onChange={(e) => set({ ...draft, model: e.target.value })} />
        </label>
        <datalist id="ai-models">
          {models.map((id) => (
            <option key={id} value={id} />
          ))}
        </datalist>
        {external && (connection ? (
          <div className="ai-cloud-card ai-cloud-consent">
            {cloudAlreadyEnabled ? (
              <strong>{l("Cloud access enabled for", "Nuvem autorizada para")} {connection.name}</strong>
            ) : (
              <label>
                <input type="checkbox" checked={cloudConnection === connection.key}
                  aria-describedby="ai-setup-cloud-description"
                  onChange={(e) => allowCloud(e.target.checked ? connection.key : undefined)} />
                <strong>{l("Allow cloud for", "Permitir nuvem para")} {connection.name}</strong>
              </label>
            )}
            {!cloudAlreadyEnabled && <small id="ai-setup-cloud-description">{cloudDisclosure()}</small>}
          </div>
        ) : (
          <small>{l("Connect a database to allow cloud access for that connection.", "Conecte um banco para autorizar a nuvem nessa conexão.")}</small>
        ))}
        <div className="ai-row">
          <button className="button button-secondary" onClick={() => action("test")}>
            {l("Test & list models", "Testar e listar modelos")}
          </button>
          <button className="button button-primary" onClick={() => action("save")}>
            {allowOnSave ? l("Save and allow cloud", "Salvar e permitir nuvem") : l("Save provider", "Salvar provedor")}
          </button>
          {existing && (
            <button
              className="button button-secondary"
              onClick={() => (removing ? action("remove") : confirm(true))}
            >
              {removing
                ? l("Confirm removing provider and key", "Confirmar remoção do provedor e chave")
                : l("Remove", "Remover")}
            </button>
          )}
          {removing && (
            <button className="button button-secondary" onClick={() => confirm(false)}>
              {l("Cancel", "Cancelar")}
            </button>
          )}
        </div>
        <span role="status">{busy ? "…" : message}</span>
      </fieldset>
      <p>
        {l(
          "Read only. Each connection starts in local-only mode. Check that your local server does not forward data to the cloud.",
          "Somente leitura. Cada conexão começa em modo local. Verifique se o servidor local não encaminha dados para a nuvem.",
        )}
      </p>
      <label>
        {l("Row limit", "Limite de linhas")}
        <input
          type="number"
          min="1"
          max="5000"
          defaultValue={s.rows}
          onBlur={(e) => {
            e.target.value = String(Math.max(1, Math.min(5000, Math.floor(+e.target.value))));
            change({ rows: +e.target.value });
          }}
        />
      </label>
      <label>
        {l("Timeout (seconds)", "Tempo máximo (segundos)")}
        <input
          type="number"
          min="1"
          max="120"
          defaultValue={s.seconds}
          onBlur={(e) => {
            e.target.value = String(Math.max(1, Math.min(120, Math.floor(+e.target.value))));
            change({ seconds: +e.target.value });
          }}
        />
      </label>
    </div>
  );
}
