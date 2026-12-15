import assert from "node:assert/strict";
import { test } from "node:test";
import { languageOf } from "../src/editor/Languages.ts";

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
