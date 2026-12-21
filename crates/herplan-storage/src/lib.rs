//! Project storage for HErPlan (ADR-004, docs/format/project-v1.md).
//!
//! Every project file is replaced atomically: the new content goes to a temporary file next to the
//! target, is flushed to disk, and then renamed over the target. A crash at any point leaves either
//! the old or the new file, never a truncated one.
//!
//! Files stay plain JSON and plain Markdown, so other tools (git, Obsidian, a text editor) can read
//! and edit them. Damage is detected by the reader (a JSON file that does not parse, an empty file),
//! not by checksums: a changed checksum would also flag legitimate edits made outside HErPlan.
//!
//! This crate has no Tauri dependency; the desktop shell wraps these functions in commands.

mod archive;
mod assets;
mod atomic;
mod backup;
mod clock;
mod error;
mod layout;
mod lock;
mod model;
mod paths;
mod settings;
mod snapshot;
mod store;
mod walk;
mod watch;
mod write;

pub use archive::{export_bytes, export_files, export_text, export_zip, import_folder, import_zip};
pub use assets::{
    asset_delete, asset_mkdir, asset_move, asset_open_path, import_assets, list_assets, read_asset,
    replace_asset, write_asset,
};
pub use atomic::{
    read_file, remove_stale_temp_files, remove_stale_temp_files_recursive, write_atomic,
    ReadOutcome,
};
pub use backup::{create_backup, list_backups, prune_backups, restore_backup};
pub use error::{code_for, ErrorCode, Result, StorageError};

/// The current moment as ISO 8601 UTC with seconds, e.g. "2026-12-21T10:00:00Z".
pub fn now_iso() -> String {
    clock::Utc::now().iso()
}
pub use layout::{create_project, ensure_layout, path_status, LAYOUT_DIRS};
pub use lock::{process_alive, read_lock, remove_lock, write_lock, LockInfo, LockIpc, LOCK_FILE};
pub use model::{
    AssetEntry, AssetInfo, AssetKind, BackupInfo, BackupKind, DamageReason, DamagedFile, FileText,
    PathStatus, ProjectSnapshot,
};
pub use paths::{require_absolute, validate_rel_path, PROJECT_FILE};
pub use settings::{load_settings, save_report, save_settings, SETTINGS_FILE};
pub use snapshot::{read_project, read_project_file, read_project_untouched};
pub use store::{
    create_snapshot, is_snapshot, list_snapshots, migrate_zip, migrate_zips, prune_snapshots,
    restore_snapshot, snapshot_file, snapshot_if_changed, store_dir, store_objects, stored_object,
    SnapshotEntry,
};
pub use watch::{
    folder_changes, folder_state, ChangeGatherer, ChangeKind, FileChange, FolderChanges,
    FolderState,
};
pub use write::{import_file, write_project};
