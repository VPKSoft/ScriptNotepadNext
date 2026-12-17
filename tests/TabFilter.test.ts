import assert from "node:assert/strict";
import { test } from "node:test";
import { filterTabs } from "../src/editor/TabFilter.ts";

const tabs = [
    { title: "notes.txt", path: "C:\\work\\notes.txt" },
    { title: "Readme.md", path: "C:\\work\\project\\Readme.md" },
    { title: "New tab 1", path: null },
    { title: "my notes", path: null },
    { title: "main.rs", path: "C:\\work\\project\\src\\main.rs" },
];
const titles = (text: string) => filterTabs(tabs, text).map(tab => tab.title);

test("an empty text gives all the tabs in their order", () => {
    assert.deepEqual(titles("  "), tabs.map(tab => tab.title));
});

test("the case of the letters doesn't matter", () => {
    assert.deepEqual(titles("README"), ["Readme.md"]);
});

test("titles that start with the text come first, then other titles, then files", () => {
    assert.deepEqual(titles("notes"), ["notes.txt", "my notes"]);
    assert.deepEqual(titles("project"), ["Readme.md", "main.rs"]);
    assert.deepEqual(titles("m"), ["my notes", "main.rs", "Readme.md"]);
});

test("every word must be found in the title or the file", () => {
    assert.deepEqual(titles("project main"), ["main.rs"]);
    assert.deepEqual(titles("notes work"), ["notes.txt"]);
    assert.deepEqual(titles("nothing"), []);
});
