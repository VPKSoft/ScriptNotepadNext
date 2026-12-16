# @name {{name}}
# @shortcut
# Changes the selected text, or the whole tab if nothing is selected. With several selections, the
# script runs once for each.
# The text comes on the standard input with "\n" as the line ending, and the standard output replaces it.
# SCRIPTNOTEPAD_EOL ("lf", "crlf" or "cr"), SCRIPTNOTEPAD_FILE and SCRIPTNOTEPAD_LANGUAGE tell about the tab.
# An error (a non-zero exit code) leaves the text as it was. A script that runs for 30 seconds is stopped.
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$text = [Console]::In.ReadToEnd()
[Console]::Out.Write($text.ToUpperInvariant())
