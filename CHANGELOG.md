# Changes

The program follows [semantic versioning](https://semver.org): a new major version may change or remove what earlier ones had, a minor version adds features, and a patch fixes bugs. `npm run new-version` moves the changes under "Unreleased" to a new version.

## Unreleased

## 0.12.1 - 2026-12-18

- A submenu that is higher than the window, such as a long list of recent files, scrolls by itself and stays inside the window, instead of making the whole window scroll.

## 0.12.0 - 2026-12-18

- Tabs can be dragged to another place in the tab bar. On a touch screen, press a tab for a moment before dragging it.

## 0.11.1 - 2026-12-17

- Every TypeScript and JavaScript tab is a module of its own: a name declared in two tabs is no longer an error, and the completions no longer offer the names of other tabs.
- `.tsx` and `.jsx` files are checked with JSX, and `.mts`, `.cts`, `.mjs` and `.cjs` files as the modules they are, instead of showing errors.

## 0.11.0 - 2026-12-17

- File → Go to tab (Ctrl+E) finds a tab by its name or file: type a part of it, choose with Up and Down, and press Enter to show the tab or Esc to close the popup.

## 0.10.0 - 2026-12-16

- Scripts → Edit script opens a script in a tab, and so does Ctrl+click on a script in the Scripts menu.

## 0.9.0 - 2026-12-16

- C# files get completions, descriptions on hover, parameter help and underlined errors from Roslyn's language server, if it is installed: either with the C# extension of Visual Studio Code, or with `dotnet tool install --global roslyn-language-server --prerelease`. It starts when the first C# tab with a file is opened, and takes a few seconds to load the file. Tabs without a file get nothing. Not on Android and iOS.

## 0.8.1 - 2026-12-16

- Every part of the window has an HTML id, so that tests and tools can find it. The ids of the title bar buttons are now `window-title-minimize`, `window-title-maximize` and `window-title-close`.

## 0.8.0 - 2026-12-16

- Scripts get the text with `\n` as the line ending, and the tab's line ending separately (`input.eol`, `SCRIPTNOTEPAD_EOL`). TypeScript scripts no longer get `input.lines`; an array they return is joined with `\n`.
- A script that returns the whole text with other line endings no longer changes the line endings of the file; the status bar does that.
- Command scripts also get the language of the tab in `SCRIPTNOTEPAD_LANGUAGE`.
- With several selections, a script runs on each, and one undo restores them all.
- A script's name, shortcut and command are given in comments at its start (`@name`, `@shortcut`, `@command`). JSON files beside the scripts are no longer read.
- C# scripts are `.cs` files run with `dotnet run`, which needs the .NET 10 SDK. Their compile errors are shown at their lines.
- Runtime errors of TypeScript scripts show the line of the script.
- Android and iOS list only TypeScript and JavaScript scripts, because they can't run other programs.
- The installers are 3 to 4 MB smaller without the C# add-on.
- Removed: the old ScriptNotepad's C# snippets (`.csx`) and the C# add-on that ran them. `scriptnotepad-import` no longer copies the snippets.

## 0.7.1 - 2026-12-15

- TypeScript scripts no longer show "Type annotations can only be used in TypeScript files" in the editor.

## 0.7.0 - 2026-12-15

- Merging a pull request that changes the version tags it and starts the release.
- Windows: "Edit with ScriptNotepad Next" in the right-click menu of files. The NSIS installer has a checkbox for it, and both installers accept `CONTEXTMENU=0` (MSI) or `/CONTEXTMENU=0` (NSIS) to leave it out.

## 0.6.0 - 2026-12-15

- Tabs are saved as you type, without asking, and come back after a crash. Sessions keep sets of tabs.
- Files are opened and saved in their own encoding and line endings, and changes made by other programs are noticed.
- Find and replace in a tab, the selection, all tabs or a folder, with normal, extended, wildcard and regular expression modes. Replacements in files can be reverted.
- `scriptnotepad-import` copies the sessions, tabs, history, snippets and settings of the old ScriptNotepad.
- Scripts in C#, TypeScript and other languages change the selected text or the whole tab. The old C# snippets run unchanged.
- View → Compare shows the differences between two tabs, a tab and its file, or two files.
- Ctrl+1 to Ctrl+5 mark the selected text everywhere in a tab with five colours, and "Mark all" marks the matches of a search.
- The user interface is in English and Finnish, including error messages, and follows the language of the system unless one is chosen. The editor has its own right-click menu and Go to line dialog in the user's language, and the Edit menu has Cut, Copy and Paste.
- Installers: an NSIS setup for the user and English and Finnish MSI packages on Windows (with the importer), .deb, .rpm and AppImage on Linux, and a .dmg on macOS. The program has its own icon.
- Update bundles are signed, and the program accepts only updates signed with its key.
- The program looks for a new version at startup and tells about it; Help → About installs it and starts the program again. This can be turned off in Preferences.
- The Text menu sorts lines, removes duplicates, breaks long lines, formats JSON and XML, and converts Base64.
