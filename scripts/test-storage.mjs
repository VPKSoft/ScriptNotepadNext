// Tests with the real application that no text is lost: kills it while typing, closes it, opens 100 tabs.
// Windows only, because it controls the web view through the debugging port of WebView2.
// Usage: npm run test-release, then node scripts/test-storage.mjs [folder for a screenshot]
//
// Uses a temporary data folder, so it doesn't touch the real tabs.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { buffer, bufferPath, manifest, newFolder, PORT, runTests, sessionFolder, start, waitFor } from "./app-driver.mjs";

const killWhileTyping = async () => {
    const folder = newFolder();
    let expectedStart = "";
    let worst = 0;
    for (const duration of [2500, 5300, 6900, 9100]) {
        const app = await start(folder);
        await app.ready();
        const { active } = manifest(folder);
        const before = buffer(folder, active);
        assert.ok(before.startsWith(expectedStart), "the text from the previous round has changed");

        // The cursor may be anywhere after a crash, so go to the end.
        await app.key("End", 35, 2);
        const typed = [];
        const end = Date.now() + duration;
        for (let i = 0; Date.now() < end; i++) {
            await app.type(`ä${i}😀 `);
            typed.push({ text: `ä${i}😀 `, at: Date.now() });
            await sleep(40);
        }
        app.kill();
        const killed = Date.now();
        await app.exited;

        const after = buffer(folder, active);
        let saved = 0;
        let whole = before;
        while (saved < typed.length && after.length >= whole.length + typed[saved].text.length) {
            whole += typed[saved].text;
            saved++;
        }
        assert.equal(after, whole, "the saved text isn't exactly what was typed first");
        const lost = saved === typed.length ? 0 : killed - typed[saved].at;
        worst = Math.max(worst, lost);
        assert.ok(lost <= 5000, `${lost} ms of typing was lost`);
        expectedStart = after;
        console.log(`  typed ${duration} ms, saved ${saved}/${typed.length} character groups, lost ${lost} ms`);
        await sleep(500);
    }
    console.log(`  the longest loss was ${worst} ms`);
};

const closeRightAfterTyping = async () => {
    const folder = newFolder();
    const app = await start(folder);
    await app.ready();
    await app.type("last words");
    app.close();
    await waitFor("the application to close", () => Promise.race([app.exited.then(() => true), sleep(10)]));
    assert.equal(buffer(folder, manifest(folder).active), "last words");

    const again = await start(folder);
    await waitFor("the text", async () => (await again.text()) === "last words");
    assert.equal(await again.notifications(), "");
    again.close();
    await again.exited;
};

const failedSaveKeepsTheWindow = async () => {
    const folder = newFolder();
    const app = await start(folder);
    await app.ready();
    const { active } = manifest(folder);
    // A folder in the place of the temporary file makes saving fail.
    const blocker = `${bufferPath(folder, active)}.tmp`;
    mkdirSync(blocker);
    await app.type("important");
    app.close();
    await waitFor("the question", async () => /could not be saved/.test(await app.notifications()));
    assert.equal(app.child.exitCode, null);
    await app.evaluate(`[...document.querySelectorAll(".ant-modal button")].find(b => b.textContent === "Cancel").click()`);
    await waitFor("the text to come back", async () => (await app.text()) === "important");

    rmdirSync(blocker);
    await sleep(6000);
    assert.equal(buffer(folder, active), "important", "the save wasn't tried again");
    app.close();
    await app.exited;
};

