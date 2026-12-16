# ScriptNotepad rewrite plan

Status, 2026-12-15: phase 0 passed on Windows, macOS has been measured but not tried by hand, and drawing speed on Linux is an open question (section 11). Phases 1 to 5 are finished and tested on Windows (sections 12 to 16). Phase 6 has started (section 17).

Update, 2026-12-16: version 0.8.0 rewrote the scripts and dropped the old C# snippets (section 17, "Scripts rewrite"). Sections 6 and 16 describe the first design and are kept as they were.

## 1. Summary

| Area | Decision |
|---|---|
| Shell and backend | Tauri v2 with a Rust backend, compiled to a native executable |
| Starting point | Your template `tauri_react_vite_ts_script_antd_i18next_tokio_styled_v2` |
| Frontend | TypeScript, React, Monaco Editor, antd |
| Temporary contents | Plain files, one per tab, plus one small JSON manifest per session. No database |
| Find and replace | One Rust search engine for open tabs and the file system |
| Scripting | TypeScript/JavaScript built in, any other language through external commands, C# as a .NET file-based app (since 0.8.0; the C# add-on is gone) |
| Plugins | Not in version 1. Scripts with a manifest cover the known need |
| Old data | One-time import from the SQLite database |

Two limits to know up front:

- **"Native" covers the backend only.** Monaco needs a browser engine, so the UI runs in the system's web view (WebView2, WKWebView or WebKitGTK). Nothing is bundled as with Electron, but the web view still uses memory. If that is not light enough, Monaco is the wrong editor.
- **Linux is the main platform risk.** WebKitGTK has known rendering problems on some GPU drivers, and I found no confirmation that Monaco works well in it. Phase 0 tests this before anything is built on it.

## 2. What the current software does

About 4,400 lines of the logic are in `FormMain.cs` and 2,200 in `FormSearchAndReplace.cs`. UI, persistence and logic are mixed, so code can't be carried over. Behaviour can.

### 2.1 Why temporary files are slow

Moving to files is right, but SQLite itself is only part of the cause. These patterns must not be repeated:

| Finding | Where |
|---|---|
| Every text change encodes the **whole document** to a new byte array, and copies it again for the search | `FormMain.sttcMain_DocumentTextChanged` (3432) |
| Auto-save runs on the UI thread and calls `SaveChanges()` **once per open tab**, changed or not | `FormMain.SaveDocumentsToDatabase` (1476) |
| A changed document is always rewritten as a whole blob | `FileSave.FileContents` |
| Startup loads the contents of **all tabs** and creates an editor for each before showing the active one | `FormMain.LoadDocumentsFromDatabase` (1588) |
| The existing "use file system" option doesn't help: the contents are assigned to the database entity as well | `EntityHelpers/FileSaveHelper.cs:118` |

### 2.2 Bugs not to copy

- **Replace in files can corrupt files.** `FormSearchAndReplace.cs:1248` reads without giving an encoding and line 1268 writes UTF-8. A Windows-1252 file containing `ä` is damaged, and a byte order mark is lost. Avoid this feature on non-UTF-8 files in the current version.
- Find and replace in files reads the disk even if the file is open with unsaved changes.
- "In hidden files" and "In hidden folders" exist in the dialog, but no code reads them.
- A second instance passes file names through a fixed TCP port (50670).

### 2.3 Features

| Feature | Rewrite |
|---|---|
| Tabs, sessions, recent files, unsaved "new" files, file change detection | Version 1 |
| Find, replace, find in files, mark, count, result tree | Version 1 |
| C# snippets (text and lines types) | Version 1, as an add-on |
| Encodings, line endings, language selection | Version 1 |
| Sort, remove duplicates, JSON/XML format, Base64, insert date | Version 1, as built-in commands |
| Diff, folding, zoom, word wrap, whitespace, brace matching, URL links | Version 1, provided by Monaco |
| Five highlight styles | Version 1, as Monaco decorations |
| English and Finnish UI | Version 1, with i18next from the template |
| Spell checking (Hunspell, Voikko) | Version 1.1 |
| Printing, HTML export | Version 1.1, from Monaco's colorized HTML |
| Notepad++ themes | Later, as a converter, if still wanted |
| NSIS and Inno Setup highlighting | Later. Monaco has neither, so both need a grammar |
| Right-to-left editing | Dropped. Monaco's support is limited |
| WinForms plugins | Dropped, see 6.4 |
| Hex editor | Dropped. The form is never opened in the current software |

## 3. Architecture

```
┌───────────────── System web view ──────────────────┐
│ React UI: tabs, menus, search panel, results        │
│ Monaco: one editor, one text model per loaded tab   │
│ Web Worker: TypeScript/JavaScript scripts           │
└──────────────┬──────────────────────────────────────┘
               │ Tauri commands (JSON, raw bytes for text), events
┌──────────────┴──────── Rust backend ────────────────┐
│ documents   open/save, encoding, line endings       │
│ sessions    temporary files, manifest, recovery     │
│ search      open tabs + file system                 │
│ watcher     external file changes                   │
│ scripts     snippet storage, external commands      │
└──────────────┬──────────────────────────────────────┘
               │ stdin/stdout, started only when needed
        C# script host (.NET, optional add-on)
```

