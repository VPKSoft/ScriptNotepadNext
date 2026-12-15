// Runs C# scripts for ScriptNotepad Next, the same way the old ScriptNotepad did, so that the old
// scripts work unchanged: a script defines `ManipulateText.Evaluate(string)` or
// `ManipulateLineLines.Evaluate(List<string>)`, and its return value replaces the text.
//
// Protocol: one JSON object per line, UTF-8. The host first writes {"ready":true}. Then for each
// request {"id":1,"code":"...","input":"text"|"lines","text":"..."} it writes
// {"id":1,"ok":true,"text":"..."} or {"id":1,"ok":false,"kind":"compile"|"entry"|"runtime","message":"...",
// "errors":[{"line":1,"column":1,"message":"..."}],"line":1}. A script that never ends is stopped by
// killing this process.

using System.Collections;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Scripting;
using Microsoft.CodeAnalysis.Scripting;

var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
// A script may use the console, which must not break the protocol.
Console.SetOut(TextWriter.Null);
Console.SetError(TextWriter.Null);
Console.SetIn(TextReader.Null);

var json = new JsonSerializerOptions
{
    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
};
output.WriteLine(JsonSerializer.Serialize(new { ready = true, version = 1 }, json));
// The first compilation takes most of a second, so do it before the first script is run.
_ = Task.Run(() => Host.Compile("public class ManipulateText { public static string Evaluate(string t) => t; }", false));

while (input.ReadLine() is { } line)
{
    Response response;
    try
    {
        var request = JsonSerializer.Deserialize<Request>(line, json) ?? throw new JsonException("No request");
        response = await Host.Run(request);
    }
    catch (JsonException exception)
    {
        response = new Response { Kind = "protocol", Message = exception.Message };
    }
    output.WriteLine(JsonSerializer.Serialize(response, json));
}

public sealed class Request
{
    public long Id { get; set; }
    public string Code { get; set; } = "";
    /// <summary>"text" or "lines".</summary>
    public string Input { get; set; } = "text";
    public string Text { get; set; } = "";
}

public sealed class Response
{
    public long Id { get; set; }
    public bool Ok { get; set; }
    public string? Text { get; set; }
    public string? Kind { get; set; }
    public string? Message { get; set; }
    public List<ScriptError>? Errors { get; set; }
    /// <summary>The line of the script where a runtime error happened.</summary>
    public int? Line { get; set; }
}

public sealed record ScriptError(int Line, int Column, string Message);

/// <summary>The globals of a text script, as in the old program.</summary>
public sealed class TextGlobals
{
    public string DataVariable { get; set; } = "";
}

/// <summary>The globals of a lines script, as in the old program.</summary>
public sealed class LinesGlobals
{
    public List<string> DataVariable { get; set; } = [];
}

public static class Host
{
    private const string FileName = "script.csx";
    private const int CacheSize = 16;

    // The same assemblies as in the old program.
    private static readonly ScriptOptions Options = ScriptOptions.Default
        .AddReferences(
            typeof(object).Assembly,
            typeof(Thread).Assembly,
            typeof(Task).Assembly,
            typeof(List<>).Assembly,
            typeof(Regex).Assembly,
            typeof(StringBuilder).Assembly,
            typeof(Uri).Assembly,
            typeof(Enumerable).Assembly,
            typeof(IEnumerable).Assembly,
            typeof(Path).Assembly,
            typeof(Assembly).Assembly,
            typeof(XmlDocument).Assembly,
            typeof(XDocument).Assembly)
        // The line numbers of runtime errors.
        .WithEmitDebugInformation(true)
        .WithFilePath(FileName)
        .WithFileEncoding(Encoding.UTF8);

    private static readonly Dictionary<(string, bool), ScriptRunner<object>> Cache = [];
    private static readonly LinkedList<(string, bool)> Order = [];

    /// <summary>Splits a text into lines with their line endings, as Scintilla did: the last line can be empty.</summary>
    public static List<string> Lines(string text)
    {
        var lines = new List<string>();
        var start = 0;
        for (var i = 0; i < text.Length; i++)
        {
            if (text[i] == '\r' && i + 1 < text.Length && text[i + 1] == '\n')
            {
                i++;
            }
            if (text[i] is '\n' or '\r')
            {
                lines.Add(text[start..(i + 1)]);
                start = i + 1;
            }
        }
        lines.Add(text[start..]);
        return lines;
    }

    /// <summary>Compiles a script, or returns the errors.</summary>
    public static (ScriptRunner<object>? Runner, Response? Errors) Compile(string code, bool lines)
    {
        lock (Cache)
        {
            if (Cache.TryGetValue((code, lines), out var cached))
            {
                Order.Remove((code, lines));
                Order.AddFirst((code, lines));
                return (cached, null);
            }
        }

        var script = CSharpScript.Create(code, Options, lines ? typeof(LinesGlobals) : typeof(TextGlobals));
        var errors = script.Compile().Where(d => d.Severity == DiagnosticSeverity.Error).ToList();
        if (errors.Count > 0)
        {
            return (null, new Response
            {
                Kind = "compile",
                Message = errors[0].GetMessage(),
                Errors = errors.Select(error =>
                {
                    var position = error.Location.GetMappedLineSpan().StartLinePosition;
                    return new ScriptError(position.Line + 1, position.Character + 1, error.GetMessage());
                }).ToList(),
            });
        }

        var entry = lines ? "ManipulateLineLines.Evaluate(DataVariable)" : "ManipulateText.Evaluate(DataVariable)";
        var call = script.ContinueWith<object>(entry);
        var entryErrors = call.Compile().Where(d => d.Severity == DiagnosticSeverity.Error).ToList();
        if (entryErrors.Count > 0)
        {
            var expected = lines
                ? "public class ManipulateLineLines with public static string Evaluate(List<string> fileLines)"
                : "public class ManipulateText with public static string Evaluate(string fileContents)";
            return (null, new Response
            {
                Kind = "entry",
                Message = $"The script must have a {expected}. {entryErrors[0].GetMessage()}",
            });
        }

        var runner = call.CreateDelegate();
        lock (Cache)
        {
            Cache[(code, lines)] = runner;
            Order.AddFirst((code, lines));
            while (Order.Count > CacheSize)
            {
                Cache.Remove(Order.Last!.Value);
                Order.RemoveLast();
            }
        }
        return (runner, null);
    }

    public static async Task<Response> Run(Request request)
    {
        var lines = request.Input == "lines";
        var (runner, errors) = Compile(request.Code, lines);
        if (errors != null)
        {
            errors.Id = request.Id;
            return errors;
        }

        try
        {
            object globals = lines
                ? new LinesGlobals { DataVariable = Lines(request.Text) }
                : new TextGlobals { DataVariable = request.Text };
            var result = await runner!(globals);
            return new Response { Id = request.Id, Ok = true, Text = result?.ToString() ?? "" };
        }
        catch (Exception exception)
        {
            var frame = new System.Diagnostics.StackTrace(exception, true).GetFrames()
                .FirstOrDefault(frame => frame.GetFileName()?.EndsWith(FileName, StringComparison.Ordinal) == true);
            var line = frame?.GetFileLineNumber();
            return new Response
            {
                Id = request.Id,
                Kind = "runtime",
                Message = $"{exception.GetType().Name}: {exception.Message}",
                Line = line > 0 ? line : null,
            };
        }
    }
}
