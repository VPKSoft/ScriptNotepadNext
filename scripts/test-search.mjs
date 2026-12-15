// Tests searching and replacing with the real application. Windows only; see app-driver.mjs.
// Usage: npm run test-release, then node scripts/test-search.mjs [folder for screenshots]

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { newFolder, runTests, start, waitFor } from "./app-driver.mjs";

const CTRL = 2;
const SHIFT = 8;
const latin1 = text => Buffer.from(text, "latin1");
const utf16 = text => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);

const prepare = files => {
    const folder = newFolder();
    const directory = path.join(folder, "files");
    mkdirSync(directory);
    for (const [name, contents] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
        writeFileSync(path.join(directory, name), contents);
    }
    return { folder, directory, file: name => path.join(directory, name) };
};

/** Adds the actions of the search panel to the application. */
const withSearch = app => {
    const panelText = selector => app.evaluate(`document.querySelector("${selector}")?.textContent`);
    const fill = async (field, text) => {
        const selector = `.SearchPanel .${field} input`;
        await waitFor(field, () => app.evaluate(`document.querySelector("${selector}") !== null`));
        await app.evaluate(`(() => {
            const input = document.querySelector("${selector}");
            input.focus();
            input.select();
        })()`);
        await (text === "" ? app.key("Delete", 46) : app.type(text));
        await waitFor(`${field} to be ${text}`, () =>
            app.evaluate(`document.querySelector("${selector}").value === ${JSON.stringify(text)}`)
        );
    };
    return Object.assign(app, {
        fill,
        /** Opens the panel with a shortcut and waits until the search text has the focus. */
        panel: async (name, modifiers = CTRL) => {
            await app.evaluate("document.activeElement?.blur()");
            await app.key(name, name.toUpperCase().charCodeAt(0), modifiers);
            await waitFor("the focus", () =>
                app.evaluate(`document.activeElement?.closest(".SearchPanel .text") != null`)
            );
        },
        choose: (select, option) => app.clickAll([`.SearchPanel .${select}`, ""], [".ant-select-item-option", option]),
        check: name => app.clickAll([".SearchPanel .ant-checkbox-wrapper", name]),
        button: (selector, label = "") => app.clickAll([selector, label]),
        countIs: expected =>
            waitFor(`the count ${expected}`, async () => (await panelText(".SearchPanel .count")) === expected),
        textIs: expected => waitFor(`the text ${expected}`, async () => (await app.text()) === expected),
        tabsAre: (...expected) =>
            waitFor(`the tabs ${expected}`, async () => JSON.stringify(await app.tabs()) === JSON.stringify(expected)),
        statusIs: pattern =>
            waitFor(`the status ${pattern}`, async () => pattern.test((await panelText(".SearchResults .status")) ?? ""), 60_000),
        message: pattern =>
            waitFor(`the message ${pattern}`, async () => pattern.test(await app.notifications())),
        /** The rows of the list: the files with the numbers of their matches, and the lines of the matches. */
        rows: () => app.evaluate(`[...document.querySelectorAll(".SearchResults .ant-tree-treenode:not([aria-hidden]) .ant-tree-title")]
            .map(row => row.textContent)`),
    });
};
const open = async (...args) => withSearch(await start(...args));
const close = async app => {
    app.close();
    await app.exited;
};

