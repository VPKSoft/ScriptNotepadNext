# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

A Tauri v2 app (desktop and mobile): React 19 + Vite + TypeScript + antd 6 + styled-components + i18next frontend in `src/`, Rust/Tokio backend in `src-tauri/`.

The rules for pull requests and component files are in AGENTS.md, which is loaded here, and they are required:

@AGENTS.md

In short: every change to `master` goes through a pull request, merged only with "Rebase and merge", and a pull request that changes what users see also adds it to `CHANGELOG.md` and runs `npm run new-version` in the same pull request.

## Commands

- `npm run tauri dev`: run the app (starts Vite on port 1420 itself). Stop it by closing the window or with Ctrl+C; killing the Tauri CLI process orphans Vite and the next start fails with "Found another Vite dev process for this project". `npm run stop-dev` cleans that up.
- `npm run build`: type check (`tsc`) and build the frontend into `dist/`. `npx tsc --noEmit` only type checks.
- `npm run lint` / `npm run lint-fix`: Biome lint, format and import sorting.
- `npm run test-release`: release build without installers (no signing key needed). `npm run release` also bundles: on Windows, `scriptnotepad-import` (`scripts/build-importer.mjs`, added by `src-tauri/tauri.windows.conf.json`) go with the program. `npx tauri bundle` only rebundles.
- Update signing: CI builds with `--config src-tauri/tauri.signed.conf.json` (`createUpdaterArtifacts`), which needs `TAURI_SIGNING_PRIVATE_KEY`; local builds don't sign. `node scripts/verify-signatures.mjs [folder [public key file]]` checks the signatures against `plugins.updater.pubkey`. Never read, print or commit the private key or its password.
- Releases: merging a pull request that changes the version runs `.github/workflows/version-tag.yml`, which tags the merge commit `v1.2.3` and starts the release workflow on the tag with `gh workflow run` (a tag pushed with the workflow token starts no workflows). Pushing a tag yourself also runs the release workflow, whose publish job makes a draft GitHub release with `scripts/release.mjs` (installers with the spaces of their names as dots, `latest.json`, the notes of the version in CHANGELOG.md). The program reads `latest.json` of the latest published release (`plugins.updater.endpoints`); drafts and pre-releases aren't seen. Nothing publishes the draft automatically: installed copies get the update only after someone publishes it on GitHub or with `gh release edit v1.2.3 --draft=false`.
- `node scripts/test-installer.mjs --yes-change-this-system`: installs and removes the installers. Only for CI machines, never on the user's PC.
- The icons come from `src-tauri/icons/app-icon.svg` with `npx tauri icon src-tauri/icons/app-icon.svg` (then delete the `android` and `ios` folders); `src/img/app-icon.svg` is a copy for the title bar. NSIS's Finnish texts are in `src-tauri/nsis/Finnish.nsh`, saved without a byte order mark (Tauri adds one).
- Windows right-click menu ("Edit with ScriptNotepad Next"): `src-tauri/nsis/hooks.nsh` for NSIS (`installerHooks`; saved with a byte order mark, because it has Finnish text and Tauri includes it as it is) and `src-tauri/wix/context-menu.wxs` with its strings in `src-tauri/wix/*.wxl` for MSI. Tauri 2.12 has no hook for NSIS's finish page, so `hooks.nsh` replaces MUI's `MUI_PAGE_FINISH` macro to add its checkbox; check it when Tauri or NSIS is updated. `scripts/test-installer.mjs` checks the registry keys.
- `./run-ci-checks.ps1 -SkipInstall -NoBundle`: run the CI workflow steps locally. The workflows themselves only run on manual dispatch.
- `npm test`: the TypeScript tests in `tests/` (Node's own test runner, so the tested files can't import Monaco or use extensionless imports) and `cargo test`.
- `node scripts/test-storage.mjs`: tests the release build (run `npm run test-release` first) with a temporary data folder: kills it while typing, closes it, opens 100 tabs. Windows only.
- `node scripts/test-files.mjs`: the same for opening, saving and watching files, `node scripts/test-search.mjs` for searching and replacing, `node scripts/test-scripts.mjs` for scripts and the Text menu, `node scripts/test-diff.mjs` for comparing, `node scripts/test-marks.mjs` for marks, `node scripts/test-tabs.mjs` for finding a tab by its name and dragging tabs, `node scripts/test-typescript.mjs` for TypeScript and JavaScript completions and errors, `node scripts/test-language-servers.mjs` for C# completions (skipped without Roslyn's language server), `node scripts/test-finnish.mjs` for the user interface in Finnish (the `browser` option of `start` sets the language of the system), and `node scripts/test-updates.mjs` for updates (a local server through `SCRIPTNOTEPAD_UPDATE_URL`, which only accepts addresses on this computer; the update is signed with a throwaway key, so it must be refused). All use `scripts/app-driver.mjs`; `app.choose(menus, item)` opens menus reliably.
- `scriptnotepad-import`: see "Importing from the old ScriptNotepad" below.
- `npm run version-check`: checks that every copy of the version is the same. `npm run new-version -- <major|minor|patch|premajor|preminor|prepatch|prerelease|1.2.3> [id]` changes it and moves the Unreleased part of `CHANGELOG.md` under it; it doesn't commit or tag.
- Single Rust test: `cargo test -p script_notepad_next --lib relaunch::tests::watcher_arguments_are_read`.

