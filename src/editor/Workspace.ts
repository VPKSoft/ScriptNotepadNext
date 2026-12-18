import { type Eol, withEol } from "../scripts/Text.ts";
import { monaco } from "../utilities/app/Monaco";
import { AutoSaver } from "./AutoSaver";
import {
    backend,
    type Format,
    type Recovery,
    type SaveOptions,
    type SessionInfo,
    type SessionView,
    type TabInfo,
} from "./Backend";
import { languageOf, modelExtension, PLAIN_TEXT } from "./Languages";
import { searchBackend, type TabReplacement } from "./SearchBackend";

const SAVE_DELAY = 500;
/** Getting the text of a large document blocks the user interface, so do it less often. */
const LARGE_SAVE_DELAY = 3000;
const LARGE_LENGTH = 10_000_000;
const MAX_SAVE_WAIT = 4000;
const RETRY_DELAY = 5000;
/** A larger file isn't loaded again without asking when another program changes it, e.g. a growing log. */
const MAX_AUTOMATIC_RELOAD = 10_000_000;
const REMEMBERED_REVISIONS = 100;

/** The text that a script changes: each selection, or all of the text, with `\n` as the line ending. */
export type ScriptTarget = {
    id: string;
    /** One for each selection, or one for all of the text. */
    parts: { range: monaco.IRange; text: string }[];
    /** Whether the parts are selections; otherwise the only part is all of the text. */
    selected: boolean;
    eol: Eol;
    version: number;
    path: string | undefined;
    languageId: string;
};

const MARKER_OWNER = "script";

/** Makes the names of the models unique, also when a tab gets a new model. */
let modelCount = 0;
const modelUri = (id: string, extension: string) =>
    monaco.Uri.from({ scheme: "inmemory", path: `/tab/${id}/${++modelCount}${extension}` });

/** Whether two paths are the same file. Windows and macOS mostly ignore the case. */
const samePath = (a: string, b: string) => a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();

type LoadedTab = {
    model: monaco.editor.ITextModel;
    saver: AutoSaver;
    /** The version of the model when it was loaded. */
    firstVersion: number;
    /** The version of the model that is the same as the file; `undefined` if no version is known to be. */
    fileVersion: number | undefined;
    /** The version of the model in the latest saved revisions. */
    versions: Map<number, number>;
    dispose: () => void;
};

/** Another program has changed or deleted the file of a tab. */
export type Conflict = "changed" | "deleted";

/** The state for the user interface. */
export type WorkspaceState = {
    session: SessionView;
    sessions: SessionInfo[];
    /** By the id of the tab. */
    conflicts: ReadonlyMap<string, Conflict>;
};

export type Question =
    | { kind: "large" | "binary" | "changed" | "lossy" | "discard"; title: string }
    | { kind: "unmappable"; title: string; characters: string; encoding: string };

export type WorkspaceOptions = {
    defaultSessionName: () => string;
    newTabTitle: (number: number) => string;
    onChange: (state: WorkspaceState) => void;
    onError: (error: unknown) => void;
    onRecovery: (recovery: Recovery) => void;
    onMixedEol: (tab: TabInfo) => void;
    confirm: (question: Question) => Promise<boolean>;
    /** Asks where to save a tab. */
    choosePath: (tab: TabInfo) => Promise<string | null>;
};

/**
 * Connects the tabs of a session to the editor. Monaco owns the text of the loaded tabs, and the changes are
 * saved to the backend after a pause. A tab is loaded when it is activated for the first time.
 *
 * The operations on tabs and sessions run one after another, so they never see each other half done.
 */
export class Workspace {
    private session: SessionView | undefined;
    private sessions: SessionInfo[] = [];
    private epoch = 0;
    /** Shared by all tabs, so that it also grows when a tab is closed and opened again. */
    private revision = 0;
    private shown: string | undefined;
    private saveFailed = false;
    private checking = false;
    private disposed = false;
    private queue: Promise<unknown> = Promise.resolve();
    private readonly loaded = new Map<string, LoadedTab>();
    private readonly savedViewStates = new Map<string, string>();
    private readonly conflicts = new Map<string, Conflict>();
    /** The tabs whose file has been deleted, and the user wants to keep the tab. */
    private readonly keptDeleted = new Set<string>();
    private readonly editor: monaco.editor.IStandaloneCodeEditor;
    private readonly options: WorkspaceOptions;

