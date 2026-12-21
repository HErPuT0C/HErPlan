//! herplan-cli (1.0, spec "ИИ-агенты" 6.1): HErPlan's console program. It checks a project, draws a graph as
//! HErPlan shows it, rebuilds the index for agents and serves the project to agents over MCP, using the same
//! code of reading, writing and checking as the program itself.
//!
//!   herplan-cli check  [--project <folder>] [--scope <id>] [--json]
//!   herplan-cli render --graph <id> [--group <id>] --out <file>.png [--project <folder>] [--json]
//!   herplan-cli index  [--project <folder>] [--json]
//!   herplan-cli mcp    --project <folder>
//!
//! The exit code is 0 when all went well, 1 when `check` found errors, 2 when the command failed.

mod engine;
mod ipc;
mod mcp;
mod png;
mod tools;

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use serde_json::{json, Value};

use engine::Engine;

pub fn app_name() -> String {
    format!("HErPlan {}", env!("CARGO_PKG_VERSION"))
}

const HELP: &str = "herplan-cli — консольная программа HErPlan

  herplan-cli check  [--project <папка>] [--scope <id>] [--json]
      проверить проект: битые стрелки и ссылки, повторные id, неизвестные виды и цвета, проверки сюжета
  herplan-cli render --graph <id> [--group <id>] --out <файл>.png [--project <папка>]
      нарисовать граф так, как его показывает HErPlan
  herplan-cli index  [--project <папка>]
      пересобрать .herplan/index.json
  herplan-cli mcp    --project <папка>
      коннектор MCP для ИИ-агентов (stdio)

  --project  папка проекта (по умолчанию — текущая)
  --json     вывод для программ
  --lang     ru или en

Код выхода: 0 — всё хорошо, 1 — check нашёл ошибки, 2 — команда не выполнена.";

struct Options {
    command: String,
    project: PathBuf,
    json: bool,
    lang: String,
    values: Vec<(String, String)>,
}

impl Options {
    fn value(&self, key: &str) -> Option<&str> {
        self.values
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }
}

fn parse(args: Vec<String>) -> Result<Options, String> {
    let mut command = None;
    let mut project = None;
    let mut json = false;
    let mut lang = "ru".to_owned();
    let mut values = Vec::new();
    let mut it = args.into_iter();
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--json" => json = true,
            "--help" | "-h" | "help" => return Err(String::new()),
            "--project" | "--graph" | "--group" | "--out" | "--scope" | "--lang" => {
                let value = it.next().ok_or_else(|| format!("{arg}: нужно значение"))?;
                match arg.as_str() {
                    "--project" => project = Some(PathBuf::from(value)),
                    "--lang" => lang = value,
                    _ => values.push((arg.trim_start_matches('-').to_owned(), value)),
                }
            }
            other if other.starts_with("--") => return Err(format!("Неизвестный ключ {other}")),
            other if command.is_none() => command = Some(other.to_owned()),
            other => return Err(format!("Лишний аргумент {other}")),
        }
    }
    let command = command.ok_or_else(String::new)?;
    let project = match project {
        Some(p) => p,
        None => std::env::current_dir().map_err(|e| e.to_string())?,
    };
    let project = std::path::absolute(&project).unwrap_or(project);
    Ok(Options {
        command,
        project,
        json,
        lang,
        values,
    })
}

fn main() -> ExitCode {
    let options = match parse(std::env::args().skip(1).collect()) {
        Ok(o) => o,
        Err(e) if e.is_empty() => {
            println!("{HELP}");
            return ExitCode::SUCCESS;
        }
        Err(e) => {
            eprintln!("{e}\n\n{HELP}");
            return ExitCode::from(2);
        }
    };
    match run(&options) {
        Ok(code) => code,
        Err(e) => {
            if options.json {
                println!(
                    "{}",
                    json!({ "ok": false, "error": { "code": "failed", "message": e } })
                );
            } else {
                eprintln!("{e}");
            }
            ExitCode::from(2)
        }
    }
}

