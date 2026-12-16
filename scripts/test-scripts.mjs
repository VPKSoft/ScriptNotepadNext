// Tests scripts and the Text menu with the real application. Windows only; see app-driver.mjs.
// Usage: npm run test-release, then node scripts/test-scripts.mjs [folder for screenshots]

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { newFolder, runTests, start, waitFor } from "./app-driver.mjs";

const CTRL = 2;
const SHIFT = 8;

const scripts = {
    "Upper.ts":
        "// @name Upper case\n// @shortcut Ctrl+Shift+U\n" +
        "export default function run(input: ScriptInput): string {\n" +
        "    // The text has \\n line endings whatever the file has.\n" +
        '    const tail = input.selected ? "" : input.eol === "\\r\\n" ? "!" : "?";\n' +
        '    return (input.text.includes("\\r") ? "CR" : input.text.toUpperCase()) + tail;\n}\n',
    "Lines.ts":
        "// @name Number lines\n" +
        "export default function run(input: ScriptInput): string[] {\n" +
        "    return input.text.split('\\n').map((line, index) => `${index + 1} ${line}`);\n}\n",
    "Broken.ts": "export default function run(input: ScriptInput): string {\n    return input.text.toUpperCase() +;\n}\n",
    "Thrower.ts":
        "type Unused = { a: number };\n\n" +
        "export default function run(input: ScriptInput): string {\n" +
        "    const length: number = input.text.length;\n" +
        '    throw new Error("broke at " + length);\n}\n',
    "Endless.ts": "export default function run(input: ScriptInput): string {\n    for (;;) {}\n}\n",
    "Network.ts":
        "export default function run(input: ScriptInput): string {\n    return String(typeof fetch) + String(typeof XMLHttpRequest);\n}\n",
    "Shout.ps1":
        "# @name Shout\n" +
        "[Console]::InputEncoding = [Text.Encoding]::UTF8\n" +
        "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n" +
        "$text = [Console]::In.ReadToEnd()\n" +
        "if ($text.Contains(\"`r\")) { $text = 'CR' }\n" +
        "[Console]::Out.Write($text.ToUpperInvariant() + $env:SCRIPTNOTEPAD_EOL)\n",
    "Sleep.ps1": "Start-Sleep 60\n",
};

const prepare = files => {
    const folder = newFolder();
    mkdirSync(path.join(folder, "scripts"));
    for (const [name, contents] of Object.entries(scripts)) {
        writeFileSync(path.join(folder, "scripts", name), contents);
    }
    const directory = path.join(folder, "files");
    mkdirSync(directory);
    for (const [name, contents] of Object.entries(files)) {
        writeFileSync(path.join(directory, name), contents);
    }
    return { folder, file: name => path.join(directory, name) };
};

const open = async (folder, args) => {
    const app = await start(folder, { args });
    await app.ready();
    const names = JSON.stringify(args.map(arg => path.basename(arg)));
    await waitFor(`the tabs ${names}`, async () => JSON.stringify(await app.tabs()) === names);
    const notifications = () => app.evaluate(`[...document.querySelectorAll(".ant-notification-notice")].map(n => n.textContent).join("|")`);
    return Object.assign(app, {
        textIs: expected => waitFor(`the text ${JSON.stringify(expected)}`, async () => (await app.text()) === expected),
        script: name => app.choose(["Scripts"], name),
        textCommand: (...path) => app.choose(["Text", ...path.slice(0, -1)], path[path.length - 1]),
        notified: text => waitFor(`the notification ${text}`, async () => (await notifications()).includes(text)),
        notificationGone: text =>
            waitFor(`no notification ${text}`, async () => !(await notifications()).includes(text)),
        button: label => app.clickAll([".ant-notification-notice .ant-btn", label]),
        eol: () => app.evaluate(`document.querySelector(".StatusBar .eol")?.textContent`),
    });
};