    constructor(editor: monaco.editor.IStandaloneCodeEditor, options: WorkspaceOptions) {
        this.editor = editor;
        this.options = options;
    }

    open() {
        return this.enqueue(async () => {
            const { epoch, session, recovery } = await backend.openSession(this.options.defaultSessionName());
            this.epoch = epoch;
            this.report(recovery);
            await this.start(session);
        });
    }

    // ----- Tabs -----

    addTab() {
        return this.enqueue(async () => {
            await this.saveViewState();
            this.update(await backend.addTab(this.unusedTitle()));
            await this.show();
        });
    }

    activateTab(id: string) {
        return this.enqueue(async () => {
            // The tab may have been closed by an earlier operation.
            if (id !== this.session?.active && this.find(id) !== undefined) {
                await this.activate(id);
            }
        });
    }

    /** Activates the next tab, or the previous one if the step is -1. */
    activateNeighbor(step: 1 | -1) {
        return this.enqueue(async () => {
            const tabs = this.session?.tabs ?? [];
            const index = tabs.findIndex(tab => tab.id === this.session?.active);
            const next = tabs[(index + step + tabs.length) % tabs.length];
            if (next !== undefined && tabs.length > 1) {
                await this.activate(next.id);
            }
        });
    }

    /** @param id The tab to close, or the active one if not given. */
    closeTab(id?: string) {
        return this.enqueue(async () => {
            // The active tab is known only after the operations started earlier have ended.
            const tab = this.find(id ?? this.session?.active);
            if (tab !== undefined) {
                await this.close(tab.id);
            }
        });
    }

    closeOtherTabs(id: string) {
        return this.enqueue(async () => {
            for (const tab of this.session?.tabs ?? []) {
                if (tab.id !== id) {
                    await this.close(tab.id);
                }
            }
        });
    }

    /** Opens the tab closed last again. */
    reopenTab() {
        return this.enqueue(async () => {
            const closed = this.session?.closed[0];
            if (closed !== undefined) {
                await this.saveViewState();
                this.update(await backend.reopenTab(closed.id));
                await this.show();
            }
        });
    }

    renameTab(id: string, title: string) {
        return this.change(() => backend.renameTab(id, title));
    }

    moveTab(id: string, step: 1 | -1) {
        return this.change(() => {
            const index = this.session?.tabs.findIndex(tab => tab.id === id) ?? 0;
            return backend.moveTab(id, Math.max(0, index + step));
        });
    }

    /** Moves the tab to the given place, e.g. after it was dragged. */
    moveTabTo(id: string, index: number) {
        return this.change(() => backend.moveTab(id, Math.max(0, index)));
    }

    /** Changes the language of the active tab. */
    setLanguage(language: string) {
        return this.change(async tab => {
            const session = await backend.setLanguage(tab.id, language);
            await this.changeLanguage(tab.id, language, tab.path ?? undefined);
            return session;
        });
    }

    /** Changes how the active tab is saved the next time. */
    setFormat(change: Partial<Format>) {
        return this.change(tab => this.changeFormat(tab, change));
    }

    // ----- Files -----

    openFiles(paths: string[]) {
        for (const path of paths) {
            // Each one is an operation of its own, so that a failure doesn't stop the others.
            void this.enqueue(() => this.openFile(path));
        }
    }

    /** Opens the files given on the command line. */
    async openPendingFiles() {
        try {
            this.openFiles(await backend.takePendingFiles());
        } catch (error) {
            this.options.onError(error);
        }
    }

    /** Saves the active tab into its file. Asks for the file if there isn't one. */
    saveFile() {
        return this.enqueue(async () => {
            const tab = this.find(this.session?.active);
            if (tab !== undefined) {
                await this.writeFile(tab);
            }
        });
    }

    saveFileAs() {
        return this.enqueue(async () => {
            const tab = this.find(this.session?.active);
            const path = tab && (await this.options.choosePath(tab));
            if (tab !== undefined && typeof path === "string") {
                await this.writeFile(tab, { path });
            }
        });
    }

    /** Saves all tabs that differ from their files. */
    saveAllFiles() {
        return this.enqueue(async () => {
            for (const { id } of this.session?.tabs ?? []) {
                const tab = this.find(id);
                if (tab !== undefined && tab.path !== null && this.isModified(tab)) {
                    await this.writeFile(tab);
                }
            }
        });
    }

