import { invoke } from "@tauri-apps/api/core";
import type { CatalogScope, Column, CompletionCatalog, ForeignKey } from "../catalog";

export type Table = { oid: number; schema: string; name: string };
export async function catalog(scope: CatalogScope) {
  const data = await invoke<CompletionCatalog>("completion_catalog", { scope });
  const names = new Map(data.schemas.map((s) => [s.oid, s.name]));
  return data.relations.flatMap((r) => {
    const schema = names.get(r.schemaOid);
    return schema && !schema.startsWith("pg_") && schema !== "information_schema"
      ? [{ schema, name: r.name, oid: r.oid }]
      : [];
  });
}
export const full = (t: Table) => t.schema + "." + t.name;
const tokens = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\d]+/u)
    .filter((t) => t.length > 2)
    .map((s) => s.replace(/s$/, ""));
export function rank(tables: Table[], question: string) {
  const words = new Set(tokens(question));
  const mentions = new Set(Array.from(question.matchAll(/@([\p{L}\d_$.]+)/gu), (m) => m[1].replace(/\.$/, "")));
  return tables
    .map((t) => {
      const mention = mentions.has(full(t)) || mentions.has(t.name);
      const score = tokens(t.name).filter((w) => words.has(w)).length + (mention ? 100 : 0);
      return { t, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((x) => x.t);
}
export function metadata(scope: CatalogScope) {
  const cache = new Map<number, Column[]>();
  return async (tables: Table[], question: string) => {
    if (!tables.length) return [];
    const chosen = rank(tables, question);
    const oids = chosen.map((t) => t.oid);
    const links = await invoke<ForeignKey[]>("relation_foreign_keys", { scope, oids });
    const related = new Set(links.flatMap((f) => [f.fromOid, f.toOid]));
    const selected = chosen.concat(tables.filter((t) => related.has(t.oid) && !oids.includes(t.oid))).slice(0, 12);
    const names = new Map(selected.map((t) => [t.oid, full(t)]));
    return Promise.all(
      selected.map(async (t) => {
        const columns = cache.get(t.oid) ?? (await invoke<Column[]>("list_columns", { scope, oid: t.oid }));
        cache.set(t.oid, columns);
        return {
          schema: t.schema,
          table: t.name,
          columns: columns.slice(0, 100).map((c) => [c.name, c.dataType]),
          foreignKeys: links
            .filter((f) => f.fromOid === t.oid && names.has(f.toOid))
            .map((f) => [f.fromColumns, names.get(f.toOid), f.toColumns]),
        };
      }),
    );
  };
}

// The model can request a data read. Plain SQL examples always require review.
export function needsReview(question: string) {
  const text = question.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return (
    /\b(sql|query|select|explain\w*|explic\w*|expliqu\w*|corrig\w*|otimiz\w*|optimi[sz]\w*|exemplos?|examples?|debug|fix|review|revis\w*|document\w*)\b/.test(
      text,
    ) ||
    /\b(sem (?:executar|rodar)|nao (?:execute|rode|consulte)|do not|don't|without running|how (?:do|can|to)|como (?:fazer|criar|montar|consultar))\b/.test(
      text,
    ) ||
    /\b(?:gere|gerar|escreva|escrever|monte|montar|crie|criar|apenas|somente|so)\b.*\b(?:consulta|codigo|comando|script)\b/.test(
      text,
    )
  );
}

export function splitReply(answer: string) {
  const blocks = Array.from(
    answer.matchAll(
      /^```(saci-query|saci-followup|postgresql|postgres|sql)[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gim,
    ),
  );
  if (blocks.length !== 1 || (answer.match(/^```/gm) ?? []).length !== 2)
    return { answer, sql: "", dataRequest: false };
  const [block, tag, sql] = blocks[0];
  const followUp = tag === "saci-followup";
  const dataRequest = tag === "saci-query" || followUp;
  const title = dataRequest ? sql.match(/^--[ \t]+(.{1,100})\r?\n/) : null;
  return {
    answer: answer.replace(block, "").trim(),
    sql: sql.slice(title?.[0].length ?? 0).trim(),
    title: title?.[1].trim().slice(0, 48),
    dataRequest,
    followUp,
  };
}
