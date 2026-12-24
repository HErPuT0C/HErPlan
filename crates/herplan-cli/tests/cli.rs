//! herplan-cli as agents and scripts run it (spec "ИИ-агенты" 6.2–6.5), on a small synthetic project.

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{json, Value};

const CLI: &str = env!("CARGO_BIN_EXE_herplan-cli");

fn project() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    for sub in [
        "data/graphs",
        "data/boards",
        "data/entities",
        "documents",
        "assets",
    ] {
        fs::create_dir_all(p.join(sub)).unwrap();
    }
    fs::write(
        p.join("project.json"),
        r#"{ "format": "herplan-project", "formatVersion": 1, "id": "p1", "name": "Проверка", "description": "",
             "cover": null, "createdAt": "2026-12-01T10:00:00Z", "updatedAt": "2026-12-01T10:00:00Z", "createdWith": "1.0.0" }"#,
    )
    .unwrap();
    fs::write(
        p.join("data/graphs/g1.json"),
        r#"{ "id": "g1", "kind": "freeform", "name": "Карта",
             "nodes": [
               { "id": "a", "kind": "node", "title": "Келья", "x": 0, "y": 0, "w": 240, "h": 120, "text": "Начало" },
               { "id": "b", "kind": "node", "title": "Двор", "x": 360, "y": 0, "w": 240, "h": 120, "text": "" }
             ],
             "edges": [ { "id": "e1", "from": { "node": "a", "port": "out" }, "to": { "node": "b", "port": "in" } } ],
             "groups": [ { "id": "gr", "title": "Монастырь", "x": -40, "y": -68, "w": 680, "h": 228, "members": ["a", "b"] } ] }"#,
    )
    .unwrap();
    fs::write(
        p.join("documents/Диздок.md"),
        "---\nherplan-id: doc1\n---\n# Обзор {#ov1234}\n\nТекст.\n\n## Механики {#mech01}\n\nБой.\n",
    )
    .unwrap();
    fs::write(
        p.join("documents/Квест.md"),
        "---\nherplan-id: doc2\n---\n# Начало\n\nСм. [[doc1#mech01]] и [[g1/a]].\n",
    )
    .unwrap();
    dir
}

fn run(dir: &Path, args: &[&str]) -> (i32, String) {
    let out = Command::new(CLI)
        .args(args)
        .arg("--project")
        .arg(dir)
        .output()
        .unwrap();
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
    )
}

#[test]
fn a_clean_project_checks_with_code_0() {
    let dir = project();
    let (code, out) = run(dir.path(), &["check", "--json"]);
    let reply: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(reply["result"]["counts"]["error"], 0, "{out}");
    assert_eq!(code, 0);
}

#[test]
fn check_finds_a_broken_edge_a_repeated_id_and_a_link_to_a_deleted_document() {
    let dir = project();
    let p = dir.path();
    let mut g: Value =
        serde_json::from_str(&fs::read_to_string(p.join("data/graphs/g1.json")).unwrap()).unwrap();
    g["edges"].as_array_mut().unwrap().push(json!({ "id": "e2", "from": { "node": "a", "port": "out" }, "to": { "node": "zz", "port": "in" } }));
    let copy = g["nodes"][0].clone();
    g["nodes"].as_array_mut().unwrap().push(copy);
    fs::write(p.join("data/graphs/g1.json"), g.to_string()).unwrap();
    fs::remove_file(p.join("documents/Диздок.md")).unwrap();
    let (code, out) = run(p, &["check", "--json"]);
    assert_eq!(code, 1, "{out}");
    let reply: Value = serde_json::from_str(&out).unwrap();
    let codes: Vec<&str> = reply["result"]["problems"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["code"].as_str().unwrap())
        .collect();
    for wanted in ["edgeNoNode", "duplicateId", "linkNowhere"] {
        assert!(codes.contains(&wanted), "{wanted} in {codes:?}");
    }
    // Human-readable output names the file and the object.
    let (_, text) = run(p, &["check"]);
    assert!(text.contains("data/graphs/g1.json [e2]"), "{text}");
}

#[test]
fn index_and_render_write_their_files() {
    let dir = project();
    let p = dir.path();
    let (code, _) = run(p, &["index"]);
    assert_eq!(code, 0);
    let index: Value =
        serde_json::from_str(&fs::read_to_string(p.join(".herplan/index.json")).unwrap()).unwrap();
    assert_eq!(index["documents"].as_array().unwrap().len(), 2);
    assert!(p.join("AGENTS.md").is_file() && p.join(".herplan/FORMAT.md").is_file());
    let out = p.join("g1.png");
    let (code, text) = run(
        p,
        &["render", "--graph", "g1", "--out", out.to_str().unwrap()],
    );
    assert_eq!(code, 0, "{text}");
    assert_eq!(&fs::read(&out).unwrap()[..4], b"\x89PNG");
}

