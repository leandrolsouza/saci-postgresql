import {ExtraObjects,TableActions} from "./TableActions";
import { t } from "./i18n";
import { invoke } from "@tauri-apps/api/core";
import { ChevronRight, Columns3, Eye, Folder, Info, Table2 } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { relationTypes, type CatalogRelation, type CatalogScope, type Column, type Relation, type RelationTarget, type Schema } from "./catalog";

type CatalogData<T> = { items: T[] } | { error: string };
const MenuContext=createContext<(r:CatalogRelation)=>void>(()=>{});
const ScopeContext = createContext<CatalogScope | null>(null);
const OpenRelationContext = createContext<((target: RelationTarget) => void) | undefined>(undefined);
const ShowRelationContext = createContext<((relation: CatalogRelation) => void) | undefined>(undefined);

function useCatalog<T>(command: string, oid?: number) {
  const [data, setData] = useState<CatalogData<T>>();
  const { tabId, connectionId } = useContext(ScopeContext)!;
  useEffect(() => {
    let active = true;
    invoke<T[]>(command, { scope: { tabId, connectionId }, oid }).then(
      (items) => { if (active) setData({ items }); },
      (error) => { if (active) setData({ error: String(error) }); },
    );
    return () => { active = false; };
  }, [command, oid, tabId, connectionId]);
  return data;
}

function CatalogContent<T>({ data, empty, children }: {
  data?: CatalogData<T>;
  empty: string;
  children: (items: T[]) => ReactNode;
}) {
  if (!data) return <p className="catalog-message" role="status">{t("Loading…")}</p>;
  if ("error" in data) return <p className="catalog-message catalog-error" role="alert">{data.error}</p>;
  if (data.items.length === 0) return <p className="catalog-message">{empty}</p>;
  return children(data.items);
}

function Branch({ name, title = name, icon, children, openData, showDetails,actions }: {
  name: string;
  title?: string;
  icon: ReactNode;
  children: ReactNode;
  openData?: () => void;
  showDetails?: () => void;
  actions?:()=>void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <div className="catalog-node-row" onContextMenu={actions?e=>{e.preventDefault();actions()}:undefined}>
        <button className="catalog-node" type="button" aria-expanded={open} title={title}
          onClick={(event) => { if (!openData || event.detail < 2) setOpen(!open); }}
          onDoubleClick={openData}
          onKeyDown={openData ? (event) => {
            if(event.shiftKey&&event.key==="F10"){event.preventDefault();actions?.();return}
            if (event.key !== "Enter") return;
            event.preventDefault();
            openData();
          } : undefined}>
          <ChevronRight className="catalog-chevron" size={13} aria-hidden="true" />
          {icon}<span>{name}</span>
        </button>
        {actions&&<button type="button" className="icon-button catalog-details-button" aria-label={t("Actions for {0}",name)} onClick={actions}>⋯</button>}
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
  const data = useCatalog<Column>("list_columns", oid);
  return (
    <CatalogContent data={data} empty={t("No columns.")}>
      {(columns) => (
        <ul className="catalog-list" aria-label={t("Columns")}>
          {columns.map((column) => (
            <li className="catalog-column" key={column.number}>
              <Columns3 size={13} aria-hidden="true" />
              <div>
                <span title={column.name}>{column.name}</span>
                <small title={column.dataType}>{column.dataType}{column.notNull && " · NOT NULL"}</small>
              </div>
            </li>
          ))}
        </ul>
      )}
    </CatalogContent>
  );
}

function RelationGroup({ label, relations, schema, views = false }: {
  label: string;
  relations: Relation[];
  schema: string;
  views?: boolean;
}) {
  const menu=useContext(MenuContext);
  const openRelation = useContext(OpenRelationContext);
  const showRelation = useContext(ShowRelationContext);
  return (
    <div className="catalog-group">
      <h3>{label}</h3>
      <ul className="catalog-list" aria-label={label}>
        {relations.map((relation) => (
          <Branch actions={()=>menu({...relation,schema})} key={relation.oid} name={relation.name}
            title={`${relationTypes[relation.kind]} · ${relation.name}${openRelation ? t(" · Double-click or press Enter to open data") : ""}`}
            openData={openRelation ? () => openRelation({ schema, name: relation.name }) : undefined}
            showDetails={showRelation ? () => showRelation({ ...relation, schema }) : undefined}
            icon={views ? <Eye size={14} aria-hidden="true" /> : <Table2 size={14} aria-hidden="true" />}>
            <RelationColumns oid={relation.oid} />
          </Branch>
        ))}
      </ul>
    </div>
  );
}

function SchemaRelations({ schema }: { schema: Schema }) {
  const data = useCatalog<Relation>("list_relations", schema.oid);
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
  const data = useCatalog<Schema>("list_schemas");
  return (
    <CatalogContent data={data} empty={t("No schemas available.")}>
      {(schemas) => (
        <ul className="catalog-list" aria-label="Schemas">
          {schemas.map((schema) => (
            <Branch key={schema.oid} name={schema.name} icon={<Folder size={15} aria-hidden="true" />}>
              <SchemaRelations schema={schema} />
            </Branch>
          ))}
        </ul>
      )}
    </CatalogContent>
  );
}

export function CatalogExplorer({ scope, revision, onOpenRelation, onShowRelation }: {
  scope: CatalogScope;
  revision: number;
  onOpenRelation?: (target: RelationTarget) => void;
  onShowRelation?: (relation: CatalogRelation) => void;
}) {
  const [menu,setMenu]=useState<CatalogRelation>();
  return (
    <div className="catalog">
      <ExtraObjects key={scope.connectionId+":"+revision} scope={scope}/>
      {menu&&<TableActions scope={scope} relation={menu} open={onOpenRelation} details={onShowRelation} close={()=>setMenu(undefined)}/>}
      <MenuContext.Provider value={setMenu}>
      <ScopeContext.Provider value={scope}>
        <OpenRelationContext.Provider value={onOpenRelation}>
          <ShowRelationContext.Provider value={onShowRelation}>
            <SchemaList key={revision} />
          </ShowRelationContext.Provider>
        </OpenRelationContext.Provider>
      </ScopeContext.Provider></MenuContext.Provider>
    </div>
  );
}
