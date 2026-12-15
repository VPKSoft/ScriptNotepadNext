import { monaco } from "../utilities/app/Monaco";
import { indexOfSelection, nearest, neighbor, type Place } from "./Matches";
import { type Position, type Query, searchBackend, type TabMatch } from "./SearchBackend";
import type { Workspace } from "./Workspace";

const REFRESH_DELAY = 150;
/** The matches that can be browsed. Replacing all isn't limited. */
const MAX_MATCHES = 100_000;
/** Drawing more highlights would make typing slow. */
const MAX_HIGHLIGHTS = 5000;

export type TabSearchRequest = {
    query: Query;
    replacement?: string;
    wrap: boolean;
};

export type TabSearchState = {
    count: number;
    truncated: boolean;
    /** The number of the selected match starting from one, or 0. */
    current: number;
    error: string | undefined;
    /** Whether only a part of the text is searched. */
    limited: boolean;
};

const toRange = ({ startLine, startColumn, endLine, endColumn }: Position) =>
    new monaco.Range(startLine, startColumn, endLine, endColumn);

const fromRange = (range: monaco.IRange): Position => ({
    startLine: range.startLineNumber,
    startColumn: range.startColumn,
    endLine: range.endLineNumber,
    endColumn: range.endColumn,
});

/** Finds and highlights the matches in the active tab, and keeps them up to date when the text changes. */
export class TabSearch {
    private request: TabSearchRequest | undefined;
    private matches: TabMatch[] = [];
    private truncated = false;
    private error: string | undefined;
    /** The text for which the matches are valid. */
    private searched:
        | { model: monaco.editor.ITextModel; version: number; request: TabSearchRequest; areaRevision: number }
        | undefined;
    private timer: ReturnType<typeof setTimeout> | undefined;
    /** Incremented when the searched area is changed. */
    private areaRevision = 0;
    private searching = false;
    private queue: Promise<unknown> = Promise.resolve();
    private disposed = false;
    private readonly highlights: monaco.editor.IEditorDecorationsCollection;
    /** The part of the text to search. Monaco moves it when the text before it changes. */
    private readonly area: monaco.editor.IEditorDecorationsCollection;
    private readonly listeners: monaco.IDisposable[];
    private readonly editor: monaco.editor.IStandaloneCodeEditor;
    private readonly workspace: Workspace;
    private readonly onChange: (state: TabSearchState) => void;

    constructor(
        editor: monaco.editor.IStandaloneCodeEditor,
        workspace: Workspace,
        onChange: (state: TabSearchState) => void
    ) {
        this.editor = editor;
        this.workspace = workspace;
        this.onChange = onChange;
        this.highlights = editor.createDecorationsCollection();
        this.area = editor.createDecorationsCollection();
        this.listeners = [
            editor.onDidChangeModelContent(() => this.schedule()),
            editor.onDidChangeModel(() => {
                this.area.clear();
                this.areaRevision++;
                this.schedule(0);
            }),
            editor.onDidChangeCursorSelection(() => this.notify()),
        ];
    }

    /** Starts searching, or stops it if there is no request. */
    set(request: TabSearchRequest | undefined) {
        this.request = request;
        if (this.searching) {
            void searchBackend.cancel("tab");
        }
        this.schedule();
    }

    /** Searches only the selected part, or everything. Returns `false` if nothing is selected. */
    limitToSelection(limit: boolean): boolean {
        const selection = this.editor.getSelection();
        const limited = limit && selection !== null && !selection.isEmpty();
        if (limited) {
            this.area.set([{ range: selection, options: { className: "SearchArea" } }]);
        } else {
            this.area.clear();
        }
        this.areaRevision++;
        this.notify();
        this.schedule(0);
        return limited;
    }

    /** Selects the next match, or the previous one if the step is -1. Returns whether there was one. */
    async go(step: 1 | -1): Promise<boolean> {
        await this.refresh();
        const selection = this.editor.getSelection();
        if (selection === null || this.request === undefined) {
            return false;
        }
        const index = neighbor(this.matches, fromRange(selection), step, this.request.wrap);
        if (index < 0) {
            return false;
        }
        this.select(this.matches[index]);
        return true;
    }

    /** Replaces the selected match and selects the next one. If no match is selected, only selects one. */
    async replace() {
        await this.refresh();
        const selection = this.editor.getSelection();
        const match = selection && this.matches[indexOfSelection(this.matches, fromRange(selection))];
        if (match && match.replacement !== null) {
            const range = toRange(match);
            this.editor.pushUndoStop();
            this.editor.executeEdits("search", [{ range, text: match.replacement, forceMoveMarkers: true }]);
            this.editor.pushUndoStop();
        }
        await this.go(1);
    }

