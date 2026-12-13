import { t } from "./i18n";
import { useRef, type KeyboardEvent } from "react";

type PaneSize = { min: number; max: number; step: number; unit: "%" | "px" };

export function clampPaneSize(value: number, { min, max }: PaneSize) {
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function PaneResizeHandle({ value, size, orientation, reverse = false, label, controls, onChange, onReset }: {
  reverse?: boolean;
  value: number;
  size: PaneSize;
  orientation: "horizontal" | "vertical";
  label: string;
  controls: string;
  onChange: (value: number) => void;
  onReset: () => void;
}) {
  const drag = useRef<{ pointerId: number; position: number; value: number; scale: number } | null>(null);
  const sideways = orientation === "vertical";

  const direction = reverse ? -1 : 1;
  function moveWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
      onReset();
      return;
    }
    const next: Record<string, number> = {
      [sideways ? "ArrowLeft" : "ArrowUp"]: value - direction * size.step,
      [sideways ? "ArrowRight" : "ArrowDown"]: value + direction * size.step,
      Home: size.min,
      End: size.max,
    };
    if (!Object.hasOwn(next, event.key)) return;
    event.preventDefault();
    onChange(clampPaneSize(next[event.key], size));
  }

  return (
    <div className="pane-resize-handle" role="separator" tabIndex={0} aria-orientation={orientation}
      aria-label={label} aria-controls={controls}
      aria-valuemin={size.min} aria-valuemax={size.max} aria-valuenow={value} aria-valuetext={`${value}${size.unit === "%" ? "%" : " pixels"}`}
      aria-keyshortcuts="Enter"
      title={t("Drag to adjust or double-click to restore the default")}
      onKeyDown={moveWithKeyboard}
      onDoubleClick={onReset}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        const handle = event.currentTarget;
        const parent = handle.parentElement;
        if (!parent) return;
        const available = sideways ? parent.clientWidth - handle.offsetWidth : parent.clientHeight - handle.offsetHeight;
        if (available <= 0) return;
        event.preventDefault();
        handle.focus({ preventScroll: true });
        handle.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, position: sideways ? event.clientX : event.clientY,
          value, scale: size.unit === "%" ? 100 / available : 1 };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointerId === event.pointerId) {
          const position = sideways ? event.clientX : event.clientY;
          onChange(clampPaneSize(start.value + direction * (position - start.position) * start.scale, size));
        }
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null;
      }} />
  );
}
