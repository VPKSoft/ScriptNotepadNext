import { invoke } from "@tauri-apps/api/core";
import { monaco } from "../../utilities/app/Monaco";

/** One result row of the feasibility test. */
export type Measurement = { name: string; value: number | string; unit: string };

const MB = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Creates C#-like text of about the given size, including characters outside ASCII and the BMP. */
export const createText = (bytes: number): string => {
    const lines: string[] = [];
    let size = 0;
    for (let i = 0; size < bytes; i++) {
        const line = `    public string Value${i} { get; set; } = "Tämä on rivi ${i} 😀"; // comment ${i * 7919}`;
        lines.push(line);
        size += line.length + 6;
    }
    return lines.join("\n");
};

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const percentile95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)];

// requestAnimationFrame stops when the window is hidden; don't let the test hang then.
const nextFrame = () =>
    new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("No frame within 2 s; is the window visible?")), 2000);
        requestAnimationFrame(() => {
            clearTimeout(timer);
            resolve();
        });
    });

const repeat = async (count: number, action: () => Promise<number>) => {
    const values: number[] = [];
    for (let i = 0; i < count; i++) {
        values.push(await action());
    }
    return values;
};

const timed = async (action: () => unknown) => {
    const start = performance.now();
    await action();
    return performance.now() - start;
};

/** Measures how long a typed character blocks the UI thread, including the render of the next frame. */
const measureTyping = async (editor: monaco.editor.IStandaloneCodeEditor) => {
    const model = editor.getModel();
    const line = Math.floor((model?.getLineCount() ?? 1) / 2);
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.revealLineInCenter(line);
    await nextFrame();
    const blocked: number[] = [];
    const frames: number[] = [];
    for (let i = 0; i < 200; i++) {
        const start = performance.now();
        editor.trigger("keyboard", "type", { text: "abcdefgh "[i % 9] });
        blocked.push(performance.now() - start);
        await nextFrame();
        frames.push(performance.now() - start);
    }
    return { blocked, frames };
};

const runSize = async (
    editor: monaco.editor.IStandaloneCodeEditor,
    megabytes: number,
    add: (name: string, value: number | string, unit?: string) => void
) => {
    const label = `${megabytes} MB`;
    const text = createText(megabytes * MB);

    let model!: monaco.editor.ITextModel;
    add(
        `${label}: open in editor`,
        await timed(async () => {
            model = monaco.editor.createModel(text, "csharp");
            editor.setModel(model);
            await nextFrame();
        })
    );

    const typing = await measureTyping(editor);
    add(`${label}: typing, UI thread blocked (median)`, median(typing.blocked));
    add(`${label}: typing, UI thread blocked (95 %)`, percentile95(typing.blocked));
    add(`${label}: typing, to next frame (95 %)`, percentile95(typing.frames));

    const value = model.getValue();
    const bytes = encoder.encode(value);
    add(
        `${label}: getValue + encode (blocks UI)`,
        median(await repeat(5, () => timed(() => encoder.encode(model.getValue()))))
    );
    add(`${label}: send to Rust, raw`, median(await repeat(5, () => timed(() => invoke("bench_receive_raw", bytes)))));
    add(
        `${label}: send to Rust, JSON`,
        median(await repeat(5, () => timed(() => invoke("bench_receive_json", { text: value }))))
    );
    add(
        `${label}: read from Rust, raw + decode`,
        median(await repeat(5, () => timed(async () => decoder.decode(await invoke<ArrayBuffer>("bench_send_raw")))))
    );

    // The text must survive the round trip unchanged.
    await invoke("bench_receive_raw", bytes);
    const returned = decoder.decode(await invoke<ArrayBuffer>("bench_send_raw"));
    add(`${label}: round trip`, returned === value ? "identical" : "DIFFERENT", "");

    add(
        `${label}: atomic write with flush, in Rust`,
        median(await repeat(5, () => invoke<number>("bench_write_atomic")))
    );

    editor.setModel(null);
    model.dispose();
};

