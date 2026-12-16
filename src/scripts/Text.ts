// Text helpers for scripts. Pure functions, so that Node can test them.

export type Eol = "lf" | "crlf" | "cr";

export const eolText: Record<Eol, "\n" | "\r\n" | "\r"> = { lf: "\n", crlf: "\r\n", cr: "\r" };

/** Gives all line endings of a text the same kind. */
export const withEol = (text: string, eol: Eol) => text.replace(/\r\n|\r|\n/g, eolText[eol]);
