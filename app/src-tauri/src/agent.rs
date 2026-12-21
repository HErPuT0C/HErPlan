//! What agents reach of the running program (1.0, spec "ИИ-агенты" 6.5). HErPlan listens on 127.0.0.1 at a
//! port of the system's choosing; the port and a token are written into the lock of the open project
//! (`.herplan/lock`), so only a program that can read the project folder can call. `herplan-cli` sends one line
//! of JSON `{ token, project, tool, args }` per connection; the interface applies the call to the open project
//! (the same code as the console program, app/src/agents) and the answer goes back as one line.

use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use herplan_storage::LockIpc;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

/// A request larger than this is refused (a document of several megabytes still fits).
const MAX_REQUEST: u64 = 32 << 20;
/// How long the interface may take to answer one call.
const ANSWER_WAIT: Duration = Duration::from_secs(120);

struct Server {
    port: u16,
    token: String,
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, Sender<String>>>,
}

static SERVER: OnceLock<Server> = OnceLock::new();

#[derive(Clone, Serialize)]
struct AgentRequest {
    id: u64,
    project: String,
    tool: String,
    args: Value,
}

/// The connector's address written into `.herplan/lock`, when it listens.
pub fn lock_ipc() -> Option<LockIpc> {
    SERVER.get().map(|s| LockIpc {
        port: s.port,
        token: s.token.clone(),
    })
}

fn token() -> String {
    let mut out = String::new();
    let mut seed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    // The keys of RandomState come from the system's randomness.
    for _ in 0..4 {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(seed);
        h.write_u32(std::process::id());
        seed = h.finish();
        out.push_str(&format!("{seed:016x}"));
    }
    out
}

/// Starts listening (once, when the program starts). Without a port the connector writes files instead.
pub fn start(app: AppHandle) {
    let listener = match TcpListener::bind((Ipv4Addr::LOCALHOST, 0)) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("the connector for agents does not listen: {e}");
            return;
        }
    };
    let Ok(port) = listener.local_addr().map(|a| a.port()) else {
        return;
    };
    let server = Server {
        port,
        token: token(),
        next: AtomicU64::new(1),
        waiting: Mutex::new(HashMap::new()),
    };
    if SERVER.set(server).is_err() {
        return;
    }
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            std::thread::spawn(move || {
                let _ = serve(app, stream);
            });
        }
    });
}

fn same_token(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

fn serve(app: AppHandle, stream: TcpStream) -> std::io::Result<()> {
    let server = SERVER.get().expect("the connector listens");
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    let mut line = String::new();
    BufReader::new((&stream).take(MAX_REQUEST)).read_line(&mut line)?;
    let answer = match serde_json::from_str::<Value>(&line) {
        Err(e) => failure("bad_request", &e.to_string()),
        Ok(request) => {
            let token = request.get("token").and_then(Value::as_str).unwrap_or("");
            if !same_token(token, &server.token) {
                failure("denied", "Неверный токен.")
            } else {
                ask(&app, server, request)
            }
        }
    };
    let mut out = &stream;
    out.write_all(answer.as_bytes())?;
    out.write_all(b"\n")?;
    out.flush()
}

fn failure(code: &str, message: &str) -> String {
    json!({ "ok": false, "error": { "code": code, "message": message } }).to_string()
}

/// Passes the call to the interface and waits for its answer.
fn ask(app: &AppHandle, server: &Server, request: Value) -> String {
    let id = server.next.fetch_add(1, Ordering::Relaxed);
    let (send, receive) = channel();
    server
        .waiting
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(id, send);
    let event = AgentRequest {
        id,
        project: request
            .get("project")
            .and_then(Value::as_str)
            .map(|p| PathBuf::from(p).to_string_lossy().into_owned())
            .unwrap_or_default(),
        tool: request
            .get("tool")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        args: request.get("args").cloned().unwrap_or_else(|| json!({})),
    };
    let answer = match app.emit("agent-request", event) {
        Ok(()) => receive
            .recv_timeout(ANSWER_WAIT)
            .unwrap_or_else(|_| failure("timeout", "HErPlan не ответил вовремя.")),
        Err(e) => failure("failed", &e.to_string()),
    };
    server
        .waiting
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(&id);
    answer
}

/// The interface's answer to a call (JSON `{ ok, result | error }`).
#[tauri::command]
pub fn agent_reply(id: u64, reply: String) {
    if let Some(server) = SERVER.get() {
        if let Some(send) = server
            .waiting
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&id)
        {
            let _ = send.send(reply);
        }
    }
}

/// Where `herplan-cli` is: next to the program (the installer and the portable archive put it there).
#[tauri::command]
pub fn agent_cli_path() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let name = if cfg!(windows) {
        "herplan-cli.exe"
    } else {
        "herplan-cli"
    };
    let cli = exe.parent()?.join(name);
    cli.is_file().then(|| cli.to_string_lossy().into_owned())
}
