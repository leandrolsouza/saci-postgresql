export type Theme = "light" | "dark";

export type ThemeMode = Theme | "system";
const storageKey = "saci.theme";

export function readMode(): ThemeMode {
  try {
    const mode = localStorage.getItem(storageKey);
    return mode === "system" || mode === "dark" ? mode : "light";
  } catch {
    return "light";
  }
}

export function readTheme(mode = readMode()): Theme {
  return mode === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : mode;
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  const background = getComputedStyle(root).backgroundColor;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", background);
}

export function saveTheme(theme: ThemeMode) {
  try {
    localStorage.setItem(storageKey, theme);
  } catch {
    // A escolha continua valendo na janela atual quando o armazenamento está indisponível.
  }
}
