// Tests comparing tabs and files with the real application. Windows only; see app-driver.mjs.
// Usage: npm run test-release, then node scripts/test-diff.mjs [folder for screenshots]

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { newFolder, runTests, start, waitFor } from "./app-driver.mjs";

const SHIFT = 8;

const prepare = files => {
    const folder = newFolder();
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
    // The last file becomes active when it has been opened; a tab clicked before that wouldn't stay active.
    const last = path.basename(args[args.length - 1]);
    await waitFor(`${last} to be active`, async () => (await app.activeTab())?.endsWith(last));
    const diff = () =>
        app.evaluate(`(() => {
            const view = document.querySelector(".DiffView");
            const lines = side => [...view.querySelectorAll(".editor." + side + " .view-line")]
                .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))
                .map(line => line.textContent.replaceAll("\\u00a0", " ")).join("\\n");
            return view && {
                titles: [...view.querySelectorAll(".title")].map(title => title.textContent),
                count: view.querySelector(".count").textContent,
                original: lines("original"),
                modified: lines("modified"),
            };
        })()`);
    const notifications = () =>
        app.evaluate(`[...document.querySelectorAll(".ant-notification-notice")].map(n => n.textContent).join("|")`);
    return Object.assign(app, {
        diff,
        compare: item => app.choose(["View", "Compare"], item),
        /** Waits until the comparison shows the titles and the count. */
        shows: (titles, count) =>
            waitFor(`the comparison ${titles.join(" ↔ ")}, ${count}`, async () => {
                const shown = await diff();
                return JSON.stringify(shown?.titles) === JSON.stringify(titles) && shown?.count === count && shown;
            }),
        closed: () => waitFor("the comparison to close", async () => (await diff()) === null),
        notified: text => waitFor(`the notification ${text}`, async () => (await notifications()).includes(text)),
        // The line of the cursor on the right side, which F7 moves.
        modifiedLine: () =>
            app.evaluate(`(() => {
                const editor = document.querySelector(".DiffView .editor.modified .monaco-editor");
                const cursor = editor?.querySelector(".cursor");
                const lines = [...editor.querySelectorAll(".line-numbers")]
                    .find(n => Math.abs(n.getBoundingClientRect().top - cursor.getBoundingClientRect().top) < 3);
                return lines && Number(lines.textContent);
            })()`),
    });
};

const left = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
const right = "one\n2\nthree\nfour\nfive\nsix\n7\n";

const tabs = async screenshots => {
    const { folder, file } = prepare({ "a.txt": left, "b.txt": right });
    const app = await open(folder, [file("a.txt"), file("b.txt")]);
    await app.clickTab(0);
    await waitFor("a.txt to be active", async () => (await app.activeTab()) === "a.txt");

    // The first tab has nothing on its left.
    await app.compare("With the tab on the left");
    await app.notified("There is no tab on that side to compare with.");
    assert.equal(await app.diff(), null);

    await app.compare("With the tab on the right");
    const shown = await app.shows(["a.txt", "b.txt"], "Differences: 2");
    assert.equal(shown.original, left);
    assert.equal(shown.modified, right);
    if (screenshots !== undefined) {
        await app.screenshot(path.join(screenshots, "diff-tabs.png"));
    }

    // F7 and Shift+F7 go from difference to difference.
    await app.key("F7", 118);
    await waitFor("the first difference", async () => (await app.modifiedLine()) === 2);
    await app.key("F7", 118);
    await waitFor("the second difference", async () => (await app.modifiedLine()) === 7);
    await app.key("F7", 118, SHIFT);
    await waitFor("the first difference again", async () => (await app.modifiedLine()) === 2);

    await app.clickAll([".DiffView .ant-btn[aria-label='Swap the sides']", ""]);
    await app.shows(["b.txt", "a.txt"], "Differences: 2");
    await app.clickAll([".DiffView .ant-checkbox-wrapper", "Side by side"]);
    await waitFor("the inline view", () =>
        // Only the line numbers of the left side are left, and nothing divides the sides.
        app.evaluate(`document.querySelector(".DiffView .editor.original").offsetWidth < 100 &&
            document.querySelector(".DiffView .monaco-sash.vertical") === null`)
    );

    // Escape closes the comparison, and the tabs are as they were.
    await app.key("Escape", 27);
    await app.closed();
    assert.equal(await app.text(), left);
    assert.deepEqual(await app.tabs(), ["a.txt", "b.txt"]);

    // The tab menu compares with the active tab, and the active one can't be compared with itself.
    const tabPoint = index =>
        app.evaluate(`(() => {
            const box = document.querySelectorAll(".ant-tabs-nav-list .tab-title")[${index}].getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        })()`);
    const rightClick = async ({ x, y }) => {
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        for (const type of ["mousePressed", "mouseReleased"]) {
            await app.send("Input.dispatchMouseEvent", { type, x, y, button: "right", clickCount: 1 });
        }
    };
    await rightClick(await tabPoint(1));
    await app.clickAll([".ant-dropdown-menu-item", "Compare with the active tab"]);
    await app.shows(["a.txt", "b.txt"], "Differences: 2");
    await app.clickAll([".DiffView .ant-btn[aria-label='Close the comparison']", ""]);
    await app.closed();
    // The menu of a tab doesn't make the tab active.
    assert.equal(await app.activeTab(), "a.txt");
    await rightClick(await tabPoint(0));
    const disabled = await waitFor("the tab menu", () =>
        app.evaluate(`(() => {
            // The menu of the other tab may still be closing.
            const open = document.querySelectorAll(".ant-dropdown:not(.ant-dropdown-hidden)");
            const item = open.length !== 1 ? undefined : [...open[0].querySelectorAll(".ant-dropdown-menu-item")]
                .find(e => e.textContent === "Compare with the active tab");
            return item && String(item.classList.contains("ant-dropdown-menu-item-disabled"));
        })()`)
    );
    assert.equal(disabled, "true");
    await app.key("Escape", 27);
    app.close();
    await app.exited;
};

