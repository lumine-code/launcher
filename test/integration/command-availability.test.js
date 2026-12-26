const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { CompositeDisposable } = require("lumine");
describe("Launcher resource command availability", () => {
  let main, target, leases, snapshot;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("launcher")).mainModule;
    target = document.createElement("div");
    target.className = "tree-view";
    lumine.workspace.getElement().appendChild(target);
    leases = new CompositeDisposable();
    snapshot = { count: 0 };
    leases.add(
      main.consumeTreeViewSelection({
        getSelectionSnapshot: () => snapshot,
        selectedPaths() {
          throw Error("query initialized tree");
        },
      }),
    );
  });
  afterEach(() => {
    leases.dispose();
    target.remove();
  });
  it("allows global Open independently but requires one selected resource in the tree", () => {
    const has = (id) => lumine.commands.canDispatch(target, "launcher:" + id);
    assert.equal(has("open-resource"), false);
    assert.equal(has("open"), true);
    snapshot = { count: 2 };
    assert.equal(has("open-resource"), false);
    snapshot = { count: 1 };
    assert.equal(has("open-resource"), true);
  });

  it("allows contextual Open in an empty pane and rejects an unsaved document", async () => {
    const pane = lumine.workspace.getCenter().getActivePane();
    const emptyView = pane.getElement().querySelector(".item-views");
    assert.equal(lumine.commands.canDispatch(emptyView, "launcher:open-resource"), true);

    const editor = await lumine.workspace.open();
    assert.equal(lumine.commands.canDispatch(editor.getElement(), "launcher:open-resource"), false);
    await pane.destroyItem(editor);
  });
});
