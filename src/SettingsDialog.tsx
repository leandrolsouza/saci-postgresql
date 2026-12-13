import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { AlignLeft, ArrowUpRight, Braces, Check, Database, Info, Keyboard, Monitor,
  Moon, Palette, RefreshCw, RotateCcw, Search, Settings2, Shield, Sun, Table2, X } from "lucide-react";
import { Formatting, type Command } from "./Productivity";
import { formatDefaults, preferences, savePreferences, type FormatPreferences } from "./editorTools";
import { bounds, defaults, fonts, nullLabels, PreferencesContext, scales, type Preferences } from "./preferences";
import { language, t } from "./i18n";
import type { ThemeMode } from "./theme";
import type { Versions } from "./Startup";
import { AiSettings, type AiConnection } from "./ai/settings";
import { Sparkles } from "lucide-react";
import "./settings.css";

type Props = {
  initial: "general" | "format" | "ai";
  aiConnection?: AiConnection;
  commands: Command[];
  close: () => void;
  change: (value: Preferences) => void;
  mode: ThemeMode;
  changeMode: (mode: ThemeMode) => void;
  changeLocale: (value: string) => void;
  encrypted: boolean;
  changeEncrypted?: (value: boolean) => void;
  storageError: boolean;
  profiles: () => void;
  history: () => void;
  about: () => void;
};

function NumberField({ name, value, change }: { name: keyof typeof bounds; value: number; change: (v: number) => void }) {
  const [min, max] = bounds[name];
  const [draft, setDraft] = useState<string>();
  return <input type="number" min={min} max={max} value={draft ?? value}
    onChange={e => {
      setDraft(e.target.value);
      if (e.target.validity.valid && e.target.value) change(e.target.valueAsNumber);
    }}
    onBlur={() => setDraft(undefined)} />;
}

