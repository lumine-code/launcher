const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  createOpenFixture,
  primaryClick,
  choiceRow,
  clickChoice,
  confirmWithEnter,
} = require("../helpers/open");

describe("Pointer modifiers and picker focus", () => {
  let fixture;
  beforeEach(async (t) => {
    fixture = await createOpenFixture(t);
  });
  afterEach(() => fixture?.dispose());

  it("opens a nonselected nondefault opener exactly once on Cmd/Ctrl-click", async (t) => {
    const { open } = fixture.registerViewer(t, { isDefaultEligible: () => false });
    const host = await fixture.show();
    assert.equal(host.getModel().getSelectedItem().id, "text-editor");
    const { click, result } = await clickChoice(host, "launcher:spec-viewer", primaryClick);

    assert.equal(click.defaultPrevented, true);
    assert.equal(result.status, "success");
    assert.equal(result.command, "launcher:open-in-new-window");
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
    assert.deepEqual(lumine.workspace.getPaneItems(), []);
  });

  it("Alt-clicks Text Editor into one detached pane while another viewer is default", async (t) => {
    const { open } = fixture.registerViewer(t);
    const { pane, window } = fixture.hiddenEditorWindow(t);
    const host = await fixture.show();
    assert.equal(host.getModel().getSelectedItem().id, "launcher:spec-viewer");
    const { result } = await clickChoice(host, "text-editor", { altKey: true }, ".primary-text");

    assert.equal(result.status, "success");
    assert.equal(result.command, "launcher:open-in-detached-window");
    assert.deepEqual(globalThis.callArgs(fixture.detachedWindow), [[{ show: false }]]);
    assert.equal(pane.getItems().length, 1);
    assert.equal(pane.getItems()[0].getPath(), fixture.file);
    assert.equal(pane.getItems()[0].getText(), "first document\n");
    assert.equal(window.show.mock.callCount(), 1);
    assert.equal(window.focus.mock.callCount(), 1);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(fixture.newWindow.mock.callCount(), 0);
  });

  it("only selects the opener when Alt and Cmd/Ctrl are held without an Enter binding", async (t) => {
    fixture.registerViewer(t);
    const host = await fixture.show();
    const list = host.getModel();
    assert.equal(list.getSelectedItem().id, "launcher:spec-viewer");
    const execute = t.mock.method(fixture.main, "execute", async () => {});
    const action = t.mock.fn();
    fixture.leases.add(list.onDidFinishAction(action));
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
    fixture.selected = [fixture.folder];
    const host = await fixture.show();
    const list = host.getModel();
    const action = t.mock.fn();
    fixture.leases.add(list.onDidStartAction(action));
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
    assert.equal(fixture.newWindow.mock.callCount(), 0);
    assert.equal(fixture.detachedWindow.mock.callCount(), 0);
  });

  it("switches projects on Alt-click even when a different opener was selected", async () => {
    fixture.selected = [fixture.folder];
    const host = await fixture.show();
    await host.getModel().selectItemById("open-external");
    const { result } = await clickChoice(host, "project-folder", { altKey: true });
    assert.equal(result.command, "launcher:switch-project-in-this-window");
    assert.deepEqual(lumine.project.getPaths(), [fixture.folder]);
    assert.equal(fixture.newWindow.mock.callCount(), 0);
    assert.equal(fixture.detachedWindow.mock.callCount(), 0);
  });

  for (const confirmation of ["plain click", "Enter"]) {
    it(`opens Project Root in one new window on ${confirmation}`, async () => {
      fixture.selected = [fixture.folder];
      const host = await fixture.show();
      const result =
        confirmation === "Enter"
          ? await confirmWithEnter(host)
          : (await clickChoice(host, "project-folder", {}, ".primary-text")).result;

      assert.equal(result.status, "success");
      assert.equal(result.command, "launcher:open-in-new-window");
      assert.deepEqual(globalThis.callArgs(fixture.newWindow), [
        [
          fixture.folder,
          {
            opener: "project-folder",
            pathKind: "directory",
            signal: result.signal,
          },
        ],
      ]);
      assert.deepEqual(lumine.project.getPaths(), []);
      assert.equal(fixture.detachedWindow.mock.callCount(), 0);
      assert.equal(lumine.shell.openPath.mock.callCount(), 0);
      assert.equal(host.isDestroyed(), true);
    });
  }

  it("only selects a file opener on Shift-click without a Shift-Enter binding", async (t) => {
    const { viewer, open } = fixture.registerViewer(t, { isDefaultEligible: () => false });
    const host = await fixture.show();
    const list = host.getModel();
    const action = t.mock.fn();
    fixture.leases.add(list.onDidFinishAction(action));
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
    assert.equal(fixture.newWindow.mock.callCount(), 0);
    assert.equal(fixture.detachedWindow.mock.callCount(), 0);
    assert.equal(host.isVisible(), true);
  });

  it("enables window shortcuts only for the selected folder opener's destinations", async (t) => {
    fixture.selected = [fixture.folder];
    fixture.registerViewer(t, {
      pathKinds: ["directory"],
      canOpen: () => true,
      isDefaultEligible: () => false,
    });
    const host = await fixture.show();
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

  it("handles a filtered badge click and removes modifier listeners from rerendered and destroyed rows", async (t) => {
    fixture.registerViewer(t);
    const host = await fixture.show();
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
    assert.equal(fixture.newWindow.mock.callCount(), 1);
    assert.equal(dispatch.mock.calls.at(0).arguments[0], list.getElement());
    assert.equal(dispatch.mock.calls.at(0).arguments[1], "launcher:open-in-new-window");
    assert.equal(host.isDestroyed(), true);
    const cancelledHost = await fixture.show();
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
    assert.equal(fixture.detachedWindow.mock.callCount(), 0);
  });
});
