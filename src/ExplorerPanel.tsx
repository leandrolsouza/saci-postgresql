import { t } from "./i18n";
import { ChevronsDownUp, Layers3, ListFilter, RefreshCw, Search } from "lucide-react";
import { createContext, useId, useState, type ReactNode } from "react";

export const ExplorerContext = createContext({ collapse: 0, filter: "all" });

export function ExplorerPanel({ children, onSearch, onRefresh }: {
  children: ReactNode;
  onSearch?: () => void;
  onRefresh: () => void;
}) {
  const titleId = useId();
  const [collapse, setCollapse] = useState(0);
  const [filter, setFilter] = useState("all");
  return (
    <section className="explorer-panel" aria-labelledby={titleId}>
      <div className="explorer-heading">
        <Layers3 size={16} aria-hidden="true" /><h2 id={titleId}>{t("Explorer")}</h2>
        <button className="icon-button explorer-search" type="button" disabled={!onSearch}
          aria-label={t("Find objects")} title={t("Find objects (Ctrl / ⌘ + K)")} aria-haspopup="dialog" onClick={onSearch}>
          <Search size={15} aria-hidden="true" />
        </button>
        <label className="explorer-filter" data-active={filter !== "all"} title={t("Filter objects")}>
          <ListFilter size={16} aria-hidden="true" />
          <select aria-label={t("Filter objects")} value={filter} onChange={event => setFilter(event.target.value)}>
            <option value="all">{t("All objects")}</option>
            <option value="tables">{t("Tables")}</option>
            <option value="views">Views</option>
          </select>
        </label>
        <button className="icon-button" disabled={!onSearch} aria-label={t("Collapse all")} title={t("Collapse all")}
          onClick={() => setCollapse(value => value + 1)}><ChevronsDownUp size={15} /></button>
        <button className="icon-button" disabled={!onSearch} aria-label={t("Refresh explorer")} title={t("Refresh explorer")}
          onClick={onRefresh}><RefreshCw size={14} /></button>
      </div>
      <ExplorerContext.Provider value={{ collapse, filter }}>{children}</ExplorerContext.Provider>
    </section>
  );
}