If `npm run lint` fails with "Found a nested root configuration", a git worktree under `.claude/worktrees/` has its own `biome.json`. Use `npx biome check src` (or `npx biome check --write src`) instead; don't run the `biome migrate` it suggests.

## Architecture

### Tabs and their contents

The user never has to save: everything typed is on disk within about four seconds and is back after a crash.

- `crates/storage` (no Tauri dependency) keeps one UTF-8 file per tab and one JSON manifest per session. Every write is atomic. Contents that are missing from the manifest come back as recovered tabs, with an empty title.
- `src-tauri/src/session.rs` has the commands. The data is in the local app data folder; `SCRIPTNOTEPAD_DATA_DIR` selects another one and also allows a second instance.
- `src/editor/Workspace.ts` connects the tabs to one Monaco editor. Monaco owns the text, React only gets the list of tabs. A tab is loaded when it is first activated. Operations on tabs and sessions go through `enqueue`, so they run one at a time.
- `src/editor/AutoSaver.ts` decides when to save. Saves carry an epoch (one per page load) and a revision, so that a late save can't replace a newer one.
- A tab that can't be loaded has no model and is never saved, because an empty text would replace the real contents.
- Tabs are reordered by dragging with `@dnd-kit` in the `renderTabBar` of `EditorPage.tsx` (antd has no dragging of its own), and with `Workspace.moveTabTo`. It uses pointer events: HTML5 drag and drop doesn't reach the page while Tauri handles dropped files.

### The user's files

- `crates/documents` (no Tauri dependency) decodes and encodes files and notices changes made by others. `lossy` means that encoding the text again doesn't give the original bytes, so saving would damage the file.
- `src-tauri/src/files.rs` has the commands. They read and write without holding the lock of the store.
- A file is written only when the user saves it, and in place, because replacing it would lose its permissions and links. This is safe only because the contents are already in the buffer.
- `modified` is written to the manifest before changed contents are, so that a crash can't leave them marked as unmodified. An unmodified tab is reloaded without asking when its file changes.
- `Workspace.ts` compares the version of the Monaco model with the one that was saved, so undoing back to the saved text makes the tab unmodified.
- Revisions of saved contents come from one counter for all tabs. A counter for each loaded tab would start again when the tab is reopened, and the backend would ignore the saves.

### Searching

- `crates/search` (no Tauri dependency) is the only search engine. Don't use Monaco's search, because its regular expressions are different. Every mode is translated to a regular expression.
- Text is always searched with `\n` as the line ending. `text::positions` converts byte offsets to Monaco's positions and `text::replace` applies the matches to the original text. Don't convert positions anywhere else.
- `src-tauri/src/search.rs` has the commands. They search the buffers of the tabs, so call `Workspace.flush` first.
- A match in the list of results is identified by the hash of the searched contents and its number. Replacing searches again and does nothing if the hash is different.
- Tabs are changed with Monaco edits (`Workspace.replaceInTab`), and only files that aren't open are changed on the disk. `crates/documents/src/backup.rs` keeps their old contents for reverting.
- `src/editor/TabSearch.ts` keeps the matches of the active tab up to date; `src/components/search/UseSearch.ts` has the state of the panel and the list.

