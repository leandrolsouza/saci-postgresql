import { expect, it } from "vitest";
import { clipboardData, prettyJson, displayValue } from "../src/gridTools";

it("quotes TSV, identifiers and SQL literals, including NULL and empty text", () => {
  const cols = ['a"b', "c", "d"];
  const rows = [[null, "", "a\tb\n'\\"]];
  expect(clipboardData("plain", cols, rows)).toBe('\t""\t"a\tb\n\'\\"');
  expect(clipboardData("insert", cols, rows)).toBe(
    'INSERT INTO "target_table" ("a""b", "c", "d") VALUES (NULL, E\'\', E\'a\tb\n\'\'\\\\\');',
  );
  expect(JSON.parse(clipboardData("json", ["x", "x", "x_2"], rows))).toEqual([{ x: null, x_2: "", x_2_2: rows[0][2] }]);
});

it("formats dates and currency without touching raw strings", () => {
  expect(displayValue("1234.5", "USD")).toContain("1,234.50");
  expect(displayValue("2026-12-12", "date")).toContain("2026");
  expect(displayValue("abc", "number")).toBe("abc");
});

it("formats JSON without rounding or changing embedded punctuation", () => {
  const json = '{"nested":[12345678901234567890,"a, \\" }"]}';
  const result = prettyJson(json);
  expect(result).toContain("12345678901234567890");
  expect(JSON.parse(result)).toEqual(JSON.parse(json));
});
