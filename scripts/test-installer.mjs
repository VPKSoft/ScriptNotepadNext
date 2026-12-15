// Installs the installers that `npm run release` made, checks the installed program and removes it again.
// It changes the system, so it is meant for the clean machines of CI (see .github/workflows/main-lint-test-deploy.yml).
// Windows: the NSIS installer for the user and the MSI for the machine (needs an administrator). Linux: the .deb (with
// sudo, and a display such as xvfb-run) and the contents of the AppImage. macOS: the app in the .dmg.
// Usage: node scripts/test-installer.mjs --yes-change-this-system

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

if (!process.argv.includes("--yes-change-this-system")) {
    console.error("This installs and removes the program. Run it with --yes-change-this-system, e.g. in CI.");
    process.exit(2);
}

const root = path.join(import.meta.dirname, "..");
const bundles = path.join(root, "target", "release", "bundle");
const PRODUCT = "ScriptNotepad Next";
const BINARY = "script_notepad_next";

/** The one file of a bundle folder with the extension. */
const bundle = (folder, extension, filter = () => true) => {
    const names = readdirSync(path.join(bundles, folder)).filter(name => name.endsWith(extension) && filter(name));
    assert.equal(names.length, 1, `one ${extension} in ${folder}: ${names}`);
    return path.join(bundles, folder, names[0]);
};

