/**
 * Changes the selected text, or the whole tab if nothing is selected.
 * The result replaces it, and Undo (Ctrl+Z) restores it.
 *
 * input.text   the text
 * input.lines  the same as lines, each with its line ending
 * input.fileName, input.languageId
 *
 * Scripts can't use files or the network. A script that runs for 30 seconds is stopped.
 */
export default function run(input: ScriptInput): string {
    return input.lines.map(line => line).join("");
}
