const fs = require("node:fs/promises");
const path = require("node:path");
const { waitWithSignal } = require("lumine");
const {
  abortIfNeeded,
  cancelOpening,
  canSwitchProjectInThisWindow,
  supports,
} = require("./opening");

function awaitOpenerOverride(override, uri, options) {
  const { signal } = options;
  abortIfNeeded(signal);
  const opening = Promise.try(() => override.open(uri, options));
  return waitWithSignal(opening, signal, cancelOpening);
}

async function openPath(launcher, context, selected, destination, signal) {
  abortIfNeeded(signal);
  const owner = launcher.disposables;
  const isCurrent = () =>
    owner && launcher.disposables === owner && !owner.disposed && !context.window.isDestroyed();
  if (!isCurrent()) return;
  const choice = launcher.availableChoices(context).find(({ id }) => id === selected.id);
  if (!choice) throw new Error("The selected opener is no longer available.");
  if (!supports(choice, destination, context.pathKind))
    throw new Error(`${choice.label} cannot use this window destination.`);
  const workspace = lumine.workspace;
  const options = {
    opener: choice.id,
    pathKind: context.pathKind,
    signal,
    ...(context.initialLine == null ? {} : { initialLine: context.initialLine }),
    ...(context.initialColumn == null ? {} : { initialColumn: context.initialColumn }),
    ...(context.uriFragment == null ? {} : { uriFragment: context.uriFragment }),
  };
  const openInPane = async (placement) => {
    abortIfNeeded(signal);
    if (!isCurrent() || placement.pane.isDestroyed()) return;
    const current = launcher.availableChoices(context).find(({ id }) => id === choice.id);
    if (!current) throw new Error("The selected opener is no longer available.");
    if (!supports(current, destination, context.pathKind))
      throw new Error(`${current.label} cannot use this window destination.`);
    const openOptions = { ...options, ...placement };
    if (destination === "detached-window" && !current.openerOverride)
      openOptions.sourceWindow = context.window;
    const item = await (current.openerOverride
      ? awaitOpenerOverride(current.openerOverride, context.path, openOptions)
      : workspace.open(context.path, openOptions));
    abortIfNeeded(signal);
    if (isCurrent()) return item;
  };
  if (context.project) {
    const { paths, devMode, safeMode } = context.project;
    const stats = await Promise.all(paths.map((entry) => fs.stat(entry)));
    abortIfNeeded(signal);
    if (!isCurrent()) return;
    if (stats.some((entry) => !entry.isDirectory()))
      throw new Error("Every project path must be an existing folder.");
    if (choice.id === "project-folder") {
      if (destination === "new-window") {
        return lumine.application.openWindow({
          pathsToOpen: paths,
          newWindow: true,
          reuseEmptyWindow: false,
          devMode,
          safeMode,
        });
      }
      if (!canSwitchProjectInThisWindow(context.project)) {
        throw new Error("This project requires a new window for its requested launch modes.");
      }
      return lumine.project.setState(paths);
    }
    const results = [];
    // System actions have visible effects; preserve the project's root order.
    for (const entry of paths) {
      abortIfNeeded(signal);
      if (!isCurrent()) return;
      results.push(await workspace.open(entry, { ...options, pane: context.pane }));
    }
    return results;
  }
  if (destination === "new-window") {
    return workspace.openPathInNewWindow(context.path, options);
  }
  if (destination === "detached-window") {
    const window = await workspace.openEditorWindow({ show: false });
    let item;
    try {
      abortIfNeeded(signal);
      if (window.isDestroyed()) return;
      item = await openInPane({
        destination,
        pane: window.getEditorContainer().getActivePane(),
      });
    } finally {
      // Another document may have arrived while the opener was pending.
      // Release only an empty window, even on cancellation or rejection.
      if (!window.isDestroyed()) {
        if (window.getEditorContainer().hasPaneItems()) await window.show();
        else await workspace.releaseEditorWindow(window);
      }
    }
    abortIfNeeded(signal);
    if (!item || !isCurrent() || window.isDestroyed()) return;
    if (window.getEditorContainer().getActivePane()?.getActiveItem() !== item) return;
    await window.focus();
    return item;
  }
  if (destination === "this-window" && context.pathKind === "file") {
    const projectPath = path.dirname(context.path);
    const changed = await lumine.project.setState([projectPath]);
    abortIfNeeded(signal);
    const current = lumine.project.getPaths();
    if (
      !changed &&
      !(current.length === 1 && path.resolve(current[0]) === path.resolve(projectPath))
    ) {
      const error = new Error("Changing the project was cancelled.");
      error.name = "AbortError";
      throw error;
    }
    if (!isCurrent()) return;
    return openInPane({
      pane: workspace.getMainWindow().getEditorContainer().getActivePane(),
    });
  }
  return openInPane({
    pane: context.pane,
    pending: lumine.config.get("core.allowPendingPaneItems"),
    searchAllPanes: lumine.config.get("core.reuseOpenFilesAcrossPanes"),
  });
}

module.exports = openPath;
