import { invoke } from "@tauri-apps/api/core";
import type { Eol } from "./Text.ts";

export type ScriptLanguage = "typescript" | "command";

/** A script in the scripts folder; see `Script` in `crates/scripts`. */
export type Script = {
    path: string;
    name: string;
    language: ScriptLanguage;
    /** For example "Ctrl+Shift+1". */
    shortcut: string | null;
    command: string[] | null;
};

export type ScriptTemplate = "typescript" | "csharp" | "command";

export type ScriptError = { line: number; column: number; message: string };

/** Why a script didn't change the text; see `Failure` in `crates/scripts`. */
export type Failure = {
    kind: "compile" | "runtime" | "timeout" | "cancelled" | "start";
    message: string;
    /** The compile errors. */
    errors: ScriptError[];
    /** The line of the script where a runtime error happened. */
    line: number | null;
    /** The message in `messages.json`, if it has one; `message` is the same in English. */
    key?: string;
    params?: Record<string, unknown>;
};

/** The new texts, one for each text the script got. */
export type RunResult = { kind: "done"; texts: string[] } | { kind: "failed"; failure: Failure };

/** The tab whose text a command script changes. */
export type CommandTab = { file: string | undefined; eol: Eol; languageId: string };

/** The commands of `src-tauri/src/scripts.rs`. */
export const scriptBackend = {
    list: () => invoke<{ folder: string; scripts: Script[] }>("scripts_list"),
    create: (template: ScriptTemplate, name: string) => invoke<string>("script_create", { template, name }),
    /** Runs a command script once for each text. `code` is the text of the script if it is open in a tab. */
    run: (path: string, code: string | undefined, texts: string[], tab: CommandTab) =>
        invoke<RunResult>("command_script_run", { path, code, texts, tab }),
    read: (path: string) => invoke<string>("script_read", { path }),
    cancel: () => invoke<void>("script_cancel"),
    openFolder: () => invoke<void>("scripts_open_folder"),
};
