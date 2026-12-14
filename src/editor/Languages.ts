export type Language = {
    id: string;
    extensions?: string[];
    filenames?: string[];
};

export const PLAIN_TEXT = "plaintext";

/** Finds the language of a file by its name; {@link PLAIN_TEXT} if it isn't known. */
export const languageOf = (path: string, languages: Language[]): string => {
    const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1).toLowerCase();
    const exact = languages.find(language => language.filenames?.some(filename => filename.toLowerCase() === name));
    if (exact !== undefined) {
        return exact.id;
    }
    // The longest extension is the most exact one, e.g. ".html.twig" instead of ".twig".
    let best = { id: PLAIN_TEXT, length: 0 };
    for (const { id, extensions } of languages) {
        for (const extension of extensions ?? []) {
            if (extension.length > best.length && name.endsWith(extension.toLowerCase())) {
                best = { id, length: extension.length };
            }
        }
    }
    return best.id;
};