### Scripts

A script gets each selection, or all of the text of the active tab, with `\n` as the line ending, and returns the new text; the tab's line ending is given separately. `Workspace.scriptTarget` and `Workspace.applyScript` are the only way in and out: the results of all selections are one undoable edit, and they are dropped if the text changed while the script ran. The old ScriptNotepad's C# snippets aren't supported.

- `crates/scripts` (no Tauri dependency) lists the scripts in `<data>/scripts`, creates new ones from `crates/scripts/templates`, and runs command scripts. Comment lines at the start of a script may give `@name`, `@shortcut` and `@command` (`parse_header`); no other file describes a script.
- Command scripts get the text on stdin, with `SCRIPTNOTEPAD_EOL`, `SCRIPTNOTEPAD_FILE` and `SCRIPTNOTEPAD_LANGUAGE`, and give the result on stdout; a non-zero exit code is an error. `default_command` picks the program by the extension. Changes in a script's open tab are used before they are saved, by running a copy. Errors in the form `file(line,column): error` (.NET) become compile errors at their lines.
- C# scripts are .NET 10 file-based apps (`.cs`, run with `dotnet run`), so there is no C# code of our own. Mobile systems can't run programs, so `scripts_list` leaves command scripts out there (`cfg!(desktop)`).
- TypeScript scripts run in the window: `src/scripts/TypeScriptRunner.ts` compiles them with Monaco's TypeScript worker and runs them in a Blob worker without network APIs, once for each selection. The CSP forbids `eval`, so the compiled code is part of the worker's source. Runtime errors are mapped to the script's lines with the source map (`src/scripts/SourceMap.ts`, tested in `tests/SourceMap.test.ts`).
- The Text menu's commands are pure functions in `src/scripts/TextCommands.ts`, tested in `tests/TextCommands.test.ts`. `src/components/scripts/UseScripts.tsx` runs both kinds and shows the errors.
- `crates/scripts/tests/scripts.rs` runs a C# script if the .NET 10 SDK is installed; `scripts/test-scripts.mjs` tests scripts in the application.

### Language servers

C# tabs get completions, hovers, parameter help and errors from Roslyn's language server, which the user installs (VS Code's C# extension or the `roslyn-language-server` .NET tool); the program includes none. Desktop only.

- `crates/language_servers` (no Tauri dependency) finds a language's server and its arguments (`find`, with `--stdio` and `--clientProcessId`, so it stops with the program) and frames the messages. `src-tauri/src/language_servers.rs` runs it and passes the messages as `language-server-message` events; it doesn't parse them.
- `src/editor/LanguageClient.ts` is the JSON-RPC side, without Monaco (tested in `tests/LanguageClient.test.ts`), and answers the server's requests the editor needn't know, e.g. `workspace/configuration` with defaults. `src/editor/LanguageServers.ts` registers Monaco's providers and keeps the servers' documents in step with the models.
- A server knows a document by its file, so only tabs with a file are opened in it (`Workspace.pathOf`); without a project, Roslyn loads a `.cs` file as a .NET 10 file-based app, as the C# scripts are. Roslyn gives errors only when asked (`textDocument/diagnostic`), and asks for them to be asked again when it has loaded the project.
- A server that isn't installed or fails to start isn't tried again until the program restarts. Failed requests are ignored: they only mean no help.
- `scripts/test-language-servers.mjs` tests it in the application, if Roslyn's server is installed.

### TypeScript and JavaScript

TypeScript and JavaScript tabs get completions, hovers and errors from Monaco's own TypeScript worker (`src/utilities/app/Monaco.ts`), which also compiles the TypeScript scripts. Its compiler options are set once, in `configure` of `src/scripts/TypeScriptRunner.ts`, for both uses.

