function cancelOpening() {
  const error = new Error("Opening was cancelled.");
  error.name = "AbortError";
  throw error;
}

function abortIfNeeded(signal) {
  if (signal?.aborted) cancelOpening();
}

function supports(choice, destination) {
  if (destination === "this-window" && !choice.openerOverride) {
    return (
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
