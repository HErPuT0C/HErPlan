//! Reaching HErPlan while it has the project open (spec "ИИ-агенты" 6.5): the lock `.herplan/lock` names a port
//! on 127.0.0.1 and a token. A call goes there as one line of JSON and the answer comes back as one line; the
//! program applies the change to the open project, the owner sees it at once and the program saves it.

use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

use herplan_storage as storage;
use serde_json::{json, Value};

/// Who writes the project's files.
pub enum Route {
    /// HErPlan is closed (or its lock is stale): the console program reads and writes the files itself.
    Files,
    /// HErPlan has the project open and listens: calls go to it.
    App(storage::LockIpc),
    /// HErPlan has the project open and cannot take calls; files may be written only if it takes them in.
    Busy { unsaved: bool, watching: bool },
}

pub fn route(dir: &Path) -> Route {
    match storage::read_lock(dir) {
        Some(lock) if storage::process_alive(lock.pid) => match lock.ipc {
            Some(ipc) => Route::App(ipc),
            None => Route::Busy {
                unsaved: lock.unsaved,
                watching: lock.watching,
            },
        },
        _ => Route::Files,
    }
}

/// One call to the running program; its answer `{ ok, result | error }`.
pub fn call(ipc: &storage::LockIpc, dir: &Path, tool: &str, args: &Value) -> Result<Value, String> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, ipc.port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(3)).map_err(|e| {
        format!("HErPlan открыт, но не отвечает ({e}). Закройте его или откройте проект заново.")
    })?;
    stream.set_read_timeout(Some(Duration::from_secs(150))).ok();
    stream.set_write_timeout(Some(Duration::from_secs(30))).ok();
    let request = json!({
        "token": ipc.token,
        "project": dir.to_string_lossy(),
        "tool": tool,
        "args": args,
    });
    let mut line = request.to_string();
    line.push('\n');
    stream
        .write_all(line.as_bytes())
        .map_err(|e| e.to_string())?;
    stream.flush().map_err(|e| e.to_string())?;
    let mut answer = String::new();
    BufReader::new(stream)
        .read_line(&mut answer)
        .map_err(|e| format!("HErPlan не ответил: {e}"))?;
    if answer.trim().is_empty() {
        return Err("HErPlan не ответил.".to_owned());
    }
    serde_json::from_str(&answer).map_err(|e| e.to_string())
}