- The worker reads a model by the extension of its name, so tab models of those languages are named with their file's extension, or `.ts` / `.js` (`modelExtension` in `src/editor/Languages.ts`). A tab whose extension changes gets a new model.
- `moduleDetection` is forced, so that every tab is a module of its own; otherwise all tabs share one global scope. Scripts already run as CommonJS modules.

### Marks

Edit → Mark and Ctrl+1 to Ctrl+5 mark every occurrence of the selection, or of the word at the cursor, with one of the old program's five colours; the case of the letters doesn't matter. "Mark all" in the search panel marks the matches of the search with a sixth colour.

- `src/editor/Marks.ts` keeps them as decorations of the model, not of the editor, so they stay when another tab is shown and move with edits. Marking with a style replaces its earlier marks. They aren't saved, as in the old program.
- The colours are in `MARK_COLORS` and the CSS of `EditorPage.tsx`.
- In the app tests, focus Monaco's `.native-edit-context`, not its textarea: keys sent to the textarea do nothing.

### Comparing

View → Compare and the tab menu compare the active tab with the tab beside it, another tab, its file on the disk, or two files with each other. `src/components/diff/DiffView.tsx` shows copies of the texts in Monaco's diff editor, drawn over the editor until it is closed (Esc), so nothing in it can change a tab.

- `Workspace.tabText` gives the text of a tab, loading it if the tab isn't loaded. `file_read_text` reads a file without opening it, preferring the encoding of the tab.
- F7 and Shift+F7 go to the next and previous difference.

### Importing from the old ScriptNotepad

- `crates/import` is a separate program, `scriptnotepad-import`, so that SQLite isn't part of the editor. It reads `ScriptNotepadEntityCore.sqlite` and `ScriptNotepad.xml` from the old program's folder, read-only.
- It writes sessions only through `Store::import_session`, and settings by changing keys in `config.json`, keeping the others.
- `cargo run -p scriptnotepad_import -- --from <copy of the old folder> --to <temporary folder>` tries it without touching real data. Don't run it without `--to` or `--dry-run` while developing, because the default is the user's real data folder.

### Versions

