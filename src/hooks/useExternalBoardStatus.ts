import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export type DiskStatus = "unchanged" | "changed" | "unavailable";
let selection = Promise.resolve();

export function useExternalBoardStatus(path: string | null): DiskStatus {
  const [result, setResult] = useState<{
    path: string | null;
    status: DiskStatus;
  }>();

  useEffect(() => {
    let disposed = false;
    // Send tab changes in order, even when a previous IPC call is pending.
    selection = selection
      .then(async () => {
        if (disposed) return;
        const onStatus = new Channel<DiskStatus>((status) => {
          if (!disposed) setResult({ path, status });
        });
        await invoke("set_active_board", { path, onStatus });
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [path]);

  return result?.path === path ? result.status : "unchanged";
}
