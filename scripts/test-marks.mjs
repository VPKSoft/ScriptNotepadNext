// Tests marking text with the real application. Windows only; see app-driver.mjs.
// Usage: npm run test-release, then node scripts/test-marks.mjs [folder for screenshots]

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { newFolder, runTests, start, waitFor } from "./app-driver.mjs";

const CTRL = 2;
const SHIFT = 8;

const open = async files => {
    const folder = newFolder();
    const directory = path.join(folder, "files");
    mkdirSync(directory);
    for (const [name, contents] of Object.entries(files)) {
        writeFileSync(path.join(directory, name), contents);
    }
    const args = Object.keys(files).map(name => path.join(directory, name));
    const app = await start(folder, { args });
    await app.ready();
    const last = Object.keys(files).at(-1);
    await waitFor(`${last} to be active`, async () => (await app.activeTab()) === last);
    const notifications = () =>
        app.evaluate(`[...document.querySelectorAll(".ant-notification-notice")].map(n => n.textContent).join("|")`);
    // Monaco draws a mark as one element on each line it is on, and only on the lines in view.
    const marks = style => app.evaluate(`document.querySelectorAll(".editor .Mark-${style}").length`);
    return Object.assign(app, {
        marks,
        marksAre: (style, count) =>
            waitFor(`${count} marks of style ${style}`, async () => (await marks(style)) === count),
        /** Moves the cursor to a line and column. */
        goTo: async (line, column) => {
            await waitFor("the editor's input", () =>
                app.evaluate(`(() => {
                    // Monaco takes the keys in this element, not in its textarea.
                    const input = document.querySelector(".editor .native-edit-context");
                    input?.focus();
                    return input !== null && document.activeElement === input;
                })()`)
            );
            await app.key("Home", 36, CTRL);
            await app.key("ArrowDown", 40, 0, line - 1);
            await app.key("ArrowRight", 39, 0, column - 1);
        },
        notified: text => waitFor(`the notification ${text}`, async () => (await notifications()).includes(text)),
    });
};

const styles = async screenshots => {
    const app = await open({
        "b.txt": "other\n",
        "a.txt": "Apple apple APPLE pear\npear apple\n\nend\n",
    });

    // Ctrl+1 marks the word at the cursor everywhere, whatever the case of its letters.
    await app.goTo(1, 2);
    await app.key("1", 49, CTRL);
    await app.marksAre(1, 4);
    await app.goTo(2, 1);
    await app.key("2", 50, CTRL);
    await app.marksAre(2, 2);
    if (screenshots !== undefined) {
        await app.screenshot(path.join(screenshots, "marks.png"));
    }

    // The marks move with the text.
    await app.goTo(1, 1);
    await app.type("x ");
    await waitFor("the typed text", async () => (await app.text()).startsWith("x Apple"));
    await app.marksAre(1, 4);

    // They stay when another tab is shown.
    await app.clickTab(0);
    await app.marksAre(1, 0);
    await app.clickTab(1);
    await app.marksAre(1, 4);
    await app.marksAre(2, 2);

    // Marking again with a style replaces its marks.
    await app.goTo(2, 1);
    await app.key("1", 49, CTRL);
    await app.marksAre(1, 2);
    await app.marksAre(2, 2);

    // A selection is marked as it is, not only whole words.
    await app.goTo(2, 7);
    await app.key("ArrowRight", 39, SHIFT, 2);
    await app.key("3", 51, CTRL);
    await app.marksAre(3, 4);

    // Clearing one style leaves the others.
    await app.choose(["Edit", "Mark", "Clear a style"], "Style 2");
    await app.marksAre(2, 0);
    await app.marksAre(1, 2);

    // Nothing to mark on an empty line.
    await app.goTo(3, 1);
    await app.key("4", 52, CTRL);
    await app.notified("Select the text to mark, or put the cursor on a word.");
    assert.equal(await app.marks(4), 0);

    await app.choose(["Edit", "Mark"], "Clear all marks");
    await app.marksAre(1, 0);
    await app.marksAre(3, 0);
    app.close();
    await app.exited;
};

const searchMarks = async () => {
    const app = await open({ "a.txt": "cat catalog\nconcat dog\n" });
    await app.evaluate("document.activeElement?.blur()");
    await app.key("f", 70, CTRL);
    await waitFor("the search text", () =>
        app.evaluate(`document.activeElement?.closest(".SearchPanel .text") != null`)
    );
    await app.type("cat");
    await app.clickAll([".SearchPanel .mark-all", ""]);
    await app.notified("Marked: 3");
    await app.marksAre("search", 3);

    // Marking again replaces the earlier search marks.
    await app.evaluate(`(() => {
        const input = document.querySelector(".SearchPanel .text input");
        input.focus();
        input.select();
    })()`);
    await app.type("dog");
    await app.clickAll([".SearchPanel .mark-all", ""]);
    await app.notified("Marked: 1");
    await app.marksAre("search", 1);

    // The search marks stay after the panel is closed, until they are cleared.
    await app.key("Escape", 27);
    await waitFor("the panel to close", () => app.evaluate(`document.querySelector(".SearchPanel") === null`));
    await app.marksAre("search", 1);
    await app.choose(["Edit", "Mark", "Clear a style"], "Search marks");
    await app.marksAre("search", 0);
    app.close();
    await app.exited;
};

await runTests({ styles, searchMarks });
