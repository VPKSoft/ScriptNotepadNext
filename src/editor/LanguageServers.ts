import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { monaco } from "../utilities/app/Monaco";
import {
    type CompletionItem,
    type CompletionList,
    type Diagnostic,
    type DocumentDiagnosticReport,
    type Hover,
    LanguageClient,
    type MarkedString,
    type MarkupContent,
    type Position,
    type Range,
    type ServerCapabilities,
    type SignatureHelp,
    type TextEdit,
} from "./LanguageClient";

/** The languages whose server the backend can look for; see `LANGUAGES` in `crates/language_servers`. */
const LANGUAGES = ["csharp"];
const MARKER_OWNER = "language-server";
const DIAGNOSTICS_DELAY = 500;

type Connection = {
    id: number;
    client: LanguageClient;
    capabilities: ServerCapabilities;
};

type OpenDocument = {
    uri: string;
    language: string;
    connection: Connection;
    listener: monaco.IDisposable;
    diagnosticsTimer?: ReturnType<typeof setTimeout>;
};

type ServerMessage = { id: number; message: string };

// ----- Conversions between the protocol and Monaco -----

const toPosition = (position: monaco.IPosition): Position => ({
    line: position.lineNumber - 1,
    character: position.column - 1,
});

const toRange = (range: monaco.IRange): Range => ({
    start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
    end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
});

const fromRange = (range: Range): monaco.IRange => ({
    startLineNumber: range.start.line + 1,
    startColumn: range.start.character + 1,
    endLineNumber: range.end.line + 1,
    endColumn: range.end.character + 1,
});

const fromEdit = (edit: TextEdit): monaco.editor.ISingleEditOperation => ({
    range: fromRange(edit.range),
    text: edit.newText,
});

const fromMarkup = (content: string | MarkupContent | undefined): string | monaco.IMarkdownString | undefined => {
    if (content === undefined || typeof content === "string") {
        return content;
    }
    return content.kind === "markdown" ? { value: content.value } : content.value;
};

const fromMarked = (content: MarkedString | MarkupContent): monaco.IMarkdownString => {
    if (typeof content === "string") {
        return { value: content };
    }
    if ("kind" in content) {
        return content.kind === "markdown" ? { value: content.value } : { value: escapeMarkdown(content.value) };
    }
    return { value: `\`\`\`${content.language}\n${content.value}\n\`\`\`` };
};

