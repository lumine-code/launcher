const path = require("node:path");
const { canSwitchProjectInThisWindow, supports } = require("./opening");

// A standalone operation already names what it does. A scoped override can
// restrict a regular viewer to one destination without changing its identity.
function isStandaloneAction(item) {
  return item.sideEffect || (!item.openerOverride && item.destinations.length === 1);
}

const OPEN_ACTIONS = {
  "launcher:open-in-current-window": {
    description: "Use the selected opener in the original pane or reuse an open tab.",
    presentation: () => ({ label: "Open in Current Window" }),
    destination: "current",
    when: (item) => !isStandaloneAction(item),
  },
  "launcher:open-in-detached-window": {
    description: "Open in a separate editor window sharing this workspace.",
    presentation: () => ({ label: "Open in Detached Window" }),
    destination: "detached-window",
  },
  "launcher:open-in-new-window": {
    description: "Open in a separate project window.",
    presentation: () => ({ label: "Open in New Window" }),
    destination: "new-window",
  },
  "launcher:switch-project-in-this-window": {
    description: "Replace the current project and restore the selected project's session.",
    presentation: () => ({ label: "Switch Project in This Window" }),
    destination: "this-window",
    when: (item, context) =>
      item.id === "project-folder" && canSwitchProjectInThisWindow(context.project),
  },
  "launcher:switch-project-and-open": {
    description: "Switch this window to the file's parent folder and open the file.",
    presentation: () => ({ label: "Switch Project and Open" }),
    destination: "this-window",
    when: (_item, context) => context.pathKind === "file",
  },
  "launcher:run-action": {
    destination: "current",
    when: isStandaloneAction,
    presentation: ({ item }) => ({ label: item.label, description: item.description }),
  },
};

function pickerOptions(launcher, context) {
  const commands = {};
  const actions = [];
  for (const [command, { destination, when, presentation, ...metadata }] of Object.entries(
    OPEN_ACTIONS,
  )) {
    commands[command] = {
      ...metadata,
      didDispatch: (event) => {
        event.stopPropagation();
        const { item, signal } = event.detail;
        if (item.sideEffect && !item.openerOverride)
          return launcher.startBackgroundOpen(context, item, signal);
        return launcher.execute(context, item, destination, signal);
      },
    };
    actions.push({
      command,
      context: "item",
      group: "Open",
      presentation,
      when: ({ item }) =>
        supports(item, destination, context.pathKind) && (!when || when(item, context)),
      primary: ({ item }) => destination === primaryDestination(item),
      disposition: "close",
    });
  }
  const targetName = path.basename(context.path) || context.path;
  return {
    items: launcher.availableChoices(context),
    getItemId: (choice) => choice.id,
    infoMessage: context.project ? "Choose how to open this project" : targetName,
    search: { getFilterText: (choice) => choice.label },
    renderItem: (choice, { highlight }) => ({
      primary: highlight(choice.label),
      trailing: choice.isDefault ? [{ text: "Default", className: "badge badge-info" }] : [],
    }),
    commands,
    actions,
  };
}

function primaryDestination(choice) {
  if (choice.id === "project-folder") return "new-window";
  if (choice.openerOverride) {
    return ["current", "detached-window", "this-window"].find((destination) =>
      supports(choice, destination, "file"),
    );
  }
  return "current";
}

module.exports = { pickerOptions };
