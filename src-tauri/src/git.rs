//! Runs the git CLI as a child process (ADR 0001): no console window, and no
//! prompts, so a command that needs an answer fails instead of hanging.

use std::path::Path;
use std::process::Command;

#[derive(Debug, thiserror::Error)]
pub enum GitError {
    #[error("could not run git: {0}")]
    Spawn(#[from] std::io::Error),
    /// git ran and failed; the message is its stderr.
    #[error("{0}")]
    Failed(String),
}

/// A `program` (git or gh) command in `dir`, ready to run.
fn command_of(program: &str, dir: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new(program);
    cmd.args(args).current_dir(dir).env("GIT_TERMINAL_PROMPT", "0").env("GH_PROMPT_DISABLED", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// A `git` command in `dir`, ready to run.
fn command(dir: &Path, args: &[&str]) -> Command {
    command_of("git", dir, args)
}

/// Runs git in `dir` for an Action: whether it succeeded, and its stdout and
/// stderr together (git reports progress and most failures on stderr).
pub fn run_combined(dir: &Path, args: &[&str]) -> std::io::Result<(bool, String)> {
    run_program_combined("git", dir, args)
}

/// Like `run_combined`, for `program` (git or gh).
pub fn run_program_combined(program: &str, dir: &Path, args: &[&str]) -> std::io::Result<(bool, String)> {
    let out = command_of(program, dir, args).output()?;
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    Ok((out.status.success(), text.trim_end().to_string()))
}

/// Runs `program` (git or gh) in `dir` and returns everything it produced:
/// exit status, stdout and stderr kept apart.
pub fn run_program_output(program: &str, dir: &Path, args: &[&str]) -> std::io::Result<std::process::Output> {
    command_of(program, dir, args).output()
}

/// Runs git in `dir` and returns its stdout.
pub fn run(dir: &Path, args: &[&str]) -> Result<String, GitError> {
    let out = command(dir, args).output()?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(GitError::Failed(String::from_utf8_lossy(&out.stderr).trim().to_string()))
    }
}
