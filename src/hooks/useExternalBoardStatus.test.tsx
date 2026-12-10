// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useExternalBoardStatus } from "./useExternalBoardStatus";

const invoke = vi.hoisted(() =>
  vi
    .fn<
      (
        command: string,
        args: {
          path: string | null;
          onStatus: { onmessage: (status: string) => void };
        },
      ) => Promise<void>
    >()
    .mockResolvedValue(undefined),
);

vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: class {
    constructor(readonly onmessage: (status: string) => void) {}
  },
}));

it("displays backend status only for the current selection", async () => {
  const { result, rerender } = renderHook(useExternalBoardStatus, {
    initialProps: "/old.md" as string | null,
  });
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  const old = invoke.mock.calls[0][1];
  act(() => old.onStatus.onmessage("changed"));
  expect(result.current).toBe("changed");

  rerender("/current.md");
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  const current = invoke.mock.calls[1][1];
  expect(current.path).toBe("/current.md");
  expect(result.current).toBe("unchanged");
  act(() => current.onStatus.onmessage("unavailable"));
  act(() => old.onStatus.onmessage("changed"));
  expect(result.current).toBe("unavailable");

  rerender(null);
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith(
      "set_active_board",
      expect.objectContaining({ path: null }),
    ),
  );
  expect(result.current).toBe("unchanged");
});
