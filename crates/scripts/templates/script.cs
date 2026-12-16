// @name {{name}}
// @shortcut
// Changes the selected text, or the whole tab if nothing is selected. With several selections, the
// script runs once for each. Needs the .NET 10 SDK; the first run builds the script, which takes a while.
// The text comes on the standard input with "\n" as the line ending, and the standard output replaces it.
// SCRIPTNOTEPAD_EOL ("lf", "crlf" or "cr"), SCRIPTNOTEPAD_FILE and SCRIPTNOTEPAD_LANGUAGE tell about the tab.
// An error (a non-zero exit code) leaves the text as it was. A script that runs for 30 seconds is stopped.
using System.Text;

Console.InputEncoding = Encoding.UTF8;
Console.OutputEncoding = new UTF8Encoding(false);

var text = Console.In.ReadToEnd();
var lines = text.Split('\n');
Console.Out.Write(string.Join('\n', lines.Select(line => line)));
