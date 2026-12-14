import { ContextMenu, menuPoint, type MenuPoint } from "./ContextMenu";
import {ExtraObjects,TableActions} from "./TableActions";
import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { ExplorerContext } from "./ExplorerPanel";
import { Star, KeyRound, Link2, Clock3, ChevronRight, Columns3, Eye, Folder, Info, Table2 } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { relationTypes, type CatalogRelation, type CatalogScope, type RelationDetails, type Relation, type RelationTarget, type Schema } from "./catalog";

export type ExplorerObjects = {
  onQuery?: (sql: string) => void;
  compareSchema?: (name:string)=>void;
  favorites?: RelationTarget[];
  current?: RelationTarget;
  recent: RelationTarget[];
  toggleFavorite: (item: RelationTarget) => void;
};
const Objects = createContext<ExplorerObjects | null>(null);
const same = (a: RelationTarget | undefined, b: RelationTarget) => a?.schema === b.schema && a.name === b.name;
type CatalogData<T> = { items: T } | { error: string };
const MenuContext=createContext<(r:CatalogRelation)=>void>(()=>{});
const ScopeContext = createContext<CatalogScope | null>(null);
const OpenRelationContext = createContext<((target: RelationTarget) => void) | undefined>(undefined);
const ShowRelationContext = createContext<((relation: CatalogRelation) => void) | undefined>(undefined);

function useCatalog<T>(command: string, oid?: number) {
  const [data, setData] = useState<CatalogData<T>>();
  const { tabId, connectionId } = useContext(ScopeContext)!;
  useEffect(() => {
    let active = true;
    invoke<T>(command, { scope: { tabId, connectionId }, oid }).then(
      (items) => { if (active) setData({ items }); },
      (error) => { if (active) setData({ error: String(error) }); },
    );
    return () => { active = false; };
  }, [command, oid, tabId, connectionId]);
  return data;
}

function CatalogContent<T>({ data, empty, children }: {
  data?: CatalogData<T[]>;
  empty: string;
  children: (items: T[]) => ReactNode;
}) {
  if (!data) return <p className="catalog-message" role="status">{t("Loading…")}</p>;
  if ("error" in data) return <p className="catalog-message catalog-error" role="alert">{data.error}</p>;
  if (data.items.length === 0) return <p className="catalog-message">{empty}</p>;
  return children(data.items);
}

function Branch({ name, title = name, icon, children, openData, showDetails,actions,target }: {
  name: string;
  title?: string;
  icon: ReactNode;
  children: ReactNode;
  openData?: () => void;
  showDetails?: () => void;
  actions?:(event:React.MouseEvent<HTMLElement>)=>void;
  target?: RelationTarget;
}) {
  const objects = useContext(Objects)!;
  const starred = target && objects.favorites?.some(item => same(item, target));
  const [open, setOpen] = useState(false);
  return (
    <li>
      <div className="catalog-node-row" data-current={target && same(objects.current, target)} onContextMenu={actions?e=>{e.preventDefault();actions(e)}:undefined}>
        <button className="catalog-node" type="button" aria-expanded={open} title={title}
          onClick={(event) => { if (!openData || event.detail < 2) setOpen(!open); }}
          onDoubleClick={openData}
          onKeyDown={openData || actions ? (event) => {
            if(event.shiftKey&&event.key==="F10"){event.preventDefault();event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(".catalog-actions")?.click();return}
            if (!openData || event.key !== "Enter") return;
            event.preventDefault();
            openData();
          } : undefined}>
          <ChevronRight className="catalog-chevron" size={13} aria-hidden="true" />
          {icon}<span>{name}</span>
        </button>
        {target && <button type="button" className="icon-button catalog-details-button catalog-star"
          aria-pressed={!!starred} title={t("Favorite")} aria-label={t("Favorite") + " · " + name}
          onClick={() => objects.toggleFavorite(target)}><Star size={13} fill={starred ? "currentColor" : "none"} /></button>}
        {actions&&<button type="button" className="icon-button catalog-details-button catalog-actions" aria-label={t("Actions for {0}",name)} onClick={actions}>⋯</button>}
        {showDetails && <button className="icon-button catalog-details-button" type="button"
          aria-label={t("Details for {0}", name)} aria-haspopup="dialog" title={t("Details and DDL")} onClick={showDetails}>
          <Info size={14} aria-hidden="true" />
        </button>}
      </div>
      {open && <div className="catalog-children">{children}</div>}
    </li>
  );
}

