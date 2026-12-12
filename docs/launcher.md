# launcher

Opens the resource or new-content picker in a captured workspace context.

|             |                                        |
| ----------- | -------------------------------------- |
| Version     | `1.0.0`                                |
| Provided by | Launcher's `provideLauncher()` method. |
| Consumed by | Packages that request a picker.        |
| Owner       | Launcher.                              |

## Registration

```json
{
  "consumedServices": {
    "launcher": {
      "versions": { "^1.0.0": "consumeLauncher" }
    }
  }
}
```

## Contract

```ts
type LauncherOpenerOverride = {
  id: string;
  destinations: Array<"current" | "detached-window" | "this-window">;
  open(
    filePath: string,
    options: WorkspaceOpenOptions & {
      pane: Pane;
      signal?: AbortSignal;
      pending?: boolean;
    },
  ): Promise<PaneItem | undefined | null>;
};

type Launcher = {
  open(options?: {
    pane?: Pane;
    path?: string;
    project?: { paths: string[]; devMode?: boolean; safeMode?: boolean };
    initialLine?: number;
    initialColumn?: number;
    uriFragment?: string;
    openerOverrides?: LauncherOpenerOverride[];
  }): Promise<SelectListHost | undefined>;
  create(options?: { pane?: Pane }): Promise<SelectListHost | undefined>;
};
```

`pane` is an available center pane and determines its presentation window. Capture it before awaiting unrelated work. Without a pane, Launcher captures the current document pane. `open` accepts either `path` or `project`; without either, it immediately shows the native file chooser, then displays the selected file's openers in Launcher. Cancelling this dialog ends the request without creating a Launcher list. Paths may be local paths or file URLs. Cursor positions are zero-based non-negative integers. A separate `uriFragment` overrides the fragment carried by a file URL.

The native file chooser starts at the first root from `lumine.project.getPaths()`. With no project roots, Launcher leaves the initial location to the system dialog.

## Request-scoped opener overrides

`openerOverrides` replaces how selected public openers open a file for this request. Each `id` matches an available public opener; its label and default selection remain unchanged. An override does not register a workspace opener or affect another Launcher request. Launcher snapshots the override list, destination lists, IDs and callback references before awaiting request preparation, so later mutations do not change the request.

Overrides require an explicit `path` identifying an existing file. Directory paths, `project` requests and requests that need a native chooser are rejected. Malformed entries, duplicate IDs, unsupported destination values and non-function `open` callbacks are rejected cleanly. Each override's actions are limited to the intersection of the public opener's supported destinations and its `destinations` list. Callbacks can use `current`, `detached-window` and `this-window`; `new-window` is unavailable because callbacks cannot cross into another editor process.

The callback receives the resolved file path and the standard workspace opening options for the chosen action, including its destination pane, cursor positions and URI fragment when supplied. `WorkspaceOpenOptions` denotes the ordinary `workspace.open()` options; `pending` and other presentation options depend on the selected action. The callback owns opening and presenting its item, and returns that item or `undefined` or `null` when nothing opened. Launcher does not open or attach the returned item a second time.

The selected action's `signal` cancels unfinished opening work. Callbacks must honor cancellation before committing an open, release unused resources and avoid publishing an item after their provider retires. The caller owns the callback's provider-edge lifecycle; consuming Launcher does not keep another provider alive.

## Minimal example

```js
consumeLauncher(service) {
  this.launcher = service;
  return new Disposable(() => {
    if (this.launcher === service) this.launcher = null;
  });
}

async openResource(filePath) {
  const pane = lumine.workspace.resolveCommandContext(
    lumine.workspace.getElement(),
  ).documentPane;
  return this.launcher?.open({ path: filePath, pane });
}
```

## Behavior

The promise resolves when the picker is shown, rather than when an item is opened. The returned host exposes the ordinary select-list lifecycle. Requesting the same picker again dismisses it; requesting the other picker replaces it. Opening preserves the captured path, pane, positions, and fragment while the user chooses an action.

Commands `launcher:open` and `launcher:new` expose the same operations to menus and keymaps. Their event detail accepts the corresponding options. The contextual wrapper `launcher:open-resource` captures the selected tree entry or saved center item and passes its explicit path to Open. From an empty center pane it immediately requests a file through the native chooser. Global Open requests a file when no explicit path or project is supplied, regardless of editor focus. The default choice is selected when the list opens.

Each row represents one registered opener. Its ID stays the same across destinations. Clicking the row or confirming the selection runs its primary action. File and directory viewers default to **Open in Current Window**. Their Actions menu offers **Open in Detached Window** and **Open in New Window** when supported. A file viewer can also offer **Switch Project and Open**, which first switches the current project to the file's parent folder. Request overrides restricted to a single destination use that destination as the primary action.

For a directory or saved project, **Project Root** (`project-folder`) defaults to **Open in New Window**. Its **Switch Project in This Window** action is available when the current window already runs with every requested Dev or Safe mode. A `project` request preserves all its folders and launch modes. Directory viewers are offered only for a single directory supplied as `path`.

Launcher creates a detached editor window hidden and passes its pane to the opener. A workspace path opener can use `options.sourceWindow` to report failures in the initiating window. Launcher releases an empty destination and focuses a populated one only if the requested item is still active.

System actions such as **Open Externally** and **Show in Folder** let the picker close while the operating system responds. Launcher reports opening failures through notifications when the opener rejects.

## Teardown

Consumers return a Disposable that releases their reference when the service edge disappears. A retired service rejects further requests. Removing Launcher dismisses its pickers and aborts pending picker work, including override callbacks through their action signals. A system request already handed to Open External can finish after Launcher is removed. Callers remain responsible for releasing callback references and handling their providers' retirement. Consuming this service never activates Launcher.

## Versioning

The provider declares `1.0.0`, which includes `openerOverrides`. Consumers declare `^1.0.0`. This preproduction API replaces command requests under the former package name without aliases.
