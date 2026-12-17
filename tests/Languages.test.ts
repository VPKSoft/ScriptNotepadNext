import assert from "node:assert/strict";
import { test } from "node:test";
import { languageOf, modelExtension } from "../src/editor/Languages.ts";

const languages = [
    { id: "plaintext", extensions: [".txt"] },
    { id: "twig", extensions: [".twig"] },
    { id: "html", extensions: [".html", ".html.twig"] },
    { id: "r", extensions: [".r"] },
    { id: "dockerfile", extensions: [".dockerfile"], filenames: ["Dockerfile"] },
];

test("the language is found by the name of the file", () => {
    assert.equal(languageOf("C:\\a.html\\b.TWIG", languages), "twig");
    assert.equal(languageOf("/a/b.html.twig", languages), "html");
    assert.equal(languageOf("/a/dockerfile", languages), "dockerfile");
    assert.equal(languageOf("/a.r/notes", languages), "plaintext");
    assert.equal(languageOf("a.bar", languages), "plaintext");
});

test("TypeScript and JavaScript models keep the extensions that change how they are read", () => {
    assert.equal(modelExtension("typescript", "C:\\a\\App.TSX"), ".tsx");
    assert.equal(modelExtension("typescript", "/a/b.mts"), ".mts");
    assert.equal(modelExtension("typescript", "/a/b.txt"), ".ts");
    assert.equal(modelExtension("typescript", undefined), ".ts");
    assert.equal(modelExtension("javascript", "/a/b.jsx"), ".jsx");
    assert.equal(modelExtension("javascript", "/a/b.cjs"), ".cjs");
    assert.equal(modelExtension("javascript", "/a/b.tsx"), ".js");
    assert.equal(modelExtension("html", "/a/b.html"), "");
});
