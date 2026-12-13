import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "./i18n";

export function CopyButton({ label, text }: { label: string; text: string }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(t("Copied"));
    } catch {
      setStatus(t("Copy failed"));
    }
  }
  return <button className="icon-button object-copy" type="button" title={label} aria-label={label} onClick={copy}>
    {status === t("Copied") ? <Check size={16} /> : <Copy size={16} />}
    {status && <span role="status">{status}</span>}
  </button>;
}
