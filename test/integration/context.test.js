let contextMocks;
const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Launcher command context", () => {
  beforeEach((t) => {
    contextMocks = t.mock;
  });
  let main;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("launcher")).mainModule;
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("launcher");
    await lumine.workspace.discardEditorWindows();
  });

  function switchPaneAfterDestruction(host, pane) {
    const destroy = host.destroy.bind(host);
    return contextMocks.method(host, "destroy", async () => {
      await destroy();
      assert.equal(host.getModel().isDestroyed(), true);
      pane.activate();
    });
  }

  async function dispatch(command, target = lumine.workspace.getElement()) {
    const show = contextMocks.method(main, "show");
    lumine.commands.dispatch(target, command);
    assert.equal(show.mock.callCount(), 1);
    const call = show.mock.calls.at(-1);
    const event = call.arguments[1];
    assert.equal(Object.isFrozen(event.context), true);
    return { event, host: await call.result };
  }

  it("checks pane ownership directly when resolving both modes", async (t) => {
    const window = lumine.workspace.getMainWindow();
    const container = window.getEditorContainer();
    const pane = container.getActivePane();
    const event = { context: { documentPane: pane, window }, detail: { path: __filename } };
    const scan = t.mock.method(container, "getPanes");
    assert.equal(main.creationContext(event).pane, pane);
    assert.equal((await main.resolveContext(event)).pane, pane);
    assert.equal(scan.mock.callCount(), 0);
  });

  it("does not replace a newer Open picker when an earlier switch to New finishes late", async (t) => {
    const window = lumine.workspace.getMainWindow();
    const event = { target: lumine.workspace.getElement(), detail: { path: __filename } };
    const existing = await main.open(event);
    const destroy = existing.destroy.bind(existing);
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    t.mock.method(existing, "destroy", async () => {
      await destroy();
      entered.resolve();
      await gate.promise;
    });
    const switching = main.create(event);
    await entered.promise;
    let current;
    try {
      current = await main.open(event);
    } finally {
      gate.resolve();
    }
    assert.equal(await switching, undefined);
    assert.equal(current.isVisible(), true);
    assert.equal(main.pickers.get(window).host, current);
    assert.equal(main.requests.get(window), main.pickers.get(window).request);
  });

  it("keeps the Open dispatch pane when switching to New after real asynchronous destruction", async () => {
    const workspace = lumine.workspace;
    const original = workspace.getCenter().getActivePane();
    const another = original.splitRight({ activate: false });
    original.activate();
    const existing = await main.open({
      target: workspace.getElement(),
      detail: { path: __filename },
    });
    const destroy = switchPaneAfterDestruction(existing, another);

    const { event, host } = await dispatch("launcher:new");

    assert.equal(event.context.documentPane, original);
    assert.equal(destroy.mock.callCount(), 1);
    assert.equal(existing.isDestroyed(), true);
    assert.equal(workspace.getCenter().getActivePane(), another);
    assert.equal(main.pickers.get(host.window).mode, "new");
    assert.equal(main.pickers.get(host.window).context.pane, original);
  });

  it("keeps the New dispatch pane when switching to Open after real asynchronous destruction", async (t) => {
    const workspace = lumine.workspace;
    const original = workspace.getCenter().getActivePane();
    const another = original.splitRight({ activate: false });
    original.activate();
    const existing = await main.create({ target: workspace.getElement() });
    const destroy = switchPaneAfterDestruction(existing, another);
    const response = {
      canceled: false,
      filePaths: [__filename],
    };
    const openDialog = t.mock.method(
      workspace.getMainWindow(),
      "showOpenDialog",
      async () => response,
    );

    const { event, host } = await dispatch("launcher:open");

    assert.equal(event.context.documentPane, original);
    assert.equal(destroy.mock.callCount(), 1);
    assert.equal(existing.isDestroyed(), true);
    assert.equal(openDialog.mock.callCount(), 1);
    assert.equal(workspace.getCenter().getActivePane(), another);
    assert.equal(main.pickers.get(host.window).mode, "open");
    assert.equal(main.pickers.get(host.window).context.pane, original);
    assert.equal(main.pickers.get(host.window).context.path, __filename);
    assert.equal(host.getModel().getSelectedItem().isDefault, true);
  });

  it("owns a main-dock request in its captured auxiliary document presentation and clears it on close", async () => {
    const workspace = lumine.workspace;
    const mainWindow = workspace.getMainWindow();
    const extra = await workspace.openEditorWindow({ show: false });
    const documentPane = extra.getEditorContainer().getActivePane();
    documentPane.activate();
    const dockTarget = workspace.getLeftDock().getActivePane().getElement();

    const { event, host } = await dispatch("launcher:new", dockTarget);

    assert.equal(event.context.window, mainWindow);
    assert.equal(event.context.documentPane, documentPane);
    assert.equal(host.window, extra);
    assert.equal(main.pickers.get(extra).context.pane, documentPane);
    assert.equal(main.pickers.has(mainWindow), false);
    assert.equal(main.requests.has(extra), true);
    assert.equal(main.requests.has(mainWindow), false);

    assert.equal(await workspace.closeEditorWindow(extra), true);

    assert.equal(host.isDestroyed(), true);
    assert.ok(main.pickers.size === 0);
    assert.ok(main.requests.size === 0);
  });
});
