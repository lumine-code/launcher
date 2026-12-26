const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fsPromises = require("node:fs/promises");
const { createOpenFixture } = require("../helpers/open");

describe("Cancelling and retiring opening requests", () => {
  let fixture;
  beforeEach(async (t) => {
    fixture = await createOpenFixture(t);
  });
  afterEach(() => fixture?.dispose());

  it("disposes the native picker on a second toggle and on package deactivation", async () => {
    const first = await fixture.show();
    await fixture.show();
    assert.equal(first.isDestroyed(), true);
    const second = await fixture.show();
    await lumine.packages.deactivatePackage("launcher");

    assert.equal(second.isDestroyed(), true);
    assert.equal(second.getModel().isDestroyed(), true);
    assert.ok(
      !lumine.commands
        .findCommands({ target: lumine.workspace.getElement() })
        .map(({ name }) => name)
        .includes("launcher:open"),
    );
  });

  for (const retirement of ["deactivation", "a second toggle"]) {
    it("discards a pending path lookup after " + retirement, async (t) => {
      const lookup = Promise.withResolvers();
      const stat = t.mock.method(fsPromises, "stat", () => lookup.promise);
      const addSelectList = t.mock.method(lumine.workspace, "addSelectList");
      const pending = fixture.show();
      await flushMicrotasks();
      if (retirement === "deactivation") await lumine.packages.deactivatePackage("launcher");
      else await fixture.show();
      lookup.resolve({ isFile: () => true, isDirectory: () => false });
      await pending;
      assert.equal(stat.mock.callCount(), 1);
      assert.equal(addSelectList.mock.callCount(), 0);
      if (retirement === "a second toggle") assert.equal(fixture.main.requests.size, 0);
    });
  }

  it("does not replace a newer picker with the cancelled earlier path lookup", async (t) => {
    const lookups = [];
    t.mock.method(fsPromises, "stat", () => new Promise((resolve) => lookups.push(resolve)));
    const first = fixture.show();
    await flushMicrotasks();
    await fixture.show();
    fixture.selected = [fixture.otherFile];
    const second = fixture.show();
    await flushMicrotasks();
    lookups[1]({ isFile: () => true, isDirectory: () => false });
    const host = await second;
    lookups[0]({ isFile: () => true, isDirectory: () => false });
    assert.equal(await first, undefined);
    const open = t.mock.method(lumine.workspace, "open");
    await host.getModel().runAction("launcher:open-in-current-window");

    assert.equal(open.mock.calls.at(-1).arguments[0], fixture.otherFile);
    assert.equal(fixture.main.requests.size, 0);
  });

  it("cleans up a failed opener discovery and allows a later toggle", async (t) => {
    const catalog = t.mock.method(lumine.workspace, "getAvailablePathOpeners", () => {
      throw new Error("Discovery failed");
    });
    const error = t.mock.method(lumine.notifications, "addError", () => {});
    await fixture.show();

    assert.deepEqual(globalThis.callArgs(error), [
      [
        "Unable to show Launcher.",
        {
          detail: "Discovery failed",
          dismissable: true,
        },
      ],
    ]);
    assert.equal(fixture.main.requests.size, 0);
    assert.equal(fixture.main.pickers.size, 0);
    catalog.mock.restore();
    const host = await fixture.show();
    assert.equal(host.isVisible(), true);
  });

  for (const retirement of ["cancellation", "deactivation"]) {
    it(`discards a late viewer after picker ${retirement}`, async (t) => {
      const { promise: constructing, resolve: release } = Promise.withResolvers();
      const { promise: began, resolve: started } = Promise.withResolvers();
      const { viewer } = fixture.registerViewer(t, {
        open: (_uri, options) => {
          started(options);
          return constructing;
        },
      });
      const open = t.mock.method(lumine.workspace, "open");
      const host = await fixture.show();
      const action = host.getModel().runAction("launcher:open-in-current-window");
      const options = await began;
      if (retirement === "deactivation") await lumine.packages.deactivatePackage("launcher");
      else host.cancel();
      const result = await action;

      assert.equal(result.status, "aborted");
      assert.equal(options.signal.aborted, true);
      release(viewer);
      await open.mock.calls.at(-1).result;
      await flushMicrotasks();
      assert.equal(lumine.workspace.paneForItem(viewer), undefined);
      assert.equal(viewer.destroy.mock.callCount(), 1);
      assert.equal(host.isDestroyed(), true);
    });
  }

  it("cancels a delayed selected viewer when Switch Project and Open keeps the current project", async (t) => {
    lumine.project.setPaths([fixture.scratch]);
    const setState = t.mock.method(lumine.project, "setState", async () => false);
    const { promise: constructing, resolve: release } = Promise.withResolvers();
    const { promise: began, resolve: started } = Promise.withResolvers();
    const { viewer } = fixture.registerViewer(t, {
      isDefaultEligible: () => false,
      open: (_uri, options) => {
        started(options);
        return constructing;
      },
    });
    const open = t.mock.method(lumine.workspace, "open");
    const host = await fixture.show();
    await host.getModel().selectItemById("launcher:spec-viewer");
    const action = host.getModel().runAction("launcher:switch-project-and-open");
    const options = await began;
    host.cancel();
    const result = await action;

    assert.equal(result.status, "aborted");
    assert.deepEqual(globalThis.callArgs(setState), [[[fixture.scratch]]]);
    assert.equal(open.mock.calls.at(-1).arguments[1].signal, result.signal);
    assert.equal(options.signal.aborted, true);
    release(viewer);
    await open.mock.calls.at(-1).result;
    await flushMicrotasks();
    assert.equal(lumine.workspace.paneForItem(viewer), undefined);
    assert.equal(viewer.destroy.mock.callCount(), 1);
    assert.equal(host.isDestroyed(), true);
  });

  it("does not focus a detached window after cancellation while its show request is pending", async (t) => {
    fixture.registerViewer(t);
    const { window } = fixture.hiddenEditorWindow(t);
    const { promise, resolve: release } = Promise.withResolvers();
    window.show.mock.mockImplementationOnce(() => promise);
    const execute = t.mock.method(fixture.main, "execute");
    const host = await fixture.show();
    const action = host.getModel().runAction("launcher:open-in-detached-window");
    await conditionPromise(() => window.show.mock.callCount() === 1);
    host.cancel();

    assert.equal((await action).status, "aborted");
    release();
    await assert.rejects(
      execute.mock.calls.at(-1).result,
      (error) => error instanceof Error && error.message === "Opening was cancelled.",
    );
    assert.equal(window.show.mock.callCount(), 1);
    assert.equal(window.focus.mock.callCount(), 0);
    assert.equal(host.isDestroyed(), true);
  });

  it("closes an empty detached window when cancellation overtakes its construction", async (t) => {
    const { window, pane } = fixture.hiddenEditorWindow(t);
    const { promise: pendingResult, resolve: release } = Promise.withResolvers();
    fixture.detachedWindow.mock.mockImplementation(() => pendingResult);
    const host = await fixture.show();
    const list = host.getModel();
    const open = t.mock.method(lumine.workspace, "open");
    const action = list.runAction("launcher:open-in-detached-window");
    await conditionPromise(() => fixture.detachedWindow.mock.callCount() === 1);
    host.cancel();
    assert.equal((await action).status, "aborted");
    release(window);
    await flushMicrotasks();

    assert.equal(window.destroy.mock.callCount(), 1);
    assert.equal(window.show.mock.callCount(), 0);
    assert.equal(window.focus.mock.callCount(), 0);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(pane.isDestroyed(), true);
  });

  it("rechecks an opener's availability before constructing a detached window", async (t) => {
    let available = true;
    fixture.registerViewer(t, { canOpen: () => available });
    const host = await fixture.show();
    available = false;
    await assert.rejects(
      host.getModel().runAction("launcher:open-in-detached-window"),
      (error) =>
        error instanceof Error && error.message === "The selected opener is no longer available.",
    );
    assert.equal(fixture.detachedWindow.mock.callCount(), 0);
    assert.equal(fixture.newWindow.mock.callCount(), 0);
  });
});
