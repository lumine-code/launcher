const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");
const { CompositeDisposable } = require("lumine");

describe("Launcher operation boundaries", () => {
  let main, pack, leases;
  const loaded = (name) =>
    Object.values(require.cache).some(
      (entry) => entry?.filename === path.join(pack.path, "lib", name + ".js"),
    );

  beforeEach(async () => {
    if (lumine.packages.isPackageLoaded("launcher"))
      await lumine.packages.unloadPackage("launcher");
    pack = await lumine.packages.activatePackage("launcher");
    main = pack.mainModule;
    leases = new CompositeDisposable();
  });

  afterEach(async () => {
    leases.dispose();
    await lumine.packages.unloadPackage("launcher");
  });

  it("registers commands and exchanges providers without loading opening or creation code", (t) => {
    const create = t.mock.fn();
    leases.add(main.consumeLauncher({ id: "cold-provider", label: "Cold Provider", create }));
    const service = main.provideLauncher();
    assert.equal(typeof service.open, "function");
    assert.equal(typeof service.create, "function");
    assert.ok(
      ((items, expected) => items.some((item) => isDeepStrictEqual(item, expected)))(
        main.providers.choices(),
        { id: "cold-provider", label: "Cold Provider" },
      ),
    );
    for (const command of ["launcher:open", "launcher:new"])
      assert.equal(lumine.commands.canDispatch(lumine.workspace.getElement(), command), true);
    assert.equal(create.mock.callCount(), 0);
    for (const name of ["opening", "path-context", "path-opening", "creation"])
      assert.equal(loaded(name), false, name);
  });

  it("loads path discovery on the first actual query without loading opening or creation effects", () => {
    assert.equal(loaded("path-context"), false);
    const choices = main.availableChoices({ path: __filename, pathKind: "file" });
    assert.equal(
      choices.some(({ id }) => id === "text-editor"),
      true,
    );
    assert.equal(loaded("path-context"), true);
    assert.equal(loaded("opening"), true);
    assert.equal(loaded("path-opening"), false);
    assert.equal(loaded("creation"), false);
  });
});
