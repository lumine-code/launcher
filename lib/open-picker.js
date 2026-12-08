const path = require("node:path");
const { supports } = require("./opening");

const DESTINATIONS = {
  "launcher:open-current": {
    description: "Use the selected opener in the captured editor pane.",
    destination: "current",
  },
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
  const singleFolder = directory && !context.project;
  const items = launcher.availableChoices(context).flatMap((opener) => {
    if (!singleFolder || opener.id !== "project-folder") return [opener];
    return PROJECT_FOLDER_ROWS.map(({ destination, label }) => ({
      id: `${opener.id}:${destination}`,
      label,
      isDefault: opener.isDefault && destination === "new-window",
      opener,
      destination,
    }));
  });
  const commands = {};
  const actions = [];
  for (const [command, { description, destination }] of Object.entries(DESTINATIONS)) {
    commands[command] = {
      description,
      didDispatch: (event) => {
        event.stopPropagation();
        const { item, signal } = event.detail;
        return launcher.execute(context, item.opener ?? item, destination, signal);
      },
    };
    actions.push({
      command,
      context: "item",
      primary: ({ item }) =>
        destination === (item.destination ?? primaryDestination(item, directory)),
      group: "Open",
      when: ({ item, source }) => {
        if (item.destination && source !== "command")
          return source === "primary" && destination === item.destination;
        const opener = item.opener ?? item;
        return (
          supports(opener, destination) &&
          !(directory && destination === "current" && supports(opener, "this-window"))
        );
      },
      disposition: "close",
    });
  }
  const targetName = path.basename(context.path) || context.path;
  return {
    items,
    getItemId: (choice) => (singleFolder && !choice.opener ? `opener:${choice.id}` : choice.id),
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