const withFile = async () => {
    // Windows-1252, which the tab keeps, so the file is read in it too.
    const { folder, file } = prepare({ "c.txt": Buffer.from("päivä\r\nsame\r\n", "latin1") });
    const app = await open(folder, [file("c.txt")]);
    await app.key("End", 35);
    await app.type(" changed");
    await waitFor("the change", async () => (await app.text()).startsWith("päivä changed"));

    await app.compare("With the file on the disk");
    const shown = await app.shows(["c.txt on the disk", "c.txt"], "Differences: 1");
    assert.equal(shown.original, "päivä\nsame\n");
    assert.equal(shown.modified, "päivä changed\nsame\n");
    await app.key("Escape", 27);
    await app.closed();

    // A tab without a file has no file to compare with.
    await app.key("n", 78, 2);
    await waitFor("a new tab", async () => (await app.tabs()).length === 2);
    await app.compare("With the file on the disk");
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(await app.diff(), null);
    app.close();
    await app.exited;
};

const files = async () => {
    const { folder, file } = prepare({
        "a.txt": left,
        "same.txt": left,
        "tool.bin": Buffer.from([0x4d, 0x5a, 0, 0, 1, 2, 3]),
    });
    const app = await open(folder, [file("a.txt")]);
    // Both file dialogs get the next answer from the list.
    const answers = list =>
        app.evaluate(`(() => {
            window.answers = ${JSON.stringify(list)};
            window.originalFetch ??= window.fetch;
            window.fetch = (url, ...rest) =>
                decodeURIComponent(String(url)).includes("plugin:dialog|open")
                    ? Promise.resolve(new Response(JSON.stringify(window.answers.shift()), {
                          headers: { "Tauri-Response": "ok", "Content-Type": "application/json" },
                      }))
                    : window.originalFetch(url, ...rest);
        })()`);

    await answers([file("a.txt"), file("same.txt")]);
    await app.compare("Two files…");
    await app.shows(["a.txt", "same.txt"], "The texts are the same");
    await app.key("Escape", 27);
    await app.closed();

    await answers([file("a.txt"), file("tool.bin")]);
    await app.compare("Two files…");
    await app.notified("tool.bin doesn't look like a text file.");
    assert.equal(await app.diff(), null);

    // Cancelling either dialog compares nothing.
    await answers([file("a.txt"), null]);
    await app.compare("Two files…");
    await waitFor("both dialogs", () => app.evaluate("window.answers.length === 0"));
    assert.equal(await app.diff(), null);
    assert.deepEqual(await app.tabs(), ["a.txt"]);
    app.close();
    await app.exited;
};

await runTests({ tabs, withFile, files });
