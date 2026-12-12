import { t } from "./i18n";
import { ChevronDown } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

const tabWidth = 108;
const moreWidth = 68;
const gap = 4;

export function ResultTabs({ total, index, onIndexChange, panelId }: {
  total: number;
  index: number;
  onIndexChange: (index: number) => void;
  panelId: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const activeButton = useRef<HTMLButtonElement>(null);
  const focusSelection = useRef(false);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const element = row.current!;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!focusSelection.current) return;
    focusSelection.current = false;
    activeButton.current?.focus();
  }, [index]);

  const hasOverflow = total * (tabWidth + gap) - gap > width;
  const visibleCount = hasOverflow ? Math.max(1, Math.floor((width - moreWidth) / (tabWidth + gap))) : total;
  const visible = Array.from({ length: visibleCount }, (_, i) => i);
  // Keep the selected result visible even when it was chosen from the overflow menu.
  if (index >= visibleCount) visible[visibleCount - 1] = index;
  const menuId = `${panelId}-more`;

  function select(next: number, focus = false) {
    if (next === index) return;
    focusSelection.current = focus;
    onIndexChange(next);
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, current: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const nextByKey: Record<string, number | undefined> = {
      ArrowLeft: (current - 1 + total) % total,
      ArrowRight: (current + 1) % total,
      Home: 0,
      End: total - 1,
    };
    const next = nextByKey[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(next, true);
  }

  return (
    <div className="result-tabs-bar">
      <div className="result-tabs-row" ref={row} style={{
        "--result-tab-width": `${tabWidth}px`, "--result-more-width": `${moreWidth}px`, "--result-tabs-gap": `${gap}px`,
      } as CSSProperties}>
        <div className="result-tablist" role="tablist" aria-label={t("Statement results")}>
          {visible.map((item) => (
            <button key={item} type="button" className="result-tab" role="tab" id={`${panelId}-tab-${item}`}
              aria-selected={item === index} aria-controls={panelId} tabIndex={item === index ? 0 : -1}
              ref={item === index ? activeButton : undefined}
              onClick={() => select(item)} onKeyDown={(event) => navigate(event, item)}>
              {t("Result")} {item + 1}
            </button>
          ))}
        </div>
        {hasOverflow && (
          <>
            <button type="button" className="result-more" aria-label={t("More results")} popoverTarget={menuId}>
              {t("More")} <ChevronDown size={13} aria-hidden="true" />
            </button>
            <div id={menuId} className="query-options result-more-options" popover="auto" ref={menu}>
              {Array.from({ length: total }, (_, item) => visible.includes(item) ? null : (
                <button key={item} type="button" onClick={() => {
                  menu.current?.hidePopover();
                  select(item, true);
                }}>{t("Result")} {item + 1}</button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
