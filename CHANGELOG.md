# Changes

The program follows [semantic versioning](https://semver.org): a new major version may change or remove what earlier ones had, a minor version adds features, and a patch fixes bugs. `npm run new-version` moves the changes under "Unreleased" to a new version.

## Unreleased

- Tabs are saved as you type, without asking, and come back after a crash. Sessions keep sets of tabs.
- Files are opened and saved in their own encoding and line endings, and changes made by other programs are noticed.
- Find and replace in a tab, the selection, all tabs or a folder, with normal, extended, wildcard and regular expression modes. Replacements in files can be reverted.
- `scriptnotepad-import` copies the sessions, tabs, history, snippets and settings of the old ScriptNotepad.
- Scripts in C#, TypeScript and other languages change the selected text or the whole tab. The old C# snippets run unchanged.
- View → Compare shows the differences between two tabs, a tab and its file, or two files.
- Ctrl+1 to Ctrl+5 mark the selected text everywhere in a tab with five colours, and "Mark all" marks the matches of a search.
- The Text menu sorts lines, removes duplicates, breaks long lines, formats JSON and XML, and converts Base64.