    /** Replaces the contents of a tab, by default the active one, with those of its file. */
    reloadFile(id?: string, encoding?: string) {
        return this.enqueue(async () => {
            const tab = this.find(id ?? this.session?.active);
            if (tab === undefined || tab.path === null) {
                return;
            }
            // When the file has changed, the user has already chosen between the two versions.
            const asked = this.conflicts.get(tab.id) === "changed";
            if (!asked && this.isModified(tab)) {
                if (!(await this.confirm({ kind: "discard", title: tab.title }))) {
                    return;
                }
            }
            if (await this.reload(tab, encoding)) {
                this.options.onMixedEol(tab);
            }
            this.editor.focus();
        });
    }

    /** Keeps the contents of a tab although its file has changed. */
    keepContents(id: string) {
        return this.enqueue(async () => {
            const session = await backend.keepFile(id);
            this.markModified(id);
            if (this.conflicts.get(id) === "deleted") {
                this.keptDeleted.add(id);
            }
            this.conflicts.delete(id);
            this.update(session);
            this.editor.focus();
        });
    }

    /** Finds out whether other programs have changed the files, and loads the changes if nothing is lost by that. */
    async checkFiles() {
        if (this.checking || this.disposed) {
            return;
        }
        this.checking = true;
        try {
            // This doesn't go through the queue, so that a slow disk doesn't delay anything. The result may
            // therefore be out of date, and it is only used to find out whether there is something to do.
            const changes = await backend.checkFiles();
            if (changes.length > 0 || this.conflicts.size > 0 || this.keptDeleted.size > 0) {
                await this.enqueue(() => this.handleFileChanges());
            }
        } catch {
            // Not worth a message, because the next check comes soon.
        } finally {
            this.checking = false;
        }
    }

    clearRecent() {
        return this.change(() => backend.clearRecent());
    }

    // ----- Sessions -----

    switchSession(id: string) {
        return this.enqueue(() => this.changeSession(() => this.openSession(id)));
    }

    createSession(name: string) {
        return this.enqueue(() => this.changeSession(() => backend.createSession(name)));
    }

    renameSession(name: string) {
        return this.enqueue(async () => {
            const session = await backend.renameSession(name);
            this.sessions = await backend.listSessions();
            this.update(session);
        });
    }

    /** Deletes the open session and opens another one. */
    deleteSession() {
        return this.enqueue(async () => {
            const deleted = this.session?.id;
            if (deleted === undefined) {
                return;
            }
            const other = this.sessions.find(session => session.id !== deleted);
            await this.changeSession(() =>
                other === undefined
                    ? backend.createSession(this.options.defaultSessionName())
                    : this.openSession(other.id)
            );
            await backend.deleteSession(deleted);
            this.sessions = await backend.listSessions();
            this.notify();
        });
    }

    // ----- Searching -----

    /** The id of the tab in the editor. */
    get activeTab() {
        return this.shown;
    }

    /** Saves the text of a tab, or of all tabs, so that the backend can search it. */
    async flush(id?: string) {
        const tabs = id === undefined ? [...this.loaded.values()] : [this.loaded.get(id)];
        await Promise.all(tabs.map(tab => tab?.saver.flush()));
    }

    /** Opens a file or activates its tab. Returns whether it succeeded. */
    showFile(path: string) {
        return this.enqueue(() => this.openFile(path));
    }

    // ----- Comparing -----

    /** A copy of the text of a tab, with its language, for comparing. Loads the text if the tab isn't loaded. */
    async tabText(id: string) {
        const tab = this.find(id);
        if (tab === undefined) {
            return undefined;
        }
        const model = this.loaded.get(id)?.model;
        const text = model === undefined ? await backend.loadBuffer(id) : model.getValue();
        return { tab: { ...tab }, text, language: model?.getLanguageId() ?? tab.language };
    }

    /** The id of the tab beside the active one: -1 is the one on the left, 1 the one on the right. */
    neighborTab(direction: 1 | -1) {
        const tabs = this.session?.tabs ?? [];
        const index = tabs.findIndex(tab => tab.id === this.session?.active);
        return index === -1 ? undefined : tabs[index + direction]?.id;
    }

    // ----- Scripts -----

