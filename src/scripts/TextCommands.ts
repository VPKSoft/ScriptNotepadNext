// The commands of the Text menu. Each one changes the selected text, or all of the text, like a script.
// Pure functions, so that Node can test them. They throw a TranslatedError with a message for the user if the text
// doesn't fit the command.

import { TranslatedError } from "../utilities/app/TranslatedError.ts";
import { type Eol, eolText } from "./Text.ts";

export type TextCommand =
    | "sortAscending"
    | "sortDescending"
    | "sortAscendingOrdinal"
    | "sortDescendingOrdinal"
    | "removeDuplicates"
    | "wrapLines"
    | "jsonPretty"
    | "jsonCompact"
    | "xmlPretty"
    | "xmlCompact"
    | "base64Encode"
    | "base64Decode";

export const textCommands: TextCommand[] = [
    "sortAscending",
    "sortDescending",
    "sortAscendingOrdinal",
    "sortDescendingOrdinal",
    "removeDuplicates",
    "wrapLines",
    "jsonPretty",
    "jsonCompact",
    "xmlPretty",
    "xmlCompact",
    "base64Encode",
    "base64Decode",
];

export type CommandOptions = {
    eol: Eol;
    /** The indentation of pretty JSON and XML. */
    indent: string;
    /** The longest line of wrapped text. */
    width: number;
};

/** The lines of a text without their line endings, and whether the text ends with a line ending. */
const linesOf = (text: string) => {
    const lines = text.split(/\r\n|\r|\n/);
    const ended = lines.length > 1 && lines[lines.length - 1] === "";
    if (ended) {
        lines.pop();
    }
    return { lines, ended };
};

const joinLines = (lines: string[], ended: boolean, eol: Eol) =>
    lines.join(eolText[eol]) + (ended && lines.length > 0 ? eolText[eol] : "");

// Numbers in the text are compared as numbers, so "file10" comes after "file9".
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "variant", caseFirst: "upper" });
const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const sortLines = (text: string, eol: Eol, compare: (a: string, b: string) => number, direction: 1 | -1) => {
    const { lines, ended } = linesOf(text);
    lines.sort((a, b) => direction * compare(a, b));
    return joinLines(lines, ended, eol);
};

const removeDuplicates = (text: string, eol: Eol) => {
    const { lines, ended } = linesOf(text);
    return joinLines([...new Set(lines)], ended, eol);
};

/** Wraps long lines at spaces, or in the middle of a word that is longer than a line. Keeps the indentation. */
export const wrapLines = (text: string, eol: Eol, width: number) => {
    if (!Number.isInteger(width) || width < 1) {
        throw new TranslatedError("wrapWidthInvalid", {}, "The width must be a whole number larger than zero");
    }
    const { lines, ended } = linesOf(text);
    const wrapped: string[] = [];
    for (const line of lines) {
        const characters = [...line];
        if (characters.length <= width) {
            wrapped.push(line);
            continue;
        }
        const indent = /^\s*/.exec(line)?.[0] ?? "";
        const indentLength = [...indent].length < width ? [...indent].length : 0;
        let rest = characters.slice(indentLength);
        let first = true;
        while (rest.length > 0) {
            const prefix = first ? characters.slice(0, indentLength).join("") : indent.slice(0, indentLength);
            const room = width - indentLength;
            if (rest.length <= room) {
                wrapped.push(prefix + rest.join(""));
                break;
            }
            // The last space that fits, or the whole room if there is none.
            let cut = rest.lastIndexOf(" ", room);
            const hard = cut <= 0;
            if (hard) {
                cut = room;
            }
            wrapped.push(prefix + rest.slice(0, cut).join("").trimEnd());
            rest = rest.slice(hard ? cut : cut + 1);
            while (rest[0] === " ") {
                rest = rest.slice(1);
            }
            first = false;
        }
    }
    return joinLines(wrapped, ended, eol);
};

/**
 * Formats JSON without parsing the values, so that numbers keep all their digits and strings keep their escapes.
 * `indent` is `undefined` for a single line.
 */
export const formatJson = (text: string, eol: Eol, indent: string | undefined) => {
    try {
        JSON.parse(text);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new TranslatedError("jsonInvalid", { reason }, `The text isn't valid JSON: ${reason}`);
    }
    const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\]:,]|[^\s{}[\]:,"]+/g) ?? [];
    if (indent === undefined) {
        return tokens.join("");
    }
    const newLine = eolText[eol];
    let result = "";
    let depth = 0;
    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        const next = tokens[index + 1];
        if (token === "{" || token === "[") {
            // An empty object or array stays on one line.
            if (next === (token === "{" ? "}" : "]")) {
                result += token + next;
                index++;
                continue;
            }
            depth++;
            result += token + newLine + indent.repeat(depth);
        } else if (token === "}" || token === "]") {
            depth--;
            result += newLine + indent.repeat(depth) + token;
        } else if (token === ",") {
            result += `,${newLine}${indent.repeat(depth)}`;
        } else if (token === ":") {
            result += ": ";
        } else {
            result += token;
        }
    }
    return result;
};

type XmlToken = { kind: "open" | "close" | "empty" | "other" | "text"; text: string; name?: string };