const escapeMarkdown = (text: string) => text.replace(/[\\`*_{}[\]()#+\-.!<>|]/g, "\\$&");

/** By the protocol's `CompletionItemKind`, which starts from 1. */
const COMPLETION_KINDS = (() => {
    const kind = monaco.languages.CompletionItemKind;
    return [
        kind.Text,
        kind.Method,
        kind.Function,
        kind.Constructor,
        kind.Field,
        kind.Variable,
        kind.Class,
        kind.Interface,
        kind.Module,
        kind.Property,
        kind.Unit,
        kind.Value,
        kind.Enum,
        kind.Keyword,
        kind.Snippet,
        kind.Color,
        kind.File,
        kind.Reference,
        kind.Folder,
        kind.EnumMember,
        kind.Constant,
        kind.Struct,
        kind.Event,
        kind.Operator,
        kind.TypeParameter,
    ];
})();

const SEVERITIES = [
    monaco.MarkerSeverity.Error,
    monaco.MarkerSeverity.Warning,
    monaco.MarkerSeverity.Info,
    monaco.MarkerSeverity.Hint,
];

const fromDiagnostic = (diagnostic: Diagnostic): monaco.editor.IMarkerData => {
    const tags = diagnostic.tags?.flatMap(tag =>
        tag === 1 ? [monaco.MarkerTag.Unnecessary] : tag === 2 ? [monaco.MarkerTag.Deprecated] : []
    );
    return {
        ...fromRange(diagnostic.range),
        severity: SEVERITIES[(diagnostic.severity ?? 1) - 1] ?? monaco.MarkerSeverity.Error,
        message: diagnostic.message,
        source: diagnostic.source,
        code: diagnostic.code === undefined ? undefined : String(diagnostic.code),
        tags,
    };
};

/** A completion item that remembers the server's item, for resolving it. */
type Item = monaco.languages.CompletionItem & { original: CompletionItem; connection: Connection };

const fromCompletion = (item: CompletionItem, connection: Connection, defaultRange: monaco.IRange): Item => {
    const edit = item.textEdit;
    const range =
        edit === undefined
            ? defaultRange
            : "range" in edit
              ? fromRange(edit.range)
              : { insert: fromRange(edit.insert), replace: fromRange(edit.replace) };
    return {
        label: item.labelDetails
            ? { label: item.label, detail: item.labelDetails.detail, description: item.labelDetails.description }
            : item.label,
        kind: COMPLETION_KINDS[(item.kind ?? 1) - 1] ?? monaco.languages.CompletionItemKind.Text,
        tags: item.deprecated || item.tags?.includes(1) ? [monaco.languages.CompletionItemTag.Deprecated] : undefined,
        detail: item.detail,
        documentation: fromMarkup(item.documentation),
        sortText: item.sortText,
        filterText: item.filterText,
        preselect: item.preselect,
        insertText: edit?.newText ?? item.insertText ?? item.label,
        insertTextRules:
            item.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
        range,
        commitCharacters: item.commitCharacters,
        additionalTextEdits: item.additionalTextEdits?.map(fromEdit),
        original: item,
        connection,
    };
};

const fromSignatures = (help: SignatureHelp): monaco.languages.SignatureHelp => ({
    signatures: help.signatures.map(signature => ({
        label: signature.label,
        documentation: fromMarkup(signature.documentation),
        parameters: (signature.parameters ?? []).map(parameter => ({
            label: parameter.label,
            documentation: fromMarkup(parameter.documentation),
        })),
        activeParameter: signature.activeParameter,
    })),
    activeSignature: help.activeSignature ?? 0,
    activeParameter: help.activeParameter ?? 0,
});

/** A failed request only means no help for the user; the editor works without it. */
const ignoreFailure = () => undefined;

/**
 * Gives Monaco completions, hovers, signatures and errors from the language servers that the user has installed,
 * e.g. Roslyn's for C#. A server is started when the first model of its language with a file is opened; it only
 * knows the files of the tabs, so a tab without a file gets nothing.
 */
export class LanguageServers {
    private readonly connections = new Map<string, Promise<Connection | undefined>>();
    private readonly byId = new Map<number, Connection>();
    private readonly documents = new Map<monaco.editor.ITextModel, OpenDocument>();
    private readonly disposables: monaco.IDisposable[] = [];
    private readonly unlisten: Promise<() => void>[];
    private readonly registered = new Set<string>();
    private readonly pathOf: (model: monaco.editor.ITextModel) => string | undefined;
    private disposed = false;

    /** `pathOf` gives the file of a model's tab. */
    constructor(pathOf: (model: monaco.editor.ITextModel) => string | undefined) {
        this.pathOf = pathOf;
        this.unlisten = [
            listen<ServerMessage>("language-server-message", ({ payload }) =>
                this.byId.get(payload.id)?.client.receive(payload.message)
            ),
            listen<{ id: number }>("language-server-exit", ({ payload }) => this.exited(payload.id)),
        ];
        const later = () => setTimeout(() => this.update());
        this.disposables.push(
            monaco.editor.onDidCreateModel(later),
            monaco.editor.onDidChangeModelLanguage(later),
            monaco.editor.onWillDisposeModel(model => this.close(model))
        );
    }

    /** Opens and closes the documents of the servers to match the models and the files of their tabs. */
    update() {
        if (this.disposed) {
            return;
        }
        for (const model of monaco.editor.getModels()) {
            const language = model.getLanguageId();
            const path = LANGUAGES.includes(language) ? this.pathOf(model) : undefined;
            const uri = path === undefined ? undefined : monaco.Uri.file(path).toString();
            const open = this.documents.get(model);
            if (open !== undefined && (open.uri !== uri || open.language !== language)) {
                this.close(model);
            }
            if (uri !== undefined && !this.documents.has(model)) {
                void this.open(model, language, uri);
            }
        }
    }

    dispose() {
        this.disposed = true;
        for (const model of [...this.documents.keys()]) {
            this.close(model);
        }
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
        for (const unlisten of this.unlisten) {
            void unlisten.then(stop => stop());
        }
        for (const connection of this.byId.values()) {
            void this.shutdown(connection);
        }
        this.byId.clear();
        this.connections.clear();
    }

    // ----- Documents -----

    private async open(model: monaco.editor.ITextModel, language: string, uri: string) {
        const connection = await this.connect(language);
        // The model may have changed while the server started.
        if (
            connection === undefined ||
            this.disposed ||
            model.isDisposed() ||
            this.documents.has(model) ||
            model.getLanguageId() !== language ||
            monaco.Uri.file(this.pathOf(model) ?? "").toString() !== uri
        ) {
            return;
        }
        const sync = connection.capabilities.textDocumentSync;
        const incremental = (typeof sync === "number" ? sync : sync?.change) === 2;
        const listener = model.onDidChangeContent(event => {
            // Monaco gives the changes from the end of the text to its start, so each one applies as it is.
            const contentChanges = incremental
                ? event.changes.map(change => ({ range: toRange(change.range), text: change.text }))
                : [{ text: model.getValue() }];
            void connection.client.notify("textDocument/didChange", {
                textDocument: { uri, version: model.getVersionId() },
                contentChanges,
            });
            this.scheduleDiagnostics(model);
        });
        this.documents.set(model, { uri, language, connection, listener });
        await connection.client.notify("textDocument/didOpen", {
            textDocument: { uri, languageId: language, version: model.getVersionId(), text: model.getValue() },
        });
        this.scheduleDiagnostics(model);
    }

    private close(model: monaco.editor.ITextModel) {
        const document = this.documents.get(model);
        if (document === undefined) {
            return;
        }
        this.documents.delete(model);
        document.listener.dispose();
        clearTimeout(document.diagnosticsTimer);
        if (!model.isDisposed()) {
            monaco.editor.setModelMarkers(model, MARKER_OWNER, []);
        }
        void document.connection.client.notify("textDocument/didClose", { textDocument: { uri: document.uri } });
    }

    // ----- Servers -----

    private connect(language: string) {
        let connection = this.connections.get(language);
        if (connection === undefined) {
            connection = this.start(language).catch(() => undefined);
            // A server that isn't installed or fails isn't tried again until the program is started again.
            this.connections.set(language, connection);
        }
        return connection;
    }

    private async start(language: string): Promise<Connection | undefined> {
        const id = await invoke<number | null>("language_server_start", { language });
        if (id === null) {
            return undefined;
        }
        const client = new LanguageClient({
            send: message => invoke("language_server_send", { id, message }),
            onNotification: (method, params) => this.notification(method, params),
            onRequest: method => (method === "workspace/diagnostic/refresh" ? this.refreshDiagnostics() : undefined),
        });
        const connection: Connection = { id, client, capabilities: {} };
        this.byId.set(id, connection);
        const result = await client.request<{ capabilities: ServerCapabilities }>("initialize", {
            // The backend gives the server the id of the process, so that it stops with the program.
            processId: null,
            clientInfo: { name: "ScriptNotepad Next" },
            rootUri: null,
            workspaceFolders: null,
            capabilities: {
                textDocument: {
                    synchronization: { didSave: false },
                    completion: {
                        contextSupport: true,
                        completionItem: {
                            snippetSupport: true,
                            insertReplaceSupport: true,
                            labelDetailsSupport: true,
                            deprecatedSupport: true,
                            tagSupport: { valueSet: [1] },
                            documentationFormat: ["markdown", "plaintext"],
                            resolveSupport: { properties: ["documentation", "detail", "additionalTextEdits"] },
                        },
                    },
                    hover: { contentFormat: ["markdown", "plaintext"] },
                    signatureHelp: {
                        contextSupport: true,
                        signatureInformation: {
                            documentationFormat: ["markdown", "plaintext"],
                            parameterInformation: { labelOffsetSupport: true },
                            activeParameterSupport: true,
                        },
                    },
                    publishDiagnostics: { tagSupport: { valueSet: [1, 2] } },
                    diagnostic: { dynamicRegistration: false },
                },
                workspace: { configuration: true, diagnostics: { refreshSupport: true } },
            },
        });
        connection.capabilities = result.capabilities;
        await client.notify("initialized", {});
        this.register(language, result.capabilities);
        return connection;
    }

    private async shutdown(connection: Connection) {
        try {
            await connection.client.request("shutdown", null);
            await connection.client.notify("exit", null);
        } catch {
            // It is stopped anyway.
        }
        connection.client.close();
        await invoke("language_server_stop", { id: connection.id }).catch(() => undefined);
    }

    private exited(id: number) {
        const connection = this.byId.get(id);
        if (connection === undefined) {
            return;
        }
        connection.client.close();
        this.byId.delete(id);
        for (const [model, document] of this.documents) {
            if (document.connection === connection) {
                this.close(model);
            }
        }
    }

    private notification(method: string, params: unknown) {
        if (method === "textDocument/publishDiagnostics") {
            const { uri, diagnostics } = params as { uri: string; diagnostics: Diagnostic[] };
            for (const [model, document] of this.documents) {
                if (document.uri === uri) {
                    monaco.editor.setModelMarkers(model, MARKER_OWNER, diagnostics.map(fromDiagnostic));
                }
            }
        }
    }

    // ----- Diagnostics, which servers like Roslyn's give only when asked -----

    private scheduleDiagnostics(model: monaco.editor.ITextModel) {
        const document = this.documents.get(model);
        if (document?.connection.capabilities.diagnosticProvider === undefined) {
            return;
        }
        clearTimeout(document.diagnosticsTimer);
        document.diagnosticsTimer = setTimeout(() => void this.pullDiagnostics(model), DIAGNOSTICS_DELAY);
    }

    private async pullDiagnostics(model: monaco.editor.ITextModel) {
        const document = this.documents.get(model);
        if (document === undefined) {
            return;
        }
        const version = model.getVersionId();
        const report = await document.connection.client
            .request<DocumentDiagnosticReport>("textDocument/diagnostic", { textDocument: { uri: document.uri } })
            .catch(ignoreFailure);
        if (report?.kind === "full" && this.documents.get(model) === document && model.getVersionId() === version) {
            monaco.editor.setModelMarkers(model, MARKER_OWNER, report.items.map(fromDiagnostic));
        }
    }

    /** The server has, e.g., loaded the project, so the diagnostics may have changed. */
    private refreshDiagnostics() {
        for (const model of this.documents.keys()) {
            this.scheduleDiagnostics(model);
        }
        return null;
    }

    // ----- Monaco's providers -----

    /** Registers the providers of a language once; they ask the server of each model's document. */
    private register(language: string, capabilities: ServerCapabilities) {
        if (this.registered.has(language)) {
            return;
        }
        this.registered.add(language);
        this.disposables.push(
            monaco.languages.registerCompletionItemProvider(language, {
                triggerCharacters: capabilities.completionProvider?.triggerCharacters,
                provideCompletionItems: async (model, position, context, token) => {
                    const document = this.documents.get(model);
                    if (document?.connection.capabilities.completionProvider === undefined) {
                        return undefined;
                    }
                    const result = await document.connection.client
                        .request<CompletionList | CompletionItem[] | null>(
                            "textDocument/completion",
                            {
                                textDocument: { uri: document.uri },
                                position: toPosition(position),
                                context: {
                                    triggerKind: context.triggerKind + 1,
                                    triggerCharacter: context.triggerCharacter,
                                },
                            },
                            token
                        )
                        .catch(ignoreFailure);
                    if (result === undefined || result === null) {
                        return undefined;
                    }
                    const word = model.getWordUntilPosition(position);
                    const defaultRange = {
                        startLineNumber: position.lineNumber,
                        startColumn: word.startColumn,
                        endLineNumber: position.lineNumber,
                        endColumn: position.column,
                    };
                    const items = Array.isArray(result) ? result : result.items;
                    return {
                        suggestions: items.map(item => fromCompletion(item, document.connection, defaultRange)),
                        incomplete: !Array.isArray(result) && result.isIncomplete,
                    };
                },
                resolveCompletionItem: async (item, token) => {
                    const { original, connection } = item as Item;
                    if (!connection.capabilities.completionProvider?.resolveProvider) {
                        return item;
                    }
                    const resolved = await connection.client
                        .request<CompletionItem>("completionItem/resolve", original, token)
                        .catch(ignoreFailure);
                    if (resolved === undefined) {
                        return item;
                    }
                    return {
                        ...item,
                        detail: resolved.detail ?? item.detail,
                        documentation: fromMarkup(resolved.documentation) ?? item.documentation,
                        additionalTextEdits: resolved.additionalTextEdits?.map(fromEdit) ?? item.additionalTextEdits,
                    };
                },
            }),
            monaco.languages.registerHoverProvider(language, {
                provideHover: async (model, position, token) => {
                    const document = this.documents.get(model);
                    if (!document?.connection.capabilities.hoverProvider) {
                        return undefined;
                    }
                    const hover = await document.connection.client
                        .request<Hover | null>(
                            "textDocument/hover",
                            { textDocument: { uri: document.uri }, position: toPosition(position) },
                            token
                        )
                        .catch(ignoreFailure);
                    if (hover === undefined || hover === null) {
                        return undefined;
                    }
                    const contents = Array.isArray(hover.contents) ? hover.contents : [hover.contents];
                    return {
                        contents: contents.map(fromMarked),
                        range: hover.range === undefined ? undefined : fromRange(hover.range),
                    };
                },
            }),
            monaco.languages.registerSignatureHelpProvider(language, {
                signatureHelpTriggerCharacters: capabilities.signatureHelpProvider?.triggerCharacters,
                signatureHelpRetriggerCharacters: capabilities.signatureHelpProvider?.retriggerCharacters,
                provideSignatureHelp: async (model, position, token, context) => {
                    const document = this.documents.get(model);
                    if (document?.connection.capabilities.signatureHelpProvider === undefined) {
                        return undefined;
                    }
                    const help = await document.connection.client
                        .request<SignatureHelp | null>(
                            "textDocument/signatureHelp",
                            {
                                textDocument: { uri: document.uri },
                                position: toPosition(position),
                                context: {
                                    triggerKind: context.triggerKind,
                                    triggerCharacter: context.triggerCharacter,
                                    isRetrigger: context.isRetrigger,
                                },
                            },
                            token
                        )
                        .catch(ignoreFailure);
                    if (help === undefined || help === null || help.signatures.length === 0) {
                        return undefined;
                    }
                    return { value: fromSignatures(help), dispose: () => undefined };
                },
            })
        );
    }
}
