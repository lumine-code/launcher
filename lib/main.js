const path = require("node:path");
const { CompositeDisposable, Disposable } = require("lumine");
const ProviderRegistry = require("./provider-registry");

class LauncherPackage {
  activate() {
    this.disposables = new CompositeDisposable();
    this.treeConnections = new Set();
    this.busyConnections = new Set();
    this.pickers = new Map();
    this.requests = new Map();
    this.operations = new Set();
    this.providers = new ProviderRegistry(() => this.refreshProviders());
    this.disposables.add(
      lumine.commands.add("lumine-workspace", {
        "launcher:open": {
          description: "Choose how and where to open an existing resource.",
          didDispatch: (event) => this.open(event),
        },
        "launcher:new": {
          description: "Choose new content for the current editor pane.",
          didDispatch: (event) => this.create(event),
        },
        "launcher:open-resource": {
          description: "Choose a file or how to open the selected resource.",
          isAvailable: (event) => this.canOpenResource(event),
          hiddenInCommandPalette: true,
          didDispatch: (event) => this.openResource(event),
        },
      }),
    );
    // The menu collects rows from the clicked tab and its ancestors.
    const isTabClick = ({ target }) => target.closest(".tab-bar > .tab") !== null;
    this.disposables.add(
      lumine.contextMenu.add({
        "lumine-pane:not(lumine-dock lumine-pane) > .tab-bar": [
          { type: "separator" },
          { label: "New…", command: "launcher:new", group: "views", order: 10 },
          {
            label: "Open…",
            command: "launcher:open",
            group: "views",
            order: 20,
            shouldDisplay: (event) => !isTabClick(event),
          },
          {
            label: "Open…",
            command: "launcher:open-resource",
            group: "views",
            order: 20,
            shouldDisplay: isTabClick,
          },
          { type: "separator" },
        ],
      }),
    );
  }

  async deactivate() {
    const pickers = [...(this.pickers?.values() ?? [])];
    this.providers?.dispose();
    this.disposables?.dispose();
    this.disposables = null;
    for (const controller of this.operations ?? []) controller.abort();
    this.operations?.clear();
    this.treeConnections?.clear();
    this.treeView = null;
    this.pickers?.clear();
    for (const { controller } of this.requests?.values() ?? []) controller.abort();
    this.requests?.clear();
    await Promise.all(pickers.map(({ host }) => host.destroy()));
  }

  consumeTreeViewSelection(service) {
    const connections = this.treeConnections;
    if (!this.disposables || this.disposables.disposed) return new Disposable();
    const record = { service };
    connections.add(record);
    this.treeView = service;
    lumine.commands.invalidateAvailability();
    return new Disposable(() => {
      connections.delete(record);
      if (this.treeConnections === connections) {
        this.treeView = [...connections].at(-1)?.service ?? null;
        lumine.commands.invalidateAvailability();
      }
    });
  }

  consumeBusySignal(service) {
    const owner = this.disposables;
    if (!owner || owner.disposed) return new Disposable();
    const connections = this.busyConnections;
    const connection = { service, reports: new CompositeDisposable() };
    connections.add(connection);
    const lease = new Disposable(() => {
      connections.delete(connection);
      owner.remove(lease);
      connection.reports.dispose();
    });
    owner.add(lease);
    return lease;
  }

  startBusySignal(title, signal) {
    const connection = [...(this.busyConnections ?? [])].at(-1);
    if (!connection || signal?.aborted) return;
    const provider = connection.service.create();
    if (connection.reports.disposed || signal?.aborted) {
      provider.dispose();
      return;
    }
    const finish = () => report.dispose();
    const report = new Disposable(() => {
      signal?.removeEventListener("abort", finish);
      connection.reports.remove(report);
      provider.dispose();
    });
    connection.reports.add(report);
    signal?.addEventListener("abort", finish, { once: true });
    try {
      provider.add(title);
      return report;
    } catch (error) {
      report.dispose();
      throw error;
    }
  }

  provideBackgroundTips() {
    return {
      packageName: "launcher",
      tips: [
        "Choose New Content… from File to create a content type supplied by an active package.",
        "Use {{ 'launcher:open-resource' | keystroke }} in the tree view to choose how and where a resource opens.",
      ],
    };
  }

  async resolveContext(event, signal) {
    const context = await require("./path-context").resolvePathContext(this, event, signal);
    if (!context || context.path) return context;
    return require("./file-picker")(this, context, signal);
  }

  availableChoices(context) {
    return require("./path-context").availableChoices(context);
  }

