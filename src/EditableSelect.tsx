import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import "./editableSelect.css";

type Props = {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
};

export function EditableSelect({ label, value, options, onChange, disabled, readOnly }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Opening an existing value shows every option. Only new typing filters the list.
  const [filter, setFilter] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const choices = filter ? options.filter((option) => option.toLowerCase().includes(filter.toLowerCase())) : options;
  const editable = !disabled && !readOnly && options.length > 0;
  const open = editable && filter !== null && choices.length > 0;
  const current = open ? choices[active] : undefined;

  function close() {
    setFilter(null);
    setActive(-1);
  }

  function showAll() {
    setFilter("");
    setActive(options.indexOf(value));
  }

  function choose(option: string) {
    if (option !== value) onChange(option);
    close();
  }

  useLayoutEffect(() => {
    const popup = list.current;
    const field = input.current;
    if (!popup || !field) return;
    const rect = field.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const up = below < Math.min(popup.offsetHeight + 4, 248) && above > below;
    popup.style.maxHeight = Math.min(244, up ? above : below) + "px";
    popup.style.minWidth = rect.width + "px";
    popup.style.left = Math.max(4, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 4)) + "px";
    popup.style.top = (up ? rect.top - popup.offsetHeight - 4 : rect.bottom + 4) + "px";

    const dismiss = (event: Event) => {
      if (event.type === "scroll") {
        const position = field.getBoundingClientRect();
        if (position.top === rect.top && position.left === rect.left) return;
      }
      close();
    };
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [open, choices.length]);

  useLayoutEffect(() => {
    if (open && active >= 0) list.current?.children[active]?.scrollIntoView?.({ block: "nearest" });
  }, [open, active]);

  return (
    <span className="editable-select">
      <input
        ref={input}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={current !== undefined ? id + "-" + active : undefined}
        autoComplete="off"
        value={value}
        title={value}
        disabled={disabled}
        readOnly={readOnly}
        onBlur={close}
        onMouseDown={(event) => {
          if (!editable || open || event.button !== 0) return;
          // Keep the browser from collapsing an existing selection on mouseup.
          event.preventDefault();
          event.currentTarget.focus();
        }}
        onClick={(event) => {
          if (!editable) return;
          if (!open) event.currentTarget.select();
          showAll();
        }}
        onChange={(event) => {
          const text = event.target.value;
          onChange(text);
          setFilter(text);
          setActive(-1);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || !editable) return;
          if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (event.key === "Enter" && open) {
            event.preventDefault();
            event.stopPropagation();
            if (current !== undefined) choose(current);
            else close();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            if (!open) showAll();
            const count = open ? choices.length : options.length;
            const index = open ? active : options.indexOf(value);
            setActive(event.key === "ArrowDown" ? (index + 1) % count : index <= 0 ? count - 1 : index - 1);
          }
        }}
      />
      {editable && <ChevronDown size={14} aria-hidden="true" />}
      {open &&
        createPortal(
          <div
            id={id}
            ref={list}
            className="editable-options"
            role="listbox"
            aria-label={label}
            onMouseDown={(event) => event.preventDefault()}
          >
            {choices.map((option, index) => (
              <div
                key={option}
                id={id + "-" + index}
                role="option"
                aria-selected={value === option}
                data-active={active === index}
                onClick={() => choose(option)}
              >
                <span>{option}</span>
                {value === option && <Check size={14} aria-hidden="true" />}
              </div>
            ))}
          </div>,
          input.current?.closest("dialog") ?? document.body,
        )}
    </span>
  );
}