const scriptsRun = async () => {
    const { folder, file } = prepare({ "a.txt": "first\r\nsecond\r\nfirst\r\n" });
    const app = await open(folder, [file("a.txt")]);
    assert.equal(await app.eol(), "CRLF");

    // A script gets all of the text with \n line endings, and the line ending of the file separately.
    await app.script("Upper case");
    await app.textIs("FIRST\nSECOND\nFIRST\n!");
    // One step to undo.
    await app.key("z", 90, CTRL);
    await app.textIs("first\nsecond\nfirst\n");
    assert.equal(await app.eol(), "CRLF");

    // The shortcut in the script's header, on the selection only.
    await app.key("Home", 36, CTRL);
    await app.key("End", 35, SHIFT);
    await app.key("U", 85, CTRL | SHIFT);
    await app.textIs("FIRST\nsecond\nfirst\n");
    await app.key("z", 90, CTRL);

    // With several selections, the script runs for each, and one undo restores them all.
    await app.key("Home", 36, CTRL);
    await app.key("End", 35, SHIFT);
    await app.key("d", 68, CTRL);
    await app.script("Upper case");
    await app.textIs("FIRST\nsecond\nFIRST\n");
    await app.key("z", 90, CTRL);
    await app.textIs("first\nsecond\nfirst\n");

    // An array of lines is joined with \n.
    await app.key("Home", 36, CTRL);
    await app.script("Number lines");
    await app.textIs("1 first\n2 second\n3 first\n4 ");
    await app.key("z", 90, CTRL);

    // A command gets the text on its standard input and the line ending in an environment variable.
    await app.script("Shout");
    await app.textIs("FIRST\nSECOND\nFIRST\ncrlf");

    // TypeScript scripts can't use the network.
    await app.key("a", 65, CTRL);
    await app.script("Network");
    await app.textIs("undefinedundefined");
    app.close();
    await app.exited;
};

const errorsAndStopping = async screenshots => {
    const { folder, file } = prepare({ "a.txt": "Some Text" });
    const app = await open(folder, [file("a.txt")]);

    // A compile error can be shown in the script.
    await app.script("Broken");
    await app.notified("The script Broken has errors");
    await app.notified("Line 2, column 38:");
    if (screenshots !== undefined) {
        await app.screenshot(path.join(screenshots, "scripts-error.png"));
    }
    await app.button("Show");
    await waitFor("the script's tab", async () => (await app.activeTab()) === "Broken.ts");
    await waitFor("the error mark", () => app.evaluate(`document.querySelector(".editor .squiggly-error") !== null`));
    // The changes in the script's tab are used before they are saved: the cursor is at the error, after the "+".
    await app.key("Backspace", 8);
    await waitFor("no error mark", () => app.evaluate(`document.querySelector(".editor .squiggly-error") === null`));
    await app.clickTab(0);
    await waitFor("a.txt", async () => (await app.activeTab()) === "a.txt");
    await app.script("Broken");
    await app.textIs("SOME TEXT");
    assert.equal(readFileSync(path.join(folder, "scripts", "Broken.ts"), "utf8"), scripts["Broken.ts"]);

    // A runtime error tells the line of the TypeScript, not of the compiled JavaScript.
    await app.script("Thrower");
    await app.notified("Thrower failed");
    await app.notified("Line 5:");
    await app.textIs("SOME TEXT");

    // A script that doesn't end can be stopped, and the next one works.
    await app.script("Sleep");
    await app.notified("Running Sleep");
    await app.button("Stop");
    await app.notificationGone("Running Sleep");
    await app.textIs("SOME TEXT");
    await app.script("Endless");
    await app.notified("Running Endless");
    await app.button("Stop");
    await app.notificationGone("Running Endless");
    await app.script("Number lines");
    await app.textIs("1 SOME TEXT");
    app.close();
    await app.exited;
};

const textMenu = async () => {
    // Typed brackets would be closed by the editor, so the JSON comes from a file.
    const { folder, file } = prepare({ "a.txt": "b\nfile10\nfile9\nb\nA\n", "j.json": '{"a":[1,12345678901234567890]}' });
    const app = await open(folder, [file("a.txt"), file("j.json")]);
    await waitFor("both files", async () => (await app.activeTab()) === "j.json");
    await app.clickTab(0);
    await waitFor("a.txt", async () => (await app.activeTab()) === "a.txt");
    await app.textCommand("Sort lines", "Ascending");
    await app.textIs("A\nb\nb\nfile9\nfile10\n");
    await app.textCommand("Remove duplicate lines");
    await app.textIs("A\nb\nfile9\nfile10\n");

    await app.clickTab(1);
    await waitFor("j.json", async () => (await app.activeTab()) === "j.json");
    await app.textCommand("JSON", "Format JSON");
    await app.textIs('{\n    "a": [\n        1,\n        12345678901234567890\n    ]\n}');
    await app.textCommand("JSON", "JSON to one line");
    await app.textIs('{"a":[1,12345678901234567890]}');
    await app.textCommand("XML", "Format XML");
    await app.notified("The text isn't valid XML");

    await app.key("a", 65, CTRL);
    await app.type("one two three four five");
    await app.textCommand("Break long lines");
    await waitFor("the dialog", () => app.evaluate(`document.querySelector(".ant-modal input") !== null`));
    await app.key("a", 65, CTRL);
    await app.type("10");
    await app.key("Enter", 13);
    await app.textIs("one two\nthree four\nfive");
    app.close();
    await app.exited;
};

await runTests({ scriptsRun, errorsAndStopping, textMenu });
