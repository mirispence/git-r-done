# git-r-done

A small desktop window for running everyday git and GitHub commands across many local repositories, without opening an IDE or remembering command syntax.

## Language

### Repositories and the list

**Repo**:
A local git repository the tool knows about, identified by its root folder.
_Avoid_: Project, folder, workspace

**Repo List**:
The set of Repos the tool tracks on this machine. Each operating system has its own.
_Avoid_: Registry, library, catalog

**Scan Root**:
A saved folder that is searched for Repos whenever the tool starts or the user asks; Repos found under it join the Repo List.
_Avoid_: Watch folder, source

**Missing Repo**:
A Repo on the list whose folder no longer exists or is no longer a git repository.
_Avoid_: Broken, deleted

**Excluded Repo**:
A Repo the user removed from the list that sits under a Scan Root; rescans skip it until it is un-excluded.
_Avoid_: Ignored, hidden

**Repo Status**:
A Repo's current branch, whether it has uncommitted changes, how far it is ahead of or behind its remote, and when its latest commit was made, as known locally without contacting the remote.
_Avoid_: State, health

### Running commands

**Action**:
Something the user asks the tool to do to a Repo, carried out as one or more git or gh commands (e.g. Pull, Commit, Start Task Branch).
_Avoid_: Operation, task, job

**Command Preview**:
The exact git or gh command line shown to the user before an Action runs.
_Avoid_: Dry run

**Commit Message**:
The text recorded with a commit.
_Avoid_: Comment

**Unfinished Merge**:
A merge, cherry-pick or revert that git has started but not yet committed, usually because of conflicts. Committing finishes it, taking every changed file; aborting abandons it. A cherry-pick or revert can also skip the commit under way: it is not applied, and any commits queued after it carry on.
_Avoid_: Operation, in-progress state

**Main Branch**:
A Repo's primary branch, taken from the remote's default and otherwise `main` or `master`.
_Avoid_: Trunk, default branch

**Task Branch**:
A branch made off the Main Branch for one piece of work, named `<issue#>-<slug>` or `<slug>`.
_Avoid_: Feature branch, topic branch

**Setup**:
Turning a plain folder into a Repo: initialising git, writing a `.gitignore`, making the first commit, and creating or linking its GitHub repository.
_Avoid_: Init, publish, bootstrap

**Owner**:
The GitHub account or organization a repository belongs to: the `owner` in `owner/name`.
_Avoid_: Org, namespace, account (for an organization)

**Setup Defaults**:
The Owner and visibility Setup suggests for a GitHub repository it creates, set in Settings and changeable each time. Until set: the signed-in account, private.
_Avoid_: Preferences, template

**Change Owner**:
The Action that moves a Repo's GitHub repository to another Owner: optionally transferring it on GitHub, then pointing origin at `<new owner>/<name>`, keeping origin's https or ssh style. When GitHub says a repository has moved, the same Action points origin where it now is.
_Avoid_: Migrate, re-home

### Sorting

**Last Used**:
When the user last ran an Action on a Repo through this tool.
_Avoid_: Last modified, recent

**Repo Sort**:
How the Repo List is ordered: Last Used (the default), A–Z, uncommitted changes first, or most recent commit, each breaking ties by name. The choice is saved.
_Avoid_: View, order mode
