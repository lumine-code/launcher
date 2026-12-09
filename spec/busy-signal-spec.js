const { basename } = require("node:path");

describe("External opening from Launcher", () => {
  it("keeps the opener's only busy report after the picker closes and Launcher deactivates", async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
    const report = {
      add: jasmine.createSpy("add report"),
      dispose: jasmine.createSpy("dispose report"),
    };
    const create = jasmine.createSpy("create report").and.returnValue(report);
    const lease = lumine.packages.serviceHub.provide("busy-signal", "1.0.0", { create });
    const reply = Promise.withResolvers();

    try {
      await lumine.packages.activatePackage("open-external");
      const { mainModule } = await lumine.packages.activatePackage("launcher");
      const shell = spyOn(lumine.shell, "openPath").and.returnValue(reply.promise);
      const host = await mainModule.open({
        target: lumine.workspace.getElement(),
        detail: { path: __filename },
      });
      const list = host.getModel();
      await list.selectItemById("open-external");
      expect(list.getSelectedItem().id).toBe("open-external");

      const action = list.confirmSelection();
      await conditionPromise(
        () => host.isDestroyed() && shell.calls.any(),
        "External open handed off after Launcher closes",
      );
      expect((await action).status).toBe("success");
      expect(create).toHaveBeenCalledTimes(1);
      expect(report.add).toHaveBeenCalledOnceWith(`Opening ${basename(__filename)} externally`);

      await lumine.packages.deactivatePackage("launcher");
      expect(report.dispose).not.toHaveBeenCalled();

      reply.resolve("");
      await conditionPromise(() => report.dispose.calls.any(), "External open report cleared");
      expect(report.dispose).toHaveBeenCalledTimes(1);
    } finally {
      reply.resolve("");
      await lumine.packages.deactivatePackage("launcher");
      await lumine.packages.deactivatePackage("open-external");
      lease.dispose();
    }
  });
});
