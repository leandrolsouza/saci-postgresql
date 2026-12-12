import { redo, redoDepth, selectAll, undo, undoDepth } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { Clipboard, Copy, Redo2, Scissors, SquareDashed, Undo2 } from "lucide-react";
import type { MenuAction } from "./ContextMenu";
import { t } from "./i18n";

export function editActions(view: EditorView, notify: (message: string) => void): (MenuAction | null)[] {
  const { state } = view;
  const selected = state.selection.ranges.some(range => !range.empty);
  async function clipboard(action: "copy" | "cut" | "paste") {
    try {
      let insert = "";
      if (action === "paste") {
        insert = await navigator.clipboard.readText();
        if (!insert) return;
      } else {
        await navigator.clipboard.writeText(state.selection.ranges.map(range =>
          state.sliceDoc(range.from, range.to)).join(state.lineBreak));
        if (action === "copy") return;
      }
      // The clipboard permission prompt can outlive the tab or selection.
      if (!view.dom.isConnected || !view.hasFocus || view.state.doc !== state.doc ||
          !view.state.selection.eq(state.selection)) return;
      view.dispatch(state.replaceSelection(insert), {
        userEvent: action === "cut" ? "delete.cut" : "input.paste", scrollIntoView: true,
      });
    } catch {
      notify(action === "paste" ? t("Paste failed. Use Ctrl+V in the editor.") : t("Copy failed"));
    }
  }

  return [
    { label: t("Undo"), icon: Undo2, hint: "Ctrl+Z", disabled: !undoDepth(state), run: () => undo(view) },
    { label: t("Redo"), icon: Redo2, hint: "Ctrl+Y", disabled: !redoDepth(state), run: () => redo(view) },
    null,
    { label: t("Cut"), icon: Scissors, hint: "Ctrl+X", disabled: !selected, run: () => clipboard("cut") },
    { label: t("Copy"), icon: Copy, hint: "Ctrl+C", disabled: !selected, run: () => clipboard("copy") },
    { label: t("Paste"), icon: Clipboard, hint: "Ctrl+V", run: () => clipboard("paste") },
    { label: t("Select all"), icon: SquareDashed, hint: "Ctrl+A", run: () => selectAll(view) },
  ];
}