  open(event) {
    return this.show("open", event);
  }

  canOpenResource(event) {
    if (event.target?.closest?.(".tree-view"))
      return this.treeView?.getSelectionSnapshot?.().count === 1;
    const context = event.context ?? lumine.workspace.resolveCommandContext(event);
    const item = event.target?.closest?.(".tab")?.item ?? context.documentItem;
    return item
      ? Boolean(item.getPath?.())
      : context.pane?.getContainer?.().getLocation() === "center";
  }

  openResource(event) {
    const target = event?.target ?? lumine.workspace.getElement();
    const context = event?.context ?? lumine.workspace.resolveCommandContext(event ?? target);
    let resourcePath;
    if (target.closest?.(".tree-view")) {
      const paths = this.treeView?.selectedPaths() ?? [];
      if (paths.length === 0) return;
      if (paths.length !== 1) {
        lumine.notifications.addWarning("Select one file or folder to open.");
        return;
      }
      [resourcePath] = paths;
    } else {
      const item = target.closest?.(".tab")?.item ?? context.documentItem;
      if (!item) {
        if (!this.canOpenResource({ target, context })) return;
        return this.open({ target, context, detail: { pane: context.documentPane } });
      }
      resourcePath = item.getPath?.();
      if (!resourcePath) {
        lumine.notifications.addWarning("The selected content has no saved resource to open.");
        return;
      }
    }
    return this.open({ target, detail: { path: resourcePath, pane: context.documentPane } });
  }

  create(event) {
    return this.show("new", event);
  }

  consumeLauncher(provider) {
    return this.providers.add(provider);
  }

  provideLauncher() {
    const owner = this.disposables;
    const dispatch = async (method, options = {}) => {
      if (this.disposables !== owner || owner.disposed) {
        throw new Error("The launcher service has been retired.");
      }
      return this[method]({
        target: options.pane?.getElement() ?? lumine.workspace.getElement(),
        detail: options,
      });
    };
    return {
      open: (options) => dispatch("open", options),
      create: (options) => dispatch("create", options),
    };
  }

  refreshProviders() {
    for (const record of this.pickers.values()) {
      if (record.mode === "new") {
        void record.host.getModel().setItems(this.providers.choices());
      }
    }
  }

  creationContext(event) {
    const context = event?.context ?? lumine.workspace.resolveCommandContext(event);
    const pane = event?.detail?.pane ?? context.documentPane;
    const window =
      context.destinationWindow ?? pane?.getContainer?.()?.getWindow?.() ?? context.window;
    if (!window || window.isDestroyed()) return null;
    if (!window.getEditorContainer().getPanes().includes(pane)) {
      lumine.notifications.addWarning("Choose an available editor pane.");
      return null;
    }
    return { pane, window };
  }

  async show(mode, event) {
    const owner = this.disposables;
    if (!owner || owner.disposed) return;
    const target = event?.target ?? lumine.workspace.getElement();
    const context = event?.context ?? lumine.workspace.resolveCommandContext(event ?? target);
    const detail = { ...event?.detail };
    if (mode === "open" && detail.openerOverrides !== undefined) {
      try {
        detail.openerOverrides = require("./opener-overrides").snapshotOpenerOverrides(
          detail.openerOverrides,
          detail,
        );
      } catch (error) {
        lumine.notifications.addError("Unable to show Launcher.", {
          detail: error.message,
          dismissable: true,
        });
        return;
      }
    }
    if (Array.isArray(detail.project?.paths)) {
      detail.project = { ...detail.project, paths: [...detail.project.paths] };
    }
    const pane = detail.pane ?? context.documentPane;
    const window =
      context.destinationWindow ?? pane?.getContainer?.()?.getWindow?.() ?? context.window;
    const invocation = {
      target,
      detail,
      context: { ...context, destinationWindow: window },
    };
    const existing = this.pickers.get(window);
    if (existing?.mode === mode) {
      existing.host.cancel();
      return;
    }
    if (existing) await existing.host.destroy();
    const pending = this.requests.get(window);
    if (pending) {
      pending.controller.abort();
      this.requests.delete(window);
      if (pending.mode === mode) return;
    }
    const request = { controller: new AbortController(), mode };
    this.requests.set(window, request);
    try {
      const context =
        mode === "open"
          ? await this.resolveContext(invocation, request.controller.signal)
          : this.creationContext(invocation);
      if (
        this.disposables !== owner ||
        owner.disposed ||
        !context ||
        this.requests.get(window) !== request
      ) {
        if (this.requests.get(window) === request) this.requests.delete(window);
        return;
      }
      return mode === "open"
        ? await this.showForContext(context, request)
        : await this.showNew(context, request);
    } catch (error) {
      if (this.requests.get(window) === request) this.requests.delete(window);
      if (error.name !== "AbortError" && this.disposables === owner) {
        lumine.notifications.addError("Unable to show Launcher.", {
          detail: error.message,
          dismissable: true,
        });
      }
    }
  }

