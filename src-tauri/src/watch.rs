use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant, SystemTime};

use notify::{event::ModifyKind, Event, EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{ipc::Channel, State};

use crate::commands::OpenFiles;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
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

const SCAN_INTERVAL: Duration = Duration::from_secs(30);
const EVENT_DELAY: Duration = Duration::from_millis(150);

enum Message {
    Target(Option<Target>),
    Focus(bool),
    Refresh(PathBuf),
    Watch(u64, bool),
    Stop,
}

struct Target {
    path: PathBuf,
    on_status: Channel<DiskStatus>,
    last_status: Option<DiskStatus>,
}

pub(crate) struct BoardMonitor(Sender<Message>);

impl BoardMonitor {
    pub(crate) fn start(files: OpenFiles, focused: bool) -> std::io::Result<Self> {
        let (sender, receiver) = mpsc::channel();
        let events = sender.clone();
        std::thread::Builder::new()
            .name("board-monitor".into())
            .spawn(move || run(files, receiver, events, focused, SCAN_INTERVAL))?;
        Ok(Self(sender))
    }

    pub(crate) fn focus(&self, focused: bool) {
        let _ = self.0.send(Message::Focus(focused));
    }

    pub(crate) fn refresh(&self, path: PathBuf) {
        let _ = self.0.send(Message::Refresh(path));
    }

    pub(crate) fn stop(&self) {
        let _ = self.0.send(Message::Stop);
    }
}

#[tauri::command]
pub(crate) fn set_active_board(
    monitor: State<'_, BoardMonitor>,
    path: Option<PathBuf>,
    on_status: Channel<DiskStatus>,
) -> Result<(), String> {
    let target = path.map(|path| Target {
        path,
        on_status,
        last_status: None,
    });
    monitor
        .0
        .send(Message::Target(target))
        .map_err(|error| error.to_string())
}

fn run(
    files: OpenFiles,
    messages: Receiver<Message>,
    events: Sender<Message>,
    mut focused: bool,
    scan_interval: Duration,
) {
    let mut target: Option<Target> = None;
    let mut generation = 0;
    let mut watcher = None;
    let mut poll_at = None;
    let mut check_at: Option<Instant> = None;

    loop {
        let deadline = poll_at.into_iter().chain(check_at).min();
        let message = match deadline {
            Some(deadline) => {
                messages.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            }
            None => messages.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };

        let restart = match message {
            Ok(Message::Target(replacement)) => {
                target = replacement;
                true
            }
            Ok(Message::Focus(next)) if focused != next => {
                focused = next;
                true
            }
            Ok(Message::Refresh(path))
                if focused && target.as_ref().is_some_and(|item| item.path == path) =>
            {
                check_at = Some(Instant::now());
                false
            }
            Ok(Message::Watch(current, lost)) if focused && current == generation => {
                if lost {
                    watcher = None;
                    generation += 1;
                }
                check_at.get_or_insert_with(|| Instant::now() + EVENT_DELAY);
                false
            }
            Ok(Message::Stop) | Err(RecvTimeoutError::Disconnected) => break,
            _ => false,
        };
        if restart {
            watcher = None;
            generation += 1;
            poll_at = (focused && target.is_some()).then(Instant::now);
            check_at = None;
        }

        let now = Instant::now();
        let poll = poll_at.is_some_and(|deadline| deadline <= now);
        if poll || check_at.is_some_and(|deadline| deadline <= now) {
            if let Some(target) = &mut target {
                if poll
                    && watcher.is_none()
                    && files
                        .0
                        .lock()
                        .is_ok_and(|files| files.contains_key(&target.path))
                {
                    generation += 1;
                    watcher = watch(&target.path, events.clone(), generation).ok();
                }
                let status = files
                    .0
                    .lock()
                    .ok()
                    .and_then(|files| {
                        let stored = files.get(&target.path)?;
                        Some(disk_status(&target.path, *stored))
                    })
                    .unwrap_or(DiskStatus::Unavailable);
                if target.last_status.as_ref() != Some(&status) {
                    let _ = target.on_status.send(status);
                    target.last_status = Some(status);
                }
            }
            if poll {
                poll_at = Some(Instant::now() + scan_interval);
            }
            check_at = None;
        }
    }
}

fn watch(
    path: &Path,
    events: Sender<Message>,
    generation: u64,
) -> notify::Result<notify::RecommendedWatcher> {
    let parent = path
        .parent()
        .ok_or_else(notify::Error::path_not_found)?
        .to_path_buf();
    let path = path.to_path_buf();
    let watched_parent = parent.clone();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let lost = match result {
            Ok(event) if event.need_rescan() => false,
            Ok(event) if !event.kind.is_access() => {
                let parent_changed = event.paths.contains(&watched_parent);
                if !parent_changed && !event.paths.contains(&path) {
                    return;
                }
                parent_changed
                    && matches!(
                        event.kind,
                        EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
                    )
            }
            Err(_) => true,
            _ => return,
        };
        let _ = events.send(Message::Watch(generation, lost));
    })?;
    watcher.watch(&parent, RecursiveMode::NonRecursive)?;
    Ok(watcher)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn polls_without_file_events_only_after_focus() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let path = file.path().to_path_buf();
        let files = OpenFiles::default();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        files.0.lock().unwrap().insert(path.clone(), Some(modified));

        let (send, receive) = mpsc::channel();
        let events = send.clone();
        let worker_files = files.clone();
        let worker = std::thread::spawn(move || {
            run(
                worker_files,
                receive,
                events,
                false,
                Duration::from_millis(20),
            );
        });
        let (observed, statuses) = mpsc::channel();
        send.send(Message::Target(Some(Target {
            path: path.clone(),
            on_status: Channel::new(move |status| {
                let _ = observed.send(status.deserialize::<String>().unwrap());
                Ok(())
            }),
            last_status: None,
        })))
        .unwrap();

        let background = statuses.recv_timeout(Duration::from_millis(100));
        send.send(Message::Focus(true)).unwrap();
        let initial = statuses.recv_timeout(Duration::from_secs(2));
        // Change the baseline without touching the file or sending a watcher event.
        files.0.lock().unwrap().insert(path, None);
        let polled = statuses.recv_timeout(Duration::from_secs(2));

        send.send(Message::Stop).unwrap();
        worker.join().unwrap();
        assert_eq!(background, Err(RecvTimeoutError::Timeout));
        assert_eq!(initial.unwrap(), "unchanged");
        assert_eq!(polled.unwrap(), "changed");
    }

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
