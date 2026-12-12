import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Copy, Star, X } from "lucide-react";
import { t } from "./i18n";
import { type FormatPreferences } from "./editorTools";
import type { LibraryEntry } from "./workspaceStorage";

export function DiagnosticCopy({ text }: { text: string }) {
  const [status, setStatus] = useState("");
  useEffect(() => setStatus(""), [text]);
  return (
    <button
      type="button"
      className="button button-secondary"
      title={t("Copy diagnostic")}
      aria-label={t("Copy diagnostic")}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setStatus(t("Copied"));
        } catch {
          setStatus(t("Copy failed"));
        }
      }}
    >
      <Copy size={14} />
      {status}
    </button>
  );
}

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLElement>("input,textarea,select")?.focus();
  }, []);
  return (
    <dialog className="cell-dialog tool-dialog" ref={dialog} aria-label={title} onCancel={close}>
      <header className="cell-dialog-header">
        <h2>{title}</h2>
        <button type="button" className="icon-button" aria-label={t("Close")} onClick={close}>
          <X size={17} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
export type Command = { label: string; run: () => void; hint?: string; disabled?: boolean };
export function Commands({ title, close, items }: { title: string; close: () => void; items: Command[] }) {
  const [text, setText] = useState("");
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const matches = items.filter((i) => i.label.toLowerCase().includes(text.trim().toLowerCase()));
  const selected = Math.min(index, matches.length - 1);
  function choose(command?: Command) {
    if (!command || command.disabled) return;
    close();
    command.run();
  }
  useEffect(() => {
    list.current?.children[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return (
    <Modal title={title} close={close}>
      <input
        type="search"
        placeholder={t("Search")}
        aria-label={t("Search")}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            choose(matches[selected]);
          }
          if (["ArrowDown", "ArrowUp"].includes(e.key) && matches.length) {
            e.preventDefault();
            setIndex((selected + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
          }
        }}
      />
      <div className="tool-list" ref={list}>
        {matches.map((cmd, i) => (
          <button
            key={i}
            type="button"
            disabled={cmd.disabled}
            data-selected={i === selected}
            onClick={() => choose(cmd)}
          >
            {cmd.label}
            <kbd>{cmd.hint}</kbd>
          </button>
        ))}
        {!matches.length && <p>{t("No matches")}</p>}
      </div>
    </Modal>
  );
}

export function Formatting({ style, setStyle }: { style: FormatPreferences; setStyle: (value: FormatPreferences) => void }) {
  return (
    <>
      <label>
        {t("Indentation")}
        <select value={style.tabWidth} onChange={(e) => setStyle({ ...style, tabWidth: Number(e.target.value) })}>
          {[2, 4, 8].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </label>
      <label>
        {t("Keyword case")}
        <select
          value={style.keywordCase}
          onChange={(e) => setStyle({ ...style, keywordCase: e.target.value as FormatPreferences["keywordCase"] })}
        >
          <option value="upper">SELECT</option>
          <option value="lower">select</option>
          <option value="preserve">{t("Preserve")}</option>
        </select>
      </label>
      <label>
        {t("Style")}
        <select
          value={style.indentStyle}
          onChange={(e) => setStyle({ ...style, indentStyle: e.target.value as FormatPreferences["indentStyle"] })}
        >
          <option value="standard">{t("Standard")}</option>
          <option value="tabularLeft">{t("Tabular left")}</option>
          <option value="tabularRight">{t("Tabular right")}</option>
        </select>
      </label>
      <label>
        {t("Blank lines between statements")}
        <select value={style.linesBetweenQueries} onChange={e => setStyle({ ...style, linesBetweenQueries: Number(e.target.value) })}>
          {[0, 1, 2].map(n => <option key={n}>{n}</option>)}
        </select>
      </label>
    </>
  );
}

export function Compare({ close, scripts }: { close: () => void; scripts: { title: string; sql: string }[] }) {
  const [left, setLeft] = useState(scripts[0]?.sql ?? "");
  const [right, setRight] = useState(scripts[1]?.sql ?? "");
  const [result, setResult] = useState<ReactNode>();
  useEffect(() => {
    let active = true;
    void import("diff").then(({ diffLines }) => {
      if (!active) return;
      const parts = diffLines(left, right, { maxEditLength: 2000, timeout: 250 });
      setResult(
        left === right
          ? t("Identical scripts")
          : (parts?.map((p, i) => (
              <span key={i} data-change={p.added ? "add" : p.removed ? "remove" : ""}>
                {p.value
                  .split(/(?<=\n)/)
                  .map((line) => (p.added ? "+ " : p.removed ? "− " : "  ") + line.replace(/\n$/, "") + "\n")
                  .join("")}
              </span>
            )) ?? t("Too many differences")),
      );
    });
    return () => {
      active = false;
    };
  }, [left, right]);
  return (
    <Modal close={close} title={t("Compare scripts")}>
      <div className="tool-columns">
        {[left, right].map((value, i) => {
          const set = i ? setRight : setLeft;
          const title = i ? t("Right script") : t("Left script");
          return (
            <label key={i}>
              {title}
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) set(scripts[Number(e.target.value)].sql);
                }}
              >
                <option value="">{t("Load from tab")}</option>
                {scripts.map((s, j) => (
                  <option key={j} value={j}>
                    {s.title}
                  </option>
                ))}
              </select>
              <textarea
                aria-label={title}
                value={value}
                onChange={(e) => set(e.target.value)}
                spellCheck={false}
              />
            </label>
          );
        })}
      </div>
      <pre className="script-diff">{result}</pre>
    </Modal>
  );
}

export function Library({
  items,
  edit,
  close,
  open,
  insert,
  change,
  initial,
  connected,
  profileName,
}: {
  profileName: (id: string) => string;
  items: LibraryEntry[];
  edit?: LibraryEntry;
  close: () => void;
  open: (item: LibraryEntry) => void;
  insert?: (sql: string) => void;
  change: (items: LibraryEntry[]) => void;
  initial: LibraryEntry;
  connected: string;
}) {
  const [draft, setDraft] = useState(edit);
  const [filter, setFilter] = useState("");
  const [favorites, setFavorites] = useState(false);
  const [remove, setRemove] = useState(false);
  const [folder, setFolder] = useState("");
  const filtered = items
    .filter(
      (item) =>
        (!favorites || item.favorite) &&
        (!folder || item.folder === folder) &&
        [item.name, item.description, item.folder, item.tags, item.sql]
          .join(" ")
          .toLowerCase()
          .includes(filter.trim().toLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(b.favorite) - Number(a.favorite) ||
        a.folder.localeCompare(b.folder) ||
        a.name.localeCompare(b.name),
    );
  const save = (entry: LibraryEntry) => change([entry, ...items.filter((item) => item.id !== entry.id)]);
  return (
    <Modal title={t("Query library")} close={close}>
      {draft ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.name.trim() && draft.sql.trim()) {
              save(draft);
              close();
            }
          }}
        >
          <div className="tool-columns">
            <label>
              {t("Name")}
              <input required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </label>
            <label>
              {t("Folder")}
              <input value={draft.folder} onChange={(e) => setDraft({ ...draft, folder: e.target.value })} />
            </label>
            <label>
              {t("Tags")}
              <input value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} />
            </label>
            <label>
              {t("Description")}
              <input
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </label>
          </div>
          <label>
            SQL
            <textarea
              aria-label="SQL"
              required
              spellCheck={false}
              value={draft.sql}
              onChange={(e) => setDraft({ ...draft, sql: e.target.value })}
            />
          </label>
          <div className="tool-row">
            <label>
              <input
                type="checkbox"
                checked={draft.favorite}
                onChange={(e) => setDraft({ ...draft, favorite: e.target.checked })}
              />
              {t("Favorite")}
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.snippet}
                onChange={(e) => setDraft({ ...draft, snippet: e.target.checked })}
              />
              {t("Snippet")}
            </label>
            {(initial.profileId || initial.connectionTarget || draft.profileId || draft.connectionTarget) && (
              <label>
                <input
                  type="checkbox"
                  checked={!!(draft.profileId || draft.connectionTarget)}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      profileId: e.target.checked ? initial.profileId : null,
                      connectionTarget: e.target.checked ? initial.connectionTarget : null,
                    })
                  }
                />
                {t("Link to connection")} ·{" "}
                {draft.profileId ? profileName(draft.profileId) : (draft.connectionTarget?.database ?? connected)}
              </label>
            )}
          </div>
          <p>
            {isTauri()
              ? t("Saved SQL and snippets stay in the workspace, including literal values.")
              : t("Browser preview only. Reloading clears this library.")}
          </p>
          <div className="tool-row">
            {items.some((i) => i.id === draft.id) && (
              <button
                type="button"
                className="button button-secondary"
                onClick={() => {
                  if (remove) {
                    change(items.filter((i) => i.id !== draft.id));
                    close();
                  } else setRemove(true);
                }}
              >
                {remove ? t("Confirm deletion") : t("Delete")}
              </button>
            )}
            <button
              className="button button-primary"
              type="submit"
              disabled={!draft.name.trim() || !draft.sql.trim()}
            >
              {t("Save")}
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="tool-row">
            <input
              type="search"
              aria-label={t("Search")}
              placeholder={t("Search")}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <select aria-label={t("Folder")} value={folder} onChange={(e) => setFolder(e.target.value)}>
              <option value="">{t("All folders")}</option>
              {[...new Set(items.map((i) => i.folder).filter(Boolean))].sort().map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
            <label>
              <input type="checkbox" checked={favorites} onChange={(e) => setFavorites(e.target.checked)} />
              {t("Favorites")}
            </label>
            <button className="button button-primary" onClick={() => setDraft(initial)}>
              {t("Save query")}
            </button>
          </div>
          <div className="tool-list">
            {!filtered.length && <p>{t("No matches")}</p>}
            {filtered.map((item) => (
              <div className="tool-row" key={item.id}>
                <button
                  className="icon-button"
                  aria-pressed={item.favorite}
                  aria-label={t("Favorite")}
                  onClick={() => save({ ...item, favorite: !item.favorite })}
                >
                  <Star size={16} fill={item.favorite ? "currentColor" : "none"} />
                </button>
                <button className="library-item" onClick={() => open(item)}>
                  <strong>
                    {item.folder && item.folder + " / "}
                    {item.name}
                  </strong>
                  <small>
                    {item.tags} {item.description || item.sql.slice(0, 90)}
                  </small>
                </button>
                {insert && (
                  <button className="button button-secondary" onClick={() => insert(item.sql)}>
                    {t("Insert SQL")}
                  </button>
                )}
                <button className="button button-secondary" onClick={() => setDraft(item)}>
                  {t("Edit")}
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

export function Rename({
  title,
  save,
  close,
}: {
  title: string;
  save: (name: string) => void;
  close: () => void;
}) {
  const [text, setText] = useState(title);
  return (
    <Modal title={t("Rename tab")} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save(text.trim());
          close();
        }}
      >
        <label>
          {t("Name")}
          <input
            value={text}
            maxLength={100}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <button className="button button-primary">{t("Save")}</button>
      </form>
    </Modal>
  );
}
