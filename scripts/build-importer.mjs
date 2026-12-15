// Builds scriptnotepad-import for the Windows installers into target/importer (see tauri.windows.conf.json). The old
// ScriptNotepad ran only on Windows, so the installers of other systems don't include it, and this does nothing there.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";

if (process.platform === "win32") {
    const root = path.join(import.meta.dirname, "..");
    execFileSync("cargo", ["build", "--release", "-p", "scriptnotepad_import"], { cwd: root, stdio: "inherit" });
    const folder = path.join(root, "target", "importer");
    mkdirSync(folder, { recursive: true });
    copyFileSync(path.join(root, "target", "release", "scriptnotepad-import.exe"), path.join(folder, "scriptnotepad-import.exe"));
}
