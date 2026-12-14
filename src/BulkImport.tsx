import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { CatalogScope, RelationTarget } from "./catalog";
import type { ConnectionTarget } from "./ConnectionManager";
import { ident, qualified } from "./gridTools";
import { t } from "./i18n";
import { l } from "./ai/settings";

type Preview = {
  sheet: string | null;
  id: string; name: string; total: number; separator: number; windows: boolean;
  rows: (string | null)[][];
};
type Progress = { bytes: number; total: number; accepted: number; rejected: number };
type Summary = { progress: Progress; examples: string[]; id: string };

export function BulkImport({relation, target, label, close, run}: {
  relation: RelationTarget; target: ConnectionTarget; label: string; close: () => void;
  run: (sql: string, execute: (scope: CatalogScope) => Promise<Summary>) => Promise<Summary>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const columns = relation.bulkColumns ?? [];
  const [file, setFile] = useState<Preview>();
  const sourceId = file?.id;
  useEffect(() => () => {
    if (sourceId && isTauri()) void invoke("bulk_release", {id:sourceId}).catch(() => {});
  }, [sourceId]);
  const [header, setHeader] = useState(true);
  const [mapping, setMapping] = useState<string[]>([]);
  const [temp, setTemp] = useState(false);
  const [name, setName] = useState("saci_import");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<Progress>();
  const [summary, setSummary] = useState<Summary>();
  const [cancel, setCancel] = useState<{tabId:number; executionId:string}>();
  const selected = mapping.filter(Boolean);
  const destination = temp ? "pg_temp." + ident(name) : qualified(relation);
  const valid = selected.length > 0 && selected.length === new Set(selected).size &&
    (!temp || name.trim() && new TextEncoder().encode(name).length <= 63);
  function configure(data: Preview, headings: boolean) {
    setFile(data);
    setHeader(headings);
    setMapping((data.rows[0] ?? []).map((v,i) => (headings ? columns.find(c => c.name === v) : columns[i])?.name ?? ""));
  }
  async function preview(separator?: number, windows?: boolean) {
    if (!isTauri() || busy) return;
    setBusy(true);
    setError("");
    try {
      const data = await invoke<Preview | null>("bulk_preview", { id: separator ? file?.id : null, separator, windows });
      if (data) configure(data, separator ? header : true);
    } catch (e) { setFile(undefined); setError(String(e)); }
    finally { setBusy(false); }
  }
  async function start() {
    if (!file || !isTauri() || busy || !valid) return;
    setBusy(true);
    setError("");
    setProgress({bytes:0,total:file.total,accepted:0,rejected:0});
    try {
      const result = await run("SELECT * FROM " + destination + " LIMIT 100;", async scope => {
        const started = new Channel<string>();
        started.onmessage = executionId => setCancel({tabId:scope.tabId,executionId});
        const updates = new Channel<Progress>();
        updates.onmessage = setProgress;
        return invoke<Summary>("bulk_import", {...scope, started, progress:updates, options:{
          id:file.id, separator:file.separator, windows:file.windows, header,
          schema:relation.schema, table:relation.name, mapping:mapping.map(v => v || null),
          temporary:temp ? name : null, confirmation:target.policy?.requireName ? confirmation : target.database,
        }});
      });
      setSummary(result);
      setProgress(result.progress);
    } catch (e) {
      setError(String(e));
      setProgress(undefined);
      setFile(undefined);
    } finally { setCancel(undefined); setBusy(false); }
  }
  const stats = summary?.progress ?? progress;
  const percent = summary ? 100 : stats ? Math.min(99, Math.floor(stats.bytes * 100 / (stats.total || 1))) : 0;
  return <dialog ref={dialog} className="cell-dialog import-grid bulk-import" aria-labelledby="bulk-title"
    onCancel={e => { if (busy) e.preventDefault(); }} onClose={close}>
    <header className="cell-dialog-header">
      <div><h2 id="bulk-title">{t("Bulk import (COPY)")}</h2><p>{label} · {qualified(relation)}</p></div>
      <button disabled={busy} onClick={close}>{t("Close")}</button>
    </header>
    {error && <p role="alert">{error}</p>}
    {target.policy?.readOnly ? <p>{l("Read-only connection","Conexão somente leitura")}</p> :
      stats ? <>
        <strong>{summary ? l("Completed","Concluída") : l("Importing","Importando")} · {destination}</strong>
        <progress aria-label={t("Import")} max={100} value={percent}/>
        <p role="status">{percent}% · {stats.accepted.toLocaleString()} {l("accepted","aceitos")} · {stats.rejected.toLocaleString()} {l("rejected","rejeitados")}</p>
        {!summary && <button disabled={!cancel} onClick={() => {
          if (!cancel) return;
          setCancel(undefined);
          void invoke("cancel_query",cancel).catch(e => {setError(String(e)); setCancel(cancel);});
        }}>{t("Cancel")}</button>}
        {summary && <p>{l("Run the prepared SELECT in this tab to check the result.","Execute o SELECT preparado nesta aba para conferir o resultado.")}</p>}
        {!!summary?.examples.length && <>
          <h3>{l("First rejected records","Primeiros registros rejeitados")}</h3>
          <div className="import-scroll">{summary.examples.map(v => <p key={v}>{v}</p>)}</div>
          <button onClick={() => void invoke("bulk_report",{id:summary.id}).catch(e=>setError(String(e)))}>
            {l("Save full report (TSV)","Salvar relatório completo (TSV)")}</button>
        </>}
      </> :
      <fieldset disabled={busy}>
        <div><button onClick={() => void preview()}>{t("Choose file")}</button> {file ? file.name + " · " + (file.total / 1048576).toFixed(2) + " MiB" : "CSV / TSV / XLSX"}</div>
        {file && <>
          <div className="bulk-options">
            {file.sheet ? <strong>{l("First worksheet","Primeira planilha")} · {file.sheet}</strong> : <>
            <label>{l("Delimiter","Delimitador")} <select value={file.separator} onChange={e=>void preview(+e.target.value,file.windows)}>
              <option value={44}>,</option><option value={59}>;</option><option value={9}>Tab</option><option value={124}>|</option>
            </select></label>
            <label>{l("Encoding","Codificação")} <select value={Number(file.windows)} onChange={e=>void preview(file.separator,e.target.value==="1")}>
              <option value={0}>UTF-8</option><option value={1}>Windows-1252</option>
            </select></label>
            </>}
            <label><input type="checkbox" checked={header} onChange={e=>configure(file,e.target.checked)}/> {t("First row contains headers")}</label>
          </div>
          <div className="import-scroll"><table>
            <thead><tr>{mapping.map((v,i)=><th key={i}>{header ? file.rows[0][i] || i+1 : i+1}
              <select aria-label={t("Destination column {0}",i+1)} value={v}
                onChange={e=>setMapping(mapping.map((s,j)=>i===j?e.target.value:s))}>
                <option value="">{t("Skip")}</option>
                {columns.map(c=><option key={c.number} value={c.name}>{c.name} · {c.dataType}</option>)}
              </select>
            </th>)}</tr></thead>
            <tbody>{file.rows.slice(header?1:0).map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{v===null?<em>NULL</em>:v===""?'""':v}</td>)}</tr>)}</tbody>
          </table></div>
          <label><input type="checkbox" checked={temp} onChange={e=>setTemp(e.target.checked)}/> {l("Create temporary table","Criar tabela temporária")}</label>
          {temp && <label>{l("Name","Nome")} <input value={name} onChange={e=>setName(e.target.value)}/> · {l("Mapped columns only, available in the new SQL session.","Somente colunas mapeadas, disponíveis na nova sessão SQL.")}</label>}
          <p>{l("Valid rows will be committed to","Os registros válidos serão gravados em")} <strong>{destination}</strong>. {l("Cancel to roll back the entire import.","Cancelar desfaz toda a carga.")}</p>
          {!valid && <p role="alert">{file.rows.length
            ? l("Check column mapping and table name.","Confira o mapeamento das colunas e o nome da tabela.")
            : l("Cannot read the first record. Check delimiter, encoding and CSV syntax.","Não foi possível ler o primeiro registro. Confira o delimitador, a codificação e a estrutura do CSV.")}</p>}
          {target.policy?.requireName && <label>{l("Type","Digite")} {target.database} <input value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></label>}
          <button className="button button-primary" disabled={!valid || !!target.policy?.requireName && confirmation!==target.database}
            onClick={()=>void start()}>{l("Import in new SQL tab","Importar em nova aba SQL")}</button>
        </>}
      </fieldset>}
  </dialog>;
}
