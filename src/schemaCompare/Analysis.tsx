import { useLayoutEffect, useRef, useState } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { defaults, isExternalProvider, l, useSettings, type Policy } from "../ai/settings";
import { t } from "../i18n";
import type { Side } from "./SchemaCompare";
import type { Change } from "./plan";

export function permitted(policy: Policy, side: Side, changes: Change[]) {
  if (policy.access === "off" || !policy.metadata || (policy.schema && side.schema !== policy.schema))
    return false;
  if (!policy.tables?.length) return true;
  return changes.every((c) =>
    [c.parent || c.name, ...c.refs].every((name) => policy.tables!.includes(side.schema + "." + name)),
  );
}

function question(topic: string) {
  switch (topic) {
    case "rename":
      return l(
        "Identify plausible renames and show how to confirm them before replacing DROP/ADD.",
        "Identifique possíveis renomeações e explique como confirmá-las antes de substituir DROP/ADD.",
      );
    case "fill":
      return l(
        "Suggest a staged backfill for new mandatory columns. Provide SQL examples with clearly marked placeholders for unknown business values.",
        "Sugira um preenchimento gradual para colunas obrigatórias novas. Mostre exemplos SQL com marcadores claros para valores de negócio desconhecidos.",
      );
    case "risk":
      return l(
        "Assess data loss, locks and migration dependencies. Suggest a safe migration sequence and validation queries.",
        "Avalie perda de dados, bloqueios e dependências. Sugira uma sequência de migração segura e consultas de validação.",
      );
    default:
      return l(
        "Explain these schema differences and their impact on applications.",
        "Explique estas diferenças de estrutura e o impacto nas aplicações.",
      );
  }
}

