//! The embedded JavaScript engine running the program's TypeScript core (`app/src/cli/core.ts`): the same code
//! of reading, writing and checking projects as HErPlan. The core reaches the project through `host`: reading
//! it with `herplan-storage`, writing files atomically, keeping texts in the snapshot store.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use herplan_storage as storage;
use rquickjs::{Context, Ctx, Exception, Function, Object, Promise, Runtime};

const CORE: &str = include_str!(env!("HERPLAN_CORE_JS"));

pub struct Engine {
    _runtime: Runtime,
    context: Context,
}

fn thrown(ctx: &Ctx<'_>, message: String) -> rquickjs::Error {
    Exception::throw_message(ctx, &message)
}

/// Random bytes for ids: the keys of `RandomState` come from the system's randomness.
pub fn random_bytes(count: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(count + 8);
    let mut counter = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    while out.len() < count {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(counter);
        h.write_u32(std::process::id());
        counter = counter.wrapping_add(0x9e37_79b9_7f4a_7c15);
        out.extend_from_slice(&h.finish().to_le_bytes());
    }
    out.truncate(count);
    out
}

impl Engine {
    pub fn new(dir: &Path, lang: &str) -> Result<Engine, String> {
        let runtime = Runtime::new().map_err(|e| e.to_string())?;
        runtime.set_memory_limit(2 << 30);
        runtime.set_max_stack_size(8 << 20);
        let context = Context::full(&runtime).map_err(|e| e.to_string())?;
        let dir: PathBuf = dir.to_path_buf();
        let lang = lang.to_owned();
        context.with(|ctx| -> Result<(), String> {
            let host = Object::new(ctx.clone()).map_err(|e| e.to_string())?;
            let set = |name: &str, f| put(&host, name, f);
            let d = dir.clone();
            set(
                "readProject",
                Function::new(
                    ctx.clone(),
                    move |ctx: Ctx<'_>| -> rquickjs::Result<String> {
                        let snapshot = storage::read_project_untouched(&d)
                            .map_err(|e| thrown(&ctx, e.to_string()))?;
                        serde_json::to_string(&snapshot).map_err(|e| thrown(&ctx, e.to_string()))
                    },
                ),
            )?;
            let d = dir.clone();
            set(
                "readFile",
                Function::new(
                    ctx.clone(),
                    move |ctx: Ctx<'_>, path: String| -> rquickjs::Result<Option<String>> {
                        storage::read_project_file(&d, &path)
                            .map_err(|e| thrown(&ctx, e.to_string()))
                    },
                ),
            )?;
            let d = dir.clone();
            set(
                "write",
                Function::new(
                    ctx.clone(),
                    move |ctx: Ctx<'_>, writes: String, deletes: String| -> rquickjs::Result<()> {
                        let writes: Vec<storage::FileText> = serde_json::from_str(&writes)
                            .map_err(|e| thrown(&ctx, e.to_string()))?;
                        let deletes: Vec<String> = serde_json::from_str(&deletes)
                            .map_err(|e| thrown(&ctx, e.to_string()))?;
                        storage::write_project(&d, &writes, &deletes)
                            .map_err(|e| thrown(&ctx, e.to_string()))
                    },
                ),
            )?;
            let d = dir.clone();
            set(
                "storeTexts",
                Function::new(
                    ctx.clone(),
                    move |ctx: Ctx<'_>, texts: String| -> rquickjs::Result<String> {
                        let texts: Vec<String> = serde_json::from_str(&texts)
                            .map_err(|e| thrown(&ctx, e.to_string()))?;
                        let contents: Vec<Vec<u8>> =
                            texts.into_iter().map(String::into_bytes).collect();
                        let hashes = storage::store_objects(&d, &contents)
                            .map_err(|e| thrown(&ctx, e.to_string()))?;
                        serde_json::to_string(&hashes).map_err(|e| thrown(&ctx, e.to_string()))
                    },
                ),
            )?;
            set(
                "random",
                Function::new(ctx.clone(), |count: usize| -> Vec<u8> {
                    random_bytes(count.min(4096))
                }),
            )?;
            set(
                "log",
                Function::new(ctx.clone(), |text: String| {
                    eprintln!("{text}");
                }),
            )?;
            host.set("app", crate::app_name())
                .map_err(|e| e.to_string())?;
            host.set("lang", lang).map_err(|e| e.to_string())?;
            ctx.globals().set("host", host).map_err(|e| e.to_string())?;
            ctx.eval::<(), _>(CORE).map_err(|e| describe(&ctx, e))?;
            Ok(())
        })?;
        Ok(Engine {
            _runtime: runtime,
            context,
        })
    }

    /// Runs a command of the core; the answer is JSON `{ ok, result | error, text? }`.
    pub fn run(
        &self,
        command: &str,
        args: &serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        self.context.with(|ctx| {
            let cli: Object = ctx
                .globals()
                .get("herplanCli")
                .map_err(|e| describe(&ctx, e))?;
            let run: Function = cli.get("run").map_err(|e| describe(&ctx, e))?;
            let promise: Promise = run
                .call((command, args.to_string()))
                .map_err(|e| describe(&ctx, e))?;
            let text: String = promise.finish().map_err(|e| describe(&ctx, e))?;
            serde_json::from_str(&text).map_err(|e| e.to_string())
        })
    }

    /// A message of the core in the language of the program.
    pub fn message(&self, key: &str, params: &serde_json::Value, lang: &str) -> String {
        self.context.with(|ctx| {
            let call = || -> rquickjs::Result<String> {
                let cli: Object = ctx.globals().get("herplanCli")?;
                let message: Function = cli.get("message")?;
                let params: rquickjs::Value = ctx.json_parse(params.to_string())?;
                message.call((key, params, lang))
            };
            call().unwrap_or_else(|_| key.to_owned())
        })
    }
}

fn put<'js>(
    host: &Object<'js>,
    name: &str,
    f: rquickjs::Result<Function<'js>>,
) -> Result<(), String> {
    host.set(name, f.map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

fn describe(ctx: &Ctx<'_>, e: rquickjs::Error) -> String {
    if let rquickjs::Error::Exception = e {
        let caught = ctx.catch();
        if let Some(ex) = caught.as_exception() {
            return format!(
                "{}\n{}",
                ex.message().unwrap_or_default(),
                ex.stack().unwrap_or_default()
            );
        }
        if let Some(s) = caught.as_string() {
            return s.to_string().unwrap_or_default();
        }
        return format!("{caught:?}");
    }
    e.to_string()
}
