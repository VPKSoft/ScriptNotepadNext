// Tests opening, saving and watching files with the real application. Windows only; see app-driver.mjs.
// Usage: npm run test-release, then node scripts/test-files.mjs [folder for a screenshot]

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { buffer, executable, manifest, newFolder, runTests, start, waitFor } from "./app-driver.mjs";

const latin1 = text => Buffer.from(text, "latin1");

/** Creates a data folder with a folder for the user's files in it. */
const prepare = files => {
    const folder = newFolder();
    const directory = path.join(folder, "files");
    mkdirSync(directory);
    for (const [name, contents] of Object.entries(files)) {
        writeFileSync(path.join(directory, name), contents);
    }
    return { folder, file: name => path.join(directory, name) };
};

const save = app => app.key("s", 83, 2);
const tabsAre = (app, ...expected) =>
    waitFor(`the tabs ${expected}`, async () => JSON.stringify(await app.tabs()) === JSON.stringify(expected));
const textIs = (app, expected) => waitFor(`the text ${expected}`, async () => (await app.text()) === expected);
const status = app =>
    app.evaluate(`["language", "eol", "encoding"].map(c => document.querySelector(".StatusBar ." + c).textContent)`);
const clickButton = async (app, label) =>
    waitFor(`the button ${label}`, () =>
        app.evaluate(`(() => {
            const button = [...document.querySelectorAll(".ant-modal button, .ant-alert button")]
                .find(b => b.textContent === ${JSON.stringify(label)} && b.offsetParent !== null);
            button?.click();
            return button !== undefined;
        })()`)
    );
const noDialog = app =>
    waitFor("the dialog to close", () =>
        app.evaluate(`[...document.querySelectorAll(".ant-modal-wrap")].every(d => d.getClientRects().length === 0)`)
    );
const alertText = app => app.evaluate(`document.querySelector(".ant-alert")?.textContent ?? ""`);
const close = async app => {
    app.close();
    await app.exited;
};

const encodingsAreKept = async screenshots => {
    const { folder, file } = prepare({ "vanha.ini": latin1("[päivä]\r\nyö=1\r\n"), "mixed.txt": "a\r\nb\nc\r\n" });
    const untouched = statSync(file("mixed.txt")).mtimeMs;
    const app = await start(folder, { args: [file("vanha.ini"), file("mixed.txt"), file("missing.txt")] });
    // The files take the place of the empty tab.
    await tabsAre(app, "vanha.ini", "mixed.txt");
    await waitFor("the messages", async () => {
        const messages = await app.notifications();
        return /missing\.txt/.test(messages) && /several kinds of line endings/.test(messages);
    });
    await app.clickTab(0);
    await textIs(app, "[päivä]\nyö=1\n");
    assert.deepEqual(await status(app), ["Ini", "CRLF", "windows-1252"]);

    await app.key("End", 35, 2);
    await app.type("hinta=5€");
    await tabsAre(app, "● vanha.ini", "mixed.txt");
    if (screenshots !== undefined) {
        await app.screenshot(path.join(screenshots, "files.png"));
    }
    await save(app);
    await tabsAre(app, "vanha.ini", "mixed.txt");
    const saved = Buffer.concat([latin1("[päivä]\r\nyö=1\r\nhinta=5"), Buffer.from([0x80])]);
    assert.deepEqual(readFileSync(file("vanha.ini")), saved);

    // Undoing a saved change makes the tab different from the file, and redoing makes it the same again.
    await app.key("z", 90, 2);
    await tabsAre(app, "● vanha.ini", "mixed.txt");
    await app.key("y", 89, 2);
    await tabsAre(app, "vanha.ini", "mixed.txt");

    // Only UTF-8 has this character.
    await app.type("😀");
    await save(app);
    await waitFor("the question", async () => /😀/.test(await app.notifications()));
    await clickButton(app, "Cancel");
    await noDialog(app);
    assert.deepEqual(readFileSync(file("vanha.ini")), saved);
    await save(app);
    await clickButton(app, "Save as UTF-8");
    await tabsAre(app, "vanha.ini", "mixed.txt");
    assert.equal(readFileSync(file("vanha.ini"), "utf8"), "[päivä]\r\nyö=1\r\nhinta=5€😀");
    assert.deepEqual(await status(app), ["Ini", "CRLF", "UTF-8"]);
    await close(app);
    assert.equal(statSync(file("mixed.txt")).mtimeMs, untouched, "a file that wasn't saved has been written");
};