  async showNew(context, request) {
    return this.showPicker(
      { context, request, mode: "new" },
      {
        items: this.providers.choices(),
        getItemId: (item) => item.id,
        placeholderText: "Choose what to create",
        search: { getFilterText: (item) => item.label },
        renderItem: (item, { highlight }) => ({ primary: highlight(item.label) }),
        commands: {
          "launcher:create": {
            description: "Create the selected content in the captured editor pane.",
            didDispatch: (event) => {
              event.stopPropagation();
              return this.createItem(context, event.detail.item, event.detail.signal);
            },
          },
        },
        actions: [
          { command: "launcher:create", context: "item", primary: true, disposition: "close" },
        ],
      },
      { className: "launcher launcher-new", crumb: "New", window: context.window },
    );
  }

  createItem(context, choice, signal) {
    return require("./creation")(this, context, choice, signal);
  }

  async showForContext(context, request = { controller: new AbortController() }) {
    const owner = this.disposables;
    if (!owner || owner.disposed) return;
    this.requests.set(context.window, request);
    await this.pickers.get(context.window)?.host.destroy();
    if (
      this.disposables !== owner ||
      context.window.isDestroyed() ||
      !context.window.getEditorContainer().getPanes().includes(context.pane) ||
      this.requests.get(context.window) !== request
    )
      return;
    const session = { context, request, mode: "open" };
    return this.showPicker(session, require("./open-picker").pickerOptions(this, context), {
      className: context.pathKind === "file" ? "launcher launcher-file" : "launcher",
      crumb: "Open",
      window: context.window,
    });
  }

  async showPicker(session, modelOptions, hostOptions) {
    const { context, request } = session;
    const host = lumine.workspace.addSelectList(modelOptions, hostOptions);
    session.host = host;
    session.closing = false;
    this.pickers.set(context.window, session);
    const subscriptions = new CompositeDisposable(
      context.pane.onDidDestroy(() => void host.destroy()),
      context.window.onWillDestroy(() => void host.destroy()),
      host.onDidHide(() => {
        session.closing = true;
        if (!host.getModel().isActionPending()) void host.destroy();
      }),
      host.onDidFinishAction(() => {
        if (session.closing) void host.destroy();
      }),
      host.onDidCancel(() => void host.destroy()),
      host.onDidDestroy(() => {
        if (this.pickers.get(context.window) === session) this.pickers.delete(context.window);
        if (this.requests.get(context.window) === request) this.requests.delete(context.window);
        request.controller.abort();
        subscriptions.dispose();
      }),
    );
    try {
      await host.show({ crumb: true });
      return host;
    } catch (error) {
      await host.destroy();
      throw error;
    }
  }

  async execute(context, selected, destination, signal) {
    const target = context.project ? "project" : path.basename(context.path) || "folder";
    const title =
      selected.sideEffect && !selected.openerOverride ? selected.label : `Opening ${target}`;
    const report = this.startBusySignal(title, signal);
    try {
      return await require("./path-opening")(this, context, selected, destination, signal);
    } finally {
      report?.dispose();
    }
  }

  startBackgroundOpen(context, choice, signal) {
    const { pane, window } = context;
    if (
      !this.disposables ||
      this.disposables.disposed ||
      signal?.aborted ||
      pane.isDestroyed() ||
      window.isDestroyed()
    )
      return;

    // The system can take time to respond after the picker closes.
    const controller = new AbortController();
    const operations = this.operations;
    operations.add(controller);
    const lifetime = new CompositeDisposable(
      pane.onDidDestroy(() => controller.abort()),
      window.onWillDestroy(() => controller.abort()),
    );
    void this.execute(context, choice, "current", controller.signal)
      .catch((error) => {
        if (controller.signal.aborted || error?.name === "AbortError") return;
        lumine.notifications.addError("Unable to run the system opening action.", {
          detail: error?.message ?? String(error),
          dismissable: true,
        });
      })
      .finally(() => {
        lifetime.dispose();
        operations.delete(controller);
      });
  }
}

module.exports = new LauncherPackage();
