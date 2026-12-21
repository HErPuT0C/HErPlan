//! Changes made to a project from outside (1.0, spec "ИИ-агенты", 4.1): agents, git or a text editor write
//! files while HErPlan has the project open. The folder is looked at a few times a second: a file whose size or
//! time of change differs from the last look is reported once nothing has changed for a moment, so a tool
//! that writes many files in a row is reported in one go. What changed in a file is decided by its content,
//! by the interface: a file HErPlan wrote itself holds what HErPlan knows.
//!
//! Looking instead of subscribing to the system's notifications works the same on local disks, network
//! folders and synchronized folders (OneDrive), and needs no extra library.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

use crate::atomic::is_temp_name;
use crate::paths::PROJECT_FILE;

/// Size and time of change of each file the interface reads, by project-relative path.
pub type FolderState = BTreeMap<String, (u64, u128)>;

/// A file that appeared, changed or went away between two looks.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub kind: ChangeKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ChangeKind {
    Created,
    Modified,
    Deleted,
}

/// What the folder holds now: `project.json`, `data/**`, `documents/**` and `assets/**`, without temporary
/// files of interrupted writes. Files that cannot be looked at (locked for a moment) are left out of this look.
pub fn folder_state(dir: &Path) -> FolderState {
    let mut out = FolderState::new();
    look(&dir.join(PROJECT_FILE), PROJECT_FILE, &mut out);
    for root in ["data", "documents", "assets"] {
        walk(&dir.join(root), root, &mut out);
    }
    out
}

fn look(abs: &Path, rel: &str, out: &mut FolderState) {
    if let Ok(meta) = fs::metadata(abs) {
        if meta.is_file() {
            let time = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            out.insert(rel.to_owned(), (meta.len(), time));
        }
    }
}

fn walk(abs: &Path, rel: &str, out: &mut FolderState) {
    let Ok(entries) = fs::read_dir(abs) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_temp_name(&name) {
            continue;
        }
        let child = format!("{rel}/{name}");
        match entry.file_type() {
            Ok(t) if t.is_dir() => walk(&entry.path(), &child, out),
            Ok(_) => look(&entry.path(), &child, out),
            Err(_) => {}
        }
    }
}

/// The files that differ between two looks, sorted by path.
pub fn folder_changes(before: &FolderState, after: &FolderState) -> Vec<FileChange> {
    let mut out = Vec::new();
    for (path, now) in after {
        match before.get(path) {
            None => out.push(FileChange {
                path: path.clone(),
                kind: ChangeKind::Created,
            }),
            Some(was) if was != now => out.push(FileChange {
                path: path.clone(),
                kind: ChangeKind::Modified,
            }),
            Some(_) => {}
        }
    }
    for path in before.keys() {
        if !after.contains_key(path) {
            out.push(FileChange {
                path: path.clone(),
                kind: ChangeKind::Deleted,
            });
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

/// The changes of one project folder, as sent to the window.
#[derive(Debug, Clone, serde::Serialize)]
pub struct FolderChanges {
    pub dir: String,
    pub changes: Vec<FileChange>,
}

/// Gathers changes over several looks and gives them out once a look finds nothing new (the debounce).
#[derive(Default)]
pub struct ChangeGatherer {
    pending: BTreeMap<String, ChangeKind>,
}

impl ChangeGatherer {
    /// Takes the changes of one look; returns the gathered changes when this look found none and some were
    /// waiting.
    pub fn take(&mut self, changes: Vec<FileChange>) -> Option<Vec<FileChange>> {
        if changes.is_empty() {
            if self.pending.is_empty() {
                return None;
            }
            let out = std::mem::take(&mut self.pending)
                .into_iter()
                .map(|(path, kind)| FileChange { path, kind })
                .collect();
            return Some(out);
        }
        for c in changes {
            let kind = match (self.pending.get(&c.path), c.kind) {
                // Created and then changed is still new; created and then deleted is nothing.
                (Some(ChangeKind::Created), ChangeKind::Deleted) => {
                    self.pending.remove(&c.path);
                    continue;
                }
                (Some(ChangeKind::Created), _) => ChangeKind::Created,
                (Some(ChangeKind::Deleted), ChangeKind::Created) => ChangeKind::Modified,
                (_, kind) => kind,
            };
            self.pending.insert(c.path, kind);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_created_modified_and_deleted_files_once_quiet() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        fs::create_dir_all(dir.join("documents/Мир")).unwrap();
        fs::create_dir_all(dir.join("data/graphs")).unwrap();
        fs::create_dir_all(dir.join(".herplan")).unwrap();
        fs::write(dir.join("project.json"), "{}").unwrap();
        fs::write(dir.join("data/graphs/g.json"), "{}").unwrap();
        let first = folder_state(dir);
        assert_eq!(first.len(), 2);

        fs::write(dir.join("documents/Мир/Локации.md"), "# Лес").unwrap();
        fs::write(dir.join("data/graphs/g.json"), "{\"nodes\":[]}").unwrap();
        fs::write(dir.join(".herplan/lock"), "{}").unwrap();
        fs::write(dir.join("documents/Мир/.Локации.md.tmp-1"), "x").unwrap();
        let second = folder_state(dir);
        let changes = folder_changes(&first, &second);
        assert_eq!(
            changes,
            vec![
                FileChange {
                    path: "data/graphs/g.json".into(),
                    kind: ChangeKind::Modified
                },
                FileChange {
                    path: "documents/Мир/Локации.md".into(),
                    kind: ChangeKind::Created
                },
            ]
        );

        let mut gather = ChangeGatherer::default();
        assert!(gather.take(changes).is_none());
        fs::remove_file(dir.join("data/graphs/g.json")).unwrap();
        let third = folder_state(dir);
        assert!(gather.take(folder_changes(&second, &third)).is_none());
        let out = gather.take(Vec::new()).unwrap();
        assert_eq!(
            out,
            vec![
                FileChange {
                    path: "data/graphs/g.json".into(),
                    kind: ChangeKind::Deleted
                },
                FileChange {
                    path: "documents/Мир/Локации.md".into(),
                    kind: ChangeKind::Created
                },
            ]
        );
        assert!(gather.take(Vec::new()).is_none());
    }
}
