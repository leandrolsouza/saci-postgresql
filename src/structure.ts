import { ident, qualified } from "./gridTools";
import { t } from "./i18n";

export type Field = {
  number: number;
  name: string;
  type: string;
  required: boolean;
  default: string;
  comment: string;
  generated: boolean;
  removed?: boolean;
};
export type Group = "constraints" | "indexes" | "triggers";
type Existing = { name: string; definition: string; locked: boolean; kind?: string; mode?: string; removed?: boolean };
export type Structure = {
  database: string;
  schema: string;
  name: string;
  comment: string;
  columns: Field[];
} & Record<Group, Existing[]>;
export type Snapshot = { table: Structure; readOnly: boolean; requireName: boolean };

export function newObject(group: Group, schema: string) {
  return {
    group,
    name: "",
    kind: "UNIQUE",
    columns: [] as number[],
    references: {} as Record<number, string>,
    schema,
    target: "",
    check: "",
    unique: false,
    timing: "BEFORE",
    events: ["INSERT"],
    onDelete: "NO ACTION",
  };
}
export type Addition = ReturnType<typeof newObject>;

function literal(value: string) {
  return value ? "'" + value.replaceAll("'", "''") + "'" : "NULL";
}

export function changes(original: Structure, draft: Structure, additions: Addition[]) {
  const table = qualified(original);
  const alter = "ALTER TABLE " + table + " ";
  const sql: string[] = [];
  function validateName(value: string) {
    if (!value.trim() || new TextEncoder().encode(value).length > 63 || value.includes("\0"))
      throw Error(t("Enter a name of 1 to 63 bytes."));
    return ident(value);
  }
  function expression(value: string) {
    if (!value.trim() || value.includes("\0")) throw Error(t("Complete the SQL expression or type."));
    return value;
  }
  const names = new Set<string>();
  for (const c of draft.columns.filter((c) => !c.removed)) {
    if (names.has(c.name)) throw Error(t("Duplicate column name."));
    names.add(c.name);
  }
  for (const trigger of draft.triggers) {
    if (trigger.removed) sql.push("DROP TRIGGER " + ident(trigger.name) + " ON " + table);
    else if (trigger.mode !== original.triggers.find((x) => x.name === trigger.name)?.mode) {
      const mode =
        trigger.mode === "D"
          ? "DISABLE"
          : trigger.mode === "A"
            ? "ENABLE ALWAYS"
            : trigger.mode === "R"
              ? "ENABLE REPLICA"
              : "ENABLE";
      sql.push(alter + mode + " TRIGGER " + ident(trigger.name));
    }
  }
  for (const key of draft.constraints
    .filter((x) => x.removed)
    .sort((a, b) => Number(b.kind === "f") - Number(a.kind === "f")))
    sql.push(alter + "DROP CONSTRAINT " + ident(key.name));
  for (const i of draft.indexes.filter((x) => x.removed))
    sql.push("DROP INDEX " + ident(original.schema) + "." + ident(i.name));
  for (const c of draft.columns.filter((c) => c.removed && c.number > 0))
    sql.push(alter + "DROP COLUMN " + ident(original.columns.find((x) => x.number === c.number)!.name));
  for (const c of draft.columns.filter((c) => !c.removed)) {
    const old = original.columns.find((x) => x.number === c.number);
    const name = validateName(c.name);
    const change = alter + "ALTER COLUMN " + name;
    if (!old) {
      sql.push(
        alter +
          "ADD COLUMN " +
          name +
          " " +
          expression(c.type) +
          (c.default ? " DEFAULT " + expression(c.default) : "") +
          (c.required ? " NOT NULL" : ""),
      );
    } else {
      if (old.name !== c.name) sql.push(alter + "RENAME COLUMN " + ident(old.name) + " TO " + name);
      const reset = old.default !== c.default && !!old.default && (!c.default || c.type !== old.type);
      if (reset) sql.push(change + " DROP DEFAULT");
      if (c.type !== old.type) sql.push(change + " TYPE " + expression(c.type));
      if (c.default !== old.default && c.default) sql.push(change + " SET DEFAULT " + expression(c.default));
      if (c.required !== old.required) sql.push(change + (c.required ? " SET" : " DROP") + " NOT NULL");
    }
    if (c.comment !== (old?.comment ?? ""))
      sql.push("COMMENT ON COLUMN " + table + "." + name + " IS " + literal(c.comment));
  }
  if (draft.comment !== original.comment) sql.push("COMMENT ON TABLE " + table + " IS " + literal(draft.comment));

  const foreign = (a: Addition) => a.group === "constraints" && a.kind === "FOREIGN KEY";
  for (const a of [...additions].sort((a, b) => Number(foreign(a)) - Number(foreign(b)))) {
    const name = validateName(a.name);
    const target = () => validateName(a.schema) + "." + validateName(a.target);
    if (a.group === "triggers") {
      if (!a.events.length) throw Error(t("Select a trigger event."));
      sql.push(
        "CREATE TRIGGER " +
          name +
          " " +
          a.timing +
          " " +
          a.events.join(" OR ") +
          " ON " +
          table +
          " FOR EACH ROW EXECUTE FUNCTION " +
          target() +
          "()",
      );
      continue;
    }
    const constraint = alter + "ADD CONSTRAINT " + name + " ";
    if (a.group === "constraints" && a.kind === "CHECK") {
      sql.push(constraint + "CHECK (" + expression(a.check) + ")");
      continue;
    }
    if (!a.columns.length) throw Error(t("Select at least one column."));
    const columns = a.columns
      .map((id) => {
        const field = draft.columns.find((c) => !c.removed && c.number === id);
        if (!field) throw Error(t("A selected column was removed."));
        return ident(field.name);
      })
      .join(", ");
    if (a.group === "indexes") {
      sql.push("CREATE " + (a.unique ? "UNIQUE " : "") + "INDEX " + name + " ON " + table + " (" + columns + ")");
    } else {
      const ref = foreign(a)
        ? " REFERENCES " +
          target() +
          " (" +
          a.columns.map((id) => validateName(a.references[id] ?? "")).join(", ") +
          ") ON DELETE " +
          a.onDelete
        : "";
      sql.push(constraint + a.kind + " (" + columns + ")" + ref);
    }
  }
  return sql;
}
