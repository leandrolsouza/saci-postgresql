import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import { PostgreSQL } from "@codemirror/lang-sql";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import { Plus, ArrowUpRight, Check, Copy, Database, Sparkles, TrendingUp, Users } from "lucide-react";
import { PaneResizeHandle, clampPaneSize } from "../PaneResizeHandle";
import { l } from "./settings";

export function ChatPane({ children }: { children: ReactNode }) {
  const [viewport, resize] = useState(window.innerWidth);
  const [preferred, setPreferred] = useState(() => Number(localStorage.getItem("saci.ai.width")) || 0);
  useEffect(() => {
    const update = () => resize(window.innerWidth);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  useEffect(() => {
    if (preferred) localStorage.setItem("saci.ai.width", String(preferred));
    else localStorage.removeItem("saci.ai.width");
  }, [preferred]);
  const size = {
    min: 310,
    max: Math.max(310, Math.min(740, Math.floor(viewport * 0.4))),
    step: 16,
    unit: "px",
  } as const;
  const width = clampPaneSize(preferred || (viewport < 1200 ? 310 : Math.min(520, viewport * 0.3)), size);
  return (
    <div className="ai-pane" style={{ width: viewport >= 980 ? width + 8 : undefined }}>
      <PaneResizeHandle
        orientation="vertical"
        reverse
        label={l("AI panel width", "Largura do painel de IA")}
        controls="saci-ai"
        size={size}
        value={width}
        onChange={setPreferred}
        onReset={() => setPreferred(0)}
      />
      {children}
    </div>
  );
}

export function Welcome({ choose }: { choose: (text: string) => void }) {
  const prompts = [
    { icon: Users, text: l("How many customers do we have?", "Quantos clientes temos?") },
    { icon: TrendingUp, text: l("Compare revenue by month", "Compare o faturamento por mês") },
    { icon: Database, text: l("Explore the database structure", "Explore a estrutura do banco") },
  ];
  return (
    <div className="ai-empty">
      <div className="ai-emblem">
        <Sparkles size={25} />
      </div>
      <h3>{l("What shall we explore?", "O que vamos explorar?")}</h3>
      <p>
        {l(
          "Ask a question about your data in your own words.",
          "Faça uma pergunta sobre seus dados com suas próprias palavras.",
        )}
      </p>
      {prompts.map(({ icon: Icon, text }) => (
        <button key={text} onClick={() => choose(text)}>
          <Icon size={17} />
          <span>{text}</span>
          <ArrowUpRight size={15} />
        </button>
      ))}
    </div>
  );
}

const SqlText = memo(function SqlText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let offset = 0;
  highlightTree(PostgreSQL.language.parser.parse(text), classHighlighter, (from, to, classes) => {
    parts.push(
      text.slice(offset, from),
      <span key={from} className={classes}>
        {text.slice(from, to)}
      </span>,
    );
    offset = to;
  });
  return (
    <>
      {parts}
      {text.slice(offset)}
    </>
  );
});

export function SqlSnippet({ sql, fail }: { sql: string; fail: (message: string) => void }) {
  const [copied, mark] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => mark(false), 1600);
    return () => clearTimeout(id);
  }, [copied]);
  const label = copied ? l("Copied", "Copiado") : l("Copy SQL", "Copiar SQL");
  return (
    <div className="ai-snippet">
      <div>
        SQL
        <button
          title={label}
          aria-label={label}
          onClick={() =>
            navigator.clipboard
              .writeText(sql)
              .then(() => mark(true))
              .catch((e) => fail(String(e)))
          }
        >
          {copied ? <Check size={15} /> : <Copy size={15} />}
        </button>
      </div>
      <pre>
        <SqlText text={sql} />
      </pre>
    </div>
  );
}

export const Answer = memo(function Answer({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div className="ai-answer">
      <Markdown
        skipHtml
        allowedElements={[
          "p",
          "em",
          "strong",
          "ol",
          "ul",
          "li",
          "blockquote",
          "code",
          "pre",
          "h1",
          "h2",
          "h3",
          "h4",
          "h5",
          "h6",
          "hr",
          "br",
        ]}
        unwrapDisallowed
        components={{
          code: ({ className, children }) => (
            <code>
              {/^language-(sql|postgresql|postgres|saci-query|saci-followup)$/i.test(className ?? "") ? (
                <SqlText text={String(children)} />
              ) : (
                children
              )}
            </code>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});

export function Tools({ disabled, items }: { disabled: boolean; items: { text: string; run: () => void }[] }) {
  const box = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const dismiss = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);
  const label = l("Tools", "Ferramentas");
  return (
    <div
      className="ai-tools"
      ref={box}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.stopPropagation();
          setOpen(false);
          toggle.current?.focus();
        }
      }}
    >
      <button
        ref={toggle}
        aria-expanded={open}
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <Plus size={19} />
      </button>
      {open && !disabled && (
        <div className="ai-chat-menu">
          {items.map((item) => (
            <button
              key={item.text}
              onClick={() => {
                setOpen(false);
                item.run();
              }}
            >
              {item.text}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
