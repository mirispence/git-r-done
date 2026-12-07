//! git-r-done back end. Rust owns all system access; the webview reaches the
//! system only through the commands registered here (ADR 0001).

pub mod actions;
pub mod branches;
pub mod changes;
pub mod commands;
pub mod git;
pub mod github;
pub mod history;
pub mod launch;
pub mod pr_flow;
pub mod repo_list;
pub mod repo_status;
pub mod scan;
pub mod setup;

use std::path::Path;
use std::sync::Mutex;

use tauri::{Emitter, Manager};

/// `%APPDATA%\git-r-done\state.json` on Windows.
fn state_file(app: &tauri::App) -> tauri::Result<std::path::PathBuf> {
    Ok(app.path().data_dir()?.join("git-r-done").join("state.json"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cwd = std::env::current_dir().unwrap_or_default();
    tauri::Builder::default()
        // Managed before any plugin, so a second launch arriving while this
        // copy is still starting finds it in place.
        .manage::<launch::LaunchPath>(Mutex::new(launch::launch_path(std::env::args(), &cwd)))
        // Registered first, so a second copy hands over its path and exits
        // before anything else starts.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let path = launch::launch_path(args, Path::new(&cwd));
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            if path.is_some() {
                *app.state::<launch::LaunchPath>().lock().expect("launch path lock") = path;
                let _ = app.emit(launch::LAUNCH_EVENT, ());
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let list = repo_list::RepoList::load_or_reset(&state_file(app)?)?;
            if list.pinned()
                && let Some(window) = app.get_webview_window("main")
            {
                window.set_always_on_top(true)?;
            }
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
            commands::set_setup_defaults,
            commands::github_owners,
            commands::repo_sort,
            commands::set_repo_sort,
            commands::theme,
            commands::set_theme,
            commands::pinned,
            commands::set_pinned,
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
            commands::remote_info,
            commands::remote_action_commands,
            commands::run_remote_action,
            commands::take_launch_path,
            commands::setup_checks,
            commands::setup_github_check,
            commands::setup_plan,
            commands::run_setup,
        ])
        .run(tauri::generate_context!())
        .expect("error while running git-r-done");
}
