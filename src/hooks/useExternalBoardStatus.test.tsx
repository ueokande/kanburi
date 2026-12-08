// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useExternalBoardStatus } from "./useExternalBoardStatus";

const api = vi.hoisted(() => ({
  invoke: vi.fn(),
  close: vi.fn(),
  onFocusChanged: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: api.invoke,
  Channel: class {
    constructor(readonly onmessage: (restart: boolean) => void) {}
  },
  Resource: class {
    constructor(readonly id: number) {}
    async close() {
      api.close(this.id);
    }
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: async () => true,
    onFocusChanged: api.onFocusChanged,
  }),
}));

let changeFocus: (event: { payload: boolean }) => void;
let diskStatus: string;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  diskStatus = "unchanged";
  api.onFocusChanged.mockImplementation(async (listener) => {
    changeFocus = listener;
    return () => {};
  });
  api.invoke.mockImplementation(async (command) =>
    command === "watch_board_file" ? 42 : diskStatus,
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

it("scans without events, suspends in the background, and checks on refocus", async () => {
  const { result } = renderHook(() => useExternalBoardStatus("/board.md"));
  await advance(0);
  expect(api.invoke.mock.calls.map(([command]) => command)).toEqual([
    "watch_board_file",
    "check_board_file",
  ]);

  diskStatus = "changed";
  await advance(30_000);
  expect(result.current).toBe("changed");

  await act(async () => changeFocus({ payload: false }));
  expect(api.close).toHaveBeenCalledWith(42);
  api.invoke.mockClear();
  diskStatus = "unavailable";
  await advance(60_000);
  expect(api.invoke).not.toHaveBeenCalled();

  await act(async () => changeFocus({ payload: true }));
  expect(result.current).toBe("unavailable");
});

it("ignores late results from the previous board", async () => {
  let completeOldScan: (status: string) => void = () => {};
  api.invoke.mockImplementation(async (command, { path }) => {
    if (command === "watch_board_file") return path === "/old.md" ? 41 : 42;
    if (path === "/old.md") {
      return new Promise<string>((resolve) => {
        completeOldScan = resolve;
      });
    }
    return "unchanged";
  });
  const { result, rerender } = renderHook(useExternalBoardStatus, {
    initialProps: "/old.md",
  });
  await advance(0);

  rerender("/current.md");
  await advance(0);
  expect(api.close).toHaveBeenCalledWith(41);
  expect(api.invoke).toHaveBeenCalledWith("check_board_file", {
    path: "/current.md",
  });
  await act(async () => completeOldScan("changed"));
  expect(result.current).toBe("unchanged");
});