**Why Tauri.** It meets the native backend requirement, and you already maintain a current template with settings, localization, themes, updater and window handling. The alternatives are weaker here:

- *.NET with Photino and Native AOT* keeps the backend in C#, but Native AOT has no dynamic code loading, so C# scripts would need a separate process anyway.
- *Wails (Go)* is comparable, but you would start from zero.

**Text ownership.** Monaco owns the text of a loaded tab. Rust keeps a copy that is updated after a pause in typing. Each update carries a version number so late ones are ignored. Before a search, save or exit, the frontend sends any pending text first.

Start by sending the whole text as raw bytes. Switch to sending only the changes if the measurements in phase 0 require it.

**Structure.** Put the Rust logic in crates without a Tauri dependency (`core`, `search`), so it can be tested without a window.

## 4. Temporary storage

```
<app data>/ScriptNotepad/
  settings.json
  scripts/                     one file per script, see 6
  sessions/<session id>/
    session.json               tabs, order, active tab, metadata
    session.json.bak           previous good version
    history.json               recent files, search history
    buffers/<document id>.txt  contents, always UTF-8
```

Metadata per tab: title, original path, encoding, line ending, language, cursor and folding state, zoom, spell checking, pin state, and the size, time and hash of the file when last read.

Rules:

1. **Closing never asks anything.** On exit, pending text is written and the window closes.
2. **Only changed tabs are written**, about 500 ms after typing stops and at least every 5 s during continuous typing. All writing happens off the UI thread.
3. **Writes are atomic:** temporary file, flush, rename. A crash leaves either the old or the new version.
4. **Startup reads `session.json` and the active tab only.** Other tabs load when activated.
5. **Open files also get a snapshot** (default limit 10 MB), so a file deleted from disk can still be kept, as today.
6. **Recovery:** if the manifest is damaged, use the backup. Buffer files missing from it are shown as recovered tabs.
7. **Closed unsaved tabs** stay in the history up to a limit (currently 100), so they can be reopened.
8. **One instance** owns the folder. Later starts pass their file names to it with Tauri's single-instance plugin.

### Files on disk

- A file is written only when the user saves it, in its original encoding and with its byte order mark.
- If the text can't be represented in that encoding, say which characters are the problem and offer UTF-8.
- If a file has bytes that are invalid in the detected encoding, warn and offer another encoding before allowing a save.
- **Mixed line endings:** Monaco converts them to one style on load (confirmed in its source). Detect this before loading and tell the user that saving will make them uniform. The rare types the current version recognises (RS, ATASCII and others) are not supported.
- **Large files:** Monaco turns off highlighting above 20 MB or 300,000 lines. Ask before opening files over 50 MB.
- External changes keep today's three questions (changed, deleted, reappeared), but as a bar in the tab rather than a dialog. A tab without unsaved changes can reload automatically.

## 5. Find and replace

One engine handles every scope, so a pattern gives the same result everywhere. Monaco's own find box is replaced, because it uses JavaScript regular expressions, which differ from Rust's.

**Scopes:** selection, current tab, all open tabs, folder, and folder plus open tabs.

**The open tab wins.** If a file in the folder is open, its current text is searched, not the disk version, and it is listed once.

| Mode | Behaviour, same as today |
|---|---|
| Normal | Plain text |
| Extended | `\n`, `\r`, `\t`, `\x..` are interpreted |
| Simple extended | `*` many characters, `#` many digits, `?` one character, `%` one digit |
| Regular expression | With groups in the replacement |

Options: match case, whole word, wrap around, subfolders, hidden files, file filters, maximum size, and skipping binary files. Respecting `.gitignore` is new and off by default.

**Engine:**
- `fancy-regex`, which supports look-around and backreferences as .NET does, and uses the fast linear engine when a pattern needs neither. Patterns that do need them can be very slow, so a backtracking limit and a cancel button are required.
- `ignore` (from ripgrep) walks folders in parallel.
- All modes are translated to a regular expression.
- Some .NET syntax will differ. Collect the patterns you actually use as tests.

**Results:**
- Streamed to the panel in batches, grouped by file, cancellable, in a virtualized list.
- Rust counts bytes and Monaco counts UTF-16 units, so positions are converted in one place, tested with `ä`, emoji and tabs.
- Results from an edited tab are refreshed or marked outdated, never applied to the wrong place.

**Replace:**
- In open tabs: applied as Monaco edits, so Undo works. The file isn't saved. A tab that hasn't been loaded yet is loaded first.
- In closed files: show a preview with checkboxes, keep the encoding and line endings, check the file hasn't changed since the search, write atomically, and keep a backup so the whole operation can be reverted.

## 6. Scripts and plugins

### 6.1 One contract for all languages

A script receives text and returns text. The result is applied as one undoable edit, and an error or timeout leaves the document untouched.

```ts
interface ScriptInput {
  kind: "text" | "lines";
  text: string;            // selection, or the whole document
  lines?: string[];        // line endings included, as today
  fileName?: string;
  languageId: string;
}
```

Scripts are ordinary files in `scripts/`, so they can be versioned and edited anywhere. A small JSON file beside each gives its name, type, shortcut and menu position.

### 6.2 Languages

