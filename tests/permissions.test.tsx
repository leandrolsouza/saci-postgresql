import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { Permissions, type Access } from "../src/Permissions";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn() }));

const props = {
  scope: { tabId: 2, connectionId: "db2" },
  target: { schema: "Sales", name: 'a"b', oid: 42 },
  close: vi.fn(), onQuery: vi.fn(),
};
const reader: Access = {
  schema: "Sales", relation: 'a"b', name: 'a"user', login: true, connect: true,
  superuser: false, owner: false, rls: true, memberships: ["support"],
  effective: ["USAGE", "SELECT", "UPDATE"], partial: ["INSERT"],
  grants: [{ privilege: "SELECT", source: "support" }, { privilege: "USAGE", source: null },
    { privilege: "UPDATE", source: 'a"user' }],
};

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  vi.mocked(invoke).mockResolvedValue([reader, {
    ...reader, name: "support", effective: ["SELECT"], partial: [], memberships: [],
    grants: [{ privilege: "SELECT", source: "support" }],
  }]);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

test("distinguishes inherited, public, partial and schema-blocked privileges", async () => {
  render(<Permissions {...props} />);
  await screen.findByText("Inherited from support");
  expect(invoke).toHaveBeenCalledWith("admin_report", { scope: props.scope, section: "permissions", oid: 42 });
  screen.getByText("PUBLIC");
  screen.getAllByText("Some columns");
  screen.getByText("No USAGE");
  fireEvent.click(screen.getByLabelText("Only with access"));
  expect(screen.queryByRole("button", { name: "support" })).toBeNull();
  screen.getByText('GRANT SELECT ON TABLE "Sales"."a""b" TO "a""user";');
  fireEvent.change(screen.getByLabelText("Direct privilege"), { target: { value: "UPDATE" } });
  fireEvent.click(screen.getByText("Open in SQL editor"));
  expect(props.onQuery).toHaveBeenCalledWith('REVOKE UPDATE ON TABLE "Sales"."a""b" FROM "a""user";');
  expect(invoke).toHaveBeenCalledTimes(1);
});

test("previews schema grants and cluster membership changes", async () => {
  render(<Permissions {...props} />);
  fireEvent.change(await screen.findByLabelText("Direct privilege"), { target: { value: "USAGE" } });
  screen.getByText('GRANT USAGE ON SCHEMA "Sales" TO "a""user";');
  fireEvent.change(screen.getByLabelText(/Manage/), { target: { value: "membership" } });
  fireEvent.change(screen.getByLabelText("Role membership"), { target: { value: "support" } });
  screen.getByText('REVOKE "support" FROM "a""user";');
});

test("quotes new login names and keeps the login toggle scoped to the selected role", async () => {
  render(<Permissions {...props} />);
  const manage = await screen.findByLabelText(/Manage/);
  fireEvent.change(manage, { target: { value: "login" } });
  screen.getByText('ALTER ROLE "a""user" NOLOGIN;');
  fireEvent.change(manage, { target: { value: "new" } });
  fireEvent.change(screen.getByLabelText("Role name"), { target: { value: 'New "Sales"' } });
  fireEvent.click(screen.getByLabelText("LOGIN"));
  screen.getByText('CREATE ROLE "New ""Sales""" LOGIN;');
});
