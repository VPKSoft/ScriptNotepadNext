import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareRelease, releaseNotes } from "../scripts/release.mjs";

test("the notes of a release are its section of CHANGELOG.md", () => {
    const changelog = "# Changes\n\n## Unreleased\n\n## 1.1.0 - 2027-01-02\n\n- New.\n\n## 1.0.0 - 2026-12-20\n\n- Old.\n";
    assert.equal(releaseNotes(changelog, "1.1.0"), "- New.");
    assert.equal(releaseNotes(changelog, "1.0.0"), "- Old.");
    assert.throws(() => releaseNotes(changelog, "1.2.0"), /no "## 1\.2\.0"/);
    assert.throws(() => releaseNotes(changelog, "1.1.00"));
});

test("latest.json names a signed bundle for every system and installer", () => {
    const signed = (name: string) => ({ name, signature: `signature of ${name}\n` });
    const { assets, manifest } = prepareRelease(
        [
            signed("ScriptNotepad Next_1.0.0_x64-setup.exe"),
            signed("ScriptNotepad Next_1.0.0_x64_en-US.msi"),
            signed("ScriptNotepad Next_1.0.0_x64_fi-FI.msi"),
            signed("ScriptNotepad Next_1.0.0_amd64.AppImage"),
            signed("ScriptNotepad Next_1.0.0_amd64.deb"),
            signed("ScriptNotepad Next-1.0.0-1.x86_64.rpm"),
            signed("ScriptNotepad Next.app.tar.gz"),
            { name: "ScriptNotepad Next_1.0.0_aarch64.dmg" },
        ],
        { version: "1.0.0", notes: "- New.", date: "2026-12-20T00:00:00.000Z" }
    );
    const url = (asset: string) => `https://github.com/VPKSoft/ScriptNotepadNext/releases/download/v1.0.0/${asset}`;
    const entry = (asset: string, name: string) => ({ signature: `signature of ${name}`, url: url(asset) });
    const setup = entry("ScriptNotepad.Next_1.0.0_x64-setup.exe", "ScriptNotepad Next_1.0.0_x64-setup.exe");
    const image = entry("ScriptNotepad.Next_1.0.0_amd64.AppImage", "ScriptNotepad Next_1.0.0_amd64.AppImage");
    const app = entry("ScriptNotepad.Next_1.0.0_aarch64.app.tar.gz", "ScriptNotepad Next.app.tar.gz");
    assert.deepEqual(manifest, {
        version: "1.0.0",
        notes: "- New.",
        pub_date: "2026-12-20T00:00:00.000Z",
        platforms: {
            "windows-x86_64": setup,
            "windows-x86_64-nsis": setup,
            "windows-x86_64-msi": entry("ScriptNotepad.Next_1.0.0_x64_en-US.msi", "ScriptNotepad Next_1.0.0_x64_en-US.msi"),
            "linux-x86_64": image,
            "linux-x86_64-appimage": image,
            "linux-x86_64-deb": entry("ScriptNotepad.Next_1.0.0_amd64.deb", "ScriptNotepad Next_1.0.0_amd64.deb"),
            "linux-x86_64-rpm": entry("ScriptNotepad.Next-1.0.0-1.x86_64.rpm", "ScriptNotepad Next-1.0.0-1.x86_64.rpm"),
            "darwin-aarch64": app,
            "darwin-aarch64-app": app,
        },
    });
    // Every file goes to the release, the Finnish MSI and the disk image too.
    assert.equal(assets.length, 8);
    assert.ok(assets.every(({ asset }) => !asset.includes(" ")));
});

test("a bundle without a processor in its name is refused", () => {
    assert.throws(
        () => prepareRelease([{ name: "App.AppImage", signature: "s" }], { version: "1.0.0", notes: "", date: "" }),
        /No processor/
    );
});