| Language | How it runs | Cost |
|---|---|---|
| **TypeScript/JavaScript** (default) | Web Worker, terminated on timeout | Nothing to install. Monaco already includes completion and type checking |
| **C#** (add-on) | Separate .NET process with Roslyn | See 6.3 |
| **Anything else** | External command: text in on stdin, result on stdout | Python, PowerShell, `jq`, `sed` and so on, if installed |

This makes a built-in Lua or Python interpreter unnecessary.

### 6.3 C#

*Replaced in 0.8.0: the old snippets no longer run, and there is no C# host. See section 17, "Scripts rewrite".*

Your existing snippets should run **unchanged**: the host keeps the two entry points `ManipulateText.Evaluate(string)` and `ManipulateLineLines.Evaluate(List<string>)`.

I tested this with a minimal host (Roslyn 4.11, .NET 10, your PC) running a script in the current text template:

| Measurement | Result |
|---|---|
| Size without the .NET runtime | 9.5 MB |
| .NET runtime, if bundled | about 77 MB more |
| First run, including process start | about 0.9 s |
| Compiling a changed script after that | about 45 ms |
| Running it | about 1 ms |
| Memory while running | about 210 MB |

So the host must not be part of the normal startup:

- Start it on the first C# run, keep it for later runs, and stop it after 5 idle minutes.
- A script that hangs is ended by killing the process. The editor isn't affected.
- Ship it as an optional add-on that uses an installed .NET runtime. If none is found, explain how to get one.
- C# completion in the script editor is not included. Compile errors are shown at their lines.

**Security:** C# scripts and external commands have the user's full rights, as today. TypeScript scripts get no file access, and the app needs a real content security policy (the template has `"csp": null`).

### 6.4 Plugins

Don't build a plugin system in version 1. The current interface hands plugins the main form, the menu and the Scintilla control, so old plugins can't work. The only example, modified ROT-13, is a ten-line script in the new model.

If scripts prove too limited, extend them in this order:
1. Scripts that can read and create several tabs and ask for input.
2. Events, such as "before save".
3. Script packages: a folder with a manifest and requested permissions.

Avoid native plugin libraries. They tie plugins to one platform and one build.

## 7. Importing old data

A separate small program, `scriptnotepad-import`, keeps SQLite out of the editor. It opens `ScriptNotepadEntityCore.sqlite` read-only and never changes it. The old version must be closed first.

| From | To |
|---|---|
| `FileSessions` | Session folders |
| `FileSaves` | Buffers and tab metadata, decoded with the stored encoding. Reads the temporary file if the session used that option |
| `RecentFiles`, `SearchAndReplaceHistories`, path and filter history | `history.json` |
| `CodeSnippets` | `scripts/*.csx` |
| `ScriptNotepad.xml` | Font, tab width, colours, locale and limits |

Folding state and plugins are not imported. The program reports counts per table and lists everything it couldn't convert.

## 8. Phases

Sizes are relative: S is days, M is one to two weeks, L is three or more weeks for one person. These are estimates.

| # | Phase | Size | Done when |
|---|---|---|---|
| 0 | **Feasibility.** Monaco in the template on Windows, Linux and macOS. Measure typing, clipboard, AltGr and dead keys (`@ { [ ~`), and sending 1 and 10 MB texts to Rust | S | Linux is confirmed, or a decision is made about it |
| 1 | **Storage.** Sessions, buffers, atomic writes, recovery, lazy tabs | M | Killing the process while typing loses at most 5 s of text, and 100 tabs restore correctly |
| 2 | **Editor.** Open and save, encodings, line endings, languages, file watching, single instance, menus, settings | L | You can use it for daily notes |
| 3 | **Search.** Whole of section 5 | L | All scopes and modes pass the same test set |
| 4 | **Import** | S | Your real database imports with nothing missing |
| 5 | **Scripts.** TypeScript, external commands, C# host, built-in text commands | M | Your existing C# snippets run unchanged |
| 6 | **Release 1.0.** Diff, marks, Finnish UI, installers, signing, updates | M | Installable on all supported systems |
| 7 | **1.1.** Spell checking, printing, HTML export | M | |

Import comes before scripts so you can switch to the new editor early and test with real data.

**Targets to measure in every phase** (proposed, not yet verified):

| Measure | Target |
|---|---|
| Start to editable active tab, with 100 tabs | under 1 s |
| Switching to a tab not yet loaded, 1 MB | under 150 ms |
| Auto-save of one 1 MB tab | no visible pause |
| Installer without the C# add-on | under 20 MB |

## 9. Risks

| Risk | Handling |
|---|---|
| Monaco or web view problems on Linux | Phase 0. If it fails: CodeMirror 6 instead of Monaco, or Linux support later |
| Data loss, the worst failure for this software | Atomic writes, backup manifest, recovery, and tests that kill the process mid-write |
| Regular expression differences from .NET | Test set from your own patterns, and documented differences |
| Web view memory use | Unload the models of tabs not used recently |
| Finnish spell checking | `spellbook` (Rust) reads Hunspell dictionaries. Finnish needs Voikko: `voikko-rs` requires libvoikko to be installed, and `@yongsk0066/voikko` is a young WebAssembly port. Check licences before choosing |

## 10. Decisions for you

Each has a default, so none of them blocks phase 0.

