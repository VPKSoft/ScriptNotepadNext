// Errors the user interface can show in the user's language. Pure, so that Node can test the code that throws them.

/** A message of `messages.json` with its parameters; `message` is the same in English. Rust sends the same shape. */
export type Translatable = { key: string; params?: Record<string, unknown>; message: string };

export class TranslatedError extends Error implements Translatable {
    readonly key: string;
    readonly params: Record<string, unknown>;

    constructor(key: string, params: Record<string, unknown>, message: string) {
        super(message);
        this.key = key;
        this.params = params;
    }
}

export const isTranslatable = (value: unknown): value is Translatable =>
    typeof value === "object" &&
    value !== null &&
    typeof (value as Translatable).key === "string" &&
    typeof (value as Translatable).message === "string";

/** A message of `messages.json` with its parameters and the same in English, e.g. for a script's failure. */
export const translatable = (key: string, params: Record<string, unknown>, message: string): Translatable => ({
    key,
    params,
    message,
});
