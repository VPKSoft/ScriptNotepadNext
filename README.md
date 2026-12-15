# ScriptNotepad Next

A cross-platform tabbed text editor that never asks to save

## Development

- `npm install` installs the dependencies.
- `npm run tauri dev` runs the application. Stop it by closing the window or with Ctrl+C.
- `npm run stop-dev` stops a Vite dev server left running.
- `npm run lint` checks the code; `npm run lint-fix` fixes what it can.
- `npm run test-release` makes a release build without installers.
- `npm run release` makes a release build with installers.

## Importing from ScriptNotepad

Close both programs, then run `scriptnotepad-import` (build it with `cargo build --release -p scriptnotepad_import`). It copies the sessions, open and closed tabs, recent files, search history, code snippets and some settings. The old data is only read. `--dry-run` shows what would be imported, and `--help` lists the other options.
