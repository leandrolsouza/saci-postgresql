import { expect, test, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { ProtectionDialog, defaults, environmentColor } from "../src/protection";

test("database confirmation requires the exact destination", () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const resolve = vi.fn();
  const view = render(<ProtectionDialog request={{
    title: "Confirm", detail: "DROP TABLE", requiredName: "Accounts",
    actions: [["continue","Run"]], resolve,
  }}/>);
  const run = view.getByRole("button", { name: "Run" });
  const input = view.getByRole("textbox");
  fireEvent.change(input, { target: { value: "accounts" } });
  fireEvent.click(run);
  expect(resolve).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "Accounts" } });
  fireEvent.click(run);
  expect(resolve).toHaveBeenCalledWith("continue");
});

test("legacy and production profile colors", () => {
  expect(environmentColor()).toBeUndefined();
  expect(environmentColor({ ...defaults, environment: "production" })).toBe("red");
});
