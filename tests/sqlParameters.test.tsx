import { expect, test } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { parseParameters } from "../src/sqlParameters";
import { statementAtCursor } from "../src/sqlStatement";
import { useQueryParameters } from "../src/QueryParameters";

test("only SQL code contributes parameters, even around casts and nested comments", () => {
  const sql = `SELECT '💡:x', "a:b", E'it\\'s :x', $$:x$$, $a$:x$a$, a[1:n],
    /* :a /* :b */ :c */ :cliente::integer, :cliente, :ação -- :ignored
    FROM pedidos WHERE id = :cliente; -- tail`;
  const result = parseParameters(sql);
  expect(result.fields.map(f => f.name)).toEqual(["cliente", "ação"]);
  expect(result.sql).toContain("$1::integer, $1, $2");
  expect(result.sql).toMatch(/WHERE id = \$1$/);
  const from = (s: string) => Array.from(s.slice(0, s.indexOf("FROM"))).length + 1;
  expect(result.originalPosition(from(result.sql))).toBe(from(sql));
  expect(parseParameters("SELECT ARRAY[:a, :b], items[:upper]").sql).toBe("SELECT ARRAY[$1, $2], items[:upper]");
  expect(parseParameters("SELECT :a; SELECT :b").multiple).toBe(true);
  expect(parseParameters("SELECT :a; -- tail").multiple).toBe(false);
  expect(parseParameters("SELECT $1, :x").mixed).toBe(true);
  expect(parseParameters("SELECT '$1', :x").mixed).toBe(false);
});

test("statement at cursor preserves inline defaults and limits the prompt to that statement", () => {
  const doc = "select :other;\nselect :inicio, :fim, :ativo/*boolean=false*/, :total/*number=12.30*/, :texto/*text=olá*/;";
  const { from, to } = statementAtCursor(doc, doc.length)!;
  expect(parseParameters(doc.slice(from, to)).fields.map(f => [f.kind, f.value])).toEqual([
    ["date", ""], ["date", ""], ["boolean", "false"], ["number", "12.30"], ["text", "olá"]
  ]);
});

test("remember is opt-in, isolated by connection, and cleared on disconnect", () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  function Harness() {
    const { prompt, forget, dialog } = useQueryParameters();
    const sql = "select :cliente";
    return <>{["a","b"].map(id => <button key={id} onClick={() => void prompt(id, sql, parseParameters(sql).fields)}>{id}</button>)}
      <button onClick={() => forget("a")}>disconnect</button>{dialog}</>;
  }
  const ui = render(<Harness/>);
  const click = (name: string) => fireEvent.click(ui.getByRole("button", { name }));
  const input = () => ui.getByRole<HTMLInputElement>("textbox", { name: "cliente" });
  click("a");
  fireEvent.change(input(), { target: { value: "1024" } });
  fireEvent.click(ui.getByLabelText("Remember values for this session"));
  click("Run");
  click("b");
  expect(input().value).toBe("");
  click("Cancel");
  click("a");
  expect(input().value).toBe("1024");
  click("Cancel");
  click("disconnect");
  click("a");
  expect(input().value).toBe("");
  ui.unmount();
});
