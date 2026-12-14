import { monaco } from "../utilities/app/Monaco";
import { AutoSaver } from "./AutoSaver";
import { backend, type Recovery, type SessionInfo, type SessionView, type TabInfo } from "./Backend";

const SAVE_DELAY = 500;
/** Getting the text of a large document blocks the user interface, so do it less often. */
const LARGE_SAVE_DELAY = 3000;
const LARGE_LENGTH = 10_000_000;
const MAX_SAVE_WAIT = 4000;
const RETRY_DELAY = 5000;

type LoadedTab = { model: monaco.editor.ITextModel; saver: AutoSaver; dispose: () => void };

export type WorkspaceOptions = {
    defaultSessionName: () => string;
    newTabTitle: (number: number) => string;
    onChange: (session: SessionView, sessions: SessionInfo[]) => void;
    onError: (error: unknown) => void;
    onRecovery: (recovery: Recovery) => void;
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
    private shown: string | undefined;
    private saveFailed = false;
    private disposed = false;
    private queue: Promise<unknown> = Promise.resolve();
    private readonly loaded = new Map<string, LoadedTab>();
    private readonly savedViewStates = new Map<string, string>();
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
            if (id === this.session?.active || !this.session?.tabs.some(tab => tab.id === id)) {
                return;
            }
            await this.saveViewState();
            this.update(await backend.activateTab(id));
            await this.show();
        });
    }

    /** @param id The tab to close, or the active one if not given. */
    closeTab(id?: string) {
        return this.enqueue(async () => {
            // The active tab is known only after the operations started earlier have ended.
            const closing = id ?? this.session?.active;
            if (typeof closing !== "string" || !this.session?.tabs.some(tab => tab.id === closing)) {
                return;
            }
            await this.saveViewState();
            if (closing === this.shown) {
                this.hide();
            }
            try {
                await this.loaded.get(closing)?.saver.flush();
                this.update(await backend.closeTab(closing));
                this.unload(closing);
                if (this.session.tabs.length === 0) {
                    this.update(await backend.addTab(this.unusedTitle()));
                }
            } finally {
                await this.show();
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

    switchSession(id: string) {
        return this.changeSession(async () => {
            const [session, recovery] = await backend.switchSession(id);
            this.report(recovery);
            return session;
        });
    }

    createSession(name: string) {
        return this.changeSession(() => backend.createSession(name));
    }

    renameSession(name: string) {
        return this.enqueue(async () => {
            this.session = await backend.renameSession(name);
            this.sessions = await backend.listSessions();
            this.notify();
        });
    }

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

    private changeSession(open: () => Promise<SessionView>) {
        return this.enqueue(async () => {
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
        });
    }

    private async start(session: SessionView) {
        this.session = session;
        this.sessions = await backend.listSessions();
        this.update(session.tabs.length > 0 ? session : await backend.addTab(this.titleFor(session)));
        await this.show();
    }

    private update(session: SessionView) {
        this.session = session;
        this.notify();
    }

    private notify() {
        if (this.session !== undefined) {
            this.options.onChange(this.session, this.sessions);
        }
    }

    private report(recovery: Recovery) {
        if (recovery.manifestDamaged || recovery.recoveredTabs > 0) {
            this.options.onRecovery(recovery);
        }
    }

    private unusedTitle() {
        return this.session === undefined ? this.options.newTabTitle(1) : this.titleFor(this.session);
    }

    private titleFor(session: SessionView) {
        const used = new Set(session.tabs.map(tab => tab.title));
        let number = 1;
        while (used.has(this.options.newTabTitle(number))) {
            number++;
        }
        return this.options.newTabTitle(number);
    }

    // ----- The editor -----

    private hide() {
        this.shown = undefined;
        this.editor.setModel(null);
    }

    /** Shows the active tab, loading it if needed. */
    private async show() {
        const tab = this.session?.tabs.find(item => item.id === this.session?.active);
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
        const tab = this.session?.tabs.find(item => item.id === id);
        if (tab !== undefined) {
            tab.viewState = state;
        }
    }

    // ----- Contents -----

    private async load(tab: TabInfo): Promise<LoadedTab> {
        const text = await backend.loadBuffer(tab.id);
        const model = monaco.editor.createModel(text, tab.language);
        let revision = 0;
        const save = () => backend.saveBuffer(tab.id, this.epoch, ++revision, model.getValue());
        const saver = new AutoSaver(save, {
            delay: () => (model.getValueLength() > LARGE_LENGTH ? LARGE_SAVE_DELAY : SAVE_DELAY),
            maxWait: MAX_SAVE_WAIT,
            retryDelay: RETRY_DELAY,
            onError: this.onSaveError,
            onSaved: () => {
                this.saveFailed = false;
            },
        });
        const listener = model.onDidChangeContent(() => saver.changed());
        const loaded = {
            model,
            saver,
            dispose: () => {
                listener.dispose();
                saver.dispose();
                model.dispose();
            },
        };
        this.loaded.set(tab.id, loaded);
        return loaded;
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
    }

    private unloadAll() {
        for (const id of [...this.loaded.keys()]) {
            this.unload(id);
        }
    }
}
