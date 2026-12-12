import { editorAssistance, clearDiagnostic } from "./editorTools";
import type { LibraryEntry } from "./workspaceStorage";
import { placeholder } from "@codemirror/view";
import { t, language } from "./i18n";
import { acceptCompletion, autocompletion, closeCompletion } from "@codemirror/autocomplete";
import { PostgreSQL } from "@codemirror/lang-sql";
import { PreferencesContext } from "./preferences";
import { indentUnit, syntaxHighlighting } from "@codemirror/language";
import { editorPhrases } from "./pt-BR";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { basicSetup } from "codemirror";
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { CatalogScope } from "./catalog";
import { createSqlCompletion, sqlKeywordCompletion } from "./sqlCompletion";
import { statementAtCursor } from "./sqlStatement";
import type { Theme } from "./theme";
import { menuPoint, type MenuPoint } from "./ContextMenu";

const darkEditorTheme = EditorView.theme({}, { dark: true });

export const exampleSql = language() === "en" ? `-- Sample query
SELECT
    current_database() AS database_name,
    current_user AS user_name,
    now() AS current_time_stamp,
    version() AS server_version;` : `-- Consulta de exemplo
SELECT
    current_database() AS banco,
    current_user AS usuario,
    now() AS horario,
    version() AS versao;`;

export type SqlExecutionScope = "statement" | "script";

export function sqlRange(view: EditorView, scope: SqlExecutionScope = "statement") {
  const { from, to, empty } = view.state.selection.main;
  if (scope === "statement" && !empty) return {sql:view.state.sliceDoc(from,to), start:from};
  const sql = view.state.doc.toString();
  if (scope === "script") return {sql,start:0};
  const statement = statementAtCursor(sql, from);
  return {sql:statement ? sql.slice(statement.from, statement.to) : "", start:statement?.from ?? 0};
}

export function SqlEditor({ snippets, onCursor, onReady, onRun, onMenu, onDocumentChange, onFindObject, onGoToDefinition, active, initialSql, theme, catalogScope, catalogRevision }: {
  onMenu: (point: MenuPoint) => void;
  onReady: (view: EditorView | null) => void;
  onRun: (range: ReturnType<typeof sqlRange>) => void;
  snippets: LibraryEntry[];
  onCursor: (line: number, column: number) => void;
  onDocumentChange: () => void;
  onFindObject: () => boolean;
  onGoToDefinition: (editor: EditorView) => boolean;
  active: boolean;
  initialSql: string;
  theme: Theme;
  catalogScope?: CatalogScope;
  catalogRevision?: number;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(null);
  const { size, font, wrap, suggest, indent } = useContext(PreferencesContext);
  const options = useRef(new Compartment()).current;
  const completion = useRef(new Compartment()).current;
  const locale = language();
  const localization = useRef(new Compartment()).current;
  const appearance = useRef(new Compartment()).current;
  const readTheme = useEffectEvent(() => theme);
  const ready = useEffectEvent(onReady);
  const run = useEffectEvent(onRun);
  const cursor = useEffectEvent(onCursor);
  const documentChanged = useEffectEvent(onDocumentChange);
  const findObject = useEffectEvent(onFindObject);
  const goToDefinition = useEffectEvent(onGoToDefinition);

  useEffect(() => {
    const view = new EditorView({
      parent: mount.current!,
      doc: initialSql,
      extensions: [
        basicSetup,
        options.of([]),
        PostgreSQL.extension,
        syntaxHighlighting(classHighlighter),
        appearance.of(readTheme() === "dark" ? darkEditorTheme : []),
        PostgreSQL.language.data.of({ autocomplete: sqlKeywordCompletion }),
        completion.of([]),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            documentChanged();
            queueMicrotask(() => { if (editor.current === update.view) clearDiagnostic(update.view); });
          }
          if (update.docChanged || update.selectionSet) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            cursor(line.number, head - line.from + 1);
          }
        }),
        localization.of([]),
        Prec.highest(keymap.of([
          { key: "Tab", run: acceptCompletion },
          { key: "Mod-k", run: () => findObject() },
          { key: "Mod-b", run: (editor) => goToDefinition(editor) },
          {
            key: "Mod-Enter",
            run: (editor) => {
              run(sqlRange(editor));
              return true;
            },
          },
          {
            key: "Mod-Shift-Enter",
            run: (editor) => {
              run(sqlRange(editor, "script"));
              return true;
            },
          },
        ])),
      ],
    });
    editor.current = view;
    ready(view);
    return () => {
      view.destroy();
      editor.current = null;
      ready(null);
    };
  }, [appearance, completion, initialSql, localization, options]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    closeCompletion(view);
    view.dispatch({ effects: options.reconfigure([
      EditorState.tabSize.of(indent),
      indentUnit.of(" ".repeat(indent)),
      wrap ? EditorView.lineWrapping : [],
      autocompletion({ activateOnTyping: suggest }),
    ]) });
    view.requestMeasure();
  }, [options, indent, wrap, suggest, font, size]);

  useEffect(() => {
    editor.current?.dispatch({ effects: localization.reconfigure([
      placeholder(t("Ctrl+Enter to run · Shift+Alt+F to format · Ctrl+Shift+P for commands")),
      EditorState.phrases.of(locale === "en" ? {} : editorPhrases),
      EditorView.contentAttributes.of({ "aria-label": t("SQL editor"), spellcheck: "false" }),
    ]) });
  }, [localization, locale]);

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: appearance.reconfigure(theme === "dark" ? darkEditorTheme : []) });
  }, [appearance, theme]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    closeCompletion(view);
    view.dispatch({ effects: completion.reconfigure([
        editorAssistance(catalogScope, snippets),
        catalogScope ? PostgreSQL.language.data.of({ autocomplete: createSqlCompletion(catalogScope) }) : [],
      ]) });
  }, [completion, catalogScope, catalogRevision, snippets, locale]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    if (active) view.requestMeasure();
    else closeCompletion(view);
  }, [active]);

  return <div className="editor" ref={mount} style={{ "--editor-size": size + "px", "--editor-font": font + ", monospace" } as React.CSSProperties}
    onMouseDown={event => {
      if (event.button === 2 && !(event.target as Element).closest(".cm-panels")) event.preventDefault();
    }}
    onContextMenu={event => {
      const view = editor.current;
      if (!view || !active || (event.target as Element).closest(".cm-panels")) return;
      closeCompletion(view);
      view.focus();
      if (event.button === 2 && view.state.selection.main.empty) {
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos !== null) view.dispatch({ selection: { anchor: pos } });
      }
      onMenu(menuPoint(event, view.contentDOM));
    }} />;
}
