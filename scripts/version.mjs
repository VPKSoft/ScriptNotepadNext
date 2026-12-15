// Shows, checks and changes the version of the program. package.json has it; Cargo.toml, the C# host and
// package-lock.json get a copy, and tauri.conf.json reads it from package.json.
//
//   node scripts/version.mjs                 shows the version and checks that every copy is the same
//   node scripts/version.mjs check [tag]     the same, and that a tag such as v1.2.3 is the version; fails if not
//   node scripts/version.mjs <change> [id]   changes the version: major, minor, patch, premajor, preminor,
//                                            prepatch, prerelease (id: beta by default) or a version like 1.2.3
//
// A change also moves the Unreleased changes of CHANGELOG.md under the new version. It doesn't commit or tag.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { msiVersion, next, parse, releaseChangelog } from "./semver.mjs";

const root = path.join(import.meta.dirname, "..");
const file = name => path.join(root, name);
const read = name => readFileSync(file(name), "utf8");
// Keeps the line endings of the file.
const write = (name, text) => writeFileSync(file(name), text);

const cargoPattern = /(\[workspace\.package\][^[]*?\nversion = ")([^"]*)(")/;
const csprojPattern = /(<Version>)([^<]*)(<\/Version>)/;
const csproj = "csharp-host/ScriptNotepadCSharpHost.csproj";

/** Every copy of the version, by where it is. */
const copies = () => {
    const lock = JSON.parse(read("package-lock.json"));
    const tauri = JSON.parse(read("src-tauri/tauri.conf.json"));
    const msi = tauri.bundle?.windows?.wix?.version;
    return {
        "package.json": JSON.parse(read("package.json")).version,
        "package-lock.json": lock.version,
        "package-lock.json (packages)": lock.packages?.[""]?.version,
        "Cargo.toml": cargoPattern.exec(read("Cargo.toml"))?.[2],
        [csproj]: csprojPattern.exec(read(csproj))?.[2],
        // Tauri reads the version from package.json.
        "src-tauri/tauri.conf.json": tauri.version === "../package.json" ? undefined : tauri.version,
        msi,
    };
};

const check = tag => {
    const found = copies();
    const version = found["package.json"];
    parse(version);
    const problems = [];
    for (const [where, value] of Object.entries(found)) {
        if (where === "msi" || where === "src-tauri/tauri.conf.json") {
            continue;
        }
        if (value !== version) {
            problems.push(`${where} has ${value ?? "no version"}`);
        }
    }
    if (found["src-tauri/tauri.conf.json"] !== undefined) {
        problems.push('src-tauri/tauri.conf.json must have "version": "../package.json"');
    }
    if (found.msi !== msiVersion(version)) {
        problems.push(`the MSI version in src-tauri/tauri.conf.json is ${found.msi} instead of ${msiVersion(version)}`);
    }
    if (tag !== undefined && tag.replace(/^refs\/tags\//, "") !== `v${version}`) {
        problems.push(`the tag ${tag} isn't v${version}`);
    }
    return { version, problems };
};

const change = (wanted, id) => {
    const { version: current, problems } = check();
    if (problems.length > 0) {
        throw new Error(`Fix these first:\n${problems.join("\n")}`);
    }
    const version = next(current, wanted, id);

    // CHANGELOG.md first, because it is the one that can refuse.
    const today = new Date().toISOString().slice(0, 10);
    const changelog = releaseChangelog(read("CHANGELOG.md"), version, today);

    const replaceJson = (name, change) => {
        const text = read(name);
        const json = JSON.parse(text);
        change(json);
        const eol = text.includes("\r\n") ? "\r\n" : "\n";
        const indent = /^\{\r?\n(\s+)/.exec(text)?.[1] ?? "  ";
        write(name, JSON.stringify(json, null, indent).replace(/\n/g, eol) + eol);
    };
    replaceJson("package.json", json => {
        json.version = version;
    });
    replaceJson("package-lock.json", json => {
        json.version = version;
        json.packages[""].version = version;
    });
    replaceJson("src-tauri/tauri.conf.json", json => {
        // The Windows installer needs a version of numbers only.
        const msi = msiVersion(version);
        json.bundle.windows ??= {};
        json.bundle.windows.wix ??= {};
        if (msi === undefined) {
            delete json.bundle.windows.wix.version;
        } else {
            json.bundle.windows.wix.version = msi;
        }
        if (Object.keys(json.bundle.windows.wix).length === 0) {
            delete json.bundle.windows.wix;
        }
        if (Object.keys(json.bundle.windows).length === 0) {
            delete json.bundle.windows;
        }
    });
    write("Cargo.toml", read("Cargo.toml").replace(cargoPattern, `$1${version}$3`));
    write(csproj, read(csproj).replace(csprojPattern, `$1${version}$3`));
    write("CHANGELOG.md", changelog);
    // Cargo.lock has the versions of the crates of the workspace.
    execFileSync("cargo", ["update", "--workspace", "--offline"], { cwd: root, stdio: "ignore" });

    const after = check();
    if (after.problems.length > 0) {
        throw new Error(`The version wasn't changed everywhere:\n${after.problems.join("\n")}`);
    }
    console.log(`${current} → ${version}`);
    console.log("Check CHANGELOG.md, then commit, tag and push:");
    console.log(`  git commit -am "Version ${version}"`);
    console.log(`  git tag -a v${version} -m "Version ${version}"`);
    console.log(`  git push --follow-tags`);
};

try {
    const [command, argument] = process.argv.slice(2);
    if (command === undefined || command === "check") {
        const { version, problems } = check(argument);
        console.log(version);
        if (problems.length > 0) {
            console.error(problems.join("\n"));
            process.exit(1);
        }
    } else {
        change(command, argument);
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
}
