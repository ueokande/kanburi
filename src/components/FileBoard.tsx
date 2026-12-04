import { confirm } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import styles from "./FileBoard.module.css";
import { KanbanColumn } from "./KanbanColumn";
import {
  useSaveStatus,
  useUIDispatch,
  useUIState,
} from "../context/BoardContext";
import { useBoard } from "../hooks/useBoard";
import { useColumns } from "../hooks/useColumns";
import { fileName } from "../fileNames";

export function FileBoard({
  onTitleChange,
}: {
  onTitleChange: (path: string, title: string | null | undefined) => void;
}) {
  const { board, filePath, loadFromPath } = useBoard();
  const columns = useColumns();
  const { status, setStatus, operations } = useSaveStatus();
  const { editingColumn, editingName, newTaskText } = useUIState();
  const uiDispatch = useUIDispatch();
  const boardRef = useRef<HTMLDivElement>(null);
  const confirmingReload = useRef(false);
  const [reloading, setReloading] = useState(false);
  const [reloadError, setReloadError] = useState<string>();
  const [boardVersion, setBoardVersion] = useState(0);
  const title = board.title?.trim() || fileName(filePath ?? "");
  useEffect(() => {
    if (filePath) onTitleChange(filePath, board.title);
  }, [filePath, board.title, onTitleChange]);

  function hasFocusedEditor() {
    const focused = document.activeElement;
    return (
      focused?.matches("input, textarea") && boardRef.current?.contains(focused)
    );
  }

  async function reloadFile() {
    const activity = operations.current;
    if (
      !filePath ||
      activity.saves ||
      activity.reloading ||
      confirmingReload.current
    )
      return;

    confirmingReload.current = true;
    setReloading(true);
    setReloadError(undefined);
    try {
      const hasDraft =
        hasFocusedEditor() ||
        (editingColumn !== null && editingName !== editingColumn) ||
        Object.values(newTaskText).some((text) => text.trim());
      if (
        hasDraft &&
        !(await confirm(
          "Discard unfinished edits and reload this file from disk?",
          {
            title: "Reload file",
            kind: "warning",
            okLabel: "Reload",
            cancelLabel: "Cancel",
          },
        ))
      )
        return;

      // Leaving an editor to open the confirmation can start an automatic save.
      if (activity.saves) return;
      activity.reloading = true;
      await loadFromPath(filePath);
      uiDispatch({ type: "RESET_BOARD_UI" });
      setBoardVersion((version) => version + 1);
      setStatus({ pending: 0 });
    } catch (error) {
      setReloadError(String(error));
    } finally {
      activity.reloading = false;
      confirmingReload.current = false;
      setReloading(false);
    }
  }

  return (
    <>
      <header className={styles.appHeader}>
        <div className={styles.fileHeading}>
          <h1 title={title}>{title}</h1>
          <p title={filePath ?? ""}>{filePath}</p>
        </div>
        <div className={styles.fileActions}>
          <span
            className={`${styles.saveStatus} ${status.error ? styles.saveFailed : status.pending ? styles.saving : ""}`}
            role="status"
          >
            {reloading
              ? "Reloading…"
              : status.error
                ? "Save failed"
                : status.pending
                  ? "Saving…"
                  : "Saved"}
          </span>
          <button
            type="button"
            className={styles.reloadBtn}
            aria-label="Reload file"
            title="Reload file"
            aria-disabled={reloading || status.pending > 0}
            onMouseDown={(event) => {
              if (hasFocusedEditor()) event.preventDefault();
            }}
            onClick={reloadFile}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M20 7v5h-5M4 17v-5h5M6.2 7a7 7 0 0 1 11-1l2.8 3M4 15l2.8 3a7 7 0 0 0 11-1" />
            </svg>
          </button>
        </div>
        <button
          type="button"
          className={styles.addColBtn}
          disabled={reloading}
          onClick={columns.addColumn}
        >
          + Add column
        </button>
      </header>
      {status.error && (
        <p className={styles.error} role="alert">
          Could not save: {status.error}. Your edit was not saved; please retry.
        </p>
      )}
      {reloadError && (
        <p className={styles.error} role="alert">
          Could not reload file: {reloadError}
        </p>
      )}
      <div
        ref={boardRef}
        key={boardVersion}
        className={styles.board}
        {...(operations.current.reloading ? { inert: "" } : {})}
      >
        {board.columns.map((col) => (
          <KanbanColumn key={col.name} columnName={col.name} />
        ))}
      </div>
    </>
  );
}
