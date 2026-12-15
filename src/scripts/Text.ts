// Text helpers for scripts. Pure functions, so that Node can test them.

export type Eol = "lf" | "crlf" | "cr";

export const eolText: Record<Eol, string> = { lf: "\n", crlf: "\r\n", cr: "\r" };

/**
 * Splits a text into lines that keep their line endings, as the old program gave them to scripts: joining the
 * lines gives the text back, and a text that ends with a line ending has an empty last line.
 */
export const splitLines = (text: string): string[] => {
    const lines: string[] = [];
    const pattern = /\r\n|\r|\n/g;
    let start = 0;
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
        lines.push(text.slice(start, match.index + match[0].length));
        start = match.index + match[0].length;
    }
    lines.push(text.slice(start));
    return lines;
};

/** The only kind of line ending in a text, or `undefined` if it has none or several kinds. */
export const onlyEol = (text: string): Eol | undefined => {
    const crlf = text.match(/\r\n/g)?.length ?? 0;
    const cr = (text.match(/\r/g)?.length ?? 0) - crlf;
    const lf = (text.match(/\n/g)?.length ?? 0) - crlf;
    const kinds = [crlf > 0, cr > 0, lf > 0].filter(Boolean).length;
    if (kinds !== 1) {
        return undefined;
    }
    return crlf > 0 ? "crlf" : cr > 0 ? "cr" : "lf";
};

/** Gives all line endings of a text the same kind. */
export const withEol = (text: string, eol: Eol) => text.replace(/\r\n|\r|\n/g, eolText[eol]);
