const path = require("node:path");
const { canSwitchProjectInThisWindow, supports } = require("./opening");

const DEFAULT_ACTION = "launcher:use-default-action";
const WINDOW_ACTIONS = {
  "launcher:open-new-window": {
    description: "Open the target in a separate project window.",
    destination: "new-window",
  },
  "launcher:open-detached-window": {
    description: "Open the file in another window sharing this workspace.",
    destination: "detached-window",
  },
  "launcher:open-this-window": {
    description: "Switch this workspace to the target's project and open it.",
    destination: "this-window",
  },
};

const PROJECT_FOLDER_ROWS = [
  { destination: "new-window", label: "Open Project in New Window" },
  { destination: "this-window", label: "Switch Project in This Window" },
];

function pickerOptions(launcher, context) {
  const directory = context.pathKind === "directory";
  const items = launcher.availableChoices(context).flatMap((opener) => {
    if (opener.id !== "project-folder") return [opener];
    const destinations = PROJECT_FOLDER_ROWS.filter(
      ({ destination }) =>
        destination !== "this-window" || canSwitchProjectInThisWindow(context.project),
    );
    return destinations.map(({ destination, label }) => ({
      id: `${opener.id}:${destination}`,
      label,
      isDefault: opener.isDefault && destination === "new-window",
      opener,
      destination,
    }));
  });
  const defaultDestination = (item) => primaryDestination(item, directory);
  const open = (event, destination) => {
    event.stopPropagation();
    const { item, signal } = event.detail;
    const opener = item.opener ?? item;
    if (destination === "current" && opener.sideEffect && !opener.openerOverride) {
      return launcher.startBackgroundOpen(context, opener, signal);
    }
    return launcher.execute(context, opener, destination, signal);
  };
  const commands = {
    [DEFAULT_ACTION]: {
      description: "Open the resource using the selected option.",
      didDispatch: (event) => open(event, defaultDestination(event.detail.item)),
    },
  };
  const actions = [
    {
      command: DEFAULT_ACTION,
      context: "item",
      primary: true,
      group: "Open",
      when: ({ item }) => Boolean(defaultDestination(item)),
      disposition: "close",
    },
  ];
  for (const [command, { description, destination }] of Object.entries(WINDOW_ACTIONS)) {
    commands[command] = { description, didDispatch: (event) => open(event, destination) };
    actions.push({
      command,
      context: "item",
      group: "Open",
      when: ({ item }) =>
        !item.opener && destination !== defaultDestination(item) && supports(item, destination),
      disposition: "close",
    });
  }
  const targetName = path.basename(context.path) || context.path;
  return {
    items,
    getItemId: (choice) => (directory && !choice.opener ? `opener:${choice.id}` : choice.id),
    placeholderText: context.project
      ? "Choose how to open this project"
      : directory
        ? `Choose how to open ${targetName}`
        : `Choose an opener for ${targetName}`,
    search: { getFilterText: (choice) => choice.label },
    renderItem: (choice, { highlight }) => ({
      primary: highlight(choice.label),
      trailing: choice.isDefault ? [{ text: "Default", className: "badge badge-info" }] : [],
    }),
    commands,
    actions,
  };
}

function primaryDestination(choice, directory) {
  if (choice.destination) return choice.destination;
  if (directory && supports(choice, "new-window")) return "new-window";
  if (directory && supports(choice, "this-window")) return "this-window";
  if (choice.openerOverride) {
    return ["current", "detached-window", "this-window"].find((destination) =>
      supports(choice, destination),
    );
  }
  return "current";
}

module.exports = { pickerOptions };
