//! The MCP connector over stdio (spec "ИИ-агенты" 6.5): JSON-RPC 2.0, one message per line. It answers
//! `initialize`, `ping`, `tools/list` and `tools/call`; notifications get no answer.

use std::io::{self, BufRead, Write};
use std::path::Path;

use serde_json::{json, Value};

use crate::engine::Engine;
use crate::tools::call_tool;

/// Versions of the protocol this server speaks, newest first.
const VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS: &str = "Проект HErPlan (геймдизайн). Сначала index() — оглавление; read_doc и read_graph возвращают rev, \
его нужно передать как base_rev в write_doc, patch_graph и update_task. В author пишите своё имя (например, claude). \
Если запись отклонена как stale — перечитайте объект и повторите. Вопрос владельцу — ask (ответ — в questions), \
его решения — decisions, в конце задачи — create_checks со списком того, что проверить в игре: к пунктам можно дать свои варианты ответа (что он ответил — в checks). \
Описание формата — в .herplan/FORMAT.md проекта.";

pub fn serve(dir: &Path, engine: &Engine) -> io::Result<()> {
    let tools = engine
        .run("tools", &json!({}))
        .ok()
        .and_then(|r| r.get("result").cloned())
        .unwrap_or_else(|| json!([]));
    let stdin = io::stdin();
    let mut stdout = io::stdout().lock();
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let message: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                send(
                    &mut stdout,
                    &error(Value::Null, -32700, &format!("Parse error: {e}")),
                )?;
                continue;
            }
        };
        if let Some(batch) = message.as_array() {
            let answers: Vec<Value> = batch
                .iter()
                .filter_map(|m| answer(dir, engine, &tools, m))
                .collect();
            if !answers.is_empty() {
                send(&mut stdout, &Value::Array(answers))?;
            }
        } else if let Some(reply) = answer(dir, engine, &tools, &message) {
            send(&mut stdout, &reply)?;
        }
    }
    Ok(())
}

fn send(out: &mut impl Write, value: &Value) -> io::Result<()> {
    let mut text = value.to_string();
    text.push('\n');
    out.write_all(text.as_bytes())?;
    out.flush()
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn ok(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn answer(dir: &Path, engine: &Engine, tools: &Value, message: &Value) -> Option<Value> {
    let id = message.get("id").cloned();
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    // A notification (no id) or a response to us: nothing to say.
    let id = id?;
    Some(match method {
        "initialize" => {
            let asked = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("");
            let version = VERSIONS
                .iter()
                .find(|v| **v == asked)
                .unwrap_or(&VERSIONS[0]);
            ok(
                id,
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": "herplan", "title": "HErPlan", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": INSTRUCTIONS,
                }),
            )
        }
        "ping" => ok(id, json!({})),
        "tools/list" => ok(id, json!({ "tools": tools })),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let known = tools.as_array().is_some_and(|list| {
                list.iter()
                    .any(|t| t.get("name").and_then(Value::as_str) == Some(name))
            });
            if !known {
                return Some(error(id, -32602, &format!("Unknown tool: {name}")));
            }
            let reply = call_tool(dir, engine, name, &args);
            let failed = reply.get("ok") != Some(&Value::Bool(true));
            let body = if failed {
                reply.get("error").cloned().unwrap_or(reply)
            } else {
                reply.get("result").cloned().unwrap_or(Value::Null)
            };
            let text = serde_json::to_string_pretty(&body).unwrap_or_default();
            ok(
                id,
                json!({ "content": [{ "type": "text", "text": text }], "isError": failed }),
            )
        }
        _ => error(id, -32601, &format!("Method not found: {method}")),
    })
}