    /** The text that a script changes: the selections in the active tab, or all of its text. */
    scriptTarget(): ScriptTarget | undefined {
        const id = this.shown;
        const tab = this.find(id);
        const model = this.editor.getModel();
        if (id === undefined || tab === undefined || model === null) {
            return undefined;
        }
        const selections = (this.editor.getSelections() ?? []).filter(selection => !selection.isEmpty());
        const selected = selections.length > 0;
        const ranges: monaco.IRange[] = selected ? selections : [model.getFullModelRange()];
        return {
            id,
            parts: ranges.map(range => ({
                range,
                text: model.getValueInRange(range, monaco.editor.EndOfLinePreference.LF),
            })),
            selected,
            eol: tab.eol,
            version: model.getVersionId(),
            path: tab.path ?? undefined,
            languageId: model.getLanguageId(),
        };
    }

    /**
     * Replaces the texts that a script changed, one for each part of the target, as one edit that can be undone.
     * @returns `false` if the text has changed after the script got it, so the result doesn't fit it.
     */
    async applyScript(target: ScriptTarget, texts: string[]): Promise<boolean> {
        let applied = false;
        await this.enqueue(async () => {
            const loaded = this.loaded.get(target.id);
            if (
                loaded === undefined ||
                loaded.model.getVersionId() !== target.version ||
                texts.length !== target.parts.length
            ) {
                return;
            }
            const { model } = loaded;
            applied = true;
            const eol = model.getEOL() === "\r\n" ? "crlf" : "lf";
            const parts = target.parts
                .map(({ range }, index) => ({
                    range,
                    text: withEol(texts[index], eol),
                    start: model.getOffsetAt({ lineNumber: range.startLineNumber, column: range.startColumn }),
                    end: model.getOffsetAt({ lineNumber: range.endLineNumber, column: range.endColumn }),
                }))
                .sort((a, b) => a.start - b.start);
            const edits = parts.filter(({ range, text }) => model.getValueInRange(range) !== text);
            if (edits.length === 0) {
                return;
            }
            const shown = this.shown === target.id;
            const position = shown ? this.editor.getPosition() : null;
            const selections = shown ? this.editor.getSelections() : null;
            // The changed selections stay selected; otherwise the cursor stays where it was.
            const after = () => {
                if (!target.selected) {
                    const { lineNumber, column } = model.validatePosition(position ?? { lineNumber: 1, column: 1 });
                    return [new monaco.Selection(lineNumber, column, lineNumber, column)];
                }
                let shift = 0;
                return parts.map(({ start, end, text }) => {
                    const from = model.getPositionAt(start + shift);
                    const to = model.getPositionAt(start + shift + text.length);
                    shift += text.length - (end - start);
                    return new monaco.Selection(from.lineNumber, from.column, to.lineNumber, to.column);
                });
            };
            model.pushStackElement();
            model.pushEditOperations(
                selections,
                edits.map(({ range, text }) => ({ range, text })),
                () => after()
            );
            model.pushStackElement();
            if (shown) {
                this.editor.setSelections(after());
                this.editor.focus();
            }
        });
        return applied;
    }

    /** The text of a file's tab with the file's line endings, if the file is open. It may differ from the file. */
    async openText(path: string): Promise<string | undefined> {
        const tab = this.session?.tabs.find(tab => tab.path !== null && samePath(tab.path, path));
        if (tab === undefined) {
            return undefined;
        }
        const model = this.loaded.get(tab.id)?.model;
        const text = model === undefined ? await backend.loadBuffer(tab.id) : model.getValue();
        return withEol(text, tab.eol);
    }

    /** Shows errors in a file's tab, if it is open, until its text is changed. */
    markErrors(path: string, errors: { line: number; column: number; message: string }[]) {
        const tab = this.session?.tabs.find(tab => tab.path !== null && samePath(tab.path, path));
        const model = tab === undefined ? undefined : this.loaded.get(tab.id)?.model;
        if (model === undefined) {
            return;
        }
        const markers = errors.map(({ line, column, message }) => {
            const word = model.getWordAtPosition({ lineNumber: line, column });
            return {
                severity: monaco.MarkerSeverity.Error,
                message,
                startLineNumber: line,
                startColumn: column,
                endLineNumber: line,
                endColumn: word?.endColumn ?? model.getLineMaxColumn(Math.min(line, model.getLineCount())),
            };
        });
        monaco.editor.setModelMarkers(model, MARKER_OWNER, markers);
        const listener = model.onDidChangeContent(() => {
            monaco.editor.setModelMarkers(model, MARKER_OWNER, []);
            listener.dispose();
        });
    }

