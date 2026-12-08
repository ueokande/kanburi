import { useEffect, useState } from "react";
import styles from "./FileBoard.module.css";
import { KanbanColumn } from "./KanbanColumn";
import { useSaveStatus } from "../context/BoardContext";
import { useColumns } from "../hooks/useColumns";
import { useBoard } from "../hooks/useBoard";
import { useExternalBoardStatus } from "../hooks/useExternalBoardStatus";
import { fileName } from "../fileNames";

export function FileBoard({
  active,
  onTitleChange,
}: {
  active: boolean;
  onTitleChange: (path: string, title: string | null | undefined) => void;
}) {
  const { board, filePath, isLoading, loadFromPath } = useBoard();
  const columns = useColumns();
  const { status } = useSaveStatus();
  const diskStatus = useExternalBoardStatus(
    active && !isLoading ? filePath : null,
  );
  const [reloadError, setReloadError] = useState<string>();
  const title = board.title?.trim() || fileName(filePath ?? "");
  useEffect(() => {
    if (filePath) onTitleChange(filePath, board.title);
  }, [filePath, board.title, onTitleChange]);

  async function reload() {
    if (!filePath || status.pending || isLoading) return;
    setReloadError(undefined);
    try {
      await loadFromPath(filePath);
    } catch (error) {
      setReloadError(String(error));
    }
  }

  return (
    <>
      <header className={styles.appHeader}>
        <div className={styles.fileHeading}>
          <h1 title={title}>{title}</h1>
          <p title={filePath ?? ""}>{filePath}</p>
        </div>
        <span
          className={`${styles.saveStatus} ${status.error ? styles.saveFailed : status.pending ? styles.saving : ""}`}
          role="status"
        >
          {status.error ? "Save failed" : status.pending ? "Saving…" : "Saved"}
        </span>
        <button
          type="button"
          className={styles.addColBtn}
          onClick={columns.addColumn}
          disabled={isLoading}
        >
          + Add column
        </button>
      </header>
      <div
        role="status"
        className={styles.fileNotice}
        hidden={diskStatus === "unchanged"}
      >
        {diskStatus === "changed" && "This file changed on disk."}
        {diskStatus === "unavailable" && "This file is currently unavailable."}
        {diskStatus !== "unchanged" && (
          <button
            type="button"
            onClick={reload}
            disabled={isLoading || status.pending > 0}
          >
            Reload
          </button>
        )}
      </div>
      {reloadError && (
        <p className={styles.error} role="alert">
          Could not reload: {reloadError}
        </p>
      )}
      {status.error && (
        <p className={styles.error} role="alert">
          Could not save: {status.error}. Your edit was not saved; please retry.
        </p>
      )}
      <div
        className={styles.board}
        ref={(element) => {
          if (element) element.inert = isLoading;
        }}
      >
        {board.columns.map((col) => (
          <KanbanColumn key={col.name} columnName={col.name} />
        ))}
      </div>
    </>
  );
}
