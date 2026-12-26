const { it } = require("node:test");
const assert = require("node:assert/strict");
const { snapshotOpenerOverrides } = require("../../lib/opener-overrides");
const invalidOverrides = require("../helpers/invalid-overrides");

const detail = { path: "example.txt" };
const valid = { id: "viewer", destinations: ["current"], open() {} };

for (const [label, entries] of invalidOverrides(valid)) {
  it("rejects " + label, () => {
    assert.throws(() => snapshotOpenerOverrides(entries, detail), /opener override/i);
  });
}

it("copies the callback and ordered destinations before asynchronous path resolution", () => {
  const descriptor = { ...valid, destinations: ["current", "this-window", "detached-window"] };
  const expected = [...descriptor.destinations];
  const snapshot = snapshotOpenerOverrides([descriptor], detail);
  descriptor.destinations.length = 0;
  descriptor.open = null;
  assert.equal(snapshot[0].open, valid.open);
  assert.deepEqual(snapshot[0].destinations, expected);
  for (const value of [snapshot, snapshot[0], snapshot[0].destinations])
    assert.ok(Object.isFrozen(value));
});

it("allows implicit opening only without overrides", () => {
  assert.equal(snapshotOpenerOverrides(undefined, {}), undefined);
  for (const request of [{}, { path: "" }, { ...detail, project: { paths: ["example"] } }])
    assert.throws(() => snapshotOpenerOverrides([valid], request), /explicit file path/);
});
