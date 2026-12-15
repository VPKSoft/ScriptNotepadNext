import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import * as React from "react";

/**
 * Saves when the window is about to close; see `src-tauri/src/closing.rs`.
 *
 * @param save Saves everything; rejects if something couldn't be saved.
 * @param confirmClose Asks whether to close although saving failed.
 */
export const useSaveAndClose = (save: () => Promise<void>, confirmClose: (error: unknown) => Promise<boolean>) => {
    const callbacks = React.useRef({ save, confirmClose });
    callbacks.current = { save, confirmClose };
    const closing = React.useRef(false);

    React.useEffect(() => {
        const unlisten = listen("save-and-close", async () => {
            await invoke("close_acknowledge");
            // The user may try to close again while the first attempt is still going on.
            if (closing.current) {
                return;
            }
            closing.current = true;
            try {
                let close = true;
                try {
                    await callbacks.current.save();
                } catch (error) {
                    close = await callbacks.current.confirmClose(error);
                }
                if (close) {
                    await invoke("close_finish");
                }
            } finally {
                closing.current = false;
            }
        });
        return () => {
            void unlisten.then(stop => stop());
        };
    }, []);
};
