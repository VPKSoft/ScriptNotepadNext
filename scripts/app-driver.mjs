// Controls the release build through the debugging port of WebView2, so it works only on Windows.
// Uses temporary data folders, so it doesn't touch the real tabs and settings.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const PORT = 9387;
export const executable = path.join(import.meta.dirname, "..", "target", "release", "script_notepad_next.exe");
const running = new Set();
const folders = [];
/** For showing the state when a test fails. */
const apps = new Set();

export const newFolder = () => {
    const folder = mkdtempSync(path.join(tmpdir(), "scriptnotepad-test-"));
    folders.push(folder);
    return folder;
};

export const waitFor = async (what, action, timeout = 15_000) => {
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

/**
 * Starts the application and connects to its page. `browser` gives more arguments to WebView2, e.g. `--lang=fi` for the
 * language of the system, `program` is another executable, e.g. an installed one, and `timeout` is how long to wait
 * for the page.
 */
export const start = async (
    folder,
    { port = PORT, args = [], env = {}, browser = [], program = executable, timeout = 15_000 } = {},
) => {
    const started = performance.now();
    const child = spawn(program, args, {
        env: {
            ...process.env,
            ...env,
            SCRIPTNOTEPAD_DATA_DIR: folder,
            WEBVIEW2_USER_DATA_FOLDER: path.join(folder, `webview-${port}`),
            WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [`--remote-debugging-port=${port}`, ...browser].join(" "),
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
    }, timeout);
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
    /** Presses a key, `times` times. */
    const key = async (name, code, modifiers, times = 1) => {
        const params = { key: name, windowsVirtualKeyCode: code, modifiers };
        for (let index = 0; index < times; index++) {
            await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params });
            await send("Input.dispatchKeyEvent", { type: "keyUp", ...params });
        }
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
    /** Clicks elements one after another with the mouse, as given by their selectors and texts. */
    app.clickAll = async (...elements) => {
        for (const [selector, label] of elements) {
            const find = () =>
                waitFor(label, () =>
                    evaluate(`(() => {
                        const found = [...document.querySelectorAll(${JSON.stringify(selector)})]
                            .find(e => (e.querySelector("[class$=title-content]") ?? e).textContent.trim()
                                .startsWith(${JSON.stringify(label)}) && e.offsetParent !== null);
                        const box = found?.getBoundingClientRect();
                        return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
                    })()`)
                );
            await find();
            // A submenu opens with an animation.
            await sleep(400);
            const { x, y } = await find();
            await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
            for (const type of ["mousePressed", "mouseReleased"]) {
                await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
            }
        }
    };
    // A popup that is still closing would take the next click.
    const menusClosed = async () => {
        // A menu stays open while the mouse is on it.
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1000, y: 600 });
        await waitFor("the menus to close", () =>
            evaluate(`![...document.querySelectorAll(".ant-menu-submenu-popup")].some(p => p.offsetParent !== null)`)
        );
    };
    const locate = (selector, label) =>
        evaluate(`(() => {
            const found = [...document.querySelectorAll(${JSON.stringify(selector)})]
                .find(e => e.textContent.trim().startsWith(${JSON.stringify(label)}) && e.offsetParent !== null);
            const box = found?.getBoundingClientRect();
            return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        })()`);
    const point = (selector, label, timeout = 5000) => waitFor(label, () => locate(selector, label), timeout);
    const click = async ({ x, y }) => {
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        for (const type of ["mousePressed", "mouseReleased"]) {
            await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
        }
    };
    /**
     * Opens the menus and clicks the item. A menu opens when the mouse is moved on it, but not always when the mouse
     * is moved by the test, and a click may close a menu that is already open. So it is clicked only if needed.
     */
    app.choose = async (menus, item) => {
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
            await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: title.x, y: title.y });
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
    app.clickMenu = (menu, item) => app.clickAll([".ant-menu-submenu-title", menu], [".ant-menu-item", item]);
    app.screenshot = async file => {
        const { data } = await send("Page.captureScreenshot");
        writeFileSync(file, Buffer.from(data, "base64"));
    };
    /** Gives the answer of the next file dialogs instead of showing them. */
    app.answerDialog = (kind, answer) =>
        evaluate(`(() => {
            window.originalFetch ??= window.fetch;
            window.fetch = (url, ...rest) =>
                decodeURIComponent(String(url)).includes("plugin:dialog|${kind}")
                    ? Promise.resolve(
                          new Response(${JSON.stringify(JSON.stringify(answer))}, {
                              headers: { "Tauri-Response": "ok", "Content-Type": "application/json" },
                          })
                      )
                    : window.originalFetch(url, ...rest);
        })()`);
    app.ready = () => waitFor("the editor", () => evaluate(`document.querySelector(".editor .view-line") !== null`));
    apps.add(app);
    void exited.then(() => apps.delete(app));
    app.sinceStart = () => performance.now() - started;
    return app;
};

export const sessionFolder = folder => {
    const sessions = path.join(folder, "sessions");
    return path.join(sessions, JSON.parse(readFileSync(path.join(folder, "workspace.json"), "utf8")).activeSession);
};
export const manifest = folder => JSON.parse(readFileSync(path.join(sessionFolder(folder), "session.json"), "utf8"));
export const bufferPath = (folder, id) => path.join(sessionFolder(folder), "buffers", `${id}.txt`);
export const buffer = (folder, id) => readFileSync(bufferPath(folder, id), "utf8");

/** Runs the tests and ends this process. The first argument of the command line is given to each test. */
export const runTests = async tests => {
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
                for (const app of apps) {
                    const state = [app.tabs(), app.text(), app.notifications()];
                    console.log("  state:", ...(await Promise.all(state).catch(() => ["not running"])));
                }
                apps.clear();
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
};
