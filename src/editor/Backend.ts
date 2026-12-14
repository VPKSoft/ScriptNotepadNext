import { invoke } from "@tauri-apps/api/core";

/** The metadata of a tab; see `Document` in `crates/storage`. */
export type TabInfo = {
    id: string;
    /** Empty for a recovered tab. */
    title: string;
    language: string;
    viewState: unknown;
};

export type SessionView = {
    id: string;
    name: string;
    active: string | null;
    tabs: TabInfo[];
    /** The latest is first. */
    closed: (TabInfo & { closedAt: number })[];
};

export type SessionInfo = { id: string; name: string };

/** What had to be repaired when the session was opened. */
export type Recovery = { manifestDamaged: boolean; recoveredTabs: number };

type OpenedSession = { epoch: number; session: SessionView; recovery: Recovery };

const encoder = new TextEncoder();
// Without ignoreBOM the decoder would drop a byte order mark that is part of the text.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The commands of `src-tauri/src/session.rs`. */
export const backend = {
    openSession: (defaultName: string) => invoke<OpenedSession>("session_open", { defaultName }),
    listSessions: () => invoke<SessionInfo[]>("session_list"),
    createSession: (name: string) => invoke<SessionView>("session_create", { name }),
    renameSession: (name: string) => invoke<SessionView>("session_rename", { name }),
    switchSession: (id: string) => invoke<[SessionView, Recovery]>("session_switch", { id }),
    addTab: (title: string) => invoke<SessionView>("tab_add", { title }),
    closeTab: (id: string) => invoke<SessionView>("tab_close", { id }),
    reopenTab: (id: string) => invoke<SessionView>("tab_reopen", { id }),
    activateTab: (id: string) => invoke<SessionView>("tab_activate", { id }),
    setViewState: (id: string, viewState: unknown) => invoke<void>("tab_set_view_state", { id, viewState }),
    loadBuffer: async (id: string) => decoder.decode(await invoke<ArrayBuffer>("buffer_load", { id })),
    saveBuffer: (id: string, epoch: number, revision: number, text: string) =>
        invoke<void>("buffer_save", encoder.encode(text), {
            headers: { id, epoch: String(epoch), revision: String(revision) },
        }),
};
