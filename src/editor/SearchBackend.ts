import { Channel, invoke } from "@tauri-apps/api/core";

export type SearchMode = "normal" | "extended" | "wildcard" | "regex";

export type Query = { text: string; mode: SearchMode; matchCase: boolean; wholeWord: boolean };

/** The lines and columns start from one, as in Monaco. */
export type Position = { startLine: number; startColumn: number; endLine: number; endColumn: number };

export type TabMatch = Position & { replacement: string | null };

export type ListedMatch = TabMatch & { before: string; text: string; after: string };

export type FileResult = {
    path: string | null;
    /** The id of the tab, if the text was searched from one. */
    tab: string | null;
    title: string;
    /** Identifies the contents that were searched. */
    hash: string;
    matches: ListedMatch[];
};

export type FolderOptions = {
    path: string;
    filter: string;
    subfolders: boolean;
    hidden: boolean;
    respectIgnore: boolean;
    /** In bytes. */
    maxSize: number;
};

export type SearchSummary = { searched: number; truncated: boolean; cancelled: boolean; errors: string[] };

export type SkipReason =
    | { kind: "changed" }
    | { kind: "opened" }
    | { kind: "lossy" }
    | { kind: "unmappable"; characters: string }
    | { kind: "error"; message: string };

export type ReplaceSummary = {
    files: number;
    matches: number;
    skipped: { path: string; reason: SkipReason }[];
};

export type TabReplacement = {
    /** The contents that were searched, if only selected matches are replaced. */
    hash?: string;
    selected?: number[];
    query: Query;
    replacement: string;
    within?: Position;
};

/** The earlier searches. The latest are first. */
export type SearchHistory = {
    searches: string[];
    replacements: string[];
    folders: string[];
    filters: string[];
};

type Batch = { files: FileResult[]; searched: number };

/** The commands of `src-tauri/src/search.rs`. */
export const searchBackend = {
    searchTab: (
        id: string,
        query: Query,
        replacement: string | undefined,
        within: Position | undefined,
        limit: number
    ) => invoke<{ matches: TabMatch[]; truncated: boolean }>("search_tab", { id, query, replacement, within, limit }),
    searchList: (
        request: { tabs: boolean; folder?: FolderOptions; query: Query; replacement?: string },
        onBatch: (batch: Batch) => void
    ) => {
        const results = new Channel<Batch>();
        results.onmessage = onBatch;
        return invoke<SearchSummary>("search_list", { ...request, results });
    },
    cancel: (kind: "tab" | "list") => invoke<void>("search_cancel", { kind }),
    replaceInTab: (id: string, request: TabReplacement) =>
        invoke<TabMatch[] | null>("replace_in_tab", { id, ...request }),
    replaceInFiles: (files: { path: string; hash: string; selected: number[] }[], query: Query, replacement: string) =>
        invoke<ReplaceSummary>("replace_in_files", { files, query, replacement }),
    canRevert: () => invoke<boolean>("replace_can_revert"),
    revert: () => invoke<ReplaceSummary>("replace_revert"),
    loadHistory: () => invoke<Partial<SearchHistory> | null>("search_history_load"),
    saveHistory: (history: SearchHistory) => invoke<void>("search_history_save", { history }),
};
