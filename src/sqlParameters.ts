import { sqlTokens } from "./sqlStatement";

export type Kind = "auto" | "text" | "number" | "date" | "boolean";
export type Field = { name: string; kind: Kind; value: string; nullable: boolean };

function describe(name: string, tail: string): Field {
  const hint = /^\s*\/\*\s*(auto|text|number|date|boolean)(?:=([^*]*))?\s*\*\//i.exec(tail);
  const cast = /^\s*::\s*(date|bool(?:ean)?|numeric|decimal|int(?:eger|2|4|8)?|bigint|smallint|real|float[48]?|text)\b/i.exec(tail)?.[1].toLowerCase();
  let kind = hint?.[1].toLowerCase() as Kind | undefined;
  if (!kind && cast) kind = cast === "date" || cast === "text" ? cast : cast.startsWith("bool") ? "boolean" : "number";
  if (!kind && /^(inicio|fim|data|date|start_date|end_date|data_\w+)$/i.test(name)) kind = "date";
  return { name, kind: kind ?? "auto", value: hint?.[2]?.trim() ?? "", nullable: false };
}

export function parseParameters(source: string) {
  const fields: Field[] = [];
  const indexes = new Map<string, number>();
  const edits: { index: number; end: number; marker: string }[] = [];
  let positional = false;
  let terminated = false;
  let multiple = false;
  const subscripts: boolean[] = [];
  let previous = "";
  let last = -1;
  for (const { token, index } of sqlTokens(source)) {
    if (token === "/*" || token.startsWith("--") || /^\s/.test(token)) continue;
    last = index;
    if (token === ";") terminated = true;
    else if (terminated) multiple = true;
    // Preserve PostgreSQL slices such as items[1:upper] and allow ARRAY[:a, :b].
    if (token === "[") subscripts.push(previous.toUpperCase() !== "ARRAY" && previous !== "[" && previous !== ",");
    if (token === "]") subscripts.pop();
    previous = token;
    if (token === "$" && /\d/.test(source[index + 1] ?? "")) positional = true;
    if (token !== ":" || source[index - 1] === ":" || subscripts.at(-1)) continue;
    const name = /^[a-z_\u0080-\uFFFF][\w\u0080-\uFFFF]*/i.exec(source.slice(index + 1))?.[0];
    if (!name) continue;
    const end = index + name.length + 1;
    if (!indexes.has(name)) indexes.set(name, fields.push(describe(name, source.slice(end))));
    edits.push({ index, end, marker: "$" + indexes.get(name) });
  }
  let sql = "";
  let offset = 0;
  for (const { index, end, marker } of edits) {
    sql += source.slice(offset, index) + marker;
    offset = end;
  }
  // A trailing comment may follow the terminator when running a selection.
  sql += source.slice(offset, fields.length && source[last] === ";" ? last : undefined);
  function originalPosition(position: number) {
    let point = Array.from(sql).slice(0, position - 1).join("").length;
    for (const { index, end, marker } of edits) {
      if (point < index) break;
      if (point < index + marker.length) { point = index; break; }
      point += end - index - marker.length;
    }
    return Array.from(source.slice(0, point)).length + 1;
  }
  return { sql, fields, multiple: multiple && fields.length > 0, mixed: positional && fields.length > 0, originalPosition };
}
