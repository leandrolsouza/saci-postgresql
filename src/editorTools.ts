import { setDiagnostics, diagnosticCount } from "@codemirror/lint";
import { EditorView, hoverTooltip } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { PostgreSQL } from "@codemirror/lang-sql";
import type { CompletionContext } from "@codemirror/autocomplete";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { CatalogScope } from "./catalog";
import type { LibraryEntry } from "./workspaceStorage";
import { t } from "./i18n";

export type FormatPreferences = {
  tabWidth: number;
  linesBetweenQueries: number;
  keywordCase: "upper" | "lower" | "preserve";
  indentStyle: "standard" | "tabularLeft" | "tabularRight";
};
export const formatDefaults: FormatPreferences = { tabWidth: 2, keywordCase: "upper", indentStyle: "standard", linesBetweenQueries: 1 };
const formatKey = "saci.format";
export function preferences(): FormatPreferences {
  try {
    const value = JSON.parse(localStorage.getItem(formatKey) ?? "null");
    if (
      [2, 4, 8].includes(value?.tabWidth) &&
      ["upper", "lower", "preserve"].includes(value.keywordCase) &&
      ["standard", "tabularLeft", "tabularRight"].includes(value.indentStyle)
    )
      return {
        tabWidth: value.tabWidth, keywordCase: value.keywordCase, indentStyle: value.indentStyle,
        linesBetweenQueries: [0, 1, 2].includes(value.linesBetweenQueries) ? value.linesBetweenQueries : formatDefaults.linesBetweenQueries,
      };
  } catch {
    /* Fall back to defaults. */
  }
  return formatDefaults;
}
export function savePreferences(value: FormatPreferences) {
  localStorage.setItem(formatKey, JSON.stringify(value));
}
export async function formatEditor(view: EditorView) {
  const { doc, selection } = view.state;
  const { empty, from, to } = selection.main;
  const start = empty ? 0 : from,
    end = empty ? doc.length : to;
  const text = doc.sliceString(start, end);
  if (!text.trim()) return;
  const { format } = await import("sql-formatter");
  const insert =
    text.match(/^\s*/)![0] +
    format(text.trim(), { language: "postgresql", ...preferences() }) +
    text.match(/\s*$/)![0];
  if (view.state.doc !== doc || !view.dom.isConnected) return;
  view.dispatch({
    changes: { from: start, to: end, insert },
    selection: empty ? { anchor: Math.min(from, insert.length) } : { anchor: start, head: start + insert.length },
    scrollIntoView: true,
    userEvent: "input.format",
  });
  view.focus();
}

// PostgreSQL counts Unicode code points from 1; CodeMirror uses UTF-16 offsets from 0.
export function positionOffset(sql: string, position: number) {
  let offset = 0;
  for (const char of sql) {
    if (--position <= 0) break;
    offset += char.length;
  }
  return offset;
}
export function clearDiagnostic(view: EditorView) {
  if (diagnosticCount(view.state)) view.dispatch(setDiagnostics(view.state, []));
}
export function markError(view: EditorView, sql: string, start: number, position: number, message: string) {
  const from = start + positionOffset(sql, position);
  const word = view.state.wordAt(from);
  const to = Math.min(view.state.doc.length, word && word.to > from ? word.to : from + 1);
  view.dispatch({
    ...setDiagnostics(view.state, [{ from, to, severity: "error", message }]),
    selection: { anchor: from },
    scrollIntoView: true,
  });
  if (!view.dom.closest("[hidden]")) view.focus();
}

type Help = [string, string, string][];
const cache = new WeakMap<CatalogScope, Promise<Help>>();
function functions(scope?: CatalogScope) {
  if (!scope || !isTauri()) return Promise.resolve<Help>([]);
  let result = cache.get(scope);
  if (!result) {
    result = invoke<Help>("function_help", { scope }).catch(() => {
      cache.delete(scope);
      return [];
    });
    cache.set(scope, result);
  }
  return result;
}
export function editorAssistance(scope: CatalogScope | undefined, snippets: LibraryEntry[]) {
  const help = functions(scope);
  return [
    PostgreSQL.language.data.of({
      autocomplete: async (ctx: CompletionContext) => {
        if (/String|Comment/.test(syntaxTree(ctx.state).resolveInner(ctx.pos, -1).name)) return null;
        const match = ctx.matchBefore(/[\w$]+/);
        if (!match || (match.text.length < 2 && !ctx.explicit)) return null;
        const prefix = match.text.toLowerCase();
        const seen = new Set<string>();
        const options = snippets
          .filter((s) => s.name.toLowerCase().startsWith(prefix))
          .map((s) => ({
            label: s.name,
            type: "snippet",
            detail: t("Snippet"),
            info: s.description || s.sql,
            apply: s.sql,
          }));
        for (const [name, args, info] of await help) {
          if (seen.has(name) || !name.startsWith(prefix)) continue;
          seen.add(name);
          options.push({
            label: name,
            type: "function",
            detail: "PostgreSQL",
            info: name + "(" + args + ")\n" + info,
            apply: name,
          });
          if (seen.size === 75) break;
        }
        return options.length ? { from: match.from, options } : null;
      },
    }),
    hoverTooltip(async (view, pos) => {
      const word = view.state.wordAt(pos);
      if (!word || !/^\s*\(/.test(view.state.sliceDoc(word.to, word.to + 10))) return null;
      const name = view.state.sliceDoc(word.from, word.to).toLowerCase();
      const rows = (await help).filter(([fn]) => fn === name).slice(0, 5);
      if (!rows.length) return null;
      return {
        pos: word.from,
        end: word.to,
        create() {
          const dom = document.createElement("div");
          dom.className = "function-doc";
          dom.textContent = rows.map(([fn, args, desc]) => fn + "(" + args + ")\n" + desc).join("\n\n");
          return { dom };
        },
      };
    }),
  ];
}