    /** The file of the tab whose model this is; `undefined` if the tab has no file or isn't loaded. */
    pathOf(model: monaco.editor.ITextModel): string | undefined {
        for (const [id, loaded] of this.loaded) {
            if (loaded.model === model) {
                return this.find(id)?.path ?? undefined;
            }
        }
        return undefined;
    }

    /** Gives the focus back to the editor, e.g. after a menu command. */
    focus() {
        this.editor.focus();
    }

    /** Opens a file and moves to a line in it. */
    showFileAt(path: string, line: number, column = 1) {
        return this.enqueue(async () => {
            await this.openFile(path);
            const model = this.editor.getModel();
            const tab = this.find(this.shown);
            if (model === null || tab?.path === null || tab === undefined || !samePath(tab.path, path)) {
                return;
            }
            const position = model.validatePosition({ lineNumber: line, column });
            this.editor.setPosition(position);
            this.editor.revealPositionInCenter(position);
            this.editor.focus();
        });
    }

    /**
     * Replaces matches in a tab so that it can be undone.
     * @returns The number of replacements, or `undefined` if the text has changed after the search or it failed.
     */
    async replaceInTab(id: string, request: TabReplacement): Promise<number | undefined> {
        let count: number | undefined;
        await this.enqueue(async () => {
            const tab = this.find(id);
            if (tab === undefined) {
                return;
            }
            const { model, saver } = this.loaded.get(id) ?? (await this.load(tab));
            // The edits fit only the text they were made for.
            this.editor.updateOptions({ readOnly: true });
            try {
                await saver.flush();
                const edits = await searchBackend.replaceInTab(id, request);
                if (edits !== null) {
                    model.pushStackElement();
                    model.pushEditOperations(
                        null,
                        edits.map(edit => ({
                            range: new monaco.Range(edit.startLine, edit.startColumn, edit.endLine, edit.endColumn),
                            text: edit.replacement,
                        })),
                        () => null
                    );
                    model.pushStackElement();
                    count = edits.length;
                }
            } finally {
                this.editor.updateOptions({ readOnly: false });
            }
        });
        return count;
    }

    // ----- Saving the contents of the tabs -----

    /** Saves everything that is pending. Rejects if something couldn't be saved. */
    async save() {
        const results = await Promise.allSettled([
            ...[...this.loaded.values()].map(tab => tab.saver.flush()),
            this.saveViewState(),
        ]);
        const failure = results.find(result => result.status === "rejected");
        if (failure !== undefined) {
            throw failure.reason;
        }
    }

    /** Saves everything before the window is closed. If it fails, editing can continue. */
    async saveAndStop() {
        // Finish the operations already started, whether they succeed or not.
        await this.queue;
        await this.saveViewState().catch(this.options.onError);
        // Without a model nothing can be typed after the last save.
        this.hide();
        try {
            await this.save();
        } catch (error) {
            await this.show();
            throw error;
        }
    }

    /** Call when the editor is about to be disposed. */
    dispose() {
        this.disposed = true;
        const pending = this.save().catch(this.options.onError);
        void pending.finally(() => this.unloadAll());
    }

    // ----- Operations -----

    private async confirm(question: Question) {
        const confirmed = await this.options.confirm(question);
        this.editor.focus();
        return confirmed;
    }

    /** Returns whether the operation succeeded. */
    private enqueue(operation: () => Promise<void>): Promise<boolean> {
        const result = this.queue.then(async () => {
            if (this.disposed) {
                return false;
            }
            try {
                await operation();
                return true;
            } catch (error) {
                this.options.onError(error);
                return false;
            }
        });
        this.queue = result;
        return result;
    }

    /** Runs an operation that gets the active tab and returns the new state of the session. */
    private change(operation: (active: TabInfo) => Promise<SessionView>) {
        return this.enqueue(async () => {
            const active = this.find(this.session?.active);
            if (active !== undefined) {
                this.update(await operation(active));
                this.editor.focus();
            }
        });
    }

    private async activate(id: string) {
        await this.saveViewState();
        this.update(await backend.activateTab(id));
        await this.show();
    }

