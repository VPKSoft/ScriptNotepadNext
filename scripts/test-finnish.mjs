// Tests the user interface in Finnish with the real application. Windows only; see app-driver.mjs.
// Usage: npm run test-release, then node scripts/test-finnish.mjs [folder for screenshots]
// It doesn't use the clipboard, which belongs to the user.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { newFolder, runTests, start, waitFor } from "./app-driver.mjs";

const CTRL = 2;

/** Starts the application with files, scripts and a language setting; `system` is the language of the system. */
const open = async ({ locale, system, files = {}, scripts = {} }) => {
    const folder = newFolder();
    if (locale !== undefined) {
        writeFileSync(path.join(folder, "config.json"), JSON.stringify({ locale }));
    }
    mkdirSync(path.join(folder, "scripts"));
    for (const [name, contents] of Object.entries(scripts)) {
        writeFileSync(path.join(folder, "scripts", name), contents);
    }
    const directory = path.join(folder, "files");
    mkdirSync(directory);
    for (const [name, contents] of Object.entries(files)) {
        writeFileSync(path.join(directory, name), contents);
    }
    const args = Object.keys(files).map(name => path.join(directory, name));
    const app = await start(folder, { args, browser: system === undefined ? [] : [`--lang=${system}`] });
    await app.ready();
    if (args.length > 0) {
        const last = path.basename(args[args.length - 1]);
        await waitFor(`${last} to be active`, async () => (await app.activeTab()) === last);
    }
    const notifications = () =>
        app.evaluate(`[...document.querySelectorAll(".ant-notification-notice")].map(n => n.textContent).join("|")`);
    const menuTitles = () =>
        app.evaluate(`[...document.querySelectorAll(".ant-menu-horizontal > .ant-menu-submenu .ant-menu-title-content")]
            .map(title => title.textContent)`);
    return Object.assign(app, {
        menuTitles,
        language: () => app.evaluate("document.documentElement.lang"),
        notified: text => waitFor(`the notification ${text}`, async () => (await notifications()).includes(text)),
        focusEditor: () =>
            waitFor("the editor's input", () =>
                app.evaluate(`(() => {
                    const input = document.querySelector(".editor .native-edit-context");
                    input?.focus();
                    return input !== null && document.activeElement === input;
                })()`)
            ),
        status: () => app.evaluate(`document.querySelector(".StatusBar")?.textContent`),
    });
};

const menusAndDialogs = async screenshots => {
    const app = await open({ locale: "fi", files: { "a.txt": "yksi\nkaksi\nkolme\nneljä\n" } });
    await waitFor("the Finnish menus", async () => (await app.menuTitles()).includes("Muokkaa"));
    assert.equal(await app.language(), "fi");
    assert.deepEqual((await app.menuTitles()).slice(0, 3), ["Tiedosto", "Muokkaa", "Teksti"]);

    // The editor's own menu instead of Monaco's English one.
    await app.focusEditor();
    const box = await app.evaluate(`(() => {
        const box = document.querySelector(".editor .view-lines").getBoundingClientRect();
        return { x: box.x + 40, y: box.y + 8 };
    })()`);
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...box });
    for (const type of ["mousePressed", "mouseReleased"]) {
        await app.send("Input.dispatchMouseEvent", { type, ...box, button: "right", clickCount: 1 });
    }
    const items = await waitFor("the editor's menu", async () => {
        const found = await app.evaluate(`[...document.querySelectorAll(".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-title-content")]
            .map(item => item.textContent)`);
        return found.length > 0 && found;
    });
    for (const item of ["Kumoa", "Leikkaa", "Kopioi", "Liitä", "Valitse kaikki", "Merkitse"]) {
        assert.ok(
            items.some(text => text.startsWith(item)),
            `${item} isn't in the menu: ${items}`
        );
    }
    assert.equal(await app.evaluate(`document.querySelector(".monaco-menu-container") === null`), true);
    if (screenshots !== undefined) {
        // The menu fades in.
        await new Promise(resolve => setTimeout(resolve, 500));
        await app.screenshot(path.join(screenshots, "finnish-menu.png"));
    }
    // A command of the menu: mark the word at the cursor.
    // The submenu opens when the mouse is on its title; a click opens it if it didn't.
    const style = () =>
        app.evaluate(`[...document.querySelectorAll(".ant-dropdown-menu-item")]
            .some(item => item.textContent.startsWith("Tyylillä 1") && item.offsetParent !== null)`);
    await app.clickAll([".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-submenu-title", "Merkitse"]);
    await waitFor("the styles", style, 5000).catch(() =>
        app.clickAll([".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-submenu-title", "Merkitse"])
    );
    await app.clickAll([".ant-dropdown-menu-item", "Tyylillä 1"]);
    await waitFor("the mark", () => app.evaluate(`document.querySelectorAll(".editor .Mark-1").length === 1`));

    // Go to line asks in Finnish and accepts only the lines there are.
    await app.focusEditor();
    await app.key("g", 71, CTRL);
    const dialog = await waitFor("the dialog", () =>
        app.evaluate(`(() => {
            const modal = [...document.querySelectorAll(".ant-modal")].find(m => m.offsetParent !== null);
            return modal && { title: modal.querySelector(".ant-modal-title")?.textContent,
                placeholder: modal.querySelector("input")?.placeholder };
        })()`)
    );
    assert.deepEqual(dialog, { title: "Siirry riville", placeholder: "Rivi 1–5" });
    await app.type("9");
    const okDisabled = () =>
        app.evaluate(`[...document.querySelectorAll(".ant-modal .ant-btn-primary")].find(b => b.offsetParent !== null)?.disabled`);
    assert.equal(await okDisabled(), true);
    await app.key("Backspace", 8);
    await app.type("3");
    await waitFor("OK to be enabled", async () => (await okDisabled()) === false);
    await app.key("Enter", 13);
    await waitFor("line 3", async () => (await app.status())?.includes("Rivi 3, sarake 1"));
    // The editor has the keys again as soon as the dialog has closed.
    await waitFor("the focus in the editor", () =>
        app.evaluate(`document.activeElement?.classList.contains("native-edit-context")`)
    );
    await app.type("x");
    await waitFor("the typed text", async () => (await app.text()).includes("xkolme"));
    app.close();
    await app.exited;
};

const errors = async () => {
    const app = await open({
        locale: "fi",
        files: { "a.txt": "{a: 1}" },
        scripts: {
            "Missing.ps1": "",
            "Missing.json": JSON.stringify({ name: "Puuttuva", command: ["no-such-program-ScriptNotepad", "{script}"] }),
        },
    });
    // An error of the Text commands, thrown in TypeScript.
    await app.choose(["Teksti", "JSON"], "Muotoile JSON");
    await app.notified("Teksti ei ole kelvollista JSONia");
    // An error from Rust.
    await app.choose(["Skriptit"], "Puuttuva");
    await app.notified("Ohjelmaa no-such-program-ScriptNotepad ei löytynyt.");
    app.close();
    await app.exited;
};

const systemLanguage = async () => {
    // Without a setting the program uses the language of the system, if it has it, else English.
    for (const [system, expected, menu] of [
        ["fi", "fi", "Muokkaa"],
        ["en-US", "en", "Edit"],
        ["sv-SE", "en", "Edit"],
    ]) {
        const app = await open({ system });
        await waitFor(`the menus in ${expected}`, async () => (await app.menuTitles()).includes(menu));
        assert.equal(await app.language(), expected);
        app.close();
        await app.exited;
    }
};

await runTests({ menusAndDialogs, errors, systemLanguage });
