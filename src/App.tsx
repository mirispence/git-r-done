import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  CloudDownload,
  FolderCog,
  FolderPlus,
  FolderSearch,
  GitBranch,
  ListX,
  Pin,
  PinOff,
  RefreshCw,
  ScanSearch,
  Settings as SettingsIcon,
} from "lucide-react";

import { ActionLog } from "@/components/ActionLog";
import { ActionPanel } from "@/components/ActionPanel";
import { BranchPanel, type BranchPrompt } from "@/components/BranchPanel";
import { ChangesPanel } from "@/components/ChangesPanel";
import { CommitDialog, type AfterCommit } from "@/components/CommitDialog";
import { HistoryPanel } from "@/components/HistoryPanel";
import { PrPanel, type PrDraft } from "@/components/PrPanel";
import { RunningIcon } from "@/components/ui/busy";
import { Button } from "@/components/ui/button";
import { Island, PanelHeader } from "@/components/ui/island";
import { RepoList, RepoListControls } from "@/components/RepoList";
import { RemotePanel } from "@/components/RemotePanel";
import { SettingsView } from "@/components/SettingsView";
import { SetupPanel } from "@/components/SetupPanel";
import {
  addRepo,
  addScanRoot,
  branchActionCommands,
  errorMessage,
  getPinned,
  getRepoSort,
  getSettings,
  setSetupDefaults,
  historyActionCommands,
  listRepos,
  onLaunchPath,
  pickFolder,
  prActionCommands,
  removeRepo,
  removeScanRoot,
  rescan,
  setPinned,
  setRepoSort,
  takeLaunchPath,
  unexcludeRepo,
  type Action,
  type BranchAction,
  type FileAction,
  type HistoryAction,
  type PrAction,
  type Repo,
  type RepoSort,
  type Settings,
  type SetupDefaults,
} from "@/lib/api";
import { actionPanel, useActions, type ActionPanelId } from "@/lib/useActions";
import { useBranches } from "@/lib/useBranches";
import { usePrInfo } from "@/lib/usePrInfo";
import { useChanges, useCommandLines, useFileActionCommands } from "@/lib/useChanges";
import { filterRepos, sortRepos } from "@/lib/repoSort";
import { shortcutProps, useShortcuts, withShortcut, type ShortcutId } from "@/lib/shortcuts";
import { useTheme } from "@/lib/theme";
import { isMissing, useRepoStatuses } from "@/lib/useRepoStatuses";
import { cn } from "@/lib/utils";

