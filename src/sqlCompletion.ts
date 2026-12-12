import type { Completion, CompletionContext, CompletionSource } from "@codemirror/autocomplete";
import { keywordCompletionSource, PostgreSQL } from "@codemirror/lang-sql";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { invoke } from "@tauri-apps/api/core";
import { relationTypes, type CatalogRelation, type CatalogScope, type Column, type CompletionCatalog, type ForeignKey } from "./catalog";
type RelationReference = { relation: CatalogRelation; name: string; qualifier: string[]; aliased?: boolean };
type RelationSite = {
  from: number; to: number; referenceEnd: number; path: string[]; alias?: string;
  join: boolean; condition?: { from: number; kind: string };
};

const identifier = /"(?:[^"]|"")*"?|[a-z_\u0080-\uffff][\w$\u0080-\uffff]*/gi;
const relationKeywords = new Set(["from", "join", "update", "into", "table"]);
const clauseKeywords = new Set([
  ...relationKeywords, "as", "cross", "delete", "except", "fetch", "for",
  "full", "group", "having", "inner", "intersect", "left", "limit", "natural",
  "offset", "on", "order", "outer", "returning", "right", "select", "set",
  "union", "using", "values", "where", "window",
]);

const completeKeyword = keywordCompletionSource(PostgreSQL);

export const sqlKeywordCompletion: CompletionSource = (context) => {
  const node = syntaxTree(context.state).resolveInner(context.pos, -1);
  if (node.name === "." || node.parent?.name === "CompositeIdentifier") return null;
  return completeKeyword(context);
};

function foldIdentifier(name: string) {
  return name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function readIdentifier(text: string) {
  if (!text.startsWith('"')) return foldIdentifier(text);
  const closed = /^"(?:[^"]|"")*"$/.test(text);
  return text.slice(1, closed ? -1 : undefined).replaceAll('""', '"');
}

function isIdentifier(node: SyntaxNode) {
  return node.name === "Identifier" || node.name === "QuotedIdentifier" || node.name === "Keyword";
}

function completionTarget(context: CompletionContext, node: SyntaxNode) {
  const composite = node.parent?.name === "CompositeIdentifier" ? node.parent : null;
  let start = composite?.from ?? (isIdentifier(node) ? node.from : context.pos);
  for (let previous = (composite ?? node).prevSibling; previous?.name === "QuotedIdentifier" && previous.to === start; previous = previous.prevSibling) {
    start = previous.from;
  }
  const text = context.state.sliceDoc(start, context.pos);
  const parts = [...text.matchAll(identifier)];
  const last = parts.at(-1);
  const fragment = last && !text.slice(last.index + last[0].length).includes(".") ? parts.pop() : undefined;
  return {
    from: fragment ? start + fragment.index : context.pos,
    to: fragment && isIdentifier(node) ? node.to : context.pos,
    prefix: fragment ? readIdentifier(fragment[0]) : "",
    quoted: fragment?.[0].startsWith('"') ?? false,
    parents: parts.map((part) => readIdentifier(part[0])),
  };
}

