import { t } from "./i18n";
import { Layers3, Search } from "lucide-react";
import { useId, type ReactNode } from "react";

export function ExplorerPanel({ children, onSearch }: { children: ReactNode; onSearch?: () => void }) {
  const titleId = useId();
  return (
    <section className="explorer-panel" aria-labelledby={titleId}>
      <div className="explorer-heading">
        <Layers3 size={17} aria-hidden="true" /><h2 id={titleId}>{t("Explorer")}</h2>
        <button className="icon-button explorer-search" type="button" disabled={!onSearch}
          aria-label={t("Find objects")} title={t("Find objects (Ctrl / ⌘ + K)")} aria-haspopup="dialog" onClick={onSearch}>
          <Search size={16} aria-hidden="true" />
        </button>
      </div>
      {children}
    </section>
  );
}
