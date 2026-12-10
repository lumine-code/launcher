const fs = require("node:fs/promises");
const path = require("node:path");
const { abortIfNeeded, canSwitchProjectInThisWindow, supports } = require("./opening");

function awaitOpenerOverride(override, uri, options) {
  const { signal } = options;
  if (!signal) return override.open(uri, options);
  abortIfNeeded(signal);
  const { promise, resolve, reject } = Promise.withResolvers();
  const abort = () => {
    try {
      abortIfNeeded(signal);
    } catch (error) {
      reject(error);
    }
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    Promise.resolve(override.open(uri, options)).then(resolve, reject);
  } catch (error) {
    reject(error);
  }
  return promise.finally(() => signal.removeEventListener("abort", abort));
}

async function openPath(launcher, context, selected, destination, signal) {
  abortIfNeeded(signal);
  const owner = launcher.disposables;
  if (!owner || owner.disposed || context.window.isDestroyed()) return;
  const choice = launcher.availableChoices(context).find(({ id }) => id === selected.id);
  if (!choice) throw new Error("The selected opener is no longer available.");
  if (!supports(choice, destination))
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
    if (
      launcher.disposables !== owner ||
      owner.disposed ||
      context.window.isDestroyed() ||
      placement.pane.isDestroyed()
    )
      return;
    const current = launcher.availableChoices(context).find(({ id }) => id === choice.id);
    if (!current) throw new Error("The selected opener is no longer available.");
    if (!supports(current, destination))
      throw new Error(`${current.label} cannot use this window destination.`);
    const openOptions = { ...options, ...placement };
    const item = await (current.openerOverride
      ? awaitOpenerOverride(current.openerOverride, context.path, openOptions)
      : workspace.open(context.path, openOptions));
    abortIfNeeded(signal);
    if (launcher.disposables !== owner || owner.disposed || context.window.isDestroyed()) return;
    return item;
  };
  if (context.project) {
    const { paths, devMode, safeMode } = context.project;
    const stats = await Promise.all(paths.map((entry) => fs.stat(entry)));
    abortIfNeeded(signal);
    if (stats.some((entry) => !entry.isDirectory()))
      throw new Error("Every project path must be an existing folder.");
    if (launcher.disposables !== owner || owner.disposed) return;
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
      if (launcher.disposables !== owner || owner.disposed || context.window.isDestroyed()) return;
      results.push(await workspace.open(entry, { ...options, pane: context.pane }));
    }
    return results;
  }
  if (destination === "new-window") {
    return workspace.openPathInNewWindow(context.path, options);
  }
  if (destination === "detached-window") {
    let window;
    try {
      window = await workspace.openEditorWindow({ show: false });
      abortIfNeeded(signal);
      const item = await openInPane({
        destination,
        pane: window.getEditorContainer().getActivePane(),
      });
      abortIfNeeded(signal);
      if (!item) {
        await workspace.releaseEditorWindow(window);
        return;
      }
      await window.show();
      abortIfNeeded(signal);
      if (launcher.disposables !== owner || owner.disposed) return;
      await window.focus();
      return item;
    } catch (error) {
      if (window && !window.isDestroyed()) {
        if (window.getEditorContainer().getPaneItems().length === 0)
          await workspace.releaseEditorWindow(window);
        else await window.show();
      }
      throw error;
    }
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
    if (launcher.disposables !== owner || owner.disposed) return;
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