    private async close(id: string) {
        await this.saveViewState();
        if (id === this.shown) {
            this.hide();
        }
        try {
            await this.loaded.get(id)?.saver.flush();
            const session = await backend.closeTab(id);
            this.unload(id);
            this.update(session);
            if (session.tabs.length === 0) {
                this.update(await backend.addTab(this.unusedTitle()));
            }
        } finally {
            await this.show();
        }
    }

    private async changeSession(open: () => Promise<SessionView>) {
        await this.saveViewState();
        this.hide();
        try {
            await this.save();
            const session = await open();
            this.unloadAll();
            await this.start(session);
        } catch (error) {
            await this.show();
            throw error;
        }
    }

    private async openSession(id: string) {
        const [session, recovery] = await backend.switchSession(id);
        this.report(recovery);
        return session;
    }

    private async start(session: SessionView) {
        this.session = session;
        this.sessions = await backend.listSessions();
        this.update(session.tabs.length > 0 ? session : await backend.addTab(this.unusedTitle()));
        await this.show();
    }

    private report(recovery: Recovery) {
        if (recovery.manifestDamaged || recovery.recoveredTabs > 0) {
            this.options.onRecovery(recovery);
        }
    }

    private unusedTitle() {
        const used = new Set(this.session?.tabs.map(tab => tab.title));
        let number = 1;
        while (used.has(this.options.newTabTitle(number))) {
            number++;
        }
        return this.options.newTabTitle(number);
    }

    // ----- State -----

    private update(session: SessionView) {
        // The backend learns about typing only when the text is saved.
        for (const tab of session.tabs) {
            tab.modified = this.isModified(tab);
        }
        this.session = session;
        this.notify();
    }

    private notify() {
        if (this.session !== undefined) {
            // React must not see the later changes to the same objects.
            const session = { ...this.session, tabs: this.session.tabs.map(tab => ({ ...tab })) };
            this.options.onChange({ session, sessions: this.sessions, conflicts: new Map(this.conflicts) });
        }
    }

    private find(id: string | null | undefined) {
        return this.session?.tabs.find(tab => tab.id === id);
    }

    private isModified(tab: TabInfo) {
        const loaded = this.loaded.get(tab.id);
        if (tab.path === null || loaded === undefined) {
            return tab.modified;
        }
        return loaded.fileVersion !== loaded.model.getAlternativeVersionId();
    }

    private markModified(id: string) {
        const loaded = this.loaded.get(id);
        if (loaded !== undefined) {
            loaded.fileVersion = undefined;
        }
    }

    // ----- Files -----

    private async openFile(path: string) {
        await this.saveViewState();
        const previous = this.find(this.session?.active);
        const language = languageOf(path, monaco.languages.getLanguages());
        let result = await backend.openFile(path, language, false);
        if (result.kind !== "opened") {
            if (!(await this.confirm({ kind: result.kind, title: path }))) {
                return;
            }
            result = await backend.openFile(path, language, true);
        }
        if (result.kind !== "opened") {
            return;
        }
        this.update(result.session);
        await this.show();
        const opened = this.find(this.session?.active);
        if (result.mixedEol && opened !== undefined) {
            this.options.onMixedEol(opened);
        }
        // The file takes the place of an unused tab.
        const unused = previous?.path === null && this.loaded.get(previous.id)?.model.getValueLength() === 0;
        if (previous !== undefined && unused) {
            await this.close(previous.id);
        }
    }

    /** Returns whether the file was saved. */
    private async writeFile(tab: TabInfo, change: Partial<SaveOptions> = {}): Promise<boolean> {
        const path = change.path ?? (tab.path === null ? await this.options.choosePath(tab) : undefined);
        if (path === null) {
            return false;
        }
        // A new name can tell the language, but doesn't replace the user's choice with plain text.
        const named = path === undefined ? PLAIN_TEXT : languageOf(path, monaco.languages.getLanguages());
        const language = named === PLAIN_TEXT ? tab.language : named;

        const loaded = this.loaded.get(tab.id);
        await loaded?.saver.flush();
        const options = { overwrite: false, allowLossy: false, ...change, path, language };
        const result = await backend.saveFile(tab.id, options);
        switch (result.kind) {
            case "saved": {
                if (loaded !== undefined) {
                    // The text may have changed while the file was being written. A revision that isn't known was
                    // saved before this tab was loaded.
                    loaded.fileVersion = loaded.versions.get(result.revision ?? 0) ?? loaded.firstVersion;
                    await this.changeLanguage(tab.id, language, path ?? tab.path ?? undefined);
                }
                this.conflicts.delete(tab.id);
                this.keptDeleted.delete(tab.id);
                this.update(result.session);
                return true;
            }
            case "changed": {
                const overwrite = await this.confirm({ kind: "changed", title: tab.title });
                return overwrite && (await this.writeFile(tab, { ...change, path, overwrite }));
            }
            case "lossy": {
                const allowLossy = await this.confirm({ kind: "lossy", title: tab.title });
                return allowLossy && (await this.writeFile(tab, { ...change, path, allowLossy }));
            }
            case "unmappable": {
                const { characters } = result;
                const { title, encoding } = tab;
                if (!(await this.confirm({ kind: "unmappable", title, characters, encoding }))) {
                    return false;
                }
                this.update(await this.changeFormat(tab, { encoding: "UTF-8", bom: false }));
                return await this.writeFile(tab, { ...change, path });
            }
        }
    }

