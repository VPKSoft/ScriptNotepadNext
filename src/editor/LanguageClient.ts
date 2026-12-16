/**
 * The JSON-RPC side of the Language Server Protocol: requests and their responses, notifications, and the requests
 * that a server sends to the editor. The Monaco side is in `LanguageServers.ts`; the backend only passes the
 * messages (`src-tauri/src/language_servers.rs`).
 *
 * The types are the parts of the protocol that the editor uses; see
 * https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/.
 */

export type Position = { line: number; character: number };
export type Range = { start: Position; end: Position };
export type TextEdit = { range: Range; newText: string };
export type MarkupContent = { kind: "plaintext" | "markdown"; value: string };
export type MarkedString = string | { language: string; value: string };

export type CompletionItem = {
    label: string;
    labelDetails?: { detail?: string; description?: string };
    kind?: number;
    tags?: number[];
    detail?: string;
    documentation?: string | MarkupContent;
    deprecated?: boolean;
    preselect?: boolean;
    sortText?: string;
    filterText?: string;
    insertText?: string;
    /** 1 is plain text, 2 a snippet. */
    insertTextFormat?: number;
    textEdit?: TextEdit | { newText: string; insert: Range; replace: Range };
    additionalTextEdits?: TextEdit[];
    commitCharacters?: string[];
    data?: unknown;
};
export type CompletionList = { isIncomplete: boolean; items: CompletionItem[] };

export type Hover = { contents: MarkupContent | MarkedString | MarkedString[]; range?: Range };

export type ParameterInformation = { label: string | [number, number]; documentation?: string | MarkupContent };
export type SignatureInformation = {
    label: string;
    documentation?: string | MarkupContent;
    parameters?: ParameterInformation[];
    activeParameter?: number;
};
export type SignatureHelp = {
    signatures: SignatureInformation[];
    activeSignature?: number;
    activeParameter?: number;
};

export type Diagnostic = {
    range: Range;
    /** 1 is an error, 2 a warning, 3 information and 4 a hint. */
    severity?: number;
    code?: number | string;
    source?: string;
    message: string;
    /** 1 is unnecessary code, 2 deprecated. */
    tags?: number[];
};
export type DocumentDiagnosticReport = { kind: "full"; items: Diagnostic[] } | { kind: "unchanged" };

export type ServerCapabilities = {
    /** 0 is none, 1 the full text, 2 incremental changes. */
    textDocumentSync?: number | { change?: number };
    completionProvider?: { triggerCharacters?: string[]; resolveProvider?: boolean };
    hoverProvider?: boolean | object;
    signatureHelpProvider?: { triggerCharacters?: string[]; retriggerCharacters?: string[] };
    diagnosticProvider?: object;
};

/** Monaco's `CancellationToken` fits this. */
export type Cancellation = { onCancellationRequested: (listener: () => void) => unknown };

type Message = {
    id?: number | string | null;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: { code: number; message: string };
};

export type LanguageClientOptions = {
    /** Sends a message, as JSON, to the server. */
    send: (message: string) => Promise<void>;
    /** A notification from the server. */
    onNotification?: (method: string, params: unknown) => void;
    /**
     * A request from the server. Returns its result; `undefined` if the editor doesn't know the request. Requests
     * that the editor can answer without knowing more are answered here.
     */
    onRequest?: (method: string, params: unknown) => unknown;
};

const METHOD_NOT_FOUND = -32601;
const REQUEST_CANCELLED = -32800;

/** A request that the server cancelled, or the editor did; nothing to report. */
export class CancelledError extends Error {}

/** The editor doesn't need these, but a server waits for the answer. */
const defaultAnswers: Readonly<Record<string, (params: unknown) => unknown>> = {
    // `null` means the default value of each setting.
    "workspace/configuration": params => ((params as { items?: unknown[] }).items ?? []).map(() => null),
    "client/registerCapability": () => null,
    "client/unregisterCapability": () => null,
    "window/workDoneProgress/create": () => null,
    "window/showMessageRequest": () => null,
    "workspace/workspaceFolders": () => null,
};

/** One connection to a server. */
export class LanguageClient {
    private nextId = 1;
    private closed = false;
    private readonly pending = new Map<
        number,
        { resolve: (result: unknown) => void; reject: (error: Error) => void }
    >();
    private readonly options: LanguageClientOptions;

    constructor(options: LanguageClientOptions) {
        this.options = options;
    }

    /** Sends a request and waits for its result. */
    request<T>(method: string, params: unknown, token?: Cancellation): Promise<T> {
        if (this.closed) {
            return Promise.reject(new Error("The language server has stopped"));
        }
        const id = this.nextId++;
        const result = new Promise<T>((resolve, reject) => {
            this.pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
        });
        token?.onCancellationRequested(() => {
            if (this.pending.has(id)) {
                void this.notify("$/cancelRequest", { id });
            }
        });
        this.write({ id, method, params }).catch(error => this.settle(id, undefined, error));
        return result;
    }

    notify(method: string, params: unknown): Promise<void> {
        return this.closed ? Promise.resolve() : this.write({ method, params });
    }

    /** Handles a message from the server. */
    receive(text: string) {
        let message: Message;
        try {
            message = JSON.parse(text) as Message;
        } catch {
            return;
        }
        const { id, method } = message;
        if (method !== undefined && id !== undefined && id !== null) {
            void this.answer(id, method, message.params);
        } else if (method !== undefined) {
            this.options.onNotification?.(method, message.params);
        } else if (typeof id === "number") {
            const error = message.error;
            const failure =
                error === undefined
                    ? undefined
                    : error.code === REQUEST_CANCELLED
                      ? new CancelledError(error.message)
                      : new Error(error.message);
            this.settle(id, message.result, failure);
        }
    }

    /** The server has stopped: the requests that wait for it fail. */
    close() {
        this.closed = true;
        for (const id of [...this.pending.keys()]) {
            this.settle(id, undefined, new Error("The language server has stopped"));
        }
    }

    private async answer(id: number | string, method: string, params: unknown) {
        try {
            const result = this.options.onRequest?.(method, params) ?? defaultAnswers[method]?.(params);
            if (result === undefined) {
                await this.write({ id, error: { code: METHOD_NOT_FOUND, message: `Unknown method: ${method}` } });
            } else {
                await this.write({ id, result: await result });
            }
        } catch (error) {
            await this.write({ id, error: { code: -32603, message: String(error) } }).catch(() => undefined);
        }
    }

    private settle(id: number, result: unknown, error: Error | undefined) {
        const waiting = this.pending.get(id);
        this.pending.delete(id);
        if (error === undefined) {
            waiting?.resolve(result);
        } else {
            waiting?.reject(error);
        }
    }

    private write(message: Message) {
        return this.options.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
    }
}
