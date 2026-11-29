//! git-r-done back end. Rust owns all system access; the webview reaches the
//! system only through the commands registered here (ADR 0001).

pub mod actions;
pub mod branches;
pub mod changes;
pub mod commands;
pub mod git;
pub mod history;
pub mod pr_flow;
pub mod repo_list;
pub mod repo_status;
pub mod scan;

use std::sync::Mutex;

use tauri::Manager;

/// `%APPDATA%\git-r-done\state.json` on Windows.
fn state_file(app: &tauri::App) -> tauri::Result<std::path::PathBuf> {
    Ok(app.path().data_dir()?.join("git-r-done").join("state.json"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let list = repo_list::RepoList::load_or_reset(&state_file(app)?)?;
            app.manage::<commands::AppRepoList>(Mutex::new(list));
            app.manage::<commands::BusyRepos>(Mutex::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_repos,
            commands::add_repo,
            commands::remove_repo,
            commands::add_scan_root,
            commands::rescan,
            commands::settings,
            commands::unexclude_repo,
            commands::remove_scan_root,
            commands::repo_sort,
            commands::set_repo_sort,
            commands::repo_status,
            commands::action_commands,
            commands::run_action,
            commands::repo_changes,
            commands::file_action_commands,
            commands::run_file_action,
            commands::repo_branches,
            commands::branch_action_commands,
            commands::run_branch_action,
            commands::history_action_commands,
            commands::run_history_action,
            commands::pr_info,
            commands::pr_action_commands,
            commands::run_pr_action,
        ])
        .run(tauri::generate_context!())
        .expect("error while running git-r-done");
}
