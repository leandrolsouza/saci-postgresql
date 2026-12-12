import { useLayoutEffect, useRef, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import type { LucideIcon } from "lucide-react";
import "./contextMenu.css";

export type MenuAction = {
  label: string;
  icon?: LucideIcon;
  hint?: string;
  disabled?: boolean;
  run: () => void;
};

export function menuPoint(event: MouseEvent<HTMLElement>, trigger = event.currentTarget) {
  event.preventDefault();
  const rect = trigger.getBoundingClientRect();
  const keyboard = event.button !== 2 && !event.clientX && !event.clientY;
  return {
    x: keyboard ? rect.left : event.clientX,
    y: keyboard ? rect.bottom : event.clientY,
    trigger,
  };
}

export type MenuPoint = ReturnType<typeof menuPoint>;

export function ContextMenu({ point, label, items, close }: {
  point: MenuPoint;
  label: string;
  items: (MenuAction | null)[];
  close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current!;
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = Math.max(6, Math.min(point.x, innerWidth - width - 6)) + "px";
    menu.style.top = Math.max(6, Math.min(point.y, innerHeight - height - 6)) + "px";
    menu.querySelector("button:enabled")?.scrollIntoView({ block: "nearest" });
    menu.focus({ preventScroll: true });

    const outside = (event: Event) => {
      if (!(event.target instanceof Node && menu.contains(event.target))) close();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("focusin", outside, true);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("focusin", outside, true);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [point, close]);

  function dismiss() {
    close();
    point.trigger.focus({ preventScroll: true });
  }

  return createPortal(
    <div className="context-menu" role="menu" aria-label={label} ref={ref} tabIndex={-1}
      onKeyDown={event => {
        if (event.key === "Escape" || event.key === "Tab") {
          event.preventDefault();
          dismiss();
          return;
        }
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const last = buttons.length - 1;
        if (event.key === "Home") buttons[0]?.focus();
        else if (event.key === "End") buttons[last]?.focus();
        else if (event.key === "ArrowDown") buttons[index === last ? 0 : index + 1]?.focus();
        else if (event.key === "ArrowUp") buttons[index <= 0 ? last : index - 1]?.focus();
        else return;
        event.preventDefault();
      }}>
      {items.map((item, index) => {
        if (!item) return <div key={index} role="separator" />;
        const Icon = item.icon;
        return <button type="button" role="menuitem" key={item.label} tabIndex={-1} disabled={item.disabled}
          onClick={() => { dismiss(); item.run(); }}>
          {Icon ? <Icon size={16} aria-hidden="true" /> : <span />}
          <span>{item.label}</span>
          {item.hint && <kbd>{item.hint}</kbd>}
        </button>;
      })}
    </div>, document.body);
}