const changesByOthers = async () => {
    const { folder, file } = prepare({ "a.txt": "one\n", "b.txt": "other\n" });
    let app = await start(folder, { args: [file("b.txt"), file("a.txt")] });
    await tabsAre(app, "b.txt", "a.txt");
    await textIs(app, "one\n");

    // Nothing can be lost, so nothing is asked. The tab in the background is updated too.
    writeFileSync(file("a.txt"), "two\n");
    writeFileSync(file("b.txt"), "other two\n");
    await textIs(app, "two\n");
    await tabsAre(app, "b.txt", "a.txt");
    await app.clickTab(0);
    await textIs(app, "other two\n");
    await app.clickTab(1);
    await textIs(app, "two\n");

    await app.key("End", 35, 2);
    await app.type("mine");
    writeFileSync(file("a.txt"), "theirs\n");
    await waitFor("the question", async () => /Another program has changed/.test(await alertText(app)));
    assert.equal(await app.text(), "two\nmine");
    // Saving doesn't replace the other version without asking.
    await save(app);
    await waitFor("the question", async () => /replace its version/.test(await app.notifications()));
    await clickButton(app, "Cancel");
    await noDialog(app);
    assert.equal(readFileSync(file("a.txt"), "utf8"), "theirs\n");

    await clickButton(app, "Keep this text");
    await waitFor("the bar to close", async () => (await alertText(app)) === "");
    await save(app);
    await tabsAre(app, "b.txt", "a.txt");
    assert.equal(readFileSync(file("a.txt"), "utf8"), "two\nmine");

    // The change happens when the application isn't running.
    await app.type(" again");
    await tabsAre(app, "b.txt", "● a.txt");
    await close(app);
    writeFileSync(file("a.txt"), "theirs again\n");
    writeFileSync(file("b.txt"), "other three\n");
    app = await start(folder);
    await waitFor("the question", async () => /Another program has changed/.test(await alertText(app)));
    assert.equal(await app.text(), "two\nmine again");
    await clickButton(app, "Load from the disk");
    await textIs(app, "theirs again\n");
    await tabsAre(app, "b.txt", "a.txt");
    // The replaced text can still be brought back.
    await app.key("z", 90, 2);
    await textIs(app, "two\nmine again");
    await app.clickTab(0);
    await textIs(app, "other three\n");
    await close(app);
};

const deletedFile = async () => {
    const { folder, file } = prepare({ "a.txt": "text\n" });
    const app = await start(folder, { args: [file("a.txt")] });
    await textIs(app, "text\n");
    renameSync(file("a.txt"), file("moved.txt"));
    await waitFor("the question", async () => /no longer on the disk/.test(await alertText(app)));
    await clickButton(app, "Keep the tab");
    await tabsAre(app, "● a.txt");
    await sleep(4000);
    assert.equal(await alertText(app), "", "the question came back");

    // Another file appears in its place.
    writeFileSync(file("a.txt"), "new\n");
    await waitFor("the question", async () => /Another program has changed/.test(await alertText(app)));
    await clickButton(app, "Load from the disk");
    await textIs(app, "new\n");
    rmSync(file("a.txt"));
    await waitFor("the question", async () => /no longer on the disk/.test(await alertText(app)));
    await save(app);
    await waitFor("the bar to close", async () => (await alertText(app)) === "");
    assert.equal(readFileSync(file("a.txt"), "utf8"), "new\n");
    await close(app);
};

const saveAs = async () => {
    const { folder, file } = prepare({});
    const app = await start(folder);
    await app.ready();
    await app.type("# ä");
    // The dialogs of the operating system can't be controlled, so give the answer of the plugin.
    await app.answerDialog("save", null);
    await save(app);
    await sleep(500);
    await tabsAre(app, "New 1");
    await app.answerDialog("save", file("note.md"));
    await save(app);
    await tabsAre(app, "note.md");
    assert.equal(readFileSync(file("note.md"), "utf8"), "# ä");
    assert.equal((await status(app))[0], "Markdown");
    await app.answerDialog("save", file("copy.md"));
    await app.type("!");
    await app.key("S", 83, 10);
    await tabsAre(app, "copy.md");
    assert.equal(readFileSync(file("note.md"), "utf8"), "# ä");
    assert.equal(readFileSync(file("copy.md"), "utf8"), "# ä!");

    await app.answerDialog("open", [file("note.md"), file("copy.md")]);
    await app.key("o", 79, 2);
    // The file that is open already doesn't get another tab.
    await tabsAre(app, "copy.md", "note.md");
    await textIs(app, "# ä!");
    assert.deepEqual(
        manifest(folder).recent.map(recent => path.basename(recent)),
        ["note.md", "copy.md"]
    );
    await close(app);
};