    private async changeFormat(tab: TabInfo, change: Partial<Format>) {
        const format = { encoding: tab.encoding, bom: tab.bom, eol: tab.eol, ...change };
        const session = await backend.setFormat(tab.id, format);
        const changed = format.encoding !== tab.encoding || format.bom !== tab.bom || format.eol !== tab.eol;
        if (changed && tab.path !== null) {
            this.markModified(tab.id);
        }
        return session;
    }

    /** Returns whether the file has several kinds of line endings. */
    private async reload(tab: TabInfo, encoding?: string): Promise<boolean> {
        const loaded = this.loaded.get(tab.id);
        // Text typed after the file has been read would be lost.
        this.editor.updateOptions({ readOnly: true });
        try {
            await loaded?.saver.flush();
            const { session, mixedEol } = await backend.reloadFile(tab.id, encoding);
            if (loaded !== undefined) {
                this.replaceText(tab.id, loaded.model, await backend.loadBuffer(tab.id));
                loaded.fileVersion = loaded.model.getAlternativeVersionId();
            }
            this.conflicts.delete(tab.id);
            this.keptDeleted.delete(tab.id);
            this.update(session);
            return mixedEol;
        } finally {
            this.editor.updateOptions({ readOnly: false });
        }
    }

    private async handleFileChanges() {
        const changes = new Map((await backend.checkFiles()).map(({ id, changedSize }) => [id, changedSize]));
        const before = JSON.stringify([...this.conflicts]);
        for (const id of [...this.conflicts.keys(), ...this.keptDeleted]) {
            if (changes.get(id) !== null) {
                this.conflicts.delete(id);
                this.keptDeleted.delete(id);
            }
        }
        for (const [id, size] of changes) {
            const tab = this.find(id);
            if (tab === undefined) {
                continue;
            }
            if (size === null) {
                if (!this.keptDeleted.has(id)) {
                    this.conflicts.set(id, "deleted");
                }
                continue;
            }
            if (!this.isModified(tab) && size <= MAX_AUTOMATIC_RELOAD) {
                try {
                    await this.reload(tab);
                    continue;
                } catch {
                    // The other program may still be writing. The next check tries again.
                }
            }
            this.conflicts.set(id, "changed");
        }
        if (JSON.stringify([...this.conflicts]) !== before) {
            this.notify();
        }
    }

    // ----- The editor -----

    private hide() {
        this.shown = undefined;
        this.editor.setModel(null);
    }

    /** Shows the active tab, loading it if needed. */
    private async show() {
        const tab = this.find(this.session?.active);
        if (tab === undefined || tab.id === this.shown) {
            return;
        }
        // If loading fails, nothing must be shown: the text of another tab would be misleading, and an empty
        // text could replace the real contents.
        this.hide();
        const { model } = this.loaded.get(tab.id) ?? (await this.load(tab));
        this.editor.setModel(model);
        this.shown = tab.id;
        if (tab.viewState !== null) {
            this.editor.restoreViewState(tab.viewState as monaco.editor.ICodeEditorViewState);
        }
        this.editor.focus();
    }

    private async saveViewState() {
        const id = this.shown;
        const state = id === undefined ? null : this.editor.saveViewState();
        if (id === undefined || state === null) {
            return;
        }
        const json = JSON.stringify(state);
        if (this.savedViewStates.get(id) === json) {
            return;
        }
        await backend.setViewState(id, state);
        this.savedViewStates.set(id, json);
        const tab = this.find(id);
        if (tab !== undefined) {
            tab.viewState = state;
        }
    }

