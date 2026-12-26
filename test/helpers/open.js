const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CompositeDisposable } = require("lumine");
const primaryClick = process.platform === "darwin" ? { metaKey: true } : { ctrlKey: true };
const actionNames = (list) => list.getAvailableActions().map(({ command }) => command);
function choiceRow(list, id) {
  const index = list.getDisplayedItems().findIndex((choice) => choice.id === id);
  return list.getElement().querySelectorAll('[role="option"]')[index];
}

async function clickChoice(host, id, modifiers = {}, selector, waitForAction = true) {
  const list = host.getModel();
  const row = choiceRow(list, id);
  const target = selector ? row.querySelector(selector) : row;
  const { promise: finished, resolve: complete } = Promise.withResolvers();
  const subscription = list.onDidFinishAction(complete);
  const click = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    button: 0,
    ...modifiers,
  });
  let result;
  try {
    target.dispatchEvent(click);
    if (waitForAction) result = await finished;
  } finally {
    subscription.dispose();
  }
  await flushMicrotasks();
  return { click, result };
}

async function confirmWithEnter(host) {
  const list = host.getModel();
  const input = list.getQueryEditor().getElement();
  const [binding] = lumine.keymaps.findKeyBindings({ target: input, keystrokes: "enter" });
  assert.equal(binding.command, "core:confirm");
  const { promise: finished, resolve: complete } = Promise.withResolvers();
  const subscription = list.onDidFinishAction(complete);
  let result;
  try {
    lumine.commands.dispatch(input, binding.command);
    result = await finished;
  } finally {
    subscription.dispose();
  }
  await flushMicrotasks();
  return result;
}
async function createOpenFixture(t) {
  const projectPaths = lumine.project.getPaths();
  lumine.project.setPaths([]);
  const scratch = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "lumine-launcher-")),
  );
  const file = path.join(scratch, "document.txt");
  fs.writeFileSync(file, "first document\n");
  const leases = new CompositeDisposable();
  const external = (await lumine.packages.activatePackage("open-external")).mainModule;
  lumine.config.set("open-external.flag", false);
  lumine.config.set("open-external.list", ["txt"]);
  const main = (await lumine.packages.activatePackage("launcher")).mainModule;
  globalThis.attachToDOM(lumine.workspace.getElement());
  const newWindow = t.mock.method(lumine.workspace, "openPathInNewWindow", async () => {});
  const detachedWindow = t.mock.method(lumine.workspace, "openEditorWindow", async () => {
    throw new Error("A test must provide a hidden window model before opening it");
  });
  t.mock.method(lumine.workspace, "releaseEditorWindow", (window) => window.destroy());
  t.mock.method(lumine.shell, "openPath", async () => "");
  t.mock.method(lumine.shell, "showItemInFolder", async () => {});
  t.mock.method(lumine.application, "openWindow", async () => {});

  let otherFile, folder, tree;
  function ensureTree() {
    if (tree) return tree;
    tree = document.createElement("div");
    tree.className = "tree-view";
    const row = document.createElement("li");
    row.className = "entry file";
    tree.appendChild(row);
    lumine.workspace.getLeftDock().getActivePane().getElement().appendChild(tree);
    return tree;
  }
  const fixture = {
    main,
    external,
    leases,
    scratch,
    file,
    newWindow,
    detachedWindow,
    selected: [file],
    get folder() {
      if (!folder) {
        folder = path.join(scratch, "project");
        fs.mkdirSync(folder);
      }
      return folder;
    },
    get otherFile() {
      if (!otherFile) {
        otherFile = path.join(scratch, "other.txt");
        fs.writeFileSync(otherFile, "second document\n");
      }
      return otherFile;
    },
    get tree() {
      return ensureTree();
    },
    get row() {
      return ensureTree().firstElementChild;
    },
    show() {
      return fixture.main.openResource({ target: fixture.row });
    },
    registerViewer,
    hiddenEditorWindow,
    dispose,
  };
  leases.add(main.consumeTreeViewSelection({ selectedPaths: () => fixture.selected }));
  return fixture;
  async function dispose() {
    await lumine.packages.deactivatePackage("launcher");
    leases.dispose();
    await lumine.packages.deactivatePackage("open-external");
    for (const pane of lumine.workspace.getPanes()) {
      for (const item of [...pane.getItems()]) await pane.destroyItem(item);
    }
    tree?.remove();
    lumine.project.setPaths(projectPaths);
    await lumine.fileWatchClient.settlePendingTeardown();
    const relative = path.relative(fs.realpathSync.native(os.tmpdir()), scratch);
    if (
      !relative ||
      relative.startsWith(`..${path.sep}`) ||
      relative === ".." ||
      path.isAbsolute(relative)
    )
      throw new Error("Open scratch directory escaped the private temporary root");
    // Synchronous retries would block the IPC callbacks that release file handles.
    await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
  function registerViewer(t, options = {}) {
    const viewer = document.createElement("div");
    viewer.getURI = () => file;
    viewer.getPath = () => file;
    viewer.getTitle = () => "Document Viewer";
    viewer.destroy = t.mock.fn(() => viewer.remove());
    const open = t.mock.fn(() => viewer);
    const descriptor = {
      id: "launcher:spec-viewer",
      label: "Document Viewer",
      canOpen: (uri) => uri === file,
      open,
      ...options,
    };
    const lease = lumine.workspace.addPathOpener(descriptor);
    leases.add(lease);
    return { viewer, open, descriptor, lease };
  }

  function hiddenEditorWindow(t) {
    const pane = lumine.workspace.getActivePane().splitRight();
    let destroyed = false;
    const window = {
      getEditorContainer: () => ({
        getActivePane: () => pane,
        hasPaneItems: () => pane.itemAtIndex(0) !== undefined,
        getPanes: () => [pane],
      }),
      isDestroyed: () => destroyed,
      show: t.mock.fn(async () => {}),
      focus: t.mock.fn(),
      destroy: t.mock.fn(() => {
        destroyed = true;
        pane.destroy();
      }),
    };
    detachedWindow.mock.mockImplementation(async () => window);
    return { window, pane };
  }
}
module.exports = {
  createOpenFixture,
  primaryClick,
  actionNames,
  choiceRow,
  clickChoice,
  confirmWithEnter,
};
