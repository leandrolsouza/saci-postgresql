#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod admin;
mod ai;
mod backup;
mod bulk;
mod catalog;
mod csv_export;
mod database;
mod i18n;
mod object_details;
mod parameters;
mod performance;
mod policy;
mod profiles;
mod query_history;
mod relation_data;
mod schema_compare;
mod storage;
mod structure;
mod tools;
mod workspace;

mod updater;

#[tauri::command]
fn open_project_link(url: String) -> Result<(), ()> {
    match url.as_str() {
        "https://github.com/leandrolsouza/saci-postgresql"
        | "https://github.com/leandrolsouza/saci-postgresql/releases"
        | "https://github.com/leandrolsouza/saci-postgresql/issues/new" => {
            open::that_detached(url).map_err(|_| ())
        }
        _ => Err(()),
    }
}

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
        .manage(bulk::Files::default())
        .manage(backup::ArchiveSlot::default())
        .manage(ai::Jobs::default())
        .manage(updater::PendingUpdate::default())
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
            open_project_link,
            backup::inspect_archive,
            backup::release_archive,
            backup::run_backup,
            backup::backup_history,
            ai::ai_key,
            ai::ai_models,
            ai::ai_chat,
            ai::ai_cancel,
            ai::ai_query,
            ai::ai_history,
            ai::ai_export,
            updater::check_for_updates,
            updater::install_update,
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
            performance::performance_history,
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
            csv_export::export_preview,
            csv_export::export_table,
            csv_export::import_rows,
            bulk::bulk_preview,
            bulk::bulk_report,
            bulk::bulk_release,
            database::bulk_import,
            profiles::list_profiles,
            profiles::save_profile,
            profiles::delete_profile,
            profiles::connect_profile,
            profiles::test_connection,
            catalog::list_schemas,
            schema_compare::compare_schemas,
            schema_compare::files::save_schema_snapshot,
            schema_compare::files::open_schema_snapshot,
            schema_compare::sync::synchronize_schema,
            catalog::list_relations,
            catalog::list_columns,
            catalog::search_columns,
            catalog::completion_catalog,
            object_details::relation_details,
            structure::table_structure,
            structure::apply_table_structure,
            object_details::relation_foreign_keys,
            relation_data::read_relation_page,
            relation_data::apply_relation_changes,
            workspace::load_workspace,
            workspace::save_workspace
        ])
        .run(context)
        .expect("failed to start Saci PostgreSQL");
}
