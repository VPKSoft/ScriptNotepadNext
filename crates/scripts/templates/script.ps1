# Changes the selected text, or the whole tab if nothing is selected.
# The text comes on the standard input, and the standard output replaces it.
# An error (a non-zero exit code) leaves the text as it was. A script that runs for 30 seconds is stopped.
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$text = [Console]::In.ReadToEnd()
[Console]::Out.Write($text.ToUpperInvariant())
