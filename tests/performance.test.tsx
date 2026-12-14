import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { QueryMonitor } from "../src/QueryMonitor";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));

it("restores independent periods without live SQL and never stores the statement text", async () => {
  const scope = { tabId: 3, connectionId: "source" };
  const counter = { id: "99", userid: 7, top: true, since: null, reads: 1, calls: 2, total: 5 };
  const result = { enabled: true, times: [4000, 3000, 2000, 1000], samples: [] };
  const api = vi.mocked(invoke);
  api.mockResolvedValue(result);
  const view = render(<QueryMonitor scope={scope} search="" snapshot={{
    at: new Date(4000), statements: [{ ...counter, sql: "select secret", truncated: false }],
  }}/>);
  await screen.findByText("Performance history (4)");
  expect(api).toHaveBeenCalledWith("performance_history", { scope, action: { kind: "save", at: 4000, rows: [counter] } });
  view.unmount();
  const restored = render(<QueryMonitor scope={scope} search="" error="extension unavailable"
    snapshot={{ at: new Date(0), statements: [] }}/>);
  fireEvent.click(await screen.findByText("Performance history (4)"));
  fireEvent.change(screen.getByLabelText("Start A"), { target: { value: "1000" } });
  fireEvent.change(screen.getByLabelText("End A"), { target: { value: "2000" } });
  api.mockResolvedValueOnce({ ...result, samples: [1, 3, 8, 14].map(calls => [{ ...counter, calls, total: calls * 10 }]) });
  fireEvent.click(screen.getByText("Compare"));
  expect(await screen.findByText("+200%", {selector: "td:nth-child(2) small:last-child"})).toBeTruthy();
  expect(api).toHaveBeenLastCalledWith("performance_history", { scope, action: { kind: "load", times: [1000,2000,3000,4000] } });
  expect(screen.queryByText("Open in SQL editor")).toBeNull();
  fireEvent.click(screen.getByText("Clear history"));
  api.mockResolvedValueOnce({ ...result, times: [] });
  fireEvent.click(screen.getByText("Confirm clear"));
  await waitFor(() => expect(screen.getByText("Performance history (0)")).toBeTruthy());
  restored.unmount();
});