fn require_project(dir: &Path) -> Result<(), String> {
    if dir.join(herplan_storage::PROJECT_FILE).is_file() {
        Ok(())
    } else {
        Err(format!(
            "В папке {} нет проекта HErPlan (project.json).",
            dir.display()
        ))
    }
}

fn run(o: &Options) -> Result<ExitCode, String> {
    require_project(&o.project)?;
    let engine = Engine::new(&o.project, &o.lang)?;
    match o.command.as_str() {
        "check" => {
            let args = json!({ "scope": o.value("scope") });
            let reply = engine.run("check", &args)?;
            let errors = reply
                .pointer("/result/counts/error")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            output(o, &reply)?;
            Ok(if errors > 0 {
                ExitCode::from(1)
            } else {
                ExitCode::SUCCESS
            })
        }
        "index" => {
            let reply = engine.run("index", &json!({}))?;
            output(o, &reply)?;
            Ok(ExitCode::SUCCESS)
        }
        "render" => {
            let graph = o.value("graph").ok_or("render: нужен --graph <id>")?;
            let out = PathBuf::from(o.value("out").ok_or("render: нужен --out <файл>.png")?);
            let args = json!({ "graph": graph, "group": o.value("group") });
            let reply = match ipc::route(&o.project) {
                ipc::Route::App(lock) => ipc::call(&lock, &o.project, "render", &args)?,
                _ => engine.run("render", &args)?,
            };
            let result = ok_result(&reply)?;
            let svg = result
                .get("svg")
                .and_then(Value::as_str)
                .ok_or("render: нет картинки")?;
            let (bytes, width, height) = png::svg_to_png(svg, &o.project)?;
            std::fs::write(&out, bytes).map_err(|e| format!("{}: {e}", out.display()))?;
            let info = json!({
                "path": out.to_string_lossy(),
                "width": width,
                "height": height,
                "nodes": result.get("nodes"),
                "edges": result.get("edges"),
                "groups": result.get("groups"),
            });
            if o.json {
                println!("{}", json!({ "ok": true, "result": info }));
            } else {
                println!("{}", engine.message("cli.render.done", &info, &o.lang));
            }
            Ok(ExitCode::SUCCESS)
        }
        "mcp" => {
            mcp::serve(&o.project, &engine).map_err(|e| e.to_string())?;
            Ok(ExitCode::SUCCESS)
        }
        // Not in the list on purpose: a call of one tool from a script, as the connector makes it.
        "tool" => {
            let name = o
                .value("scope")
                .ok_or("tool: нужен --scope <имя инструмента>")?;
            let mut input = String::new();
            std::io::Read::read_to_string(&mut std::io::stdin(), &mut input)
                .map_err(|e| e.to_string())?;
            let args: Value = if input.trim().is_empty() {
                json!({})
            } else {
                serde_json::from_str(&input).map_err(|e| e.to_string())?
            };
            let reply = tools::call_tool(&o.project, &engine, name, &args);
            println!("{reply}");
            Ok(if reply.get("ok") == Some(&Value::Bool(true)) {
                ExitCode::SUCCESS
            } else {
                ExitCode::from(2)
            })
        }
        other => Err(format!("Неизвестная команда {other}\n\n{HELP}")),
    }
}

fn ok_result(reply: &Value) -> Result<&Value, String> {
    if reply.get("ok") == Some(&Value::Bool(true)) {
        Ok(reply.get("result").unwrap_or(&Value::Null))
    } else {
        Err(reply
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("ошибка")
            .to_owned())
    }
}

fn output(o: &Options, reply: &Value) -> Result<(), String> {
    if o.json {
        println!("{reply}");
        return Ok(());
    }
    ok_result(reply)?;
    if let Some(text) = reply.get("text").and_then(Value::as_str) {
        println!("{text}");
    }
    Ok(())
}