const run = (program, args, options = {}) => {
    console.log(`  > ${program} ${args.join(" ")}`);
    return execFileSync(program, args, { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", ...options });
};

const waitUntil = async (what, check, timeout = 60_000) => {
    const deadline = Date.now() + timeout;
    while (!check()) {
        assert.ok(Date.now() < deadline, `Timeout: ${what}`);
        await sleep(250);
    }
};

/** The files a program needs beside it, in its folder of resources. */
const checkResources = (resources, { importer }) => {
    for (const file of ["csharp-host/ScriptNotepadCSharpHost.dll", "csharp-host/ScriptNotepadCSharpHost.runtimeconfig.json"]) {
        assert.ok(existsSync(path.join(resources, file)), `${file} in ${resources}`);
    }
    const importerPath = path.join(resources, "importer", "scriptnotepad-import.exe");
    assert.equal(existsSync(importerPath), importer, `the importer in ${resources}`);
    if (importer) {
        assert.match(run(importerPath, ["--version"]), /^scriptnotepad-import \d+\.\d+\.\d+/);
    }
};

/**
 * Starts the installed program with an empty data folder and waits until the user interface has opened a session,
 * which needs both the page and the backend. (WebView2's debugging port, which the other tests use, didn't answer on
 * GitHub's Windows machines, so this doesn't need it.)
 */
const checkStarts = async program => {
    const folder = mkdtempSync(path.join(tmpdir(), "scriptnotepad-installed-"));
    console.log(`  starting ${program}`);
    const child = spawn(program, [], { env: { ...process.env, SCRIPTNOTEPAD_DATA_DIR: folder }, stdio: "inherit" });
    let exited = false;
    const ended = new Promise(resolve =>
        child.on("exit", () => {
            exited = true;
            resolve();
        }),
    );
    try {
        await waitUntil("a session in the data folder", () => {
            assert.ok(!exited, "the program ended");
            return existsSync(path.join(folder, "workspace.json"));
        });
        await sleep(2000);
        assert.ok(!exited, "the program ended after it had started");
    } finally {
        // A program started before the last one has ended would only pass its arguments to it and end.
        child.kill();
        await ended;
        await sleep(2000);
    }
};

/** The command of "Edit with ScriptNotepad Next" in the right-click menu of files, or `undefined`. */
const contextMenuCommand = root => {
    try {
        const output = execFileSync("reg", ["query", `${root}\\Software\\Classes\\*\\shell\\ScriptNotepadNext\\command`, "/ve"], {
            stdio: ["ignore", "pipe", "ignore"],
            encoding: "utf8",
        });
        return output.match(/REG_SZ\s+(.*)/)?.[1].trim();
    } catch {
        return undefined;
    }
};

const checkContextMenu = (root, program) =>
    assert.equal(contextMenuCommand(root), `"${program}" "%1"`, `the right-click menu in ${root}`);

const windows = async () => {
    // MSI, for the machine. First, because the NSIS uninstaller leaves the key that tells where it installed, and the
    // MSI would then install into the same folder for the current user (see main.wxs, INSTALLDIR).
    const msi = bundle("msi", ".msi", name => name.includes("en-US"));
    run("msiexec", ["/i", msi, "/qn", "/norestart"]);
    const machine = path.join(process.env.ProgramFiles, PRODUCT);
    const installed = path.join(machine, `${BINARY}.exe`);
    assert.ok(existsSync(installed), `${installed} after the MSI`);
    checkResources(machine, { importer: true });
    checkContextMenu("HKLM", installed);
    await checkStarts(installed);
    run("msiexec", ["/x", msi, "/qn", "/norestart"]);
    assert.ok(!existsSync(installed), `${installed} after removing the MSI`);
    assert.equal(contextMenuCommand("HKLM"), undefined, "the right-click menu after removing the MSI");
    run("msiexec", ["/i", msi, "/qn", "/norestart", "CONTEXTMENU=0"]);
    assert.equal(contextMenuCommand("HKLM"), undefined, "the right-click menu with CONTEXTMENU=0");
    run("msiexec", ["/x", msi, "/qn", "/norestart"]);
    console.log("  MSI passed");

    // NSIS, for the current user.
    const setup = bundle("nsis", "-setup.exe");
    const folder = path.join(process.env.LOCALAPPDATA, PRODUCT);
    run(setup, ["/S"]);
    const program = path.join(folder, `${BINARY}.exe`);
    assert.ok(existsSync(program), `${program} after the NSIS installer`);
    checkResources(folder, { importer: true });
    checkContextMenu("HKCU", program);
    await checkStarts(program);
    // Installing again keeps the choice, unless /CONTEXTMENU says otherwise.
    run(setup, ["/S", "/CONTEXTMENU=0"]);
    assert.equal(contextMenuCommand("HKCU"), undefined, "the right-click menu with /CONTEXTMENU=0");
    run(setup, ["/S"]);
    assert.equal(contextMenuCommand("HKCU"), undefined, "the right-click menu after installing again");
    run(setup, ["/S", "/CONTEXTMENU=1"]);
    checkContextMenu("HKCU", program);
    run(path.join(folder, "uninstall.exe"), ["/S"]);
    // The uninstaller goes on in the background.
    await waitUntil("the NSIS uninstaller", () => !existsSync(program));
    await waitUntil("the right-click menu removed by the NSIS uninstaller", () => contextMenuCommand("HKCU") === undefined);
    console.log("  NSIS passed");
};

const linux = async () => {
    const deb = bundle("deb", ".deb");
    const name = run("dpkg-deb", ["-f", deb, "Package"]).trim();
    run("sudo", ["apt-get", "install", "-y", deb]);
    const files = run("dpkg", ["-L", name]).split("\n");
    const program = files.find(file => file.startsWith("/usr/bin/") && statSync(file).isFile());
    assert.ok(program !== undefined, `a program in /usr/bin: ${files.join(" ")}`);
    const resources = path.dirname(files.find(file => file.endsWith("/csharp-host/ScriptNotepadCSharpHost.dll")) ?? "/");
    checkResources(path.dirname(resources), { importer: false });
    assert.ok(files.some(file => file.endsWith(".desktop")), "a .desktop file");
    await checkStarts(program);
    run("sudo", ["apt-get", "remove", "-y", name]);
    assert.ok(!existsSync(program), `${program} after removing the package`);
    console.log("  deb passed");

    // An AppImage needs FUSE to run, so only its contents are checked.
    const image = bundle("appimage", ".AppImage");
    const extracted = mkdtempSync(path.join(tmpdir(), "scriptnotepad-appimage-"));
    run(image, ["--appimage-extract"], { cwd: extracted });
    const squashfs = path.join(extracted, "squashfs-root");
    assert.ok(existsSync(path.join(squashfs, "usr", "bin", BINARY)), "the program in the AppImage");
    await checkStarts(path.join(squashfs, "AppRun"));
    console.log("  AppImage passed");
    assert.equal(readdirSync(path.join(bundles, "rpm")).filter(file => file.endsWith(".rpm")).length, 1, "one .rpm");
};

const macos = async () => {
    const dmg = bundle("dmg", ".dmg");
    const mount = mkdtempSync(path.join(tmpdir(), "scriptnotepad-dmg-"));
    // The disk image shows the licence (see licenseFile in tauri.conf.json) and waits until it is accepted.
    run("hdiutil", ["attach", dmg, "-nobrowse", "-mountpoint", mount], { input: "Y\n".repeat(50), stdio: ["pipe", "pipe", "inherit"] });
    try {
        const app = path.join(mount, `${PRODUCT}.app`);
        assert.ok(existsSync(app), `${app} in the disk image`);
        const copy = path.join(mkdtempSync(path.join(tmpdir(), "scriptnotepad-app-")), `${PRODUCT}.app`);
        run("cp", ["-R", app, copy]);
        checkResources(path.join(copy, "Contents", "Resources"), { importer: false });
        const program = path.join(copy, "Contents", "MacOS", readdirSync(path.join(copy, "Contents", "MacOS"))[0]);
        await checkStarts(program);
    } finally {
        run("hdiutil", ["detach", mount]);
    }
    console.log("  dmg passed");
};

const tests = { win32: windows, linux, darwin: macos };
await tests[process.platform]();
console.log("The installers passed.");
process.exit(0);
