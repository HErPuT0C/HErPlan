//! The lock of an open project (1.0, spec "ИИ-агенты", 3.3): `.herplan/lock` exists while HErPlan has
//! the project open and tells other programs (agents, scripts, `herplan-cli`) whether they may write files:
//!
//! - no lock, or a lock of a process that no longer runs: write files;
//! - a lock with `watching: true` and `unsaved: false`: write files, HErPlan takes them in;
//! - otherwise: write through HErPlan (`ipc`, the connector) or wait until the owner saves.
//!
//! The file is JSON in the documented key order and is replaced atomically, like project files.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::atomic::write_atomic;
use crate::error::{AtPath, Result};

/// Where the lock lives inside a project.
pub const LOCK_FILE: &str = ".herplan/lock";

/// How the connector reaches the running program (1.0, stage 4): a port on 127.0.0.1 and a token.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LockIpc {
    pub port: u16,
    pub token: String,
}

/// Contents of `.herplan/lock`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockInfo {
    pub pid: u32,
    /// "HErPlan 1.0.0".
    pub app: String,
    pub started_at: String,
    /// The program has changes of this project not yet written to disk.
    pub unsaved: bool,
    /// The program takes in changes made to the files from outside.
    pub watching: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ipc: Option<LockIpc>,
}

fn lock_path(dir: &Path) -> PathBuf {
    dir.join(".herplan").join("lock")
}

/// Writes the lock of the project in `dir`.
pub fn write_lock(dir: &Path, info: &LockInfo) -> Result<()> {
    let path = lock_path(dir);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).at(parent)?;
    }
    let mut text = serde_json::to_string_pretty(info).expect("the lock serializes");
    text.push('\n');
    write_atomic(&path, text.as_bytes()).at(&path)
}

/// Reads the lock of the project in `dir`; `None` when there is none or it cannot be read.
pub fn read_lock(dir: &Path) -> Option<LockInfo> {
    let text = fs::read_to_string(lock_path(dir)).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

/// Removes the lock if it is the one of process `pid` (another program may have opened the project since).
pub fn remove_lock(dir: &Path, pid: u32) -> Result<()> {
    let path = lock_path(dir);
    match read_lock(dir) {
        Some(lock) if lock.pid != pid => Ok(()),
        _ => match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(crate::error::StorageError::io(&e, &path)),
        },
    }
}

/// True while a process with this id runs. A lock of a process that is gone is stale (a crash).
pub fn process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }
    alive(pid)
}

#[cfg(windows)]
fn alive(pid: u32) -> bool {
    // tasklist would need a console; asking the system for the process is enough.
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut core::ffi::c_void;
        fn GetExitCodeProcess(process: *mut core::ffi::c_void, code: *mut u32) -> i32;
    }
    // SAFETY: plain Win32 calls; the handle is owned and closed by `OwnedHandle`.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            // Access denied means it exists (another user's process); anything else means it does not.
            return io::Error::last_os_error().raw_os_error() == Some(5);
        }
        let owned = OwnedHandle::from_raw_handle(handle);
        let mut code = 0u32;
        let ok = GetExitCodeProcess(handle, &mut code) != 0;
        drop(owned);
        ok && code == STILL_ACTIVE
    }
}

#[cfg(not(windows))]
fn alive(pid: u32) -> bool {
    Path::new(&format!("/proc/{pid}")).exists()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(pid: u32) -> LockInfo {
        LockInfo {
            pid,
            app: "HErPlan 1.0.0".into(),
            started_at: "2026-12-21T10:00:00Z".into(),
            unsaved: false,
            watching: true,
            ipc: None,
        }
    }

    #[test]
    fn writes_reads_and_removes_the_lock() {
        let tmp = tempfile::tempdir().unwrap();
        let info = sample(std::process::id());
        write_lock(tmp.path(), &info).unwrap();
        let text = fs::read_to_string(tmp.path().join(".herplan/lock")).unwrap();
        // The documented key order.
        let keys: Vec<usize> = [
            "\"pid\"",
            "\"app\"",
            "\"startedAt\"",
            "\"unsaved\"",
            "\"watching\"",
        ]
        .iter()
        .map(|k| text.find(k).unwrap())
        .collect();
        assert!(keys.windows(2).all(|w| w[0] < w[1]), "{text}");
        assert!(!text.contains("ipc"));
        assert_eq!(read_lock(tmp.path()), Some(info.clone()));
        // Another process's lock stays.
        remove_lock(tmp.path(), info.pid + 1).unwrap();
        assert!(read_lock(tmp.path()).is_some());
        remove_lock(tmp.path(), info.pid).unwrap();
        assert!(read_lock(tmp.path()).is_none());
        remove_lock(tmp.path(), info.pid).unwrap();
    }

    #[test]
    fn keeps_the_connector_address() {
        let tmp = tempfile::tempdir().unwrap();
        let mut info = sample(7);
        info.ipc = Some(LockIpc {
            port: 52731,
            token: "abc".into(),
        });
        write_lock(tmp.path(), &info).unwrap();
        assert_eq!(read_lock(tmp.path()).unwrap().ipc, info.ipc);
    }

    #[test]
    fn tells_a_running_process_from_a_gone_one() {
        assert!(process_alive(std::process::id()));
        assert!(!process_alive(0));
        assert!(!process_alive(u32::MAX - 1));
    }
}
