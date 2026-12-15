import { invoke } from "@tauri-apps/api/core";

export type ScriptLanguage = "csharp" | "typescript" | "command";

/** A script in the scripts folder; see `Script` in `crates/scripts`. */
export type Script = {
    path: string;
    name: string;
    language: ScriptLanguage;
    /** For example "Ctrl+Shift+1". */
    shortcut: string | null;
    command: string[] | null;
};

export type ScriptTemplate = "csharpText" | "csharpLines" | "typescript" | "command";

export type ScriptError = { line: number; column: number; message: string };

/** Why a script didn't change the text; see `Failure` in `crates/scripts`. */
export type Failure = {
    kind: "compile" | "entry" | "runtime" | "timeout" | "cancelled" | "start" | "noRuntime";
    message: string;
    /** The compile errors. */
    errors: ScriptError[];
    /** The line of the script where a runtime error happened. */
    line: number | null;
    /** The message in `messages.json`, if it has one; `message` is the same in English. */
    key?: string;
    params?: Record<string, unknown>;
};

export type RunResult = { kind: "done"; text: string } | { kind: "failed"; failure: Failure };

/** The commands of `src-tauri/src/scripts.rs`. */
export const scriptBackend = {
    list: () => invoke<{ folder: string; scripts: Script[] }>("scripts_list"),
    create: (template: ScriptTemplate, name: string) => invoke<string>("script_create", { template, name }),
    /** Runs a C# or command script. `code` is the text of the script if it is open in a tab. */
    run: (path: string, code: string | undefined, text: string, file: string | undefined) =>
        invoke<RunResult>("script_run", { path, code, text, file }),
    read: (path: string) => invoke<string>("script_read", { path }),
    cancel: () => invoke<void>("script_cancel"),
    openFolder: () => invoke<void>("scripts_open_folder"),
};