const tab = async screenshots => {
    const { folder, file } = prepare({ "a.txt": "ä cat Cat\n😀 cats\ncat\n" });
    const app = await open(folder, { args: [file("a.txt")] });
    await app.tabsAre("a.txt");
    await app.ready();
    await app.panel("f");
    await app.fill("text", "cat");
    await app.countIs("– / 4");
    await waitFor("the highlights", async () =>
        (await app.evaluate(`document.querySelectorAll(".editor .SearchMatch").length`)) === 4);
    await app.key("Enter", 13);
    await app.countIs("1 / 4");
    await app.key("F3", 114);
    await app.countIs("2 / 4");
    await app.key("F3", 114, SHIFT);
    await app.countIs("1 / 4");
    await app.key("Enter", 13, SHIFT);
    await app.countIs("4 / 4");
    await app.check("Match case");
    await app.countIs("3 / 3");
    await app.check("Whole words");
    await app.countIs("2 / 2");
    await app.check("Wrap around");
    await app.key("F3", 114);
    await sleep(300);
    await app.countIs("2 / 2");
    await app.check("Wrap around");

    await app.choose("mode", "Regular");
    await app.fill("text", "(");
    await waitFor("the error", () => app.evaluate(`document.querySelector(".SearchPanel .count.error") !== null`));
    await app.fill("text", String.raw`(\w)at\b`);
    await app.countIs("3 / 3");
    await app.panel("h");
    await app.fill("replacement", "$1ow");
    if (screenshots !== undefined) {
        await app.screenshot(path.join(screenshots, "search-tab.png"));
    }
    // The last one is selected, so it's replaced first.
    await app.key("Enter", 13);
    await app.textIs("ä cat Cat\n😀 cats\ncow\n");
    await app.countIs("1 / 2");
    await app.button(".replace-all");
    await app.textIs("ä cow Cow\n😀 cats\ncow\n");
    await app.message(/Replaced: 2/);
    // The file isn't saved, and all of it is undone at once.
    assert.equal(readFileSync(file("a.txt"), "utf8"), "ä cat Cat\n😀 cats\ncat\n");
    await app.key("Escape", 27);
    await waitFor("the panel to close", () => app.evaluate(`document.querySelector(".SearchPanel") === null`));
    await app.key("z", 90, CTRL);
    await app.textIs("ä cat Cat\n😀 cats\ncow\n");
    await app.key("z", 90, CTRL);
    await app.textIs("ä cat Cat\n😀 cats\ncat\n");
    await app.tabsAre("a.txt");

    // The earlier searches are remembered.
    await close(app);
    const history = JSON.parse(readFileSync(path.join(folder, "search.json"), "utf8"));
    assert.deepEqual(history.searches.slice(0, 2), [String.raw`(\w)at\b`, "cat"]);
    assert.deepEqual(history.replacements, ["$1ow"]);
};

const selection = async () => {
    const { folder, file } = prepare({ "a.txt": "x\nx\nx\nx\n", "b.txt": "x" });
    const app = await open(folder, { args: [file("b.txt"), file("a.txt")] });
    await app.tabsAre("b.txt", "a.txt");
    await app.textIs("x\nx\nx\nx\n");
    await app.key("Home", 36, CTRL);
    await app.key("ArrowDown", 40);
    await app.key("ArrowDown", 40, SHIFT);
    await app.key("ArrowDown", 40, SHIFT);
    await app.panel("h");
    await app.fill("text", "x");
    await app.fill("replacement", "yy");
    await app.countIs("– / 4");
    await app.choose("scope", "Selected");
    await app.countIs("– / 2");
    await app.button(".replace-one");
    await app.countIs("1 / 2");
    await app.button(".replace-all");
    await app.textIs("x\nyy\nyy\nx\n");
    await app.clickTab(0);
    await app.countIs("– / 1");
    await app.clickTab(1);
    await app.countIs("– / 2");
    await close(app);
};

