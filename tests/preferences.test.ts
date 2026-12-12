import { afterEach, expect, it } from "vitest";
import { defaults, readPreferences, storePreferences } from "../src/preferences";
import { preferences } from "../src/editorTools";

afterEach(() => {
  localStorage.removeItem("saci.preferences");
  localStorage.removeItem("saci.format");
});

it("keeps valid preferences and rejects invalid limits, font names and extra fields", () => {
  localStorage.setItem("saci.preferences", JSON.stringify({
    rows: 5001, mib: 0, size: 14.2, port: -1, font: "unknown", tls: "false",
    scale: 110, nullLabel: "∅", suggest: false, password: "ignored",
  }));
  expect(readPreferences()).toEqual({ ...defaults, scale: 110, nullLabel: "∅", suggest: false });
});

it("handles malformed storage and persists valid edits", () => {
  localStorage.setItem("saci.preferences", "{");
  expect(readPreferences()).toEqual(defaults);
  const value = { ...defaults, wrap: true, rows: 3000, autoUpdate: false };
  storePreferences(value);
  expect(readPreferences()).toEqual(value);
});

it("preserves existing formatting preferences when adding statement spacing", () => {
  const previous = { tabWidth: 4, keywordCase: "lower", indentStyle: "standard" };
  localStorage.setItem("saci.format", JSON.stringify(previous));
  expect(preferences()).toEqual({ ...previous, linesBetweenQueries: 1 });
});
