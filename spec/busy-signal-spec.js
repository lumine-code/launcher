const fs = require("node:fs/promises");
const { CompositeDisposable } = require("lumine");

describe("Launcher busy signal", () => {
  let main, leases, deferred;

  beforeEach(async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
    leases = new CompositeDisposable();
    deferred = [];
    main = (await lumine.packages.activatePackage("launcher")).mainModule;
  });

  afterEach(async () => {
    for (const result of deferred) result.resolve();
    await lumine.packages.deactivatePackage("launcher");
    leases.dispose();
    await lumine.packages.deactivatePackage("open-external");
    for (const pane of lumine.workspace.getPanes()) {
      for (const item of [...pane.getItems()]) await pane.destroyItem(item, true);
    }
  });

  function delay() {
    const result = Promise.withResolvers();
    deferred.push(result);
    return result;
  }

  function provideBusySignal() {
    const active = new Set();
    const service = {
      create() {
        const titles = new Set();
        return {
          add(title) {
            titles.add(title);
            active.add(titles);
          },
          remove(title) {
            titles.delete(title);
            if (titles.size === 0) active.delete(titles);
          },
          changeTitle(title, oldTitle) {
            if (titles.delete(oldTitle)) titles.add(title);
          },
          clear() {
            titles.clear();
            active.delete(titles);
          },
          dispose() {
            this.clear();
          },
        };
      },
    };
    const lease = lumine.packages.serviceHub.provide("busy-signal", "1.0.0", service);
    leases.add(lease);
    return { active, lease };
  }

  async function openFile(id, options) {
    const host = await main.open({
      target: lumine.workspace.getElement(),
      detail: { path: __filename, ...options },
    });
    await host.getModel().selectItemById(id);
    expect(host.getModel().getSelectedItem().id).toBe(id);
    return host;
  }

  async function startExternalOpen(result) {
    await lumine.packages.activatePackage("open-external");
    const shell = spyOn(lumine.shell, "openPath").and.returnValue(result.promise);
    const host = await openFile("open-external");
    const action = host.getModel().confirmSelection();
    await conditionPromise(
      () => host.isDestroyed() && shell.calls.any(),
      "External open handed off after Launcher closes",
    );
    expect((await action).status).toBe("success");
  }

  it("reports a file opener while it runs and clears the report on completion", async () => {
    const { active } = provideBusySignal();
    const result = delay();
    const host = await openFile("text-editor");
    expect(active.size).toBe(0);

    const open = spyOn(lumine.workspace, "open").and.returnValue(result.promise);
    const action = host.getModel().confirmSelection();
    await conditionPromise(() => open.calls.any(), "Launcher running the file opener");
    expect(active.size).toBe(1);

    result.resolve();
    expect((await action).status).toBe("success");
    expect(active.size).toBe(0);
  });

  it("clears only the cancelled report when two operations have the same title", async () => {
    const { active } = provideBusySignal();
    const first = delay();
    const second = delay();
    const host = await openFile("text-editor");
    const context = main.pickers.get(host.window).context;
    const choice = host.getModel().getSelectedItem();
    const open = spyOn(lumine.workspace, "open").and.returnValues(first.promise, second.promise);
    const action = host.getModel().confirmSelection();
    await conditionPromise(() => open.calls.any(), "Launcher running the first opener");
    const opening = main.execute(context, choice, "current");
    await conditionPromise(() => open.calls.count() === 2, "Launcher running the second opener");
    expect(active.size).toBe(2);

    host.cancel();
    expect((await action).status).toBe("aborted");
    expect(active.size).toBe(1);

    second.resolve();
    await opening;
    expect(active.size).toBe(0);
  });

  it("reports the path lookup after choosing a file in the native dialog", async () => {
    const { active } = provideBusySignal();
    const selection = delay();
    const lookup = delay();
    const window = lumine.workspace.getMainWindow();
    const chooseFile = spyOn(window, "showOpenDialog").and.returnValue(selection.promise);
    const realStat = fs.stat;
    let checking = false;
    spyOn(fs, "stat").and.callFake((path, ...args) => {
      if (path !== __filename) return realStat(path, ...args);
      checking = true;
      return lookup.promise;
    });

    const opening = main.open({ target: lumine.workspace.getElement() });
    await conditionPromise(() => chooseFile.calls.any(), "Launcher waiting for the native dialog");
    expect(active.size).toBe(0);
    selection.resolve({ canceled: false, filePaths: [__filename] });
    await conditionPromise(() => checking, "Launcher checking the chosen file");
    expect(active.size).toBe(1);

    lookup.resolve(await realStat(__filename));
    expect((await opening).isVisible()).toBe(true);
    expect(active.size).toBe(0);
  });

  it("reports content creation while its provider runs", async () => {
    const { active } = provideBusySignal();
    const result = delay();
    const create = jasmine.createSpy("create content").and.returnValue(result.promise);
    leases.add(main.consumeLauncher({ id: "busy-content", label: "Busy Content", create }));
    const host = await main.create({ target: lumine.workspace.getElement() });
    await host.getModel().selectItemById("busy-content");
    expect(active.size).toBe(0);

    const action = host.getModel().confirmSelection();
    await conditionPromise(() => create.calls.any(), "Launcher running the content provider");
    expect(active.size).toBe(1);

    result.resolve(lumine.workspace.buildTextEditor());
    expect((await action).status).toBe("success");
    expect(active.size).toBe(0);
  });

  for (const outcome of ["success", "error"]) {
    it(`keeps one Open Externally report after Launcher closes and clears it on ${outcome}`, async () => {
      const { active } = provideBusySignal();
      const result = delay();
      const warning = spyOn(lumine.notifications, "addWarning");
      await startExternalOpen(result);
      expect(active.size).toBe(1);

      if (outcome === "error") result.reject(new Error("System opening failed"));
      else result.resolve("");
      await conditionPromise(() => active.size === 0, "External open busy report cleared");
      expect(warning.calls.any()).toBe(outcome === "error");
    });
  }

  it("reports a request override of an external opener while its callback runs", async () => {
    await lumine.packages.activatePackage("open-external");
    const { active } = provideBusySignal();
    const result = delay();
    const override = jasmine.createSpy("open request override").and.returnValue(result.promise);
    const shell = spyOn(lumine.shell, "openPath");
    const host = await openFile("open-external", {
      openerOverrides: [{ id: "open-external", destinations: ["current"], open: override }],
    });
    expect(active.size).toBe(0);

    const action = host.getModel().confirmSelection();
    await conditionPromise(() => override.calls.any(), "Launcher running the opener override");
    expect(active.size).toBe(1);
    expect(shell).not.toHaveBeenCalled();

    result.resolve();
    expect((await action).status).toBe("success");
    expect(active.size).toBe(0);
  });

  it("clears a retired service's report and uses its replacement", async () => {
    const first = provideBusySignal();
    const result = delay();
    await startExternalOpen(result);
    expect(first.active.size).toBe(1);
    first.lease.dispose();
    expect(first.active.size).toBe(0);

    const replacement = provideBusySignal();
    const host = await openFile("text-editor");
    const opening = delay();
    const open = spyOn(lumine.workspace, "open").and.returnValue(opening.promise);
    const action = host.getModel().confirmSelection();
    await conditionPromise(() => open.calls.any(), "Launcher running with the replacement service");
    expect(replacement.active.size).toBe(1);
    expect(first.active.size).toBe(0);

    opening.resolve();
    expect((await action).status).toBe("success");
    expect(replacement.active.size).toBe(0);
  });

  it("keeps a handed-off open reported when Launcher is deactivated", async () => {
    const { active } = provideBusySignal();
    const result = delay();
    await startExternalOpen(result);
    expect(active.size).toBe(1);

    await lumine.packages.deactivatePackage("launcher");
    expect(active.size).toBe(1);

    result.resolve("");
    await conditionPromise(() => active.size === 0, "External open busy report cleared");
  });

  it("opens a file without a busy signal provider", async () => {
    const host = await openFile("text-editor");
    await expectAsync(host.getModel().confirmSelection()).toBeResolved();
    expect(lumine.workspace.getActiveTextEditor()?.getPath()).toBe(__filename);
  });
});
