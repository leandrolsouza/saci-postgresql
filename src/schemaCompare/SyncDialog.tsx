import { useLayoutEffect, useRef, useState } from "react";
import { t } from "../i18n";

export function SyncDialog({
  database,
  destination,
  destructive,
  sql,
  total,
  cancel,
  apply,
}: {
  database: string;
  destination: string;
  destructive: number;
  sql: string;
  total: number;
  cancel: () => void;
  apply: (progress: (n: number) => void) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirmation, setConfirmation] = useState("");
  const [done, setDone] = useState<number>();
  const running = done !== undefined;
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="cell-dialog protection-dialog sc-sync"
      aria-labelledby="sc-sync-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!running) cancel();
      }}
    >
      <h2 id="sc-sync-title">{t("Confirm schema synchronization")}</h2>
      <p>
        <strong>
          {t("Destination")} · {destination}
        </strong>
      </p>
      <p>{t("This will execute {0} statements in one transaction on the destination.", total)}</p>
      {destructive > 0 && (
        <div role="alert">{t("{0} destructive changes. Data may be lost.", destructive)}</div>
      )}
      <pre>{sql}</pre>
      {running ? (
        <div role="status">
          <progress max={total} value={done < 0 ? undefined : Math.min(done, total)} />
          {done > total
            ? t("Checking the result…")
            : done === total
              ? t("Committing transaction…")
              : done < 0
                ? t("Checking schemas and dependencies…")
                : t("Executing statement {0} of {1}…", done + 1, total)}
        </div>
      ) : (
        <>
          <label>
            {t("Type the database name: {0}", database)}
            <input
              autoComplete="off"
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
            />
          </label>
          <div className="dialog-actions">
            <button className="button button-secondary" onClick={cancel}>
              {t("Cancel")}
            </button>
            <button
              className="button button-primary"
              disabled={!database || confirmation !== database}
              onClick={() => {
                setDone(-1);
                void apply((n) => setDone((previous) => Math.max(previous ?? -1, n)));
              }}
            >
              {t("Apply changes")}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
