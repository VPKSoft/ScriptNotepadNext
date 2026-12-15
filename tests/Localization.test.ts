// Keeps the languages complete. TypeScript checks the names given to translate(); this checks the rest: that every
// language has the same texts with the same {{parameters}}, and that the messages Rust and the scripts send by name
// exist.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.join(import.meta.dirname, "..");
const localization = path.join(root, "src", "localization");
const languages = readdirSync(localization, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[a-z]{2}$/.test(entry.name))
    .map(entry => entry.name);
const files = ["ui.json", "messages.json", "settings.json"];

const read = (language: string, file: string): Record<string, string> =>
    JSON.parse(readFileSync(path.join(localization, language, file), "utf8"));

const parameters = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(match => match[1]).sort();

/** Every file below a folder with one of the extensions. */
const sources = (folder: string, extensions: string[]): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) {
            return ["node_modules", "target", "tests", "localization"].includes(entry.name) ? [] : sources(full, extensions);
        }
        return extensions.some(extension => entry.name.endsWith(extension)) ? [full] : [];
    });

/** The names of the messages the code sends to the user interface by name. */
const sentNames = () => {
    const patterns = [
        // Rust: Failure::translated and CommandError::translated.
        /translated\(\s*"(\w+)"/g,
        // TypeScript: TranslatedError, the XML errors of the Text commands, and the failures of TypeScript scripts.
        /new TranslatedError\(\s*"(\w+)"/g,
        /\bfail\(\s*"(\w+)"/g,
        /failed\([^)]*?,\s*"(\w+)"\s*[,)]/g,
        /translatable\(\s*"(\w+)"/g,
    ];
    const names = new Map<string, string>();
    const files = [
        ...sources(path.join(root, "src"), [".ts", ".tsx"]),
        ...sources(path.join(root, "src-tauri", "src"), [".rs"]),
        ...sources(path.join(root, "crates"), [".rs"]),
    ];
    for (const file of files) {
        const text = readFileSync(file, "utf8");
        for (const pattern of patterns) {
            for (const match of text.matchAll(pattern)) {
                names.set(match[1], path.relative(root, file));
            }
        }
    }
    return names;
};

test("every language has the same texts with the same parameters", () => {
    assert.deepEqual(languages.sort(), ["en", "fi"]);
    for (const file of files) {
        const english = read("en", file);
        for (const language of languages) {
            const texts = read(language, file);
            assert.deepEqual(Object.keys(texts).sort(), Object.keys(english).sort(), `${language}/${file}: the names`);
            for (const [name, text] of Object.entries(texts)) {
                assert.ok(text.trim().length > 0, `${language}/${file}: ${name} is empty`);
                assert.deepEqual(parameters(text), parameters(english[name]), `${language}/${file}: ${name}`);
            }
        }
    }
});

test("the messages sent by name exist", () => {
    const names = sentNames();
    // The test would pass without finding anything if the patterns were wrong.
    const expected = ["fileTooLargeToOpen", "programNotFound", "xmlWrongClose", "base64Invalid"];
    for (const name of [...expected, "scriptStopped", "scriptNotCompiled"]) {
        assert.ok(names.has(name), `${name} wasn't found in the code`);
    }
    for (const language of languages) {
        const messages = { ...read(language, "messages.json"), ...read(language, "ui.json") };
        for (const [name, file] of names) {
            assert.ok(name in messages, `${file} sends ${name}, which ${language}/messages.json doesn't have`);
        }
    }
});
