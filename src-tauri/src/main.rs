#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod admin;
mod catalog;
mod csv_export;
mod database;
mod i18n;
mod object_details;
mod policy;
mod profiles;
mod query_history;
mod relation_data;
mod storage;
mod tools;
mod workspace;

#[tauri::command]
async fn check_for_updates(app: tauri::AppHandle) {
    #[cfg(windows)]
    if !cfg!(debug_assertions) {
        updater::check(app).await;
    }
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(windows)]
mod updater;

fn main() {
    let context = tauri::generate_context!();
    #[cfg(target_os = "windows")]
    let context = {
        let mut context = context;
        if let Some(window) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|window| window.label == "main")
        {
            window.decorations = false;
        }
        context
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(database::Session::default())
        .setup(|app| {
            #[cfg(windows)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let _ = query_history::list_query_history(handle).await;
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            check_for_updates,
            i18n::set_language,
            database::connect,
            database::connect_query_tab,
            tools::open_sql_file,
            tools::save_sql_file,
            tools::import_settings,
            tools::validate_sql,
            catalog::function_help,
            admin::admin_report,
            admin::admin_signal,
            database::connection_lost,
            database::inspect_sql,
            database::session_status,
            database::release_idle,
            database::execute_sql,
            database::cancel_query,
            database::close_sessions,
            database::has_open_transactions,
            database::complete_transaction,
            query_history::list_query_history,
            query_history::set_query_history_retention,
            query_history::clear_query_history,
            csv_export::export_csv,
            csv_export::export_table,
            csv_export::import_rows,
            profiles::list_profiles,
            profiles::save_profile,
            profiles::delete_profile,
            profiles::connect_profile,
            profiles::test_connection,
            catalog::list_schemas,
            catalog::list_relations,
            catalog::list_columns,
            catalog::completion_catalog,
            object_details::relation_details,
            object_details::relation_foreign_keys,
            relation_data::read_relation_page,
            relation_data::apply_relation_changes,
            workspace::load_workspace,
            workspace::save_workspace
        ])
        .run(context)
        .expect("failed to start Saci PostgreSQL");
}
