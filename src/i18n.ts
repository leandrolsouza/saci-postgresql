import { invoke, isTauri } from "@tauri-apps/api/core";
import { portuguese } from "./pt-BR";

type Language = "en" | "pt-BR";
const storageKey = "saci.language";

function readLanguage(): Language {
  try {
    return localStorage.getItem(storageKey) === "pt-BR" ? "pt-BR" : "en";
  } catch {
    return "en";
  }
}

let current = readLanguage();
document.documentElement.lang = current;

export function language() {
  return current;
}

export async function syncLanguage() {
  if (isTauri()) {
    await invoke("set_language", { language: current }).catch(console.error);
  }
}

export function changeLanguage(value: string): Language {
  current = value === "pt-BR" ? "pt-BR" : "en";
  document.documentElement.lang = current;
  try {
    localStorage.setItem(storageKey, current);
  } catch {
    // Keep the selection for this window when storage is unavailable.
  }
  void syncLanguage();
  return current;
}

export function t(message: keyof typeof portuguese, ...values: unknown[]): string {
  const text = current === "en" ? message : portuguese[message];
  return values.length ? text.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)])) : text;
}

function createFormats(locale: Language) {
  return {
    numbers: new Intl.NumberFormat(locale),
    metric: new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }),
    dates: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }),
  };
}

const localized = { en: createFormats("en"), "pt-BR": createFormats("pt-BR") };
export function formats() {
  return localized[current];
}