const hundredTabs = async screenshots => {
    const folder = newFolder();
    const session = randomUUID();
    const buffers = path.join(folder, "sessions", session, "buffers");
    mkdirSync(buffers, { recursive: true });
    const filler = `${"x".repeat(99)}\n`.repeat(1000);
    const tabs = Array.from({ length: 100 }, (_, i) => ({ id: randomUUID(), title: `Tab ${i}` }));
    for (const [i, tab] of tabs.entries()) {
        writeFileSync(path.join(buffers, `${tab.id}.txt`), `contents ${i}\n${filler}`);
    }
    // Not UTF-8. Nothing must happen before this tab is activated, and the file must not be changed even then.
    const broken = Buffer.from([0x41, 0xff, 0xfe]);
    writeFileSync(path.join(buffers, `${tabs[5].id}.txt`), broken);
    const data = { version: 1, name: "Big", active: tabs[57].id, tabs };
    writeFileSync(path.join(folder, "sessions", session, "session.json"), JSON.stringify(data));

    const app = await start(folder);
    await waitFor("the active tab", async () => (await app.text()).startsWith("contents 57\n"));
    console.log(`  the active tab was visible ${Math.round(app.sinceStart())} ms after starting`);
    assert.equal((await app.tabs()).length, 100);
    assert.equal(await app.activeTab(), "Tab 57");
    assert.equal(await app.notifications(), "", "a tab that wasn't active was loaded");

    const times = [];
    for (const i of [0, 99, 42, 13, 57, 88, 1]) {
        const clicked = performance.now();
        await app.clickTab(i);
        await waitFor(`tab ${i}`, async () => (await app.text()).startsWith(`contents ${i}\n`));
        times.push(Math.round(performance.now() - clicked));
    }
    console.log(`  switching tabs took ${times.join(", ")} ms`);
    if (screenshots !== undefined) {
        await app.screenshot(path.join(screenshots, "tabs.png"));
    }

    await app.clickTab(5);
    await waitFor("the error", async () => /UTF-8/.test(await app.notifications()));
    assert.equal(await app.text(), "");
    await app.type("must not be saved");
    await app.clickTab(6);
    await waitFor("tab 6", async () => (await app.text()).startsWith("contents 6\n"));
    app.close();
    await app.exited;
    assert.deepEqual(readFileSync(path.join(buffers, `${tabs[5].id}.txt`)), broken);
    for (const [i, tab] of tabs.entries()) {
        assert.ok(i === 5 || buffer(folder, tab.id) === `contents ${i}\n${filler}`, `tab ${i} has changed`);
    }
    assert.equal(manifest(folder).active, tabs[6].id);
};

const tabCommands = async () => {
    const folder = newFolder();
    const app = await start(folder);
    await app.ready();
    assert.deepEqual(await app.tabs(), ["New 1"]);
    await app.type("first");
    await app.key("n", 78, 2);
    await waitFor("the second tab", async () => (await app.tabs()).length === 2 && (await app.text()) === "");
    await app.type("second");
    // Closes before the automatic save.
    await app.key("w", 87, 2);
    await waitFor("the first tab", async () => (await app.text()) === "first");
    assert.deepEqual(await app.tabs(), ["New 1"]);
    await app.key("T", 84, 10);
    await waitFor("the reopened tab", async () => (await app.text()) === "second");
    assert.deepEqual(await app.tabs(), ["New 1", "New 2"]);

    // Closing the last tab leaves an empty one.
    await app.key("w", 87, 2);
    await app.key("w", 87, 2);
    await waitFor("both tabs to close", () => manifest(folder).closed.length === 2);
    await app.ready();
    assert.deepEqual(await app.tabs(), ["New 1"]);
    assert.equal(await app.text(), "");

    // Another process must not use the same folder.
    const other = await start(folder, { port: PORT + 1 });
    await waitFor("the error", async () => /another instance/.test(await other.notifications()));
    other.close();
    await other.exited;
    app.close();
    await app.exited;
};

const sessions = async () => {
    const folder = newFolder();
    const app = await start(folder);
    await app.ready();
    const first = sessionFolder(folder);
    const enterName = async name => {
        await waitFor("the name field", () => app.evaluate(`document.activeElement?.closest(".ant-modal") != null`));
        await app.evaluate(`document.activeElement.select()`);
        await app.type(name);
        await app.evaluate(`document.querySelector(".ant-modal .ant-btn-primary").click()`);
    };

    await app.type("in the first");
    await app.clickMenu("Session", "New session");
    await enterName("Työ");
    await waitFor("the new session", () => sessionFolder(folder) !== first && manifest(folder).tabs.length === 1);
    await app.ready();
    assert.equal(await app.text(), "");
    const firstManifest = JSON.parse(readFileSync(path.join(first, "session.json"), "utf8"));
    const firstBuffer = path.join(first, "buffers", `${firstManifest.active}.txt`);
    assert.equal(readFileSync(firstBuffer, "utf8"), "in the first");
    await app.type("in the second");
    await app.clickMenu("Session", "Rename session");
    await enterName("Koti");
    await waitFor("the new name", () => manifest(folder).name === "Koti");
    app.close();
    await app.exited;

    const again = await start(folder);
    await waitFor("the second session", async () => (await again.text()) === "in the second");
    assert.match(await again.evaluate(`document.querySelector(".session").textContent`), /Koti/);
    // Select the other session with the keyboard.
    await again.evaluate(`document.querySelector(".session input").focus()`);
    await again.key("ArrowDown", 40);
    await waitFor("the list", () => again.evaluate(`document.querySelectorAll(".ant-select-item-option").length === 2`));
    await again.evaluate(`[...document.querySelectorAll(".ant-select-item-option")].find(o => o.textContent === "Default").click()`);
    await waitFor("the first session", async () => (await again.text()) === "in the first");
    assert.equal(await again.notifications(), "");
    again.close();
    await again.exited;
};

await runTests({ tabCommands, sessions, closeRightAfterTyping, failedSaveKeepsTheWindow, hundredTabs, killWhileTyping });
