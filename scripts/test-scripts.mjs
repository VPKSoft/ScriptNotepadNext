// Tests scripts and the Text menu with the real application. Windows only; see app-driver.mjs.
// The scripts folder has the three default scripts of the old program as the importer writes them.
// Usage: npm run test-release, then node scripts/test-scripts.mjs [folder for screenshots]

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { newFolder, runTests, start, waitFor } from "./app-driver.mjs";

const CTRL = 2;
const SHIFT = 8;
const fixtures = path.join(import.meta.dirname, "..", "crates", "scripts", "tests", "fixtures");

const scripts = {
    // The defaults of the old program, as the importer writes them.
    "simple-replace.csx": readFileSync(path.join(fixtures, "simple-replace.csx")),
    "simple-replace.json": { name: "Simple replace script", language: "csharp", input: "lines" },
    "simple-line-ending-change.csx": readFileSync(path.join(fixtures, "simple-line-ending-change.csx")),
    "simple-line-ending-change.json": { name: "Simple line ending change script", language: "csharp", input: "text" },
    "simple-xml-manipulation.csx": readFileSync(path.join(fixtures, "simple-xml-manipulation.csx")),
    "simple-xml-manipulation.json": { name: "Simple XML manipulation script", language: "csharp", input: "text" },
    "Broken.csx": "public class ManipulateText { public static string Evaluate(string t) => t.ToUpperX(); }\n",
    "Forever.csx": "public class ManipulateText { public static string Evaluate(string t) { while (true) {} } }\n",
    "Upper.ts":
        "export default function run(input: ScriptInput): string {\n" +
        "    return input.lines.map(line => line.toUpperCase()).join('') + (input.selected ? '' : '!');\n}\n",
    "Upper.json": { name: "Upper case", shortcut: "Ctrl+Shift+U" },
    "Endless.ts": "export default function run(input: ScriptInput): string {\n    for (;;) {}\n}\n",
    "Network.ts":
        "export default function run(input: ScriptInput): string {\n    return String(typeof fetch) + String(typeof XMLHttpRequest);\n}\n",
    "Shout.ps1":
        "[Console]::InputEncoding = [Text.Encoding]::UTF8\n" +
        "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n" +
        "[Console]::Out.Write([Console]::In.ReadToEnd().ToUpperInvariant() + '?')\n",
};

const prepare = files => {
    const folder = newFolder();
    mkdirSync(path.join(folder, "scripts"));
    for (const [name, contents] of Object.entries(scripts)) {
        const data = Buffer.isBuffer(contents) || typeof contents === "string" ? contents : JSON.stringify(contents);
        writeFileSync(path.join(folder, "scripts", name), data);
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
    // A popup that is still closing would take the next click.
    const menusClosed = async () => {
        // A menu stays open while the mouse is on it.
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1000, y: 600 });
        await waitFor("the menus to close", () =>
            app.evaluate(`![...document.querySelectorAll(".ant-menu-submenu-popup")].some(p => p.offsetParent !== null)`)
        );
    };
    const locate = (selector, label) =>
        app.evaluate(`(() => {
            const found = [...document.querySelectorAll(${JSON.stringify(selector)})]
                .find(e => e.textContent.trim().startsWith(${JSON.stringify(label)}) && e.offsetParent !== null);
            const box = found?.getBoundingClientRect();
            return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        })()`);
    const point = (selector, label, timeout = 5000) => waitFor(label, () => locate(selector, label), timeout);
    const click = async ({ x, y }) => {
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        for (const type of ["mousePressed", "mouseReleased"]) {
            await app.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
        }
    };
    /**
     * Opens the menus and clicks the item. A menu opens when the mouse is moved on it, but not always when the mouse
     * is moved by the test, and a click may close a menu that is already open. So it is clicked only if needed.
     */
    const choose = async (menus, item) => {
        // Right after the start a menu sometimes doesn't open at all, so it is tried again. Nothing has been clicked
        // when an item isn't found, so a command isn't run twice.
        for (let attempt = 1; ; attempt++) {
            try {
                return await openAndClick(menus, item);
            } catch (error) {
                if (attempt === 3) {
                    throw error;
                }
            }
        }
    };
    const openAndClick = async (menus, item) => {
        await menusClosed();
        const targets = [...menus.map(menu => [".ant-menu-submenu-title", menu]), [".ant-menu-item", item]];
        for (let index = 0; index < menus.length; index++) {
            const title = await point(...targets[index]);
            await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: title.x, y: title.y });
            const opened = () => locate(...targets[index + 1]);
            const deadline = Date.now() + 4000;
            while (!(await opened()) && Date.now() < deadline) {
                await sleep(50);
            }
            if (!(await opened())) {
                await click(title);
            }
            await point(...targets[index + 1]);
        }
        // The menu opens with an animation.
        await sleep(400);
        await click(await point(".ant-menu-item", item));
    };
    const notifications = () => app.evaluate(`[...document.querySelectorAll(".ant-notification-notice")].map(n => n.textContent).join("|")`);
    return Object.assign(app, {
        textIs: expected => waitFor(`the text ${JSON.stringify(expected)}`, async () => (await app.text()) === expected),
        script: name => choose(["Scripts"], name),
        textCommand: (...path) => choose(["Text", ...path.slice(0, -1)], path[path.length - 1]),
        notified: text => waitFor(`the notification ${text}`, async () => (await notifications()).includes(text)),
        notificationGone: text =>
            waitFor(`no notification ${text}`, async () => !(await notifications()).includes(text)),
        button: label => app.clickAll([".ant-notification-notice .ant-btn", label]),
        eol: () => app.evaluate(`document.querySelector(".StatusBar .eol")?.textContent`),
    });
};