    /** The matches of the current request in the text of the active tab, once they are up to date. */
    async allMatches(): Promise<{ model: monaco.editor.ITextModel; ranges: monaco.Range[] } | undefined> {
        await this.refresh();
        const model = this.editor.getModel();
        if (model === null || this.error !== undefined || !this.isCurrent()) {
            return undefined;
        }
        return { model, ranges: this.matches.map(toRange) };
    }

    /** Replaces all matches. Returns their number. */
    async replaceAll(): Promise<number> {
        const { request } = this;
        const id = this.workspace.activeTab;
        if (request?.replacement === undefined || id === undefined) {
            return 0;
        }
        const { query, replacement } = request;
        const within = this.within();
        return (await this.workspace.replaceInTab(id, { query, replacement, within })) ?? 0;
    }

    /** Selects the match nearest to a place in the active tab. Returns whether there was one. */
    async goToNearest(query: Query, place: Place): Promise<boolean> {
        const id = this.workspace.activeTab;
        if (id === undefined) {
            return false;
        }
        const { matches } = await this.enqueue(async () => {
            await this.workspace.flush(id);
            return await searchBackend.searchTab(id, query, undefined, undefined, MAX_MATCHES);
        });
        const match = matches[nearest(matches, place)];
        if (match !== undefined && this.workspace.activeTab === id) {
            this.select(match);
        }
        return match !== undefined;
    }

    dispose() {
        this.disposed = true;
        clearTimeout(this.timer);
        for (const listener of this.listeners) {
            listener.dispose();
        }
    }

    private select(match: Position) {
        const range = toRange(match);
        this.editor.setSelection(range);
        this.editor.revealRangeInCenterIfOutsideViewport(range);
    }

    private within(): Position | undefined {
        const range = this.area.getRange(0);
        return range === null ? undefined : fromRange(range);
    }

    private schedule(delay = REFRESH_DELAY) {
        clearTimeout(this.timer);
        if (!this.disposed) {
            this.timer = setTimeout(() => void this.refresh(), delay);
        }
    }

    private isCurrent() {
        const model = this.editor.getModel();
        return (
            this.searched !== undefined &&
            this.searched.model === model &&
            this.searched.version === model.getVersionId() &&
            this.searched.request === this.request &&
            this.searched.areaRevision === this.areaRevision
        );
    }

    /** Searches until the matches are those of the current text. */
    private refresh(): Promise<void> {
        clearTimeout(this.timer);
        return this.enqueue(() => this.search());
    }

    /** Two searches at the same time would stop each other. */
    private enqueue<T>(action: () => Promise<T>): Promise<T> {
        const result = this.queue.then(action);
        this.queue = result.catch(() => undefined);
        return result;
    }

    private async search() {
        if (this.isCurrent()) {
            return;
        }
        // Typing can continue during the search. Give up after some attempts, because every change schedules a new one.
        for (let attempt = 0; attempt < 5 && !this.disposed && !this.isCurrent(); attempt++) {
            const { request } = this;
            const model = this.editor.getModel();
            const id = this.workspace.activeTab;
            if (request === undefined || model === null || id === undefined) {
                this.matches = [];
                this.truncated = false;
                this.error = undefined;
                break;
            }
            const version = model.getVersionId();
            const { areaRevision } = this;
            this.searching = true;
            try {
                await this.workspace.flush(id);
                const { query, replacement } = request;
                const result = await searchBackend.searchTab(id, query, replacement, this.within(), MAX_MATCHES);
                if (model.isDisposed() || model !== this.editor.getModel() || version !== model.getVersionId()) {
                    continue;
                }
                this.matches = result.matches;
                this.truncated = result.truncated;
                this.error = undefined;
            } catch (error) {
                // The search was stopped if there is a newer request.
                if (request !== this.request) {
                    continue;
                }
                this.matches = [];
                this.truncated = false;
                this.error = String(error);
            } finally {
                this.searching = false;
            }
            this.searched = { model, version, request, areaRevision };
        }
        if (!this.disposed) {
            this.highlight();
            this.notify();
        }
    }

    private highlight() {
        this.highlights.set(
            this.matches.slice(0, MAX_HIGHLIGHTS).map(match => ({
                range: toRange(match),
                options: {
                    className: "SearchMatch",
                    stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
                    overviewRuler: { color: "#d18616a0", position: monaco.editor.OverviewRulerLane.Center },
                },
            }))
        );
    }

    private notify() {
        const selection = this.editor.getSelection();
        const current = selection === null ? -1 : indexOfSelection(this.matches, fromRange(selection));
        this.onChange({
            count: this.matches.length,
            truncated: this.truncated,
            current: current + 1,
            error: this.error,
            limited: this.area.length > 0,
        });
    }
}