1. **Repository.** Default: a new one created from your template. This one stays as it is for the old version.
2. **C# runtime.** Default: use the installed .NET. The alternative is a download of about 85 MB that works everywhere.
3. **Linux in version 1.** Default: yes, if phase 0 succeeds.
4. **Mobile.** The template supports it. Default: leave it out.

## 11. Phase 0 results

Project: `C:\Files\GitHub\ScriptNotepadNext`, created from the template. Run `node scripts/run-feasibility.mjs` after `npm run test-release` to repeat the measurements.

### Windows: passed

Release build, Monaco 0.58.0, WebView2 158, Ryzen 7 9800X3D, 62 GB of memory. Median of three runs. This is a fast PC, so expect slower results elsewhere.

| Measurement | 1 MB text | 10 MB text |
|---|---|---|
| Open in the editor | 29 ms | 66 ms |
| Typing one character, UI thread blocked (95 %) | 0.7 ms | 0.6 ms |
| Get the text for saving, UI thread blocked | 3 ms | 29 ms |
| Send to Rust as raw bytes | 9 ms | 79 ms |
| Send to Rust as JSON | 15 ms | 131 ms |
| Read from Rust | 7 ms | 57 ms |
| Atomic write with flush | 7 ms | 13 ms |

| Other | Result |
|---|---|
| Process start to editor created | 0.66 s, with no files to restore |
| Switching between 100 open tabs of 100 KB (95 %) | 18 ms |
| Executable | 13.9 MB, 7.1 MB compressed with gzip |
| Memory when idle, all web view processes | 260 MB private |
| Text with `ä` and emoji, editor to Rust and back | Identical |
| TypeScript worker, and stopping an endless script | Work with a strict content security policy |

Conclusions:

- **Sending the whole text is fast enough.** Syncing only the changes isn't needed in version 1. Above 10 MB, wait longer between saves, because getting the text takes about two frames.
- **Use raw bytes**, not JSON, for text.
- **Mixed line endings are lost on load**, as expected, so they must be detected before that.
- **Memory is the weak point**, not speed. 260 MB is the price of the web view.

Keyboard, tested by hand by the user: the keys work in Monaco. Dead keys were a problem in the Scintilla.NET control of the old version, so its AltGr workaround (`SimulateAltGrKey`) is not carried over.

### All systems on GitHub runners

