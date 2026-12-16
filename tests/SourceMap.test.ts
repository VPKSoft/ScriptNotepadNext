import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";
import { decodeSegment, originalLine, stackPosition } from "../src/scripts/SourceMap.ts";

test("source map numbers are decoded", () => {
    assert.deepEqual(decodeSegment("AAAA"), [0, 0, 0, 0]);
    assert.deepEqual(decodeSegment("AACA"), [0, 0, 1, 0]);
    assert.deepEqual(decodeSegment("D"), [-1]);
    assert.deepEqual(decodeSegment("gB"), [16]);
    assert.deepEqual(decodeSegment("!"), []);
});

test("a line of the compiled script leads to its line in TypeScript", () => {
    const source = [
        "type Input = { text: string };",
        "",
        "interface Unused {",
        "    a: number;",
        "}",
        "",
        "export default function run(input: Input): string {",
        "    const value: number = 1;",
        '    throw new Error("x" + value);',
        "}",
    ].join("\n");
    const output = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, sourceMap: true },
        fileName: "run.ts",
    });
    const compiled = output.outputText.split("\n");
    const line = compiled.findIndex(text => text.includes("throw")) + 1;
    const { mappings } = JSON.parse(output.sourceMapText ?? "{}") as { mappings: string };
    assert.equal(originalLine(mappings, line, compiled[line - 1].indexOf("throw") + 1), 9);
    assert.equal(originalLine(mappings, line), 9);
    assert.equal(originalLine(mappings, 1000), undefined);
});

test("the position of an error is found in the stack of a worker", () => {
    const chromium = "Error: x\n    at run (blob:http://tauri.localhost/1f2e-3a:45:13)\n    at self.onmessage (blob:http://tauri.localhost/1f2e-3a:60:30)";
    assert.deepEqual(stackPosition(chromium), { line: 45, column: 13 });
    assert.deepEqual(stackPosition("run@blob:tauri://localhost/abc:7:9\nonmessage@blob:tauri://localhost/abc:9:1"), {
        line: 7,
        column: 9,
    });
    assert.equal(stackPosition("Error: x"), undefined);
    assert.equal(stackPosition(undefined), undefined);
});
