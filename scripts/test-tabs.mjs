// Tests finding a tab by its name (File → Go to tab, Ctrl+E) and dragging tabs with the real application. Windows only; see
// app-driver.mjs.
// Usage: npm run test-release, then node scripts/test-tabs.mjs [folder for screenshots]

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { manifest, newFolder, runTests, start, waitFor } from "./app-driver.mjs";

const CTRL = 2;
const screenshots = process.argv[2];

const open = async names => {
    const folder = newFolder();
    const directory = path.join(folder, "files");
    mkdirSync(directory);
    for (const name of names) {
        writeFileSync(path.join(directory, name), `${name}\n`);
    }
    const app = await start(folder, { args: names.map(name => path.join(directory, name)) });
    await app.ready();
    await waitFor(`${names.at(-1)} to be active`, async () => (await app.activeTab()) === names.at(-1));
    const state = () =>
        app.evaluate(`(() => {
            const items = [...document.querySelectorAll("#tab-switcher .TabSwitcher-item")];
            return {
                open: document.querySelector("#tab-switcher") !== null,
                focused: document.activeElement?.id === "tab-switcher-search",
                titles: items.map(item => item.querySelector(".TabSwitcher-title").textContent),
                selected: items.findIndex(item => item.getAttribute("aria-selected") === "true"),
            };
        })()`);
    return Object.assign(app, {
        folder,
        state,
        /** Waits until the popup shows these titles with the one at `selected` chosen, the focus in the search box. */
        shows: (titles, selected) =>
            waitFor(`${titles.join(", ")} with ${titles[selected]} selected`, async () => {
                const current = await state();
                return (
                    current.open &&
                    current.focused &&
                    current.titles.join("|") === titles.join("|") &&
                    current.selected === selected
                );
            }),
        closed: () =>
            waitFor("the popup to close", async () => {
                const current = await state();
                // The editor gets the keys again.
                const editor = await app.evaluate(
                    `document.activeElement === document.querySelector(".editor .native-edit-context")`
                );
                return !current.open && editor;
            }),
    });
};

const choose = async () => {
    const names = ["alpha.txt", "bravo.md", "charlie.txt", "delta.txt"];
    const app = await open(names);

    // The popup starts with all the tabs, the active one chosen.
    await app.key("e", 69, CTRL);
    await app.shows(names, 3);

    // Typing filters the tabs and chooses the first one.
    await app.type("rav");
    await app.shows(["bravo.md"], 0);
    await app.evaluate(`document.querySelector("#tab-switcher-search").select()`);
    await app.type(".TXT");
    await app.shows(["alpha.txt", "charlie.txt", "delta.txt"], 0);
    if (screenshots !== undefined) {
        await app.screenshot(path.join(screenshots, "go-to-tab.png"));
    }

    // Up and Down choose a tab, going round at the ends; the focus stays in the search box.
    await app.key("ArrowDown", 40);
    await app.shows(["alpha.txt", "charlie.txt", "delta.txt"], 1);
    await app.key("ArrowUp", 38, 0, 2);
    await app.shows(["alpha.txt", "charlie.txt", "delta.txt"], 2);
    await app.key("ArrowDown", 40, 0, 2);
    await app.shows(["alpha.txt", "charlie.txt", "delta.txt"], 1);

    // Enter shows the chosen tab and closes the popup.
    await app.key("Enter", 13);
    await app.closed();
    assert.equal(await app.activeTab(), "charlie.txt");

    // Nothing found: Enter does nothing, and Esc closes the popup without changing the tab.
    await app.choose(["File"], "Go to tab…");
    await app.shows(names, 2);
    await app.type("zzzz");
    await app.shows([], -1);
    await app.key("Enter", 13);
    assert.equal((await app.state()).open, true);
    await app.key("Escape", 27);
    await app.closed();
    assert.equal(await app.activeTab(), "charlie.txt");

    app.close();
    await app.exited;
};

const drag = async () => {
    const names = ["alpha.txt", "bravo.md", "charlie.txt", "delta.txt"];
    const app = await open(names);
    const centre = index =>
        app.evaluate(`(() => {
            const box = document.querySelectorAll(".ant-tabs-nav-list .ant-tabs-tab")[${index}].getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        })()`);
    const mouse = (type, { x, y }) =>
        app.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1 });
    /** Drags the tab at `from` in small steps onto the one at `to`. */
    const dragTab = async (from, to) => {
        const start = await centre(from);
        const end = await centre(to);
        await mouse("mouseMoved", start);
        await mouse("mousePressed", start);
        for (let step = 1; step <= 10; step++) {
            await mouse("mouseMoved", { x: start.x + ((end.x - start.x) * step) / 10, y: start.y });
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        await mouse("mouseReleased", { x: end.x, y: start.y });
    };
    const order = async expected => {
        await waitFor(expected.join(", "), async () => (await app.tabs()).join("|") === expected.join("|"));
        await waitFor(`${expected.join(", ")} in the manifest`, () => {
            const titles = manifest(app.folder).tabs.map(tab => tab.title);
            return titles.join("|") === expected.join("|");
        });
    };

    await dragTab(0, 2);
    await order(["bravo.md", "charlie.txt", "alpha.txt", "delta.txt"]);
    await dragTab(3, 0);
    await order(["delta.txt", "bravo.md", "charlie.txt", "alpha.txt"]);
    // A click still activates a tab.
    await app.clickTab(2);
    await waitFor("charlie.txt to be active", async () => (await app.activeTab()) === "charlie.txt");

    app.close();
    await app.exited;
};

await runTests({ choose, drag });