function RelationColumns({ oid }: { oid: number }) {
  const data = useCatalog<RelationDetails>("relation_details", oid);
  if (!data) return <p className="catalog-message" role="status">{t("Loading…")}</p>;
  if ("error" in data) return <p className="catalog-message catalog-error" role="alert">{data.error}</p>;
  const { columns, constraints } = data.items;
  if (!columns.length) return <p className="catalog-message">{t("No columns.")}</p>;
  const keys = (kind: string) => new Set(constraints.filter(key => key.kind === kind).flatMap(key => key.columnNumbers ?? []));
  const primary = keys("p"), foreign = keys("f");
  return <ul className="catalog-list" aria-label={t("Columns")}>
    {columns.map(column => {
      const pk = primary.has(column.number), fk = foreign.has(column.number);
      const label = [column.name, column.dataType, pk && t("Primary key"), fk && t("Foreign key"),
        column.notNull && "NOT NULL", column.defaultValue && "DEFAULT " + column.defaultValue].filter(Boolean).join(" · ");
      const Icon = pk ? KeyRound : fk ? Link2 : Columns3;
      return <li className="catalog-column" key={column.number} title={label} aria-label={label}>
        <Icon size={13} aria-hidden="true" className={pk ? "catalog-pk" : fk ? "catalog-fk" : ""} />
        <span>{column.name}</span>
        <small>{column.dataType.replace(/^character varying(?=\(|$)/, "varchar")
          .replace(/^timestamp with time zone$/, "timestamptz").replace(/^timestamp without time zone$/, "timestamp")}</small>
      </li>;
    })}
  </ul>;
}

function RelationGroup({ label, relations, schema, views = false }: {
  label: string;
  relations: Relation[];
  schema: string;
  views?: boolean;
}) {
  const { filter } = useContext(ExplorerContext);
  const menu=useContext(MenuContext);
  const openRelation = useContext(OpenRelationContext);
  const showRelation = useContext(ShowRelationContext);
  return (
    <details className="catalog-group" open hidden={filter !== "all" && filter !== (views ? "views" : "tables")}>
      <summary><ChevronRight size={12} />{label}<small>{relations.length}</small></summary>
      <ul className="catalog-list" aria-label={label}>
        {relations.map((relation) => (
          <Branch target={{schema, name: relation.name}} actions={()=>menu({...relation,schema})} key={relation.oid} name={relation.name}
            title={`${relationTypes[relation.kind]} · ${relation.name}${openRelation ? t(" · Double-click or press Enter to open data") : ""}`}
            openData={openRelation ? () => openRelation({ schema, name: relation.name }) : undefined}
            showDetails={showRelation ? () => showRelation({ ...relation, schema }) : undefined}
            icon={views ? <Eye size={14} aria-hidden="true" /> : <Table2 size={14} aria-hidden="true" />}>
            <RelationColumns oid={relation.oid} />
          </Branch>
        ))}
      </ul>
    </details>
  );
}

function SchemaRelations({ schema }: { schema: Schema }) {
  const data = useCatalog<Relation[]>("list_relations", schema.oid);
  return (
    <CatalogContent data={data} empty={t("No tables or views.")}>
      {(relations) => {
        const isView = (relation: Relation) => relation.kind === "v" || relation.kind === "m";
        const tables = relations.filter((relation) => !isView(relation));
        const views = relations.filter(isView);
        return (
          <>
            {tables.length > 0 && <RelationGroup label={t("Tables")} relations={tables} schema={schema.name} />}
            {views.length > 0 && <RelationGroup label="Views" relations={views} schema={schema.name} views />}
          </>
        );
      }}
    </CatalogContent>
  );
}

function SchemaList() {
  const compare = useContext(Objects)?.compareSchema;
  const [menu,setMenu] = useState<{point: MenuPoint; name:string}>();
  const data = useCatalog<Schema[]>("list_schemas");
  return (
    <CatalogContent data={data} empty={t("No schemas available.")}>
      {(schemas) => (
        <ul className="catalog-list" aria-label="Schemas">
          {menu && compare && <ContextMenu point={menu.point} label={menu.name} close={()=>setMenu(undefined)}
            items={[{label:t("Compare schemas"),run:()=>compare(menu.name)}]}/>}
          {schemas.map((schema) => (
            <Branch key={schema.oid} actions={compare && !schema.name.startsWith("pg_") && schema.name!=="information_schema" ? event=>setMenu({point:menuPoint(event),name:schema.name}):undefined} name={schema.name} icon={<Folder size={15} aria-hidden="true" />}>
              <SchemaRelations schema={schema} />
            </Branch>
          ))}
        </ul>
      )}
    </CatalogContent>
  );
}

function Shortcuts({ items, favorites = false }: { items: RelationTarget[]; favorites?: boolean }) {
  const open = useContext(OpenRelationContext);
  const objects = useContext(Objects)!;
  const Icon = favorites ? Star : Clock3;
  if (!items.length) return null;
  return <details className="catalog-shortcuts" open={favorites}>
    <summary><ChevronRight size={12}/><Icon size={13}/>{favorites ? t("Favorites") : t("Recent objects")}<small>{items.length}</small></summary>
    {items.map(item => {
      const label = item.schema + "." + item.name;
      return <div className="catalog-node-row" data-current={same(objects.current, item)} key={JSON.stringify([item.schema,item.name])}>
        <button className="catalog-node" title={label} disabled={!open} onClick={() => open?.(item)}>
          <Table2 size={13}/><span>{label}</span>
        </button>
        {favorites && <button className="icon-button catalog-details-button catalog-star" aria-pressed="true"
          aria-label={t("Favorite") + " · " + label} onClick={() => objects.toggleFavorite(item)}>
          <Star size={13} fill="currentColor" />
        </button>}
      </div>;
    })}
  </details>;
}

export function CatalogExplorer({ scope, revision, onRefresh, onOpenRelation, onShowRelation, ...objects }: ExplorerObjects & {
  onRefresh?: () => void;
  scope: CatalogScope;
  revision: number;
  onOpenRelation?: (target: RelationTarget) => void;
  onShowRelation?: (relation: CatalogRelation) => void;
}) {
  const [menu,setMenu]=useState<CatalogRelation>();
  return (
    <div className="catalog">
      <Objects.Provider value={objects}>
      {menu&&<TableActions onQuery={objects.onQuery} key={scope.connectionId + ":" + scope.tabId} scope={scope} relation={menu} refresh={onRefresh} open={onOpenRelation} details={onShowRelation} close={()=>setMenu(undefined)}/>}
      <MenuContext.Provider value={setMenu}>
      <ScopeContext.Provider value={scope}>
        <OpenRelationContext.Provider value={onOpenRelation}>
          <ShowRelationContext.Provider value={onShowRelation}>
            <Shortcuts items={objects.favorites ?? []} favorites />
            <Shortcuts items={objects.recent} />
            <SchemaList key={revision} />
            <ExtraObjects key={scope.connectionId+":"+revision} scope={scope}/>
          </ShowRelationContext.Provider>
        </OpenRelationContext.Provider>
      </ScopeContext.Provider></MenuContext.Provider>
      </Objects.Provider>
    </div>
  );
}
