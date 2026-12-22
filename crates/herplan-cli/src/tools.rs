//! One call of an agent's tool, wherever it has to go: to HErPlan when it has the project open, to the files
//! otherwise (spec "ИИ-агенты" 6.5). A picture of a graph comes back as SVG and is written as PNG here.

use std::fs;
use std::path::Path;

use serde_json::{json, Value};

use crate::engine::Engine;
use crate::ipc::{self, Route};
use crate::png;

/// Tools that only read: they may read the files even while HErPlan has the project open without a connector.
const READ_ONLY: &[&str] = &[
    "index",
    "read_doc",
    "search",
    "read_graph",
    "tasks",
    "questions",
    "decisions",
    "checks",
    "check",
    "render",
];

fn failure(code: &str, message: &str) -> Value {
    json!({ "ok": false, "error": { "code": code, "message": message } })
}

pub fn call_tool(dir: &Path, engine: &Engine, tool: &str, args: &Value) -> Value {
    let reply = match ipc::route(dir) {
        Route::App(ipc) => ipc::call(&ipc, dir, tool, args).unwrap_or_else(|e| failure("app_unreachable", &e)),
        Route::Busy { unsaved, watching } if !READ_ONLY.contains(&tool) && (unsaved || !watching) => failure(
            "busy",
            "HErPlan открыт и не может принять правку: в проекте есть несохранённые изменения или он не следит за папкой. Подождите, пока владелец сохранит, или попросите закрыть проект.",
        ),
        _ => engine
            .run("tool", &json!({ "name": tool, "args": args }))
            .unwrap_or_else(|e| failure("failed", &e)),
    };
    if tool == "render" {
        return picture(dir, args, reply);
    }
    reply
}

/// The SVG of a graph written as `.herplan/render/<graph>[-<group>].png`; the answer names the file.
fn picture(dir: &Path, args: &Value, mut reply: Value) -> Value {
    let Some(result) = reply.get_mut("result").and_then(Value::as_object_mut) else {
        return reply;
    };
    let Some(svg) = result
        .remove("svg")
        .and_then(|v| v.as_str().map(str::to_owned))
    else {
        return reply;
    };
    let graph = result
        .get("graph")
        .and_then(Value::as_str)
        .unwrap_or("graph")
        .to_owned();
    let group = args.get("group").and_then(Value::as_str);
    let name: String = match group {
        Some(g) => format!("{graph}-{g}"),
        None => graph,
    }
    .chars()
    .map(|c| {
        if c.is_alphanumeric() || c == '-' || c == '_' {
            c
        } else {
            '_'
        }
    })
    .collect();
    let folder = dir.join(".herplan").join("render");
    let path = folder.join(format!("{name}.png"));
    let written = png::svg_to_png(&svg, dir).and_then(|(bytes, width, height)| {
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        herplan_storage::write_atomic(&path, &bytes).map_err(|e| e.to_string())?;
        Ok((width, height))
    });
    match written {
        Ok((width, height)) => {
            result.insert("path".into(), json!(path.to_string_lossy()));
            result.insert("width".into(), json!(width));
            result.insert("height".into(), json!(height));
            reply
        }
        Err(e) => failure("render_failed", &format!("Картинка не записана: {e}")),
    }
}
