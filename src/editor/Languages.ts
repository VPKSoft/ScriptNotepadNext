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

/** The extensions that change how the TypeScript worker reads a file of its languages: JSX and module kinds. */
const WORKER_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
    typescript: [".ts", ".tsx", ".mts", ".cts"],
    javascript: [".js", ".jsx", ".mjs", ".cjs"],
};

/**
 * The extension of a tab's model name. The TypeScript worker tells TypeScript from JavaScript, and JSX from
 * neither, by the extension of the model's name, so the models of those languages get the extension of their file,
 * or the language's own. The other languages get none, so that changing between them keeps the undo history.
 */
export const modelExtension = (language: string, path: string | undefined): string => {
    const extensions = WORKER_EXTENSIONS[language];
    if (extensions === undefined) {
        return "";
    }
    const name = (path ?? "").toLowerCase();
    return extensions.find(extension => name.endsWith(extension)) ?? extensions[0];
};
