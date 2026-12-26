const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("Launcher file picker", () => {
  const file = __filename;
  const otherFile = path.join(__dirname, "launcher.test.js");
  let main, projectPaths;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    projectPaths = lumine.project.getPaths();
    lumine.project.setPaths([]);
    lumine.config.set("core.reuseOpenFilesAcrossPanes", false);
    main = (await lumine.packages.activatePackage("launcher")).mainModule;
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("launcher");
    await lumine.workspace.discardEditorWindows();
    for (const pane of lumine.workspace.getPanes()) {
      for (const item of [...pane.getItems()]) await pane.destroyItem(item, true);
    }
    lumine.project.setPaths(projectPaths);
  });

  const choiceIds = (list) => list.getItems().map(({ id }) => id);
  const sessionId = (list) => list.getActionContext("spec").sessionId;

  function expectDefaultSelected(list) {
    const choice = list.getItems().find(({ isDefault }) => isDefault);
    assert.notEqual(choice, undefined);
    assert.equal(list.getSelectedItem(), choice);
  }

  it("chooses a file once and opens it in the clicked empty inactive pane", async (t) => {
    const workspace = lumine.workspace;
    const activeEditor = await workspace.open(file, { opener: "text-editor", pending: false });
    const activePane = workspace.paneForItem(activeEditor);
    const emptyPane = activePane.splitRight({ activate: false });
    activePane.activate();
    const window = emptyPane.getContainer().getWindow();
    let complete;
    const choose = t.mock.method(
      window,
      "showOpenDialog",
      () => new Promise((resolve) => (complete = resolve)),
    );
    const show = t.mock.method(main, "show");
    const target = emptyPane.getElement().querySelector(".item-views");
    const actions = lumine.contextMenu
      .templateForElement(target)
      .filter(({ label }) => label === "Open\u2026");

    assert.equal(actions.length, 1);
    assert.notEqual(actions[0].enabled, false);
    assert.equal(lumine.commands.canDispatch(target, actions[0].command), true);
    lumine.commands.dispatch(target, actions[0].command);
    assert.equal(show.mock.callCount(), 1);
    const opening = show.mock.calls.at(-1).result;
    await conditionPromise(() => Boolean(complete));

    assert.ok(main.pickers.size === 0);
    activePane.activate();
    assert.deepEqual(
      choose.mock.calls.map((call) => call.arguments),
      [[{ title: "Open", properties: ["openFile"] }]],
    );
    complete({ canceled: false, filePaths: [otherFile] });
    const host = await opening;
    const list = host.getModel();

    assert.equal(host.isVisible(), true);
    assert.equal(host.isDestroyed(), false);
    assert.equal(main.pickers.get(window).host, host);
    assert.partialDeepStrictEqual(main.pickers.get(window).context, {
      pane: emptyPane,
      window,
      path: otherFile,
    });
    assert.ok(choiceIds(list).includes("text-editor"));
    expectDefaultSelected(list);
    await list.selectItemById("text-editor");
    const result = await list.runAction("launcher:open-in-current-window");

    assert.equal(result.status, "success");
    assert.equal(
      emptyPane.getItems().some((item) => item.getPath?.() === otherFile),
      true,
    );
    assert.deepEqual(activePane.getItems(), [activeEditor]);
    assert.equal(choose.mock.callCount(), 1);
  });

  it("chooses a new resource from the tab bar background of a populated inactive pane", async (t) => {
    await lumine.packages.activatePackage("tabs");
    try {
      const workspace = lumine.workspace;
      const editor = await workspace.open(file, { opener: "text-editor", pending: false });
      const pane = workspace.paneForItem(editor);
      const otherPane = pane.splitRight();
      otherPane.activate();
      const window = pane.getContainer().getWindow();
      const response = {
        canceled: false,
        filePaths: [otherFile],
      };
      const choose = t.mock.method(window, "showOpenDialog", async () => response);
      const show = t.mock.method(main, "show");
      const tabBar = pane.getElement().querySelector(".tab-bar");
      const openCommands = (target) =>
        lumine.contextMenu
          .templateForElement(target)
          .filter(({ label }) => label === "Open\u2026")
          .map(({ command }) => command);

      const backgroundCommands = openCommands(tabBar);
      assert.deepEqual(backgroundCommands, ["launcher:open"]);
      assert.deepEqual(openCommands(tabBar.querySelector(".tab .title")), [
        "launcher:open-resource",
      ]);
      assert.deepEqual(openCommands(editor.getElement()), ["launcher:open-resource"]);

      lumine.commands.dispatch(tabBar, backgroundCommands[0]);
      await show.mock.calls.at(-1).result;

      assert.deepEqual(
        choose.mock.calls.map((call) => call.arguments),
        [[{ title: "Open", properties: ["openFile"] }]],
      );
      assert.partialDeepStrictEqual(main.pickers.get(window).context, {
        pane,
        window,
        path: otherFile,
      });
    } finally {
      await lumine.packages.deactivatePackage("tabs");
    }
  });

  it("creates no Launcher host or request when the initial native file dialog is cancelled", async (t) => {
    const pane = lumine.workspace.getCenter().getActivePane();
    const window = pane.getContainer().getWindow();
    const addList = t.mock.method(lumine.workspace, "addSelectList");
    const response = {
      canceled: true,
      filePaths: [],
    };
    const choose = t.mock.method(window, "showOpenDialog", async () => response);
    const host = await main.open({ target: pane.getElement() });

    assert.equal(choose.mock.callCount(), 1);
    assert.equal(host, undefined);
    assert.equal(addList.mock.callCount(), 0);
    assert.ok(main.pickers.size === 0);
    assert.ok(main.requests.size === 0);
    assert.deepEqual(pane.getItems(), []);
  });

  it("starts the native picker at the first project root instead of the active file's directory", async (t) => {
    const workspace = lumine.workspace;
    const firstRoot = path.dirname(require("node:path").resolve(__dirname, "../../spec"));
    const secondRoot = path.join(firstRoot, "lib");
    lumine.project.setPaths([firstRoot, secondRoot]);
    const activeEditor = await workspace.open(path.join(secondRoot, "main.js"), {
      opener: "text-editor",
      pending: false,
    });
    const activePane = workspace.paneForItem(activeEditor);
    const emptyPane = activePane.splitRight({ activate: false });
    activePane.activate();
    const response = {
      canceled: false,
      filePaths: [otherFile],
    };
    const choose = t.mock.method(
      emptyPane.getContainer().getWindow(),
      "showOpenDialog",
      async () => response,
    );

    const host = await main.openResource({
      target: emptyPane.getElement().querySelector(".item-views"),
    });

    assert.deepEqual(
      choose.mock.calls.map((call) => call.arguments),
      [
        [
          {
            title: "Open",
            properties: ["openFile"],
            defaultPath: firstRoot,
          },
        ],
      ],
    );
    assert.equal(main.pickers.get(host.window).host, host);
    assert.equal(main.pickers.get(host.window).context.pane, emptyPane);
    expectDefaultSelected(host.getModel());
  });

  it("leaves the native default directory unspecified without project roots", async (t) => {
    const pane = lumine.workspace.getCenter().getActivePane();
    const response = {
      canceled: false,
      filePaths: [otherFile],
    };
    const choose = t.mock.method(
      pane.getContainer().getWindow(),
      "showOpenDialog",
      async () => response,
    );

    const host = await main.open({ target: pane.getElement() });

    assert.equal(choose.mock.callCount(), 1);
    assert.equal(Object.hasOwn(choose.mock.calls.at(-1).arguments[0], "defaultPath"), false);
    expectDefaultSelected(host.getModel());
  });

  it("ignores a cancelled initial native dialog result after a newer Launcher opens", async (t) => {
    const pane = lumine.workspace.getCenter().getActivePane();
    const window = pane.getContainer().getWindow();
    let complete;
    t.mock.method(window, "showOpenDialog", () => new Promise((resolve) => (complete = resolve)));
    const opening = main.open({ target: pane.getElement() });
    await conditionPromise(() => Boolean(complete));

    assert.ok(main.pickers.size === 0);
    assert.equal(await main.open({ target: pane.getElement() }), undefined);
    const current = await main.provideLauncher().open({ path: file, pane });
    const record = main.pickers.get(window);
    const list = current.getModel();
    const session = sessionId(list);
    const ids = choiceIds(list);
    complete({ canceled: false, filePaths: [otherFile] });
    assert.equal(await opening, undefined);

    assert.equal(current.isVisible(), true);
    assert.equal(current.isDestroyed(), false);
    assert.equal(main.pickers.get(window), record);
    assert.equal(record.host, current);
    assert.equal(record.context.path, file);
    assert.equal(sessionId(list), session);
    assert.deepEqual(choiceIds(list), ids);
    expectDefaultSelected(list);
    assert.deepEqual(pane.getItems(), []);
  });

  it("cleans up a failed initial native dialog and allows another opening", async (t) => {
    const pane = lumine.workspace.getCenter().getActivePane();
    const window = pane.getContainer().getWindow();
    const choose = t.mock.method(
      window,
      "showOpenDialog",
      ((value) => () => {
        return Promise.reject(value);
      })(new Error("Picker failed")),
    );
    const errors = t.mock.method(lumine.notifications, "addError");

    assert.equal(await main.open({ target: pane.getElement() }), undefined);

    assert.ok(main.pickers.size === 0);
    assert.ok(main.requests.size === 0);
    assert.deepEqual(
      errors.mock.calls.map((call) => call.arguments),
      [
        [
          "Unable to show Launcher.",
          {
            detail: "Picker failed",
            dismissable: true,
          },
        ],
      ],
    );
    const response = { canceled: false, filePaths: [otherFile] };
    choose.mock.mockImplementation(async () => response);
    const host = await main.open({ target: pane.getElement() });

    assert.equal(choose.mock.callCount(), 2);
    assert.equal(main.pickers.get(window).host, host);
    assert.equal(main.pickers.get(window).context.path, otherFile);
    expectDefaultSelected(host.getModel());
  });

  it("uses the native picker belonging to its captured detached window", async (t) => {
    const workspace = lumine.workspace;
    const extra = await workspace.openEditorWindow({ show: false });
    const pane = extra.getEditorContainer().getActivePane();
    const mainDialog = t.mock.method(workspace.getMainWindow(), "showOpenDialog", () => {});
    const response = {
      canceled: false,
      filePaths: [otherFile],
    };
    const extraDialog = t.mock.method(extra, "showOpenDialog", async () => response);
    const host = await main.open({ target: pane.getElement() });

    assert.equal(host.window, extra);
    assert.deepEqual(
      extraDialog.mock.calls.map((call) => call.arguments),
      [[{ title: "Open", properties: ["openFile"] }]],
    );
    assert.equal(mainDialog.mock.callCount(), 0);
    assert.equal(main.pickers.get(extra).host, host);
    assert.partialDeepStrictEqual(main.pickers.get(extra).context, {
      pane,
      window: extra,
      path: otherFile,
    });
  });

  for (const reuse of [true, false]) {
    it(`respects file reuse set to ${reuse} across windows with Tree View inactive`, async () => {
      lumine.config.set("core.reuseOpenFilesAcrossPanes", reuse);
      const workspace = lumine.workspace;
      const originalPane = workspace.getMainWindow().getEditorContainer().getActivePane();
      const openOptions = {
        pane: originalPane,
        opener: "text-editor",
        pending: false,
      };
      const existing = await workspace.open(file, openOptions);
      const other = await workspace.open(otherFile, openOptions);
      const extra = await workspace.openEditorWindow({ show: false });
      const pane = extra.getEditorContainer().getActivePane();
      const host = await main.provideLauncher().open({ path: file, pane });
      const list = host.getModel();
      await list.selectItemById("text-editor");

      const result = await list.runAction("launcher:open-in-current-window");

      assert.equal(result.status, "success");
      assert.equal(lumine.packages.isPackageActive("tree-view"), false);
      assert.equal(originalPane.itemForURI(file), existing);
      assert.equal(originalPane.getActiveItem(), reuse ? existing : other);
      if (reuse) {
        assert.deepEqual(pane.getItems(), []);
      } else {
        const opened = pane.getActiveItem();
        assert.equal(opened?.getPath(), file);
        assert.notEqual(opened, existing);
        assert.deepEqual(pane.getItems(), [opened]);
      }
    });
  }
});