struct Mcp {
    child: std::process::Child,
    out: BufReader<std::process::ChildStdout>,
    next: u64,
}

impl Mcp {
    fn start(dir: &Path) -> Mcp {
        let mut child = Command::new(CLI)
            .args(["mcp", "--project"])
            .arg(dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let out = BufReader::new(child.stdout.take().unwrap());
        let mut mcp = Mcp {
            child,
            out,
            next: 0,
        };
        let init = mcp.request("initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } }));
        assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
        mcp.send(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
        mcp
    }

    fn send(&mut self, message: Value) {
        let stdin = self.child.stdin.as_mut().unwrap();
        writeln!(stdin, "{message}").unwrap();
        stdin.flush().unwrap();
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        self.send(json!({ "jsonrpc": "2.0", "id": self.next, "method": method, "params": params }));
        let mut line = String::new();
        self.out.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }

    /// (isError, the JSON in the text content)
    fn tool(&mut self, name: &str, args: Value) -> (bool, Value) {
        let r = self.request("tools/call", json!({ "name": name, "arguments": args }));
        let text = r["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_owned();
        (
            r["result"]["isError"] == true,
            serde_json::from_str(&text).unwrap(),
        )
    }
}

impl Drop for Mcp {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn the_connector_rewrites_a_section_refuses_an_old_rev_and_adds_a_node() {
    let dir = project();
    let p = dir.path();
    let mut mcp = Mcp::start(p);
    let tools = mcp.request("tools/list", json!({}));
    assert!(tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "patch_graph"));
    let (failed, doc) = mcp.tool("read_doc", json!({ "id": "doc1", "anchor": "Механики" }));
    assert!(!failed);
    assert_eq!(doc["anchor"], "mech01");
    let rev = doc["rev"].as_str().unwrap().to_owned();
    let (failed, answer) = mcp.tool("write_doc", json!({ "id": "doc1", "anchor": "mech01", "text": "## Механики\n\nБой и магия.", "base_rev": rev, "author": "claude" }));
    assert!(!failed, "{answer}");
    let file = fs::read_to_string(p.join("documents/Диздок.md")).unwrap();
    assert!(
        file.contains("updated-by: claude")
            && file.contains("## Механики {#mech01}\n\nБой и магия."),
        "{file}"
    );
    let (failed, answer) = mcp.tool("write_doc", json!({ "id": "doc1", "anchor": "mech01", "text": "## Механики\n\nСтарое.", "base_rev": rev, "author": "claude" }));
    assert!(failed);
    assert_eq!(answer["code"], "stale");
    assert!(!fs::read_to_string(p.join("documents/Диздок.md"))
        .unwrap()
        .contains("Старое"));
    let (_, graph) = mcp.tool("read_graph", json!({ "id": "g1" }));
    let (failed, answer) = mcp.tool("patch_graph", json!({ "id": "g1", "base_rev": graph["rev"], "author": "claude",
        "ops": [{ "op": "add_node", "node": { "kind": "node", "title": "Колокольня" }, "group": "gr" }, { "op": "add_edge", "from": "b", "to": "a" }] }));
    assert!(!failed, "{answer}");
    let g: Value =
        serde_json::from_str(&fs::read_to_string(p.join("data/graphs/g1.json")).unwrap()).unwrap();
    assert_eq!(g["nodes"].as_array().unwrap().len(), 3);
    assert_eq!(g["groups"][0]["members"].as_array().unwrap().len(), 3);
    // The owner sees what the agent changed.
    let seen: Value =
        serde_json::from_str(&fs::read_to_string(p.join(".herplan/seen.json")).unwrap()).unwrap();
    assert_eq!(seen["files"]["data/graphs/g1.json"]["by"], "claude");
    let (failed, picture) = mcp.tool("render", json!({ "graph": "g1" }));
    assert!(!failed, "{picture}");
    assert!(Path::new(picture["path"].as_str().unwrap()).is_file());
}

#[test]
fn an_agent_asks_a_question_and_leaves_a_list_to_check() {
    let dir = project();
    let p = dir.path();
    let mut mcp = Mcp::start(p);
    let (failed, asked) = mcp.tool(
        "ask",
        json!({ "title": "Бой — пошаговый?", "options": ["Да", "Нет"], "recommended": "a",
        "links": [{ "kind": "document", "id": "doc1", "anchor": "mech01" }], "author": "claude" }),
    );
    assert!(!failed, "{asked}");
    let path = asked["path"].as_str().unwrap();
    let q: Value = serde_json::from_str(&fs::read_to_string(p.join(path)).unwrap()).unwrap();
    assert_eq!(q["status"], "open");
    assert_eq!(q["options"][1]["id"], "b");
    assert_eq!(q["links"][0]["anchor"], "mech01");
    let (_, open) = mcp.tool("questions", json!({}));
    assert_eq!(open.as_array().unwrap().len(), 1);
    let (failed, checks) = mcp.tool(
        "create_checks",
        json!({ "title": "Бой", "items": [
            { "text": "Ударить", "options": ["Медленно", { "text": "В самый раз", "means": "works" }] },
            "Заблокировать"
        ], "author": "claude" }),
    );
    assert!(!failed, "{checks}");
    let list: Value = serde_json::from_str(
        &fs::read_to_string(p.join(checks["path"].as_str().unwrap())).unwrap(),
    )
    .unwrap();
    assert_eq!(list["items"][0]["options"][1]["id"], "b");
    assert_eq!(list["items"][0]["options"][1]["means"], "works");
    assert_eq!(list["items"][1]["status"], "pending");
    assert!(list["items"][1].get("options").is_none());
    let (_, pending) = mcp.tool("checks", json!({}));
    assert_eq!(pending[0]["counts"]["pending"], 2);
    // A question is not an edit of the owner's files: nothing is marked "changed outside".
    let seen = fs::read_to_string(p.join(".herplan/seen.json")).unwrap_or_default();
    assert!(!seen.contains("data/questions/"), "{seen}");
    // A link of a decision to a section that is not there is a problem of check.
    fs::create_dir_all(p.join("data/decisions")).unwrap();
    fs::write(
        p.join("data/decisions/d1.json"),
        r#"{ "id": "d1", "title": "Да", "links": [ { "kind": "document", "id": "doc1", "anchor": "nope" } ] }"#,
    )
    .unwrap();
    let (code, out) = run(p, &["check"]);
    assert_eq!(code, 0, "{out}");
    assert!(out.contains("doc1#nope"), "{out}");
}

fn lock(dir: &Path, ipc: Option<(u16, &str)>, unsaved: bool) {
    let mut lock = json!({ "pid": std::process::id(), "app": "HErPlan 1.0.0", "startedAt": "2026-12-21T10:00:00Z",
        "unsaved": unsaved, "watching": true });
    if let Some((port, token)) = ipc {
        lock["ipc"] = json!({ "port": port, "token": token });
    }
    fs::create_dir_all(dir.join(".herplan")).unwrap();
    fs::write(dir.join(".herplan/lock"), lock.to_string()).unwrap();
}

#[test]
fn while_herplan_has_the_project_open_calls_go_to_it_with_the_token() {
    let dir = project();
    let p = dir.path();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    lock(
        p,
        Some((listener.local_addr().unwrap().port(), "secret")),
        true,
    );
    let app = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut line = String::new();
        BufReader::new(&stream).read_line(&mut line).unwrap();
        let request: Value = serde_json::from_str(&line).unwrap();
        let mut out = &stream;
        writeln!(
            out,
            "{}",
            json!({ "ok": true, "result": { "rev": "from-app" } })
        )
        .unwrap();
        request
    });
    let mut mcp = Mcp::start(p);
    let (failed, answer) = mcp.tool(
        "write_doc",
        json!({ "id": "doc1", "text": "x", "base_rev": "r", "author": "claude" }),
    );
    assert!(!failed);
    assert_eq!(answer["rev"], "from-app");
    let request = app.join().unwrap();
    assert_eq!(request["token"], "secret");
    assert_eq!(request["tool"], "write_doc");
    assert_eq!(request["args"]["author"], "claude");
    // The files were left to HErPlan.
    assert!(!fs::read_to_string(p.join("documents/Диздок.md"))
        .unwrap()
        .contains("updated-by"));
}

#[test]
fn without_a_connector_an_open_project_with_unsaved_changes_is_not_written() {
    let dir = project();
    let p = dir.path();
    lock(p, None, true);
    let mut mcp = Mcp::start(p);
    let (_, doc) = mcp.tool("read_doc", json!({ "id": "doc1" }));
    let (failed, answer) = mcp.tool(
        "write_doc",
        json!({ "id": "doc1", "text": "x", "base_rev": doc["rev"], "author": "claude" }),
    );
    assert!(failed);
    assert_eq!(answer["code"], "busy");
}
