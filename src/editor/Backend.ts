import { invoke } from "@tauri-apps/api/core";

export type Eol = "lf" | "crlf" | "cr";

/** How a text is stored in a file; see `Format` in `crates/documents`. */
export type Format = {
    /** The name in the WHATWG Encoding Standard. */
    encoding: string;
    /** Whether the file starts with a byte order mark. */
    bom: boolean;
    eol: Eol;
};

/** The metadata of a tab; see `Document` in `crates/storage`. */
export type TabInfo = Format & {
    id: string;
    /** Empty for a recovered tab. */
    title: string;
    language: string;
    viewState: unknown;
    /** The file on the disk, if the tab has one. */
    path: string | null;
    /** The tab differs from its file. */
    modified: boolean;
    /** The file couldn't be decoded exactly, so saving it would damage it. */
    lossy: boolean;
};

export type SessionView = {
    id: string;
    name: string;
    active: string | null;
    tabs: TabInfo[];
    /** The latest is first. */
    closed: (TabInfo & { closedAt: number })[];
    /** The paths of the files used last. The latest is first. */
    recent: string[];
};

export type SessionInfo = { id: string; name: string };

/** What had to be repaired when the session was opened. */
export type Recovery = { manifestDamaged: boolean; recoveredTabs: number };

type OpenedSession = { epoch: number; session: SessionView; recovery: Recovery };

type OpenResult =
    | { kind: "opened"; session: SessionView; mixedEol: boolean; lossy: boolean }
    | { kind: "large"; size: number }
    | { kind: "binary" };

type SaveResult =
    | { kind: "saved"; session: SessionView; revision: number | null }
    | { kind: "changed" }
    | { kind: "lossy" }
    | { kind: "unmappable"; characters: string };

export type SaveOptions = {
    /** Save into this file instead of the current one. */
    path?: string;
    language: string;
    /** Save even if another program has changed the file. */
    overwrite: boolean;
    /** Save even if the file couldn't be decoded exactly. */
    allowLossy: boolean;
};

type Reloaded = { session: SessionView; mixedEol: boolean; lossy: boolean };

/** A file changed by another program. The size is `null` if it has been deleted. */
type FileState = { id: string; changedSize: number | null };

const encoder = new TextEncoder();
// Without ignoreBOM the decoder would drop a byte order mark that is part of the text.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The commands of `session.rs` and `files.rs` in `src-tauri/src`. */
export const backend = {
    openSession: (defaultName: string) => invoke<OpenedSession>("session_open", { defaultName }),
    listSessions: () => invoke<SessionInfo[]>("session_list"),
    createSession: (name: string) => invoke<SessionView>("session_create", { name }),
    renameSession: (name: string) => invoke<SessionView>("session_rename", { name }),
    deleteSession: (id: string) => invoke<void>("session_delete", { id }),
    switchSession: (id: string) => invoke<[SessionView, Recovery]>("session_switch", { id }),
    addTab: (title: string) => invoke<SessionView>("tab_add", { title }),
    closeTab: (id: string) => invoke<SessionView>("tab_close", { id }),
    reopenTab: (id: string) => invoke<SessionView>("tab_reopen", { id }),
    activateTab: (id: string) => invoke<SessionView>("tab_activate", { id }),
    renameTab: (id: string, title: string) => invoke<SessionView>("tab_rename", { id, title }),
    moveTab: (id: string, index: number) => invoke<SessionView>("tab_move", { id, index }),
    setLanguage: (id: string, language: string) => invoke<SessionView>("tab_set_language", { id, language }),
    setFormat: (id: string, format: Format) => invoke<SessionView>("tab_set_format", { id, format }),
    setViewState: (id: string, viewState: unknown) => invoke<void>("tab_set_view_state", { id, viewState }),
    loadBuffer: async (id: string) => decoder.decode(await invoke<ArrayBuffer>("buffer_load", { id })),
    saveBuffer: (id: string, epoch: number, revision: number, modified: boolean, text: string) =>
        invoke<void>("buffer_save", encoder.encode(text), {
            headers: { id, epoch: String(epoch), revision: String(revision), modified: String(modified) },
        }),
    takePendingFiles: () => invoke<string[]>("files_take_pending"),
    openFile: (path: string, language: string, confirmed: boolean) =>
        invoke<OpenResult>("file_open", { path, language, confirmed }),
    saveFile: (id: string, options: SaveOptions) => invoke<SaveResult>("file_save", { id, ...options }),
    reloadFile: (id: string, encoding?: string) => invoke<Reloaded>("file_reload", { id, encoding }),
    /** Reads a file without opening it, for comparing. `encoding` is used if the file doesn't tell its own. */
    readFileText: (path: string, encoding?: string) =>
        invoke<{ text: string; encoding: string; lossy: boolean; binary: boolean }>("file_read_text", {
            path,
            encoding,
        }),
    keepFile: (id: string) => invoke<SessionView>("file_keep", { id }),
    checkFiles: () => invoke<FileState[]>("files_check"),
    clearRecent: () => invoke<SessionView>("recent_clear"),
};
