import { t } from "./i18n";
export type Schema = { oid: number; name: string };
export type Relation = { oid: number; schemaOid: number; name: string; kind: "r" | "p" | "f" | "v" | "m" };
export type RelationTarget = { bulkColumns?: Column[]; importRows?:boolean; filters?: {column:number;operator:"equals";value:string}[]; schema: string; name: string };
export type Column = { number: number; name: string; dataType: string; notNull: boolean };
export type CatalogRelation = Relation & { schema: string };
export type ForeignKey = { name: string; fromOid: number; toOid: number; fromColumns: string[]; toColumns: string[] };
export type RelationDetails = {
  schema: string;
  name: string;
  kind: Relation["kind"];
  columns: (Column & { defaultValue: string | null })[];
  constraints: { name: string; kind: string; definition: string; columnNumbers: number[] | null }[];
  indexes: { name: string; definition: string; valid: boolean }[];
  ddl: string;
};

export type CompletionCatalog = {
  schemas: Schema[];
  relations: Relation[];
  searchPath: string[];
  quotedKeywords: string[];
};

export const relationTypes = {
  get r() { return t("Table"); },
  get p() { return t("Partitioned table"); },
  get f() { return t("Foreign table"); },
  v: "View",
  get m() { return t("Materialized view"); },
};
export type CatalogScope = { tabId: number; connectionId: string };

