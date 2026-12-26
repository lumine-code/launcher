const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsPromises = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { CompositeDisposable, Disposable } = require("lumine");

describe("Open", () => {
  const primaryClick = process.platform === "darwin" ? { metaKey: true } : { ctrlKey: true };
  let main, external, leases, scratch, file, otherFile, folder, selected, tree, row;
  let projectPaths, newWindow, detachedWindow;

  beforeEach(async (t) => {
    projectPaths = lumine.project.getPaths();
    lumine.project.setPaths([]);
    scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lumine-launcher-")));
    file = path.join(scratch, "document.txt");
    otherFile = path.join(scratch, "other.txt");
    folder = path.join(scratch, "project");
    fs.writeFileSync(file, "first document\n");
    fs.writeFileSync(otherFile, "second document\n");
    fs.mkdirSync(folder);
    leases = new CompositeDisposable();
    external = (await lumine.packages.activatePackage("open-external")).mainModule;
    lumine.config.set("open-external.flag", false);
    lumine.config.set("open-external.list", ["txt"]);
    main = (await lumine.packages.activatePackage("launcher")).mainModule;
    selected = [file];
    leases.add(main.consumeTreeViewSelection({ selectedPaths: () => selected }));
    tree = document.createElement("div");
    tree.className = "tree-view";
    row = document.createElement("li");
    row.className = "entry file";
    tree.appendChild(row);
    lumine.workspace.getLeftDock().getActivePane().getElement().appendChild(tree);
    globalThis.attachToDOM(lumine.workspace.getElement());
    newWindow = t.mock.method(lumine.workspace, "openPathInNewWindow", async () => {});
    detachedWindow = t.mock.method(
      lumine.workspace,
      "openEditorWindow",
      ((value) => () => {
        return Promise.reject(value);
      })(new Error("A test must provide a hidden window model before opening it")),
    );
    t.mock.method(lumine.workspace, "releaseEditorWindow", (window) => window.destroy());
    t.mock.method(lumine.shell, "openPath", async () => "");
    t.mock.method(lumine.shell, "showItemInFolder", async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("launcher");
    leases.dispose();
    await lumine.packages.deactivatePackage("open-external");
    for (const pane of lumine.workspace.getPanes()) {
      for (const item of [...pane.getItems()]) await pane.destroyItem(item);
    }
    tree.remove();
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
  });

  const event = () => ({ target: row });
  const show = () => main.openResource(event());
  const actionNames = (list) => list.getAvailableActions().map(({ command }) => command);

  function registerViewer(t, options = {}) {
    const viewer = document.createElement("div");
    viewer.getURI = () => file;
    viewer.getPath = () => file;
    viewer.getTitle = () => "Document Viewer";
    viewer.destroy = t.mock.fn(() => viewer.remove());
    const open = t.mock.fn(
      ((value) => () => {
        return value;
      })(viewer),
    );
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
    detachedWindow.mock.mockImplementation(
      ((value) => () => {
        return Promise.resolve(value);
      })(window),
    );
    return { window, pane };
  }

  function choiceRow(list, id) {
    const index = list.getDisplayedItems().findIndex((choice) => choice.id === id);
    return list.getElement().querySelectorAll('[role="option"]')[index];
  }

  async function clickChoice(host, id, modifiers = {}, selector, waitForAction = true) {
    const list = host.getModel();
    const row = choiceRow(list, id);
    const target = selector ? row.querySelector(selector) : row;
    let complete;
    const finished = new Promise((resolve) => (complete = resolve));
    const subscription = list.onDidFinishAction(complete);
    const click = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      ...modifiers,
    });
    target.dispatchEvent(click);
    const result = waitForAction ? await finished : undefined;
    subscription.dispose();
    await flushMicrotasks();
    return { click, result };
  }

  async function confirmWithEnter(host) {
    const list = host.getModel();
    const input = list.getQueryEditor().getElement();
    const [binding] = lumine.keymaps.findKeyBindings({ target: input, keystrokes: "enter" });
    assert.equal(binding.command, "core:confirm");
    let complete;
    const finished = new Promise((resolve) => (complete = resolve));
    const subscription = list.onDidFinishAction(complete);
    lumine.commands.dispatch(input, binding.command);
    const result = await finished;
    subscription.dispose();
    await flushMicrotasks();
    return result;
  }

  it("puts the actual default first and marks only that row", async (t) => {
    registerViewer(t);
    const host = await show();
    const list = host.getModel();

    assert.deepEqual(
      list.getItems().map(({ id }) => id),
      ["launcher:spec-viewer", "open-external", "open-external:show", "text-editor"],
    );
    assert.equal(list.getSelectedItem().id, "launcher:spec-viewer");
    const rows = list.getElement().querySelectorAll('[role="option"]');
    assert.ok(rows[0].textContent.includes("Document Viewer"));
    assert.equal(rows[0].querySelector(".badge").textContent, "Default");
    assert.equal(list.getElement().querySelectorAll(".badge").length, 1);
    assert.equal(host.window, lumine.workspace.getWindowForElement(tree));
  });

  it("marks Open Externally as default when automatic external opening is enabled", async () => {
    lumine.config.set("open-external.flag", true);
    const host = await show();
    const list = host.getModel();

    assert.equal(list.getSelectedItem().id, "open-external");
    assert.deepEqual(list.getItems()[0], {
      id: "open-external",
      label: "Open Externally",
      description: "Open the file or folder with its default application.",
      isDefault: true,
      destinations: ["current"],
      sideEffect: true,
    });
    assert.equal(list.getElement().querySelector('[role="option"] .badge').textContent, "Default");
    assert.equal(lumine.shell.openPath.mock.callCount(), 0);
  });

  it("opens the captured file and selected opener in its original pane", async (t) => {
    registerViewer(t);
    const originalPane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
    const host = await show();
    const list = host.getModel();
    selected = [otherFile];
    const otherPane = originalPane.splitRight();
    otherPane.activate();
    await list.selectItemById("text-editor");
    const result = await list.runAction("launcher:open-in-current-window");

    assert.equal(result.status, "success");
    const editor = originalPane.getItems().find((item) => item.getPath?.() === file);
    assert.equal(editor?.getText(), "first document\n");
    assert.deepEqual(otherPane.getItems(), []);
    assert.equal(host.isDestroyed(), true);
    assert.equal(newWindow.mock.callCount(), 0);
    assert.equal(detachedWindow.mock.callCount(), 0);
  });

  for (const allowPending of [true, false]) {
    it(`respects pending configuration ${allowPending} for default opening`, async () => {
      lumine.config.set("core.allowPendingPaneItems", allowPending);
      const host = await show();
      await host.getModel().runAction("launcher:open-in-current-window");
      const pane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
      const editor = pane.getItems().find((item) => item.getPath?.() === file);

      assert.notEqual(editor, undefined);
      assert.equal(pane.getPendingItem() === editor, allowPending);
      assert.equal(lumine.config.get("core.allowPendingPaneItems"), allowPending);
    });
  }

  it("opens the selected viewer in an independent project window", async (t) => {
    const { open } = registerViewer(t, { isDefaultEligible: () => false });
    const host = await show();
    assert.equal(host.getModel().getSelectedItem().id, "text-editor");
    await host.getModel().selectItemById("launcher:spec-viewer");
    const result = await host.getModel().runAction("launcher:open-in-new-window");

    assert.equal(result.status, "success");
    assert.deepEqual(
      newWindow.mock.calls.map((call) => call.arguments),
      [
        [
          file,
          {
            opener: "launcher:spec-viewer",
            pathKind: "file",
            signal: result.signal,
          },
        ],
      ],
    );
    assert.equal(open.mock.callCount(), 0);
    assert.equal(detachedWindow.mock.callCount(), 0);
    assert.equal(host.isDestroyed(), true);
  });

  it("opens the selected viewer before showing and focusing a detached window", async (t) => {
    const { viewer, open } = registerViewer(t, { isDefaultEligible: () => false });
    const { window, pane } = hiddenEditorWindow(t);
    let openWhenShown;
    window.show.mock.mockImplementation(async () => {
      openWhenShown = open.mock.callCount();
    });
    const host = await show();
    assert.equal(host.getModel().getSelectedItem().id, "text-editor");
    await host.getModel().selectItemById("launcher:spec-viewer");
    const workspaceOpen = t.mock.method(lumine.workspace, "open");
    const result = await host.getModel().runAction("launcher:open-in-detached-window");

    assert.equal(result.status, "success");
    assert.deepEqual(
      detachedWindow.mock.calls.map((call) => call.arguments),
      [[{ show: false }]],
    );
    assert.equal(open.mock.callCount(), 1);
    const [openedPath, options] = open.mock.calls.at(-1).arguments;
    assert.equal(openedPath, file);
    assert.equal(options.opener, "launcher:spec-viewer");
    assert.equal(options.pane, pane);
    assert.equal(options.destination, "detached-window");
    assert.equal(options.pathKind, "file");
    assert.equal(workspaceOpen.mock.calls.at(-1).arguments[1].signal, result.signal);
    assert.ok(pane.getItems().includes(viewer));
    assert.equal(window.show.mock.callCount(), 1);
    assert.equal(window.focus.mock.callCount(), 1);
    assert.equal(openWhenShown, 1);
    assert.equal(window.destroy.mock.callCount(), 0);
    assert.equal(newWindow.mock.callCount(), 0);
  });

  it("opens Text Editor in an explicit detached window even with file reuse enabled", async (t) => {
    lumine.config.set("core.reuseOpenFilesAcrossPanes", true);
    const { open } = registerViewer(t);
    const source = lumine.workspace.getActivePane();
    const existing = await lumine.workspace.open(file, { pane: source, opener: "text-editor" });
    const { pane } = hiddenEditorWindow(t);
    const host = await show();
    await host.getModel().selectItemById("text-editor");
    const result = await host.getModel().runAction("launcher:open-in-detached-window");

    assert.equal(result.status, "success");
    assert.deepEqual(source.getItems(), [existing]);
    assert.equal(pane.getItems()[0].getText(), "first document\n");
    assert.equal(open.mock.callCount(), 0);
  });

  it("keeps a plain click on a label opening the clicked opener in the current pane", async (t) => {
    const { viewer, open } = registerViewer(t, { isDefaultEligible: () => false });
    const host = await show();
    const originalPane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
    assert.equal(host.getModel().getSelectedItem().id, "text-editor");
    const { result } = await clickChoice(host, "launcher:spec-viewer", {}, ".primary-text");

    assert.equal(result.status, "success");
    assert.equal(result.command, "launcher:open-in-current-window");
    assert.equal(open.mock.callCount(), 1);
    assert.ok(originalPane.getItems().includes(viewer));
    assert.equal(newWindow.mock.callCount(), 0);
    assert.equal(detachedWindow.mock.callCount(), 0);
    assert.equal(host.isDestroyed(), true);
  });

  it("opens a nonselected nondefault opener exactly once on Cmd/Ctrl-click", async (t) => {
    const { open } = registerViewer(t, { isDefaultEligible: () => false });
    const host = await show();
    assert.equal(host.getModel().getSelectedItem().id, "text-editor");
    const { click, result } = await clickChoice(host, "launcher:spec-viewer", primaryClick);

    assert.equal(click.defaultPrevented, true);
    assert.equal(result.status, "success");
    assert.equal(result.command, "launcher:open-in-new-window");
    assert.deepEqual(
      newWindow.mock.calls.map((call) => call.arguments),
      [
        [
          file,
          {
            opener: "launcher:spec-viewer",
            pathKind: "file",
            signal: result.signal,
          },
        ],
      ],
    );
    assert.equal(open.mock.callCount(), 0);
    assert.equal(detachedWindow.mock.callCount(), 0);
    assert.deepEqual(lumine.workspace.getPaneItems(), []);
  });

  it("Alt-clicks Text Editor into one detached pane while another viewer is default", async (t) => {
    const { open } = registerViewer(t);
    const { pane, window } = hiddenEditorWindow(t);
    const host = await show();
    assert.equal(host.getModel().getSelectedItem().id, "launcher:spec-viewer");
    const { result } = await clickChoice(host, "text-editor", { altKey: true }, ".primary-text");

    assert.equal(result.status, "success");
    assert.equal(result.command, "launcher:open-in-detached-window");
    assert.deepEqual(
      detachedWindow.mock.calls.map((call) => call.arguments),
      [[{ show: false }]],
    );
    assert.equal(pane.getItems().length, 1);
    assert.equal(pane.getItems()[0].getPath(), file);
    assert.equal(pane.getItems()[0].getText(), "first document\n");
    assert.equal(window.show.mock.callCount(), 1);
    assert.equal(window.focus.mock.callCount(), 1);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(newWindow.mock.callCount(), 0);
  });

  it("only selects the opener when Alt and Cmd/Ctrl are held without an Enter binding", async (t) => {
    registerViewer(t);
    const host = await show();
    const list = host.getModel();
    assert.equal(list.getSelectedItem().id, "launcher:spec-viewer");
    const execute = t.mock.method(main, "execute", async () => {});
    const action = t.mock.fn();
    leases.add(list.onDidFinishAction(action));
    const click = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      altKey: true,
      ...primaryClick,
    });
    choiceRow(list, "text-editor").dispatchEvent(click);
    await flushMicrotasks();

    assert.equal(click.defaultPrevented, true);
    assert.equal(list.getSelectedItem().id, "text-editor");
    assert.equal(action.mock.callCount(), 0);
    assert.equal(execute.mock.callCount(), 0);
    assert.equal(host.isVisible(), true);
  });

  it("does not bind Cmd/Ctrl-click to a second Project Root opening", async (t) => {
    selected = [folder];
    const host = await show();
    const list = host.getModel();
    const action = t.mock.fn();
    leases.add(list.onDidStartAction(action));
    const { click } = await clickChoice(
      host,
      "project-folder",
      primaryClick,
      ".primary-text",
      false,
    );

    assert.equal(click.defaultPrevented, true);
    assert.equal(list.getSelectedItem().id, "project-folder");
    assert.equal(action.mock.callCount(), 0);
    assert.equal(host.isVisible(), true);
    assert.deepEqual(lumine.project.getPaths(), []);
    assert.equal(newWindow.mock.callCount(), 0);
    assert.equal(detachedWindow.mock.callCount(), 0);
  });

  it("switches projects on Alt-click even when a different opener was selected", async () => {
    selected = [folder];
    const host = await show();
    await host.getModel().selectItemById("open-external");
    const { result } = await clickChoice(host, "project-folder", { altKey: true });
    assert.equal(result.command, "launcher:switch-project-in-this-window");
    assert.deepEqual(lumine.project.getPaths(), [folder]);
    assert.equal(newWindow.mock.callCount(), 0);
    assert.equal(detachedWindow.mock.callCount(), 0);
  });

  for (const confirmation of ["plain click", "Enter"]) {
    it(`opens Project Root in one new window on ${confirmation}`, async () => {
      selected = [folder];
      const host = await show();
      const result =
        confirmation === "Enter"
          ? await confirmWithEnter(host)
          : (await clickChoice(host, "project-folder", {}, ".primary-text")).result;

      assert.equal(result.status, "success");
      assert.equal(result.command, "launcher:open-in-new-window");
      assert.deepEqual(
        newWindow.mock.calls.map((call) => call.arguments),
        [
          [
            folder,
            {
              opener: "project-folder",
              pathKind: "directory",
              signal: result.signal,
            },
          ],
        ],
      );
      assert.deepEqual(lumine.project.getPaths(), []);
      assert.equal(detachedWindow.mock.callCount(), 0);
      assert.equal(lumine.shell.openPath.mock.callCount(), 0);
      assert.equal(host.isDestroyed(), true);
    });
  }

  it("only selects a file opener on Shift-click without a Shift-Enter binding", async (t) => {
    const { viewer, open } = registerViewer(t, { isDefaultEligible: () => false });
    const host = await show();
    const list = host.getModel();
    const action = t.mock.fn();
    leases.add(list.onDidFinishAction(action));
    const click = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      shiftKey: true,
    });
    choiceRow(list, "launcher:spec-viewer").querySelector(".primary-text").dispatchEvent(click);
    await flushMicrotasks();

    assert.equal(click.defaultPrevented, true);
    assert.equal(list.getSelectedItem().id, "launcher:spec-viewer");
    assert.equal(action.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(lumine.workspace.paneForItem(viewer), undefined);
    assert.deepEqual(lumine.project.getPaths(), []);
    assert.equal(newWindow.mock.callCount(), 0);
    assert.equal(detachedWindow.mock.callCount(), 0);
    assert.equal(host.isVisible(), true);
  });

  it("enables window shortcuts only for the selected folder opener's destinations", async (t) => {
    selected = [folder];
    registerViewer(t, {
      pathKinds: ["directory"],
      canOpen: () => true,
      isDefaultEligible: () => false,
    });
    const host = await show();
    const list = host.getModel();
    const target = list.getQueryEditor().getElement();
    const commandFor = (keystrokes) =>
      lumine.keymaps.findKeyBindings({ target, keystrokes })[0].command;
    assert.equal(commandFor("enter"), "core:confirm");
    const newKey = process.platform === "darwin" ? "cmd-enter" : "ctrl-enter";
    assert.equal(commandFor("alt-enter"), "launcher:switch-project-in-this-window");
    assert.equal(
      lumine.keymaps
        .findKeyBindings({ target, keystrokes: newKey })
        .some(({ command }) => command === "launcher:open-in-new-window"),
      false,
    );
    await list.selectItemById("launcher:spec-viewer");
    const detached = commandFor("alt-enter");
    const independent = commandFor(newKey);
    assert.equal(detached, "launcher:open-in-detached-window");
    assert.equal(independent, "launcher:open-in-new-window");
    assert.equal(lumine.commands.canDispatch(target, detached), true);
    assert.equal(lumine.commands.canDispatch(target, independent), true);
    await list.selectItemById("open-external");
    assert.equal(lumine.commands.canDispatch(target, detached), false);
    assert.equal(lumine.commands.canDispatch(target, independent), false);
    await list.setQuery("project root");
    assert.equal(commandFor("alt-enter"), "launcher:switch-project-in-this-window");
  });

  for (const id of ["open-external", "open-external:show"]) {
    it(`does not fall back to the primary action for Cmd/Ctrl-click or Alt-click on ${id}`, async (t) => {
      const open = t.mock.method(external, "openExternal", async () => "");
      const showInFolder = t.mock.method(external, "showInFolder", async () => "");
      const host = await show();
      for (const modifiers of [primaryClick, { altKey: true }]) {
        const action = t.mock.fn();
        const subscription = new CompositeDisposable(
          host.getModel().onDidStartAction(action),
          host.getModel().onDidFinishAction(action),
        );
        const { click } = await clickChoice(host, id, modifiers, ".primary-text", false);
        subscription.dispose();
        assert.equal(click.defaultPrevented, true);
        assert.equal(action.mock.callCount(), 0);
        assert.equal(host.isVisible(), true);
        assert.equal(host.getModel().getSelectedItem().id, id);
      }

      assert.equal(open.mock.callCount(), 0);
      assert.equal(showInFolder.mock.callCount(), 0);
      assert.equal(newWindow.mock.callCount(), 0);
      assert.equal(detachedWindow.mock.callCount(), 0);
      assert.deepEqual(lumine.workspace.getPaneItems(), []);
    });

    it(`keeps a folder Shift-click on ${id} unavailable without running the primary action`, async (t) => {
      selected = [folder];
      const open = t.mock.method(external, "openExternal", async () => "");
      const showInFolder = t.mock.method(external, "showInFolder", async () => "");
      const host = await show();
      const action = t.mock.fn();
      const subscription = new CompositeDisposable(
        host.getModel().onDidStartAction(action),
        host.getModel().onDidFinishAction(action),
      );
      const { click } = await clickChoice(host, id, { shiftKey: true }, ".primary-text", false);
      subscription.dispose();

      assert.equal(click.defaultPrevented, true);
      assert.equal(action.mock.callCount(), 0);
      assert.equal(
        lumine.commands.canDispatch(
          host.getModel().getElement(),
          "launcher:switch-project-and-open",
        ),
        false,
      );
      assert.equal(host.isVisible(), true);
      assert.equal(host.getModel().getSelectedItem().id, id);
      assert.deepEqual(lumine.project.getPaths(), []);
      assert.equal(open.mock.callCount(), 0);
      assert.equal(showInFolder.mock.callCount(), 0);
      assert.equal(newWindow.mock.callCount(), 0);
      assert.equal(detachedWindow.mock.callCount(), 0);
    });

    it(`confirms a folder's ${id} as its own current action without opening a window`, async (t) => {
      selected = [folder];
      const open = t.mock.method(external, "openExternal", async () => "");
      const showInFolder = t.mock.method(external, "showInFolder", async () => "");
      const host = await show();
      const list = host.getModel();
      await list.selectItemById(id);
      const actions = list.getAvailableActions();
      assert.deepEqual(
        actions.map(({ command }) => command),
        ["launcher:run-action", "select-list:toggle-keep-open"],
      );
      assert.equal(actions[0].primary, true);
      assert.equal(actions[0].name, id === "open-external" ? "Open Externally" : "Show in Folder");
      assert.equal(actions[0].description, list.getSelectedItem().description);
      assert.ok(actions[0].keystrokes.includes("enter"));
      const result = await confirmWithEnter(host);

      assert.equal(result.status, "success");
      assert.equal(result.command, "launcher:run-action");
      const requested = id === "open-external" ? open : showInFolder;
      const other = id === "open-external" ? showInFolder : open;
      assert.deepEqual(
        requested.mock.calls.map((call) => call.arguments),
        [[folder]],
      );
      assert.equal(other.mock.callCount(), 0);
      assert.equal(newWindow.mock.callCount(), 0);
      assert.equal(detachedWindow.mock.callCount(), 0);
      assert.deepEqual(lumine.project.getPaths(), []);
    });
  }

  it("handles a filtered badge click and removes modifier listeners from rerendered and destroyed rows", async (t) => {
    registerViewer(t);
    const host = await show();
    const list = host.getModel();
    const retiredRow = choiceRow(list, "launcher:spec-viewer");
    const dispatch = t.mock.method(lumine.commands, "dispatch");
    await list.setQuery("document");
    const currentRow = choiceRow(list, "launcher:spec-viewer");
    assert.notEqual(currentRow, retiredRow);
    assert.notEqual(currentRow.querySelector(".character-match"), null);
    const retiredClick = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      ...primaryClick,
    });
    retiredRow.querySelector(".badge").dispatchEvent(retiredClick);
    await flushMicrotasks();

    assert.equal(retiredClick.defaultPrevented, false);
    assert.equal(dispatch.mock.callCount(), 0);
    const { result } = await clickChoice(host, "launcher:spec-viewer", primaryClick, ".badge");
    assert.equal(result.status, "success");
    assert.equal(newWindow.mock.callCount(), 1);
    assert.equal(dispatch.mock.calls.at(0).arguments[0], list.getElement());
    assert.equal(dispatch.mock.calls.at(0).arguments[1], "launcher:open-in-new-window");
    assert.equal(host.isDestroyed(), true);
    const cancelledHost = await show();
    const destroyedRow = choiceRow(cancelledHost.getModel(), "launcher:spec-viewer");
    cancelledHost.cancel();
    await cancelledHost.destroy();
    assert.equal(cancelledHost.isDestroyed(), true);
    const callCount = dispatch.mock.callCount();
    const destroyedClick = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      altKey: true,
    });
    destroyedRow.querySelector(".badge").dispatchEvent(destroyedClick);
    await flushMicrotasks();

    assert.equal(destroyedClick.defaultPrevented, false);
    assert.equal(dispatch.mock.callCount(), callCount);
    assert.equal(detachedWindow.mock.callCount(), 0);
  });

  it("replaces the current project with the selected file's parent before opening its viewer", async (t) => {
    const { viewer, open } = registerViewer(t);
    lumine.project.setPaths([folder]);
    const host = await show();
    const result = await host.getModel().runAction("launcher:switch-project-and-open");

    assert.equal(result.status, "success");
    assert.deepEqual(lumine.project.getPaths(), [scratch]);
    assert.notEqual(lumine.workspace.paneForItem(viewer), undefined);
    assert.equal(open.mock.calls.at(-1).arguments[1].opener, "launcher:spec-viewer");
    assert.equal(newWindow.mock.callCount(), 0);
    assert.equal(detachedWindow.mock.callCount(), 0);
  });

  for (const [id, method] of [
    ["open-external", "openExternal"],
    ["open-external:show", "showInFolder"],
  ]) {
    it(`offers only current opening for ${id} and never creates a window`, async (t) => {
      const action = t.mock.method(external, method, async () => "");
      const host = await show();
      const list = host.getModel();
      await list.selectItemById(id);

      assert.deepEqual(actionNames(list), ["launcher:run-action", "select-list:toggle-keep-open"]);
      assert.equal(list.getAvailableActions()[0].name, list.getSelectedItem().label);
      for (const command of [
        "launcher:open-in-new-window",
        "launcher:open-in-detached-window",
        "launcher:switch-project-and-open",
      ]) {
        assert.equal((await list.runAction(command)).status, "unavailable");
      }
      assert.equal(action.mock.callCount(), 0);
      assert.equal(newWindow.mock.callCount(), 0);
      assert.equal(detachedWindow.mock.callCount(), 0);
      assert.equal((await list.runAction("launcher:run-action")).status, "success");
      assert.deepEqual(
        action.mock.calls.map((call) => call.arguments),
        [[file]],
      );
      assert.deepEqual(lumine.workspace.getPaneItems(), []);
    });
  }

  for (const [id, description] of [
    ["open-external", "Open the file or folder with its default application."],
    ["open-external:show", "Select the file or folder in the system file manager."],
  ]) {
    it(`shows the provider's name and description for ${id} in Actions`, async () => {
      const host = await show();
      const list = host.getModel();
      await list.selectItemById(id);
      const { label } = list.getSelectedItem();
      await host.showActions();
      const picker = lumine.workspace
        .getModalPanels()
        .find((panel) => panel.isVisible())
        .getItem();
      assert.equal(picker.getSelectedItem().name, label);
      assert.equal(picker.getSelectedItem().description, description);
      assert.ok(
        picker.getElement().querySelector('[role="option"]').textContent.includes(description),
      );
    });
  }

  it("closes Actions and opens the same file in Text Editor while the system is still responding", async () => {
    const shell = Promise.withResolvers();
    lumine.shell.openPath.mock.mockImplementation(
      ((value) => () => {
        return value;
      })(shell.promise),
    );
    const host = await show();
    await host.getModel().selectItemById("open-external");
    await host.showActions();
    const actions = lumine.workspace
      .getModalPanels()
      .find((panel) => panel.isVisible())
      .getItem();
    const external = actions.confirmSelection();
    try {
      await conditionPromise(
        () => host.isDestroyed() && lumine.shell.openPath.mock.callCount() > 0,
        "Launcher closing after handing off to the system",
      );
      assert.equal((await external).status, "success");
      assert.equal(main.operations.size, 1);

      const next = await show();
      await next.getModel().selectItemById("text-editor");
      const internal = next.getModel().confirmSelection();
      await conditionPromise(
        () => lumine.workspace.getTextEditors().some((editor) => editor.getPath() === file),
        "Text Editor opening before the system replies",
      );
      assert.equal((await internal).status, "success");
      assert.equal(main.operations.size, 1);
    } finally {
      shell.resolve("");
      await external;
      await conditionPromise(() => main.operations.size === 0, "system opening cleanup");
    }
  });

  it("reports a failed system action after the picker closes", async (t) => {
    const shell = Promise.withResolvers();
    lumine.shell.showItemInFolder.mock.mockImplementation(
      ((value) => () => {
        return value;
      })(shell.promise),
    );
    const error = t.mock.method(lumine.notifications, "addError", () => {});
    const host = await show();
    await host.getModel().selectItemById("open-external:show");
    const action = host.getModel().confirmSelection();
    try {
      await conditionPromise(
        () => host.isDestroyed() && lumine.shell.showItemInFolder.mock.callCount() > 0,
        "Launcher closing after requesting a system reveal",
      );
      assert.equal((await action).status, "success");
    } finally {
      shell.reject(new Error("The system could not reveal the file"));
      await conditionPromise(
        () => error.mock.callCount() > 0,
        "system action failure notification",
      );
    }
    assert.deepEqual(
      error.mock.calls.map((call) => call.arguments),
      [
        [
          "Unable to run the system opening action.",
          {
            detail: "The system could not reveal the file",
            dismissable: true,
          },
        ],
      ],
    );
  });

  it("lets an accepted system opening finish after Launcher deactivates", async (t) => {
    const reply = Promise.withResolvers();
    lumine.shell.openPath.mock.mockImplementation(
      ((value) => () => {
        return value;
      })(reply.promise),
    );
    const open = t.mock.method(external, "openExternal");
    const host = await show();
    const list = host.getModel();
    await list.selectItemById("open-external");
    const action = list.confirmSelection();
    try {
      await conditionPromise(
        () => host.isDestroyed() && lumine.shell.openPath.mock.callCount() > 0,
        "External opening handed to the system",
      );
      assert.equal((await action).status, "success");
      assert.deepEqual(
        open.mock.calls.map((call) => call.arguments),
        [[file]],
      );
      const finish = t.mock.fn();
      const opening = open.mock.calls.at(-1).result.then(finish);

      await lumine.packages.deactivatePackage("launcher");
      assert.equal(finish.mock.callCount(), 0);

      reply.resolve("");
      await opening;
      assert.deepEqual(
        finish.mock.calls.map((call) => call.arguments),
        [[""]],
      );
    } finally {
      reply.resolve("");
    }
  });

  it("lists a single searchable Project Root with the default badge", async () => {
    selected = [folder];
    const host = await show();
    const list = host.getModel();
    assert.deepEqual(
      list.getItems().map((item) => [list.getItemId(item), item.label]),
      [
        ["project-folder", "Project Root"],
        ["open-external", "Open Externally"],
        ["open-external:show", "Show in Folder"],
      ],
    );
    assert.equal(list.getSelectedItem().id, "project-folder");
    const root = choiceRow(list, "project-folder");
    assert.equal(root.querySelector(".primary-text").textContent, "Project Root");
    assert.equal(root.querySelector(".badge").textContent, "Default");
    await list.setQuery("root");
    assert.deepEqual(
      list.getFilteredItems().map(({ id }) => id),
      ["project-folder"],
    );
  });

  for (const command of ["launcher:open-in-new-window", "launcher:switch-project-in-this-window"]) {
    it(`runs ${command} through the Project Root Actions menu`, async () => {
      selected = [folder];
      const host = await show();
      assert.equal(await host.showActions(), true);
      const actions = lumine.workspace
        .getModalPanels()
        .find((panel) => panel.isVisible())
        .getItem();

      assert.deepEqual(
        actions.getItems().map((action) => action.command),
        [
          "launcher:open-in-new-window",
          "launcher:switch-project-in-this-window",
          "select-list:toggle-keep-open",
        ],
      );
      const action = actions.getSelectedItem();
      assert.equal(action.name, "Open in New Window");
      assert.equal(action.primary, true);
      assert.deepEqual(action.keystrokes, ["enter"]);
      assert.deepEqual(action.commandKeystrokes, []);
      assert.equal(actions.getItems()[1].name, "Switch Project in This Window");
      assert.deepEqual(actions.getItems()[1].keystrokes, ["alt-enter"]);
      const target = actions.getQueryEditor().getElement();
      const altKey = command === "launcher:switch-project-in-this-window";
      const event = new KeyboardEvent("keydown", { key: "Enter", altKey, cancelable: true });
      assert.equal(
        lumine.keymaps.dispatchKeystroke(altKey ? "alt-enter" : "enter", target, event),
        true,
      );
      await conditionPromise(() => host.isDestroyed());
      if (command === "launcher:open-in-new-window") {
        assert.equal(newWindow.mock.callCount(), 1);
        assert.deepEqual(lumine.project.getPaths(), []);
      } else {
        assert.equal(newWindow.mock.callCount(), 0);
        assert.deepEqual(lumine.project.getPaths(), [folder]);
      }
      assert.equal(detachedWindow.mock.callCount(), 0);
    });
  }

  for (const kind of ["file", "directory"]) {
    it(`offers each ${kind} viewer destination once and opens locally by default`, async (t) => {
      const target = kind === "file" ? file : folder;
      selected = [target];
      const { viewer, open } = registerViewer(t, {
        pathKinds: [kind],
        canOpen: () => true,
        isDefaultEligible: () => false,
      });
      const pane = lumine.workspace.getCenter().getActivePane();
      const host = await show();
      const list = host.getModel();
      await list.selectItemById("launcher:spec-viewer");
      const actions = list
        .getAvailableActions()
        .filter(({ command }) => command.startsWith("launcher:"));
      assert.deepEqual(
        actions.map(({ name }) => name),
        [
          "Open in Current Window",
          "Open in Detached Window",
          "Open in New Window",
          ...(kind === "file" ? ["Switch Project and Open"] : []),
        ],
      );
      assert.deepEqual(
        actions.filter(({ primary }) => primary),
        [actions[0]],
      );
      const result = await confirmWithEnter(host);
      assert.equal(result.status, "success");
      assert.equal(open.mock.callCount(), 1);
      assert.equal(open.mock.calls.at(0).arguments[0], target);
      assert.equal(pane.getActiveItem(), viewer);
      assert.deepEqual(lumine.project.getPaths(), []);
      assert.equal(newWindow.mock.callCount(), 0);
      assert.equal(detachedWindow.mock.callCount(), 0);
    });
  }

  it("keeps the existing project when the folder switch is cancelled", async (t) => {
    lumine.project.setPaths([scratch]);
    selected = [folder];
    const confirmClose = t.mock.method(lumine.workspace, "confirmClose", async () => false);
    const host = await show();
    await host.getModel().runAction("launcher:switch-project-in-this-window");

    assert.equal(confirmClose.mock.callCount(), 1);
    assert.deepEqual(lumine.project.getPaths(), [scratch]);
    assert.equal(newWindow.mock.callCount(), 0);
    assert.equal(detachedWindow.mock.callCount(), 0);
  });

  it("registers picker commands and a resource wrapper at workspace scope", () => {
    const names = lumine.commands
      .findCommands({ target: lumine.workspace.getElement() })
      .map(({ name }) => name)
      .filter((name) => name.startsWith("launcher:"));
    assert.deepEqual(names.sort(), ["launcher:new", "launcher:open", "launcher:open-resource"]);
  });

  it("handles a picker command once with its selected opener without bubbling to the workspace default", async (t) => {
    registerViewer(t);
    const host = await show();
    const list = host.getModel();
    await list.selectItemById("text-editor");
    const execute = t.mock.method(main, "execute", async () => {});
    await lumine.commands.dispatch(
      list.getQueryEditor().getElement(),
      "launcher:open-in-new-window",
    );
    await flushMicrotasks();

    assert.equal(execute.mock.callCount(), 1);
    assert.equal(execute.mock.calls.at(-1).arguments[1].id, "text-editor");
    assert.equal(execute.mock.calls.at(-1).arguments[2], "new-window");
  });

  it("resolves Enter, Ctrl/Cmd+Enter and Alt+Enter on the picker input", async () => {
    const host = await show();
    const input = host.getModel().getQueryEditor().getElement();
    for (const [keystrokes, command] of [
      ["enter", "core:confirm"],
      [process.platform === "darwin" ? "cmd-enter" : "ctrl-enter", "launcher:open-in-new-window"],
      ["alt-enter", "launcher:open-in-detached-window"],
    ]) {
      const matches = lumine.keymaps.findKeyBindings({ target: input, keystrokes });
      assert.equal(matches[0]?.command, command);
    }
    const primary = host
      .getModel()
      .getAvailableActions()
      .filter((action) => action.primary);
    assert.equal(primary.length, 1);
    assert.equal(primary[0].command, "launcher:open-in-current-window");
    assert.ok(primary[0].keystrokes.includes("enter"));
  });

  it("uses the saved item from its center context menu", async (t) => {
    const editor = await lumine.workspace.open(otherFile, { opener: "text-editor" });
    const host = await main.openResource({ target: editor.getElement() });
    const open = t.mock.method(lumine.workspace, "open");
    await host.getModel().runAction("launcher:open-in-current-window");

    assert.equal(open.mock.calls.at(-1).arguments[0], otherFile);
  });

  it("selects a file before showing global Open and preserves the pane captured before the dialog", async (t) => {
    const window = lumine.workspace.getMainWindow();
    const pane = window.getEditorContainer().getActivePane();
    let complete;
    const choose = t.mock.method(
      window,
      "showOpenDialog",
      () => new Promise((resolve) => (complete = resolve)),
    );
    const present = t.mock.method(lumine.workspace, "addSelectList");
    const focused = await lumine.workspace.open(file);
    const pending = main.open({ target: focused.getElement() });
    await conditionPromise(() => Boolean(complete));
    assert.equal(present.mock.callCount(), 0);
    assert.ok(main.pickers.size === 0);
    const another = pane.splitRight();
    another.activate();
    complete({ canceled: false, filePaths: [otherFile] });
    const host = await pending;
    assert.equal(main.pickers.get(window).host, host);
    assert.equal(host.getModel().getSelectedItem().id, "text-editor");
    assert.deepEqual(
      host
        .getModel()
        .getItems()
        .map(({ id }) => id),
      ["text-editor", "open-external", "open-external:show"],
    );
    await host.getModel().runAction("launcher:open-in-current-window");
    assert.deepEqual(
      choose.mock.calls.map((call) => call.arguments),
      [[{ title: "Open", properties: ["openFile"] }]],
    );
    assert.equal(
      pane.getItems().some((item) => item.getPath?.() === otherFile),
      true,
    );
    assert.deepEqual(another.getItems(), []);
  });

  it("creates no Launcher when the initial native file dialog is cancelled", async (t) => {
    const response = {
      canceled: true,
      filePaths: [],
    };
    t.mock.method(lumine.workspace.getMainWindow(), "showOpenDialog", async () => response);
    const present = t.mock.method(lumine.workspace, "addSelectList");

    assert.equal(await main.open({ target: lumine.workspace.getElement() }), undefined);
    assert.equal(present.mock.callCount(), 0);
    assert.ok(main.pickers.size === 0);
    assert.ok(main.requests.size === 0);
  });

  it("opens an explicit selected path in the captured pane and preserves its cursor position", async () => {
    const original = lumine.workspace.getActivePane();
    const another = original.splitRight();
    another.activate();
    const host = await main.open({
      target: lumine.workspace.getElement(),
      detail: { path: file, pane: original, initialLine: 0, initialColumn: 3 },
    });
    await host.getModel().runAction("launcher:open-in-current-window");

    const editor = original.getItems().find((item) => item.getPath?.() === file);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [0, 3]);
    assert.deepEqual(another.getItems(), []);
  });

  it("normalizes an explicit file URL and carries its fragment to the selected viewer", async (t) => {
    const { open } = registerViewer(t);
    const uri = pathToFileURL(file);
    uri.hash = "nameddest=GROUP";
    const host = await main.open({ target: row, detail: { path: uri.href } });
    await host.getModel().runAction("launcher:open-in-current-window");

    assert.equal(open.mock.calls.at(-1).arguments[0], file);
    assert.equal(open.mock.calls.at(-1).arguments[1].uriFragment, "#nameddest=GROUP");
  });

  it("carries explicit viewer positions and fragments when requesting a new window", async () => {
    const host = await main.open({
      target: row,
      detail: { path: file, initialLine: 12, initialColumn: 3, uriFragment: "#nameddest=GROUP" },
    });
    await host.getModel().runAction("launcher:open-in-new-window");

    assert.partialDeepStrictEqual(newWindow.mock.calls.at(-1).arguments[1], {
      opener: "text-editor",
      initialLine: 12,
      initialColumn: 3,
      uriFragment: "#nameddest=GROUP",
    });
  });

  it("validates the first project folder only once when preparing a request", async (t) => {
    const secondFolder = path.join(scratch, "another-project");
    fs.mkdirSync(secondFolder);
    const stat = t.mock.method(fsPromises, "stat");
    const context = await main.resolveContext({
      target: row,
      detail: { project: { paths: [folder, secondFolder] } },
    });
    assert.equal(context.path, folder);
    assert.equal(
      ((item) => item.size ?? item.length ?? Object.keys(item).length)(
        stat.mock.calls.map((call) => call.arguments).filter(([entry]) => entry === folder),
      ),
      1,
    );
    assert.equal(
      ((item) => item.size ?? item.length ?? Object.keys(item).length)(
        stat.mock.calls.map((call) => call.arguments).filter(([entry]) => entry === secondFolder),
      ),
      1,
    );
  });

  it("preserves every project folder and launch mode in a new project window", async (t) => {
    const secondFolder = path.join(scratch, "another-project");
    fs.mkdirSync(secondFolder);
    t.mock.method(lumine.window, "isDevMode", () => true);
    t.mock.method(lumine.window, "isSafeMode", () => true);
    const host = await main.open({
      target: row,
      detail: { project: { paths: [folder, secondFolder], devMode: true, safeMode: true } },
    });
    const list = host.getModel();
    assert.deepEqual(
      list.getItems().map((item) => list.getItemId(item)),
      ["project-folder", "open-external", "open-external:show"],
    );
    assert.equal(list.getSelectedItem().id, "project-folder");
    await list.runAction("launcher:open-in-new-window");

    assert.deepEqual(
      lumine.application.openWindow.mock.calls.map((call) => call.arguments),
      [
        [
          {
            pathsToOpen: [folder, secondFolder],
            devMode: true,
            safeMode: true,
            newWindow: true,
            reuseEmptyWindow: false,
          },
        ],
      ],
    );
    assert.equal(newWindow.mock.callCount(), 0);
    assert.deepEqual(lumine.project.getPaths(), []);
  });

  for (const [mode, isAvailable] of [
    ["devMode", "isDevMode"],
    ["safeMode", "isSafeMode"],
  ]) {
    it(`requires a new window when the current window does not support requested ${mode}`, async (t) => {
      t.mock.method(lumine.window, isAvailable, () => false);
      const target = { target: row, detail: { project: { paths: [folder], [mode]: true } } };
      const host = await main.open(target);
      const list = host.getModel();
      assert.deepEqual(
        list.getItems().map((item) => list.getItemId(item)),
        ["project-folder", "open-external", "open-external:show"],
      );
      assert.ok(!actionNames(list).includes("launcher:switch-project-in-this-window"));
      const context = main.pickers.get(host.window).context;

      await assert.rejects(
        main.execute(context, { id: "project-folder" }, "this-window"),
        (error) =>
          error instanceof Error &&
          error.message === "This project requires a new window for its requested launch modes.",
      );

      assert.equal(lumine.application.openWindow.mock.callCount(), 0);
      assert.equal(newWindow.mock.callCount(), 0);
      assert.deepEqual(lumine.project.getPaths(), []);
    });
  }

  it("restores all project folders in this window and reveals all roots through the system action", async () => {
    const secondFolder = path.join(scratch, "another-project");
    fs.mkdirSync(secondFolder);
    const target = { target: row, detail: { project: { paths: [folder, secondFolder] } } };
    let host = await main.open(target);
    await host.getModel().runAction("launcher:switch-project-in-this-window");

    assert.deepEqual(lumine.project.getPaths(), [folder, secondFolder]);

    host = await main.open(target);
    await host.getModel().selectItemById("open-external:show");
    await host.getModel().runAction("launcher:run-action");

    await conditionPromise(() => main.operations.size === 0, "both project roots revealed");
    assert.deepEqual(
      lumine.shell.showItemInFolder.mock.calls.map((call) => call.arguments),
      [[folder], [secondFolder]],
    );
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
  });

  for (const opener of ["open-external", "open-external:show"]) {
    it(`finishes each project root before dispatching the next ${opener} action`, async (t) => {
      const secondFolder = path.join(scratch, "another-project");
      fs.mkdirSync(secondFolder);
      const context = await main.resolveContext({
        target: row,
        detail: { project: { paths: [folder, secondFolder] } },
      });
      let release, started;
      const first = new Promise((resolve) => (release = resolve));
      const began = new Promise((resolve) => (started = resolve));
      const open = t.mock.method(lumine.workspace, "open", (uri) => {
        if (uri === folder) {
          started();
          return first;
        }
        return Promise.resolve("second result");
      });
      const pending = main.execute(context, { id: opener }, "current");
      await began;
      assert.deepEqual(
        open.mock.calls.map((call) => call.arguments).map(([uri]) => uri),
        [folder],
      );
      release("first result");
      assert.deepEqual(await pending, ["first result", "second result"]);
      assert.deepEqual(
        open.mock.calls.map((call) => call.arguments).map(([uri]) => uri),
        [folder, secondFolder],
      );
    });
  }

  for (const retirement of ["cancellation", "deactivation", "window closure"]) {
    it(`does not dispatch another project root after ${retirement} during the first action`, async (t) => {
      const secondFolder = path.join(scratch, "another-project");
      fs.mkdirSync(secondFolder);
      const context = await main.resolveContext({
        target: row,
        detail: { project: { paths: [folder, secondFolder] } },
      });
      let release, started;
      const first = new Promise((resolve) => (release = resolve));
      const began = new Promise((resolve) => (started = resolve));
      const open = t.mock.method(lumine.workspace, "open", (uri) => {
        if (uri === folder) {
          started();
          return first;
        }
        return Promise.resolve();
      });
      const controller = new AbortController();
      const pending = main
        .execute(context, { id: "open-external:show" }, "current", controller.signal)
        .then(
          (value) => ({ value }),
          (error) => ({ error }),
        );
      await began;
      if (retirement === "cancellation") controller.abort();
      else if (retirement === "deactivation") await lumine.packages.deactivatePackage("launcher");
      else t.mock.method(context.window, "isDestroyed", () => true);
      release();
      const result = await pending;
      if (retirement === "cancellation") assert.equal(result.error?.name, "AbortError");
      else assert.equal(result.value, undefined);
      assert.deepEqual(
        open.mock.calls.map((call) => call.arguments).map(([uri]) => uri),
        [folder],
      );
    });
  }

  it("refuses an incomplete project without partially replacing the current project", async () => {
    const host = await main.open({
      target: row,
      detail: { project: { paths: [folder, path.join(scratch, "missing")] } },
    });

    assert.equal(host, undefined);
    assert.deepEqual(lumine.project.getPaths(), []);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
  });

  it("resolves Alt-Enter on the tree view to the shared chooser", () => {
    const bindings = lumine.keymaps.findKeyBindings({ target: row, keystrokes: "alt-enter" });
    assert.equal(bindings[0]?.command, "launcher:open-resource");
  });

  it("keeps the chooser alive when a suspended action menu reports an opener failure", async (t) => {
    const { open } = registerViewer(t);
    open.mock.mockImplementation(
      ((value) => () => {
        return Promise.reject(value);
      })(new Error("The viewer failed to open")),
    );
    const host = await show();
    await host.showActions();
    const actions = lumine.workspace
      .getModalPanels()
      .find((panel) => panel.isVisible())
      .getItem();
    await actions.selectItemById("launcher:open-in-current-window");
    await assert.rejects(
      actions.confirmSelection(),
      (error) => error instanceof Error && error.message === "The viewer failed to open",
    );
    await flushMicrotasks();

    assert.equal(host.isDestroyed(), false);
    assert.equal(host.getModel().getSelectedItem().id, "launcher:spec-viewer");
    assert.deepEqual(lumine.workspace.getPaneItems(), []);
  });

  it("warns for unsaved items or a multiple tree selection while an absent surface stays silent", async (t) => {
    const warning = t.mock.method(lumine.notifications, "addWarning", () => {});
    const catalog = t.mock.method(lumine.workspace, "getAvailablePathOpeners");
    selected = [];
    await show();
    assert.equal(warning.mock.callCount(), 0);
    selected = [file, otherFile];
    await show();
    assert.equal(warning.mock.callCount(), 1);
    const editor = await lumine.workspace.open();
    await main.openResource({ target: editor.getElement() });
    assert.equal(warning.mock.callCount(), 2);
    assert.equal(catalog.mock.callCount(), 0);
  });

  it("removes only the retired tree selection provider edge", async (t) => {
    const first = main.consumeTreeViewSelection({ selectedPaths: () => [file] });
    const second = main.consumeTreeViewSelection({ selectedPaths: () => [otherFile] });
    leases.add(first, second);
    first.dispose();
    const host = await show();
    const open = t.mock.method(lumine.workspace, "open");
    await host.getModel().runAction("launcher:open-in-current-window");

    assert.equal(open.mock.calls.at(-1).arguments[0], otherFile);
  });

  it("does not let an old provider lease retire the new package generation's selection", async (t) => {
    const oldLease = main.consumeTreeViewSelection({ selectedPaths: () => [file] });
    leases.add(oldLease);
    await lumine.packages.deactivatePackage("launcher");
    main = (await lumine.packages.activatePackage("launcher")).mainModule;
    leases.add(main.consumeTreeViewSelection({ selectedPaths: () => [otherFile] }));
    oldLease.dispose();
    const host = await show();
    const open = t.mock.method(lumine.workspace, "open");
    await host.getModel().runAction("launcher:open-in-current-window");

    assert.equal(open.mock.calls.at(-1).arguments[0], otherFile);
  });

  it("disposes the native picker on a second toggle and on package deactivation", async () => {
    const first = await show();
    await show();
    assert.equal(first.isDestroyed(), true);
    const second = await show();
    await lumine.packages.deactivatePackage("launcher");

    assert.equal(second.isDestroyed(), true);
    assert.equal(second.getModel().isDestroyed(), true);
    assert.ok(
      !lumine.commands
        .findCommands({ target: lumine.workspace.getElement() })
        .map(({ name }) => name)
        .includes("launcher:open"),
    );
  });

  it("does not recreate a picker when path lookup completes after package deactivation", async (t) => {
    let release;
    const pendingResult = new Promise((resolve) => (release = resolve));
    t.mock.method(fsPromises, "stat", () => pendingResult);
    const addSelectList = t.mock.method(lumine.workspace, "addSelectList");
    const pending = show();
    await flushMicrotasks();
    await lumine.packages.deactivatePackage("launcher");
    release({ isFile: () => true, isDirectory: () => false });
    await pending;

    assert.equal(addSelectList.mock.callCount(), 0);
  });

  it("cancels a pending path lookup on a second toggle without creating a late picker", async (t) => {
    let release;
    const pendingResult = new Promise((resolve) => (release = resolve));
    const lookup = t.mock.method(fsPromises, "stat", () => pendingResult);
    const addSelectList = t.mock.method(lumine.workspace, "addSelectList");
    const pending = show();
    await flushMicrotasks();
    await show();
    release({ isFile: () => true, isDirectory: () => false });
    await pending;

    assert.equal(lookup.mock.callCount(), 1);
    assert.equal(addSelectList.mock.callCount(), 0);
    assert.ok(main.requests.size === 0);
  });

  it("does not replace a newer picker with the cancelled earlier path lookup", async (t) => {
    const lookups = [];
    t.mock.method(fsPromises, "stat", () => new Promise((resolve) => lookups.push(resolve)));
    const first = show();
    await flushMicrotasks();
    await show();
    selected = [otherFile];
    const second = show();
    await flushMicrotasks();
    lookups[1]({ isFile: () => true, isDirectory: () => false });
    const host = await second;
    lookups[0]({ isFile: () => true, isDirectory: () => false });
    assert.equal(await first, undefined);
    const open = t.mock.method(lumine.workspace, "open");
    await host.getModel().runAction("launcher:open-in-current-window");

    assert.equal(open.mock.calls.at(-1).arguments[0], otherFile);
    assert.ok(main.requests.size === 0);
  });

  it("cleans up a failed opener discovery and allows a later toggle", async (t) => {
    const catalog = t.mock.method(lumine.workspace, "getAvailablePathOpeners", () => {
      throw new Error("Discovery failed");
    });
    const error = t.mock.method(lumine.notifications, "addError", () => {});
    await show();

    assert.deepEqual(
      error.mock.calls.map((call) => call.arguments),
      [
        [
          "Unable to show Launcher.",
          {
            detail: "Discovery failed",
            dismissable: true,
          },
        ],
      ],
    );
    assert.ok(main.requests.size === 0);
    assert.ok(main.pickers.size === 0);
    catalog.mock.restore();
    const host = await show();
    assert.equal(host.isVisible(), true);
  });

  for (const retirement of ["cancellation", "deactivation"]) {
    it(`discards a late viewer after picker ${retirement}`, async (t) => {
      let release, started;
      const constructing = new Promise((resolve) => (release = resolve));
      const began = new Promise((resolve) => (started = resolve));
      const { viewer } = registerViewer(t, {
        open: (_uri, options) => {
          started(options);
          return constructing;
        },
      });
      const open = t.mock.method(lumine.workspace, "open");
      const host = await show();
      const action = host.getModel().runAction("launcher:open-in-current-window");
      const options = await began;
      if (retirement === "deactivation") await lumine.packages.deactivatePackage("launcher");
      else host.cancel();
      const result = await action;

      assert.equal(result.status, "aborted");
      assert.equal(options.signal.aborted, true);
      release(viewer);
      await open.mock.calls.at(-1).result;
      await flushMicrotasks();
      assert.equal(lumine.workspace.paneForItem(viewer), undefined);
      assert.equal(viewer.destroy.mock.callCount(), 1);
      assert.equal(host.isDestroyed(), true);
    });
  }

  it("cancels a delayed selected viewer when Switch Project and Open keeps the current project", async (t) => {
    lumine.project.setPaths([scratch]);
    const setState = t.mock.method(lumine.project, "setState", async () => false);
    let release, started;
    const constructing = new Promise((resolve) => (release = resolve));
    const began = new Promise((resolve) => (started = resolve));
    const { viewer } = registerViewer(t, {
      isDefaultEligible: () => false,
      open: (_uri, options) => {
        started(options);
        return constructing;
      },
    });
    const open = t.mock.method(lumine.workspace, "open");
    const host = await show();
    await host.getModel().selectItemById("launcher:spec-viewer");
    const action = host.getModel().runAction("launcher:switch-project-and-open");
    const options = await began;
    host.cancel();
    const result = await action;

    assert.equal(result.status, "aborted");
    assert.deepEqual(
      setState.mock.calls.map((call) => call.arguments),
      [[[scratch]]],
    );
    assert.equal(open.mock.calls.at(-1).arguments[1].signal, result.signal);
    assert.equal(options.signal.aborted, true);
    release(viewer);
    await open.mock.calls.at(-1).result;
    await flushMicrotasks();
    assert.equal(lumine.workspace.paneForItem(viewer), undefined);
    assert.equal(viewer.destroy.mock.callCount(), 1);
    assert.equal(host.isDestroyed(), true);
  });

  it("does not focus a detached window after cancellation while its show request is pending", async (t) => {
    registerViewer(t);
    const { window } = hiddenEditorWindow(t);
    let release;
    window.show.mock.mockImplementation(
      (
        (values) => () =>
          values.shift()
      )([new Promise((resolve) => (release = resolve)), Promise.resolve()]),
    );
    const execute = t.mock.method(main, "execute");
    const host = await show();
    const action = host.getModel().runAction("launcher:open-in-detached-window");
    await conditionPromise(() => window.show.mock.callCount() === 1);
    host.cancel();

    assert.equal((await action).status, "aborted");
    release();
    await assert.rejects(
      execute.mock.calls.at(-1).result,
      (error) => error instanceof Error && error.message === "Opening was cancelled.",
    );
    assert.equal(window.show.mock.callCount(), 1);
    assert.equal(window.focus.mock.callCount(), 0);
    assert.equal(host.isDestroyed(), true);
  });

  it("closes an empty detached window when cancellation overtakes its construction", async (t) => {
    const { window, pane } = hiddenEditorWindow(t);
    let release;
    const pendingResult = new Promise((resolve) => (release = resolve));
    detachedWindow.mock.mockImplementation(() => pendingResult);
    const host = await show();
    const list = host.getModel();
    const open = t.mock.method(lumine.workspace, "open");
    const action = list.runAction("launcher:open-in-detached-window");
    await conditionPromise(() => detachedWindow.mock.callCount() === 1);
    host.cancel();
    assert.equal((await action).status, "aborted");
    release(window);
    await flushMicrotasks();

    assert.equal(window.destroy.mock.callCount(), 1);
    assert.equal(window.show.mock.callCount(), 0);
    assert.equal(window.focus.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(pane.isDestroyed(), true);
  });

  it("rechecks an opener's availability before constructing a detached window", async (t) => {
    let available = true;
    registerViewer(t, { canOpen: () => available });
    const host = await show();
    available = false;
    await assert.rejects(
      host.getModel().runAction("launcher:open-in-detached-window"),
      (error) =>
        error instanceof Error && error.message === "The selected opener is no longer available.",
    );
    assert.equal(detachedWindow.mock.callCount(), 0);
    assert.equal(newWindow.mock.callCount(), 0);
  });

  describe("request-scoped opener overrides", () => {
    let service;

    beforeEach(() => {
      leases.add(
        lumine.packages.serviceHub.consume("launcher", "1.0.0", (value) => {
          service = value;
          return new Disposable(() => {
            if (service === value) service = null;
          });
        }),
      );
      assert.notEqual(service, undefined);
    });

    const viewerId = "launcher:spec-viewer";
    const openerActionNames = (list) =>
      actionNames(list).filter((command) => command.startsWith("launcher:"));
    const overrideFor = (open, destinations = ["current"]) => ({
      id: viewerId,
      destinations,
      open,
    });
    const openWith = (openerOverrides, options = {}) =>
      service.open({ path: file, openerOverrides, ...options });

    it("uses the public opener's row and default while opening through the request callback", async (t) => {
      const canOpen = t.mock.fn(() => true);
      const { viewer, open } = registerViewer(t, { canOpen });
      const pane = lumine.workspace.getActivePane();
      const other = pane.splitRight({ activate: false });
      const override = t.mock.fn((uri, options) => lumine.workspace.open(viewer, options));
      lumine.config.set("core.allowPendingPaneItems", true);
      lumine.config.set("core.reuseOpenFilesAcrossPanes", true);
      const host = await openWith([overrideFor(override)], {
        pane,
        initialLine: 4,
        initialColumn: 2,
        uriFragment: "#section=example",
      });
      const list = host.getModel();
      const choice = list.getSelectedItem();
      assert.equal(choice.id, viewerId);
      assert.equal(choice.label, "Document Viewer");
      assert.equal(choice.isDefault, true);
      assert.equal(choiceRow(list, viewerId).querySelector(".badge").textContent, "Default");
      assert.deepEqual(openerActionNames(list), ["launcher:open-in-current-window"]);
      other.activate();

      const result = await list.runAction("launcher:open-in-current-window");

      assert.equal(result.status, "success");
      assert.deepEqual(
        override.mock.calls.map((call) => call.arguments),
        [
          [
            file,
            {
              opener: viewerId,
              pathKind: "file",
              pane,
              pending: true,
              searchAllPanes: true,
              initialLine: 4,
              initialColumn: 2,
              uriFragment: "#section=example",
              signal: result.signal,
            },
          ],
        ],
      );
      assert.equal(pane.getActiveItem(), viewer);
      assert.equal(pane.getPendingItem(), viewer);
      assert.deepEqual(other.getItems(), []);
      for (const [, options] of canOpen.mock.calls.map((call) => call.arguments)) {
        assert.equal(options.openerOverrides, undefined);
        assert.equal(options.openerOverride, undefined);
      }
      assert.equal(open.mock.callCount(), 0);
      assert.equal(host.isDestroyed(), true);
    });

    it("leaves another selected opener and later ordinary requests unchanged", async (t) => {
      const { open, viewer } = registerViewer(t);
      const override = t.mock.fn(async () => null);
      let host = await openWith([overrideFor(override)]);
      await host.getModel().selectItemById("text-editor");
      await host.getModel().runAction("launcher:open-in-current-window");
      assert.equal(
        lumine.workspace.getPaneItems().some((item) => item.getPath?.() === file),
        true,
      );
      assert.equal(override.mock.callCount(), 0);
      assert.equal(open.mock.callCount(), 0);

      host = await service.open({ path: file });
      await host.getModel().selectItemById(viewerId);
      await host.getModel().runAction("launcher:open-in-current-window");

      assert.equal(open.mock.callCount(), 1);
      assert.notEqual(lumine.workspace.paneForItem(viewer), undefined);
      assert.equal(override.mock.callCount(), 0);
    });

    it("captures the callback and destination list before asynchronous path resolution", async (t) => {
      registerViewer(t);
      const stat = await fsPromises.stat(file);
      let release;
      const pendingResult = new Promise((resolve) => (release = resolve));
      t.mock.method(fsPromises, "stat", () => pendingResult);
      const override = t.mock.fn(async () => null);
      const replacement = t.mock.fn(async () => null);
      const descriptor = overrideFor(override);
      const descriptors = [descriptor];
      const pending = openWith(descriptors);
      descriptor.open = replacement;
      descriptor.id = "text-editor";
      descriptor.destinations[0] = "detached-window";
      descriptors.length = 0;
      release(stat);
      const host = await pending;

      assert.deepEqual(openerActionNames(host.getModel()), ["launcher:open-in-current-window"]);
      await host.getModel().runAction("launcher:open-in-current-window");

      assert.equal(override.mock.callCount(), 1);
      assert.equal(replacement.mock.callCount(), 0);
    });

    it("does not offer or fall through to an independent process for an overridden opener", async (t) => {
      const { open } = registerViewer(t);
      const override = t.mock.fn(async () => null);
      const host = await openWith([
        overrideFor(override, ["current", "detached-window", "this-window"]),
      ]);
      const list = host.getModel();
      assert.deepEqual(openerActionNames(list), [
        "launcher:open-in-current-window",
        "launcher:open-in-detached-window",
        "launcher:switch-project-and-open",
      ]);
      const context = main.pickers.get(host.window).context;
      const workspaceOpen = t.mock.method(lumine.workspace, "open");

      await assert.rejects(
        main.execute(context, list.getSelectedItem(), "new-window"),
        (error) =>
          error instanceof Error &&
          error.message === "Document Viewer cannot use this window destination.",
      );

      assert.equal(newWindow.mock.callCount(), 0);
      assert.equal(workspaceOpen.mock.callCount(), 0);
      assert.equal(override.mock.callCount(), 0);
      assert.equal(open.mock.callCount(), 0);
    });

    it("intersects callback destinations with the public opener's actual capabilities", async (t) => {
      registerViewer(t, { destinations: ["current"] });
      const override = t.mock.fn(async () => null);
      const host = await openWith([
        overrideFor(override, ["current", "detached-window", "this-window"]),
      ]);

      assert.deepEqual(openerActionNames(host.getModel()), ["launcher:open-in-current-window"]);
      await host.getModel().runAction("launcher:open-in-current-window");
      assert.equal(override.mock.callCount(), 1);
      assert.equal(detachedWindow.mock.callCount(), 0);
    });

    it("cannot introduce a new opener row when the request names no available public opener", async (t) => {
      const override = t.mock.fn(async () => null);
      const host = await openWith([
        { id: "launcher:unregistered", destinations: ["current"], open: override },
      ]);

      assert.equal(
        host
          .getModel()
          .getItems()
          .some(({ id }) => id === "launcher:unregistered"),
        false,
      );
      await host.getModel().runAction("launcher:open-in-current-window");
      assert.equal(override.mock.callCount(), 0);
      assert.equal(lumine.workspace.getActiveTextEditor().getPath(), file);
    });

    it("preserves unrelated edits when an override declines a detached opening", async (t) => {
      registerViewer(t);
      const { window, pane } = hiddenEditorWindow(t);
      const draft = lumine.workspace.buildTextEditor();
      const override = async () => {
        pane.activateItem(draft);
        draft.setText("unrelated draft");
        return null;
      };
      const host = await openWith([overrideFor(override, ["detached-window"])]);
      try {
        await host.getModel().runAction("launcher:open-in-detached-window");
        assert.equal(window.destroy.mock.callCount(), 0);
        assert.equal(window.show.mock.callCount(), 1);
        assert.equal(window.focus.mock.callCount(), 0);
        assert.equal(pane.hasItem(draft), true);
        assert.equal(draft.getText(), "unrelated draft");
      } finally {
        draft.destroy();
      }
    });

    it("does not focus a window whose target changed while being shown", async (t) => {
      const { viewer } = registerViewer(t);
      const { window, pane } = hiddenEditorWindow(t);
      const draft = lumine.workspace.buildTextEditor();
      window.show.mock.mockImplementation(async () => pane.activateItem(draft));
      const host = await openWith([
        overrideFor((_uri, options) => lumine.workspace.open(viewer, options), ["detached-window"]),
      ]);
      await host.getModel().runAction("launcher:open-in-detached-window");
      assert.equal(pane.getActiveItem(), draft);
      assert.equal(window.show.mock.callCount(), 1);
      assert.equal(window.focus.mock.callCount(), 0);
      assert.equal(window.destroy.mock.callCount(), 0);
    });

    it("opens an overridden viewer in the chosen detached pane before presenting its window", async (t) => {
      const { viewer, open } = registerViewer(t);
      const source = lumine.workspace.getActivePane();
      const { window, pane } = hiddenEditorWindow(t);
      const override = t.mock.fn((uri, options) => {
        assert.ok(window.show.mock.callCount() === 0);
        return lumine.workspace.open(viewer, options);
      });
      const host = await openWith([overrideFor(override, ["detached-window"])], { pane: source });
      assert.deepEqual(openerActionNames(host.getModel()), ["launcher:open-in-detached-window"]);

      const result = await confirmWithEnter(host);
      assert.equal(result.command, "launcher:open-in-detached-window");

      assert.deepEqual(
        override.mock.calls.map((call) => call.arguments),
        [
          [
            file,
            {
              opener: viewerId,
              pathKind: "file",
              destination: "detached-window",
              pane,
              signal: result.signal,
            },
          ],
        ],
      );
      assert.equal(pane.getActiveItem(), viewer);
      assert.deepEqual(source.getItems(), []);
      assert.equal(window.show.mock.callCount(), 1);
      assert.equal(window.focus.mock.callCount(), 1);
      assert.equal(open.mock.callCount(), 0);
    });

    it("releases a real hidden window when a canceled override never answers", async (t) => {
      const { open } = registerViewer(t);
      detachedWindow.mock.restore();
      lumine.workspace.releaseEditorWindow.mock.restore();
      const pending = Promise.withResolvers();
      const began = Promise.withResolvers();
      const override = t.mock.fn((_uri, options) => {
        began.resolve(options);
        return pending.promise;
      });
      const host = await openWith([overrideFor(override, ["detached-window"])]);
      const execute = t.mock.method(main, "execute");
      const action = host.getModel().runAction("launcher:open-in-detached-window");
      const { pane, signal } = await began.promise;
      const window = pane.getContainer().getWindow();
      const execution = execute.mock.calls.at(-1).result;
      const settled = execution.catch((error) => error);

      try {
        assert.ok(lumine.workspace.getWindows().includes(window));
        host.cancel();
        assert.equal((await action).status, "aborted");
        assert.equal(signal.aborted, true);
        await conditionPromise(
          () => window.isDestroyed(),
          "the canceled override's hidden window to close",
          1500,
        );
        assert.ok(!lumine.workspace.getWindows().includes(window));
        assert.equal((await settled).name, "AbortError");
        assert.equal(open.mock.callCount(), 0);

        pending.reject(new Error("Late override failure"));
        await timeoutPromise(0);
        assert.ok(!lumine.workspace.getWindows().includes(window));
      } finally {
        host.cancel();
        pending.resolve();
        await settled;
        if (!window.isDestroyed()) await lumine.workspace.releaseEditorWindow(window);
      }
    });

    it("uses the main destination pane after switching this window's project", async (t) => {
      const { viewer, open } = registerViewer(t);
      lumine.project.setPaths([scratch]);
      const setState = t.mock.method(lumine.project, "setState", async () => false);
      const pane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
      const override = t.mock.fn((uri, options) => lumine.workspace.open(viewer, options));
      const host = await openWith([overrideFor(override, ["this-window"])]);

      assert.deepEqual(openerActionNames(host.getModel()), ["launcher:switch-project-and-open"]);
      const result = await confirmWithEnter(host);
      assert.equal(result.command, "launcher:switch-project-and-open");

      assert.deepEqual(
        setState.mock.calls.map((call) => call.arguments),
        [[[scratch]]],
      );
      assert.deepEqual(
        override.mock.calls.map((call) => call.arguments),
        [
          [
            file,
            {
              opener: viewerId,
              pathKind: "file",
              pane,
              signal: result.signal,
            },
          ],
        ],
      );
      assert.equal(pane.getActiveItem(), viewer);
      assert.equal(open.mock.callCount(), 0);
    });

    it("keeps a failed callback's picker available and never retries the workspace opener", async (t) => {
      const { open } = registerViewer(t);
      const override = t.mock.fn(
        ((value) => () => {
          return Promise.reject(value);
        })(new Error("Viewer failed")),
      );
      const host = await openWith([overrideFor(override)]);
      const workspaceOpen = t.mock.method(lumine.workspace, "open");

      await assert.rejects(
        host.getModel().runAction("launcher:open-in-current-window"),
        (error) => error instanceof Error && error.message === "Viewer failed",
      );

      assert.equal(host.isDestroyed(), false);
      assert.equal(workspaceOpen.mock.callCount(), 0);
      assert.equal(open.mock.callCount(), 0);
      assert.deepEqual(lumine.workspace.getPaneItems(), []);
    });

    for (const value of [null, undefined]) {
      it(`does not fall back to the public opener when an override returns ${value}`, async (t) => {
        const { open } = registerViewer(t);
        const override = t.mock.fn(
          ((value) => () => {
            return Promise.resolve(value);
          })(value),
        );
        const host = await openWith([overrideFor(override)]);
        const workspaceOpen = t.mock.method(lumine.workspace, "open");

        await host.getModel().runAction("launcher:open-in-current-window");

        assert.equal(override.mock.callCount(), 1);
        assert.equal(workspaceOpen.mock.callCount(), 0);
        assert.equal(open.mock.callCount(), 0);
      });
    }

    it("rejects an overridden opener that disappears before the selected action", async (t) => {
      const { lease, open } = registerViewer(t);
      const override = t.mock.fn(async () => null);
      const host = await openWith([overrideFor(override)]);
      lease.dispose();

      await assert.rejects(
        host.getModel().runAction("launcher:open-in-current-window"),
        (error) =>
          error instanceof Error && error.message === "The selected opener is no longer available.",
      );

      assert.equal(override.mock.callCount(), 0);
      assert.equal(open.mock.callCount(), 0);
      assert.equal(host.isDestroyed(), false);
    });

    for (const retirement of ["cancellation", "deactivation"]) {
      it(`passes the action's cancellation to an unfinished callback on ${retirement}`, async (t) => {
        const { open } = registerViewer(t);
        let release, started;
        const pending = new Promise((resolve) => (release = resolve));
        const began = new Promise((resolve) => (started = resolve));
        const override = t.mock.fn((uri, options) => {
          started(options);
          return pending;
        });
        const host = await openWith([overrideFor(override)]);
        const execute = t.mock.method(main, "execute");
        const action = host.getModel().runAction("launcher:open-in-current-window");
        const options = await began;
        if (retirement === "deactivation") await lumine.packages.deactivatePackage("launcher");
        else host.cancel();
        const result = await action;

        assert.equal(result.status, "aborted");
        assert.equal(options.signal, result.signal);
        assert.equal(options.signal.aborted, true);
        release(null);
        await assert.rejects(
          execute.mock.calls.at(-1).result,
          (error) => error instanceof Error && error.message === "Opening was cancelled.",
        );
        assert.equal(open.mock.callCount(), 0);
        assert.deepEqual(lumine.workspace.getPaneItems(), []);
        assert.equal(host.isDestroyed(), true);
      });
    }

    it("rechecks public provider retirement after awaiting a detached window", async (t) => {
      const { lease } = registerViewer(t);
      const source = lumine.workspace.getActivePane();
      const { window, pane } = hiddenEditorWindow(t);
      let release;
      const pendingResult = new Promise((resolve) => (release = resolve));
      detachedWindow.mock.mockImplementation(() => pendingResult);
      const override = t.mock.fn(async () => null);
      const host = await openWith([overrideFor(override, ["detached-window"])], { pane: source });
      const action = host.getModel().runAction("launcher:open-in-detached-window");
      await conditionPromise(() => detachedWindow.mock.callCount() === 1);
      lease.dispose();
      release(window);

      await assert.rejects(
        action,
        (error) =>
          error instanceof Error && error.message === "The selected opener is no longer available.",
      );
      assert.equal(override.mock.callCount(), 0);
      assert.equal(window.destroy.mock.callCount(), 1);
      assert.equal(window.show.mock.callCount(), 0);
      assert.equal(pane.isDestroyed(), true);
      assert.equal(source.isDestroyed(), false);
      assert.equal(host.isDestroyed(), false);
    });

    it("rejects malformed override requests before selecting or opening a resource", async (t) => {
      const open = t.mock.fn();
      const valid = overrideFor(open);
      const malformed = [
        null,
        {},
        [null],
        Array(1),
        [{ ...valid, id: "" }],
        [valid, valid],
        [{ ...valid, destinations: [] }],
        [{ ...valid, destinations: Array(1) }],
        [{ ...valid, destinations: ["current", "current"] }],
        [{ ...valid, destinations: ["new-window"] }],
        [{ ...valid, open: false }],
      ];
      const notification = t.mock.method(lumine.notifications, "addError", () => {});
      const native = t.mock.method(lumine.workspace.getMainWindow(), "showOpenDialog", () => {});
      for (const descriptors of malformed) {
        assert.equal(await openWith(descriptors), undefined);
      }
      assert.equal(await service.open({ openerOverrides: [valid] }), undefined);
      assert.equal(await openWith([valid], { project: { paths: [folder] } }), undefined);
      assert.equal(notification.mock.callCount(), malformed.length + 2);
      assert.equal(native.mock.callCount(), 0);
      assert.equal(open.mock.callCount(), 0);
      assert.ok(main.requests.size === 0);
      assert.ok(main.pickers.size === 0);
    });

    it("rejects a directory override without offering directory actions", async (t) => {
      const override = t.mock.fn(async () => null);
      const notification = t.mock.method(lumine.notifications, "addWarning", () => {});

      assert.equal(await openWith([overrideFor(override)], { path: folder }), undefined);

      assert.deepEqual(
        notification.mock.calls.map((call) => call.arguments),
        [["Opener overrides require an explicit file path."]],
      );
      assert.equal(override.mock.callCount(), 0);
      assert.ok(main.requests.size === 0);
      assert.ok(main.pickers.size === 0);
    });
  });
});
