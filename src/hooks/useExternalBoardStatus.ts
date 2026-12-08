import { Channel, invoke, Resource } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";

type DiskStatus = "unchanged" | "changed" | "unavailable";
const SCAN_INTERVAL_MS = 30_000;
const WATCH_DEBOUNCE_MS = 150;

function monitorBoard(path: string, report: (status: DiskStatus) => void) {
  let stopped = false;
  let scanning = false;
  let requested = false;
  let watcher: Resource | undefined;
  let reconnect = false;
  let debounce: ReturnType<typeof setTimeout> | undefined;

  async function scan() {
    requested = true;
    if (stopped || scanning) return;
    scanning = true;
    try {
      while (requested && !stopped) {
        requested = false;
        if (!watcher || reconnect) {
          reconnect = false;
          await watcher?.close().catch(() => {});
          watcher = undefined;
          if (stopped) return;
          const onChange = new Channel<boolean>((restart) => {
            if (stopped) return;
            reconnect ||= restart;
            clearTimeout(debounce);
            debounce = setTimeout(() => void scan(), WATCH_DEBOUNCE_MS);
          });
          try {
            watcher = new Resource(
              await invoke<number>("watch_board_file", { path, onChange }),
            );
          } catch {
            // Checking the file still works when the watcher cannot be started.
          }
          if (stopped) {
            await watcher?.close().catch(() => {});
            return;
          }
        }
        const status = await invoke<DiskStatus>("check_board_file", { path });
        if (!stopped) report(status);
      }
    } catch {
      if (!stopped) report("unavailable");
    } finally {
      scanning = false;
    }
  }

  const timer = setInterval(() => void scan(), SCAN_INTERVAL_MS);
  void scan();
  return () => {
    stopped = true;
    clearInterval(timer);
    clearTimeout(debounce);
    const closing = watcher;
    watcher = undefined;
    void closing?.close().catch(() => {});
  };
}

export function useExternalBoardStatus(path: string | null) {
  const [status, setStatus] = useState<DiskStatus>("unchanged");

  useEffect(() => {
    if (!path) return;
    let disposed = false;
    let receivedFocusEvent = false;
    let unlisten: (() => void) | undefined;
    let stop: (() => void) | undefined;
    const updateFocus = (focused: boolean) => {
      if (disposed) return;
      if (focused) {
        stop ??= monitorBoard(path, setStatus);
      } else {
        stop?.();
        stop = undefined;
      }
    };

    async function subscribe() {
      const window = getCurrentWindow();
      const remove = await window.onFocusChanged(({ payload }) => {
        receivedFocusEvent = true;
        updateFocus(payload);
      });
      if (disposed) {
        remove();
        return;
      }
      unlisten = remove;
      const focused = await window.isFocused();
      if (!receivedFocusEvent) updateFocus(focused);
    }
    void subscribe().catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
      stop?.();
    };
  }, [path]);

  return status;
}
