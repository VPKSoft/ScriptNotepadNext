// Runs TypeScript and JavaScript scripts in a web worker, which can't use files and is stopped when it takes too long.

import { monaco } from "../utilities/app/Monaco";
import { translatable } from "../utilities/app/TranslatedError";
import type { Failure, RunResult } from "./ScriptBackend";
import { originalLine, stackPosition } from "./SourceMap.ts";

/** What a TypeScript script gets. The same declaration is given to the editor for the scripts. */
export type ScriptInput = {
    text: string;
    eol: "\n" | "\r\n" | "\r";
    selected: boolean;
    fileName: string | undefined;
    languageId: string;
};

const declarations = `/** What a script gets: one selection, or all of the text of the tab. */
declare type ScriptInput = {
    /** The text, with "\\n" as the line ending. */
    text: string;
    /** The line ending of the tab, for a script that needs to write it into the text. */
    eol: "\\n" | "\\r\\n" | "\\r";
    /** Whether the text is a selection. With several selections, the script runs once for each. */
    selected: boolean;
    /** The path of the tab's file, if it has one. */
    fileName: string | undefined;
    /** The language of the tab, for example "typescript" or "plaintext". */
    languageId: string;
};
`;

let configured = false;
const WORKER_WAIT = 10_000;

/** Gives the editor the declarations for scripts and makes the TypeScript worker emit modules that can be run. */
const configure = () => {
    if (configured) {
        return;
    }
    configured = true;
    for (const defaults of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
        defaults.addExtraLib(declarations, "file:///scriptnotepad/script-input.d.ts");
        defaults.setCompilerOptions({
            ...defaults.getCompilerOptions(),
            module: monaco.typescript.ModuleKind.CommonJS,
            target: monaco.typescript.ScriptTarget.ES2020,
            // The worker treats a model without a file extension as JavaScript when allowJs is set, so it must stay
            // off for TypeScript, or type annotations are reported as errors (8010).
            allowJs: defaults === monaco.typescript.javascriptDefaults,
            // Every tab is a module of its own (ModuleDetectionKind.Force), or the tabs would share one global scope:
            // a name declared in two tabs would be an error, and the completions would offer the other tabs' names.
            moduleDetection: 3,
            // .tsx and .jsx files are checked with JSX, which is kept as it is.
            jsx: monaco.typescript.JsxEmit.Preserve,
            // The lines of runtime errors.
            sourceMap: true,
        });
    }
};

// Run as soon as the module is loaded, so that the declarations are there when a script is opened.
configure();

let compiled = 0;