The program has one [semantic version](https://semver.org), written by hand only through `scripts/version.mjs` (logic in `scripts/semver.mjs`, tested in `tests/Version.test.ts`).

- `package.json` has it. `tauri.conf.json` reads it from there (`"version": "../package.json"`), the Rust crates inherit `[workspace.package] version` from `Cargo.toml`, and the script copies it to `package-lock.json` and `Cargo.lock`.
- The MSI installer accepts only numbers, at most 255.255.65535, so a pre-release also sets `bundle.windows.wix.version` to its numbers. An MSI pre-release can't be upgraded to the release with the same numbers; NSIS can.
- A tag is `v` and the version, e.g. `v1.0.0-rc.1`. The release workflow checks it.
- A user-visible change goes under "Unreleased" in `CHANGELOG.md`, and the same pull request then runs `npm run new-version -- <patch|minor|major>`, which moves it under the new version. Don't leave it under "Unreleased" for a later release. AGENTS.md says which changes count.

### Settings

Settings live in one `config.json` in the app config directory, (or in `SCRIPTNOTEPAD_DATA_DIR`, if set), accessed only through the `load_settings` / `save_settings` commands. Don't cache them in local storage (an earlier cache shadowed the file).

Adding a setting touches all of these:
- `AppConfig` in `src-tauri/src/config.rs`: the field, `Default` and `AppConfig::error`. `#[serde(default)]` lets older config files load.
- The `Settings` type and `defaultSettings` in `src/utilities/app/Settings.ts`. Names are snake_case on both sides and the defaults must match the Rust ones.
- `PreferencesPopup.tsx` for the UI, and `src/localization/*/` for its label.

Load failures don't reject: the backend returns defaults with `error` / `error_message` set, and `useSettings` reports the error and continues with the defaults. These two fields are never persisted.

`App.tsx` owns the settings and applies locale, theme and window state from them. The preferences popup previews dark mode immediately; closing it reloads the settings from the file to undo an unsaved preview.

### Backend

- `lib.rs` has two separate `tauri::Builder` chains, mobile and desktop (only desktop has the window-state plugin). Register commands and plugins in both.
- Using a new plugin API or window function from the frontend also needs a permission in `src-tauri/capabilities/` (`default.json` or `plugins/<name>/`).

### Window handling

The native title bar is disabled (`decorations: false`); `WindowTitle.tsx` draws it on desktop.

- Every way to close the window goes through `src-tauri/src/closing.rs`: the window stays open, `useSaveAndClose` saves, and then asks the backend to destroy it. Don't call `destroy()` or `exit()` from the frontend, because the latest changes would be lost.
- Never listen to `WINDOW_CLOSE_REQUESTED` in JavaScript: it makes Tauri block native closing (Alt+F4, taskbar).
- The window-state plugin's automatic restore is off (`skip_initial_state`); the frontend restores once at startup if `save_window_state` is set.

### Updater

`useTauriUpdater` (used by `AboutPopup`) checks, downloads, then installs as separate steps. On Windows, installing exits the app immediately, so nothing after `update.install()` runs. Instead, `schedule_relaunch_after_update` starts a copy of the executable from the temp directory in watcher mode, which waits for the installer and starts the new version (`src-tauri/src/relaunch.rs`). `main.rs` must therefore check `run_watcher_if_requested()` before starting Tauri. Other platforms relaunch from the frontend.

### Menu and toolbar

`MenuItems.tsx` (menu) and `ToolbarItems.tsx` (toolbar) define the items. Both use the `MenuKeys` type, and their clicks all go to the `onMenuItemClick` switch in `App.tsx`; what it doesn't handle goes to `EditorPage`'s `execute`. Generated items have keys with a prefix: `recent:<path>`, `script:<path>`, `text:<command>`. On mobile the menu is shown in a drawer.

Shortcuts are in the `shortcuts` map of `App.tsx`; a script's own shortcut must have Ctrl or be a function key, and can't replace one of the app's. `App.css` works around an antd 6.7 style that made WebView2 skip the text of menu items with a shortcut.

### Localization

- Strings are in `src/localization/{en,fi}/{ui,messages,settings}.json`. Add each key to both languages. `useTranslate` searches all three files without a namespace prefix, so keys must be unique across them; valid keys are typed from the English files.
- A new language or file must be registered in `Localization.ts` (`localizationResources`, `isLocale`, and `currentLocales` with the language's own name), and in `AntdThemeContext.tsx` for antd's own texts.
- An empty `locale` setting (the default) follows the language of the system: `systemLocale()` takes the first of `navigator.languages` the program has, else English.
- Errors the user can meet carry the name of a message in `messages.json`: Rust's `CommandError::translated` and `Failure::translated`, TypeScript's `TranslatedError` and `translatable`. `errorText()` shows any error in the user's language; use it wherever an error is shown. Errors from the system are already in its language, and internal ones stay in English. Roslyn and the TypeScript compiler have no Finnish, so script errors are in English.
- `tests/Localization.test.ts` checks that every language has the same texts and `{{parameters}}`, and that the names the code sends exist. TypeScript checks the names given to `translate()`.
- Monaco has no Finnish, so its context menu is off (`contextmenu: false`); `EditorPage.tsx` has its own (`editorMenu`) and its own Go to line dialog. Monaco's F1 command palette is still in English.
- `rust_i18n_transform` is unused: the backend sends message names instead of translating.

### Theming

`AntdThemeContext` switches the antd algorithm. Colors outside antd's reach (body and root background, the scrollbar CSS variables used by `styles.css`) are set from the theme tokens in `updateBackround`.

## Conventions

- Biome enforces PascalCase file names in `src/`, including hooks (`UseTauriUpdater.tsx`).
- `tsconfig.json` uses the classic JSX runtime (`"jsx": "react"`), so every TSX file must import React.
- Component files follow the layout in [AGENTS.md](AGENTS.md#react-components): props type, `let` component, `Name = styled(Name)`, helpers, named exports last; no aliased imports or exports; every component gets a required `id`.
- App name, copyright and URLs shown in the UI come from `src/utilities/app/AppInfo.ts`.