    // ----- Contents -----

    private async load(tab: TabInfo): Promise<LoadedTab> {
        const text = await backend.loadBuffer(tab.id);
        return this.track(tab.id, text, tab.language, tab.modified, tab.path ?? undefined);
    }

    /**
     * Changes the language or the file of a loaded tab. A model's name can't change, so if the extension of the name
     * must, the tab gets a new model with the same text. Its undo history is lost.
     */
    private async changeLanguage(id: string, language: string, path: string | undefined) {
        const loaded = this.loaded.get(id);
        if (loaded === undefined) {
            return;
        }
        const { model } = loaded;
        // The extension of the model's name is what follows its number.
        if (model.uri.path.replace(/^.*\/\d+/, "") === modelExtension(language, path)) {
            monaco.editor.setModelLanguage(model, language);
            return;
        }
        await loaded.saver.flush();
        const shown = id === this.shown;
        const state = shown ? this.editor.saveViewState() : null;
        const modified = loaded.fileVersion !== model.getAlternativeVersionId();
        const text = model.getValue();
        if (shown) {
            this.editor.setModel(null);
        }
        loaded.dispose();
        this.loaded.delete(id);
        const replacement = this.track(id, text, language, modified, path);
        if (shown) {
            this.editor.setModel(replacement.model);
            if (state !== null) {
                this.editor.restoreViewState(state);
            }
        }
    }

    /** Makes a model for the text of a tab and saves its changes to the backend. */
    private track(id: string, text: string, language: string, modified: boolean, path: string | undefined): LoadedTab {
        const model = monaco.editor.createModel(text, language, modelUri(id, modelExtension(language, path)));
        const firstVersion = model.getAlternativeVersionId();
        const versions = new Map<number, number>();

        const save = () => {
            const revision = ++this.revision;
            versions.set(revision, model.getAlternativeVersionId());
            if (versions.size > REMEMBERED_REVISIONS) {
                versions.delete(versions.keys().next().value as number);
            }
            const current = this.find(id);
            const modified = current !== undefined && current.path !== null && this.isModified(current);
            return backend.saveBuffer(id, this.epoch, revision, modified, model.getValue());
        };
        const saver = new AutoSaver(save, {
            delay: () => (model.getValueLength() > LARGE_LENGTH ? LARGE_SAVE_DELAY : SAVE_DELAY),
            maxWait: MAX_SAVE_WAIT,
            retryDelay: RETRY_DELAY,
            onError: this.onSaveError,
            onSaved: () => {
                this.saveFailed = false;
            },
        });
        const listener = model.onDidChangeContent(() => {
            saver.changed();
            const current = this.find(id);
            if (current !== undefined && current.modified !== this.isModified(current)) {
                current.modified = !current.modified;
                this.notify();
            }
        });
        const loaded: LoadedTab = {
            model,
            saver,
            firstVersion,
            fileVersion: modified ? undefined : firstVersion,
            versions,
            dispose: () => {
                listener.dispose();
                saver.dispose();
                model.dispose();
            },
        };
        this.loaded.set(id, loaded);
        return loaded;
    }

    /** Replaces the text so that it can be undone, and keeps the cursor near its place. */
    private replaceText(id: string, model: monaco.editor.ITextModel, text: string) {
        const state = id === this.shown ? this.editor.saveViewState() : null;
        model.pushStackElement();
        model.pushEditOperations(null, [{ range: model.getFullModelRange(), text }], () => null);
        model.pushStackElement();
        if (state !== null) {
            this.editor.restoreViewState(state);
        }
    }

    /** Reports a failure once, not again for every retry. */
    private readonly onSaveError = (error: unknown) => {
        if (!this.saveFailed) {
            this.saveFailed = true;
            this.options.onError(error);
        }
    };

    private unload(id: string) {
        this.loaded.get(id)?.dispose();
        this.loaded.delete(id);
        this.savedViewStates.delete(id);
        this.conflicts.delete(id);
        this.keptDeleted.delete(id);
    }

    private unloadAll() {
        for (const id of [...this.loaded.keys()]) {
            this.unload(id);
        }
        // Tabs that were never loaded can have conflicts too.
        this.conflicts.clear();
        this.keptDeleted.clear();
    }
}
