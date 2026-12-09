const fs = require("node:fs/promises");
const { fileURLToPath } = require("node:url");
const { abortIfNeeded, supports } = require("./opening");

function resolvePathContext(launcher, event, signal) {
  const target = event?.target ?? lumine.workspace.getElement();
  const commandContext = event?.context ?? lumine.workspace.resolveCommandContext(event ?? target);
  const detail = event?.detail;
  const pane = detail?.pane ?? commandContext.documentPane;
  const window =
    commandContext.destinationWindow ??
    pane?.getContainer?.()?.getWindow?.() ??
    commandContext.window;
  return resolveResourceContext(launcher, { pane, window }, detail, signal);
}

async function resolveResourceContext(launcher, { pane, window }, detail = {}, signal) {
  const owner = launcher.disposables;
  let targetPath;
  let project;
  let uriFragment;
  if (!window || window.isDestroyed()) return null;
  if (!window.getEditorContainer().getPanes().includes(pane)) {
    lumine.notifications.addWarning("The pane that requested opening is unavailable.");
    return null;
  }
  if (detail?.project !== undefined) {
    const value = detail.project;
    if (
      !value ||
      !Array.isArray(value.paths) ||
      value.paths.length === 0 ||
      value.paths.some((entry) => typeof entry !== "string" || entry.length === 0)
    ) {
      lumine.notifications.addWarning("Choose a project with existing folders to open.");
      return null;
    }
    project = {
      paths: [...value.paths],
      devMode: value.devMode === true,
      safeMode: value.safeMode === true,
    };
    [targetPath] = project.paths;
  } else if (detail?.path !== undefined) {
    if (typeof detail.path !== "string" || detail.path.length === 0) {
      lumine.notifications.addWarning("Choose a local file or folder to open.");
      return null;
    }
    targetPath = detail.path;
  } else {
    abortIfNeeded(signal);
    return { pane, window };
  }
  const report = launcher.startBusySignal("Checking selected paths", signal);
  try {
    if (/^file:/i.test(targetPath)) {
      const uri = new URL(targetPath);
      uriFragment = uri.hash || undefined;
      targetPath = fileURLToPath(uri);
    }
    if (typeof detail?.uriFragment === "string") uriFragment = detail.uriFragment;
    const stat = await fs.stat(targetPath);
    if (project) {
      const stats = await Promise.all(project.paths.map((entry) => fs.stat(entry)));
      if (stats.some((entry) => !entry.isDirectory())) {
        lumine.notifications.addWarning("Every project path must be an existing folder.");
        return null;
      }
    }
    abortIfNeeded(signal);
    if (launcher.disposables !== owner || owner?.disposed) return null;
    if (!stat.isFile() && !stat.isDirectory()) {
      lumine.notifications.addWarning("Select a regular file or folder to open.");
      return null;
    }
    if (detail?.openerOverrides && !stat.isFile()) {
      lumine.notifications.addWarning("Opener overrides require an explicit file path.");
      return null;
    }
    if (window.isDestroyed() || !window.getEditorContainer().getPanes().includes(pane)) return null;
    return {
      path: targetPath,
      pathKind: stat.isDirectory() ? "directory" : "file",
      window,
      pane,
      ...(uriFragment == null ? {} : { uriFragment }),
      ...(project ? { project } : {}),
      ...(detail?.openerOverrides ? { openerOverrides: detail.openerOverrides } : {}),
      ...Object.fromEntries(
        ["initialLine", "initialColumn"]
          .filter((key) => Number.isInteger(detail?.[key]) && detail[key] >= 0)
          .map((key) => [key, detail[key]]),
      ),
    };
  } catch (error) {
    if (signal?.aborted || launcher.disposables !== owner || owner?.disposed) return null;
    lumine.notifications.addWarning("The selected path is unavailable.", {
      detail: `${targetPath}\n\n${error.message}`,
    });
    return null;
  } finally {
    report?.dispose();
  }
}

function availableChoices(context) {
  const { openerOverrides, ...openingContext } = context;
  const choices = lumine.workspace.getAvailablePathOpeners(context.path, openingContext);
  if (!context.project) {
    return choices.map((choice) => {
      const override = openerOverrides?.find(({ id }) => id === choice.id);
      if (!override) return choice;
      return {
        ...choice,
        destinations: override.destinations.filter((destination) => supports(choice, destination)),
        openerOverride: override,
      };
    });
  }
  return choices
    .filter(({ id }) => ["project-folder", "open-external", "open-external:show"].includes(id))
    .map((choice) => ({ ...choice, isDefault: choice.id === "project-folder" }))
    .sort((left, right) => Number(right.isDefault) - Number(left.isDefault));
}

module.exports = { resolvePathContext, resolveResourceContext, availableChoices };
