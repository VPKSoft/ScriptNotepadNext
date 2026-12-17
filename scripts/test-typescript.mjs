// Tests the completions and errors of TypeScript and JavaScript tabs, which come from Monaco's TypeScript worker,
// with the real application. Windows only; see app-driver.mjs.
// Usage: npm run test-release, then node scripts/test-typescript.mjs [folder for screenshots]

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { newFolder, runTests, start, waitFor } from "./app-driver.mjs";

const CTRL = 2;

/** Opens files, the last one active at its end, with the focus in the editor. */
const openFiles = async (folder, files) => {
    const directory = path.join(folder, "files");
    mkdirSync(directory);
    const paths = Object.entries(files).map(([name, contents]) => {
        const file = path.join(directory, name);
        writeFileSync(file, contents);
        return file;
    });
    const app = await start(folder, { args: paths });
    await app.ready();
    const names = JSON.stringify(Object.keys(files));
    await waitFor("the tabs", async () => JSON.stringify(await app.tabs()) === names);
    await waitFor("the editor", () => app.evaluate(`document.querySelector(".editor .native-edit-context") !== null`));
    await app.evaluate(`document.querySelector(".editor .native-edit-context").focus()`);
    await app.key("End", 35, CTRL);
    return app;
};

const suggestions = app =>
    app.evaluate(
        `[...document.querySelectorAll(".suggest-widget .monaco-list-row")].map(row => row.getAttribute("aria-label") ?? "")`,
    );

/** Accepts the selected completion and waits for the errors to be checked, then counts them. */
const errorsAfterAccepting = async app => {
    await app.key("Enter", 13, 0);
    await new Promise(resolve => setTimeout(resolve, 2000));
    return app.evaluate(`document.querySelectorAll(".editor .squiggly-error").length`);
};

/** Types text and waits for a completion that starts with the expected text. */
const completes = async (app, text, expected) => {
    await app.type(text);
    await waitFor(`the completion of ${expected}`, async () => {
        const rows = await suggestions(app);
        if (rows.some(row => row.startsWith(expected))) {
            return true;
        }
        await app.key(" ", 32, CTRL);
        await new Promise(resolve => setTimeout(resolve, 500));
        return false;
    });
};

const tests = {
    "TypeScript members are completed after a dot": async screenshots => {
        const app = await openFiles(newFolder(), {
            "example.ts": "interface Point { x: number; label: string }\nconst point: Point = { x: 1, label: 'a' };\n",
        });
        await completes(app, "point.label.toUpp", "toUpperCase");
        if (screenshots) {
            await app.screenshot(path.join(screenshots, "typescript-completions.png"));
        }
        app.close();
        await app.exited;
    },
    "JavaScript members are completed after a dot": async screenshots => {
        const app = await openFiles(newFolder(), { "example.js": "const numbers = [1, 2, 3];\n" });
        await completes(app, "numbers.ma", "map");
        if (screenshots) {
            await app.screenshot(path.join(screenshots, "javascript-completions.png"));
        }
        app.close();
        await app.exited;
    },
    "A tab doesn't see the declarations of another tab": async () => {
        // Without module detection, all tabs would share one global scope and the second "const value"
        // would be an error.
        const app = await openFiles(newFolder(), {
            "first.ts": "const value = 'first';\n",
            "second.ts": "const value = 'text';\n",
        });
        await completes(app, "value.toUpp", "toUpperCase");
        const errors = await errorsAfterAccepting(app);
        if (errors !== 0) {
            throw new Error(`Expected no errors, got ${errors}`);
        }
        app.close();
        await app.exited;
    },
    "JSX isn't an error in .tsx files": async () => {
        const app = await openFiles(newFolder(), {
            "example.tsx": "declare namespace JSX { interface IntrinsicElements { [name: string]: { title?: string } } }\nconst element = <div title='a'>text</div>;\n",
        });
        await completes(app, "const title = 'x'.toUpp", "toUpperCase");
        const errors = await errorsAfterAccepting(app);
        if (errors !== 0) {
            throw new Error(`Expected no errors, got ${errors}`);
        }
        app.close();
        await app.exited;
    },
    "Type errors are underlined": async () => {
        const app = await openFiles(newFolder(), { "example.ts": "" });
        await app.type('const count: number = "text";\n');
        await waitFor("an error", () => app.evaluate(`document.querySelector(".editor .squiggly-error") !== null`));
        app.close();
        await app.exited;
    },
};

await runTests(tests);
