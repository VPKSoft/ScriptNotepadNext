// @name {{name}}
// @shortcut
/**
 * Changes the selected text, or the whole tab if nothing is selected. With several selections, the
 * script runs once for each. The result replaces the text, and Undo (Ctrl+Z) restores it.
 *
 * input.text      the text, with "\n" as the line ending
 * input.eol       the line ending of the tab ("\n", "\r\n" or "\r")
 * input.selected  whether the text is a selection
 * input.fileName, input.languageId
 *
 * Return a string, or an array of lines that are joined with "\n".
 * Scripts can't use files or the network. A script that runs for 30 seconds is stopped.
 */
export default function run(input: ScriptInput): string | string[] {
    return input.text.split("\n").map(line => line);
}
