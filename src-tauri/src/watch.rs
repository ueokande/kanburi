use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use notify::{event::ModifyKind, Event, EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{ipc::Channel, Manager, Resource, ResourceId, Webview};

use crate::commands::OpenFiles;

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DiskStatus {
    Unchanged,
    Changed,
    Unavailable,
}

fn disk_status(path: &Path, stored: Option<SystemTime>) -> DiskStatus {
    match fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => match metadata.modified() {
            Ok(current) if Some(current) == stored => DiskStatus::Unchanged,
            Ok(_) => DiskStatus::Changed,
            Err(_) => DiskStatus::Unavailable,
        },
        _ => DiskStatus::Unavailable,
    }
}

#[tauri::command]
pub(crate) async fn check_board_file(
    app: tauri::AppHandle,
    path: PathBuf,
) -> Result<DiskStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<OpenFiles>();
        let files = state.0.lock().map_err(|error| error.to_string())?;
        let stored = files.get(&path).ok_or("The file is not open.")?;
        Ok(disk_status(&path, *stored))
    })
    .await
    .map_err(|error| error.to_string())?
}

struct BoardWatcher {
    _watcher: Mutex<notify::RecommendedWatcher>,
}

impl Resource for BoardWatcher {}

#[tauri::command]
pub(crate) async fn watch_board_file(
    webview: Webview,
    path: PathBuf,
    on_change: Channel<bool>,
) -> Result<ResourceId, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = webview.state::<OpenFiles>();
        if !state
            .0
            .lock()
            .map_err(|error| error.to_string())?
            .contains_key(&path)
        {
            return Err("The file is not open.".into());
        }

        let parent = path
            .parent()
            .ok_or("The file has no parent directory.")?
            .to_path_buf();
        let watched_parent = parent.clone();
        let mut watcher =
            notify::recommended_watcher(move |result: notify::Result<Event>| match result {
                Ok(event) if event.need_rescan() => {
                    let _ = on_change.send(false);
                }
                Ok(event) if !event.kind.is_access() => {
                    if event.paths.contains(&watched_parent)
                        && matches!(
                            event.kind,
                            EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
                        )
                    {
                        let _ = on_change.send(true);
                    } else if event.paths.contains(&path) || event.paths.contains(&watched_parent) {
                        let _ = on_change.send(false);
                    }
                }
                Err(_) => {
                    let _ = on_change.send(true);
                }
                _ => {}
            })
            .map_err(|error| error.to_string())?;
        watcher
            .watch(&parent, RecursiveMode::NonRecursive)
            .map_err(|error| error.to_string())?;
        Ok(webview.resources_table().add(BoardWatcher {
            _watcher: Mutex::new(watcher),
        }))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scanning_distinguishes_modification_and_missing_file_without_accepting_them() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let path = file.path();
        let baseline = Some(fs::metadata(path).unwrap().modified().unwrap());
        assert_eq!(disk_status(path, baseline), DiskStatus::Unchanged);

        let handle = fs::OpenOptions::new().write(true).open(path).unwrap();
        handle
            .set_modified(baseline.unwrap() + std::time::Duration::from_secs(2))
            .unwrap();
        assert_eq!(disk_status(path, baseline), DiskStatus::Changed);
        assert_eq!(disk_status(path, baseline), DiskStatus::Changed);

        drop(handle);
        let path = path.to_path_buf();
        file.close().unwrap();
        assert_eq!(disk_status(&path, baseline), DiskStatus::Unavailable);
    }
}