function UpdateCheck() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string>();
  async function check() {
    setBusy(true);
    setResult(undefined);
    try {
      const update = await invoke<Versions | null>("check_for_updates", { manual: true });
      setResult(update ? t("Version {0} is available. Enable startup checks and reopen Saci to install it.", update.available)
        : t("Saci is up to date."));
    } catch {
      setResult(t("Could not check for updates. Try again later."));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <button className="button button-primary" disabled={busy} onClick={check}>
      <RefreshCw size={16} />{busy ? t("Checking for updates…") : t("Check now")}
    </button>
    <p role="status">{result}</p>
  </>;
}

function normalize(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

export function SettingsDialog(props: Props) {
  const { close, mode, changeMode, changeLocale, change } = props;
  const prefs = useContext(PreferencesContext);
  const dialog = useRef<HTMLDialogElement>(null);
  const [section, select] = useState<string>(props.initial);
  const [search, setSearch] = useState("");
  const [format, setFormat] = useState(preferences);
  const [formatError, setFormatError] = useState(false);
  const [confirm, setConfirm] = useState<"reset" | "tabs">();
  const desktop = isTauri();
  const windows = desktop && navigator.userAgent.includes("Windows");
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function update(patch: Partial<Preferences>) { change({ ...prefs, ...patch }); }
  function updateFormat(next: FormatPreferences) {
    try { savePreferences(next); setFormat(next); setFormatError(false); }
    catch { setFormatError(true); }
  }
  function accept() {
    if (confirm === "tabs") update({ restoreTabs: false });
    else {
      change(defaults);
      changeMode("light");
      changeLocale("en");
      updateFormat(formatDefaults);
      select("general");
      setSearch("");
    }
    setConfirm(undefined);
  }
  function row(label: string, control: ReactNode, hint?: string) {
    return <label className="setting-row"><span>{label}{hint && <small>{hint}</small>}</span>{control}</label>;
  }
  function toggle(key: "wrap" | "suggest" | "autoUpdate" | "restoreTabs" | "reconnect" | "tls") {
    return <input type="checkbox" checked={prefs[key]} onChange={e => {
      if (key === "restoreTabs" && !e.target.checked) setConfirm("tabs");
      else update({ [key]: e.target.checked });
    }} />;
  }
  function number(key: keyof typeof bounds) {
    return <NumberField name={key} value={prefs[key]} change={value => update({ [key]: value })} />;
  }
  function choice(key: "font" | "indent" | "nullLabel" | "scale", values: (number | string)[]) {
    return <select value={prefs[key]} onChange={e => update({ [key]: typeof prefs[key] === "number" ? Number(e.target.value) : e.target.value })}>
      {values.map(v => <option key={v} value={v}>{v}{key === "scale" && "%"}</option>)}
    </select>;
  }

  const shortcuts = [
    { label: t("Command palette"), hint: "Ctrl+Shift+P" },
    { label: t("Run"), hint: "Ctrl+Enter" },
    { label: t("Run script"), hint: "Ctrl+Shift+Enter" },
    ...props.commands.filter(item => item.hint),
  ];
  const sections = [
    { id: "general", title: t("General"), icon: Settings2, terms: [t("Language"), t("Startup"), t("Restore tabs on startup"), t("Reconnect saved profiles")], body: <>
      {row(t("Language"), <select value={language()} onChange={e => changeLocale(e.target.value)}>
        <option value="en">English</option><option value="pt-BR">Português</option>
      </select>)}
      <h4>{t("Startup")}</h4>
      {desktop ? <>
        {row(t("Restore tabs on startup"), toggle("restoreTabs"), t("Save open tabs locally between sessions."))}
        {row(t("Reconnect saved profiles"), toggle("reconnect"), t("Open previous connections on startup."))}
      </> : <p>{t("Available in the desktop app.")}</p>}
    </> },
    { id: "appearance", title: t("Appearance"), icon: Palette, terms: [t("Theme"), t("Interface scale"), t("Light"), t("Dark"), t("System")], body: <>
      <h4>{t("Theme")}</h4>
      <div className="setting-themes">
        {([["light", Sun, t("Light")], ["dark", Moon, t("Dark")], ["system", Monitor, t("System")]] as const).map(([key, Icon, label]) =>
          <button key={key} aria-pressed={mode === key} onClick={() => changeMode(key)}>
            <span className="theme-preview" data-mode={key}><i /><i /><i /></span>
            <Icon size={15} />{label}{mode === key && <Check size={15} />}
          </button>)}
      </div>
      {row(t("Interface scale"), choice("scale", scales))}
    </> },
    { id: "editor", title: t("SQL editor"), icon: Braces, terms: [t("Font"), t("Font size"), t("Editor indentation"), t("Wrap long lines"), t("Suggest completions while typing")], body: <>
      {row(t("Font"), choice("font", fonts))}
      {row(t("Font size"), number("size"))}
      {row(t("Editor indentation"), choice("indent", [2, 4, 8]))}
      {row(t("Wrap long lines"), toggle("wrap"))}
      {row(t("Suggest completions while typing"), toggle("suggest"), t("Ctrl+Space still opens suggestions."))}
      <pre style={{ fontFamily: prefs.font + ", monospace", fontSize: prefs.size, whiteSpace: prefs.wrap ? "pre-wrap" : "pre" }}><b>SELECT</b> city, COUNT(*){ "\n" + " ".repeat(prefs.indent) }<b>FROM</b> customers <b>GROUP BY</b> city;</pre>
    </> },
    { id: "format", title: t("SQL formatting"), icon: AlignLeft, terms: [t("Keyword case"), t("Style"), t("Indentation"), t("Blank lines between statements")], body: <>
      <p>{t("Use Shift+Alt+F to apply these rules to SQL.")}</p>
      <Formatting style={format} setStyle={updateFormat} />
    </> },
    { id: "results", title: t("Results"), icon: Table2, terms: [t("Grid rows"), t("Grid MiB"), t("NULL display"), t("Default display format"), t("Date"), t("Number")], body: <>
      <p>{t("Grid limits apply to future queries unless the tab has its own limits. Display formats do not change exports.")}</p>
      {row(t("Grid rows"), number("rows"))}
      {row(t("Grid MiB"), number("mib"))}
      {row(t("NULL display"), choice("nullLabel", nullLabels))}
      {row(t("Default display format"), <select value={prefs.display} onChange={e => update({ display: e.target.value })}>
        <option value="">{t("Original")}</option><option value="date">{t("Date")}</option><option value="number">{t("Number")}</option>
      </select>)}
    </> },
    { id: "connections", title: t("Connections"), icon: Database, terms: [t("Host"), t("Port"), t("Database"), t("Username"), t("Require TLS"), t("Manage connections")], body: <>
      <p>{t("Defaults for new connections only. Saved profiles keep their own settings.")}</p>
      {(["host", "database", "user"] as const).map((key, i) =>
        <label key={key}>{[t("Host"), t("Database"), t("Username")][i]}
          <input type="text" value={prefs[key]} spellCheck={false} onChange={e => update({ [key]: e.target.value })} />
        </label>)}
      {row(t("Port"), number("port"))}
      {row(t("Require TLS"), toggle("tls"))}
      <button className="button button-secondary" onClick={props.profiles}>{t("Manage connections")}<ArrowUpRight size={15}/></button>
    </> },
    { id: "ai", title:"Saci AI",icon:Sparkles,terms:["OpenAI","Claude","Gemini","Grok","Ollama","IA"],body:<AiSettings connection={props.aiConnection}/> },
    { id: "privacy", title: t("Privacy"), icon: Shield, terms: [t("Encrypt workspace"), t("Manage history and retention"), t("Query history")], body: desktop ? <>
      {row(t("Encrypt workspace"), <input type="checkbox" checked={props.encrypted} disabled={!props.changeEncrypted}
        onChange={e => props.changeEncrypted?.(e.target.checked)} />)}
      <button className="button button-secondary" onClick={props.history}>{t("Manage history and retention")}<ArrowUpRight size={15}/></button>
      <p>{t("Your connection passwords stay in the system keyring.")}</p>
    </> : <p>{t("Available in the desktop app.")}</p> },
    { id: "shortcuts", title: t("Shortcuts"), icon: Keyboard, terms: shortcuts.map(item => item.label + " " + item.hint), body: <>
      <p>{t("Search by name or shortcut.")}</p>
      {shortcuts.filter(item => normalize(t("Shortcuts")).includes(normalize(search)) ||
        normalize(item.label + " " + item.hint).includes(normalize(search)))
        .map(item => <div className="setting-row" key={item.hint}>{item.label}<kbd>{item.hint}</kbd></div>)}
    </> },
    { id: "updates", title: t("Updates"), icon: RefreshCw, terms: [t("Check on startup"), t("Check now")], body: windows ? <>
      {row(t("Check on startup"), toggle("autoUpdate"))}
      <UpdateCheck key={language()} />
    </> : <p>{t("Updates are available on Windows.")}</p> },
    { id: "about", title: t("About Saci"), icon: Info, terms: ["GitHub", t("Release notes"), t("Copy version")], body: null },
  ];
  const matches = sections.filter(item => [item.title, ...item.terms].some(term => normalize(term).includes(normalize(search))));
  const active = matches.find(item => item.id === section) ?? matches[0];
  return createPortal(
    <dialog className="settings-dialog" ref={dialog} aria-label={t("Settings")}
      onCancel={event => { event.preventDefault(); if (confirm) setConfirm(undefined); else close(); }}>
      <aside>
        <h2>{t("Settings")}</h2>
        <div className="settings-search"><Search size={15} />
          <input type="search" aria-label={t("Search settings")} placeholder={t("Search")}
            value={search} onChange={e => { setSearch(e.target.value); select(""); setConfirm(undefined); }} />
        </div>
        <nav aria-label={t("Settings")}>
          {matches.map(({ id, icon: Icon, title }) =>
            <button key={id} aria-current={active?.id === id ? "page" : undefined}
              onClick={() => { setConfirm(undefined); if (id === "about") props.about(); else select(id); }}>
              <Icon size={17} />{title}{id === "about" && <ArrowUpRight size={14} />}
            </button>)}
        </nav>
        <button className="reset-settings" onClick={() => setConfirm("reset")}><RotateCcw size={15} />{t("Restore defaults")}</button>
      </aside>
      <section>
        <header><h3>{active?.title ?? t("No results")}</h3>
          <button className="icon-button" aria-label={t("Close")} onClick={close}><X size={18} /></button>
        </header>
        <div className="settings-body" key={active?.id}>
          {confirm ? <div role="alert" className="settings-confirm">
            <h4>{confirm === "tabs" ? t("Stop saving tabs?") : t("Restore default settings?")}</h4>
            <p>{confirm === "tabs" ? t("Open tabs will stay open, but unsaved SQL will be lost when you close Saci. Your library will be kept.")
              : t("This resets app preferences, including language and formatting. Profiles, history, encryption and open tabs are preserved.")}</p>
            <button className="button button-secondary" autoFocus onClick={() => setConfirm(undefined)}>{t("Cancel")}</button>
            <button className="button button-primary" onClick={accept}>{confirm === "tabs" ? t("Stop saving") : t("Restore defaults")}</button>
          </div> : active?.id === "about" ?
            <button className="button button-secondary" onClick={props.about}>{t("About Saci")}<ArrowUpRight size={16}/></button> : active?.body}
        </div>
        <footer>{active?.id==="ai"?null:props.storageError || formatError ? <span role="alert">{t("Could not save preferences.")}</span>
          : <><Check size={15} />{t("Changes are saved automatically.")}</>}</footer>
      </section>
    </dialog>, document.body);
}
