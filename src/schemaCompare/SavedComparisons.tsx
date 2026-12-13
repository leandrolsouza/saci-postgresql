import { useState } from "react";
import { Bookmark, Trash2 } from "lucide-react";
import { t } from "../i18n";
import type { Side, Source } from "./SchemaCompare";

type Pair = { left: Side; right: Side; ignoreIndexes: boolean; ignoreConstraints: boolean };
type Preset = Pair & { name: string };
const storage = "saci.schemaComparisons.v1";

function read(): Preset[] {
  const data: unknown = JSON.parse(localStorage.getItem(storage) ?? "[]");
  if (
    !Array.isArray(data) ||
    !data.every(
      (p) =>
        typeof p?.name === "string" &&
        [p.left, p.right].every((s) => typeof s?.id === "string" && typeof s.schema === "string") &&
        typeof p.ignoreIndexes === "boolean" &&
        typeof p.ignoreConstraints === "boolean",
    )
  )
    throw Error(t("Invalid saved comparisons."));
  return data;
}

// Direct connection keys contain the endpoint and login. Only persist their fingerprint.
async function fingerprint(source: Source) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source.key));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function SavedComparisons({
  sources,
  config,
  load,
  disabled,
}: {
  sources: Source[];
  config: Pair;
  load: (value: Pair) => void;
  disabled: boolean;
}) {
  const [items, setItems] = useState<Preset[]>(() => {
    try {
      return read();
    } catch {
      return [];
    }
  });
  const [name, setName] = useState("");
  const [chosen, choose] = useState("");
  const [mode, edit] = useState<"new" | "update" | "remove">();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const sides = [config.left, config.right];
  const live = sides.map((s) => sources.find((source) => source.scope.connectionId === s.id));
  const canSave =
    live.every((s) => s && !s.private) &&
    sides.every((s) => s.schema && !s.file) &&
    (config.left.id !== config.right.id || config.left.schema !== config.right.schema);

  async function perform(task: () => Promise<void>) {
    wait(true);
    fail("");
    try {
      await task();
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }

  function restore(value: string) {
    choose(value);
    edit(undefined);
    fail("");
    const item = items.find((p) => p.name === value);
    if (!item) return;
    void perform(async () => {
      const ids = await Promise.all(sources.map(fingerprint));
      const resolve = (side: Side) => {
        const source = sources[ids.indexOf(side.id)];
        if (!source || source.private)
          throw Error(t("Connect both non-private databases to load this comparison."));
        return { id: source.scope.connectionId, schema: side.schema };
      };
      load({
        left: resolve(item.left),
        right: resolve(item.right),
        ignoreIndexes: item.ignoreIndexes,
        ignoreConstraints: item.ignoreConstraints,
      });
    });
  }

  function save() {
    void perform(async () => {
      const saved = read();
      const trimmed = name.trim();
      if (mode === "new" && saved.some((p) => p.name === trimmed))
        throw Error(t("Choose a different comparison name."));
      const next = mode === "new" ? saved : saved.filter((p) => p.name !== chosen);
      if (mode !== "remove") {
        if (!canSave || !trimmed) return;
        const [left, right] = await Promise.all(
          live.map(async (s, i) => ({ id: await fingerprint(s!), schema: sides[i].schema })),
        );
        next.push({
          name: trimmed,
          left,
          right,
          ignoreIndexes: config.ignoreIndexes,
          ignoreConstraints: config.ignoreConstraints,
        });
      }
      localStorage.setItem(storage, JSON.stringify(next));
      setItems(next);
      choose(mode === "remove" ? "" : trimmed);
      edit(undefined);
    });
  }
  return (
    <fieldset disabled={busy || disabled} className="sc-bar sc-saved">
      <Bookmark size={15} />
      <select aria-label={t("Saved comparisons")} value={chosen} onChange={(e) => restore(e.target.value)}>
        <option value="">{t("Saved comparisons")}</option>
        {items.map((p) => (
          <option key={p.name}>{p.name}</option>
        ))}
      </select>
      {!mode ? (
        <>
          <button
            disabled={!canSave}
            title={canSave ? undefined : t("Requires two live, non-private connections or schemas.")}
            onClick={() => {
              setName("");
              edit("new");
              fail("");
            }}
          >
            {t("Save comparison")}
          </button>
          {chosen && (
            <>
              <button onClick={() => restore(chosen)}>{t("Load comparison")}</button>
              <button
                disabled={!canSave}
                onClick={() => {
                  setName(chosen);
                  edit("update");
                }}
              >
                {t("Update comparison")}
              </button>
              <button
                aria-label={t("Delete comparison")}
                title={t("Delete comparison")}
                onClick={() => edit("remove")}
              >
                <Trash2 size={14} />
              </button>
            </>
          )}
        </>
      ) : (
        <>
          {mode === "new" ? (
            <input
              autoFocus
              type="text"
              maxLength={100}
              aria-label={t("Comparison name")}
              placeholder={t("Comparison name")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          ) : (
            <span>{mode === "remove" ? t("Delete {0}?", chosen) : t("Replace {0}?", chosen)}</span>
          )}
          <button onClick={save} disabled={mode !== "remove" && (!canSave || !name.trim())}>
            {mode === "remove" ? t("Delete comparison") : t("Save comparison")}
          </button>
          <button
            onClick={() => {
              edit(undefined);
              fail("");
            }}
          >
            {t("Cancel")}
          </button>
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </fieldset>
  );
}
