// Tests looking for, downloading and refusing updates with the real application and a local update server.
// Windows only; see app-driver.mjs. Usage: npm run test-release, then node scripts/test-updates.mjs
// The update is signed with a throwaway key, so the program must refuse it: only the key of tauri.conf.json is accepted,
// and that one is kept by the maintainer. Installing a correctly signed update is left to real releases.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { newFolder, runTests, start, waitFor } from "./app-driver.mjs";

const root = path.join(import.meta.dirname, "..");
const current = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;

/** A bundle of random bytes signed with a throwaway key. */
const signedBundle = () => {
    const folder = newFolder();
    const key = path.join(folder, "throwaway.key");
    const tauri = (...args) =>
        execFileSync(process.execPath, [path.join(root, "node_modules", "@tauri-apps", "cli", "tauri.js"), ...args], {
            stdio: "ignore",
        });
    tauri("signer", "generate", "--ci", "-p", "throwaway", "-w", key);
    const bundle = path.join(folder, "update-setup.exe");
    writeFileSync(bundle, randomBytes(200_000));
    tauri("signer", "sign", "-f", key, "-p", "throwaway", bundle);
    return { bytes: readFileSync(bundle), signature: readFileSync(`${bundle}.sig`, "utf8") };
};

/** Serves latest.json of `version` and the bundle, and counts the requests. */
const updateServer = async (version, bundle) => {
    const requests = { manifest: 0, bundle: 0 };
    const server = createServer((request, response) => {
        const { port } = server.address();
        if (request.url === "/latest.json") {
            requests.manifest++;
            const entry = { signature: bundle.signature, url: `http://127.0.0.1:${port}/update-setup.exe` };
            const platforms = { "windows-x86_64": entry, "windows-x86_64-nsis": entry, "windows-x86_64-msi": entry };
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify({ version, notes: "Test", pub_date: new Date().toISOString(), platforms }));
        } else if (request.url === "/update-setup.exe") {
            requests.bundle++;
            response.setHeader("Content-Length", bundle.bytes.length);
            response.end(bundle.bytes);
        } else {
            response.statusCode = 404;
            response.end();
        }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    return { requests, url: `http://127.0.0.1:${server.address().port}/latest.json`, close: () => server.close() };
};

/** Starts the application with its update address at `server` and `settings` in config.json. */
const open = async (server, settings = {}) => {
    const folder = newFolder();
    writeFileSync(path.join(folder, "config.json"), JSON.stringify({ locale: "en", ...settings }));
    const app = await start(folder, { env: { SCRIPTNOTEPAD_UPDATE_URL: server.url } });
    await app.ready();
    return Object.assign(app, {
        bodyText: () => app.evaluate("document.body.innerText"),
        notified: text => waitFor(`the notification "${text}"`, async () => (await app.notifications()).includes(text)),
    });
};

const bundle = signedBundle();

const newVersion = async () => {
    const server = await updateServer("99.0.0", bundle);
    try {
        const app = await open(server);
        // The startup check tells about the new version.
        await app.notified("Version 99.0.0 is available.");
        // "Show" opens About, which looks again and offers the update.
        await app.clickAll([".ant-notification-notice button", "Show"]);
        await waitFor("About with the update", async () => {
            const text = await app.bodyText();
            return text.includes("A new version of the software is available") && text.includes("v.99.0.0");
        });
        assert.equal(server.requests.bundle, 0, "nothing is downloaded before the user asks");
        await app.clickAll([".Popup-UpdateNotify-button", "Update"]);
        // The bundle is downloaded, and refused because its signature isn't made with the program's key.
        await app.notified("The update failed:");
        assert.equal(server.requests.bundle, 1);
        const refusal = await app.notifications();
        assert.match(refusal, /signature/i);
        console.log(`  refused: ${refusal.slice(refusal.indexOf("The update failed:"))}`);
        assert.ok(!(await app.bodyText()).includes("The update has been downloaded"), "nothing is offered for installing");
        app.close();
        await app.exited;
    } finally {
        server.close();
    }
};

const sameVersion = async () => {
    const server = await updateServer(current, bundle);
    try {
        const app = await open(server);
        await waitFor("the update check", () => server.requests.manifest > 0);
        await sleep(2000);
        assert.ok(!(await app.notifications()).includes("is available"), "no notice of the running version");
        app.close();
        await app.exited;
    } finally {
        server.close();
    }
};

const checkTurnedOff = async () => {
    const server = await updateServer("99.0.0", bundle);
    try {
        const app = await open(server, { check_updates: false });
        await sleep(5000);
        assert.equal(server.requests.manifest, 0, "no check at startup when the setting is off");
        assert.ok(!(await app.notifications()).includes("is available"));
        app.close();
        await app.exited;
    } finally {
        server.close();
    }
};

await runTests({ newVersion, sameVersion, checkTurnedOff });