export function Analysis({
  left,
  right,
  keys,
  changes: selection,
  current,
  differences,
  close,
}: {
  left: Side;
  right: Side;
  keys: (string | undefined)[];
  changes: Change[];
  current?: Change;
  differences?: Change[];
  close: () => void;
}) {
  const settings = useSettings();
  const [scope, setScope] = useState(selection.length ? "selected" : "current");
  const changes =
    scope === "current" && current ? [current] : scope === "all" && differences ? differences : selection;
  const policies = keys.map((key) => (key ? (settings.connections[key] ?? defaults) : defaults));
  const [origin, destination] = policies;
  const providerId = destination.provider || origin.provider || settings.preferred;
  const configured = settings.providers.find((p) => p.id === providerId);
  const provider = configured && {
    ...configured,
    model: destination.models?.[providerId] || origin.models?.[providerId] || configured.model,
  };
  const localOnly = policies.some((p) => p.access !== "any") || !!left.file || !!right.file;
  const modal = useRef<HTMLDialogElement>(null);
  const job = useRef<string | undefined>(undefined);
  const [topic, choose] = useState("explain");
  const [busy, wait] = useState(false);
  const [answer, show] = useState("");
  const [error, fail] = useState("");
  function stop() {
    const id = job.current;
    job.current = undefined;
    if (id && isTauri()) void invoke("ai_cancel", { id }).catch(() => {});
  }
  useLayoutEffect(() => {
    modal.current?.showModal();
    return stop;
  }, []);
  const restricted = policies.some((p) => p.tables?.length);
  const prompt = JSON.stringify(
    {
      reviewOnly: true,
      question: question(topic),
      schema: {
        source: left.schema,
        destination: right.schema,
        changes: changes.map((c) => ({
          kind: c.kind,
          parent: c.parent,
          name: c.name,
          risk: ["low", "moderate", "high", "destructive"][c.risk],
          manual: c.manual,
          source: c.source,
          target: c.target,
          sql: c.steps.map(([, sql]) => sql),
        })),
      },
    },
    null,
    2,
  );
  const reason =
    !settings.enabled || !provider
      ? l("Configure Saci AI in Settings.", "Configure o Saci AI nas configurações.")
      : !permitted(origin, left, changes) || !permitted(destination, right, changes)
        ? l(
            "Check AI access and allowed metadata on both connections.",
            "Confira o acesso à IA e os metadados permitidos nas duas conexões.",
          )
        : restricted &&
            changes.some((c) => c.kind === "view" || c.kind === "sequence" || c.kind === "ownership")
          ? l(
              "This selection includes objects outside the table allowlist.",
              "A seleção inclui objetos fora da lista de tabelas permitidas.",
            )
          : localOnly && isExternalProvider(provider)
            ? l(
                "Use a local provider. Cloud access requires permission on both connections and is unavailable for files.",
                "Use um provedor local. O envio à nuvem exige permissão nas duas conexões e fica indisponível para arquivos.",
              )
            : prompt.length > 48000
              ? l("Select fewer changes for analysis.", "Selecione menos alterações para analisar.")
              : "";
  async function send() {
    if (!provider || reason || busy || !isTauri()) return;
    const id = crypto.randomUUID();
    job.current = id;
    wait(true);
    fail("");
    show("");
    try {
      const channel = new Channel<string>();
      channel.onmessage = (chunk) => {
        if (job.current === id) show((previous) => previous + chunk);
      };
      const response = await invoke<{ answer: string }>("ai_chat", {
        id,
        provider,
        channel,
        prompt,
        localOnly,
      });
      if (job.current === id) show(response.answer);
    } catch (e) {
      if (job.current === id) fail(String(e));
    } finally {
      if (job.current === id) {
        job.current = undefined;
        wait(false);
      }
    }
  }
  return (
    <dialog ref={modal} className="cell-dialog sc-analysis" aria-labelledby="sc-ai-title" onCancel={close}>
      <h2 id="sc-ai-title">Saci AI · {t("Compare schemas")}</h2>
      {provider && (
        <p>
          {provider.name} · {provider.model} · {provider.url}
        </p>
      )}
      <select
        value={scope}
        disabled={busy}
        aria-label={l("Objects to analyze", "Objetos a analisar")}
        onChange={(e) => {
          setScope(e.target.value);
          show("");
          fail("");
        }}
      >
        {selection.length > 0 && <option value="selected">{t("{0} selected", selection.length)}</option>}
        {current && (
          <option value="current">
            {l("Focused object", "Objeto em foco")} · {current.name}
          </option>
        )}
        {!!differences?.length && (
          <option value="all">
            {l("All differences", "Todas as diferenças")} · {differences.length}
          </option>
        )}
      </select>
      <select
        value={topic}
        disabled={busy}
        aria-label={l("Analysis type", "Tipo de análise")}
        onChange={(e) => {
          choose(e.target.value);
          show("");
          fail("");
        }}
      >
        <option value="explain">{l("Explain differences", "Explicar diferenças")}</option>
        <option value="risk">{l("Assess migration risks", "Avaliar riscos da migração")}</option>
        <option value="rename">{l("Find possible renames", "Identificar possíveis renomeações")}</option>
        <option value="fill">{l("Suggest a backfill", "Sugerir preenchimento de dados")}</option>
      </select>
      {reason ? (
        <p role="alert">{reason}</p>
      ) : (
        <>
          <p>
            {l(
              "Review the definitions before sending. They may contain sensitive literals. AI suggestions are never executed.",
              "Revise as definições antes de enviar. Elas podem conter valores sensíveis. As sugestões da IA nunca são executadas.",
            )}
          </p>
          <details>
            <summary>
              {l("Message to provider", "Mensagem para o provedor")} · {changes.length}
            </summary>
            <pre>{prompt}</pre>
          </details>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {answer && <pre className="sc-answer">{answer}</pre>}
      <div className="dialog-actions">
        <button className="button button-secondary" onClick={close}>
          {t("Close")}
        </button>
        {busy ? (
          <button
            className="button button-secondary"
            onClick={() => {
              stop();
              wait(false);
            }}
          >
            {t("Cancel")}
          </button>
        ) : (
          <button className="button button-primary" disabled={!!reason || !isTauri()} onClick={send}>
            {l("Send for analysis", "Enviar para análise")}
          </button>
        )}
      </div>
    </dialog>
  );
}
