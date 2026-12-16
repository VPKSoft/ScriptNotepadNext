# ScriptNotepad Next

A cross-platform tabbed text editor that never asks to save

## Development

- `npm install` installs the dependencies.
- `npm run tauri dev` runs the application. Stop it by closing the window or with Ctrl+C.
- `npm run stop-dev` stops a Vite dev server left running.
- `npm run lint` checks the code; `npm run lint-fix` fixes what it can.
- `npm run test-release` makes a release build without installers.
- `npm run release` makes a release build with installers, in `target/release/bundle`.

## Writing components

The React components in `src/` all follow one layout, so that any file can be read the same way: imports, then the props type (`ComponentNameProps`), then the component declared with `let ComponentName = (...) => ...`, then `ComponentName = styled(ComponentName)` with its styles, then the other types and helpers, and finally `export { ComponentName };`. A component that isn't styled is declared with `const`. Exports are named, never default, and neither exports nor imports are renamed with `as`. Every component takes a required `id` (from `CommonProps`) and puts it on its root element. [AGENTS.md](AGENTS.md#react-components) has the details.

## Installers

| System | Installers |
| --- | --- |
| Windows | `*-setup.exe` (NSIS) installs for the current user without administrator rights. The MSI packages, in English and Finnish, install for every user of the machine. Both include `scriptnotepad-import`, and install WebView2 if it is missing. |
| Linux | `.deb`, `.rpm` and `.AppImage`. They need WebKitGTK 4.1. |
| macOS | `.dmg`, for macOS 10.15 or later. |

On Windows, both installers add "Edit with ScriptNotepad Next" to the right-click menu of files (on Windows 11, under "Show more options"). The NSIS installer has a checkbox for it on its last page. Silent installs use `/CONTEXTMENU=0` or `/CONTEXTMENU=1`, and the MSI packages use `CONTEXTMENU=0` or `CONTEXTMENU=1` (`msiexec /i <package> CONTEXTMENU=0`). Without them, updates and later installations keep the earlier choice. Other systems don't have this.

## Signing

The release workflow signs the update bundles with the updater key, and the program installs only updates signed with it. The public key is `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. The private key and its password are in the GitHub secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` of the Release environment, and kept by the maintainer. Without them, installed copies can't be updated. `node scripts/verify-signatures.mjs` checks the signatures in `target/release/bundle`.

The installers themselves aren't signed with a code-signing certificate yet, so Windows SmartScreen and macOS Gatekeeper warn about them.

`node scripts/test-installer.mjs --yes-change-this-system` installs the installers, starts the installed program and removes it again. It changes the system, so it is meant for the clean machines of CI, where the release workflow runs it on every system and keeps the installers.

## Scripts

The Scripts menu runs the scripts in the `scripts` folder of the data folder on each selection, or on the whole tab. A script gets the text with `\n` as the line ending and returns the new text. Undo restores the text of all selections at once.

- TypeScript and JavaScript scripts (`.ts`, `.js`) export a function that gets `{ text, eol, selected, fileName, languageId }` and returns a string, or an array of lines that are joined with `\n`. They can't use files or the network, and they work on every system.
- Other scripts, such as `.ps1`, `.py`, `.sh` or `.cs`, get the text on their standard input and write the result to their standard output. `SCRIPTNOTEPAD_EOL` (`lf`, `crlf` or `cr`), `SCRIPTNOTEPAD_FILE` and `SCRIPTNOTEPAD_LANGUAGE` tell about the tab. C# scripts are .NET file-based apps run with `dotnet run`, so they need the [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0); their compile errors are shown at their lines. Desktop systems only.

Scripts → New script makes one from a template (TypeScript, C# or a command script) and opens it; Scripts → Open the scripts folder shows where they are. A TypeScript script looks like this:

```ts
// @name Quote lines
// @shortcut Ctrl+Shift+Q
export default function run(input: ScriptInput): string[] {
    return input.text.split("\n").map(line => `> ${line}`);
}
```

Comments at the start of a script, in any language's comment style, can give its name in the menu, a shortcut, and the command that runs it:

```python
# @name Sort numbers
# @shortcut Ctrl+Shift+1
# @command python {script}
```

A shortcut must use Ctrl or be a function key, and the program's own shortcuts come first. In `@command`, `{script}` is the path of the script and `{file}` the path of the tab's file; parts with spaces go in double quotes. Without `@command`, the program is chosen by the extension.

A script that fails, is stopped or runs for 30 seconds leaves the text as it was. When an error has a line in the script, such as a compile error or a TypeScript runtime error, "Show" opens the script there.

### Scripts from earlier versions

- The C# snippets of the old ScriptNotepad (`.csx`, with `ManipulateText` or `ManipulateLineLines`) don't run in this program, and `scriptnotepad-import` doesn't copy them. Rewrite them in TypeScript, or as a C# file-based app that reads the standard input: the C# template shows how.
- Versions 0.7.x read a JSON file beside each script. Since 0.8.0 those files are ignored, so move their name and shortcut into `@name` and `@shortcut` comments. `.csx` files no longer appear in the menu.
- TypeScript scripts written for 0.7.x that use `input.lines` must split `input.text` at `\n` instead.

## Marks

Ctrl+1 to Ctrl+5 (Edit → Mark) colour every occurrence of the selected text, or of the word at the cursor, so that it is easy to see. Each number has its own colour. "Mark all" in the search panel marks the matches of the search. The marks move with the text, and Edit → Mark clears them.

## Comparing

View → Compare shows the differences between the tab and the tab on its right or left, between the tab and its file on the disk, or between two files. The menu of a tab compares it with the active tab. F7 and Shift+F7 go from one difference to the next, and Esc closes the comparison.

## Languages

The program is in English and Finnish. By default it uses the language of the system, and Preferences can choose one.

## Changes to master

Every change to `master` goes through a pull request; nothing is pushed to it directly. Pull requests are merged with **Rebase and merge**, the only merge method the repository allows, so `master` has no merge commits.

## Versions

The program follows [semantic versioning](https://semver.org); see [CHANGELOG.md](CHANGELOG.md). `npm run new-version -- minor` (or `major`, `patch`, `prerelease`, or a version such as `1.0.0`) changes the version everywhere, and `npm run version-check` checks that it is the same everywhere. Releases are tagged `v1.2.3`.

## Releases and updates

1. A pull request that changes what the program does for its users updates the version too: in its branch, `npm run new-version -- patch` for fixes (`minor` for new features, `major` for breaking changes), check CHANGELOG.md and commit it with the change. Pull requests that users wouldn't notice keep the version: documentation, tests, workflows, and code changes that leave the behaviour as it was, such as refactoring or formatting.
2. Rebase and merge it. When a merged pull request changes the version, the "Tag a new version" workflow tags its last commit on `master` `v1.2.3` and starts the release workflow on the tag. (Pushing a tag `v1.2.3` yourself starts it too.)
3. The release workflow builds and tests the installers on every system and makes a draft release with them and `latest.json`.
4. Check the draft on GitHub and publish it. Only then do installed copies see the update.

The program looks for a new version when it starts (Preferences → "Check for updates at startup") and tells about it. Help → About downloads it and, after the user confirms, saves the tabs, installs it and starts again. Updates come from the repository's GitHub releases, so it must be public for them to work. Pre-releases are not offered as updates.

## Importing from ScriptNotepad

Close both programs, then run `scriptnotepad-import` (build it with `cargo build --release -p scriptnotepad_import`). It copies the sessions, open and closed tabs, recent files, search history and some settings. The old C# code snippets aren't copied. The old data is only read. `--dry-run` shows what would be imported, and `--help` lists the other options.
