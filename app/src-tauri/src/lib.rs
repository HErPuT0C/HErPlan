//! HErPlan desktop shell: window, commands exposed to the interface, wiring to the storage crate.

mod agent;
mod commands;
mod portable;

use tauri::WebviewWindowBuilder;

#[tauri::command]
fn app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            app_version,
            commands::settings_load,
            commands::settings_save,
            commands::default_projects_dir,
            commands::portable_dir,
            commands::join_path,
            commands::path_status,
            commands::project_create,
            commands::project_read,
            commands::project_read_file,
            commands::project_write,
            commands::project_lock,
            commands::project_unlock,
            commands::project_import_file,
            commands::project_allow_assets,
            commands::asset_allow_file,
            commands::asset_list,
            commands::asset_mkdir,
            commands::asset_move,
            commands::asset_delete,
            commands::asset_import,
            commands::asset_write,
            commands::asset_read,
            commands::asset_replace,
            commands::asset_open,
            commands::backup_create,
            commands::backup_list,
            commands::backup_prune,
            commands::backup_restore,
            commands::backup_snapshot_if_changed,
            commands::backup_legacy_list,
            commands::backup_migrate,
            commands::backup_file,
            commands::backup_store_texts,
            commands::backup_object,
            commands::watch_start,
            commands::watch_stop,
            commands::project_export_zip,
            commands::export_text,
            commands::export_files,
            commands::export_bytes,
            commands::project_import_zip,
            commands::project_import_folder,
            commands::system_info,
            commands::report_save,
            agent::agent_reply,
            agent::agent_cli_path,
        ])
        // The window is made here rather than from the configuration: the portable build gives the web view a
        // data folder of its own beside the program instead of the user's local application data.
        .setup(|app| {
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .cloned()
                .expect("the main window is configured");
            let mut window = WebviewWindowBuilder::from_config(app.handle(), &config)?;
            if let Some(data) = portable::data_dir() {
                window = window.data_directory(data.join("webview"));
            }
            window.build()?;
            agent::start(app.handle().clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start HErPlan")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                commands::release_locks();
            }
        });
}
