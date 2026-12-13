export type Change = {
  kind: string;
  parent: string;
  name: string;
  source: string | null;
  target: string | null;
  risk: number;
  steps: [number, string][];
  requires: number[];
  refs: string[];
  manual: boolean;
  renameFrom?: number;
};
export type Comparison = { prefix: string; changes: Change[]; revision?: string };

export function status(c: Change) {
  return c.source === c.target ? "equal" : c.source === null ? "remove" : c.target === null ? "add" : "alter";
}

export function label(c: Change) {
  return [c.parent, c.name].filter(Boolean).join(".");
}

// Resolve dependencies before sorting by SQL phase. Same-phase views retain topological order.
export function migration(result: Comparison, selected: Set<number>, title: string) {
  const ordered: number[] = [];
  const seen = new Set<number>();
  const visiting = new Set<number>();
  const missing = new Set<number>();
  function visit(id: number) {
    if (seen.has(id)) return;
    const change = result.changes[id];
    if (visiting.has(id) || !selected.has(id) || !change.steps.length) {
      missing.add(id);
      return;
    }
    visiting.add(id);
    change.requires.forEach(visit);
    visiting.delete(id);
    ordered.push(id);
    seen.add(id);
  }
  selected.forEach(visit);
  const steps = ordered.flatMap((id) => result.changes[id].steps).sort(([a], [b]) => a - b);
  const sql =
    missing.size || !steps.length
      ? ""
      : [
          "-- Saci PostgreSQL · " + title.replace(/[\r\n]/g, " "),
          result.prefix,
          ...steps.map(([, statement]) => statement + ";"),
          "COMMIT;",
        ].join("\n\n");
  const execution =
    sql && result.revision
      ? {
          revision: result.revision,
          ordered,
          preview: steps.map(([, statement]) => statement),
          renames: ordered.flatMap((id) => {
            const from = result.changes[id].renameFrom;
            return from === undefined ? [] : [[id, from]];
          }),
        }
      : undefined;
  return { sql, missing: [...missing], execution };
}

export function initialSelection(changes: Change[]) {
  const selected = new Set<number>();
  changes.forEach((c, i) => {
    if (c.steps.length && c.risk < 3) selected.add(i);
  });
  // Manual or destructive prerequisites never become selected implicitly.
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of selected) {
      if (changes[id].requires.some((dep) => !selected.has(dep))) {
        selected.delete(id);
        changed = true;
      }
    }
  }
  return selected;
}
