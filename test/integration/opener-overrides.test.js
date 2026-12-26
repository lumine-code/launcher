const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fsPromises = require("node:fs/promises");
const invalidOverrides = require("../helpers/invalid-overrides");
const { Disposable } = require("lumine");
const { createOpenFixture, actionNames, choiceRow, confirmWithEnter } = require("../helpers/open");

describe("Request-specific opener overrides", () => {
  let fixture;
  beforeEach(async (t) => {
    fixture = await createOpenFixture(t);
  });
  afterEach(() => fixture?.dispose());

  let service;

  beforeEach(() => {
    fixture.leases.add(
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
    service.open({ path: fixture.file, openerOverrides, ...options });

  it("uses the public opener's row and default while opening through the request callback", async (t) => {
    const canOpen = t.mock.fn(() => true);
    const { viewer, open } = fixture.registerViewer(t, { canOpen });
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
    assert.deepEqual(globalThis.callArgs(override), [
      [
        fixture.file,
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
    ]);
    assert.equal(pane.getActiveItem(), viewer);
    assert.equal(pane.getPendingItem(), viewer);
    assert.deepEqual(other.getItems(), []);
    for (const [, options] of globalThis.callArgs(canOpen)) {
      assert.equal(options.openerOverrides, undefined);
      assert.equal(options.openerOverride, undefined);
    }
    assert.equal(open.mock.callCount(), 0);
    assert.equal(host.isDestroyed(), true);
  });

  it("leaves another selected opener and later ordinary requests unchanged", async (t) => {
    const { open, viewer } = fixture.registerViewer(t);
    const override = t.mock.fn(async () => null);
    let host = await openWith([overrideFor(override)]);
    await host.getModel().selectItemById("text-editor");
    await host.getModel().runAction("launcher:open-in-current-window");
    assert.equal(
      lumine.workspace.getPaneItems().some((item) => item.getPath?.() === fixture.file),
      true,
    );
    assert.equal(override.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);

    host = await service.open({ path: fixture.file });
    await host.getModel().selectItemById(viewerId);
    await host.getModel().runAction("launcher:open-in-current-window");

    assert.equal(open.mock.callCount(), 1);
    assert.notEqual(lumine.workspace.paneForItem(viewer), undefined);
    assert.equal(override.mock.callCount(), 0);
  });

  it("captures the callback and destination list before asynchronous path resolution", async (t) => {
    fixture.registerViewer(t);
    const stat = await fsPromises.stat(fixture.file);
    const { promise: pendingResult, resolve: release } = Promise.withResolvers();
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
    const { open } = fixture.registerViewer(t);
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
    const context = fixture.main.pickers.get(host.window).context;
    const workspaceOpen = t.mock.method(lumine.workspace, "open");

    await assert.rejects(
      fixture.main.execute(context, list.getSelectedItem(), "new-window"),
      (error) =>
        error instanceof Error &&
        error.message === "Document Viewer cannot use this window destination.",
    );

    assert.equal(fixture.newWindow.mock.callCount(), 0);
    assert.equal(workspaceOpen.mock.callCount(), 0);
    assert.equal(override.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
  });

  it("intersects callback destinations with the public opener's actual capabilities", async (t) => {
    fixture.registerViewer(t, { destinations: ["current"] });
    const override = t.mock.fn(async () => null);
    const host = await openWith([
      overrideFor(override, ["current", "detached-window", "this-window"]),
    ]);

    assert.deepEqual(openerActionNames(host.getModel()), ["launcher:open-in-current-window"]);
    await host.getModel().runAction("launcher:open-in-current-window");
    assert.equal(override.mock.callCount(), 1);
    assert.equal(fixture.detachedWindow.mock.callCount(), 0);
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
    assert.equal(lumine.workspace.getActiveTextEditor().getPath(), fixture.file);
  });

  it("preserves unrelated edits when an override declines a detached opening", async (t) => {
    fixture.registerViewer(t);
    const { window, pane } = fixture.hiddenEditorWindow(t);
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
    const { viewer } = fixture.registerViewer(t);
    const { window, pane } = fixture.hiddenEditorWindow(t);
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
    const { viewer, open } = fixture.registerViewer(t);
    const source = lumine.workspace.getActivePane();
    const { window, pane } = fixture.hiddenEditorWindow(t);
    const override = t.mock.fn((uri, options) => {
      assert.equal(window.show.mock.callCount(), 0);
      return lumine.workspace.open(viewer, options);
    });
    const host = await openWith([overrideFor(override, ["detached-window"])], { pane: source });
    assert.deepEqual(openerActionNames(host.getModel()), ["launcher:open-in-detached-window"]);

    const result = await confirmWithEnter(host);
    assert.equal(result.command, "launcher:open-in-detached-window");

    assert.deepEqual(globalThis.callArgs(override), [
      [
        fixture.file,
        {
          opener: viewerId,
          pathKind: "file",
          destination: "detached-window",
          pane,
          signal: result.signal,
        },
      ],
    ]);
    assert.equal(pane.getActiveItem(), viewer);
    assert.deepEqual(source.getItems(), []);
    assert.equal(window.show.mock.callCount(), 1);
    assert.equal(window.focus.mock.callCount(), 1);
    assert.equal(open.mock.callCount(), 0);
  });

  it("releases a real hidden window when a canceled override never answers", async (t) => {
    const { open } = fixture.registerViewer(t);
    fixture.detachedWindow.mock.restore();
    lumine.workspace.releaseEditorWindow.mock.restore();
    const pending = Promise.withResolvers();
    const began = Promise.withResolvers();
    const override = t.mock.fn((_uri, options) => {
      began.resolve(options);
      return pending.promise;
    });
    const host = await openWith([overrideFor(override, ["detached-window"])]);
    const execute = t.mock.method(fixture.main, "execute");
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
    const { viewer, open } = fixture.registerViewer(t);
    lumine.project.setPaths([fixture.scratch]);
    const setState = t.mock.method(lumine.project, "setState", async () => false);
    const pane = lumine.workspace.getMainWindow().getEditorContainer().getActivePane();
    const override = t.mock.fn((uri, options) => lumine.workspace.open(viewer, options));
    const host = await openWith([overrideFor(override, ["this-window"])]);

    assert.deepEqual(openerActionNames(host.getModel()), ["launcher:switch-project-and-open"]);
    const result = await confirmWithEnter(host);
    assert.equal(result.command, "launcher:switch-project-and-open");

    assert.deepEqual(globalThis.callArgs(setState), [[[fixture.scratch]]]);
    assert.deepEqual(globalThis.callArgs(override), [
      [
        fixture.file,
        {
          opener: viewerId,
          pathKind: "file",
          pane,
          signal: result.signal,
        },
      ],
    ]);
    assert.equal(pane.getActiveItem(), viewer);
    assert.equal(open.mock.callCount(), 0);
  });

  it("keeps a failed callback's picker available and never retries the workspace opener", async (t) => {
    const { open } = fixture.registerViewer(t);
    const override = t.mock.fn(async () => {
      throw new Error("Viewer failed");
    });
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
      const { open } = fixture.registerViewer(t);
      const override = t.mock.fn(async () => value);
      const host = await openWith([overrideFor(override)]);
      const workspaceOpen = t.mock.method(lumine.workspace, "open");

      await host.getModel().runAction("launcher:open-in-current-window");

      assert.equal(override.mock.callCount(), 1);
      assert.equal(workspaceOpen.mock.callCount(), 0);
      assert.equal(open.mock.callCount(), 0);
    });
  }

  it("rejects an overridden opener that disappears before the selected action", async (t) => {
    const { lease, open } = fixture.registerViewer(t);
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
      const { open } = fixture.registerViewer(t);
      const { promise: pending, resolve: release } = Promise.withResolvers();
      const { promise: began, resolve: started } = Promise.withResolvers();
      const override = t.mock.fn((uri, options) => {
        started(options);
        return pending;
      });
      const host = await openWith([overrideFor(override)]);
      const execute = t.mock.method(fixture.main, "execute");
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
    const { lease } = fixture.registerViewer(t);
    const source = lumine.workspace.getActivePane();
    const { window, pane } = fixture.hiddenEditorWindow(t);
    const { promise: pendingResult, resolve: release } = Promise.withResolvers();
    fixture.detachedWindow.mock.mockImplementation(() => pendingResult);
    const override = t.mock.fn(async () => null);
    const host = await openWith([overrideFor(override, ["detached-window"])], { pane: source });
    const action = host.getModel().runAction("launcher:open-in-detached-window");
    await conditionPromise(() => fixture.detachedWindow.mock.callCount() === 1);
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
    const malformed = invalidOverrides(valid);
    const notification = t.mock.method(lumine.notifications, "addError", () => {});
    const native = t.mock.method(lumine.workspace.getMainWindow(), "showOpenDialog", () => {});
    for (const [label, descriptors] of malformed) {
      assert.equal(await openWith(descriptors), undefined, label);
    }
    assert.equal(await service.open({ openerOverrides: [valid] }), undefined);
    assert.equal(await openWith([valid], { project: { paths: [fixture.folder] } }), undefined);
    assert.equal(notification.mock.callCount(), malformed.length + 2);
    assert.equal(native.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(fixture.main.requests.size, 0);
    assert.equal(fixture.main.pickers.size, 0);
  });

  it("rejects a directory override without offering directory actions", async (t) => {
    const override = t.mock.fn(async () => null);
    const notification = t.mock.method(lumine.notifications, "addWarning", () => {});

    assert.equal(await openWith([overrideFor(override)], { path: fixture.folder }), undefined);

    assert.deepEqual(globalThis.callArgs(notification), [
      ["Opener overrides require an explicit file path."],
    ]);
    assert.equal(override.mock.callCount(), 0);
    assert.equal(fixture.main.requests.size, 0);
    assert.equal(fixture.main.pickers.size, 0);
  });
});
