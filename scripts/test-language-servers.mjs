// Tests the completions and errors of a language server with the real application. Windows only; see
// app-driver.mjs. Needs Roslyn's language server, from the C# extension of Visual Studio Code or
// `dotnet tool install --global roslyn-language-server --prerelease`, and the .NET 10 SDK; skipped without them.
// Usage: npm run test-release, then node scripts/test-language-servers.mjs [folder for screenshots]

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { newFolder, runTests, start, waitFor } from "./app-driver.mjs";

const CTRL = 2;
/** The first start restores the script's project, which takes a while. */
const LOADING = 120_000;

const roslynInstalled = () => {
    const onPath = (process.env.PATH ?? "")
        .split(path.delimiter)
        .some(folder => existsSync(path.join(folder, "roslyn-language-server.exe")));
    const extensions = path.join(homedir(), ".vscode", "extensions");
    const extension =
        existsSync(extensions) && readdirSync(extensions).some(name => name.startsWith("ms-dotnettools.csharp-"));
    return onPath || extension || existsSync(path.join(homedir(), ".dotnet", "tools", "roslyn-language-server.exe"));
};

const SCRIPT = `using System.Text;

Console.InputEncoding = Encoding.UTF8;
var text = Console.In.ReadToEnd();
`;

/** Opens a C# file at its end, with the focus in the editor. */
const openScript = async (folder, contents) => {
    const directory = path.join(folder, "files");
    mkdirSync(directory);
    const file = path.join(directory, "Script.cs");
    writeFileSync(file, contents);
    const app = await start(folder, { args: [file] });
    await app.ready();
    await waitFor("the tab", async () => JSON.stringify(await app.tabs()) === '["Script.cs"]');
    await app.evaluate(`document.querySelector(".editor .native-edit-context").focus()`);
    await app.key("End", 35, CTRL);
    return app;
};

const suggestions = app =>
    app.evaluate(
        `[...document.querySelectorAll(".suggest-widget .monaco-list-row")].map(row => row.getAttribute("aria-label") ?? "")`,
    );

const tests = {
    "Members are completed after a dot": async screenshots => {
        const app = await openScript(newFolder(), SCRIPT);
        // The list draws only the rows it shows, so it is filtered to the expected one.
        await app.type("Console.Wri");
        // The server may still be loading the script, so the completions are asked again until they come.
        await waitFor(
            "the completion of Console.WriteLine",
            async () => {
                const rows = await suggestions(app);
                if (rows.some(row => row.startsWith("WriteLine"))) {
                    return true;
                }
                await app.key("Escape", 27, 0);
                await app.key(" ", 32, CTRL);
                await new Promise(resolve => setTimeout(resolve, 1000));
                return false;
            },
            LOADING,
        );
        if (screenshots) {
            await app.screenshot(path.join(screenshots, "language-server-completions.png"));
        }
        app.close();
        await app.exited;
    },
    "Errors are underlined": async screenshots => {
        const app = await openScript(newFolder(), SCRIPT);
        await app.type('int number = "text";\n');
        await waitFor(
            "an error",
            () => app.evaluate(`document.querySelector(".editor .squiggly-error") !== null`),
            LOADING,
        );
        if (screenshots) {
            await app.screenshot(path.join(screenshots, "language-server-errors.png"));
        }
        app.close();
        await app.exited;
    },
};

if (!roslynInstalled()) {
    console.log("Skipped: Roslyn's language server isn't installed");
    process.exit(0);
}
await runTests(tests);