function statementScope(node: SyntaxNode, state: EditorState) {
  for (let scope: SyntaxNode | null = node; scope; scope = scope.parent) {
    if (scope.name === "Statement") return scope;
    if (scope.name === "Parens" && /^\s*\(\s*(select|with)\b/i.test(
      state.sliceDoc(scope.from, Math.min(scope.to, scope.from + 100)),
    )) return scope;
  }
  return null;
}

function scopeAt(state: EditorState, node: SyntaxNode, position: number) {
  const scope = statementScope(node, state);
  if (scope) return scope;
  const preceding = syntaxTree(state).topNode.childBefore(position);
  if (preceding?.name === "Statement" && preceding.lastChild?.name !== ";" &&
    !state.sliceDoc(preceding.to, position).trim()) return preceding;
  return null;
}

function relationSites(scope: SyntaxNode | null, state: EditorState, position: number) {
  const sites: RelationSite[] = [];
  const text = (node: SyntaxNode) => state.sliceDoc(node.from, node.to);
  const keyword = (node: SyntaxNode) => node.name === "Keyword" ? text(node).toLowerCase() : "";
  let inFrom = false;
  for (let node = scope?.firstChild; node; node = node.nextSibling) {
    const word = keyword(node);
    if (word === "from") inFrom = true;
    else if (["where", "group", "having", "order", "limit", "returning", "union", "intersect", "except"].includes(word)) inFrom = false;
    if (!relationKeywords.has(word) && !(inFrom && node.name === "Punctuation" && text(node) === ",")) continue;
    const previous = node.prevSibling;
    const beforePrevious = previous?.prevSibling;
    const join = word === "join" && !(previous && ["cross", "natural"].includes(keyword(previous))) &&
      !(beforePrevious && keyword(beforePrevious) === "natural") &&
      !(beforePrevious?.prevSibling && keyword(beforePrevious.prevSibling) === "natural");

    let target = node.nextSibling;
    if (target && ["only", "lateral"].includes(keyword(target))) target = target.nextSibling;
    const hasTarget = target && (
      target.name === "CompositeIdentifier" || (isIdentifier(target) && !clauseKeywords.has(keyword(target)))
    );
    if (!hasTarget || !target) {
      const to = target?.from ?? Math.max(scope!.to, position);
      sites.push({ from: node.to, to, referenceEnd: to, path: [], join });
      continue;
    }
    let end = target;
    // The SQL parser splits identifiers containing a doubled quote into adjacent nodes.
    while (end.nextSibling?.name === "QuotedIdentifier" && end.to === end.nextSibling.from) end = end.nextSibling;
    const path = [...state.sliceDoc(target.from, end.to).matchAll(identifier)].map(([part]) => readIdentifier(part));
    let following = end.nextSibling;
    if (following && keyword(following) === "as") following = following.nextSibling;
    const aliasNode = following && isIdentifier(following) && !clauseKeywords.has(keyword(following)) ? following : undefined;
    let aliasEnd = aliasNode;
    while (aliasEnd?.nextSibling?.name === "QuotedIdentifier" && aliasEnd.to === aliasEnd.nextSibling.from) aliasEnd = aliasEnd.nextSibling;
    const after = aliasEnd?.nextSibling ?? end.nextSibling;
    const condition = after && ["on", "using"].includes(keyword(after)) ? { from: after.to, kind: keyword(after) } : undefined;
    sites.push({
      from: node.to,
      to: end.to,
      referenceEnd: aliasEnd?.to ?? end.to,
      path,
      alias: aliasNode && aliasEnd ? readIdentifier(state.sliceDoc(aliasNode.from, aliasEnd.to)) : undefined,
      join,
      condition,
    });
  }
  return sites;
}

function commonTableNames(scope: SyntaxNode | null, state: EditorState) {
  const names = new Set<string>();
  const text = (node: SyntaxNode) => state.sliceDoc(node.from, node.to);
  for (let parent = scope; parent; parent = parent.parent) {
    let node = parent.firstChild;
    if (node?.name === "(") node = node.nextSibling;
    if (!node || text(node).toLowerCase() !== "with") continue;
    node = node.nextSibling;
    if (node && text(node).toLowerCase() === "recursive") node = node.nextSibling;
    while (node && isIdentifier(node)) {
      const start = node.from;
      while (node.nextSibling?.name === "QuotedIdentifier" && node.to === node.nextSibling.from) node = node.nextSibling;
      names.add(readIdentifier(state.sliceDoc(start, node.to)));
      node = node.nextSibling;
      if (node?.name === "Parens") node = node.nextSibling;
      if (!node || text(node).toLowerCase() !== "as") break;
      node = node.nextSibling;
      while (node && ["not", "materialized"].includes(text(node).toLowerCase())) node = node.nextSibling;
      if (node?.name !== "Parens" || !node.nextSibling || text(node.nextSibling) !== ",") break;
      node = node.nextSibling.nextSibling;
    }
  }
  return names;
}

export function loadCatalog(scope: CatalogScope) {
  return invoke<CompletionCatalog>("completion_catalog", { scope }).then((catalog) => {
    const schemas = new Map(catalog.schemas.map((schema) => [schema.oid, schema.name]));
    const relations = new Map<string, Map<string, CatalogRelation>>();
    const byOid = new Map<number, CatalogRelation>();
    for (const name of schemas.values()) relations.set(name, new Map());
    for (const relation of catalog.relations) {
      const schema = schemas.get(relation.schemaOid);
      if (schema !== undefined) {
        const entry = { ...relation, schema };
        relations.get(schema)!.set(relation.name, entry);
        byOid.set(relation.oid, entry);
      }
    }
    return { relations, byOid, searchPath: catalog.searchPath, keywords: new Set(catalog.quotedKeywords) };
  }).catch(() => null);
}

type Catalog = NonNullable<Awaited<ReturnType<typeof loadCatalog>>>;

function findRelation(catalog: Catalog, path: string[], ctes: Set<string>) {
  if (path.length === 2) return catalog.relations.get(path[0])?.get(path[1]);
  if (path.length !== 1 || ctes.has(path[0])) return undefined;
  for (const schema of catalog.searchPath) {
    const relation = catalog.relations.get(schema)?.get(path[0]);
    if (relation) return relation;
  }
}

function relationReference(catalog: Catalog, site: RelationSite, ctes: Set<string>): RelationReference | undefined {
  const relation = findRelation(catalog, site.path, ctes);
  return relation ? { relation, name: site.alias ?? relation.name, qualifier: site.alias ? [site.alias] : site.path, aliased: site.alias !== undefined } : undefined;
}

function joinPredicates(key: ForeignKey, left: RelationReference, right: RelationReference, quote: (part: string) => string) {
  const from = left.qualifier.map((part) => quote(part)).join(".");
  const to = right.qualifier.map((part) => quote(part)).join(".");
  const pairs = [];
  if (key.fromOid === left.relation.oid && key.toOid === right.relation.oid) pairs.push([key.fromColumns, key.toColumns]);
  if (key.toOid === left.relation.oid && key.fromOid === right.relation.oid) pairs.push([key.toColumns, key.fromColumns]);
  return pairs.map(([leftColumns, rightColumns]) => leftColumns.map((column, index) =>
    `${from}.${quote(column)} = ${to}.${quote(rightColumns[index])}`).join(" AND "));
}

export function createSqlCompletion(scope: CatalogScope): CompletionSource {
  // One cache per tab connection, discarded when the tab reconnects or refreshes.
  let metadata: ReturnType<typeof loadCatalog> | undefined;
  const columnCache = new Map<number, Promise<Column[]>>();
  const foreignKeyCache = new Map<string, Promise<ForeignKey[]>>();

  function columns(relation: CatalogRelation) {
    let load = columnCache.get(relation.oid);
    if (!load) {
      load = invoke<Column[]>("list_columns", { scope, oid: relation.oid }).catch(() => []);
      columnCache.set(relation.oid, load);
    }
    return load;
  }

  function foreignKeys(references: RelationReference[]) {
    const oids = [...new Set(references.map(({ relation }) => relation.oid))].sort((a, b) => a - b);
    const key = oids.join(",");
    let load = foreignKeyCache.get(key);
    if (!load) {
      load = invoke<ForeignKey[]>("relation_foreign_keys", { scope, oids }).catch(() => {
        foreignKeyCache.delete(key);
        return [];
      });
      foreignKeyCache.set(key, load);
    }
    return load;
  }

  return async (context) => {
    const node = syntaxTree(context.state).resolveInner(context.pos, -1);
    if (/String|Comment/.test(node.name)) return null;
    const target = completionTarget(context, node);
    const statement = scopeAt(context.state, node, context.pos);
    const sites = relationSites(statement, context.state, context.pos);
    const activeSite = sites.filter((site) => site.from <= target.from && site.to >= context.pos).at(-1);
    const onSite = sites.filter(({ join, condition }) => join && condition?.kind === "on" &&
      condition.from < context.pos && !context.state.sliceDoc(condition.from, context.pos).trim()).at(-1);
    const expectsRelation = activeSite !== undefined;
    if (!context.explicit && !target.prefix && !target.quoted && !target.parents.length && !expectsRelation && !onSite) return null;

    const catalog = await (metadata ??= loadCatalog(scope));
    if (!catalog || context.aborted) return null;
    const { relations, keywords } = catalog;
    const ctes = commonTableNames(statement, context.state);
    const quote = (name: string, force = false) => force || !/^[a-z_][a-z_0-9$]*$/.test(name) || keywords.has(name)
      ? `"${name.replaceAll('"', '""')}"` : name;
    const reference = (site: RelationSite) => relationReference(catalog, site, ctes);
    const references = sites.map(reference).filter((item): item is RelationReference => item !== undefined);
    const options: Completion[] = [];
    const seen = new Set<string>();
    function add(name: string, type: string, detail: string, path = [name]) {
      const candidate = target.quoted ? name : foldIdentifier(name);
      if (!candidate.startsWith(target.prefix)) return;
      const apply = path.map((part, index) => quote(part, target.quoted && index === path.length - 1)).join(".");
      const key = `${type}:${apply}`;
      if (seen.has(key)) return;
      seen.add(key);
      options.push({ label: name, type, detail, apply });
    }

    const joinSite = onSite ?? (activeSite?.join && !activeSite.condition && !activeSite.alias ? activeSite : undefined);
    if (joinSite) {
      const leftReferences = sites.filter((site) => site.from < joinSite.from).map(reference)
        .filter((item): item is RelationReference => item !== undefined);
      if (leftReferences.length) {
        const keys = await foreignKeys(leftReferences);
        const targetReference = onSite && reference(onSite);
        const occupied = new Set(leftReferences.map((item) => item.name));
        for (const left of leftReferences) {
          for (const key of keys) {
            const oid = key.fromOid === left.relation.oid ? key.toOid : key.toOid === left.relation.oid ? key.fromOid : undefined;
            const relation = oid !== undefined ? catalog.byOid.get(oid) : undefined;
            if (!relation || (onSite && targetReference?.relation.oid !== oid)) continue;
            if (!onSite && target.parents.length && (target.parents.length !== 1 || target.parents[0] !== relation.schema)) continue;
            if (!onSite && !(target.quoted ? relation.name : foldIdentifier(relation.name)).startsWith(target.prefix)) continue;
            let name = relation.name;
            // The partially typed table is not yet an existing reference for alias selection.
            for (let suffix = 2; occupied.has(name); suffix++) name = `${relation.name}_${suffix}`;
            const right = targetReference || { relation, name, qualifier: [name] };
            const relationName = [relation.schema, relation.name].map((part) => quote(part)).join(".");
            const insertedName = target.parents.length ? quote(relation.name, target.quoted)
              : `${quote(relation.schema)}.${quote(relation.name, target.quoted)}`;
            const alias = name === relation.name ? "" : ` AS ${quote(name)}`;
            for (const predicate of joinPredicates(key, left, right, quote)) {
              const apply = onSite ? predicate : `${insertedName}${alias} ON ${predicate}`;
              if (seen.has(apply)) continue;
              seen.add(apply);
              options.push({ label: onSite ? predicate : `${relationName}${alias} ON ${predicate}`,
                type: "class", detail: `FK · ${key.name}`, apply, boost: 30 });
            }
          }
        }
        if (onSite && options.length) return context.aborted ? null : { from: context.pos, options, filter: false };
      }
    }

    if (target.parents.length) {
      const [parent] = target.parents;
      const schema = target.parents.length === 1 ? relations.get(parent) : undefined;
      const alias = target.parents.length === 1 && references.find((reference) => reference.name === parent);
      const relation = !expectsRelation && (alias ? alias.relation : schema ? undefined : findRelation(catalog, target.parents, ctes));
      if (relation) {
        for (const column of await columns(relation)) add(column.name, "property", column.dataType);
      } else if (schema) {
        for (const item of schema.values()) add(item.name, "class", relationTypes[item.kind]);
      }
    } else {
      if (!expectsRelation && references.length) {
        const lists = await Promise.all(references.map(async (reference) => ({ reference, columns: await columns(reference.relation) })));
        const counts = new Map<string, number>();
        for (const list of lists) {
          for (const column of list.columns) counts.set(column.name, (counts.get(column.name) ?? 0) + 1);
        }
        for (const { reference, columns } of lists) {
          for (const column of columns) {
            const ambiguous = (counts.get(column.name) ?? 0) > 1;
            const path = ambiguous ? [...reference.qualifier, column.name] : [column.name];
            const detail = ambiguous ? `${column.dataType} · ${reference.qualifier.join(".")}` : column.dataType;
            add(column.name, "property", detail, path);
          }
        }
      }
      for (const [schema, items] of relations) {
        add(schema, "namespace", "Schema");
        for (const item of items.values()) {
          const path = findRelation(catalog, [item.name], ctes)?.oid === item.oid ? [item.name] : [schema, item.name];
          add(item.name, "class", `${relationTypes[item.kind]} · ${schema}`, path);
        }
      }
    }

    if (context.aborted || options.length === 0) return null;
    return { from: target.from, to: target.to, options, filter: false };
  };
}

export async function resolveSqlDefinition(state: EditorState, scope: CatalogScope) {
  const position = state.selection.main.head;
  const tree = syntaxTree(state);
  const left = tree.resolveInner(position, -1);
  const right = tree.resolveInner(position, 1);
  const node = isIdentifier(left) || left.parent?.name === "CompositeIdentifier" ? left : right;
  if (!isIdentifier(node) && node.parent?.name !== "CompositeIdentifier") return;
  const statement = statementScope(node, state);
  if (!statement) return;
  const catalog = await loadCatalog(scope);
  if (!catalog) return;

  const ctes = commonTableNames(statement, state);
  const sites = relationSites(statement, state, position);
  const direct = sites.find((site) => site.path.length && site.from <= node.from && position <= site.referenceEnd);
  if (direct) {
    const relation = findRelation(catalog, direct.path, ctes);
    return relation && { relation };
  }

  let start = node.parent?.name === "CompositeIdentifier" ? node.parent : node;
  for (let previous = start.prevSibling; previous && previous.to === start.from &&
    (previous.name === "QuotedIdentifier" || previous.name === "CompositeIdentifier"); previous = start.prevSibling) start = previous;
  let end = node.parent?.name === "CompositeIdentifier" ? node.parent : node;
  while (end.nextSibling?.name === "QuotedIdentifier" && end.to === end.nextSibling.from) end = end.nextSibling;
  const path = [...state.sliceDoc(start.from, end.to).matchAll(identifier)].map(([part]) => readIdentifier(part));
  const column = path.pop();
  if (!column) return;

  // Prefer the innermost scope, including when the column belongs to a correlated subquery.
  for (let current: SyntaxNode | null = statement; current; current = current.parent && statementScope(current.parent, state)) {
    const references = relationSites(current, state, position).map((site) => relationReference(catalog, site, ctes))
      .filter((item): item is RelationReference => item !== undefined);
    if (path.length) {
      const matches = references.filter(({ name, relation, aliased }) => path.length === 1 ? name === path[0]
        : !aliased && path.length === 2 && relation.schema === path[0] && relation.name === path[1]);
      if (matches.length) return matches.length === 1 ? { relation: matches[0].relation, column } : undefined;
    } else if (references.length) {
      const matches = await Promise.all(references.map(async ({ relation }) => ({ relation,
        columns: await invoke<Column[]>("list_columns", { scope, oid: relation.oid }),
      })));
      const candidates = matches.filter((entry) => entry.columns.some(({ name }) => name === column));
      if (candidates.length) return candidates.length === 1 ? { relation: candidates[0].relation, column } : undefined;
    }
  }
}