const wrongEncoding = async () => {
    const contents = latin1("päivää\r\n");
    const { folder, file } = prepare({ "a.txt": contents });
    const app = await start(folder, { args: [file("a.txt")] });
    await textIs(app, "päivää\n");
    await app.clickAll(
        [".StatusBar .encoding", "windows-1252"],
        [".EncodingMenu .ant-dropdown-menu-submenu-title", "Open again"],
        [".ant-dropdown-menu-sub .ant-dropdown-menu-item", "UTF-8"]
    );
    await waitFor("the warning", async () => /aren't valid in the encoding UTF-8/.test(await alertText(app)));
    await save(app);
    await waitFor("the question", async () => /Saving damages them/.test(await app.notifications()));
    await clickButton(app, "Cancel");
    await noDialog(app);
    assert.deepEqual(readFileSync(file("a.txt")), contents);
    await close(app);
};

const reopenedTabIsSaved = async () => {
    const { folder } = prepare({});
    const app = await start(folder);
    await app.ready();
    for (const text of ["a", "b", "c"]) {
        await app.type(text);
        await sleep(800);
    }
    await app.key("w", 87, 2);
    await textIs(app, "");
    await app.key("T", 84, 10);
    await textIs(app, "abc");
    await app.type("d");
    await sleep(1500);
    app.kill();
    await app.exited;
    const text = buffer(folder, manifest(folder).active);
    assert.ok(text.length === 4 && text.includes("d"), `the text typed after reopening wasn't saved: ${text}`);
};

const settingsAndSessions = async () => {
    const { folder } = prepare({});
    const app = await start(folder);
    await app.ready();
    const config = () => JSON.parse(readFileSync(path.join(folder, "config.json"), "utf8"));
    assert.equal(config().word_wrap, false);
    await app.clickMenu("View", "Wrap long lines");
    await waitFor("the setting", () => config().word_wrap === true);
    await app.type("x".repeat(1000));
    await waitFor("wrapping", () => app.evaluate(`document.querySelectorAll(".editor .view-line").length > 3`));

    const first = manifest(folder).active;
    await app.clickMenu("Session", "Delete session");
    await waitFor("the question", async () => /deleted permanently/.test(await app.notifications()));
    await clickButton(app, "Delete session");
    await waitFor("a new session", () => manifest(folder).active !== first && manifest(folder).tabs.length === 1);
    await textIs(app, "");
    await close(app);
};

const secondStart = async () => {
    const running = execFileSync("tasklist", ["/FI", `IMAGENAME eq ${path.basename(executable)}`], { encoding: "utf8" });
    if (running.includes(path.basename(executable))) {
        console.log("  SKIPPED: close the application first, because it would get the files of this test");
        return;
    }
    const { folder, file } = prepare({ "a ä.txt": "a\n", "b.txt": "b\n" });
    const env = { SCRIPTNOTEPAD_SINGLE_INSTANCE: "1" };
    const app = await start(folder, { args: [file("b.txt")], env });
    await tabsAre(app, "b.txt");
    const second = spawn(executable, ["a ä.txt"], {
        cwd: path.join(folder, "files"),
        env: { ...process.env, ...env, SCRIPTNOTEPAD_DATA_DIR: folder },
        stdio: "ignore",
    });
    const ended = new Promise(resolve => second.on("exit", resolve));
    await tabsAre(app, "b.txt", "a ä.txt");
    await textIs(app, "a\n");
    await waitFor("the second process to end", () => Promise.race([ended.then(() => true), sleep(10)]));
    await close(app);
};

await runTests({
    secondStart,
    encodingsAreKept,
    changesByOthers,
    deletedFile,
    saveAs,
    wrongEncoding,
    reopenedTabIsSaved,
    settingsAndSessions,
});