[Run 49354684334](https://github.com/VPKSoft/ScriptNotepadNext/actions/runs/49354684334), median of three. These are slow virtual machines without a real GPU, so compare the columns with each other, not with the table above.

| Measurement | Windows | macOS | Linux |
|---|---|---|---|
| Process start to editor created | 1.1 s | 2.2 s | 1.3 s |
| Open 1 MB | 114 ms | 46 ms | 246 ms |
| Typing in 1 MB, UI thread blocked (95 %) | 1.2 ms | 3 ms | 7 ms |
| **Typing in 1 MB, to next frame (95 %)** | 32 ms | 28 ms | **155 ms** |
| **Typing in 10 MB, to next frame (95 %)** | 32 ms | 29 ms | **288 ms** |
| Send 10 MB to Rust as raw bytes | 253 ms | 7 ms | 37 ms |
| **Switching between 100 tabs (95 %)** | 29 ms | 45 ms | **204 ms** |
| Text round trip, TypeScript worker, stopping a script | Work | Work | Work |

- **Everything works on all three systems**, including Monaco in WebKitGTK 2.52.6.
- **macOS shows no problem.**
- **Linux draws about five to ten times slower than the others.** Monaco itself needs only 7 ms per character, so the rest of the time is spent elsewhere, probably in drawing. The runner logged that accelerated rendering wasn't available, which may explain it, but the Windows runner has no real GPU either. This can't be decided without a PC with a graphics card. As measured, typing would feel slow.

### Still open

- Clipboard to and from other programs on Windows, not yet confirmed.
- AltGr, dead keys and clipboard on a real keyboard on Linux and macOS.
- **Drawing speed on Linux**, see above.
- `npm audit` reports DOMPurify, which Monaco depends on. No fixed Monaco version was available.

## 12. Phase 1 results

Sessions, tabs, automatic saving, recovery, reopening closed tabs and safe closing work. Tested with the release build on Windows, 2026-12-14, with `scripts/test-storage.mjs`.

| Goal | Result |
|---|---|
| Killing the process while typing loses at most 5 s | Passed. The longest loss was 4.0 s, and the rest was always exactly what was typed |
| 100 tabs restore correctly | Passed. The active tab of 100 KB is visible 0.7 to 0.8 s after starting, the others are loaded when opened |
| Closing the window right after typing | Nothing is lost |
| Saving fails when closing | The program asks, and the text stays in the editor |
| A tab file that isn't valid text | An error is shown and the file is left unchanged |
| Killing the process during a disk write, 25 times | No damaged file |

Saving happens 0.5 s after typing stops and at the latest after 4 s of continuous typing. Above 10 million characters the pause is 3 s.

Not tested: Linux and macOS, a power failure, saving before an update is installed, and that a second start brings the open window to the front (it does exit, as it should). Quitting with Cmd+Q on macOS may skip the last save, so it can lose up to about 4 s.

Left for later phases: opening and saving real files, encodings, deleting sessions, and renaming and reordering tabs.

## 13. Phase 2 results

Opening and saving files, encodings, line endings, languages, file watching, passing files to the open window, menus and editor settings work. Tested with the release build on Windows, 2026-12-14, with `scripts/test-files.mjs`.

| Situation | Result |
|---|---|
| A Windows-1252 file with CRLF is edited and saved | Encoding and line endings are kept, byte for byte |
| A character the encoding doesn't have | The program names it and offers UTF-8. The file is not touched before that |
| The wrong encoding is chosen | A warning is shown, and saving asks first |
| Another program changes a file | Loaded automatically if the tab has no changes, otherwise a bar asks which version to keep |
| The change happens while the program is closed | The same question after starting |
| A file is deleted or moved | The text stays, and the file can be saved again |
| A second start with a file name | The file opens in the open window |

Choices that differ from the plan or add to it:

- Files are written in place instead of being replaced, so that permissions and links are kept. If that is interrupted, the text is still in the tab.
- Open files are always copied into the temporary storage, also above 10 MB.
- Files are checked every three seconds instead of using the notifications of the operating system, which don't work on all network drives.
- Files up to 10 MB are loaded again automatically, larger ones after asking. Files over 256 MB can't be opened.
- Sessions can be deleted, and tabs renamed and moved, which was left over from phase 1.

Phase 1 had a bug that could lose text: after closing and reopening a tab, its first saves were ignored. It is fixed and has a test.

Not tested: Linux and macOS, network drives, the operating system's own file dialogs (the test gives their answer), and dropping files on the window.

Left for later: cut, copy and paste in the menu (the keys work), dragging tabs to another place, and updating Tauri to 2.13 or later, which replaces the web view library on Linux.

## 14. Phase 3 results

Finding and replacing works in the selection, a tab, all tabs, a folder, and a folder with all tabs. Every scope uses the same engine, `crates/search`. The modes are tested there, and the scopes with the release build on Windows, 2026-12-14, with `scripts/test-search.mjs`.

| Situation | Result |
|---|---|
| 5,000 small files, a match in each | About 0.6 s until the list is complete |
| 10 MB of text with 86,000 matches | 16–166 ms in the engine, depending on the pattern |
| A slow regular expression in a folder | Stops about 30 ms after pressing Stop |
| A file is open and has changes | The text in the tab is searched, and listed once |
| Files in Windows-1252 and UTF-16, and with mixed line endings | Only the matches change, byte for byte |
| A file or a tab changes after the search | Skipped, and the program says so |
| Replacing in tabs | Undone with one Ctrl+Z in each tab. Nothing is saved |
| Reverting a replacement in files | The original bytes come back, except in files that have changed again |

Differences from the old program:

- The replacement of a regular expression can use `$1`, `${name}`, `$&`, `\n` and `\t`. The old program inserted it as it was, so a plain dollar sign before a digit must now be written `$$`.
- In the wildcard mode (simple extended), characters such as `.` and `(` mean themselves. In the old program they worked as in a regular expression.
- Whole words work in every mode.
- `\n` and `\r\n` in a pattern match all kinds of line endings. A lone `\r` never matches in a regular expression.

Choices that differ from the plan or add to it:

- Files are written in place, as when saving. The old contents are on the disk before that, so an interrupted write can be reverted. The backups of the five latest replacements are kept, and Revert goes back one at a time.
- The list shows at most 20,000 matches. Replacing from the list changes only the listed ones, so it must be repeated if there are more. Replacing all in one tab has no limit.
- Files that can't be decoded exactly are found but not replaced.
- Changed results aren't refreshed by themselves. Opening one finds the place again, and replacing skips the file.
- The earlier searches are remembered in `search.json` in the data folder.

Not tested: Linux and macOS, network drives, and patterns from your own use. Marking words with colours is left for phase 6.

## 15. Phase 4 results

`scriptnotepad-import` (in `crates/import`, 2 MB) copies the data of the old program. It was tested with a copy of your real database on 2026-12-15, imported into a temporary folder:

| Old data | Result |
|---|---|
| 1 session, 19 open tabs | All 19, in the same order, with the same active tab. All texts are the same, 1,266,099 characters in all |
| 20 closed tabs | 19 can be reopened. The 20th was empty |
| 4 tabs with a file | 3 are the same as their files. The program asks about the fourth, as the old one did, because the file has changed |
| 13 recent files | All |
| 42 search history entries | The 30 latest searches and the 1 replacement. The old program showed 25 |
| 3 C# snippets | `scripts/*.csx` in the data folder, each with a JSON file for its name and type |
| Settings | Font, its size, tab width, tabs or spaces, and language |

Also imported: the encodings, the language of the tab, the cursor position, and the times when tabs were closed.

Not imported: colours, spell checking, URL highlighting, date formats, themes, folding, the zoom of each tab, and plugins (none were installed).

How it works:

- The database is opened read-only. The program refuses to run while the old program is running, so that its latest changes are in the database.
- It writes through the same storage code as the new program, so it refuses while that is running too.
- The sessions are added beside the existing ones. A name that is taken gets "(imported)". If the new program has only its first, empty session, that is replaced.
- `imported.json` in the data folder prevents a second import by accident. `--again` allows it, and `--dry-run` only reports.

Not tested with real data: several sessions, contents kept in files instead of the database, and encodings other than UTF-8. These are in the automated tests. Importing into your real data folder is left for you.

## 16. Phase 5 results

*The C# host, the lines mode and the JSON files beside scripts described here were removed in 0.8.0. See section 17, "Scripts rewrite".*

Scripts work on the selected text, or on all of the text of the tab, and Undo restores it in one step. A script that fails, is stopped or runs for 30 seconds leaves the text as it was. The result is also dropped if the text is changed while the script runs.

### Your C# snippets

The three snippets of the old program (the defaults, the same as yours) run **unchanged**. They are test fixtures, both in `cargo test` and in the real application, as the importer writes them:

| Snippet | Result |
|---|---|
| Simple replace script (lines) | "value1" becomes "value2" on each line; line endings are kept |
| Simple line ending change script | CRLF becomes LF, and the tab's line ending changes to LF, as the old program saved it |
| Simple XML manipulation script | Formatted by `XDocument`. Invalid XML gives an error at line 17 of the script, and the text stays |

The C# host (`csharp-host/`, .NET 10, Roslyn 5.13, 11 MB without the runtime) keeps the old entry points, references and globals. Measured on your PC: it is ready in about 0.2 s, the first script takes about 0.8 s, a changed script about 50 ms, and an unchanged one about 1 ms. It starts on the first C# script, stops after 5 idle minutes, and is killed when a script is stopped or runs too long. Without .NET 10, the error links to its download page. The installer includes the host, not the runtime.

Compile errors are listed with their lines. "Show" opens the script at the first one and marks them all. Changes in an open script's tab are used before they are saved.

### Other languages

- **TypeScript and JavaScript**: `export default function run(input: ScriptInput): string`. The input has `text`, `lines` (with their endings, as in the old program), `selected`, `fileName` and `languageId`; the editor knows these types. The plan's `kind` was left out, because a script gets both forms. Scripts run in a worker without network access, compiled by Monaco's TypeScript worker.
- **Commands**: `.ps1`, `.py`, `.sh`, `.bat`, `.rb` and `.pl` run with their usual program, or with the `command` in the script's JSON file. The text goes to the standard input, the standard output replaces it, and a non-zero exit code is an error.

The Scripts menu lists the scripts by name and creates new ones from templates (C# for the whole text or for lines, TypeScript, PowerShell or a shell script). A script's JSON file can give a shortcut; it must use Ctrl or a function key, and the program's own shortcuts come first.

### The Text menu

Sort lines (with numbers in order, or by character codes, ascending or descending), remove duplicate lines, break long lines at a width, format JSON and XML or put them on one line, Base64 to and from UTF-8 text, and insert the date and time. JSON numbers keep all their digits, because the values aren't parsed.

Not included: the old customized sort and the date format setting (the system's format is used).

### Security

The app already had a real content security policy. TypeScript scripts can't use files or the network; C# scripts and commands have the user's rights, as before.

### Found on the way

Menu items with a shortcut were drawn without text in WebView2 because of an antd 6.7 style. `App.css` fixes this.

### Tests

- `cargo test -p notepad_scripts`: finding and creating scripts, the three snippets, compile, entry and runtime errors, timeouts, stopping, the idle stop, and command scripts with large input.
- `tests/TextCommands.test.ts`: every Text menu command.
- `scripts/test-scripts.mjs`: the real application with the snippets, TypeScript (including no network), PowerShell, a shortcut, errors with "Show", unsaved changes in a script's tab, stopping C# and TypeScript, and the Text menu. All four tests passed together several times, but not in every run: opening antd's menus with simulated mouse events is unreliable right after the start (the test tries again), and keys typed while a test window had the focus got into some runs.

Open issue: once, the application stopped answering after a TypeScript script and then a C# script were stopped and the next C# script was run. It didn't happen again in 20 runs of the same calls through the backend or in about 15 runs of the test, and no cause was found in the code. If it happens to you, note what you did before it.

## 17. Phase 6 progress

### Semantic versioning

The program, the importer and the C# host have one [semantic version](https://semver.org), now 0.1.0. `package.json` has it, and `scripts/version.mjs` changes or checks every copy (Tauri, the Rust crates, `package-lock.json`, `Cargo.lock`, the C# host).

- `npm run new-version -- <change>` takes the changes of `npm version`: `major`, `minor`, `patch`, `premajor`, `preminor`, `prepatch`, `prerelease` (with an id such as `rc`; `beta` by default), or a version, which must be later. It moves the "Unreleased" changes of `CHANGELOG.md` under the new version and prints the commands that commit, tag (`v1.2.3`) and push.
- `npm run version-check` fails if a copy differs; the release workflow also fails if its tag isn't the version.
- Build metadata (`+…`) isn't allowed, because installers can't use it. Windows MSI versions are limited to 255.255.65535 and to numbers, so a pre-release's MSI version is only its numbers.
- `scriptnotepad-import --version` shows the version. The About window already did.

Not decided: which version the next release gets. One way is to count the phases (0.5.0 now, 1.0.0 at the end of this phase). Building an MSI of a pre-release hasn't been tried.

### Diff view

The old program compared two tabs side by side or as a list, with next, previous and swap buttons, or two files chosen one after the other. The new one does the same with Monaco's diff editor (`src/components/diff/DiffView.tsx`), shown over the editor instead of in a window of its own.

- View → Compare: with the tab on the right or left (as the old program), with the file on the disk (new: shows what saving would change), and two files. The tab menu has "Compare with the active tab".
- The toolbar shows the titles and the number of differences, and has previous and next (Shift+F7, F7), swap, side by side or inline, ignoring spaces at the ends of lines, and close (Esc).
- Files are read by `file_read_text` without opening them; a binary file isn't compared. A file on the disk is read in its tab's encoding if the bytes don't tell their own.
- Found while testing: a click in a tab's menu also made that tab active, because React passes clicks from the menu's portal to the tab. The menu now stops them.

`scripts/test-diff.mjs` tests the four commands, the tab menu, F7, swapping, the inline view, Esc, a Windows-1252 file, a binary file and cancelled file dialogs. The menu helper of `test-scripts.mjs` moved to `app-driver.mjs` as `app.choose`.

### Marks

The old program marked all occurrences of the selection with five styles (Ctrl+1 to Ctrl+5, colours set in the settings), cleared them one style at a time or all, and had "Mark all" in the search window. The new one does the same:

- Edit → Mark: five styles with the old default colours and shortcuts, "Clear a style" and "Clear all marks". With nothing selected, the word at the cursor is marked. As in the old program, letters match in either case and a new mark of a style replaces the old ones.
- "Mark all" in the search panel uses the search engine, so it marks what the search finds in every mode, with the old search mark colour.
- The marks are decorations of the tab's model: they move with edits, stay when another tab is shown, and are shown on the scroll bar. At most 10,000 per style. They aren't saved, as before.

Differences: the colours can't be changed yet, and the importer doesn't read the old mark colours. The editor's context menu has no marks.

`scripts/test-marks.mjs` tests the shortcuts, the word at the cursor, a selection, case, edits, tab switches, replacing and clearing a style, clearing all, nothing to mark, and "Mark all". It found that keys sent to Monaco's textarea are ignored in Monaco 0.58: the keys go to `.native-edit-context`.

### Finnish user interface

The texts of the program were already in both languages. What wasn't:

- **Errors.** Errors the user can meet now carry the name of a message, its parameters and the English text: files too large, a missing script or program, a script's exit code or timeout, the missing .NET runtime or C# add-on, and the errors of the Text commands. The user interface translates them with `errorText()`. Errors from the system are already in its language; Roslyn and the TypeScript compiler have no Finnish.
- **antd's own texts** follow the language.
- **Monaco** has no Finnish, and its texts are fixed when it loads. Its right-click menu is replaced by the program's own (undo, redo, cut, copy, paste, select all, marks, comment), and Go to line by a dialog that only accepts the lines there are. The F1 command palette is still in English.
- **The language of the system** is used until one is chosen in Preferences, which names the languages in themselves ("Suomi", "English").
- The Edit menu has Cut, Copy and Paste, as the old program had.

Found while testing: the settings file was written in place, so a crash or a reader at the wrong moment saw it half written. It is now written atomically.

`tests/Localization.test.ts` keeps the languages complete. `scripts/test-finnish.mjs` checks the menus, the right-click menu, Go to line, a TypeScript and a Rust error in Finnish, and the language of the system with WebView2's `--lang`. Cut, copy and paste through the menus aren't tested automatically, because the test would replace the user's clipboard.

### Installers

Tauri's bundler makes them, and the settings are in `src-tauri/tauri.conf.json`:

| System | Installers | Size |
| --- | --- | --- |
| Windows | NSIS setup for the current user, MSI for the machine in English and Finnish | 11.9 MB and 14.4 MB |
| Linux | .deb, .rpm, AppImage | not built yet |
| macOS | .dmg | not built yet |

- Each one includes the C# host (11 MB without the runtime). The Windows ones also include `scriptnotepad-import`, because only Windows had the old program. The goal was under 20 MB without the C# add-on; the Windows installers are under 15 MB with it.
- The Windows installers include WebView2's small bootstrapper, which installs it if it is missing (Windows 10 may lack it).
- Found in CI: the NSIS uninstaller keeps the registry key with its install folder, and the MSI reuses that folder. So after an NSIS installation has been removed, the MSI installs into `AppData\Local` instead of Program Files. This is how Tauri's installers work.
- NSIS chooses English or Finnish from the system. Tauri's own texts in it had no Finnish, so `src-tauri/nsis/Finnish.nsh` has them.
- The program has its own icon: the old notepad and pencil, drawn again, because the old icon is only 64 pixels. Until now the installers and the title bar had Tauri's logo.

Checked on this PC: the MSI's contents (with `msiexec /a`, which installs nothing). Not done here: installing, because it changes the PC and Windows Sandbox isn't available. `scripts/test-installer.mjs` installs each installer on the clean machines of CI, starts the installed program with an empty data folder, and removes it. The release workflow runs it on Windows, Linux (under xvfb) and macOS and keeps the installers. It hasn't run yet.

Not done: file associations and a portable version.

### Signing

- **Updates:** Tauri's updater accepts only update bundles with a minisign signature made with the private key of the public key in `tauri.conf.json` (key ID `5E0B6BAE6F236547`). The maintainer made the key pair, keeps it in Bitwarden, and set the private key and its password as secrets of the Release environment. The release workflow builds with `tauri.signed.conf.json` and checks every signature with `scripts/verify-signatures.mjs`, which reads the minisign format itself, before the install test. Local builds don't sign, so they need no key.
- **Installers:** not signed with a code-signing certificate yet. Without one, Windows SmartScreen warns about a new program until it has a reputation, and macOS Gatekeeper refuses to open the app without a right-click → Open. Options: an Authenticode certificate or Azure Trusted Signing for Windows, and an Apple Developer ID with notarization for macOS. They cost money and need the maintainer's own accounts, so they are their decision.

### Updates

The template already had the updater: Help → About looks for an update, downloads it, saves the tabs and installs it when the user confirms. On Windows a watcher restarts the program after the installer. What was missing:

- **Where updates come from:** `latest.json` of the latest published release of github.com/VPKSoft/ScriptNotepadNext. The repository must be public for this to work; the maintainer makes it public.
- **Releases:** a merged pull request that changes the version in `package.json` makes the tag `v1.2.3` on the merge commit and starts the release workflow on it (`version-tag.yml`); pushing a tag also starts it. After the installers have passed on every system, its publish job makes a **draft** release with the installers and `latest.json`, written by `scripts/release.mjs`. Copies see the update only when the maintainer publishes the draft. A pre-release (`1.2.3-beta.1`) is marked as one, and the updater doesn't see it.
- **At startup:** the program looks for a new version once and shows a notice with a button to About. A failure is silent, because the user may be offline. Preferences → "Check for updates at startup" turns it off.
- `latest.json` names the setup, the English MSI, the AppImage, the .deb, the .rpm and the macOS app. Each installed copy takes the kind it was installed with.

`scripts/test-updates.mjs` uses a local update server (`SCRIPTNOTEPAD_UPDATE_URL`, which accepts only addresses on this computer and can't change the key). It checks the notice at startup, About, that nothing is downloaded before the user asks, and that an update signed with another key is refused ("The signature was created with a different key than the one provided"). It also checks that the running version isn't offered and that the setting turns the check off. `tests/Release.test.ts` tests `latest.json` and the notes.

Not tested: installing a correctly signed update and starting again. That needs the private key, so the first real releases test it: install one version, publish the next, and update from Help → About.

### Scripts rewrite

Version 0.8.0 (2026-12-16, [pull request 8](https://github.com/VPKSoft/ScriptNotepadNext/pull/8)) redesigned the scripts as if they were new, and dropped what existed only for the old ScriptNotepad. The C# host was the main reason: a second runtime to install, a protocol of its own, packaging and CI steps, and six error messages, all so that three snippets would run unchanged.

Removed:

- The C# host, `ManipulateText.Evaluate` and `ManipulateLineLines.Evaluate`, and the lines mode, which gave lines with their endings as Scintilla did.
- Its packaging and tooling: `npm run build-csharp-host`, the host in the installers, its copy of the version, and its checks in the install test. The installers are 3 to 4 MB smaller: the NSIS setup went from 11.8 to 9.1 MB, each MSI from 14.4 to 10.8 MB, the .deb from 11.3 to 7.6 MB and the .dmg from 10.6 to 7.1 MB.
- The JSON files beside scripts.
- Importing the snippets. `scriptnotepad-import` now lists them as not imported; they stay in the old database.

What a script gets now:

| | Before | Since 0.8.0 |
|---|---|---|
| Line endings | Those of the file | Always `\n`, as in search; the tab's line ending separately (`input.eol`, `SCRIPTNOTEPAD_EOL`) |
| Lines | `input.lines`, with their endings | Split `input.text` at `\n`; an array that is returned is joined with `\n` |
| Several selections | Only the first | The script runs once for each, and one undo restores them all |
| Name, shortcut, command | A JSON file beside the script | `@name`, `@shortcut` and `@command` comments at the start of the script |
| C# | `.csx` in the C# host | `.cs` file-based apps run with `dotnet run`; needs the .NET 10 SDK, and the first run takes a few seconds to build |
| Errors | Compile errors at their lines | The same, and .NET compile errors of command scripts and runtime errors of TypeScript scripts at their lines too (through the source map) |
| Mobile | Every kind listed | Only TypeScript and JavaScript, because mobile systems can't run programs |

A script that returns the whole text with other line endings no longer changes the line endings of the file, as the old "Simple line ending change script" did. The status bar does that.

Users of 0.7.x lose their `.csx` scripts and the names and shortcuts of their JSON files.

Tests: `cargo test -p notepad_scripts` reads headers in several comment styles, parses .NET errors, and runs a real C# script when the .NET 10 SDK is installed. `tests/SourceMap.test.ts` checks the mapping of error lines against the TypeScript compiler. `scripts/test-scripts.mjs` covers the `\n` text with a CRLF file, a header shortcut, two selections with one undo, returned arrays, the environment variables of command scripts, a compile error with "Show", unsaved changes in a script's tab, the line of a runtime error, stopping, and the Text menu. It passed on Windows with a release build. The mobile build hasn't been tried.

This also settles decision 2 of section 10: the program no longer needs a .NET runtime of its own.
