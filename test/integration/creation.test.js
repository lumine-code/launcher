const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { CompositeDisposable, Disposable } = require("lumine");

// Exercise the real provider, view and PTY protocol without starting a shell.
function stubTerminalWorker(t, pack) {
  const { PtyHost } = require(path.join(pack.path, "lib", "pty"));
  PtyHost.releaseShared();
  t.mock.method(PtyHost.prototype, "spawn", () => {
    const worker = new EventEmitter();
    worker.stdin = new PassThrough();
    worker.stdout = new PassThrough();
    worker.stderr = new PassThrough();
    worker.kill = () => worker.emit("exit", 0);
    worker.stdin.on("data", (chunk) => {
      const { id, type } = JSON.parse(chunk.toString());
      if (type === "spawn") {
        worker.stdout.write(JSON.stringify({ type: "data", id, payload: "" }) + "\n");
      }
    });
    worker.stdout.write('{"type":"ready"}\n');
    return worker;
  });
}

describe("Launcher New", () => {
  let main, leases, ownedItems;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    leases = new CompositeDisposable();
    ownedItems = new Set();
    main = (await lumine.packages.activatePackage("launcher")).mainModule;
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("launcher");
    leases.dispose();
    for (const pane of lumine.workspace.getPanes()) {
      for (const item of [...pane.getItems()]) await pane.destroyItem(item, true);
    }
    for (const item of ownedItems) {
      if (!item.isDestroyed()) item.destroy();
    }
    for (const name of ["jupyter-view", "terminal", "graviss"]) {
      await lumine.packages.deactivatePackage(name);
    }
  });

  const event = () => ({ target: lumine.workspace.getElement() });
  const context = () => main.creationContext(event());
  const choiceIds = (host) =>
    host
      .getModel()
      .getItems()
      .map(({ id }) => id);

  function makeItem(t, { locations = ["center"] } = {}) {
    const item = document.createElement("div");
    let destroyed = false;
    item.getTitle = () => "Created Content";
    item.getAllowedLocations = () => locations;
    item.isDestroyed = () => destroyed;
    item.destroy = t.mock.fn(() => {
      destroyed = true;
      item.remove();
    });
    ownedItems.add(item);
    return item;
  }

  function registerProvider(t, overrides = {}) {
    const provider = {
      id: "spec-content",
      label: "Spec Content",
      create: t.mock.fn(() => makeItem(t)),
      ...overrides,
    };
    const lease = main.consumeLauncher(provider);
    leases.add(lease);
    return { provider, lease };
  }

  function delayedProvider(t) {
    let release, started;
    const result = new Promise((resolve) => (release = resolve));
    const began = new Promise((resolve) => (started = resolve));
    const registration = registerProvider(t, {
      create: t.mock.fn((options) => {
        started(options);
        return result;
      }),
    });
    return { ...registration, release, began };
  }

  it("labels public menu actions and keeps New in empty panes and tab bars", async (t) => {
    const menus = require("../../menus/main.json");
    const packageActions = menus.menu[0].submenu[0].submenu;
    assert.deepEqual(packageActions, [
      { label: "New Content\u2026", command: "launcher:new" },
      { label: "Open Resource\u2026", command: "launcher:open" },
    ]);
    const contextActions = Object.values(menus["context-menu"])
      .flat()
      .filter(({ command }) => command);
    assert.ok(contextActions.length > 0);
    for (const action of contextActions) {
      if (action.command === "launcher:new") assert.equal(action.label, "New\u2026");
      else {
        assert.equal(action.command, "launcher:open-resource");
        assert.equal(action.label, "Open\u2026");
      }
    }
    assert.ok(!JSON.stringify(menus).includes("\ufffd"));

    const pane = lumine.workspace.getActivePane();
    const paneElement = pane.getElement();
    const itemViews = paneElement.querySelector(".item-views");
    const commandsAt = (target) =>
      lumine.contextMenu.templateForElement(target).map((item) => item.command);
    assert.ok(commandsAt(itemViews).includes("launcher:new"));

    const editor = await lumine.workspace.open(__filename, { pane, opener: "text-editor" });
    assert.ok(!commandsAt(editor.getElement()).includes("launcher:new"));
    assert.ok(commandsAt(editor.getElement()).includes("launcher:open-resource"));

    const otherItem = makeItem(t);
    await lumine.workspace.open(otherItem, { pane });
    assert.ok(!commandsAt(otherItem).includes("launcher:new"));
    const tabBar = document.createElement("ul");
    tabBar.className = "tab-bar";
    paneElement.appendChild(tabBar);
    try {
      assert.ok(commandsAt(tabBar).includes("launcher:new"));
    } finally {
      tabBar.remove();
    }
  });

  it("opens the clicked inactive tab resource through one contextual dispatch", async (t) => {
    const selected = await lumine.workspace.open(__filename, { opener: "text-editor" });
    const active = await lumine.workspace.open(path.join(__dirname, "launcher.test.js"), {
      opener: "text-editor",
    });
    const pane = lumine.workspace.paneForItem(selected);
    const tab = document.createElement("li");
    tab.className = "tab";
    tab.item = selected;
    pane.getElement().appendChild(tab);
    const open = t.mock.method(main, "open");
    try {
      lumine.commands.dispatch(tab, "launcher:open-resource");
      assert.equal(open.mock.callCount(), 1);
      const host = await open.mock.calls.at(-1).result;

      assert.equal(main.pickers.get(host.window).context.path, __filename);
      assert.equal(main.pickers.get(host.window).context.pane, pane);
      const list = host.getModel();
      assert.equal(list.getPlaceholderText(), "");
      await list.setQuery("text");
      assert.equal(list.getInfoMessage(), path.basename(__filename));
      assert.equal(pane.getActiveItem(), active);
    } finally {
      tab.remove();
    }
  });

  it("consumes the real core factory and creates independent text editors through the picker", async () => {
    assert.notEqual(main.providers.get("text-editor"), undefined);
    const pane = context().pane;
    for (let index = 0; index < 2; index++) {
      const host = await main.create(event());
      assert.equal(choiceIds(host)[0], "text-editor");
      await host.getModel().selectItemById("text-editor");
      assert.equal((await host.getModel().runAction("launcher:create")).status, "success");
      assert.equal(host.isDestroyed(), true);
    }
    const editors = pane.getItems();
    assert.equal(editors.length, 2);
    assert.notEqual(editors[0], editors[1]);
    assert.equal(
      editors.every((item) => lumine.workspace.isTextEditor(item)),
      true,
    );
    assert.equal(
      editors.every((item) => item.getPath() == null && item.getText() === ""),
      true,
    );
    assert.ok(!pane.getPendingItem());
  });

  it("creates repeatedly in one kept-open picker and releases the picker on cancellation", async () => {
    const pane = context().pane;
    const host = await main.create(event());
    const list = host.getModel();
    assert.equal(list.getPlaceholderText(), "");
    await list.selectItemById("text-editor");
    await list.runAction("select-list:toggle-keep-open");

    await list.confirmSelection();
    await list.confirmSelection();

    const editors = pane.getItems();
    assert.equal(editors.length, 2);
    assert.notEqual(editors[0], editors[1]);
    assert.equal(
      editors.every((item) => lumine.workspace.isTextEditor(item)),
      true,
    );
    assert.equal(host.isVisible(), true);
    assert.equal(host.isDestroyed(), false);
    await host.cancel();
    assert.equal(host.isDestroyed(), true);
  });

  for (const id of ["jupyter-view", "terminal", "graviss"]) {
    it(`wires the actual ${id} package into New and opens its item in center`, async (t) => {
      if (id === "terminal") localStorage.setItem("terminal.autoShellSet", "true");
      const pack = await lumine.packages.activatePackage(id);
      if (id === "terminal") stubTerminalWorker(t, pack);
      assert.notEqual(main.providers.get(id), undefined);
      const pane = context().pane;
      const host = await main.create(event());
      assert.ok(choiceIds(host).includes(id));
      await host.getModel().selectItemById(id);

      assert.equal((await host.getModel().runAction("launcher:create")).status, "success");
      const item = pane.getActiveItem();
      assert.notEqual(item, undefined);
      assert.equal(lumine.workspace.paneForItem(item), pane);
      assert.equal(item.getDefaultLocation(), "center");
      if (id === "jupyter-view") assert.equal(item.constructor.name, "JupyterNotebookEditor");
      if (id === "terminal") assert.equal(item.getURI().startsWith("terminal://"), true);
      if (id === "graviss") assert.equal(pack.mainModule.viewers.has(item), true);
      assert.equal(host.isDestroyed(), true);
    });
  }

  it("captures the center pane when invoked from a dock and keeps it after another pane activates", async (t) => {
    const original = context().pane;
    const dockItem = makeItem(t, { locations: ["center", "left"] });
    await lumine.workspace.open(dockItem, { location: "left" });
    const host = await main.create({ target: dockItem });
    const another = original.splitRight();
    another.activate();
    await host.getModel().selectItemById("text-editor");
    const open = t.mock.method(lumine.workspace, "open");

    await host.getModel().runAction("launcher:create");

    const [item, options] = open.mock.calls.at(-1).arguments;
    assert.partialDeepStrictEqual(options, { pane: original, location: "center" });
    assert.equal(lumine.workspace.paneForItem(item), original);
    assert.deepEqual(another.getItems(), []);
    assert.equal(lumine.workspace.paneForItem(dockItem).getContainer().getLocation(), "left");
  });

  it("honors an explicitly captured center pane", async () => {
    const original = context().pane;
    const another = original.splitRight();
    another.activate();
    const host = await main.create({ ...event(), detail: { pane: original } });
    await host.getModel().selectItemById("text-editor");
    await host.getModel().runAction("launcher:create");

    assert.equal(lumine.workspace.isTextEditor(original.getActiveItem()), true);
    assert.deepEqual(another.getItems(), []);
  });

  it("refuses a dock as the explicit destination before showing New", async (t) => {
    const warning = t.mock.method(lumine.notifications, "addWarning", () => {});
    const show = t.mock.method(lumine.workspace, "addSelectList");
    const pane = lumine.workspace.getLeftDock().getActivePane();

    assert.equal(await main.create({ ...event(), detail: { pane } }), undefined);
    assert.ok(warning.mock.callCount() > 0);
    assert.equal(show.mock.callCount(), 0);
  });

  it("closes New and refuses stale confirmation when the destination disappeared before creation", async (t) => {
    const original = context().pane;
    const target = original.splitRight();
    const captured = { ...context(), pane: target };
    const { provider } = registerProvider(t);
    const host = await main.create({ ...event(), detail: { pane: target } });
    await host.getModel().selectItemById(provider.id);

    target.destroy();
    await flushMicrotasks();
    assert.equal(host.isDestroyed(), true);
    await assert.rejects(
      main.createItem(captured, { id: provider.id }),
      (error) => error instanceof Error && /cancelled/.test(error.message),
    );
    assert.equal(provider.create.mock.callCount(), 0);
    assert.ok(main.pickers.size === 0);
  });

  it("provides the public launcher service through the real hub with captured pane options", async () => {
    let service;
    leases.add(
      lumine.packages.serviceHub.consume("launcher", "^1.0.0", (value) => {
        service = value;
        return new Disposable(() => {
          if (service === value) service = null;
        });
      }),
    );
    assert.notEqual(service, undefined);
    const original = context().pane;
    const another = original.splitRight();
    another.activate();
    const first = await service.create({ pane: original });
    assert.equal(main.pickers.get(first.window).context.pane, original);
    const second = await service.open({ pane: original, path: __filename });

    assert.equal(first.isDestroyed(), true);
    assert.equal(second.isDestroyed(), false);
    assert.equal(main.pickers.get(second.window).context.pane, original);
    assert.equal(main.pickers.get(second.window).context.path, __filename);
  });

  it("retires the public service and keeps its replacement usable after reactivation", async () => {
    let service;
    leases.add(
      lumine.packages.serviceHub.consume("launcher", "^1.0.0", (value) => {
        service = value;
        return new Disposable(() => {
          if (service === value) service = null;
        });
      }),
    );
    const retired = service;
    await lumine.packages.deactivatePackage("launcher");
    assert.equal(service, null);
    await assert.rejects(
      retired.create(),
      (error) => error instanceof Error && /retired/.test(error.message),
    );
    await assert.rejects(
      retired.open({ path: __filename }),
      (error) => error instanceof Error && /retired/.test(error.message),
    );
    main = (await lumine.packages.activatePackage("launcher")).mainModule;

    assert.notEqual(service, retired);
    const host = await service.create({ pane: context().pane });
    assert.equal(host.isDestroyed(), false);
    assert.ok(choiceIds(host).includes("text-editor"));
  });

  it("updates the visible picker when provider edges arrive and disappear", async (t) => {
    const host = await main.create(event());
    const { lease } = registerProvider(t);
    await flushMicrotasks();

    assert.ok(choiceIds(host).includes("spec-content"));
    await host.getModel().selectItemById("spec-content");
    lease.dispose();
    await flushMicrotasks();

    assert.ok(!choiceIds(host).includes("spec-content"));
    assert.equal(host.getModel().getSelectedItem().id, "text-editor");
    assert.equal(host.isDestroyed(), false);
  });

  it("sorts content by provider order and then its displayed label", async (t) => {
    registerProvider(t, { id: "spec-z", label: "Zulu", order: 20 });
    registerProvider(t, { id: "spec-b", label: "Bravo", order: 10 });
    registerProvider(t, { id: "spec-a", label: "Alpha", order: 20 });
    const host = await main.create(event());
    const ids = choiceIds(host).filter((id) => id.startsWith("spec-"));

    assert.deepEqual(ids, ["spec-b", "spec-a", "spec-z"]);
  });

  it("rejects duplicate and malformed providers without disturbing the active catalogue", (t) => {
    const { provider } = registerProvider(t);
    const before = main.providers.choices();
    assert.throws(
      () => main.consumeLauncher(provider),
      (error) => error instanceof Error && /already registered/.test(error.message),
    );
    for (const malformed of [
      null,
      {},
      { ...provider, id: " " },
      { ...provider, label: " " },
      { ...provider, create: undefined },
      { ...provider, order: Infinity },
    ]) {
      assert.throws(() => main.consumeLauncher(malformed), TypeError);
    }
    assert.deepEqual(main.providers.choices(), before);
  });

  it("calls a provider with its own receiver and the captured context", async (t) => {
    const captured = context();
    const item = makeItem(t);
    const provider = {
      id: "receiver-content",
      label: "Receiver Content",
      item,
      create(options) {
        assert.equal(options.pane, captured.pane);
        assert.equal(options.window, captured.window);
        assert.equal(options.signal.aborted, false);
        return this.item;
      },
    };
    leases.add(main.consumeLauncher(provider));

    assert.equal(await main.createItem(captured, { id: provider.id }), item);
    assert.equal(lumine.workspace.paneForItem(item), captured.pane);
    assert.equal(item.destroy.mock.callCount(), 0);
  });

  it("rejects a stale selected choice after its provider disappears", async (t) => {
    const { provider, lease } = registerProvider(t);
    lease.dispose();
    const open = t.mock.method(lumine.workspace, "open");

    await assert.rejects(
      main.createItem(context(), { id: provider.id }),
      (error) => error instanceof Error && /no longer available/.test(error.message),
    );
    assert.equal(provider.create.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
  });

  it("does not call the factory after request cancellation", async (t) => {
    const { provider } = registerProvider(t);
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      main.createItem(context(), { id: provider.id }, controller.signal),
      (error) => error instanceof Error && /cancelled/.test(error.message),
    );
    assert.equal(provider.create.mock.callCount(), 0);
  });

  for (const retirement of ["cancellation", "provider disposal", "package deactivation"]) {
    it(`destroys a late unattached result after ${retirement}`, async (t) => {
      const { provider, lease, release, began } = delayedProvider(t);
      const item = makeItem(t);
      const controller = new AbortController();
      const open = t.mock.method(lumine.workspace, "open");
      const pending = main.createItem(context(), { id: provider.id }, controller.signal).then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      const options = await began;
      if (retirement === "cancellation") controller.abort();
      else if (retirement === "provider disposal") lease.dispose();
      else await lumine.packages.deactivatePackage("launcher");

      assert.equal(options.signal.aborted, true);
      release(item);
      assert.equal((await pending).error?.name, "AbortError");
      await flushMicrotasks();
      assert.equal(open.mock.callCount(), 0);
      assert.equal(item.destroy.mock.callCount(), 1);
      assert.ok(!lumine.workspace.paneForItem(item));
    });
  }

  it("discards a created item when cancellation arrives before the pane takes ownership", async (t) => {
    const { provider, release, began } = delayedProvider(t);
    const item = makeItem(t);
    const controller = new AbortController();
    const open = t.mock.method(lumine.workspace, "open");
    const pending = main.createItem(context(), { id: provider.id }, controller.signal);
    await began;
    release(item);
    await Promise.resolve();
    controller.abort("picker closed");

    await assert.rejects(
      pending,
      (error) => error instanceof Error && error.message === "Opening was cancelled.",
    );
    assert.equal(open.mock.callCount(), 0);
    assert.equal(item.destroy.mock.callCount(), 1);
    assert.ok(main.operations.size === 0);
  });

  for (const retirement of ["window closure", "pane closure"]) {
    it(`destroys a late result after target ${retirement}`, async (t) => {
      const captured = context();
      const { provider, release, began } = delayedProvider(t);
      const item = makeItem(t);
      const open = t.mock.method(lumine.workspace, "open");
      const pending = main.createItem(captured, { id: provider.id });
      await began;
      if (retirement === "window closure") {
        t.mock.method(captured.window, "isDestroyed", () => true);
      } else {
        const container = captured.window.getEditorContainer();
        const hasPane = container.hasPane.bind(container);
        t.mock.method(container, "hasPane", (pane) => pane !== captured.pane && hasPane(pane));
      }
      release(item);
      await pending;

      assert.equal(open.mock.callCount(), 0);
      assert.equal(item.destroy.mock.callCount(), 1);
      assert.equal(lumine.workspace.paneForItem(item), undefined);
      assert.ok(main.operations.size === 0);
    });
  }

  it("discards a late factory result when its live pane moved into a different window", async (t) => {
    const captured = context();
    const { provider, release, began } = delayedProvider(t);
    const item = makeItem(t);
    const pending = main.createItem(captured, { id: provider.id });
    await began;
    const extra = await lumine.workspace.detachPane(captured.pane);
    try {
      assert.equal(captured.pane.isDestroyed(), false);
      assert.equal(extra.getEditorContainer().hasPane(captured.pane), true);
      assert.equal(captured.window.getEditorContainer().hasPane(captured.pane), false);
      const open = t.mock.method(lumine.workspace, "open");
      release(item);
      await pending;
      assert.equal(open.mock.callCount(), 0);
      assert.equal(lumine.workspace.paneForItem(item), undefined);
      assert.equal(item.destroy.mock.callCount(), 1);
      assert.ok(main.operations.size === 0);
    } finally {
      release(item);
      await lumine.workspace.attachWindow(extra);
    }
  });

  it("cancels a running picker action immediately and destroys its later factory result", async (t) => {
    const { release, began } = delayedProvider(t);
    const item = makeItem(t);
    const create = t.mock.method(main, "createItem");
    const host = await main.create(event());
    await host.getModel().selectItemById("spec-content");
    const action = host.getModel().runAction("launcher:create");
    const options = await began;

    host.cancel();
    assert.equal((await action).status, "aborted");
    assert.equal(options.signal.aborted, true);
    release(item);
    await assert.rejects(
      create.mock.calls.at(-1).result,
      (error) => error instanceof Error && /cancelled/.test(error.message),
    );
    await flushMicrotasks();

    assert.equal(item.destroy.mock.callCount(), 1);
    assert.ok(!lumine.workspace.paneForItem(item));
    assert.equal(host.isDestroyed(), true);
  });

  it("settles the picker action when a provider disappears before its factory resolves", async (t) => {
    const { lease, release, began } = delayedProvider(t);
    const item = makeItem(t);
    const host = await main.create(event());
    await host.getModel().selectItemById("spec-content");
    const action = host.getModel().runAction("launcher:create");
    const options = await began;

    lease.dispose();
    const outcome = await Promise.race([action, timeoutPromise(1000).then(() => null)]);
    assert.equal(outcome?.status, "aborted");
    assert.equal(options.signal.aborted, true);
    assert.equal(item.destroy.mock.callCount(), 0);
    release(item);
    await flushMicrotasks();

    assert.equal(item.destroy.mock.callCount(), 1);
    assert.ok(!lumine.workspace.paneForItem(item));
  });

  it("aborts the factory when the captured pane is destroyed and discards its late result", async (t) => {
    const original = context().pane;
    const target = original.splitRight();
    const captured = { ...context(), pane: target };
    const { provider, release, began } = delayedProvider(t);
    const item = makeItem(t);
    const open = t.mock.method(lumine.workspace, "open");
    const pending = main.createItem(captured, { id: provider.id }).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    const options = await began;

    target.destroy();
    const outcome = await Promise.race([pending, timeoutPromise(1000).then(() => null)]);
    assert.equal(outcome?.error?.name, "AbortError");
    assert.equal(options.signal.aborted, true);
    assert.equal(item.destroy.mock.callCount(), 0);
    release(item);
    await flushMicrotasks();

    assert.equal(open.mock.callCount(), 0);
    assert.equal(item.destroy.mock.callCount(), 1);
    assert.ok(!lumine.workspace.paneForItem(item));
  });

  it("keeps the current provider when a lease from an old package generation is disposed", async (t) => {
    const previous = registerProvider(t);
    await lumine.packages.deactivatePackage("launcher");
    main = (await lumine.packages.activatePackage("launcher")).mainModule;
    const current = registerProvider(t);
    previous.lease.dispose();

    await main.createItem(context(), { id: current.provider.id });

    assert.equal(current.provider.create.mock.callCount(), 1);
    assert.equal(previous.provider.create.mock.callCount(), 0);
    assert.notEqual(main.providers.get(current.provider.id), undefined);
  });

  it("rejects an attached singleton without moving or destroying it", async (t) => {
    const item = makeItem(t);
    const original = context().pane;
    await lumine.workspace.open(item, { pane: original, location: "center" });
    const another = original.splitRight();
    const { provider } = registerProvider(t, { create: () => item });
    const captured = { ...context(), pane: another };
    const open = t.mock.method(lumine.workspace, "open");

    await assert.rejects(
      main.createItem(captured, { id: provider.id }),
      (error) => error instanceof Error && /fresh, unattached/.test(error.message),
    );
    assert.equal(lumine.workspace.paneForItem(item), original);
    assert.equal(item.destroy.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
  });

  it("rejects destroyed content and content limited to docks", async (t) => {
    const destroyed = makeItem(t);
    destroyed.destroy();
    const dockOnly = makeItem(t, { locations: ["bottom"] });
    const first = registerProvider(t, { id: "dead-content", create: () => destroyed });
    const second = registerProvider(t, { id: "dock-content", create: () => dockOnly });
    const open = t.mock.method(lumine.workspace, "open");

    await assert.rejects(
      main.createItem(context(), { id: first.provider.id }),
      (error) => error instanceof Error && /fresh, unattached/.test(error.message),
    );
    await assert.rejects(
      main.createItem(context(), { id: second.provider.id }),
      (error) => error instanceof Error && /cannot open in the editor area/.test(error.message),
    );
    assert.equal(open.mock.callCount(), 0);
    assert.equal(dockOnly.destroy.mock.callCount(), 1);
  });

  it("destroys new content when workspace opening fails and keeps New usable", async (t) => {
    const item = makeItem(t);
    registerProvider(t, { create: () => item });
    const host = await main.create(event());
    await host.getModel().selectItemById("spec-content");
    t.mock.method(
      lumine.workspace,
      "open",
      ((value) => () => {
        return Promise.reject(value);
      })(new Error("Cannot attach content")),
    );

    await assert.rejects(
      host.getModel().runAction("launcher:create"),
      (error) => error instanceof Error && error.message === "Cannot attach content",
    );
    assert.equal(item.destroy.mock.callCount(), 1);
    assert.equal(host.isDestroyed(), false);
    assert.equal(host.getModel().getStatus().message, "Cannot attach content");
  });

  it("switches between New and Open without keeping two pickers or losing the selected path", async () => {
    const target = { ...event(), detail: { path: __filename } };
    const first = await main.create(target);
    const second = await main.open(target);

    assert.equal(first.isDestroyed(), true);
    assert.equal(second.isDestroyed(), false);
    assert.equal(main.pickers.size, 1);
    assert.equal(main.pickers.get(second.window).mode, "open");
    assert.ok(
      second
        .getModel()
        .getItems()
        .map(({ id }) => id)
        .includes("text-editor"),
    );
    const third = await main.create(target);
    assert.equal(second.isDestroyed(), true);
    assert.equal(third.isDestroyed(), false);
    assert.equal(main.pickers.size, 1);
    assert.equal(main.pickers.get(third.window).mode, "new");
  });

  it("toggles New off with a second invocation", async () => {
    const host = await main.create(event());
    await main.create(event());

    assert.equal(host.isDestroyed(), true);
    assert.ok(main.pickers.size === 0);
  });

  it("dispatches the global command and the picker action exactly once", async (t) => {
    const create = t.mock.method(main, "create");
    lumine.commands.dispatch(lumine.workspace.getElement(), "launcher:new");
    assert.equal(create.mock.callCount(), 1);
    const host = await create.mock.calls.at(-1).result;
    await host.getModel().selectItemById("text-editor");
    const createItem = t.mock.method(main, "createItem");
    const open = t.mock.method(lumine.workspace, "open");
    const input = host.getModel().getQueryEditor().getElement();
    const [binding] = lumine.keymaps.findKeyBindings({ target: input, keystrokes: "enter" });
    assert.equal(binding.command, "core:confirm");
    let finish;
    const finished = new Promise((resolve) => (finish = resolve));
    leases.add(host.getModel().onDidFinishAction(finish));

    lumine.commands.dispatch(input, "core:confirm");
    assert.equal((await finished).status, "success");
    assert.equal(createItem.mock.callCount(), 1);
    assert.equal(open.mock.callCount(), 1);
    assert.equal(host.isDestroyed(), true);
  });
});
