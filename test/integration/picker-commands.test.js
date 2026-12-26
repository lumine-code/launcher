const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { createOpenFixture } = require("../helpers/open");

describe("Picker commands and explicit paths", () => {
  let fixture;
  beforeEach(async (t) => {
    fixture = await createOpenFixture(t);
  });
  afterEach(() => fixture?.dispose());

  it("registers picker commands and a resource wrapper at workspace scope", () => {
    const names = lumine.commands
      .findCommands({ target: lumine.workspace.getElement() })
      .map(({ name }) => name)
      .filter((name) => name.startsWith("launcher:"));
    assert.deepEqual(names.sort(), ["launcher:new", "launcher:open", "launcher:open-resource"]);
  });

  it("handles a picker command once with its selected opener without bubbling to the workspace default", async (t) => {
    fixture.registerViewer(t);
    const host = await fixture.show();
    const list = host.getModel();
    await list.selectItemById("text-editor");
    const execute = t.mock.method(fixture.main, "execute", async () => {});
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
    const host = await fixture.show();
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
    const editor = await lumine.workspace.open(fixture.otherFile, { opener: "text-editor" });
    const host = await fixture.main.openResource({ target: editor.getElement() });
    const open = t.mock.method(lumine.workspace, "open");
    await host.getModel().runAction("launcher:open-in-current-window");

    assert.equal(open.mock.calls.at(-1).arguments[0], fixture.otherFile);
  });

  it("selects a file before showing global Open and preserves the pane captured before the dialog", async (t) => {
    const window = lumine.workspace.getMainWindow();
    const pane = window.getEditorContainer().getActivePane();
    const { promise, resolve: complete } = Promise.withResolvers();
    const choose = t.mock.method(window, "showOpenDialog", () => promise);
    const present = t.mock.method(lumine.workspace, "addSelectList");
    const focused = await lumine.workspace.open(fixture.file);
    const pending = fixture.main.open({ target: focused.getElement() });
    await conditionPromise(() => choose.mock.callCount() > 0);
    assert.equal(present.mock.callCount(), 0);
    assert.equal(fixture.main.pickers.size, 0);
    const another = pane.splitRight();
    another.activate();
    complete({ canceled: false, filePaths: [fixture.otherFile] });
    const host = await pending;
    assert.equal(fixture.main.pickers.get(window).host, host);
    assert.equal(host.getModel().getSelectedItem().id, "text-editor");
    assert.deepEqual(
      host
        .getModel()
        .getItems()
        .map(({ id }) => id),
      ["text-editor", "open-external", "open-external:show"],
    );
    await host.getModel().runAction("launcher:open-in-current-window");
    assert.deepEqual(globalThis.callArgs(choose), [[{ title: "Open", properties: ["openFile"] }]]);
    assert.equal(
      pane.getItems().some((item) => item.getPath?.() === fixture.otherFile),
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

    assert.equal(await fixture.main.open({ target: lumine.workspace.getElement() }), undefined);
    assert.equal(present.mock.callCount(), 0);
    assert.equal(fixture.main.pickers.size, 0);
    assert.equal(fixture.main.requests.size, 0);
  });

  it("opens an explicit selected path in the captured pane and preserves its cursor position", async () => {
    const original = lumine.workspace.getActivePane();
    const another = original.splitRight();
    another.activate();
    const host = await fixture.main.open({
      target: lumine.workspace.getElement(),
      detail: { path: fixture.file, pane: original, initialLine: 0, initialColumn: 3 },
    });
    await host.getModel().runAction("launcher:open-in-current-window");

    const editor = original.getItems().find((item) => item.getPath?.() === fixture.file);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [0, 3]);
    assert.deepEqual(another.getItems(), []);
  });

  it("normalizes an explicit file URL and carries its fragment to the selected viewer", async (t) => {
    const { open } = fixture.registerViewer(t);
    const uri = pathToFileURL(fixture.file);
    uri.hash = "nameddest=GROUP";
    const host = await fixture.main.open({ target: fixture.row, detail: { path: uri.href } });
    await host.getModel().runAction("launcher:open-in-current-window");

    assert.equal(open.mock.calls.at(-1).arguments[0], fixture.file);
    assert.equal(open.mock.calls.at(-1).arguments[1].uriFragment, "#nameddest=GROUP");
  });

  it("carries explicit viewer positions and fragments when requesting a new window", async () => {
    const host = await fixture.main.open({
      target: fixture.row,
      detail: {
        path: fixture.file,
        initialLine: 12,
        initialColumn: 3,
        uriFragment: "#nameddest=GROUP",
      },
    });
    await host.getModel().runAction("launcher:open-in-new-window");

    assert.partialDeepStrictEqual(fixture.newWindow.mock.calls.at(-1).arguments[1], {
      opener: "text-editor",
      initialLine: 12,
      initialColumn: 3,
      uriFragment: "#nameddest=GROUP",
    });
  });

  it("resolves Alt-Enter on the tree view to the shared chooser", () => {
    const bindings = lumine.keymaps.findKeyBindings({
      target: fixture.row,
      keystrokes: "alt-enter",
    });
    assert.equal(bindings[0]?.command, "launcher:open-resource");
  });

  it("keeps the chooser alive when a suspended action menu reports an opener failure", async (t) => {
    const { open } = fixture.registerViewer(t);
    open.mock.mockImplementation(async () => {
      throw new Error("The viewer failed to open");
    });
    const host = await fixture.show();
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
    fixture.selected = [];
    await fixture.show();
    assert.equal(warning.mock.callCount(), 0);
    fixture.selected = [fixture.file, fixture.otherFile];
    await fixture.show();
    assert.equal(warning.mock.callCount(), 1);
    const editor = await lumine.workspace.open();
    await fixture.main.openResource({ target: editor.getElement() });
    assert.equal(warning.mock.callCount(), 2);
    assert.equal(catalog.mock.callCount(), 0);
  });

  it("removes only the retired tree selection provider edge", async (t) => {
    const first = fixture.main.consumeTreeViewSelection({ selectedPaths: () => [fixture.file] });
    const second = fixture.main.consumeTreeViewSelection({
      selectedPaths: () => [fixture.otherFile],
    });
    fixture.leases.add(first, second);
    first.dispose();
    const host = await fixture.show();
    const open = t.mock.method(lumine.workspace, "open");
    await host.getModel().runAction("launcher:open-in-current-window");

    assert.equal(open.mock.calls.at(-1).arguments[0], fixture.otherFile);
  });

  it("does not let an old provider lease retire the new package generation's selection", async (t) => {
    const oldLease = fixture.main.consumeTreeViewSelection({ selectedPaths: () => [fixture.file] });
    fixture.leases.add(oldLease);
    await lumine.packages.deactivatePackage("launcher");
    fixture.main = (await lumine.packages.activatePackage("launcher")).mainModule;
    fixture.leases.add(
      fixture.main.consumeTreeViewSelection({ selectedPaths: () => [fixture.otherFile] }),
    );
    oldLease.dispose();
    const host = await fixture.show();
    const open = t.mock.method(lumine.workspace, "open");
    await host.getModel().runAction("launcher:open-in-current-window");

    assert.equal(open.mock.calls.at(-1).arguments[0], fixture.otherFile);
  });
});
