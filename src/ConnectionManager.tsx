import { PreferencesContext } from "./preferences";
import { ProtectionFields, environmentColor, environmentLabel, type Policy } from "./protection";
import { t } from "./i18n";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { AlertCircle, CheckCircle2, Database, Plug, Plus, ShieldCheck, X } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";

export type ConnectionTarget = {
  host: string;
  port: number;
  database: string;
  user: string;
  tls: boolean;
  policy?: Policy;
};

type ConnectionFields = Omit<ConnectionTarget, "port"> & { port: string; password: string };

const profileColors = {
  get blue() { return t("Blue"); },
  get green() { return t("Green"); },
  get amber() { return t("Amber"); },
  get red() { return t("Red"); },
  get purple() { return t("Purple"); },
} as const;

export type ProfileColor = keyof typeof profileColors;
type Profile = { id: string; name: string; target: ConnectionTarget; hasPassword: boolean; color?: ProfileColor | null };
export type ProfileConnectionStatus = "active" | "connected";
type ProfileChange = { profiles: Profile[]; selectedId: string | null; warning: string | null };

export type ConnectionRequest = { options: ConnectionTarget & { password: string } } | { profileId: string };

export function useConnectionProfiles() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(() => isTauri());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    invoke<Profile[]>("list_profiles").then(
      (saved) => { if (active) setProfiles(saved); },
      (reason) => { if (active) setError(String(reason)); },
    ).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function change(command: "save_profile" | "delete_profile", args: Record<string, unknown>) {
    if (!isTauri()) throw new Error(t("Open the desktop app to manage connection profiles."));
    if (pending.current) throw new Error(t("Wait for the profile update to finish."));
    pending.current = true;
    setSaving(true);
    try {
      const response = await invoke<ProfileChange>(command, args);
      setProfiles(response.profiles);
      setError("");
      return response;
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return { profiles, loading, saving, error, change };
}

function connectionFields(target: ConnectionTarget): ConnectionFields {
  return { ...target, port: String(target.port), password: "" };
}

export function ConnectionManager({
  operation, library, initialProfileId, initialTarget, initialName, profileStatuses, activeDatabase, onClose, onConnection,
}: {
  operation: "connect" | "disconnect" | null;
  library: ReturnType<typeof useConnectionProfiles>;
  initialProfileId?: string;
  initialTarget?: ConnectionTarget;
  initialName?: string;
  profileStatuses: ReadonlyMap<string, ProfileConnectionStatus>;
  activeDatabase?: string;
  onClose: () => void;
  onConnection: (request: ConnectionRequest) => Promise<void>;
}) {
  const { profiles } = library;
  const { host, port, database, user, tls } = useContext(PreferencesContext);
  const defaultFields: ConnectionFields = { host, port: String(port), database, user, tls, password: "" };
  const dialog = useRef<HTMLDialogElement>(null);
  const [profileId, setProfileId] = useState(initialProfileId);
  const selectedId = profileId ?? profiles[0]?.id;
  const [fields, setFields] = useState(() => initialTarget ? connectionFields(initialTarget) : defaultFields);
  const [editing, setEditing] = useState(!!initialName);
  const [name, setName] = useState(initialName ?? "");
  const [color, setColor] = useState<ProfileColor | "">("");
  const [removePassword, setRemovePassword] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [changingProfile, setChangingProfile] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testPassed, setTestPassed] = useState(false);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const pending = useRef(false);
  const selected = profiles.find((profile) => profile.id === selectedId);
  const controlsBusy = operation !== null || changingProfile || testing || library.loading;
  const target = { host: fields.host, port: Number(fields.port), database: fields.database, user: fields.user, tls: fields.tls, policy: fields.policy };
  const passwordUpdate = removePassword ? { action: "remove" } : fields.password
    ? { action: "replace", value: fields.password } : { action: "keep" };
  const summary = selected && !editing ? selected.target : null;
  const panelError = error || library.error;

  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  function field<K extends keyof ConnectionFields>(key: K, value: ConnectionFields[K]) {
    setTestPassed(false);
    setError("");
    setFields((current) => ({ ...current, [key]: value }));
  }

  function selectProfile(id: string, list = profiles) {
    const profile = list.find((item) => item.id === id);
    setProfileId(id);
    setFields(profile ? connectionFields(profile.target) : defaultFields);
    setEditing(false);
    setConfirmDelete(false);
    setRemovePassword(false);
    setTestPassed(false);
    setError("");
    setWarning("");
  }

  function startEditing() {
    if (selected) {
      setFields(connectionFields(selected.target));
      setTestPassed(false);
    }
    setName(selected?.name ?? fields.database.trim());
    setColor(selected?.color ?? "");
    setConfirmDelete(false);
    setEditing(true);
    setError("");
  }

  function cancelEditing() {
    if (selected) selectProfile(selected.id);
    else {
      setEditing(false);
      setError("");
    }
  }

  async function testConnection() {
    if (pending.current || controlsBusy) return;
    setError("");
    setTestPassed(false);
    if (!isTauri()) {
      setError(t("Open the desktop app to test the connection."));
      return;
    }
    if (!summary && (!target.host.trim() || !target.database || !target.user ||
      !Number.isInteger(target.port) || target.port < 1 || target.port > 65535)) {
      setError(t("Enter a valid host, port, database, and username."));
      return;
    }
    pending.current = true;
    setTesting(true);
    try {
      await invoke("test_connection", {
        request: {
          profileId: selected?.id,
          target: summary ? undefined : target,
          password: summary ? { action: "keep" } : passwordUpdate,
        },
      });
      setTestPassed(true);
    } catch (reason) {
      setError(t("Could not connect. {0}", String(reason)));
    } finally {
      pending.current = false;
      setTesting(false);
    }
  }

  async function changeProfile(command: "save_profile" | "delete_profile", connectAfterSave = false) {
    if (pending.current || controlsBusy || library.saving) return;
    pending.current = true;
    setChangingProfile(true);
    setError("");
    setWarning("");
    let saved = false;
    try {
      if (command === "save_profile" && selected && profileStatuses.has(selected.id)
        && JSON.stringify(selected.target.policy) !== JSON.stringify(target.policy)) {
        throw new Error(t("Disconnect the profile in Explorer before connecting with the new settings."));
      }
      const args = command === "delete_profile"
        ? { profileId: selectedId }
        : { draft: { id: selected?.id, name, target, color: color || null, password: passwordUpdate } };
      const response = await library.change(command, args);
      saved = command === "save_profile";
      selectProfile(response.selectedId ?? response.profiles[0]?.id ?? "", response.profiles);
      setWarning(response.warning ?? "");
      if (connectAfterSave) {
        if (!response.selectedId) throw new Error(t("Could not identify the saved profile."));
        await onConnection({ profileId: response.selectedId });
        dialog.current?.close();
      }
    } catch (reason) {
      setError(saved && connectAfterSave
        ? t("Profile saved, but the connection failed. {0}", String(reason))
        : String(reason));
    } finally {
      pending.current = false;
      setChangingProfile(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || controlsBusy) return;
    if (editing) {
      const submitter = (event.nativeEvent as SubmitEvent).submitter;
      await changeProfile("save_profile", submitter instanceof HTMLButtonElement && submitter.value === "save-and-connect");
      return;
    }
    pending.current = true;
    setError("");
    try {
      const request = selected ? { profileId: selected.id } : { options: { ...target, password: fields.password } };
      await onConnection(request);
      dialog.current?.close();
    } catch (reason) {
      setError(String(reason));
    } finally {
      pending.current = false;
    }
  }

  return (
    <dialog className="connection-manager" ref={dialog} aria-labelledby="connection-manager-title" onClose={onClose}
      onCancel={(event) => { if (operation || changingProfile || testing) event.preventDefault(); }}>
      <header className="connection-manager-header">
        <h2 id="connection-manager-title"><Database size={19} aria-hidden="true" /> {t("Connections")}</h2>
        <p className="connection-manager-active" role="status">
          {activeDatabase ? <>{t("Active database")} <strong title={activeDatabase}>{activeDatabase}</strong></> : t("No active database")}
        </p>
        <button className="icon-button" type="button" aria-label={t("Close connections")} title={t("Close connections")}
          disabled={Boolean(operation) || changingProfile || testing} onClick={() => dialog.current?.close()}><X size={18} aria-hidden="true" /></button>
      </header>
      <div className="connection-manager-body">
        <section className="connection-manager-profiles" aria-label={t("Connection profiles")}>
          <button className="button button-secondary connection-manager-add" type="button" disabled={controlsBusy || editing}
            aria-pressed={!selected} onClick={() => selectProfile("")}><Plus size={16} aria-hidden="true" /> {t("New connection")}</button>
          <h3>{t("Saved profiles")}</h3>
          {library.loading ? <p role="status">{t("Loading profiles…")}</p> : profiles.length === 0 ? <p>{t("No saved profiles.")}</p> : (
            <ul>
              {profiles.map((profile) => {
                const status = profileStatuses.get(profile.id);
                const profileLabel = [profile.name, environmentLabel(profile.target.policy)].filter(Boolean).join(" ");
                const profileAddress = `${profile.target.database} · ${profile.target.host}:${profile.target.port}`;
                return (
                  <li key={profile.id}>
                    <button className="connection-profile" type="button" aria-pressed={selected?.id === profile.id}
                      disabled={controlsBusy || editing} onClick={() => selectProfile(profile.id)}>
                      <Database size={15} aria-hidden="true" />
                      <span className="connection-profile-text">
                        <strong title={profileLabel} data-connection-color={environmentColor(profile.target.policy) ?? profile.color ?? undefined}>{profileLabel}</strong>
                        <small title={profileAddress}>{profileAddress}</small>
                        {status && <span className="connection-profile-status" data-status={status}>
                          {status === "active" ? t("Active") : t("Connected")}
                        </span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <form className="connection-manager-form" aria-label={t("Connection details")} onSubmit={submit} autoComplete="off">
          <h3 data-connection-color={summary ? selected?.color ?? undefined : undefined}>
            {editing ? (selected ? t("Edit profile") : t("Save profile")) : selected?.name ?? t("New connection")}
          </h3>

          {summary ? (
            <div className="connection-manager-details">
              <dl>
                <div><dt>{t("Database")}</dt><dd>{summary.database}</dd></div>
                <div><dt>{t("Host")}</dt><dd>{summary.host}:{summary.port}</dd></div>
                <div><dt>{t("Username")}</dt><dd>{summary.user}</dd></div>
                <div><dt>TLS</dt><dd>{summary.tls ? t("Required") : t("Disabled")}</dd></div>
              </dl>
              <p className="profile-summary" data-connection-color={environmentColor(summary.policy)}>
                {[environmentLabel(summary.policy), summary.policy?.readOnly && t("Read-only"), summary.policy?.private && t("Private connection (no SQL history or tab recovery)")].filter(Boolean).join(" · ")}
              </p>
              {selected?.hasPassword && <p className="connection-password-status"><ShieldCheck size={14} aria-hidden="true" /> {t("Password stored in the system keychain")}</p>}
            </div>
          ) : (
            <fieldset className="connection-fields" disabled={controlsBusy}>
              {editing && <label>{t("Profile name")}<input value={name} required onChange={(e) => setName(e.target.value)} /></label>}
              {editing && <label>{t("Profile color")}
                <select value={color} onChange={(event) => setColor(event.target.value as ProfileColor | "")}>
                  <option value="">{t("No color")}</option>
                  {Object.entries(profileColors).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>}
              <div className="connection-address">
                <label>{t("Host")}<input value={fields.host} required spellCheck={false} onChange={(e) => field("host", e.target.value)} /></label>
                <label>{t("Port")}<input type="number" min="1" max="65535" value={fields.port} required onChange={(e) => field("port", e.target.value)} /></label>
              </div>
              <label>{t("Database")}<input value={fields.database} required spellCheck={false} onChange={(e) => field("database", e.target.value)} /></label>
              <label>{t("Username")}<input value={fields.user} required onChange={(e) => field("user", e.target.value)} /></label>
              <label>{editing && selected?.hasPassword ? t("New password") : t("Password")}
                <input type="password" value={fields.password} autoComplete="new-password" disabled={removePassword}
                  placeholder={editing && selected?.hasPassword ? t("Leave blank to keep") : undefined}
                  onChange={(e) => field("password", e.target.value)} />
              </label>
              {editing && selected?.hasPassword && (
                <label className="checkbox"><input type="checkbox" checked={removePassword} onChange={(e) => {
                  setRemovePassword(e.target.checked);
                  field("password", "");
                }} /> {t("Remove password from keychain")}</label>
              )}
              <label className="checkbox"><input type="checkbox" checked={fields.tls} onChange={(e) => field("tls", e.target.checked)} /> {t("Require TLS")}</label>
              <ProtectionFields policy={fields.policy} change={value => field("policy", value)}/>
            </fieldset>
          )}

          <div className="profile-actions">
            {editing ? (
              <button type="button" className="button button-secondary" disabled={controlsBusy} onClick={cancelEditing}>{t("Cancel")}</button>
            ) : confirmDelete ? (
              <>
                <p>{t("Delete this profile and its password from the keychain?")}</p>
                <button type="button" className="button button-secondary" disabled={controlsBusy || library.saving} onClick={() => void changeProfile("delete_profile")}>{t("Delete profile")}</button>
                <button type="button" className="button button-secondary" disabled={controlsBusy} onClick={() => setConfirmDelete(false)}>{t("Cancel")}</button>
              </>
            ) : (
              <>
                <button type="button" className="button button-secondary" disabled={controlsBusy || library.loading || library.saving} onClick={startEditing}>
                  {selected ? t("Edit profile") : t("Save as profile")}
                </button>
                {selected && <button type="button" className="button button-secondary" disabled={controlsBusy || library.saving} onClick={() => setConfirmDelete(true)}>{t("Delete")}</button>}
              </>
            )}
            {!confirmDelete && (
              <div className="connection-manager-submit">
                <button className="button button-secondary" type="button" disabled={controlsBusy} onClick={() => void testConnection()}>
                  {testing ? t("Testing…") : t("Test connection")}
                </button>
                {editing && (
                  <button className="button button-secondary" type="submit" value="save" disabled={controlsBusy}>
                    {t("Save profile")}
                  </button>
                )}
                <button className="button button-primary" type="submit" value={editing ? "save-and-connect" : "connect"} disabled={controlsBusy}>
                  <Plug size={16} aria-hidden="true" />
                  {operation === "connect" ? t("Connecting…") : editing ? (changingProfile ? t("Saving…") : t("Save and connect")) : t("Connect")}
                </button>
              </div>
            )}
          </div>
          {testPassed && <p className="connection-test-success" role="status">
            <CheckCircle2 size={16} aria-hidden="true" /> {t("Connection successful.")}
          </p>}
          {panelError && <div className="error" role="alert"><AlertCircle size={16} /><span>{panelError}</span></div>}
          {warning && <p className="profile-summary" role="status">{warning}</p>}
        </form>
      </div>
    </dialog>
  );
}
