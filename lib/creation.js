const { CompositeDisposable, waitWithSignal } = require("lumine");
const { abortIfNeeded, cancelOpening } = require("./opening");

function discard(item) {
  if (item && !lumine.workspace.paneForItem(item) && !item.isDestroyed?.()) {
    item.destroy?.();
  }
}

async function createContent(launcher, context, choice, signal) {
  const owner = launcher.disposables;
  if (
    !owner ||
    owner.disposed ||
    context.window.isDestroyed() ||
    !context.window.getEditorContainer().getPanes().includes(context.pane)
  ) {
    cancelOpening();
  }
  const record = launcher.providers.get(choice.id);
  if (!record) throw new Error("The selected content type is no longer available.");
  const controller = new AbortController();
  launcher.operations.add(controller);
  const lifetime = new CompositeDisposable(
    context.pane.onDidDestroy(() => controller.abort()),
    context.window.onWillDestroy(() => controller.abort()),
  );
  const signals = [record.controller.signal, controller.signal];
  if (signal) signals.push(signal);
  const creationSignal = AbortSignal.any(signals);
  let item;
  try {
    abortIfNeeded(creationSignal);
    const creation = Promise.resolve().then(async () => {
      abortIfNeeded(creationSignal);
      const created = await record.provider.create({ ...context, signal: creationSignal });
      // Take ownership before settling the wait. A late result must be
      // discarded here if the caller's finally block has already run.
      if (creationSignal.aborted) discard(created);
      else item = created;
    });
    await waitWithSignal(creation, creationSignal, cancelOpening);
    abortIfNeeded(creationSignal);
    if (
      launcher.disposables !== owner ||
      owner.disposed ||
      context.window.isDestroyed() ||
      !context.window.getEditorContainer().getPanes().includes(context.pane)
    )
      return;
    if (
      !item ||
      typeof item.getTitle !== "function" ||
      item.isDestroyed?.() ||
      lumine.workspace.paneForItem(item)
    ) {
      throw new Error("A launcher provider must create a fresh, unattached pane item.");
    }
    if (
      !(item.getAllowedLocations?.() ?? [item.getDefaultLocation?.() ?? "center"]).includes(
        "center",
      )
    ) {
      throw new Error("The selected content cannot open in the editor area.");
    }
    return await lumine.workspace.open(item, {
      pane: context.pane,
      location: "center",
      pending: false,
      signal: creationSignal,
    });
  } finally {
    launcher.operations.delete(controller);
    lifetime.dispose();
    discard(item);
  }
}

module.exports = createContent;
