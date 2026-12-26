// Use the same cases for validation and for the public launcher's failure path.
module.exports = function invalidOverrides(valid) {
  return [
    ["null", null],
    ["a non-array object", {}],
    ["a missing descriptor", [null]],
    ["a sparse descriptor array", Array(1)],
    ["an empty ID", [{ ...valid, id: "" }]],
    ["duplicate IDs", [valid, valid]],
    ["an empty destination list", [{ ...valid, destinations: [] }]],
    ["a sparse destination list", [{ ...valid, destinations: Array(1) }]],
    ["duplicate destinations", [{ ...valid, destinations: ["current", "current"] }]],
    ["an unsupported destination", [{ ...valid, destinations: ["new-window"] }]],
    ["a missing callback", [{ ...valid, open: false }]],
  ];
};
