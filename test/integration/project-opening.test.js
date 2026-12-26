const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsPromises = require("node:fs/promises");
const path = require("node:path");
const { createOpenFixture, actionNames, choiceRow, confirmWithEnter } = require("../helpers/open");

describe("Project folders and launch modes", () => {
  let fixture;
  beforeEach(async (t) => {
    fixture = await createOpenFixture(t);
  });
  afterEach(() => fixture?.dispose());

  it("lists a single searchable Project Root with the default badge", async () => {
    fixture.selected = [fixture.folder];
    const host = await fixture.show();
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
      fixture.selected = [fixture.folder];
      const host = await fixture.show();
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
        assert.equal(fixture.newWindow.mock.callCount(), 1);
        assert.deepEqual(lumine.project.getPaths(), []);
      } else {
        assert.equal(fixture.newWindow.mock.callCount(), 0);
        assert.deepEqual(lumine.project.getPaths(), [fixture.folder]);
      }
      assert.equal(fixture.detachedWindow.mock.callCount(), 0);
    });
  }

  for (const kind of ["file", "directory"]) {
    it(`offers each ${kind} viewer destination once and opens locally by default`, async (t) => {
      const target = kind === "file" ? fixture.file : fixture.folder;
      fixture.selected = [target];
      const { viewer, open } = fixture.registerViewer(t, {
        pathKinds: [kind],
        canOpen: () => true,
        isDefaultEligible: () => false,
      });
      const pane = lumine.workspace.getCenter().getActivePane();
      const host = await fixture.show();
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
      assert.equal(fixture.newWindow.mock.callCount(), 0);
      assert.equal(fixture.detachedWindow.mock.callCount(), 0);
    });
  }

  it("keeps the existing project when the folder switch is cancelled", async (t) => {
    lumine.project.setPaths([fixture.scratch]);
    fixture.selected = [fixture.folder];
    const confirmClose = t.mock.method(lumine.workspace, "confirmClose", async () => false);
    const host = await fixture.show();
    await host.getModel().runAction("launcher:switch-project-in-this-window");

    assert.equal(confirmClose.mock.callCount(), 1);
    assert.deepEqual(lumine.project.getPaths(), [fixture.scratch]);
    assert.equal(fixture.newWindow.mock.callCount(), 0);
    assert.equal(fixture.detachedWindow.mock.callCount(), 0);
  });

  it("validates the first project folder only once when preparing a request", async (t) => {
    const secondFolder = path.join(fixture.scratch, "another-project");
    fs.mkdirSync(secondFolder);
    const stat = t.mock.method(fsPromises, "stat");
    const context = await fixture.main.resolveContext({
      target: fixture.row,
      detail: { project: { paths: [fixture.folder, secondFolder] } },
    });
    assert.equal(context.path, fixture.folder);
    assert.equal(
      ((item) => item.size ?? item.length ?? Object.keys(item).length)(
        globalThis.callArgs(stat).filter(([entry]) => entry === fixture.folder),
      ),
      1,
    );
    assert.equal(
      ((item) => item.size ?? item.length ?? Object.keys(item).length)(
        globalThis.callArgs(stat).filter(([entry]) => entry === secondFolder),
      ),
      1,
    );
  });

  it("preserves every project folder and launch mode in a new project window", async (t) => {
    const secondFolder = path.join(fixture.scratch, "another-project");
    fs.mkdirSync(secondFolder);
    t.mock.method(lumine.window, "isDevMode", () => true);
    t.mock.method(lumine.window, "isSafeMode", () => true);
    const host = await fixture.main.open({
      target: fixture.row,
      detail: { project: { paths: [fixture.folder, secondFolder], devMode: true, safeMode: true } },
    });
    const list = host.getModel();
    assert.deepEqual(
      list.getItems().map((item) => list.getItemId(item)),
      ["project-folder", "open-external", "open-external:show"],
    );
    assert.equal(list.getSelectedItem().id, "project-folder");
    await list.runAction("launcher:open-in-new-window");

    assert.deepEqual(globalThis.callArgs(lumine.application.openWindow), [
      [
        {
          pathsToOpen: [fixture.folder, secondFolder],
          devMode: true,
          safeMode: true,
          newWindow: true,
          reuseEmptyWindow: false,
        },
      ],
    ]);
    assert.equal(fixture.newWindow.mock.callCount(), 0);
    assert.deepEqual(lumine.project.getPaths(), []);
  });

  for (const [mode, isAvailable] of [
    ["devMode", "isDevMode"],
    ["safeMode", "isSafeMode"],
  ]) {
    it(`requires a new window when the current window does not support requested ${mode}`, async (t) => {
      t.mock.method(lumine.window, isAvailable, () => false);
      const target = {
        target: fixture.row,
        detail: { project: { paths: [fixture.folder], [mode]: true } },
      };
      const host = await fixture.main.open(target);
      const list = host.getModel();
      assert.deepEqual(
        list.getItems().map((item) => list.getItemId(item)),
        ["project-folder", "open-external", "open-external:show"],
      );
      assert.ok(!actionNames(list).includes("launcher:switch-project-in-this-window"));
      const context = fixture.main.pickers.get(host.window).context;

      await assert.rejects(
        fixture.main.execute(context, { id: "project-folder" }, "this-window"),
        (error) =>
          error instanceof Error &&
          error.message === "This project requires a new window for its requested launch modes.",
      );

      assert.equal(lumine.application.openWindow.mock.callCount(), 0);
      assert.equal(fixture.newWindow.mock.callCount(), 0);
      assert.deepEqual(lumine.project.getPaths(), []);
    });
  }

  it("restores all project folders in this window and reveals all roots through the system action", async () => {
    const secondFolder = path.join(fixture.scratch, "another-project");
    fs.mkdirSync(secondFolder);
    const target = {
      target: fixture.row,
      detail: { project: { paths: [fixture.folder, secondFolder] } },
    };
    let host = await fixture.main.open(target);
    await host.getModel().runAction("launcher:switch-project-in-this-window");

    assert.deepEqual(lumine.project.getPaths(), [fixture.folder, secondFolder]);

    host = await fixture.main.open(target);
    await host.getModel().selectItemById("open-external:show");
    await host.getModel().runAction("launcher:run-action");

    await conditionPromise(() => fixture.main.operations.size === 0, "both project roots revealed");
    assert.deepEqual(globalThis.callArgs(lumine.shell.showItemInFolder), [
      [fixture.folder],
      [secondFolder],
    ]);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
  });

  for (const opener of ["open-external", "open-external:show"]) {
    it(`finishes each project root before dispatching the next ${opener} action`, async (t) => {
      const secondFolder = path.join(fixture.scratch, "another-project");
      fs.mkdirSync(secondFolder);
      const context = await fixture.main.resolveContext({
        target: fixture.row,
        detail: { project: { paths: [fixture.folder, secondFolder] } },
      });
      const { promise: first, resolve: release } = Promise.withResolvers();
      const { promise: began, resolve: started } = Promise.withResolvers();
      const open = t.mock.method(lumine.workspace, "open", (uri) => {
        if (uri === fixture.folder) {
          started();
          return first;
        }
        return Promise.resolve("second result");
      });
      const pending = fixture.main.execute(context, { id: opener }, "current");
      await began;
      assert.deepEqual(
        open.mock.calls.map((call) => call.arguments[0]),
        [fixture.folder],
      );
      release("first result");
      assert.deepEqual(await pending, ["first result", "second result"]);
      assert.deepEqual(
        open.mock.calls.map((call) => call.arguments[0]),
        [fixture.folder, secondFolder],
      );
    });
  }

  for (const retirement of ["cancellation", "deactivation", "window closure"]) {
    it(`does not dispatch another project root after ${retirement} during the first action`, async (t) => {
      const secondFolder = path.join(fixture.scratch, "another-project");
      fs.mkdirSync(secondFolder);
      const context = await fixture.main.resolveContext({
        target: fixture.row,
        detail: { project: { paths: [fixture.folder, secondFolder] } },
      });
      const { promise: first, resolve: release } = Promise.withResolvers();
      const { promise: began, resolve: started } = Promise.withResolvers();
      const open = t.mock.method(lumine.workspace, "open", (uri) => {
        if (uri === fixture.folder) {
          started();
          return first;
        }
        return Promise.resolve();
      });
      const controller = new AbortController();
      const pending = fixture.main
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
        open.mock.calls.map((call) => call.arguments[0]),
        [fixture.folder],
      );
    });
  }

  it("refuses an incomplete project without partially replacing the current project", async () => {
    const host = await fixture.main.open({
      target: fixture.row,
      detail: { project: { paths: [fixture.folder, path.join(fixture.scratch, "missing")] } },
    });

    assert.equal(host, undefined);
    assert.deepEqual(lumine.project.getPaths(), []);
    assert.equal(lumine.application.openWindow.mock.callCount(), 0);
  });
});