const folderAndTabs = async screenshots => {
    const { folder, directory, file } = prepare({
        "open.txt": "on the disk: word\r\n",
        "latin.ini": latin1("ä word\r\nö word\r\n"),
        "wide.txt": utf16("word 😀\n"),
        "mixed.txt": "word\r\nword\nword\r\n",
        "sub/changed.txt": "word\n",
        "euro.ini": latin1("ä word\n"),
        "binary.txt": Buffer.from([0, 1, 2, 0, ...Buffer.from("word")]),
        "other.md": "word",
    });
    const app = await open(folder, { args: [file("open.txt")] });
    await app.tabsAre("open.txt");
    await app.ready();
    await app.key("a", 65, CTRL);
    await app.type("word in the tab\n");
    await app.tabsAre("● open.txt");
    await app.key("n", 78, CTRL);
    await waitFor("the new tab", async () => (await app.tabs()).length === 2);
    const unnamed = (await app.tabs())[1].replace("● ", "");
    await app.type("a word without a file");

    await app.panel("F", CTRL | SHIFT);
    assert.equal(await app.evaluate(`document.querySelector(".SearchPanel .folder input").value`), "");
    await app.choose("scope", "Folder and all");
    await app.answerDialog("open", directory);
    await app.button('.SearchPanel button[aria-label="Choose a folder"]');
    await app.fill("filter", "*.txt; *.ini");
    await app.fill("text", "word");
    await app.check("Replace");
    await app.fill("replacement", "€");
    await app.button(".find-all");
    await app.statusIs(/Matches: 10 in 7 files\. Searched files: 7\.$/);
    // Only the first rows fit in the list.
    const rows = await app.rows();
    assert.deepEqual(
        rows.filter(row => /\(\d+\)$/.test(row)).map(row => path.basename(row)).slice(0, 5),
        ["open.txt (1)", `${unnamed} (1)`, "euro.ini (1)", "latin.ini (2)", "mixed.txt (3)"]
    );
    assert.ok(rows.includes("1word€ in the tab"), rows.join("\n"));
    if (screenshots !== undefined) {
        await app.screenshot(path.join(screenshots, "search-folder.png"));
    }

    // Clicking a match opens it.
    await app.button(".SearchResults .match", "1ä ");
    await waitFor("the file to open", async () => /euro\.ini/.test(await app.activeTab()));
    assert.equal(await app.evaluate(`document.querySelector(".SearchPanel .count").textContent`), "");
    await app.key("w", 87, CTRL);
    await waitFor("the tab to close", async () => (await app.tabs()).length === 2);

    // Leave out one match, and change one file after the search.
    const { x, y } = await app.evaluate(`(() => {
        const { x, y } = document.querySelector(".SearchResults .ant-tree").getBoundingClientRect();
        return { x: x + 100, y: y + 100 };
    })()`);
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: 1000 });
    await waitFor("the last row", async () => (await app.rows()).some(row => /wide\.txt/.test(row)));
    await app.evaluate(`[...document.querySelectorAll(".SearchResults .ant-tree-treenode")]
        .filter(row => row.textContent.startsWith("2word")).at(0).querySelector(".ant-tree-checkbox").click()`);
    writeFileSync(file("sub/changed.txt"), "a new word\n");
    await app.button(".replace-selected", "Replace selected (9)");
    await app.message(/Replace 9 matches in 7 files\? 5 of the files/);
    await app.button(".ant-modal button.ant-btn-primary", "Replace");
    await app.message(/Replaced 8 matches in 6 files/);
    await app.message(/changed\.txt: skipped, because it has been changed/);
    const euro = Buffer.from([0x80]);
    assert.deepEqual(readFileSync(file("euro.ini")), Buffer.concat([latin1("ä "), euro, latin1("\n")]));
    assert.deepEqual(
        readFileSync(file("latin.ini")),
        Buffer.concat([latin1("ä "), euro, latin1("\r\nö "), euro, latin1("\r\n")])
    );
    assert.deepEqual(readFileSync(file("wide.txt")), utf16("€ 😀\n"));
    assert.equal(readFileSync(file("mixed.txt"), "utf8"), "€\r\nword\n€\r\n");
    assert.equal(readFileSync(file("sub/changed.txt"), "utf8"), "a new word\n");
    assert.equal(readFileSync(file("other.md"), "utf8"), "word");
    // The tabs are changed but not saved.
    assert.equal(readFileSync(file("open.txt"), "utf8"), "on the disk: word\r\n");
    await app.clickTab(1);
    await app.textIs("a € without a file");
    await app.clickTab(0);
    await app.textIs("€ in the tab\n");
    await app.clickAll([".editor .view-line", ""]);
    await app.key("z", 90, CTRL);
    await app.textIs("word in the tab\n");

    await app.button(".revert");
    await app.button(".ant-modal button.ant-btn-primary", "Revert");
    await app.message(/Restored files: 4/);
    assert.deepEqual(readFileSync(file("euro.ini")), latin1("ä word\n"));
    assert.deepEqual(readFileSync(file("latin.ini")), latin1("ä word\r\nö word\r\n"));
    assert.deepEqual(readFileSync(file("wide.txt")), utf16("word 😀\n"));
    assert.equal(readFileSync(file("mixed.txt"), "utf8"), "word\r\nword\nword\r\n");
    await waitFor("the button to disappear", () => app.evaluate(`document.querySelector(".revert") === null`));
    await close(app);
};

