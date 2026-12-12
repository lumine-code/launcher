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

  beforeEach(async () => {
    jasmine.useRealClock();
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
    jasmine.attachToDOM(lumine.workspace.getElement());
    newWindow = spyOn(lumine.workspace, "openPathInNewWindow").and.resolveTo();
    detachedWindow = spyOn(lumine.workspace, "openEditorWindow").and.rejectWith(
      new Error("A test must provide a hidden window model before opening it"),
    );
    spyOn(lumine.workspace, "releaseEditorWindow").and.callFake((window) => window.destroy());
    spyOn(lumine.shell, "openPath").and.resolveTo("");
    spyOn(lumine.shell, "showItemInFolder").and.resolveTo();
    spyOn(lumine.application, "openWindow").and.resolveTo();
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

  function registerViewer(options = {}) {
    const viewer = document.createElement("div");
    viewer.getURI = () => file;
    viewer.getPath = () => file;
    viewer.getTitle = () => "Document Viewer";
    viewer.destroy = jasmine.createSpy("destroy viewer").and.callFake(() => viewer.remove());
    const open = jasmine.createSpy("open viewer").and.returnValue(viewer);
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

  function hiddenEditorWindow() {
    const pane = lumine.workspace.getActivePane().splitRight();
    let destroyed = false;
    const window = {
      getEditorContainer: () => ({
        getActivePane: () => pane,
        hasPaneItems: () => pane.itemAtIndex(0) !== undefined,
        getPanes: () => [pane],
      }),
      isDestroyed: () => destroyed,
      show: jasmine.createSpy("show hidden window").and.resolveTo(),
      focus: jasmine.createSpy("focus hidden window"),
      destroy: jasmine.createSpy("destroy hidden window").and.callFake(() => {
        destroyed = true;
        pane.destroy();
      }),
    };
    detachedWindow.and.resolveTo(window);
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
    expect(binding.command).toBe("core:confirm");
    let complete;
    const finished = new Promise((resolve) => (complete = resolve));
    const subscription = list.onDidFinishAction(complete);
    lumine.commands.dispatch(input, binding.command);
    const result = await finished;
    subscription.dispose();
    await flushMicrotasks();
    return result;
  }

  it("puts the actual default first and marks only that row", async () => {
    registerViewer();
    const host = await show();
    const list = host.getModel();

    expect(list.getItems().map(({ id }) => id)).toEqual([
      "launcher:spec-viewer",
      "open-external",
      "open-external:show",
      "text-editor",
    ]);
    expect(list.getSelectedItem().id).toBe("launcher:spec-viewer");
    const rows = list.getElement().querySelectorAll('[role="option"]');
    expect(rows[0].textContent).toContain("Document Viewer");
    expect(rows[0].querySelector(".badge").textContent).toBe("Default");
    expect(list.getElement().querySelectorAll(".badge").length).toBe(1);
    expect(host.window).toBe(lumine.workspace.getWindowForElement(tree));
  });

  it("marks Open Externally as default when automatic external opening is enabled", async () => {
    lumine.config.set("open-external.flag", true);
    const host = await show();
    const list = host.getModel();

    expect(list.getSelectedItem().id).toBe("open-external");
    expect(list.getItems()[0]).toEqual({
      id: "open-external",
      label: "Open Externally",
      description: "Open the file or folder with its default application.",
      isDefault: true,
      destinations: ["current"],
      sideEffect: true,
    });
    expect(list.getElement().querySelector('[role="option"] .badge').textContent).toBe("Default");
    expect(lumine.shell.openPath).not.toHaveBeenCalled();
  });

  it("opens the captured file and selected opener in its original pane", async () => {
    registerViewer();
    const originalPane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
    const host = await show();
    const list = host.getModel();
    selected = [otherFile];
    const otherPane = originalPane.splitRight();
    otherPane.activate();
    await list.selectItemById("text-editor");
    const result = await list.runAction("launcher:open-in-current-window");

    expect(result.status).toBe("success");
    const editor = originalPane.getItems().find((item) => item.getPath?.() === file);
    expect(editor?.getText()).toBe("first document\n");
    expect(otherPane.getItems()).toEqual([]);
    expect(host.isDestroyed()).toBe(true);
    expect(newWindow).not.toHaveBeenCalled();
    expect(detachedWindow).not.toHaveBeenCalled();
  });

  for (const allowPending of [true, false]) {
    it(`respects pending configuration ${allowPending} for default opening`, async () => {
      lumine.config.set("core.allowPendingPaneItems", allowPending);
      const host = await show();
      await host.getModel().runAction("launcher:open-in-current-window");
      const pane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
      const editor = pane.getItems().find((item) => item.getPath?.() === file);

      expect(editor).toBeDefined();
      expect(pane.getPendingItem() === editor).toBe(allowPending);
      expect(lumine.config.get("core.allowPendingPaneItems")).toBe(allowPending);
    });
  }

  it("opens the selected viewer in an independent project window", async () => {
    const { open } = registerViewer({ isDefaultEligible: () => false });
    const host = await show();
    expect(host.getModel().getSelectedItem().id).toBe("text-editor");
    await host.getModel().selectItemById("launcher:spec-viewer");
    const result = await host.getModel().runAction("launcher:open-in-new-window");

    expect(result.status).toBe("success");
    expect(newWindow).toHaveBeenCalledOnceWith(file, {
      opener: "launcher:spec-viewer",
      pathKind: "file",
      signal: result.signal,
    });
    expect(open).not.toHaveBeenCalled();
    expect(detachedWindow).not.toHaveBeenCalled();
    expect(host.isDestroyed()).toBe(true);
  });

  it("opens the selected viewer before showing and focusing a detached window", async () => {
    const { viewer, open } = registerViewer({ isDefaultEligible: () => false });
    const { window, pane } = hiddenEditorWindow();
    const host = await show();
    expect(host.getModel().getSelectedItem().id).toBe("text-editor");
    await host.getModel().selectItemById("launcher:spec-viewer");
    const workspaceOpen = spyOn(lumine.workspace, "open").and.callThrough();
    const result = await host.getModel().runAction("launcher:open-in-detached-window");

    expect(result.status).toBe("success");
    expect(detachedWindow).toHaveBeenCalledOnceWith({ show: false });
    expect(open).toHaveBeenCalledTimes(1);
    const [openedPath, options] = open.calls.mostRecent().args;
    expect(openedPath).toBe(file);
    expect(options.opener).toBe("launcher:spec-viewer");
    expect(options.pane).toBe(pane);
    expect(options.destination).toBe("detached-window");
    expect(options.pathKind).toBe("file");
    expect(workspaceOpen.calls.mostRecent().args[1].signal).toBe(result.signal);
    expect(pane.getItems()).toContain(viewer);
    expect(window.show).toHaveBeenCalledTimes(1);
    expect(window.focus).toHaveBeenCalledTimes(1);
    expect(open.calls.first().invocationOrder).toBeLessThan(
      window.show.calls.first().invocationOrder,
    );
    expect(window.destroy).not.toHaveBeenCalled();
    expect(newWindow).not.toHaveBeenCalled();
  });

  it("opens Text Editor in an explicit detached window even with file reuse enabled", async () => {
    lumine.config.set("core.reuseOpenFilesAcrossPanes", true);
    const { open } = registerViewer();
    const source = lumine.workspace.getActivePane();
    const existing = await lumine.workspace.open(file, { pane: source, opener: "text-editor" });
    const { pane } = hiddenEditorWindow();
    const host = await show();
    await host.getModel().selectItemById("text-editor");
    const result = await host.getModel().runAction("launcher:open-in-detached-window");

    expect(result.status).toBe("success");
    expect(source.getItems()).toEqual([existing]);
    expect(pane.getItems()[0].getText()).toBe("first document\n");
    expect(open).not.toHaveBeenCalled();
  });

  it("keeps a plain click on a label opening the clicked opener in the current pane", async () => {
    const { viewer, open } = registerViewer({ isDefaultEligible: () => false });
    const host = await show();
    const originalPane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
    expect(host.getModel().getSelectedItem().id).toBe("text-editor");
    const { result } = await clickChoice(host, "launcher:spec-viewer", {}, ".primary-text");

    expect(result.status).toBe("success");
    expect(result.command).toBe("launcher:open-in-current-window");
    expect(open).toHaveBeenCalledTimes(1);
    expect(originalPane.getItems()).toContain(viewer);
    expect(newWindow).not.toHaveBeenCalled();
    expect(detachedWindow).not.toHaveBeenCalled();
    expect(host.isDestroyed()).toBe(true);
  });

  it("opens a nonselected nondefault opener exactly once on Cmd/Ctrl-click", async () => {
    const { open } = registerViewer({ isDefaultEligible: () => false });
    const host = await show();
    expect(host.getModel().getSelectedItem().id).toBe("text-editor");
    const { click, result } = await clickChoice(host, "launcher:spec-viewer", primaryClick);

    expect(click.defaultPrevented).toBe(true);
    expect(result.status).toBe("success");
    expect(result.command).toBe("launcher:open-in-new-window");
    expect(newWindow).toHaveBeenCalledOnceWith(file, {
      opener: "launcher:spec-viewer",
      pathKind: "file",
      signal: result.signal,
    });
    expect(open).not.toHaveBeenCalled();
    expect(detachedWindow).not.toHaveBeenCalled();
    expect(lumine.workspace.getPaneItems()).toEqual([]);
  });

  it("Alt-clicks Text Editor into one detached pane while another viewer is default", async () => {
    const { open } = registerViewer();
    const { pane, window } = hiddenEditorWindow();
    const host = await show();
    expect(host.getModel().getSelectedItem().id).toBe("launcher:spec-viewer");
    const { result } = await clickChoice(host, "text-editor", { altKey: true }, ".primary-text");

    expect(result.status).toBe("success");
    expect(result.command).toBe("launcher:open-in-detached-window");
    expect(detachedWindow).toHaveBeenCalledOnceWith({ show: false });
    expect(pane.getItems().length).toBe(1);
    expect(pane.getItems()[0].getPath()).toBe(file);
    expect(pane.getItems()[0].getText()).toBe("first document\n");
    expect(window.show).toHaveBeenCalledTimes(1);
    expect(window.focus).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    expect(newWindow).not.toHaveBeenCalled();
  });

  it("only selects the opener when Alt and Cmd/Ctrl are held without an Enter binding", async () => {
    registerViewer();
    const host = await show();
    const list = host.getModel();
    expect(list.getSelectedItem().id).toBe("launcher:spec-viewer");
    const execute = spyOn(main, "execute").and.resolveTo();
    const action = jasmine.createSpy("finished action");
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

    expect(click.defaultPrevented).toBe(true);
    expect(list.getSelectedItem().id).toBe("text-editor");
    expect(action).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(host.isVisible()).toBe(true);
  });

  it("does not bind Cmd/Ctrl-click to a second Project Root opening", async () => {
    selected = [folder];
    const host = await show();
    const list = host.getModel();
    const action = jasmine.createSpy("started action");
    leases.add(list.onDidStartAction(action));
    const { click } = await clickChoice(
      host,
      "project-folder",
      primaryClick,
      ".primary-text",
      false,
    );

    expect(click.defaultPrevented).toBe(true);
    expect(list.getSelectedItem().id).toBe("project-folder");
    expect(action).not.toHaveBeenCalled();
    expect(host.isVisible()).toBe(true);
    expect(lumine.project.getPaths()).toEqual([]);
    expect(newWindow).not.toHaveBeenCalled();
    expect(detachedWindow).not.toHaveBeenCalled();
  });

  it("switches projects on Alt-click even when a different opener was selected", async () => {
    selected = [folder];
    const host = await show();
    await host.getModel().selectItemById("open-external");
    const { result } = await clickChoice(host, "project-folder", { altKey: true });
    expect(result.command).toBe("launcher:switch-project-in-this-window");
    expect(lumine.project.getPaths()).toEqual([folder]);
    expect(newWindow).not.toHaveBeenCalled();
    expect(detachedWindow).not.toHaveBeenCalled();
  });

  for (const confirmation of ["plain click", "Enter"]) {
    it(`opens Project Root in one new window on ${confirmation}`, async () => {
      selected = [folder];
      const host = await show();
      const result =
        confirmation === "Enter"
          ? await confirmWithEnter(host)
          : (await clickChoice(host, "project-folder", {}, ".primary-text")).result;

      expect(result.status).toBe("success");
      expect(result.command).toBe("launcher:open-in-new-window");
      expect(newWindow).toHaveBeenCalledOnceWith(folder, {
        opener: "project-folder",
        pathKind: "directory",
        signal: result.signal,
      });
      expect(lumine.project.getPaths()).toEqual([]);
      expect(detachedWindow).not.toHaveBeenCalled();
      expect(lumine.shell.openPath).not.toHaveBeenCalled();
      expect(host.isDestroyed()).toBe(true);
    });
  }

  it("only selects a file opener on Shift-click without a Shift-Enter binding", async () => {
    const { viewer, open } = registerViewer({ isDefaultEligible: () => false });
    const host = await show();
    const list = host.getModel();
    const action = jasmine.createSpy("finished action");
    leases.add(list.onDidFinishAction(action));
    const click = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      shiftKey: true,
    });
    choiceRow(list, "launcher:spec-viewer").querySelector(".primary-text").dispatchEvent(click);
    await flushMicrotasks();

    expect(click.defaultPrevented).toBe(true);
    expect(list.getSelectedItem().id).toBe("launcher:spec-viewer");
    expect(action).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(lumine.workspace.paneForItem(viewer)).toBeUndefined();
    expect(lumine.project.getPaths()).toEqual([]);
    expect(newWindow).not.toHaveBeenCalled();
    expect(detachedWindow).not.toHaveBeenCalled();
    expect(host.isVisible()).toBe(true);
  });

  it("enables window shortcuts only for the selected folder opener's destinations", async () => {
    selected = [folder];
    registerViewer({
      pathKinds: ["directory"],
      canOpen: () => true,
      isDefaultEligible: () => false,
    });
    const host = await show();
    const list = host.getModel();
    const target = list.getQueryEditor().getElement();
    const commandFor = (keystrokes) =>
      lumine.keymaps.findKeyBindings({ target, keystrokes })[0].command;
    expect(commandFor("enter")).toBe("core:confirm");
    const newKey = process.platform === "darwin" ? "cmd-enter" : "ctrl-enter";
    expect(commandFor("alt-enter")).toBe("launcher:switch-project-in-this-window");
    expect(
      lumine.keymaps
        .findKeyBindings({ target, keystrokes: newKey })
        .some(({ command }) => command === "launcher:open-in-new-window"),
    ).toBeFalse();
    await list.selectItemById("launcher:spec-viewer");
    const detached = commandFor("alt-enter");
    const independent = commandFor(newKey);
    expect(detached).toBe("launcher:open-in-detached-window");
    expect(independent).toBe("launcher:open-in-new-window");
    expect(lumine.commands.canDispatch(target, detached)).toBeTrue();
    expect(lumine.commands.canDispatch(target, independent)).toBeTrue();
    await list.selectItemById("open-external");
    expect(lumine.commands.canDispatch(target, detached)).toBeFalse();
    expect(lumine.commands.canDispatch(target, independent)).toBeFalse();
    await list.setQuery("project root");
    expect(commandFor("alt-enter")).toBe("launcher:switch-project-in-this-window");
  });

  for (const id of ["open-external", "open-external:show"]) {
    it(`does not fall back to the primary action for Cmd/Ctrl-click or Alt-click on ${id}`, async () => {
      const open = spyOn(external, "openExternal").and.resolveTo("");
      const showInFolder = spyOn(external, "showInFolder").and.resolveTo("");
      const host = await show();
      for (const modifiers of [primaryClick, { altKey: true }]) {
        const action = jasmine.createSpy("unavailable action");
        const subscription = new CompositeDisposable(
          host.getModel().onDidStartAction(action),
          host.getModel().onDidFinishAction(action),
        );
        const { click } = await clickChoice(host, id, modifiers, ".primary-text", false);
        subscription.dispose();
        expect(click.defaultPrevented).toBe(true);
        expect(action).not.toHaveBeenCalled();
        expect(host.isVisible()).toBe(true);
        expect(host.getModel().getSelectedItem().id).toBe(id);
      }

      expect(open).not.toHaveBeenCalled();
      expect(showInFolder).not.toHaveBeenCalled();
      expect(newWindow).not.toHaveBeenCalled();
      expect(detachedWindow).not.toHaveBeenCalled();
      expect(lumine.workspace.getPaneItems()).toEqual([]);
    });

    it(`keeps a folder Shift-click on ${id} unavailable without running the primary action`, async () => {
      selected = [folder];
      const open = spyOn(external, "openExternal").and.resolveTo("");
      const showInFolder = spyOn(external, "showInFolder").and.resolveTo("");
      const host = await show();
      const action = jasmine.createSpy("unavailable action");
      const subscription = new CompositeDisposable(
        host.getModel().onDidStartAction(action),
        host.getModel().onDidFinishAction(action),
      );
      const { click } = await clickChoice(host, id, { shiftKey: true }, ".primary-text", false);
      subscription.dispose();

      expect(click.defaultPrevented).toBe(true);
      expect(action).not.toHaveBeenCalled();
      expect(
        lumine.commands.canDispatch(
          host.getModel().getElement(),
          "launcher:switch-project-and-open",
        ),
      ).toBe(false);
      expect(host.isVisible()).toBe(true);
      expect(host.getModel().getSelectedItem().id).toBe(id);
      expect(lumine.project.getPaths()).toEqual([]);
      expect(open).not.toHaveBeenCalled();
      expect(showInFolder).not.toHaveBeenCalled();
      expect(newWindow).not.toHaveBeenCalled();
      expect(detachedWindow).not.toHaveBeenCalled();
    });

    it(`confirms a folder's ${id} as its own current action without opening a window`, async () => {
      selected = [folder];
      const open = spyOn(external, "openExternal").and.resolveTo("");
      const showInFolder = spyOn(external, "showInFolder").and.resolveTo("");
      const host = await show();
      const list = host.getModel();
      await list.selectItemById(id);
      const actions = list.getAvailableActions();
      expect(actions.map(({ command }) => command)).toEqual([
        "launcher:run-action",
        "select-list:toggle-keep-open",
      ]);
      expect(actions[0].primary).toBe(true);
      expect(actions[0].name).toBe(id === "open-external" ? "Open Externally" : "Show in Folder");
      expect(actions[0].description).toBe(list.getSelectedItem().description);
      expect(actions[0].keystrokes).toContain("enter");
      const result = await confirmWithEnter(host);

      expect(result.status).toBe("success");
      expect(result.command).toBe("launcher:run-action");
      const requested = id === "open-external" ? open : showInFolder;
      const other = id === "open-external" ? showInFolder : open;
      expect(requested).toHaveBeenCalledOnceWith(folder);
      expect(other).not.toHaveBeenCalled();
      expect(newWindow).not.toHaveBeenCalled();
      expect(detachedWindow).not.toHaveBeenCalled();
      expect(lumine.project.getPaths()).toEqual([]);
    });
  }

  it("handles a filtered badge click and removes modifier listeners from rerendered and destroyed rows", async () => {
    registerViewer();
    const host = await show();
    const list = host.getModel();
    const retiredRow = choiceRow(list, "launcher:spec-viewer");
    const dispatch = spyOn(lumine.commands, "dispatch").and.callThrough();
    await list.setQuery("document");
    const currentRow = choiceRow(list, "launcher:spec-viewer");
    expect(currentRow).not.toBe(retiredRow);
    expect(currentRow.querySelector(".character-match")).not.toBeNull();
    const retiredClick = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      ...primaryClick,
    });
    retiredRow.querySelector(".badge").dispatchEvent(retiredClick);
    await flushMicrotasks();

    expect(retiredClick.defaultPrevented).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    const { result } = await clickChoice(host, "launcher:spec-viewer", primaryClick, ".badge");
    expect(result.status).toBe("success");
    expect(newWindow).toHaveBeenCalledTimes(1);
    expect(dispatch.calls.first().args[0]).toBe(list.getElement());
    expect(dispatch.calls.first().args[1]).toBe("launcher:open-in-new-window");
    expect(host.isDestroyed()).toBe(true);
    const cancelledHost = await show();
    const destroyedRow = choiceRow(cancelledHost.getModel(), "launcher:spec-viewer");
    cancelledHost.cancel();
    await cancelledHost.destroy();
    expect(cancelledHost.isDestroyed()).toBe(true);
    const callCount = dispatch.calls.count();
    const destroyedClick = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      altKey: true,
    });
    destroyedRow.querySelector(".badge").dispatchEvent(destroyedClick);
    await flushMicrotasks();

    expect(destroyedClick.defaultPrevented).toBe(false);
    expect(dispatch.calls.count()).toBe(callCount);
    expect(detachedWindow).not.toHaveBeenCalled();
  });

  it("replaces the current project with the selected file's parent before opening its viewer", async () => {
    const { viewer, open } = registerViewer();
    lumine.project.setPaths([folder]);
    const host = await show();
    const result = await host.getModel().runAction("launcher:switch-project-and-open");

    expect(result.status).toBe("success");
    expect(lumine.project.getPaths()).toEqual([scratch]);
    expect(lumine.workspace.paneForItem(viewer)).toBeDefined();
    expect(open.calls.mostRecent().args[1].opener).toBe("launcher:spec-viewer");
    expect(newWindow).not.toHaveBeenCalled();
    expect(detachedWindow).not.toHaveBeenCalled();
  });

  for (const [id, method] of [
    ["open-external", "openExternal"],
    ["open-external:show", "showInFolder"],
  ]) {
    it(`offers only current opening for ${id} and never creates a window`, async () => {
      const action = spyOn(external, method).and.resolveTo("");
      const host = await show();
      const list = host.getModel();
      await list.selectItemById(id);

      expect(actionNames(list)).toEqual(["launcher:run-action", "select-list:toggle-keep-open"]);
      expect(list.getAvailableActions()[0].name).toBe(list.getSelectedItem().label);
      for (const command of [
        "launcher:open-in-new-window",
        "launcher:open-in-detached-window",
        "launcher:switch-project-and-open",
      ]) {
        expect((await list.runAction(command)).status).toBe("unavailable");
      }
      expect(action).not.toHaveBeenCalled();
      expect(newWindow).not.toHaveBeenCalled();
      expect(detachedWindow).not.toHaveBeenCalled();
      expect((await list.runAction("launcher:run-action")).status).toBe("success");
      expect(action).toHaveBeenCalledOnceWith(file);
      expect(lumine.workspace.getPaneItems()).toEqual([]);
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
      expect(picker.getSelectedItem().name).toBe(label);
      expect(picker.getSelectedItem().description).toBe(description);
      expect(picker.getElement().querySelector('[role="option"]').textContent).toContain(
        description,
      );
    });
  }

  it("closes Actions and opens the same file in Text Editor while the system is still responding", async () => {
    const shell = Promise.withResolvers();
    lumine.shell.openPath.and.returnValue(shell.promise);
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
        () => host.isDestroyed() && lumine.shell.openPath.calls.any(),
        "Launcher closing after handing off to the system",
      );
      expect((await external).status).toBe("success");
      expect(main.operations.size).toBe(1);

      const next = await show();
      await next.getModel().selectItemById("text-editor");
      const internal = next.getModel().confirmSelection();
      await conditionPromise(
        () => lumine.workspace.getTextEditors().some((editor) => editor.getPath() === file),
        "Text Editor opening before the system replies",
      );
      expect((await internal).status).toBe("success");
      expect(main.operations.size).toBe(1);
    } finally {
      shell.resolve("");
      await external;
      await conditionPromise(() => main.operations.size === 0, "system opening cleanup");
    }
  });

  it("reports a failed system action after the picker closes", async () => {
    const shell = Promise.withResolvers();
    lumine.shell.showItemInFolder.and.returnValue(shell.promise);
    const error = spyOn(lumine.notifications, "addError");
    const host = await show();
    await host.getModel().selectItemById("open-external:show");
    const action = host.getModel().confirmSelection();
    try {
      await conditionPromise(
        () => host.isDestroyed() && lumine.shell.showItemInFolder.calls.any(),
        "Launcher closing after requesting a system reveal",
      );
      expect((await action).status).toBe("success");
    } finally {
      shell.reject(new Error("The system could not reveal the file"));
      await conditionPromise(() => error.calls.any(), "system action failure notification");
    }
    expect(error).toHaveBeenCalledOnceWith("Unable to run the system opening action.", {
      detail: "The system could not reveal the file",
      dismissable: true,
    });
  });

  it("lets an accepted system opening finish after Launcher deactivates", async () => {
    const reply = Promise.withResolvers();
    lumine.shell.openPath.and.returnValue(reply.promise);
    const open = spyOn(external, "openExternal").and.callThrough();
    const host = await show();
    const list = host.getModel();
    await list.selectItemById("open-external");
    const action = list.confirmSelection();
    try {
      await conditionPromise(
        () => host.isDestroyed() && lumine.shell.openPath.calls.any(),
        "External opening handed to the system",
      );
      expect((await action).status).toBe("success");
      expect(open).toHaveBeenCalledOnceWith(file);
      const finish = jasmine.createSpy("finish opening");
      const opening = open.calls.mostRecent().returnValue.then(finish);

      await lumine.packages.deactivatePackage("launcher");
      expect(finish).not.toHaveBeenCalled();

      reply.resolve("");
      await opening;
      expect(finish).toHaveBeenCalledOnceWith("");
    } finally {
      reply.resolve("");
    }
  });

  it("lists a single searchable Project Root with the default badge", async () => {
    selected = [folder];
    const host = await show();
    const list = host.getModel();
    expect(list.getItems().map((item) => [list.getItemId(item), item.label])).toEqual([
      ["project-folder", "Project Root"],
      ["open-external", "Open Externally"],
      ["open-external:show", "Show in Folder"],
    ]);
    expect(list.getSelectedItem().id).toBe("project-folder");
    const root = choiceRow(list, "project-folder");
    expect(root.querySelector(".primary-text").textContent).toBe("Project Root");
    expect(root.querySelector(".badge").textContent).toBe("Default");
    await list.setQuery("root");
    expect(list.getFilteredItems().map(({ id }) => id)).toEqual(["project-folder"]);
  });

  for (const command of ["launcher:open-in-new-window", "launcher:switch-project-in-this-window"]) {
    it(`runs ${command} through the Project Root Actions menu`, async () => {
      selected = [folder];
      const host = await show();
      expect(await host.showActions()).toBe(true);
      const actions = lumine.workspace
        .getModalPanels()
        .find((panel) => panel.isVisible())
        .getItem();

      expect(actions.getItems().map((action) => action.command)).toEqual([
        "launcher:open-in-new-window",
        "launcher:switch-project-in-this-window",
        "select-list:toggle-keep-open",
      ]);
      const action = actions.getSelectedItem();
      expect(action.name).toBe("Open in New Window");
      expect(action.primary).toBe(true);
      expect(action.keystrokes).toEqual(["enter"]);
      expect(action.commandKeystrokes).toEqual([]);
      expect(actions.getItems()[1].name).toBe("Switch Project in This Window");
      expect(actions.getItems()[1].keystrokes).toEqual(["alt-enter"]);
      const target = actions.getQueryEditor().getElement();
      const altKey = command === "launcher:switch-project-in-this-window";
      const event = new KeyboardEvent("keydown", { key: "Enter", altKey, cancelable: true });
      expect(
        lumine.keymaps.dispatchKeystroke(altKey ? "alt-enter" : "enter", target, event),
      ).toBeTrue();
      await conditionPromise(() => host.isDestroyed());
      if (command === "launcher:open-in-new-window") {
        expect(newWindow).toHaveBeenCalledTimes(1);
        expect(lumine.project.getPaths()).toEqual([]);
      } else {
        expect(newWindow).not.toHaveBeenCalled();
        expect(lumine.project.getPaths()).toEqual([folder]);
      }
      expect(detachedWindow).not.toHaveBeenCalled();
    });
  }

  for (const kind of ["file", "directory"]) {
    it(`offers each ${kind} viewer destination once and opens locally by default`, async () => {
      const target = kind === "file" ? file : folder;
      selected = [target];
      const { viewer, open } = registerViewer({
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
      expect(actions.map(({ name }) => name)).toEqual([
        "Open in Current Window",
        "Open in Detached Window",
        "Open in New Window",
        ...(kind === "file" ? ["Switch Project and Open"] : []),
      ]);
      expect(actions.filter(({ primary }) => primary)).toEqual([actions[0]]);
      const result = await confirmWithEnter(host);
      expect(result.status).toBe("success");
      expect(open).toHaveBeenCalledTimes(1);
      expect(open.calls.first().args[0]).toBe(target);
      expect(pane.getActiveItem()).toBe(viewer);
      expect(lumine.project.getPaths()).toEqual([]);
      expect(newWindow).not.toHaveBeenCalled();
      expect(detachedWindow).not.toHaveBeenCalled();
    });
  }

  it("keeps the existing project when the folder switch is cancelled", async () => {
    lumine.project.setPaths([scratch]);
    selected = [folder];
    const confirmClose = spyOn(lumine.workspace, "confirmClose").and.resolveTo(false);
    const host = await show();
    await host.getModel().runAction("launcher:switch-project-in-this-window");

    expect(confirmClose).toHaveBeenCalledTimes(1);
    expect(lumine.project.getPaths()).toEqual([scratch]);
    expect(newWindow).not.toHaveBeenCalled();
    expect(detachedWindow).not.toHaveBeenCalled();
  });

  it("registers picker commands and a resource wrapper at workspace scope", () => {
    const names = lumine.commands
      .findCommands({ target: lumine.workspace.getElement() })
      .map(({ name }) => name)
      .filter((name) => name.startsWith("launcher:"));
    expect(names.sort()).toEqual(["launcher:new", "launcher:open", "launcher:open-resource"]);
  });

  it("handles a picker command once with its selected opener without bubbling to the workspace default", async () => {
    registerViewer();
    const host = await show();
    const list = host.getModel();
    await list.selectItemById("text-editor");
    const execute = spyOn(main, "execute").and.resolveTo();
    await lumine.commands.dispatch(
      list.getQueryEditor().getElement(),
      "launcher:open-in-new-window",
    );
    await flushMicrotasks();

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.calls.mostRecent().args[1].id).toBe("text-editor");
    expect(execute.calls.mostRecent().args[2]).toBe("new-window");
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
      expect(matches[0]?.command).toBe(command);
    }
    const primary = host
      .getModel()
      .getAvailableActions()
      .filter((action) => action.primary);
    expect(primary.length).toBe(1);
    expect(primary[0].command).toBe("launcher:open-in-current-window");
    expect(primary[0].keystrokes).toContain("enter");
  });

  it("uses the saved item from its center context menu", async () => {
    const editor = await lumine.workspace.open(otherFile, { opener: "text-editor" });
    const host = await main.openResource({ target: editor.getElement() });
    const open = spyOn(lumine.workspace, "open").and.callThrough();
    await host.getModel().runAction("launcher:open-in-current-window");

    expect(open.calls.mostRecent().args[0]).toBe(otherFile);
  });

  it("selects a file before showing global Open and preserves the pane captured before the dialog", async () => {
    const window = lumine.workspace.getMainWindow();
    const pane = window.getEditorContainer().getActivePane();
    let complete;
    const choose = spyOn(window, "showOpenDialog").and.callFake(
      () => new Promise((resolve) => (complete = resolve)),
    );
    const present = spyOn(lumine.workspace, "addSelectList").and.callThrough();
    const focused = await lumine.workspace.open(file);
    const pending = main.open({ target: focused.getElement() });
    await conditionPromise(() => Boolean(complete));
    expect(present).not.toHaveBeenCalled();
    expect(main.pickers.size).toBe(0);
    const another = pane.splitRight();
    another.activate();
    complete({ canceled: false, filePaths: [otherFile] });
    const host = await pending;
    expect(main.pickers.get(window).host).toBe(host);
    expect(host.getModel().getSelectedItem().id).toBe("text-editor");
    expect(
      host
        .getModel()
        .getItems()
        .map(({ id }) => id),
    ).toEqual(["text-editor", "open-external", "open-external:show"]);
    await host.getModel().runAction("launcher:open-in-current-window");
    expect(choose).toHaveBeenCalledOnceWith({ title: "Open", properties: ["openFile"] });
    expect(pane.getItems().some((item) => item.getPath?.() === otherFile)).toBe(true);
    expect(another.getItems()).toEqual([]);
  });

  it("creates no Launcher when the initial native file dialog is cancelled", async () => {
    spyOn(lumine.workspace.getMainWindow(), "showOpenDialog").and.resolveTo({
      canceled: true,
      filePaths: [],
    });
    const present = spyOn(lumine.workspace, "addSelectList").and.callThrough();

    expect(await main.open({ target: lumine.workspace.getElement() })).toBeUndefined();
    expect(present).not.toHaveBeenCalled();
    expect(main.pickers.size).toBe(0);
    expect(main.requests.size).toBe(0);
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
    expect(editor.getCursorBufferPosition().toArray()).toEqual([0, 3]);
    expect(another.getItems()).toEqual([]);
  });

  it("normalizes an explicit file URL and carries its fragment to the selected viewer", async () => {
    const { open } = registerViewer();
    const uri = pathToFileURL(file);
    uri.hash = "nameddest=GROUP";
    const host = await main.open({ target: row, detail: { path: uri.href } });
    await host.getModel().runAction("launcher:open-in-current-window");

    expect(open.calls.mostRecent().args[0]).toBe(file);
    expect(open.calls.mostRecent().args[1].uriFragment).toBe("#nameddest=GROUP");
  });

  it("carries explicit viewer positions and fragments when requesting a new window", async () => {
    const host = await main.open({
      target: row,
      detail: { path: file, initialLine: 12, initialColumn: 3, uriFragment: "#nameddest=GROUP" },
    });
    await host.getModel().runAction("launcher:open-in-new-window");

    expect(newWindow.calls.mostRecent().args[1]).toEqual(
      jasmine.objectContaining({
        opener: "text-editor",
        initialLine: 12,
        initialColumn: 3,
        uriFragment: "#nameddest=GROUP",
      }),
    );
  });

  it("validates the first project folder only once when preparing a request", async () => {
    const secondFolder = path.join(scratch, "another-project");
    fs.mkdirSync(secondFolder);
    const stat = spyOn(fsPromises, "stat").and.callThrough();
    const context = await main.resolveContext({
      target: row,
      detail: { project: { paths: [folder, secondFolder] } },
    });
    expect(context.path).toBe(folder);
    expect(stat.calls.allArgs().filter(([entry]) => entry === folder)).toHaveSize(1);
    expect(stat.calls.allArgs().filter(([entry]) => entry === secondFolder)).toHaveSize(1);
  });

  it("preserves every project folder and launch mode in a new project window", async () => {
    const secondFolder = path.join(scratch, "another-project");
    fs.mkdirSync(secondFolder);
    spyOn(lumine.window, "isDevMode").and.returnValue(true);
    spyOn(lumine.window, "isSafeMode").and.returnValue(true);
    const host = await main.open({
      target: row,
      detail: { project: { paths: [folder, secondFolder], devMode: true, safeMode: true } },
    });
    const list = host.getModel();
    expect(list.getItems().map((item) => list.getItemId(item))).toEqual([
      "project-folder",
      "open-external",
      "open-external:show",
    ]);
    expect(list.getSelectedItem().id).toBe("project-folder");
    await list.runAction("launcher:open-in-new-window");

    expect(lumine.application.openWindow).toHaveBeenCalledOnceWith({
      pathsToOpen: [folder, secondFolder],
      devMode: true,
      safeMode: true,
      newWindow: true,
      reuseEmptyWindow: false,
    });
    expect(newWindow).not.toHaveBeenCalled();
    expect(lumine.project.getPaths()).toEqual([]);
  });

  for (const [mode, isAvailable] of [
    ["devMode", "isDevMode"],
    ["safeMode", "isSafeMode"],
  ]) {
    it(`requires a new window when the current window does not support requested ${mode}`, async () => {
      spyOn(lumine.window, isAvailable).and.returnValue(false);
      const target = { target: row, detail: { project: { paths: [folder], [mode]: true } } };
      const host = await main.open(target);
      const list = host.getModel();
      expect(list.getItems().map((item) => list.getItemId(item))).toEqual([
        "project-folder",
        "open-external",
        "open-external:show",
      ]);
      expect(actionNames(list)).not.toContain("launcher:switch-project-in-this-window");
      const context = main.pickers.get(host.window).context;

      await expectAsync(
        main.execute(context, { id: "project-folder" }, "this-window"),
      ).toBeRejectedWithError("This project requires a new window for its requested launch modes.");

      expect(lumine.application.openWindow).not.toHaveBeenCalled();
      expect(newWindow).not.toHaveBeenCalled();
      expect(lumine.project.getPaths()).toEqual([]);
    });
  }

  it("restores all project folders in this window and reveals all roots through the system action", async () => {
    const secondFolder = path.join(scratch, "another-project");
    fs.mkdirSync(secondFolder);
    const target = { target: row, detail: { project: { paths: [folder, secondFolder] } } };
    let host = await main.open(target);
    await host.getModel().runAction("launcher:switch-project-in-this-window");

    expect(lumine.project.getPaths()).toEqual([folder, secondFolder]);

    host = await main.open(target);
    await host.getModel().selectItemById("open-external:show");
    await host.getModel().runAction("launcher:run-action");

    await conditionPromise(() => main.operations.size === 0, "both project roots revealed");
    expect(lumine.shell.showItemInFolder.calls.allArgs()).toEqual([[folder], [secondFolder]]);
    expect(lumine.application.openWindow).not.toHaveBeenCalled();
  });

  for (const opener of ["open-external", "open-external:show"]) {
    it(`finishes each project root before dispatching the next ${opener} action`, async () => {
      const secondFolder = path.join(scratch, "another-project");
      fs.mkdirSync(secondFolder);
      const context = await main.resolveContext({
        target: row,
        detail: { project: { paths: [folder, secondFolder] } },
      });
      let release, started;
      const first = new Promise((resolve) => (release = resolve));
      const began = new Promise((resolve) => (started = resolve));
      const open = spyOn(lumine.workspace, "open").and.callFake((uri) => {
        if (uri === folder) {
          started();
          return first;
        }
        return Promise.resolve("second result");
      });
      const pending = main.execute(context, { id: opener }, "current");
      await began;
      expect(open.calls.allArgs().map(([uri]) => uri)).toEqual([folder]);
      release("first result");
      expect(await pending).toEqual(["first result", "second result"]);
      expect(open.calls.allArgs().map(([uri]) => uri)).toEqual([folder, secondFolder]);
    });
  }

  for (const retirement of ["cancellation", "deactivation", "window closure"]) {
    it(`does not dispatch another project root after ${retirement} during the first action`, async () => {
      const secondFolder = path.join(scratch, "another-project");
      fs.mkdirSync(secondFolder);
      const context = await main.resolveContext({
        target: row,
        detail: { project: { paths: [folder, secondFolder] } },
      });
      let release, started;
      const first = new Promise((resolve) => (release = resolve));
      const began = new Promise((resolve) => (started = resolve));
      const open = spyOn(lumine.workspace, "open").and.callFake((uri) => {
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
      else spyOn(context.window, "isDestroyed").and.returnValue(true);
      release();
      const result = await pending;
      if (retirement === "cancellation") expect(result.error?.name).toBe("AbortError");
      else expect(result.value).toBeUndefined();
      expect(open.calls.allArgs().map(([uri]) => uri)).toEqual([folder]);
    });
  }

  it("refuses an incomplete project without partially replacing the current project", async () => {
    const host = await main.open({
      target: row,
      detail: { project: { paths: [folder, path.join(scratch, "missing")] } },
    });

    expect(host).toBeUndefined();
    expect(lumine.project.getPaths()).toEqual([]);
    expect(lumine.application.openWindow).not.toHaveBeenCalled();
  });

  it("resolves Alt-Enter on the tree view to the shared chooser", () => {
    const bindings = lumine.keymaps.findKeyBindings({ target: row, keystrokes: "alt-enter" });
    expect(bindings[0]?.command).toBe("launcher:open-resource");
  });

  it("keeps the chooser alive when a suspended action menu reports an opener failure", async () => {
    const { open } = registerViewer();
    open.and.rejectWith(new Error("The viewer failed to open"));
    const host = await show();
    await host.showActions();
    const actions = lumine.workspace
      .getModalPanels()
      .find((panel) => panel.isVisible())
      .getItem();
    await actions.selectItemById("launcher:open-in-current-window");
    await expectAsync(actions.confirmSelection()).toBeRejectedWithError(
      "The viewer failed to open",
    );
    await flushMicrotasks();

    expect(host.isDestroyed()).toBe(false);
    expect(host.getModel().getSelectedItem().id).toBe("launcher:spec-viewer");
    expect(lumine.workspace.getPaneItems()).toEqual([]);
  });

  it("warns for unsaved items or a multiple tree selection while an absent surface stays silent", async () => {
    const warning = spyOn(lumine.notifications, "addWarning");
    const catalog = spyOn(lumine.workspace, "getAvailablePathOpeners").and.callThrough();
    selected = [];
    await show();
    expect(warning).not.toHaveBeenCalled();
    selected = [file, otherFile];
    await show();
    expect(warning).toHaveBeenCalledTimes(1);
    const editor = await lumine.workspace.open();
    await main.openResource({ target: editor.getElement() });
    expect(warning).toHaveBeenCalledTimes(2);
    expect(catalog).not.toHaveBeenCalled();
  });

  it("removes only the retired tree selection provider edge", async () => {
    const first = main.consumeTreeViewSelection({ selectedPaths: () => [file] });
    const second = main.consumeTreeViewSelection({ selectedPaths: () => [otherFile] });
    leases.add(first, second);
    first.dispose();
    const host = await show();
    const open = spyOn(lumine.workspace, "open").and.callThrough();
    await host.getModel().runAction("launcher:open-in-current-window");

    expect(open.calls.mostRecent().args[0]).toBe(otherFile);
  });

  it("does not let an old provider lease retire the new package generation's selection", async () => {
    const oldLease = main.consumeTreeViewSelection({ selectedPaths: () => [file] });
    leases.add(oldLease);
    await lumine.packages.deactivatePackage("launcher");
    main = (await lumine.packages.activatePackage("launcher")).mainModule;
    leases.add(main.consumeTreeViewSelection({ selectedPaths: () => [otherFile] }));
    oldLease.dispose();
    const host = await show();
    const open = spyOn(lumine.workspace, "open").and.callThrough();
    await host.getModel().runAction("launcher:open-in-current-window");

    expect(open.calls.mostRecent().args[0]).toBe(otherFile);
  });

  it("disposes the native picker on a second toggle and on package deactivation", async () => {
    const first = await show();
    await show();
    expect(first.isDestroyed()).toBe(true);
    const second = await show();
    await lumine.packages.deactivatePackage("launcher");

    expect(second.isDestroyed()).toBe(true);
    expect(second.getModel().isDestroyed()).toBe(true);
    expect(
      lumine.commands
        .findCommands({ target: lumine.workspace.getElement() })
        .map(({ name }) => name),
    ).not.toContain("launcher:open");
  });

  it("does not recreate a picker when path lookup completes after package deactivation", async () => {
    let release;
    spyOn(fsPromises, "stat").and.returnValue(new Promise((resolve) => (release = resolve)));
    const addSelectList = spyOn(lumine.workspace, "addSelectList").and.callThrough();
    const pending = show();
    await flushMicrotasks();
    await lumine.packages.deactivatePackage("launcher");
    release({ isFile: () => true, isDirectory: () => false });
    await pending;

    expect(addSelectList).not.toHaveBeenCalled();
  });

  it("cancels a pending path lookup on a second toggle without creating a late picker", async () => {
    let release;
    const lookup = spyOn(fsPromises, "stat").and.returnValue(
      new Promise((resolve) => (release = resolve)),
    );
    const addSelectList = spyOn(lumine.workspace, "addSelectList").and.callThrough();
    const pending = show();
    await flushMicrotasks();
    await show();
    release({ isFile: () => true, isDirectory: () => false });
    await pending;

    expect(lookup).toHaveBeenCalledTimes(1);
    expect(addSelectList).not.toHaveBeenCalled();
    expect(main.requests.size).toBe(0);
  });

  it("does not replace a newer picker with the cancelled earlier path lookup", async () => {
    const lookups = [];
    spyOn(fsPromises, "stat").and.callFake(() => new Promise((resolve) => lookups.push(resolve)));
    const first = show();
    await flushMicrotasks();
    await show();
    selected = [otherFile];
    const second = show();
    await flushMicrotasks();
    lookups[1]({ isFile: () => true, isDirectory: () => false });
    const host = await second;
    lookups[0]({ isFile: () => true, isDirectory: () => false });
    expect(await first).toBeUndefined();
    const open = spyOn(lumine.workspace, "open").and.callThrough();
    await host.getModel().runAction("launcher:open-in-current-window");

    expect(open.calls.mostRecent().args[0]).toBe(otherFile);
    expect(main.requests.size).toBe(0);
  });

  it("cleans up a failed opener discovery and allows a later toggle", async () => {
    const catalog = spyOn(lumine.workspace, "getAvailablePathOpeners").and.throwError(
      "Discovery failed",
    );
    const error = spyOn(lumine.notifications, "addError");
    await show();

    expect(error).toHaveBeenCalledOnceWith("Unable to show Launcher.", {
      detail: "Discovery failed",
      dismissable: true,
    });
    expect(main.requests.size).toBe(0);
    expect(main.pickers.size).toBe(0);
    catalog.and.callThrough();
    const host = await show();
    expect(host.isVisible()).toBe(true);
  });

  for (const retirement of ["cancellation", "deactivation"]) {
    it(`discards a late viewer after picker ${retirement}`, async () => {
      let release, started;
      const constructing = new Promise((resolve) => (release = resolve));
      const began = new Promise((resolve) => (started = resolve));
      const { viewer } = registerViewer({
        open: (_uri, options) => {
          started(options);
          return constructing;
        },
      });
      const open = spyOn(lumine.workspace, "open").and.callThrough();
      const host = await show();
      const action = host.getModel().runAction("launcher:open-in-current-window");
      const options = await began;
      if (retirement === "deactivation") await lumine.packages.deactivatePackage("launcher");
      else host.cancel();
      const result = await action;

      expect(result.status).toBe("aborted");
      expect(options.signal.aborted).toBe(true);
      release(viewer);
      await open.calls.mostRecent().returnValue;
      await flushMicrotasks();
      expect(lumine.workspace.paneForItem(viewer)).toBeUndefined();
      expect(viewer.destroy).toHaveBeenCalledTimes(1);
      expect(host.isDestroyed()).toBe(true);
    });
  }

  it("cancels a delayed selected viewer when Switch Project and Open keeps the current project", async () => {
    lumine.project.setPaths([scratch]);
    const setState = spyOn(lumine.project, "setState").and.resolveTo(false);
    let release, started;
    const constructing = new Promise((resolve) => (release = resolve));
    const began = new Promise((resolve) => (started = resolve));
    const { viewer } = registerViewer({
      isDefaultEligible: () => false,
      open: (_uri, options) => {
        started(options);
        return constructing;
      },
    });
    const open = spyOn(lumine.workspace, "open").and.callThrough();
    const host = await show();
    await host.getModel().selectItemById("launcher:spec-viewer");
    const action = host.getModel().runAction("launcher:switch-project-and-open");
    const options = await began;
    host.cancel();
    const result = await action;

    expect(result.status).toBe("aborted");
    expect(setState).toHaveBeenCalledOnceWith([scratch]);
    expect(open.calls.mostRecent().args[1].signal).toBe(result.signal);
    expect(options.signal.aborted).toBe(true);
    release(viewer);
    await open.calls.mostRecent().returnValue;
    await flushMicrotasks();
    expect(lumine.workspace.paneForItem(viewer)).toBeUndefined();
    expect(viewer.destroy).toHaveBeenCalledTimes(1);
    expect(host.isDestroyed()).toBe(true);
  });

  it("does not focus a detached window after cancellation while its show request is pending", async () => {
    registerViewer();
    const { window } = hiddenEditorWindow();
    let release;
    window.show.and.returnValues(new Promise((resolve) => (release = resolve)), Promise.resolve());
    const execute = spyOn(main, "execute").and.callThrough();
    const host = await show();
    const action = host.getModel().runAction("launcher:open-in-detached-window");
    await conditionPromise(() => window.show.calls.count() === 1);
    host.cancel();

    expect((await action).status).toBe("aborted");
    release();
    await expectAsync(execute.calls.mostRecent().returnValue).toBeRejectedWithError(
      "Opening was cancelled.",
    );
    expect(window.show).toHaveBeenCalledTimes(1);
    expect(window.focus).not.toHaveBeenCalled();
    expect(host.isDestroyed()).toBe(true);
  });

  it("closes an empty detached window when cancellation overtakes its construction", async () => {
    const { window, pane } = hiddenEditorWindow();
    let release;
    detachedWindow.and.returnValue(new Promise((resolve) => (release = resolve)));
    const host = await show();
    const list = host.getModel();
    const open = spyOn(lumine.workspace, "open").and.callThrough();
    const action = list.runAction("launcher:open-in-detached-window");
    await conditionPromise(() => detachedWindow.calls.count() === 1);
    host.cancel();
    expect((await action).status).toBe("aborted");
    release(window);
    await flushMicrotasks();

    expect(window.destroy).toHaveBeenCalledTimes(1);
    expect(window.show).not.toHaveBeenCalled();
    expect(window.focus).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(pane.isDestroyed()).toBe(true);
  });

  it("rechecks an opener's availability before constructing a detached window", async () => {
    let available = true;
    registerViewer({ canOpen: () => available });
    const host = await show();
    available = false;
    await expectAsync(
      host.getModel().runAction("launcher:open-in-detached-window"),
    ).toBeRejectedWithError("The selected opener is no longer available.");
    expect(detachedWindow).not.toHaveBeenCalled();
    expect(newWindow).not.toHaveBeenCalled();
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
      expect(service).toBeDefined();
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

    it("uses the public opener's row and default while opening through the request callback", async () => {
      const canOpen = jasmine.createSpy("public opener availability").and.returnValue(true);
      const { viewer, open } = registerViewer({ canOpen });
      const pane = lumine.workspace.getActivePane();
      const other = pane.splitRight({ activate: false });
      const override = jasmine
        .createSpy("request opening")
        .and.callFake((uri, options) => lumine.workspace.open(viewer, options));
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
      expect(choice.id).toBe(viewerId);
      expect(choice.label).toBe("Document Viewer");
      expect(choice.isDefault).toBe(true);
      expect(choiceRow(list, viewerId).querySelector(".badge").textContent).toBe("Default");
      expect(openerActionNames(list)).toEqual(["launcher:open-in-current-window"]);
      other.activate();

      const result = await list.runAction("launcher:open-in-current-window");

      expect(result.status).toBe("success");
      expect(override).toHaveBeenCalledOnceWith(file, {
        opener: viewerId,
        pathKind: "file",
        pane,
        pending: true,
        searchAllPanes: true,
        initialLine: 4,
        initialColumn: 2,
        uriFragment: "#section=example",
        signal: result.signal,
      });
      expect(pane.getActiveItem()).toBe(viewer);
      expect(pane.getPendingItem()).toBe(viewer);
      expect(other.getItems()).toEqual([]);
      for (const [, options] of canOpen.calls.allArgs()) {
        expect(options.openerOverrides).toBeUndefined();
        expect(options.openerOverride).toBeUndefined();
      }
      expect(open).not.toHaveBeenCalled();
      expect(host.isDestroyed()).toBe(true);
    });

    it("leaves another selected opener and later ordinary requests unchanged", async () => {
      const { open, viewer } = registerViewer();
      const override = jasmine.createSpy("request opening").and.resolveTo(null);
      let host = await openWith([overrideFor(override)]);
      await host.getModel().selectItemById("text-editor");
      await host.getModel().runAction("launcher:open-in-current-window");
      expect(lumine.workspace.getPaneItems().some((item) => item.getPath?.() === file)).toBe(true);
      expect(override).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();

      host = await service.open({ path: file });
      await host.getModel().selectItemById(viewerId);
      await host.getModel().runAction("launcher:open-in-current-window");

      expect(open).toHaveBeenCalledTimes(1);
      expect(lumine.workspace.paneForItem(viewer)).toBeDefined();
      expect(override).not.toHaveBeenCalled();
    });

    it("captures the callback and destination list before asynchronous path resolution", async () => {
      registerViewer();
      const stat = await fsPromises.stat(file);
      let release;
      spyOn(fsPromises, "stat").and.returnValue(new Promise((resolve) => (release = resolve)));
      const override = jasmine.createSpy("original request opening").and.resolveTo(null);
      const replacement = jasmine.createSpy("mutated request opening").and.resolveTo(null);
      const descriptor = overrideFor(override);
      const descriptors = [descriptor];
      const pending = openWith(descriptors);
      descriptor.open = replacement;
      descriptor.id = "text-editor";
      descriptor.destinations[0] = "detached-window";
      descriptors.length = 0;
      release(stat);
      const host = await pending;

      expect(openerActionNames(host.getModel())).toEqual(["launcher:open-in-current-window"]);
      await host.getModel().runAction("launcher:open-in-current-window");

      expect(override).toHaveBeenCalledTimes(1);
      expect(replacement).not.toHaveBeenCalled();
    });

    it("does not offer or fall through to an independent process for an overridden opener", async () => {
      const { open } = registerViewer();
      const override = jasmine.createSpy("request opening").and.resolveTo(null);
      const host = await openWith([
        overrideFor(override, ["current", "detached-window", "this-window"]),
      ]);
      const list = host.getModel();
      expect(openerActionNames(list)).toEqual([
        "launcher:open-in-current-window",
        "launcher:open-in-detached-window",
        "launcher:switch-project-and-open",
      ]);
      const context = main.pickers.get(host.window).context;
      const workspaceOpen = spyOn(lumine.workspace, "open").and.callThrough();

      await expectAsync(
        main.execute(context, list.getSelectedItem(), "new-window"),
      ).toBeRejectedWithError("Document Viewer cannot use this window destination.");

      expect(newWindow).not.toHaveBeenCalled();
      expect(workspaceOpen).not.toHaveBeenCalled();
      expect(override).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    });

    it("intersects callback destinations with the public opener's actual capabilities", async () => {
      registerViewer({ destinations: ["current"] });
      const override = jasmine.createSpy("request opening").and.resolveTo(null);
      const host = await openWith([
        overrideFor(override, ["current", "detached-window", "this-window"]),
      ]);

      expect(openerActionNames(host.getModel())).toEqual(["launcher:open-in-current-window"]);
      await host.getModel().runAction("launcher:open-in-current-window");
      expect(override).toHaveBeenCalledTimes(1);
      expect(detachedWindow).not.toHaveBeenCalled();
    });

    it("cannot introduce a new opener row when the request names no available public opener", async () => {
      const override = jasmine.createSpy("unregistered opening").and.resolveTo(null);
      const host = await openWith([
        { id: "launcher:unregistered", destinations: ["current"], open: override },
      ]);

      expect(
        host
          .getModel()
          .getItems()
          .some(({ id }) => id === "launcher:unregistered"),
      ).toBe(false);
      await host.getModel().runAction("launcher:open-in-current-window");
      expect(override).not.toHaveBeenCalled();
      expect(lumine.workspace.getActiveTextEditor().getPath()).toBe(file);
    });

    it("preserves unrelated edits when an override declines a detached opening", async () => {
      registerViewer();
      const { window, pane } = hiddenEditorWindow();
      const draft = lumine.workspace.buildTextEditor();
      const override = async () => {
        pane.activateItem(draft);
        draft.setText("unrelated draft");
        return null;
      };
      const host = await openWith([overrideFor(override, ["detached-window"])]);
      try {
        await host.getModel().runAction("launcher:open-in-detached-window");
        expect(window.destroy).not.toHaveBeenCalled();
        expect(window.show).toHaveBeenCalledTimes(1);
        expect(window.focus).not.toHaveBeenCalled();
        expect(pane.hasItem(draft)).toBeTrue();
        expect(draft.getText()).toBe("unrelated draft");
      } finally {
        draft.destroy();
      }
    });

    it("does not focus a window whose target changed while being shown", async () => {
      const { viewer } = registerViewer();
      const { window, pane } = hiddenEditorWindow();
      const draft = lumine.workspace.buildTextEditor();
      window.show.and.callFake(async () => pane.activateItem(draft));
      const host = await openWith([
        overrideFor((_uri, options) => lumine.workspace.open(viewer, options), ["detached-window"]),
      ]);
      await host.getModel().runAction("launcher:open-in-detached-window");
      expect(pane.getActiveItem()).toBe(draft);
      expect(window.show).toHaveBeenCalledTimes(1);
      expect(window.focus).not.toHaveBeenCalled();
      expect(window.destroy).not.toHaveBeenCalled();
    });

    it("opens an overridden viewer in the chosen detached pane before presenting its window", async () => {
      const { viewer, open } = registerViewer();
      const source = lumine.workspace.getActivePane();
      const { window, pane } = hiddenEditorWindow();
      const override = jasmine
        .createSpy("detached request opening")
        .and.callFake((uri, options) => {
          expect(window.show).not.toHaveBeenCalled();
          return lumine.workspace.open(viewer, options);
        });
      const host = await openWith([overrideFor(override, ["detached-window"])], { pane: source });
      expect(openerActionNames(host.getModel())).toEqual(["launcher:open-in-detached-window"]);

      const result = await confirmWithEnter(host);
      expect(result.command).toBe("launcher:open-in-detached-window");

      expect(override).toHaveBeenCalledOnceWith(file, {
        opener: viewerId,
        pathKind: "file",
        destination: "detached-window",
        pane,
        signal: result.signal,
      });
      expect(pane.getActiveItem()).toBe(viewer);
      expect(source.getItems()).toEqual([]);
      expect(window.show).toHaveBeenCalledTimes(1);
      expect(window.focus).toHaveBeenCalledTimes(1);
      expect(open).not.toHaveBeenCalled();
    });

    it("releases a real hidden window when a canceled override never answers", async () => {
      const { open } = registerViewer();
      detachedWindow.and.callThrough();
      lumine.workspace.releaseEditorWindow.and.callThrough();
      const pending = Promise.withResolvers();
      const began = Promise.withResolvers();
      const override = jasmine
        .createSpy("unfinished detached opening")
        .and.callFake((_uri, options) => {
          began.resolve(options);
          return pending.promise;
        });
      const host = await openWith([overrideFor(override, ["detached-window"])]);
      const execute = spyOn(main, "execute").and.callThrough();
      const action = host.getModel().runAction("launcher:open-in-detached-window");
      const { pane, signal } = await began.promise;
      const window = pane.getContainer().getWindow();
      const execution = execute.calls.mostRecent().returnValue;
      const settled = execution.catch((error) => error);

      try {
        expect(lumine.workspace.getWindows()).toContain(window);
        host.cancel();
        expect((await action).status).toBe("aborted");
        expect(signal.aborted).toBe(true);
        await conditionPromise(
          () => window.isDestroyed(),
          "the canceled override's hidden window to close",
          1500,
        );
        expect(lumine.workspace.getWindows()).not.toContain(window);
        expect((await settled).name).toBe("AbortError");
        expect(open).not.toHaveBeenCalled();

        pending.reject(new Error("Late override failure"));
        await timeoutPromise(0);
        expect(lumine.workspace.getWindows()).not.toContain(window);
      } finally {
        host.cancel();
        pending.resolve();
        await settled;
        if (!window.isDestroyed()) await lumine.workspace.releaseEditorWindow(window);
      }
    });

    it("uses the main destination pane after switching this window's project", async () => {
      const { viewer, open } = registerViewer();
      lumine.project.setPaths([scratch]);
      const setState = spyOn(lumine.project, "setState").and.resolveTo(false);
      const pane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
      const override = jasmine
        .createSpy("project request opening")
        .and.callFake((uri, options) => lumine.workspace.open(viewer, options));
      const host = await openWith([overrideFor(override, ["this-window"])]);

      expect(openerActionNames(host.getModel())).toEqual(["launcher:switch-project-and-open"]);
      const result = await confirmWithEnter(host);
      expect(result.command).toBe("launcher:switch-project-and-open");

      expect(setState).toHaveBeenCalledOnceWith([scratch]);
      expect(override).toHaveBeenCalledOnceWith(file, {
        opener: viewerId,
        pathKind: "file",
        pane,
        signal: result.signal,
      });
      expect(pane.getActiveItem()).toBe(viewer);
      expect(open).not.toHaveBeenCalled();
    });

    it("keeps a failed callback's picker available and never retries the workspace opener", async () => {
      const { open } = registerViewer();
      const override = jasmine
        .createSpy("failed request opening")
        .and.rejectWith(new Error("Viewer failed"));
      const host = await openWith([overrideFor(override)]);
      const workspaceOpen = spyOn(lumine.workspace, "open").and.callThrough();

      await expectAsync(
        host.getModel().runAction("launcher:open-in-current-window"),
      ).toBeRejectedWithError("Viewer failed");

      expect(host.isDestroyed()).toBe(false);
      expect(workspaceOpen).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(lumine.workspace.getPaneItems()).toEqual([]);
    });

    for (const value of [null, undefined]) {
      it(`does not fall back to the public opener when an override returns ${value}`, async () => {
        const { open } = registerViewer();
        const override = jasmine.createSpy("empty request opening").and.resolveTo(value);
        const host = await openWith([overrideFor(override)]);
        const workspaceOpen = spyOn(lumine.workspace, "open").and.callThrough();

        await host.getModel().runAction("launcher:open-in-current-window");

        expect(override).toHaveBeenCalledTimes(1);
        expect(workspaceOpen).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();
      });
    }

    it("rejects an overridden opener that disappears before the selected action", async () => {
      const { lease, open } = registerViewer();
      const override = jasmine.createSpy("retired request opening").and.resolveTo(null);
      const host = await openWith([overrideFor(override)]);
      lease.dispose();

      await expectAsync(
        host.getModel().runAction("launcher:open-in-current-window"),
      ).toBeRejectedWithError("The selected opener is no longer available.");

      expect(override).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(host.isDestroyed()).toBe(false);
    });

    for (const retirement of ["cancellation", "deactivation"]) {
      it(`passes the action's cancellation to an unfinished callback on ${retirement}`, async () => {
        const { open } = registerViewer();
        let release, started;
        const pending = new Promise((resolve) => (release = resolve));
        const began = new Promise((resolve) => (started = resolve));
        const override = jasmine
          .createSpy("unfinished request opening")
          .and.callFake((uri, options) => {
            started(options);
            return pending;
          });
        const host = await openWith([overrideFor(override)]);
        const execute = spyOn(main, "execute").and.callThrough();
        const action = host.getModel().runAction("launcher:open-in-current-window");
        const options = await began;
        if (retirement === "deactivation") await lumine.packages.deactivatePackage("launcher");
        else host.cancel();
        const result = await action;

        expect(result.status).toBe("aborted");
        expect(options.signal).toBe(result.signal);
        expect(options.signal.aborted).toBe(true);
        release(null);
        await expectAsync(execute.calls.mostRecent().returnValue).toBeRejectedWithError(
          "Opening was cancelled.",
        );
        expect(open).not.toHaveBeenCalled();
        expect(lumine.workspace.getPaneItems()).toEqual([]);
        expect(host.isDestroyed()).toBe(true);
      });
    }

    it("rechecks public provider retirement after awaiting a detached window", async () => {
      const { lease } = registerViewer();
      const source = lumine.workspace.getActivePane();
      const { window, pane } = hiddenEditorWindow();
      let release;
      detachedWindow.and.returnValue(new Promise((resolve) => (release = resolve)));
      const override = jasmine.createSpy("retired request opening").and.resolveTo(null);
      const host = await openWith([overrideFor(override, ["detached-window"])], { pane: source });
      const action = host.getModel().runAction("launcher:open-in-detached-window");
      await conditionPromise(() => detachedWindow.calls.count() === 1);
      lease.dispose();
      release(window);

      await expectAsync(action).toBeRejectedWithError(
        "The selected opener is no longer available.",
      );
      expect(override).not.toHaveBeenCalled();
      expect(window.destroy).toHaveBeenCalledTimes(1);
      expect(window.show).not.toHaveBeenCalled();
      expect(pane.isDestroyed()).toBe(true);
      expect(source.isDestroyed()).toBe(false);
      expect(host.isDestroyed()).toBe(false);
    });

    it("rejects malformed override requests before selecting or opening a resource", async () => {
      const open = jasmine.createSpy("invalid request opening");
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
      const notification = spyOn(lumine.notifications, "addError");
      const native = spyOn(lumine.workspace.getMainWindow(), "showOpenDialog");
      for (const descriptors of malformed) {
        expect(await openWith(descriptors)).toBeUndefined();
      }
      expect(await service.open({ openerOverrides: [valid] })).toBeUndefined();
      expect(await openWith([valid], { project: { paths: [folder] } })).toBeUndefined();
      expect(notification).toHaveBeenCalledTimes(malformed.length + 2);
      expect(native).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(main.requests.size).toBe(0);
      expect(main.pickers.size).toBe(0);
    });

    it("rejects a directory override without offering directory actions", async () => {
      const override = jasmine.createSpy("directory request opening").and.resolveTo(null);
      const notification = spyOn(lumine.notifications, "addWarning");

      expect(await openWith([overrideFor(override)], { path: folder })).toBeUndefined();

      expect(notification).toHaveBeenCalledOnceWith(
        "Opener overrides require an explicit file path.",
      );
      expect(override).not.toHaveBeenCalled();
      expect(main.requests.size).toBe(0);
      expect(main.pickers.size).toBe(0);
    });
  });
});