/** Monaco registers TypeScript lazily after the first model is created and rejects requests until then. */
const waitForTypeScript = async () => {
    for (let attempt = 0; ; attempt++) {
        try {
            return await monaco.typescript.getTypeScriptWorker();
        } catch (error) {
            if (attempt === 100) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }
};

/** Checks that the TypeScript worker runs, as it is needed for scripts. */
const checkTypeScriptWorker = async () => {
    const model = monaco.editor.createModel(
        "const f = (text: string): string => text.toUpperCase();",
        "typescript",
        monaco.Uri.parse("inmemory://feasibility/script.ts")
    );
    try {
        const getWorker = await waitForTypeScript();
        const worker = await getWorker(model.uri);
        const output = await worker.getEmitOutput(model.uri.toString());
        return output.outputFiles[0]?.text.includes("toUpperCase") ? "ok" : "no output";
    } finally {
        model.dispose();
    }
};

/** Runs a script in a worker that never returns and checks that it can be stopped. */
const checkWorkerTermination = async () => {
    const url = URL.createObjectURL(new Blob(['postMessage("started"); while (true) {}'], { type: "text/javascript" }));
    const worker = new Worker(url);
    try {
        return await new Promise<string>(resolve => {
            const timer = setTimeout(() => resolve("not started"), 3000);
            worker.onerror = () => resolve("blocked");
            worker.onmessage = () => {
                clearTimeout(timer);
                worker.terminate();
                resolve("ok");
            };
        });
    } finally {
        worker.terminate();
        URL.revokeObjectURL(url);
    }
};

export const runMeasurements = async (
    editor: monaco.editor.IStandaloneCodeEditor,
    startupTime: number,
    onProgress: (results: Measurement[]) => void
): Promise<Measurement[]> => {
    const results: Measurement[] = [];
    const add = (name: string, value: number | string, unit = "ms") => {
        results.push({ name, value: typeof value === "number" ? Math.round(value * 100) / 100 : value, unit });
        onProgress([...results]);
    };
    // A failing check is a result too, so it must not hide the others.
    const attempt = async (name: string, action: () => Promise<unknown>) => {
        try {
            await action();
        } catch (error) {
            add(name, `FAILED: ${error instanceof Error ? error.message : String(error)}`, "");
        }
    };

    const previous = editor.getModel();
    add("Web view", navigator.userAgent, "");
    add("Process start to editor created", startupTime);
    add("Page start to editor created", performance.getEntriesByName("editor-created")[0]?.startTime ?? -1);
    await attempt("TypeScript worker", async () => add("TypeScript worker", await checkTypeScriptWorker(), ""));
    await attempt("Stop an endless script", async () =>
        add("Stop an endless script", await checkWorkerTermination(), "")
    );

    await attempt("Mixed line endings", async () => {
        const model = monaco.editor.createModel("a\r\nb\nc\rd", "plaintext");
        add("Mixed line endings after load", JSON.stringify(model.getValue()), "");
        model.dispose();
    });

    for (const megabytes of [1, 10]) {
        await attempt(`${megabytes} MB`, () => runSize(editor, megabytes, add));
    }

    await attempt("100 tabs", async () => {
        const text = createText(100 * 1024);
        const models: monaco.editor.ITextModel[] = [];
        add(
            "100 tabs of 100 KB: create models",
            await timed(() => {
                for (let i = 0; i < 100; i++) {
                    models.push(monaco.editor.createModel(text, "csharp"));
                }
            })
        );
        const switches: number[] = [];
        for (const model of models) {
            switches.push(
                await timed(async () => {
                    editor.setModel(model);
                    await nextFrame();
                })
            );
        }
        add("100 tabs of 100 KB: switch tab (95 %)", percentile95(switches));
        editor.setModel(null);
        for (const model of models) {
            model.dispose();
        }
    });

    editor.setModel(previous);
    return results;
};
