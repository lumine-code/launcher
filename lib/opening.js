function cancelOpening() {
  const error = new Error("Opening was cancelled.");
  error.name = "AbortError";
  throw error;
}

function abortIfNeeded(signal) {
  if (signal?.aborted) cancelOpening();
}

function supports(choice, destination, pathKind) {
  if (choice.id === "project-folder") {
    return destination === "new-window" || destination === "this-window";
  }
  if (choice.sideEffect)
    return destination === "current" && choice.destinations.includes("current");
  if (destination === "this-window" && !choice.openerOverride) {
    return (
      pathKind === "file" &&
      choice.destinations.includes("current") &&
      choice.destinations.some((value) => value !== "current")
    );
  }
  return choice.destinations.includes(destination);
}

function canSwitchProjectInThisWindow(project) {
  return (
    (!project?.devMode || lumine.window.isDevMode()) &&
    (!project?.safeMode || lumine.window.isSafeMode())
  );
}

module.exports = { abortIfNeeded, cancelOpening, canSwitchProjectInThisWindow, supports };
