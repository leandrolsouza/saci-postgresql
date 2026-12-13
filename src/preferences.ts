import { createContext } from "react";

export const defaults = {
  restoreTabs: true, reconnect: true, autoUpdate: true,
  scale: 100, font: "Cascadia Code", size: 13, wrap: false, suggest: true, indent: 2,
  rows: 500, mib: 4, nullLabel: "NULL", display: "",
  host: "localhost", port: 5432, database: "postgres", user: "postgres", tls: true,
};
export type Preferences = typeof defaults;
export const PreferencesContext = createContext(defaults);
export const fonts = ["Cascadia Code", "Consolas", "Courier New", "monospace"];
export const scales = [70, 80, 90, 100, 110, 120, 130, 140, 150];
export const nullLabels = ["NULL", "(null)", "∅"];
export const bounds = { size: [10, 28], rows: [1, 5000], mib: [1, 16], port: [1, 65535] } as const;
const storageKey = "saci.preferences";

export function readPreferences(): Preferences {
  const result = { ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    for (const key of Object.keys(defaults) as (keyof Preferences)[]) {
      const value = saved?.[key];
      if (typeof value !== typeof defaults[key]) continue;
      if (key in bounds) {
        const [min, max] = bounds[key as keyof typeof bounds];
        if (!Number.isInteger(value) || value < min || value > max) continue;
      }
      if (key === "scale" && !scales.includes(value)) continue;
      if (key === "font" && !fonts.includes(value)) continue;
      if (key === "indent" && ![2, 4, 8].includes(value)) continue;
      if (key === "nullLabel" && !nullLabels.includes(value)) continue;
      if (key === "display" && !["", "number", "date"].includes(value)) continue;
      Object.assign(result, { [key]: value });
    }
  } catch { /* Storage may be unavailable. */ }
  return result;
}

export function storePreferences(value: Preferences) {
  localStorage.setItem(storageKey, JSON.stringify(value));
}
