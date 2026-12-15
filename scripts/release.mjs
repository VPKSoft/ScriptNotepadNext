// Prepares a GitHub release from the installers that the release workflow built on each system: copies them to one
// folder with names GitHub keeps as they are, and writes latest.json, which tells the updater of every installed copy
// where the new version is and its signature (https://v2.tauri.app/plugin/updater/#static-json-file), and the notes of
// the release from CHANGELOG.md.
// Usage: node scripts/release.mjs <folder of the downloaded installers> <output folder>

import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const repository = "VPKSoft/ScriptNotepadNext";

/** The changes of `version` in CHANGELOG.md, without its heading. */
export const releaseNotes = (changelog, version) => {
    const lines = changelog.split(/\r?\n/);
    const start = lines.findIndex(line => new RegExp(`^## \\[?${version.replace(/\./g, "\\.")}\\]?(\\s|$)`).test(line));
    if (start < 0) {
        throw new Error(`CHANGELOG.md has no "## ${version}"; run npm run new-version first`);
    }
    const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
    return lines
        .slice(start + 1, end < 0 ? undefined : end)
        .join("\n")
        .trim();
};

/** The update bundles, the systems and installer types the updater knows them by, and their names in a release. */
const kinds = [
    { suffix: "-setup.exe", os: "windows", installer: "nsis", default: true },
    { suffix: "_en-US.msi", os: "windows", installer: "msi" },
    { suffix: ".AppImage", os: "linux", installer: "appimage", default: true },
    { suffix: ".deb", os: "linux", installer: "deb" },
    { suffix: ".rpm", os: "linux", installer: "rpm" },
    { suffix: ".app.tar.gz", os: "darwin", installer: "app", default: true },
];

/** The processor named in a bundle's file name, as the updater names it. */
const architecture = name => {
    if (/[_.-](x64|amd64|x86_64)(?=[_.-]|$)/.test(name)) {
        return "x86_64";
    }
    if (/[_.-](aarch64|arm64)(?=[_.-]|$)/.test(name)) {
        return "aarch64";
    }
    return undefined;
};

/**
 * The files of a release and latest.json.
 * @param {{ name: string, signature?: string }[]} files The installers and other files of the release, by file name.
 *   `signature` is the content of the bundle's .sig file.
 * @param {{ version: string, notes: string, date: string }} release
 * @returns {{ assets: { name: string, asset: string }[], manifest: object }} The name of each file in the release, and
 *   latest.json.
 */
export const prepareRelease = (files, { version, notes, date }) => {
    // GitHub would replace the spaces of file names with dots; this does it beforehand so the addresses are known.
    const assetName = name => name.replaceAll(" ", ".");
    // The .app.tar.gz of macOS has neither version nor processor in its name, so they come from the disk image.
    const macArchitecture = files.map(file => file.name).find(name => name.endsWith(".dmg"));
    const assets = files.map(file => {
        let asset = assetName(file.name);
        if (file.name.endsWith(".app.tar.gz")) {
            asset = `${asset.slice(0, -".app.tar.gz".length)}_${version}_${architecture(macArchitecture ?? "") ?? "aarch64"}.app.tar.gz`;
        }
        return { name: file.name, asset };
    });
    const platforms = {};
    for (const file of files) {
        const kind = kinds.find(item => file.name.endsWith(item.suffix));
        if (kind === undefined || file.signature === undefined) {
            continue;
        }
        const asset = assets.find(item => item.name === file.name).asset;
        const arch = architecture(asset);
        if (arch === undefined) {
            throw new Error(`No processor in the name ${asset}`);
        }
        const entry = {
            signature: file.signature.trim(),
            url: `https://github.com/${repository}/releases/download/v${version}/${encodeURIComponent(asset)}`,
        };
        platforms[`${kind.os}-${arch}-${kind.installer}`] = entry;
        if (kind.default) {
            platforms[`${kind.os}-${arch}`] = entry;
        }
    }
    return { assets, manifest: { version, notes, pub_date: date, platforms } };
};

if (import.meta.main) {
    const [input, output] = process.argv.slice(2);
    if (input === undefined || output === undefined) {
        console.error("Usage: node scripts/release.mjs <folder of the downloaded installers> <output folder>");
        process.exit(2);
    }
    const root = path.join(import.meta.dirname, "..");
    const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
    const notes = releaseNotes(readFileSync(path.join(root, "CHANGELOG.md"), "utf8"), version);
    const paths = readdirSync(input, { recursive: true, encoding: "utf8" })
        .map(name => path.join(input, name))
        .filter(file => /\.(exe|msi|deb|rpm|AppImage|dmg|tar\.gz)$/.test(file));
    const files = paths.map(file => {
        let signature;
        try {
            signature = readFileSync(`${file}.sig`, "utf8");
        } catch {
            signature = undefined;
        }
        return { name: path.basename(file), path: file, signature };
    });
    const names = files.map(file => file.name);
    const repeated = names.find((name, index) => names.indexOf(name) !== index);
    if (repeated !== undefined) {
        throw new Error(`Two files are named ${repeated}`);
    }
    const { assets, manifest } = prepareRelease(files, { version, notes, date: new Date().toISOString() });
    mkdirSync(output, { recursive: true });
    for (const file of files) {
        const { asset } = assets.find(item => item.name === file.name);
        copyFileSync(file.path, path.join(output, asset));
        console.log(`  ${asset}`);
    }
    for (const system of ["windows", "linux", "darwin"]) {
        if (!Object.keys(manifest.platforms).some(key => key.startsWith(`${system}-`))) {
            throw new Error(`No signed update for ${system}`);
        }
    }
    writeFileSync(path.join(output, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(path.join(root, "target", "release-notes.md"), `${notes}\n`);
    console.log(`latest.json: ${Object.keys(manifest.platforms).join(", ")}`);
}
