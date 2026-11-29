//! Command-line launch: `git-r-done <path>` opens the window with that Repo
//! selected. A second launch hands its path to the running window instead of
//! starting another copy (single-instance plugin).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// The path the app was last launched with, waiting for the window to take it.
pub type LaunchPath = Mutex<Option<String>>;

/// The event that tells the window a launch path is waiting.
pub const LAUNCH_EVENT: &str = "launch-path";

/// The folder named on a command line (`args` includes the program itself),
/// made absolute against `cwd`, the folder the command ran in. Flags are
/// skipped; `None` when no folder was named.
pub fn launch_path(args: impl IntoIterator<Item = String>, cwd: &Path) -> Option<String> {
    let arg = args.into_iter().skip(1).find(|a| !a.is_empty() && !a.starts_with('-'))?;
    let joined = cwd.join(arg);
    // Tidies `.` and `..` away without touching the disk, so a path that
    // doesn't exist still reads clearly in the error.
    let path: PathBuf = std::path::absolute(&joined).unwrap_or(joined);
    Some(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn cwd() -> PathBuf {
        std::env::temp_dir().join("work")
    }

    #[test]
    fn no_path_when_only_the_program_ran() {
        assert_eq!(launch_path(args(&["git-r-done.exe"]), &cwd()), None);
    }

    #[test]
    fn dot_is_the_folder_the_command_ran_in() {
        let expected = std::path::absolute(cwd()).unwrap();
        assert_eq!(launch_path(args(&["git-r-done.exe", "."]), &cwd()), Some(expected.to_string_lossy().into_owned()));
    }

    #[test]
    fn a_relative_path_is_taken_from_the_folder_the_command_ran_in() {
        let expected = std::path::absolute(cwd().join("alpha")).unwrap();
        assert_eq!(launch_path(args(&["git-r-done.exe", "..\\work\\alpha"]), &cwd()), Some(expected.to_string_lossy().into_owned()));
    }

    #[test]
    fn an_absolute_path_is_kept() {
        let other = std::env::temp_dir().join("elsewhere");
        let arg = other.to_string_lossy().into_owned();
        assert_eq!(launch_path(vec!["git-r-done.exe".into(), arg.clone()], &cwd()), Some(arg));
    }

    #[test]
    fn flags_are_skipped() {
        let expected = std::path::absolute(cwd().join("alpha")).unwrap();
        assert_eq!(launch_path(args(&["git-r-done.exe", "--flag", "alpha"]), &cwd()), Some(expected.to_string_lossy().into_owned()));
    }
}