/** Replaces in tabs that haven't been shown after the start, and doesn't touch a text changed after the search. */
const tabsNotLoaded = async () => {
    const { folder, file } = prepare({ "a.txt": "one\n", "b.txt": "one one\n", "c.txt": "one\n" });
    let app = await open(folder, { args: ["a.txt", "b.txt", "c.txt"].map(file) });
    await app.tabsAre("a.txt", "b.txt", "c.txt");
    await app.textIs("one\n");
    await close(app);

    app = await open(folder);
    await app.tabsAre("a.txt", "b.txt", "c.txt");
    await app.ready();
    await app.panel("h");
    await app.choose("scope", "All tabs");
    await app.fill("text", "one");
    await app.fill("replacement", "two");
    await app.key("Enter", 13);
    await app.statusIs(/Matches: 4 in 3 files/);
    await app.clickAll([".editor .view-line", ""]);
    await app.key("Home", 36, CTRL);
    await app.type("new ");
    await app.textIs("new one\n");
    await app.button(".replace-selected");
    await app.button(".ant-modal button.ant-btn-primary", "Replace");
    await app.message(/Replaced 3 matches in 2 files/);
    await app.message(/c\.txt: skipped, because it has been changed/);
    await app.tabsAre("● a.txt", "● b.txt", "● c.txt");
    await app.textIs("new one\n");
    await app.clickTab(1);
    await app.textIs("two two\n");
    await app.clickAll([".editor .view-line", ""]);
    await app.key("z", 90, CTRL);
    await app.textIs("one one\n");
    await app.tabsAre("● a.txt", "b.txt", "● c.txt");
    assert.ok(!existsSync(path.join(folder, "replaced")));
    await close(app);
};

const manyFiles = async () => {
    const { folder, directory } = prepare({});
    const contents = `${"some text on a line\n".repeat(200)}needle\n`;
    for (let i = 0; i < 5000; i++) {
        const parent = path.join(directory, String(i % 50));
        mkdirSync(parent, { recursive: true });
        writeFileSync(path.join(parent, `${i}.txt`), contents);
    }
    const app = await open(folder);
    await app.ready();
    await app.panel("F", CTRL | SHIFT);
    await app.fill("folder", directory);
    await app.fill("text", "needle");
    let started = performance.now();
    await app.button(".find-all");
    await app.statusIs(/Matches: 5000 in 5000 files\. Searched files: 5000\.$/);
    console.log(`  5000 files: ${Math.round(performance.now() - started)} ms`);
    // Only the visible rows are drawn.
    assert.ok((await app.rows()).length < 100);

    // The list has a limit, and the editor stays usable.
    await app.fill("text", "e");
    started = performance.now();
    await app.button(".find-all");
    await app.statusIs(/more matches than can be listed/);
    console.log(`  the list full: ${Math.round(performance.now() - started)} ms`);

    // A regular expression that is slow in every file can be stopped.
    await app.choose("mode", "Regular");
    await app.fill("text", String.raw`(\w+\s*)+(?=!)\1`);
    await app.button(".find-all");
    await app.button(".cancel", "Stop");
    started = performance.now();
    await app.statusIs(/The search was stopped/);
    console.log(`  stopping: ${Math.round(performance.now() - started)} ms`);
    await close(app);
};

await runTests({ tab, selection, folderAndTabs, tabsNotLoaded, manyFiles });
