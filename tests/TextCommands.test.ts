import assert from "node:assert/strict";
import { test } from "node:test";
import { onlyEol, splitLines, withEol } from "../src/scripts/Text.ts";
import { type CommandOptions, runTextCommand, type TextCommand } from "../src/scripts/TextCommands.ts";

const options: CommandOptions = { eol: "lf", indent: "  ", width: 10 };
const run = (command: TextCommand, text: string, change: Partial<CommandOptions> = {}) =>
    runTextCommand(command, text, { ...options, ...change });

test("lines keep their endings like in the old program", () => {
    assert.deepEqual(splitLines("a\r\nb\nc"), ["a\r\n", "b\n", "c"]);
    assert.deepEqual(splitLines("a\n"), ["a\n", ""]);
    assert.deepEqual(splitLines(""), [""]);
    assert.deepEqual(splitLines("a\rb"), ["a\r", "b"]);
    assert.equal(onlyEol("a\r\nb\r\n"), "crlf");
    assert.equal(onlyEol("a\nb"), "lf");
    assert.equal(onlyEol("a\r\nb\n"), undefined);
    assert.equal(onlyEol("ab"), undefined);
    assert.equal(withEol("a\nb\r\nc\r", "crlf"), "a\r\nb\r\nc\r\n");
});

test("lines are sorted with numbers as numbers, or by their characters", () => {
    assert.equal(run("sortAscending", "file10\nb\nfile9\nB\na\n"), "a\nB\nb\nfile9\nfile10\n");
    assert.equal(run("sortDescending", "1\n3\n2"), "3\n2\n1");
    assert.equal(run("sortAscendingOrdinal", "b\nB\na\nA"), "A\nB\na\nb");
    assert.equal(run("sortDescendingOrdinal", "b\r\nB", { eol: "crlf" }), "b\r\nB");
    assert.equal(run("sortAscending", ""), "");
});

test("duplicate lines are removed and the first ones kept", () => {
    assert.equal(run("removeDuplicates", "a\nb\na\nc\nb\n"), "a\nb\nc\n");
    assert.equal(run("removeDuplicates", "a\na "), "a\na ");
});

test("long lines are wrapped at spaces and keep their indentation", () => {
    assert.equal(run("wrapLines", "one two three four"), "one two\nthree four");
    assert.equal(run("wrapLines", "  aaa bbb ccc ddd"), "  aaa bbb\n  ccc ddd");
    assert.equal(run("wrapLines", "abcdefghijklmnop"), "abcdefghij\nklmnop");
    assert.equal(run("wrapLines", "short\n"), "short\n");
    assert.throws(() => run("wrapLines", "x", { width: 0 }), /width/);
});

test("JSON is formatted without changing the values", () => {
    const json = '{"big":12345678901234567890,"text":"a\\"b, c: {d}","list":[1,{}, []],"empty":{}}';
    assert.equal(
        run("jsonPretty", json),
        '{\n  "big": 12345678901234567890,\n  "text": "a\\"b, c: {d}",\n  "list": [\n    1,\n    {},\n    []\n  ],\n  "empty": {}\n}'
    );
    assert.equal(run("jsonCompact", run("jsonPretty", json)), json.replace("{}, []", "{},[]"));
    assert.throws(() => run("jsonPretty", "{a: 1}"), /isn't valid JSON/);
});

test("XML is formatted and checked", () => {
    const xml = '<?xml version="1.0"?><a x="1 > 0"><b>text</b><c/><!-- note --><d><e></e></d></a>';
    assert.equal(
        run("xmlPretty", xml),
        '<?xml version="1.0"?>\n<a x="1 > 0">\n  <b>text</b>\n  <c/>\n  <!-- note -->\n  <d>\n    <e></e>\n  </d>\n</a>'
    );
    assert.equal(run("xmlCompact", run("xmlPretty", xml)), xml);
    assert.equal(run("xmlPretty", "<a><![CDATA[<x>]]></a>"), "<a><![CDATA[<x>]]></a>");
    assert.throws(() => run("xmlPretty", "<a><b></a>"), /isn't valid XML: <\/a> doesn't close/);
    assert.throws(() => run("xmlPretty", "<a>\n<b>"), /<b> isn't closed on line 2/);
    // The user interface translates the message by its name.
    assert.throws(() => run("xmlPretty", "<a>\n<b>"), { key: "xmlElementNotClosed", params: { name: "b", line: 2 } });
    assert.throws(() => run("xmlCompact", '{"a": 1}'), /no elements/);
});

test("Base64 is UTF-8", () => {
    assert.equal(run("base64Encode", "äö 😀"), "w6TDtiDwn5iA");
    assert.equal(run("base64Decode", "w6TD\ntiDwn5iA"), "äö 😀");
    assert.throws(() => run("base64Decode", "//79"), /isn't Base64/);
});
