// Tests with the real application that no text is lost: kills it while typing, closes it, opens 100 tabs.
// Windows only, because it controls the web view through the debugging port of WebView2.
// Usage: npm run test-release, then node scripts/test-storage.mjs [folder for a screenshot]
//
// Uses a temporary data folder, so it doesn't touch the real tabs.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = 9387;
const executable = path.join(import.meta.dirname, "..", "target", "release", "script_notepad_next.exe");
const running = new Set();
const folders = [];

const newFolder = () => {
    const folder = mkdtempSync(path.join(tmpdir(), "scriptnotepad-test-"));
    folders.push(folder);
    return folder;
};

const waitFor = async (what, action, timeout = 15_000) => {
    const deadline = Date.now() + timeout;
    for (;;) {
        const result = await action();
        if (result) {
            return result;
        }
        assert.ok(Date.now() < deadline, `Timeout: ${what}`);
        await sleep(10);
    }
};

/** Starts the application and connects to its page. */
const start = async (folder, port = PORT) => {
    const started = performance.now();
    const child = spawn(executable, {
        env: {
            ...process.env,
            SCRIPTNOTEPAD_DATA_DIR: folder,
            WEBVIEW2_USER_DATA_FOLDER: path.join(folder, `webview-${port}`),
            WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
        },
        stdio: "ignore",
    });
    running.add(child);
    const exited = new Promise(resolve => {
        child.on("exit", () => {
            running.delete(child);
            resolve();
        });
    });

    const page = await waitFor("the page", async () => {
        try {
            const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
            return pages.find(item => item.type === "page" && item.url.includes("tauri.localhost"));
        } catch {
            return undefined;
        }
    });
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = reject;
    });
    let nextId = 0;
    const pending = new Map();
    socket.onmessage = event => {
        const { id, result, error } = JSON.parse(event.data);
        const request = pending.get(id);
        pending.delete(id);
        error ? request?.reject(new Error(error.message)) : request?.resolve(result);
    };
    socket.onclose = () => {
        for (const request of pending.values()) {
            request.reject(new Error("The application ended"));
        }
        pending.clear();
    };
    const send = (method, params = {}) =>
        new Promise((resolve, reject) => {
            const id = ++nextId;
            pending.set(id, { resolve, reject });
            socket.send(JSON.stringify({ id, method, params }));
        });

    const evaluate = async expression => {
        const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true });
        assert.equal(exceptionDetails, undefined, exceptionDetails?.exception?.description);
        return result.value;
    };
    // Monaco draws spaces as no-break spaces.
    const text = () =>
        evaluate(`[...document.querySelectorAll(".editor .view-line")]
            .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))
            .map(line => line.textContent).join("\\n").replaceAll("\\u00a0", " ")`);
    const key = async (name, code, modifiers) => {
        const params = { key: name, windowsVirtualKeyCode: code, modifiers };
        await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params });
        await send("Input.dispatchKeyEvent", { type: "keyUp", ...params });
    };
    const app = {
        child,
        exited,
        send,
        evaluate,
        text,
        key,
        type: value => send("Input.insertText", { text: value }),
        tabs: () => evaluate(`[...document.querySelectorAll(".ant-tabs-nav-list .ant-tabs-tab")].map(t => t.textContent)`),
        activeTab: () => evaluate(`document.querySelector(".ant-tabs-nav-list .ant-tabs-tab-active")?.textContent`),
        clickTab: index => evaluate(`document.querySelectorAll(".ant-tabs-nav-list .ant-tabs-tab-btn")[${index}].click()`),
        notifications: () =>
            evaluate(`[...document.querySelectorAll(".ant-notification-notice, .ant-modal")].map(n => n.textContent).join("|")`),
        /** Closes the window as Alt+F4 does. */
        close: () => execFileSync("taskkill", ["/PID", String(child.pid)], { stdio: "ignore" }),
        kill: () => child.kill("SIGKILL"),
    };
    app.ready = () => waitFor("the editor", () => evaluate(`document.querySelector(".editor .view-line") !== null`));
    app.sinceStart = () => performance.now() - started;
    return app;
};

const sessionFolder = folder => {
    const sessions = path.join(folder, "sessions");
    return path.join(sessions, JSON.parse(readFileSync(path.join(folder, "workspace.json"), "utf8")).activeSession);
};
const manifest = folder => JSON.parse(readFileSync(path.join(sessionFolder(folder), "session.json"), "utf8"));
const bufferPath = (folder, id) => path.join(sessionFolder(folder), "buffers", `${id}.txt`);
const buffer = (folder, id) => readFileSync(bufferPath(folder, id), "utf8");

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
        const { data: image } = await app.send("Page.captureScreenshot");
        writeFileSync(path.join(screenshots, "tabs.png"), Buffer.from(image, "base64"));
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
    const other = await start(folder, PORT + 1);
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
    const clickMenu = async (menu, item) => {
        const click = (selector, label) =>
            waitFor(label, () =>
                app.evaluate(`(() => {
                    const found = [...document.querySelectorAll(${JSON.stringify(selector)})]
                        .find(e => e.textContent.trim() === ${JSON.stringify(label)} && e.offsetParent !== null);
                    const box = found?.getBoundingClientRect();
                    return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
                })()`)
            );
        for (const [selector, label] of [
            [".ant-menu-submenu-title", menu],
            [".ant-menu-item", item],
        ]) {
            await click(selector, label);
            // The submenu opens with an animation.
            await sleep(400);
            const { x, y } = await click(selector, label);
            await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
            for (const type of ["mousePressed", "mouseReleased"]) {
                await app.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
            }
        }
    };
    const enterName = async name => {
        await waitFor("the name field", () => app.evaluate(`document.activeElement?.closest(".ant-modal") != null`));
        await app.evaluate(`document.activeElement.select()`);
        await app.type(name);
        await app.evaluate(`document.querySelector(".ant-modal .ant-btn-primary").click()`);
    };

    await app.type("in the first");
    await clickMenu("Session", "New session");
    await enterName("Työ");
    await waitFor("the new session", () => sessionFolder(folder) !== first && manifest(folder).tabs.length === 1);
    await app.ready();
    assert.equal(await app.text(), "");
    const firstManifest = JSON.parse(readFileSync(path.join(first, "session.json"), "utf8"));
    const firstBuffer = path.join(first, "buffers", `${firstManifest.active}.txt`);
    assert.equal(readFileSync(firstBuffer, "utf8"), "in the first");
    await app.type("in the second");
    await clickMenu("Session", "Rename session");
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

const tests = { tabCommands, sessions, closeRightAfterTyping, failedSaveKeepsTheWindow, hundredTabs, killWhileTyping };
let failed = false;
try {
    for (const [name, run] of Object.entries(tests)) {
        console.log(name);
        try {
            await run(process.argv[2]);
            console.log("  passed");
        } catch (error) {
            failed = true;
            console.log(`  FAILED: ${error.stack}`);
            for (const child of running) {
                child.kill("SIGKILL");
            }
            await sleep(1000);
        }
    }
} finally {
    for (const child of running) {
        child.kill("SIGKILL");
    }
    await sleep(1000);
    for (const folder of folders) {
        // The web view can still hold its files for a moment.
        rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
}
process.exit(failed ? 1 : 0);
