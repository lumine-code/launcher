const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { createOpenFixture, clickChoice } = require("../helpers/open");

describe("Choosing a file opener", () => {
  let fixture;
  beforeEach(async (t) => {
    fixture = await createOpenFixture(t);
  });
  afterEach(() => fixture?.dispose());

  it("puts the actual default first and marks only that row", async (t) => {
    fixture.registerViewer(t);
    const host = await fixture.show();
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
    assert.equal(host.window, lumine.workspace.getWindowForElement(fixture.tree));
  });

  it("marks Open Externally as default when automatic external opening is enabled", async () => {
    lumine.config.set("open-external.flag", true);
    const host = await fixture.show();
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
    fixture.registerViewer(t);
    const originalPane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
    const host = await fixture.show();
    const list = host.getModel();
    fixture.selected = [fixture.otherFile];
    const otherPane = originalPane.splitRight();
    otherPane.activate();
    await list.selectItemById("text-editor");
    const result = await list.runAction("launcher:open-in-current-window");

    assert.equal(result.status, "success");
    const editor = originalPane.getItems().find((item) => item.getPath?.() === fixture.file);
    assert.equal(editor?.getText(), "first document\n");
    assert.deepEqual(otherPane.getItems(), []);
    assert.equal(host.isDestroyed(), true);
    assert.equal(fixture.newWindow.mock.callCount(), 0);
    assert.equal(fixture.detachedWindow.mock.callCount(), 0);
  });

  for (const allowPending of [true, false]) {
    it(`respects pending configuration ${allowPending} for default opening`, async () => {
      lumine.config.set("core.allowPendingPaneItems", allowPending);
      const host = await fixture.show();
      await host.getModel().runAction("launcher:open-in-current-window");
      const pane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
      const editor = pane.getItems().find((item) => item.getPath?.() === fixture.file);

      assert.notEqual(editor, undefined);
      assert.equal(pane.getPendingItem() === editor, allowPending);
      assert.equal(lumine.config.get("core.allowPendingPaneItems"), allowPending);
    });
  }

  it("opens the selected viewer in an independent project window", async (t) => {
    const { open } = fixture.registerViewer(t, { isDefaultEligible: () => false });
    const host = await fixture.show();
    assert.equal(host.getModel().getSelectedItem().id, "text-editor");
    await host.getModel().selectItemById("launcher:spec-viewer");
    const result = await host.getModel().runAction("launcher:open-in-new-window");

    assert.equal(result.status, "success");
    assert.deepEqual(globalThis.callArgs(fixture.newWindow), [
      [
        fixture.file,
        {
          opener: "launcher:spec-viewer",
          pathKind: "file",
          signal: result.signal,
        },
      ],
    ]);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(fixture.detachedWindow.mock.callCount(), 0);
    assert.equal(host.isDestroyed(), true);
  });

  it("opens the selected viewer before showing and focusing a detached window", async (t) => {
    const { viewer, open } = fixture.registerViewer(t, { isDefaultEligible: () => false });
    const { window, pane } = fixture.hiddenEditorWindow(t);
    let openWhenShown;
    window.show.mock.mockImplementation(async () => {
      openWhenShown = open.mock.callCount();
    });
    const host = await fixture.show();
    assert.equal(host.getModel().getSelectedItem().id, "text-editor");
    await host.getModel().selectItemById("launcher:spec-viewer");
    const workspaceOpen = t.mock.method(lumine.workspace, "open");
    const result = await host.getModel().runAction("launcher:open-in-detached-window");

    assert.equal(result.status, "success");
    assert.deepEqual(globalThis.callArgs(fixture.detachedWindow), [[{ show: false }]]);
    assert.equal(open.mock.callCount(), 1);
    const [openedPath, options] = open.mock.calls.at(-1).arguments;
    assert.equal(openedPath, fixture.file);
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
    assert.equal(fixture.newWindow.mock.callCount(), 0);
  });

  it("opens Text Editor in an explicit detached window even with file reuse enabled", async (t) => {
    lumine.config.set("core.reuseOpenFilesAcrossPanes", true);
    const { open } = fixture.registerViewer(t);
    const source = lumine.workspace.getActivePane();
    const existing = await lumine.workspace.open(fixture.file, {
      pane: source,
      opener: "text-editor",
    });
    const { pane } = fixture.hiddenEditorWindow(t);
    const host = await fixture.show();
    await host.getModel().selectItemById("text-editor");
    const result = await host.getModel().runAction("launcher:open-in-detached-window");

    assert.equal(result.status, "success");
    assert.deepEqual(source.getItems(), [existing]);
    assert.equal(pane.getItems()[0].getText(), "first document\n");
    assert.equal(open.mock.callCount(), 0);
  });

  it("keeps a plain click on a label opening the clicked opener in the current pane", async (t) => {
    const { viewer, open } = fixture.registerViewer(t, { isDefaultEligible: () => false });
    const host = await fixture.show();
    const originalPane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
    assert.equal(host.getModel().getSelectedItem().id, "text-editor");
    const { result } = await clickChoice(host, "launcher:spec-viewer", {}, ".primary-text");

    assert.equal(result.status, "success");
    assert.equal(result.command, "launcher:open-in-current-window");
    assert.equal(open.mock.callCount(), 1);
    assert.ok(originalPane.getItems().includes(viewer));
    assert.equal(fixture.newWindow.mock.callCount(), 0);
    assert.equal(fixture.detachedWindow.mock.callCount(), 0);
    assert.equal(host.isDestroyed(), true);
  });

  it("replaces the current project with the selected file's parent before opening its viewer", async (t) => {
    const { viewer, open } = fixture.registerViewer(t);
    lumine.project.setPaths([fixture.folder]);
    const host = await fixture.show();
    const result = await host.getModel().runAction("launcher:switch-project-and-open");

    assert.equal(result.status, "success");
    assert.deepEqual(lumine.project.getPaths(), [fixture.scratch]);
    assert.notEqual(lumine.workspace.paneForItem(viewer), undefined);
    assert.equal(open.mock.calls.at(-1).arguments[1].opener, "launcher:spec-viewer");
    assert.equal(fixture.newWindow.mock.callCount(), 0);
    assert.equal(fixture.detachedWindow.mock.callCount(), 0);
  });
});