export default function App() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const showError = useCallback((e: unknown) => setError(errorMessage(e)), []);
  const [theme, setTheme] = useTheme(showError);
  const { statuses, refreshStatus } = useRepoStatuses(repos);
  const [sort, setSort] = useState<RepoSort>("lastUsed");
  /** The type-to-filter text; not saved. */
  const [filter, setFilter] = useState("");
  /** Whether the user has picked a sort, so the saved one arriving late doesn't undo it. */
  const sortPicked = useRef(false);
  /**
   * When the user ran an Action on a Repo this session. The back end records
   * Last Used too, but re-reading the list would re-read every Repo Status,
   * so the Last Used sort takes these instead.
   */
  const [usedAt, setUsedAt] = useState<Record<string, number>>({});
  const shown = useMemo(() => {
    const used = repos.map((r) => (usedAt[r.path] > (r.lastUsed ?? 0) ? { ...r, lastUsed: usedAt[r.path] } : r));
    return filterRepos(sortRepos(used, statuses, sort), filter);
  }, [repos, usedAt, statuses, sort, filter]);

  /** Notes that the user ran an Action on `repo` now, for the Last Used sort. */
  function markUsed(repo: Repo) {
    setUsedAt((u) => ({ ...u, [repo.path]: Date.now() }));
  }
  const actions = useActions(refreshStatus);
  /** The Action under the pointer or focus, for the Command Preview. */
  const [hovered, setHovered] = useState<Action | null>(null);
  const [confirmingPush, setConfirmingPush] = useState(false);
  /** The Branch Action under the pointer or focus, for the Command Preview. */
  const [hoveredBranch, setHoveredBranch] = useState<BranchAction | null>(null);
  /** A switch or delete waiting on the user. Only one question is open at a time, so y/n answers just one. */
  const [branchPrompt, setBranchPrompt] = useState<BranchPrompt | null>(null);
  /** The History Action under the pointer or focus, for the Command Preview. */
  const [hoveredHistory, setHoveredHistory] = useState<HistoryAction | null>(null);
  /** The PR flow Action under the pointer or focus, for the Command Preview. */
  const [hoveredPr, setHoveredPr] = useState<PrAction | null>(null);
  /** The PR being written, while the PR form is open. */
  const [prDraft, setPrDraft] = useState<PrDraft | null>(null);
  /** The file Action under the pointer or focus, for the Command Preview. */
  const [hoveredFile, setHoveredFile] = useState<FileAction | null>(null);
  /** Whether the Commit dialog is open. */
  const [committing, setCommitting] = useState(false);
  /** The Commit dialog's commit as it stands; null while it can't run. */
  const [draft, setDraft] = useState<FileAction | null>(null);
  /** Whether Commit & Push is under the pointer or focus. */
  const [previewPush, setPreviewPush] = useState(false);
  /** The folder whose Setup checks are showing, and how many times one was picked, so picking it again re-checks. */
  const [setup, setSetup] = useState<{ folder: string; pick: number } | null>(null);
  /** The Setup plan's commands while it is confirmed or run, for the Command Preview. */
  const [setupPreview, setSetupPreview] = useState<string[] | null>(null);
  /** A folder Add Repo was given that isn't a Repo yet, offered for Setup instead. */
  const [offerSetup, setOfferSetup] = useState<string | null>(null);
  /** Whether the window is pinned above other windows; null until the saved choice is read. */
  const [pinned, setPinnedState] = useState<boolean | null>(null);
  /** The selected Repo, read after an await to tell whether the user has moved on. */
  const selectedRef = useRef<string | null>(null);

  /** Runs `work`, showing anything it throws in the alert. */
  async function run(work: () => Promise<void>) {
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  /** The last list request started; an older one that finishes late is dropped. */
  const listRequest = useRef(0);

  /**
   * Shows the list a command returns, unless a newer request has started.
   * A newer request may have read the list before this command changed it
   * (a scan still walking the disk), so a superseded change is followed by
   * a fresh read.
   */
  async function showList(request: () => Promise<Repo[]>) {
    const ticket = ++listRequest.current;
    const list = await request();
    if (ticket === listRequest.current) setRepos(list);
    else if (request !== listRepos) await showList(listRepos);
  }

  /** Re-reads the list, and with it every Repo Status and Missing mark. */
  function refresh() {
    run(() => showList(listRepos));
  }

  useShortcuts();

  useEffect(() => {
    run(async () => setPinnedState(await getPinned()));
    run(async () => {
      const saved = await getRepoSort();
      if (!sortPicked.current) setSort(saved);
    });
    // Show the saved list at once, then add whatever the Scan Roots now hold.
    run(async () => {
      await showList(listRepos);
      await showList(rescan);
    });
    const unlisten = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused) refresh();
    });
    // Listening first, so a launch that lands meanwhile isn't missed.
    const unlistenLaunch = onLaunchPath(openLaunchPath);
    unlistenLaunch.then(openLaunchPath);
    return () => {
      unlisten.then((stop) => stop());
      unlistenLaunch.then((stop) => stop());
    };
    // Runs once: everything it calls only uses state setters and refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Selects the folder git-r-done was launched with, adding it to the list
   * if needed. Takes the path, so each launch is handled once.
   */
  function openLaunchPath() {
    run(async () => {
      const path = await takeLaunchPath();
      if (!path) return;
      try {
        const repo = await addRepo(path);
        await showList(listRepos);
        select(repo.path);
      } catch (e) {
        throw new Error(`git-r-done was started with ${path}, which it can't open: ${errorMessage(e)}`);
      }
    });
  }

  async function onAddRepo() {
    const folder = await pickFolder("Add Repo");
    if (!folder) return;
    setOfferSetup(null);
    await run(async () => {
      try {
        const repo = await addRepo(folder);
        await showList(listRepos);
        select(repo.path);
      } catch (e) {
        if (typeof e === "object" && e !== null && "kind" in e && e.kind === "notARepoRoot") setOfferSetup(folder);
        else throw e;
      }
    });
  }

  /** Picks a folder and shows its Setup checks in place of the selected Repo. */
  async function onSetUpFolder() {
    const folder = await pickFolder("Set Up Folder");
    if (folder) setUp(folder);
  }

  /** Shows the Setup checks of `folder` in place of the selected Repo; picking a folder again re-checks. */
  function setUp(folder: string) {
    setOfferSetup(null);
    selectedRef.current = null;
    setSelected(null);
    setShowSettings(false);
    closeCommit();
    setSetup((s) => ({ folder, pick: (s?.pick ?? 0) + 1 }));
  }

  async function onAddScanRoot() {
    const folder = await pickFolder("Add Scan Root");
    if (!folder) return;
    await run(async () => {
      await showList(() => addScanRoot(folder));
      if (showSettings) setSettings(await getSettings());
    });
  }

  function onSort(next: RepoSort) {
    sortPicked.current = true;
    setSort(next);
    run(() => setRepoSort(next));
  }

  function onTogglePin() {
    if (pinned === null) return;
    const next = !pinned;
    run(async () => {
      await setPinned(next);
      setPinnedState(next);
    });
  }

  function onRescan() {
    run(() => showList(rescan));
  }

  function onRemove(path: string) {
    run(async () => {
      await showList(() => removeRepo(path));
      setSelected(null);
    });
  }

  function onToggleSettings() {
    if (showSettings) return setShowSettings(false);
    setShowSettings(true);
    run(async () => setSettings(await getSettings()));
  }

  function onUnexclude(path: string) {
    run(async () => {
      setSettings(await unexcludeRepo(path));
      await showList(rescan);
    });
  }

  function onRemoveScanRoot(path: string) {
    run(async () => setSettings(await removeScanRoot(path)));
  }

  function onSetupDefaults(defaults: SetupDefaults) {
    run(async () => setSettings(await setSetupDefaults(defaults)));
  }

  function select(path: string) {
    selectedRef.current = path;
    setSelected(path);
    setShowSettings(false);
    setSetup(null);
    setOfferSetup(null);
    setConfirmingPush(false);
    setHovered(null);
    setHoveredFile(null);
    setHoveredBranch(null);
    setHoveredHistory(null);
    setHoveredPr(null);
    setPrDraft(null);
    setBranchPrompt(null);
    closeCommit();
  }

  /** Opens or closes the Push confirmation, closing any branch question so y/n answers only one. */
  function askPush(asking: boolean) {
    if (asking) setBranchPrompt(null);
    setConfirmingPush(asking);
  }

  /** Opens or closes a branch question, closing the Push confirmation so y/n answers only one. */
  function askBranch(prompt: BranchPrompt | null) {
    if (prompt) setConfirmingPush(false);
    setBranchPrompt(prompt);
  }

  const closeCommit = useCallback(() => {
    setCommitting(false);
    setHoveredFile(null);
    setDraft(null);
    setPreviewPush(false);
  }, []);

  /**
   * Commits; once the commit is in, closes the dialog and, for Commit & Push,
   * asks before pushing, or for Commit, Push & Open PR, opens the PR form
   * titled with the Commit Message's first line.
   */
  async function onCommit(repo: Repo, commit: FileAction, then: AfterCommit) {
    // The clicked button is disabled now, so it won't report leaving.
    setPreviewPush(false);
    markUsed(repo);
    const ok = await actions.runFile(repo, commit);
    if (!ok || selectedRef.current !== repo.path) return;
    closeCommit();
    if (then === "push") setConfirmingPush(true);
    if (then === "pr" && "message" in commit) setPrDraft({ title: commit.message.split(/\r?\n/)[0].trim(), body: "" });
  }

  /**
   * Runs a PR flow Action. An opened PR closes the PR form, unless the user
   * has moved to another Repo meanwhile, whose own draft it must not touch.
   */
  async function onPr(repo: Repo, action: PrAction) {
    // A pending Push would otherwise push whichever branch this checks out.
    setConfirmingPush(false);
    markUsed(repo);
    const result = await actions.runPr(repo, action);
    if (result.ok && action.kind === "openPr" && selectedRef.current === repo.path) setPrDraft(null);
    return result;
  }

  /**
   * Abandons the Unfinished Merge, or skips its commit under way; once that's
   * done, closes the dialog. A skip that stops at a queued commit's conflict
   * fails, so the dialog stays and starts afresh with that commit.
   */
  async function onAbortOrSkip(repo: Repo, abort: FileAction) {
    // The clicked button is disabled now, so it won't report leaving.
    setHoveredFile(null);
    markUsed(repo);
    const ok = await actions.runFile(repo, abort);
    if (ok && selectedRef.current === repo.path) closeCommit();
  }

  /** Fetches every Repo that isn't Missing; Last Used is left alone. */
  function onFetchAll() {
    actions.fetchAll(repos.filter((r) => !isMissing(statuses[r.path])));
  }

  const current = repos.find((r) => r.path === selected);
  const running = current && actions.busy[current.path];
  /** Whether the selected Repo's running Action was started from `panel`. */
  const runningIn = (panel: ActionPanelId) => !!running && actionPanel(running.kind) === panel;
  const currentMissing = !!current && isMissing(statuses[current.path]);
  const changes = useChanges(current && !currentMissing ? current.path : null, current && statuses[current.path]);
  const branches = useBranches(current && !currentMissing ? current.path : null, current && statuses[current.path]);
  const pr = usePrInfo(current && !currentMissing ? current.path : null, current && statuses[current.path]);
  const currentEntry = current && statuses[current.path];
  const currentStatus = currentEntry && "status" in currentEntry ? currentEntry.status : null;
  /** Whether the Commit dialog is showing; the Repo view behind it is inert exactly then. */
  const commitShown = !!current && committing && !!changes.files && !showSettings;
  const fileSource = hoveredFile ?? (commitShown ? draft : null);
  const fileLines = useFileActionCommands(fileSource);
  const branchSource: BranchAction | null =
    hoveredBranch ?? (branchPrompt?.kind === "delete" ? { kind: "delete", name: branchPrompt.name } : null);
  const branchLines = useCommandLines(branchSource, branchActionCommands);
  const historyLines = useCommandLines(hoveredHistory, historyActionCommands);
  const currentPath = current?.path;
  const loadPrLines = useCallback(
    (action: PrAction) => (currentPath ? prActionCommands(currentPath, action) : Promise.resolve([])),
    [currentPath],
  );
  const prLines = useCommandLines(hoveredPr, loadPrLines);

  /** The Command Preview: what is being confirmed, pointed at, drafted or running. */
  function previewLines(): string[] | null {
    if (setup && !showSettings) return setupPreview;
    if (!current || showSettings) return null;
    if (confirmingPush) return [actions.commandFor("push")];
    if (hovered) return [actions.commandFor(hovered)];
    if (branchSource) return branchLines;
    if (hoveredHistory) return historyLines;
    if (hoveredPr) return prLines;
    if (fileSource) {
      if (!fileLines) return null;
      return commitShown && previewPush ? [...fileLines, actions.commandFor("push")] : fileLines;
    }
    return running?.commands.length ? running.commands : null;
  }
  const previewed = previewLines();

  return (
    <div className="flex h-full gap-2 bg-canvas p-2">
      <Island asChild className="flex w-64 shrink-0 flex-col p-0">
        <aside>
          <PanelHeader title="Repos" className="py-1.5 pr-1.5 pl-3.5">
            <span className="flex items-center">
              <IconButton
                label="Fetch all"
                title="Fetch every Repo"
                onClick={onFetchAll}
                disabled={!actions.ready || actions.fetchingAll}
              >
                <RunningIcon running={actions.fetchingAll}>
                  <CloudDownload />
                </RunningIcon>
              </IconButton>
              <IconButton label="Refresh status" onClick={refresh} shortcut="refresh">
                <RefreshCw />
              </IconButton>
              <IconButton label="Rescan" title="Rescan Scan Roots" onClick={onRescan}>
                <ScanSearch />
              </IconButton>
              <IconButton
                label="Pin on top"
                title={pinned ? "Unpin: let other windows cover this one" : "Pin on top: keep this window above others"}
                onClick={onTogglePin}
                pressed={!!pinned}
                disabled={pinned === null}
              >
                {pinned ? <PinOff /> : <Pin />}
              </IconButton>
              <IconButton label="Settings" onClick={onToggleSettings} pressed={showSettings}>
                <SettingsIcon />
              </IconButton>
            </span>
          </PanelHeader>
          {actions.fetchAllProgress && (
            <p role="status" className="-mt-1 flex items-center gap-1.5 px-3.5 pb-1 text-xs text-muted-foreground">
              Fetching {actions.fetchAllProgress.done} / {actions.fetchAllProgress.total}
            </p>
          )}
          <div className="flex flex-wrap gap-1 px-1.5 pb-2">
            <Button variant="ghost" size="sm" onClick={onAddRepo}>
              <FolderPlus />
              Add Repo…
            </Button>
            <Button variant="ghost" size="sm" onClick={onAddScanRoot}>
              <FolderSearch />
              Add Scan Root…
            </Button>
            <Button variant="ghost" size="sm" onClick={onSetUpFolder}>
              <FolderCog />
              Set Up Folder…
            </Button>
          </div>
          {error && (
            <p role="alert" className="mx-3 mb-2 rounded-lg bg-status-error/10 px-2 py-1.5 text-xs text-status-error">
              {error}
            </p>
          )}
          {offerSetup && (
            <div role="alert" className="mx-3 mb-2 flex flex-col gap-1 rounded-lg bg-muted px-2 py-1.5 text-xs">
              <p>
                <span className="font-mono">{offerSetup}</span> is not the root folder of a git repository. Setup can make
                it one.
              </p>
              <span className="flex gap-1">
                <Button size="sm" onClick={() => setUp(offerSetup)}>
                  <FolderCog />
                  Set it up…
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setOfferSetup(null)}>
                  Dismiss
                </Button>
              </span>
            </div>
          )}
          <RepoListControls sort={sort} onSort={onSort} filter={filter} onFilter={setFilter} />
          {repos.length > 0 && shown.length === 0 && (
            <p className="px-3 text-xs text-muted-foreground">No Repo names match “{filter.trim()}”.</p>
          )}
          <RepoList repos={shown} statuses={statuses} selected={selected} busy={actions.busy} onSelect={select} />
        </aside>
      </Island>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="relative flex min-h-0 flex-1 flex-col">
          <main
            // Behind the Commit dialog nothing can be focused or clicked, so no hidden Action runs meanwhile.
            inert={commitShown}
            className={cn(
              "flex flex-1 flex-col gap-2 overflow-y-auto text-muted-foreground",
              // Settings and a Repo's changes can outgrow the window; centring would push their top out of scroll reach.
              showSettings || setup || current ? "justify-start" : "items-center justify-center",
            )}
          >
            {showSettings ? (
              <SettingsView
                settings={settings}
                theme={theme}
                onTheme={setTheme}
                onRemoveScanRoot={onRemoveScanRoot}
                onUnexclude={onUnexclude}
                onSetupDefaults={onSetupDefaults}
              />
            ) : setup ? (
              <SetupPanel
                key={setup.pick}
                folder={setup.folder}
                onLog={(runs) => actions.record(folderName(setup.folder), runs)}
                onPreview={setSetupPreview}
                onRun={async (facts, answers) => {
                  const done = await actions.runSetup(setup.folder, folderName(setup.folder), facts, answers);
                  if (done?.repo) await run(() => showList(listRepos));
                  return done;
                }}
              />
            ) : current ? (
              <>
                <Island running={runningIn("actions")} className="flex w-full flex-col items-center gap-1 py-4">
                  <GitBranch className="size-6" />
                  <p className="font-semibold text-foreground">{current.name}</p>
                  <p className="font-mono text-xs">{current.path}</p>
                  {currentMissing && (
                    <p className="text-sm text-status-error">This folder is gone or is no longer a git repository.</p>
                  )}
                  {actions.loadError && (
                    <p className="text-sm text-status-error">Actions are unavailable: {actions.loadError}</p>
                  )}
                  <div className="mt-3">
                    <ActionPanel
                      repoName={current.name}
                      running={running?.kind}
                      disabled={!actions.ready || currentMissing}
                      confirmingPush={confirmingPush}
                      onConfirmingPush={askPush}
                      commandFor={actions.commandFor}
                      onPreview={setHovered}
                      onRun={(action) => {
                        // The clicked button is disabled now, so it won't report leaving.
                        setHovered(null);
                        markUsed(current);
                        actions.run(current, action, true);
                      }}
                    />
                  </div>
                </Island>
                {!currentMissing && (
                  <BranchPanel
                    repoName={current.name}
                    head={currentStatus?.head.kind === "branch" ? currentStatus.head.name : null}
                    branches={branches.branches}
                    error={branches.error}
                    dirty={!!currentStatus?.dirty}
                    running={running?.kind}
                    disabled={!actions.ready}
                    prompt={branchPrompt}
                    onPrompt={askBranch}
                    onPreview={setHoveredBranch}
                    onRun={(action) => {
                      // A pending Push would otherwise push whichever branch this checks out.
                      setConfirmingPush(false);
                      markUsed(current);
                      return actions.runBranch(current, action);
                    }}
                  />
                )}
                {!currentMissing && (
                  <HistoryPanel
                    // Each Repo starts with no commits listed, so one Repo's log never shows for another.
                    key={`history|${current.path}`}
                    dirty={!!currentStatus?.dirty}
                    running={running?.kind}
                    disabled={!actions.ready}
                    onPreview={setHoveredHistory}
                    onRun={(action) => {
                      markUsed(current);
                      return actions.runHistory(current, action);
                    }}
                  />
                )}
                {!currentMissing && (
                  <PrPanel
                    // Each Repo starts with no PR link shown, so one Repo's PR never shows for another.
                    key={`pr|${current.path}`}
                    mainBranch={pr.info?.mainBranch ?? null}
                    latestCommit={pr.info?.latestCommit ?? null}
                    error={pr.error}
                    known={pr.info !== null}
                    dirty={!!currentStatus?.dirty}
                    head={currentStatus?.head.kind === "branch" ? currentStatus.head.name : null}
                    running={running?.kind}
                    disabled={!actions.ready}
                    draft={prDraft}
                    onDraft={(draft) => {
                      if (draft) {
                        // An unanswered Push or delete confirmation would otherwise take y/n from the PR form.
                        setConfirmingPush(false);
                        setBranchPrompt(null);
                      }
                      setPrDraft(draft);
                    }}
                    onPreview={setHoveredPr}
                    onRun={(action) => onPr(current, action)}
                  />
                )}
                {!currentMissing && (
                  <RemotePanel
                    // Each Repo reads its own origin, so one Repo's GitHub answer never shows for another.
                    key={`remote|${current.path}`}
                    path={current.path}
                    version={statuses[current.path]}
                    running={running?.kind}
                    disabled={!actions.ready}
                    onRun={(action) => {
                      markUsed(current);
                      return actions.runRemote(current, action);
                    }}
                  />
                )}
                {!currentMissing && (
                  <ChangesPanel
                    files={changes.files}
                    unfinished={changes.unfinished}
                    error={changes.error}
                    disabled={!actions.ready || !!running}
                    running={runningIn("changes")}
                    onPreview={setHoveredFile}
                    onRun={(action) => {
                      markUsed(current);
                      return actions.runFile(current, action);
                    }}
                    onCommit={() => {
                    // An unanswered Push or delete confirmation would otherwise still take y/n from the Commit Message.
                    setConfirmingPush(false);
                    setBranchPrompt(null);
                    setPrDraft(null);
                    setCommitting(true);
                  }}
                  />
                )}
                <Button variant="ghost" size="sm" onClick={() => onRemove(current.path)}>
                  <ListX />
                  Remove from list
                </Button>
              </>
            ) : (
              <p>{repos.length ? "Select a Repo." : "Add a Repo or a Scan Root to get started."}</p>
            )}
          </main>
          {commitShown && current && changes.files && (
            <CommitDialog
              // A merge starting, ending or moving on to a queued commit while open starts the dialog
              // afresh, with git's prepared message for the commit now under way.
              key={`${current.path}|${changes.unfinished?.kind ?? ""}|${changes.unfinished?.commit ?? ""}`}
              repoName={current.name}
              files={changes.files}
              unfinished={changes.unfinished}
              busy={!!running}
              canOpenPr={
                currentStatus?.head.kind === "branch" &&
                !!pr.info?.mainBranch &&
                currentStatus.head.name !== pr.info.mainBranch
              }
              onDraft={setDraft}
              onPreviewPush={setPreviewPush}
              onPreview={setHoveredFile}
              onSubmit={(commit, then) => onCommit(current, commit, then)}
              onAbort={(abort) => onAbortOrSkip(current, abort)}
              onSkip={(skip) => onAbortOrSkip(current, skip)}
              onCancel={closeCommit}
            />
          )}
        </div>
        <ActionLog entries={actions.log} />
        <footer
          aria-label="Command Preview"
          className="-mt-1 px-2 font-mono text-xs text-muted-foreground"
        >
          {previewed ? (
            previewed.map((line, i) => (
              <p key={i} className="whitespace-pre-wrap text-foreground">
                {line.startsWith("#") ? line : `$ ${line}`}
              </p>
            ))
          ) : (
            <span>{current && !showSettings ? "Point at an Action to see its command." : " "}</span>
          )}
        </footer>
      </div>
    </div>
  );
}

/** A folder's own name, the last part of its path. */
function folderName(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
}

type IconButtonProps = {
  label: string;
  title?: string;
  pressed?: boolean;
  disabled?: boolean;
  /** The keyboard shortcut that clicks it, shown in its tooltip. */
  shortcut?: ShortcutId;
  onClick: () => void;
  children: React.ReactNode;
};

function IconButton({ label, title, pressed, disabled, shortcut, onClick, children }: IconButtonProps) {
  const hint = title ?? label;
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-8"
      onClick={onClick}
      disabled={disabled}
      title={shortcut ? withShortcut(hint, shortcut) : hint}
      aria-label={label}
      aria-pressed={pressed}
      {...(shortcut && shortcutProps(shortcut))}
    >
      {children}
    </Button>
  );
}