const defaultScripts = async screenshots => {
    const { folder, file } = prepare({ "a.txt": "value1 x\r\nvalue1 y\r\n", "b.xml": '<a><b x="1"/></a>' });
    const app = await open(folder, [file("a.txt")]);
    assert.equal(await app.eol(), "CRLF");

    // The old line scripts get the lines with their endings.
    await app.script("Simple replace script");
    await app.textIs("value2 x\nvalue2 y\n");
    // One step to undo.
    await app.key("z", 90, CTRL);
    await app.textIs("value1 x\nvalue1 y\n");
    await app.key("y", 89, CTRL);
    await app.textIs("value2 x\nvalue2 y\n");

    // The text has the line endings of the file, and a script that changes them changes the file's.
    await app.script("Simple line ending change script");
    await waitFor("LF", async () => (await app.eol()) === "LF");

    await app.answerDialog("open", [file("b.xml")]);
    await app.key("o", 79, CTRL);
    await waitFor("b.xml", async () => (await app.activeTab()) === "b.xml");
    await app.script("Simple XML manipulation script");
    await app.textIs('<a>\n  <b x="1" />\n</a>');
    if (screenshots !== undefined) {
        await app.screenshot(path.join(screenshots, "scripts-xml.png"));
    }
    // A failure leaves the text as it was.
    await app.key("a", 65, CTRL);
    await app.type("not xml");
    await app.script("Simple XML manipulation script");
    await app.notified("Simple XML manipulation script failed");
    await app.notified("Line 17:");
    await app.textIs("not xml");
    app.close();
    await app.exited;
};

const otherScripts = async () => {
    const { folder, file } = prepare({ "a.txt": "first\nsecond\n" });
    const app = await open(folder, [file("a.txt")]);

    // TypeScript gets the lines, and runs on the selection only.
    await app.script("Upper case");
    await app.textIs("FIRST\nSECOND\n!");
    await app.key("z", 90, CTRL);
    await app.key("Home", 36, CTRL);
    await app.key("End", 35, SHIFT);
    // The shortcut of the script's JSON file.
    await app.key("U", 85, CTRL | SHIFT);
    await app.textIs("FIRST\nsecond\n");

    // A command gets the text on its standard input.
    await app.key("z", 90, CTRL);
    await app.key("a", 65, CTRL);
    await app.script("Shout");
    await app.textIs("FIRST\nSECOND\n?");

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
    await app.notified("Line 1, column 76:");
    if (screenshots !== undefined) {
        await app.screenshot(path.join(screenshots, "scripts-error.png"));
    }
    await app.button("Show");
    await waitFor("the script's tab", async () => (await app.activeTab()) === "Broken.csx");
    await waitFor("the error mark", () => app.evaluate(`document.querySelector(".editor .squiggly-error") !== null`));
    // The changes in the script's tab are used before they are saved.
    await app.key("ArrowRight", 39, CTRL | SHIFT);
    await app.type("ToLower");
    await waitFor("no error mark", () => app.evaluate(`document.querySelector(".editor .squiggly-error") === null`));
    await app.clickTab(0);
    await waitFor("a.txt", async () => (await app.activeTab()) === "a.txt");
    await app.script("Broken");
    await app.textIs("some text");
    assert.equal(readFileSync(path.join(folder, "scripts", "Broken.csx"), "utf8"), scripts["Broken.csx"]);

    // A script that doesn't end can be stopped, and the next one works.
    await app.script("Forever");
    await app.notified("Running Forever");
    await app.button("Stop");
    await app.notificationGone("Running Forever");
    await app.textIs("some text");
    await app.script("Endless");
    await app.notified("Running Endless");
    await app.button("Stop");
    await app.notificationGone("Running Endless");
    await app.script("Simple replace script");
    await sleep(500);
    await app.textIs("some text");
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

await runTests({ defaultScripts, otherScripts, errorsAndStopping, textMenu });