/** Splits XML into tags, comments and other markup, and text. Checks that the elements are closed in order. */
const tokenizeXml = (text: string): XmlToken[] => {
    const tokens: XmlToken[] = [];
    const open: string[] = [];
    let position = 0;
    const fail = (key: string, params: Record<string, string>, message: string): never => {
        const line = text.slice(0, position).split(/\r\n|\r|\n/).length;
        throw new TranslatedError(key, { ...params, line }, `The text isn't valid XML: ${message} on line ${line}`);
    };
    while (position < text.length) {
        if (text[position] !== "<") {
            const end = text.indexOf("<", position);
            const stop = end === -1 ? text.length : end;
            tokens.push({ kind: "text", text: text.slice(position, stop) });
            position = stop;
            continue;
        }
        const markup: [string, string][] = [
            ["<!--", "-->"],
            ["<![CDATA[", "]]>"],
            ["<?", "?>"],
        ];
        const special = markup.find(([start]) => text.startsWith(start, position));
        if (special !== undefined) {
            const end = text.indexOf(special[1], position + special[0].length);
            if (end === -1) {
                fail("xmlNotClosed", { markup: special[0] }, `${special[0]} isn't closed`);
            }
            const stop = end + special[1].length;
            const kind = special[0] === "<![CDATA[" ? "text" : "other";
            tokens.push({ kind, text: text.slice(position, stop) });
            position = stop;
            continue;
        }
        if (text.startsWith("<!", position)) {
            // A document type, which may have declarations in brackets.
            let depth = 0;
            let end = position + 2;
            for (; end < text.length; end++) {
                if (text[end] === "[") {
                    depth++;
                } else if (text[end] === "]") {
                    depth--;
                } else if (text[end] === ">" && depth === 0) {
                    break;
                }
            }
            if (end >= text.length) {
                fail("xmlNotClosed", { markup: "<!" }, "<! isn't closed");
            }
            tokens.push({ kind: "other", text: text.slice(position, end + 1) });
            position = end + 1;
            continue;
        }
        // A tag. A > may be inside a quoted attribute value.
        const tag = /^<\/?[^\s/>"']+(?:\s+[^\s=/>"']+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*\/?>/.exec(text.slice(position));
        if (tag === null) {
            fail("xmlTagInvalid", {}, "a tag isn't valid");
        }
        const value = (tag as RegExpExecArray)[0];
        const name = /^<\/?([^\s/>]+)/.exec(value)?.[1] ?? "";
        if (value.startsWith("</")) {
            if (open.pop() !== name) {
                fail("xmlWrongClose", { name }, `</${name}> doesn't close the element that is open`);
            }
            tokens.push({ kind: "close", text: value, name });
        } else if (value.endsWith("/>")) {
            tokens.push({ kind: "empty", text: value, name });
        } else {
            open.push(name);
            tokens.push({ kind: "open", text: value, name });
        }
        position += value.length;
    }
    if (open.length > 0) {
        const name = open[open.length - 1];
        fail("xmlElementNotClosed", { name }, `<${name}> isn't closed`);
    }
    if (!tokens.some(token => token.kind === "open" || token.kind === "empty")) {
        position = 0;
        fail("xmlNoElements", {}, "it has no elements");
    }
    return tokens;
};

/**
 * Formats XML. `indent` is `undefined` for a single line, which only removes the white space between the tags.
 * Text in an element that has no other elements stays on the line of the element.
 */
export const formatXml = (text: string, eol: Eol, indent: string | undefined) => {
    const tokens = tokenizeXml(text).filter(token => token.kind !== "text" || token.text.trim() !== "");
    if (indent === undefined) {
        return tokens.map(token => token.text).join("");
    }
    const lines: string[] = [];
    let depth = 0;
    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        const pad = indent.repeat(depth);
        // <a>text</a> and <a></a> stay on one line.
        const next = tokens[index + 1];
        const after = tokens[index + 2];
        if (token.kind === "open" && next?.kind === "close") {
            lines.push(pad + token.text + next.text);
            index++;
        } else if (token.kind === "open" && next?.kind === "text" && after?.kind === "close") {
            lines.push(pad + token.text + next.text.trim() + after.text);
            index += 2;
        } else if (token.kind === "open") {
            lines.push(pad + token.text);
            depth++;
        } else if (token.kind === "close") {
            depth--;
            lines.push(indent.repeat(depth) + token.text);
        } else {
            lines.push(pad + token.text.trim());
        }
    }
    return lines.join(eolText[eol]);
};

export const encodeBase64 = (text: string) => {
    let binary = "";
    for (const byte of new TextEncoder().encode(text)) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary);
};

export const decodeBase64 = (text: string) => {
    try {
        const binary = atob(text.replace(/\s+/g, ""));
        const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        throw new TranslatedError("base64Invalid", {}, "The text isn't Base64 of UTF-8 text");
    }
};

export const runTextCommand = (command: TextCommand, text: string, options: CommandOptions): string => {
    const { eol, indent, width } = options;
    switch (command) {
        case "sortAscending":
            return sortLines(text, eol, collator.compare, 1);
        case "sortDescending":
            return sortLines(text, eol, collator.compare, -1);
        case "sortAscendingOrdinal":
            return sortLines(text, eol, ordinal, 1);
        case "sortDescendingOrdinal":
            return sortLines(text, eol, ordinal, -1);
        case "removeDuplicates":
            return removeDuplicates(text, eol);
        case "wrapLines":
            return wrapLines(text, eol, width);
        case "jsonPretty":
            return formatJson(text, eol, indent);
        case "jsonCompact":
            return formatJson(text, eol, undefined);
        case "xmlPretty":
            return formatXml(text, eol, indent);
        case "xmlCompact":
            return formatXml(text, eol, undefined);
        case "base64Encode":
            return encodeBase64(text);
        case "base64Decode":
            return decodeBase64(text);
    }
};
