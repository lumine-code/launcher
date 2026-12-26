const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { CompositeDisposable } = require("lumine");
const {
  createOpenFixture,
  primaryClick,
  actionNames,
  clickChoice,
  confirmWithEnter,
} = require("../helpers/open");

describe("System openers", () => {
  let fixture;
  beforeEach(async (t) => {
    fixture = await createOpenFixture(t);
  });
  afterEach(() => fixture?.dispose());

  for (const id of ["open-external", "open-external:show"]) {
    it(`does not fall back to the primary action for Cmd/Ctrl-click or Alt-click on ${id}`, async (t) => {
      const open = t.mock.method(fixture.external, "openExternal", async () => "");
      const showInFolder = t.mock.method(fixture.external, "showInFolder", async () => "");
      const host = await fixture.show();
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
      assert.equal(fixture.newWindow.mock.callCount(), 0);
      assert.equal(fixture.detachedWindow.mock.callCount(), 0);
      assert.deepEqual(lumine.workspace.getPaneItems(), []);
    });

    it(`keeps a folder Shift-click on ${id} unavailable without running the primary action`, async (t) => {
      fixture.selected = [fixture.folder];
      const open = t.mock.method(fixture.external, "openExternal", async () => "");
      const showInFolder = t.mock.method(fixture.external, "showInFolder", async () => "");
      const host = await fixture.show();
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
      assert.equal(fixture.newWindow.mock.callCount(), 0);
      assert.equal(fixture.detachedWindow.mock.callCount(), 0);
    });

    it(`confirms a folder's ${id} as its own current action without opening a window`, async (t) => {
      fixture.selected = [fixture.folder];
      const open = t.mock.method(fixture.external, "openExternal", async () => "");
      const showInFolder = t.mock.method(fixture.external, "showInFolder", async () => "");
      const host = await fixture.show();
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
      assert.deepEqual(globalThis.callArgs(requested), [[fixture.folder]]);
      assert.equal(other.mock.callCount(), 0);
      assert.equal(fixture.newWindow.mock.callCount(), 0);
      assert.equal(fixture.detachedWindow.mock.callCount(), 0);
      assert.deepEqual(lumine.project.getPaths(), []);
    });
  }

  for (const [id, method] of [
    ["open-external", "openExternal"],
    ["open-external:show", "showInFolder"],
  ]) {
    it(`offers only current opening for ${id} and never creates a window`, async (t) => {
      const action = t.mock.method(fixture.external, method, async () => "");
      const host = await fixture.show();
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
      assert.equal(fixture.newWindow.mock.callCount(), 0);
      assert.equal(fixture.detachedWindow.mock.callCount(), 0);
      assert.equal((await list.runAction("launcher:run-action")).status, "success");
      assert.deepEqual(globalThis.callArgs(action), [[fixture.file]]);
      assert.deepEqual(lumine.workspace.getPaneItems(), []);
    });
  }

  for (const [id, description] of [
    ["open-external", "Open the file or folder with its default application."],
    ["open-external:show", "Select the file or folder in the system file manager."],
  ]) {
    it(`shows the provider's name and description for ${id} in Actions`, async () => {
      const host = await fixture.show();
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
    lumine.shell.openPath.mock.mockImplementation(() => shell.promise);
    const host = await fixture.show();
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
      assert.equal(fixture.main.operations.size, 1);

      const next = await fixture.show();
      await next.getModel().selectItemById("text-editor");
      const internal = next.getModel().confirmSelection();
      await conditionPromise(
        () => lumine.workspace.getTextEditors().some((editor) => editor.getPath() === fixture.file),
        "Text Editor opening before the system replies",
      );
      assert.equal((await internal).status, "success");
      assert.equal(fixture.main.operations.size, 1);
    } finally {
      shell.resolve("");
      await external;
      await conditionPromise(() => fixture.main.operations.size === 0, "system opening cleanup");
    }
  });

  it("reports a failed system action after the picker closes", async (t) => {
    const shell = Promise.withResolvers();
    lumine.shell.showItemInFolder.mock.mockImplementation(() => shell.promise);
    const error = t.mock.method(lumine.notifications, "addError", () => {});
    const host = await fixture.show();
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
    assert.deepEqual(globalThis.callArgs(error), [
      [
        "Unable to run the system opening action.",
        {
          detail: "The system could not reveal the file",
          dismissable: true,
        },
      ],
    ]);
  });

  it("lets an accepted system opening finish after Launcher deactivates", async (t) => {
    const reply = Promise.withResolvers();
    lumine.shell.openPath.mock.mockImplementation(() => reply.promise);
    const open = t.mock.method(fixture.external, "openExternal");
    const host = await fixture.show();
    const list = host.getModel();
    await list.selectItemById("open-external");
    const action = list.confirmSelection();
    try {
      await conditionPromise(
        () => host.isDestroyed() && lumine.shell.openPath.mock.callCount() > 0,
        "External opening handed to the system",
      );
      assert.equal((await action).status, "success");
      assert.deepEqual(globalThis.callArgs(open), [[fixture.file]]);
      const finish = t.mock.fn();
      const opening = open.mock.calls.at(-1).result.then(finish);

      await lumine.packages.deactivatePackage("launcher");
      assert.equal(finish.mock.callCount(), 0);

      reply.resolve("");
      await opening;
      assert.deepEqual(globalThis.callArgs(finish), [[""]]);
    } finally {
      reply.resolve("");
    }
  });
});
