import { check } from "@tauri-apps/plugin-updater";
import * as React from "react";

/**
 * Looks for a new version once after the program has started, if `enabled`, and calls `onAvailable` with its version.
 * A failure is ignored: the user may be offline, and Help → About shows the error when asked.
 * @param {boolean | undefined} enabled Whether to look; `undefined` until the settings have been loaded.
 * @param {(version: string) => void} onAvailable Called when a newer version is available.
 */
const useStartupUpdateCheck = (enabled: boolean | undefined, onAvailable: (version: string) => void) => {
    const checked = React.useRef(false);
    const callback = React.useRef(onAvailable);
    callback.current = onAvailable;

    React.useEffect(() => {
        if (enabled === undefined || checked.current) {
            return;
        }
        checked.current = true;
        if (!enabled) {
            return;
        }
        void check()
            .then(update => {
                if (update !== null) {
                    callback.current(update.version);
                    // About finds it again when it's opened.
                    void update.close().catch(() => undefined);
                }
            })
            .catch(() => undefined);
    }, [enabled]);
};

export { useStartupUpdateCheck };
