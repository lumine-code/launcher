# launcher

Create workspace content and choose how and where to open resources.

## Features

- **New content**: choose a registered content type and create it in the captured editor pane.
- **File selection**: select an existing file from an empty editor pane through the system dialog.
- **Resource opening**: choose an available opener, with the default first and the text editor always available for files.
- **Window destinations**: open a document in the current window, a new project window, or a detached editor window.
- **Project and system actions**: open folders as projects, open resources externally, or reveal them in the system file manager.
- **Extensible providers**: packages contribute new content through a disposable service contract.

![Choose how to open a Markdown file, with the default editor identified.](.github/demo.png)

![Create text, notebook, terminal, or Graviss content in the editor area.](.github/demo-new.png)

## Installation

To install `launcher` search for it in the Install pane of the Lumine settings, or run the command `lumine --install lumine-code/launcher`.

## Commands

Commands available in `lumine-workspace`:

- `launcher:new`: choose new content for the current editor pane,
- `launcher:open`: choose a resource and how to open it,
- `launcher:open-resource`: choose how to open the selected resource, or choose a file from an empty center pane.

Use `launcher:use-default-action` to confirm the selected opening choice. The Actions menu shows it as **Use Default Action** with Enter.

File openers may also offer these window commands.

- `launcher:open-new-window`: use the selected opener in a new project window,
- `launcher:open-detached-window`: use the selected opener in a detached editor window,
- `launcher:open-this-window`: switch the current window to the file's parent project and open the file.

Commands available in `.launcher-new .select-list`:

- `launcher:create`: create the selected content in the captured editor pane.

## Usage

Choose New Content… from File or New… from an empty center pane or its tab bar's context menu to select a content type. The chosen provider creates a fresh item; Launcher opens it in that pane's editor area. Each provider owns its document, process, persistence, and save behavior.

Choose Open File… from File or Open… from an empty center pane to select a file through the system dialog, then choose its opener in Launcher. Cancelling the file dialog ends the request. From the tree or a saved center item, Open… lists choices for that resource directly. Launcher remembers the originating pane and window while you choose.

The system file dialog starts at the first project root. Without a project root, it uses the system's default location.

The picker marks the default choice. For a folder or saved project, choose **Open Project in New Window** or **Switch Project in This Window** directly from the list and confirm with Enter. Switching projects restores the saved session when available. The current-window choice is available when the window already runs with every requested Dev or Safe mode.

Packages can request either picker through the launcher service. Capture the initiating pane before asynchronous work. Explicit opening accepts a local path or file URL, zero-based cursor positions, and a URI fragment for viewer destinations. Project requests preserve their complete folder set and launch modes; see the service contract for the request shape.

## Customization

Adjust the picker width and badges in your `styles.css`:

```css
.launcher {
  max-width: 640px;
}
.launcher .badge {
  border-radius: 4px;
}
```

## Services

- [`launcher`](docs/launcher.md): provided to packages that request the Open or New picker.
- [`launcher.provider`](docs/launcher.provider.md): consumed to discover factories for new center content.
- `busy-signal`: consumed to report path checks, editor and project openings, and content creation in the status bar.
- `tree-view.selection`: consumed to read selected paths in the tree.
- `background-tips.provider`: provided to background-tips to explain content creation and resource opening.

## Contributing

Got ideas to make this package better, found a bug, or want to help add new features? Just drop your thoughts on GitHub. Any feedback is welcome!