/** The TypeScript worker. Monaco sets it up after the first model of the language has been created. */
const languageWorker = async (javascript: boolean) => {
    const deadline = Date.now() + WORKER_WAIT;
    for (;;) {
        try {
            return await (javascript
                ? monaco.typescript.getJavaScriptWorker()
                : monaco.typescript.getTypeScriptWorker());
        } catch (error) {
            if (Date.now() > deadline || !String(error).includes("not registered")) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }
};

type Compiled = { code: string; mappings: string | undefined };

/** Compiles a script to JavaScript, or returns its syntax errors. Type errors are shown in the editor only. */
const compile = async (code: string, javascript: boolean): Promise<Compiled | Failure> => {
    configure();
    compiled += 1;
    const uri = monaco.Uri.file(`/scriptnotepad/run-${compiled}.${javascript ? "js" : "ts"}`);
    const model = monaco.editor.createModel(code, javascript ? "javascript" : "typescript", uri);
    try {
        const getWorker = await languageWorker(javascript);
        const worker = await getWorker(uri);
        const diagnostics = await worker.getSyntacticDiagnostics(uri.toString());
        if (diagnostics.length > 0) {
            const errors = diagnostics.map(diagnostic => {
                const { lineNumber, column } = model.getPositionAt(diagnostic.start ?? 0);
                const text = diagnostic.messageText;
                const message = typeof text === "string" ? text : text.messageText;
                return { line: lineNumber, column, message };
            });
            return { kind: "compile", message: errors[0].message, errors, line: null };
        }
        const output = await worker.getEmitOutput(uri.toString());
        const file = output.outputFiles.find(file => file.name.endsWith(".js"));
        if (file === undefined) {
            const failure = translatable("scriptNotCompiled", {}, "The script couldn't be compiled");
            return { kind: "compile", errors: [], line: null, ...failure };
        }
        const map = output.outputFiles.find(file => file.name.endsWith(".js.map"));
        let mappings: string | undefined;
        try {
            mappings = map === undefined ? undefined : (JSON.parse(map.text) as { mappings?: string }).mappings;
        } catch {
            mappings = undefined;
        }
        // The comment would point to a file that doesn't exist.
        return { code: file.text.replace(/\n\/\/# sourceMappingURL=.*$/, ""), mappings };
    } finally {
        model.dispose();
    }
};

const workerStart = `"use strict";
(() => {
    // Scripts change text; they don't need the network. The security policy forbids it too.
    const names = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "importScripts",
        "indexedDB", "caches", "BroadcastChannel", "Worker", "SharedWorker", "navigator"];
    for (const name of names) {
        for (let object = self; object !== null; object = Object.getPrototypeOf(object)) {
            try {
                if (Object.prototype.hasOwnProperty.call(object, name)) {
                    delete object[name];
                }
            } catch {}
        }
        try {
            Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false });
        } catch {}
    }
})();
const __module = { exports: {} };
let __failure;
try {
    (function (module, exports, require) {
`;

/** The number of lines before the script in the worker's code. */
const SCRIPT_OFFSET = workerStart.split("\n").length - 1;

/** The source of the worker. The script is part of it, because the security policy doesn't allow `eval`. */
const workerSource = (script: string) => `${workerStart}${script}
    })(__module, __module.exports, name => {
        throw new Error("Scripts can't import modules: " + name);
    });
} catch (error) {
    __failure = error;
}
self.onmessage = async ({ data }) => {
    try {
        if (__failure !== undefined) {
            throw __failure;
        }
        const exported = __module.exports;
        const run = typeof exported === "function" ? exported : (exported.default ?? exported.run);
        if (typeof run !== "function") {
            throw new Error("The script must export a function: export default function run(input: ScriptInput): string");
        }
        const texts = [];
        for (const input of data) {
            let result = await run(input);
            if (Array.isArray(result) && result.every(line => typeof line === "string")) {
                result = result.join("\\n");
            }
            if (typeof result !== "string") {
                const type = result === null ? "null" : Array.isArray(result) ? "array" : typeof result;
                throw new Error("The script must return a string or an array of strings, not " + type);
            }
            texts.push(result);
        }
        postMessage({ ok: true, texts });
    } catch (error) {
        const message = error instanceof Error ? error.name + ": " + error.message : String(error);
        postMessage({ ok: false, message, stack: error instanceof Error ? error.stack : undefined });
    }
};
`;

/** The script that is running, so that it can be stopped. */
let stopRunning: (() => void) | undefined;

/** Stops the TypeScript script that is running, if any. */
export const cancelTypeScript = () => stopRunning?.();

/** The line of the script where an error happened, from the stack of the error in the worker. */
const scriptLine = (stack: string | undefined, compiled: Compiled) => {
    const position = stackPosition(stack);
    if (position === undefined || position.line <= SCRIPT_OFFSET) {
        return null;
    }
    const line = position.line - SCRIPT_OFFSET;
    if (compiled.mappings === undefined) {
        return line;
    }
    return originalLine(compiled.mappings, line, position.column) ?? null;
};

/** Runs a TypeScript or JavaScript script once for each input, all within the time limit. */
export const runTypeScript = async (
    code: string,
    javascript: boolean,
    inputs: ScriptInput[],
    timeout: number
): Promise<RunResult> => {
    const compiled = await compile(code, javascript);
    if ("kind" in compiled) {
        return { kind: "failed", failure: compiled };
    }
    cancelTypeScript();
    const url = URL.createObjectURL(new Blob([workerSource(compiled.code)], { type: "text/javascript" }));
    const worker = new Worker(url, { name: "script" });
    const failed = (
        kind: Failure["kind"],
        message: string,
        key?: string,
        params?: Record<string, unknown>,
        line: number | null = null
    ): RunResult => ({
        kind: "failed",
        failure: { kind, message, errors: [], line, key, params },
    });
    return await new Promise<RunResult>(resolve => {
        const finish = (result: RunResult) => {
            clearTimeout(timer);
            worker.terminate();
            URL.revokeObjectURL(url);
            stopRunning = undefined;
            resolve(result);
        };
        const seconds = Math.round(timeout / 1000);
        const timer = setTimeout(
            () =>
                finish(
                    failed(
                        "timeout",
                        `The script didn't finish in ${seconds} seconds, so it was stopped`,
                        "scriptTimeout",
                        {
                            seconds,
                        }
                    )
                ),
            timeout
        );
        stopRunning = () => finish(failed("cancelled", "The script was stopped", "scriptStopped"));
        worker.onmessage = ({
            data,
        }: MessageEvent<{ ok: boolean; texts?: string[]; message?: string; stack?: string }>) =>
            finish(
                data.ok
                    ? { kind: "done", texts: data.texts ?? [] }
                    : failed("runtime", data.message ?? "", undefined, undefined, scriptLine(data.stack, compiled))
            );
        worker.onerror = event => {
            event.preventDefault();
            const line =
                event.lineno > SCRIPT_OFFSET ? scriptLine(`blob:x:${event.lineno}:${event.colno}`, compiled) : null;
            finish(
                event.message
                    ? failed("runtime", event.message, undefined, undefined, line)
                    : failed("runtime", "The script failed", "scriptFailedPlain", undefined, line)
            );
        };
        worker.postMessage(inputs);
    });
};
