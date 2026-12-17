import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type } from "@tauri-apps/plugin-os";
import { Button, Drawer, Modal } from "antd";
import classNames from "classnames";
import * as React from "react";
import { styled } from "styled-components";
import "./App.css";
import { WindowTitle } from "./components/app/WindowTitle";
import { type EditorHandle, EditorPage } from "./components/editor/EditorPage";
import { FeasibilityPage } from "./components/feasibility/FeasibilityPage";
import { AboutPopup } from "./components/popups/AboutPopup";
import { PreferencesPopup } from "./components/popups/PreferencesPopup";
import type { CommonProps } from "./components/Types";
import { useAntdTheme, useAntdToken } from "./context/AntdThemeContext";
import { useSaveAndClose } from "./hooks/UseSaveAndClose";
import { useStartupUpdateCheck } from "./hooks/UseStartupUpdateCheck";
import { useWindowStateSaver } from "./hooks/UseWindowStateListener";
import { errorText, useTranslate } from "./localization/Localization";
import { AppMenu } from "./menu/AppMenu";
import { AppMenuToolbar } from "./menu/AppMenuToolbar";
import { appMenuItems, type MenuKeys } from "./menu/MenuItems";
import type { Script } from "./scripts/ScriptBackend";
import { appTitle } from "./utilities/app/AppInfo";
import { useNotify } from "./utilities/app/Notify";
import { useSettings } from "./utilities/app/Settings";

/**
 * The props for the {@link App} component.
 */
type AppProps = CommonProps;

/**
 * Renders the main application component.
 *
 * @return {JSX.Element} The rendered application component.
 */
let App = ({ className, id }: AppProps) => {
    const [aboutPopupVisible, setAboutPopupVisible] = React.useState(false);
    const [preferencesVisible, setPreferencesVisible] = React.useState(false);
    const [notificationContext, notification] = useNotify();
    const [modal, modalContext] = Modal.useModal();
    const editor = React.useRef<EditorHandle>(null);
    const [recentFiles, setRecentFiles] = React.useState<string[]>([]);
    const [scripts, setScripts] = React.useState<Script[]>([]);
    // The shortcuts of the scripts; the shortcuts of the application come first.
    const scriptShortcuts = React.useRef(new Map<string, MenuKeys>());
    React.useEffect(() => {
        const map = new Map<string, MenuKeys>();
        for (const script of scripts) {
            const name = shortcutName(script.shortcut);
            if (name !== undefined && shortcuts[name] === undefined && !map.has(name)) {
                map.set(name, `script:${script.path}`);
            }
        }
        scriptShortcuts.current = map;
    }, [scripts]);

    // The feasibility test of phase 0 replaces the editor when scripts/run-feasibility.mjs starts the application.
    const [testing, setTesting] = React.useState<boolean>();
    React.useEffect(() => {
        void invoke<boolean>("bench_autorun").then(setTesting);
    }, []);

    // Report settings load/save failures to the user.
    const onSettingsError = React.useCallback(
        (error: Error | string | unknown) => {
            notification("error", error instanceof Error ? error : String(error), 10);
        },
        [notification]
    );

    const [settings, settingsLoaded, updateSettings, reloadSettings] = useSettings(undefined, onSettingsError);
    const [drawerVisible, setDrawerVisible] = React.useState(false);
    const { token } = useAntdToken();
    const { setStateSaverEnabled, restoreState, saveWindowState } = useWindowStateSaver(10_000);
    const { setTheme, updateBackround } = useAntdTheme();
    const [previewDarkMode, setPreviewDarkMode] = React.useState<boolean | null>(null);

    const windowStateRestored = React.useRef(false);

    React.useEffect(() => {
        if (settingsLoaded && settings !== null) {
            setStateSaverEnabled(settings.save_window_state);
            // Restore the saved window state only once on startup and only if the user wants it.
            // Restoring again on every settings change would make the window jump.
            if (!windowStateRestored.current) {
                windowStateRestored.current = true;
                if (settings.save_window_state) {
                    restoreState();
                }
            }
        }
    }, [restoreState, settingsLoaded, settings, setStateSaverEnabled]);

    const { translate, setLocale } = useTranslate();

    React.useEffect(() => {
        if (settings && setTheme) {
            void setLocale(settings.locale);
            setTheme(settings.dark_mode ? "dark" : "light");
        }
    }, [setLocale, setTheme, settings]);

    // Every way of closing the window comes here before it is closed. The window is destroyed after this, which skips
    // the event the window-state plugin uses to record the final state (e.g. maximized), so save it as well.
    const saveAll = React.useCallback(async () => {
        await saveWindowState();
        await editor.current?.saveAndStop();
    }, [saveWindowState]);

    const confirmClose = React.useCallback(
        async (error: unknown): Promise<boolean> =>
            await modal.confirm({
                title: translate("closeSaveFailed"),
                content: translate("closeSaveFailedInfo", undefined, { error: errorText(error, translate) }, false),
                okText: translate("closeAnyway"),
                okButtonProps: { danger: true },
                cancelText: translate("cancel"),
            }),
        [modal, translate]
    );
    useSaveAndClose(saveAll, confirmClose);

    // Tells about a new version; Help → About downloads and installs it.
    const updateAvailable = React.useCallback(
        (version: string) => {
            notification(
                "info",
                translate("updateAvailable", undefined, { version }),
                0,
                <Button
                    type="primary"
                    size="small"
                    onClick={() => setAboutPopupVisible(true)}
                >
                    {translate("showUpdate")}
                </Button>
            );
        },
        [notification, translate]
    );
    useStartupUpdateCheck(settingsLoaded && settings !== null ? settings.check_updates : undefined, updateAvailable);

    const saveBeforeUpdate = React.useCallback(async () => {
        await editor.current?.save();
    }, []);

    // Only asks the window to close: it is closed when everything has been saved.
    const onClose = React.useCallback(() => false, []);

    React.useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            const control = (event.ctrlKey || event.metaKey) && !event.altKey;
            const name = `${control ? "Ctrl+" : ""}${event.shiftKey ? "Shift+" : ""}${event.key.toUpperCase()}`;
            const command = shortcuts[name] ?? scriptShortcuts.current.get(name);
            // Reloading the page would skip the latest changes, and printing isn't supported yet.
            const unwanted =
                import.meta.env.PROD && ["F5", "Ctrl+F5", "Ctrl+R", "Ctrl+Shift+R", "Ctrl+P"].includes(name);
            if (command === undefined && !unwanted) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            // A dialog must be answered first.
            const dialogs = [...document.querySelectorAll(".ant-modal-wrap")];
            if (command !== undefined && !dialogs.some(dialog => dialog.getClientRects().length > 0)) {
                editor.current?.execute(command);
            }
        };
        // In the capture phase, so that the editor doesn't handle the key first.
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, []);

    const aboutPopupClose = React.useCallback(() => {
        setAboutPopupVisible(false);
    }, []);

    const menuItems = React.useMemo(() => {
        const view = settings ?? { word_wrap: false, show_whitespace: false, minimap: false };
        return appMenuItems(translate, recentFiles, view, scripts);
    }, [translate, recentFiles, settings, scripts]);

    const toggleSetting = (name: "word_wrap" | "show_whitespace" | "minimap") => {
        if (settings !== null) {
            void updateSettings({ ...settings, [name]: !settings[name] });
            editor.current?.focus();
        }
    };

    const onMenuItemClick = (key: unknown) => {
        const keyValue = key as MenuKeys;
        switch (keyValue) {
            case "exitMenu": {
                void getCurrentWindow().close();
                break;
            }
            case "aboutMenu": {
                setAboutPopupVisible(true);
                break;
            }
            case "preferencesMenu": {
                setPreferencesVisible(true);
                break;
            }
            case "menuDrawer": {
                setDrawerVisible(f => !f);
                break;
            }
            case "wordWrapMenu": {
                toggleSetting("word_wrap");
                break;
            }
            case "whitespaceMenu": {
                toggleSetting("show_whitespace");
                break;
            }
            case "minimapMenu": {
                toggleSetting("minimap");
                break;
            }
            default: {
                editor.current?.execute(keyValue);
                break;
            }
        }
    };

    const onPreferencesClose = React.useCallback(() => {
        setPreferencesVisible(false);
        void reloadSettings().then(reloaded => {
            setPreviewDarkMode(null);
            // Use the reloaded settings; the `settings` captured by this callback may be stale.
            if (reloaded !== null) {
                setTheme?.(reloaded.dark_mode ? "dark" : "light");
            }
        });
    }, [reloadSettings, setTheme]);

    // This effect occurs when the theme token has been changed and updates the
    // root and body element colors to match to the new theme.
    React.useEffect(() => {
        updateBackround?.(token);
    }, [token, updateBackround]);

    const toggleDarkMode = React.useCallback(
        (antdTheme: "light" | "dark") => {
            setTheme?.(antdTheme);
            setPreviewDarkMode(antdTheme === "dark");
        },
        [setTheme]
    );

    // Close the drawer when the user clicks outside of it
    const onCloseDrawer = React.useCallback(() => {
        setDrawerVisible(false);
    }, []);

    if (!settingsLoaded || settings === null) {
        return (
            <>
                {notificationContext}
                <div>Loading...</div>
            </>
        );
    }

    return (
        <>
            {notificationContext}
            {modalContext}
            {!mobile && (
                <WindowTitle
                    id="window-title"
                    title={appTitle}
                    closeViaEventAccept
                    onClose={onClose}
                    darkMode={previewDarkMode ?? settings.dark_mode ?? false}
                    maximizeTitle={translate("maximize")}
                    minimizeTitle={translate("minimize")}
                    closeTitle={translate("close")}
                />
            )}
            <AppMenuToolbar
                id="app-menu-toolbar"
                mobile={mobile}
                menuItems={menuItems}
                onItemClick={onMenuItemClick}
                darkMode={previewDarkMode ?? settings.dark_mode ?? false}
            />
            <div
                id={id}
                className={classNames("App", className)}
            >
                {testing === true && (
                    <FeasibilityPage
                        id="feasibility-page"
                        darkMode={previewDarkMode ?? settings.dark_mode ?? false}
                    />
                )}
                {testing === false && (
                    <EditorPage
                        id="editor-page"
                        ref={editor}
                        darkMode={previewDarkMode ?? settings.dark_mode ?? false}
                        settings={settings}
                        notify={notification}
                        onRecentFiles={setRecentFiles}
                        onScripts={setScripts}
                    />
                )}
            </div>
            <AboutPopup
                id="about-popup"
                visible={aboutPopupVisible}
                onClose={aboutPopupClose}
                textColor="white"
                beforeInstall={saveBeforeUpdate}
            />
            {updateSettings && (
                <PreferencesPopup
                    id="preferences-popup"
                    visible={preferencesVisible}
                    onClose={onPreferencesClose}
                    updateSettings={updateSettings}
                    settings={settings}
                    translate={translate}
                    toggleDarkMode={toggleDarkMode}
                />
            )}
            <Drawer
                onClose={onCloseDrawer}
                open={drawerVisible}
                size="70%"
                closable={false}
            >
                <AppMenu
                    id="drawer-menu"
                    className="AppMenu"
                    mode="inline"
                    items={menuItems}
                    onItemClick={onMenuItemClick}
                    darkMode={true}
                />
            </Drawer>
        </>
    );
};

App = styled(App)`
    height: 100%;
    width: 100%;
    display: contents;
    .AppMenu {
        overflow: hidden;
    }
`;

const osType = type();
const mobile = osType === "ios" || osType === "android";

/** The shortcuts that work everywhere in the window. Monaco handles those that need the focus in the editor. */
const shortcuts: Record<string, MenuKeys | undefined> = {
    "Ctrl+N": "newTabMenu",
    "Ctrl+O": "openMenu",
    "Ctrl+S": "saveMenu",
    "Ctrl+Shift+S": "saveAsMenu",
    "Ctrl+W": "closeTabMenu",
    "Ctrl+Shift+T": "reopenTabMenu",
    "Ctrl+TAB": "nextTabMenu",
    "Ctrl+Shift+TAB": "previousTabMenu",
    "Ctrl+E": "goToTabMenu",
    "Ctrl+F": "findMenu",
    "Ctrl+H": "replaceMenu",
    "Ctrl+Shift+F": "findInFilesMenu",
    F3: "findNextMenu",
    "Shift+F3": "findPreviousMenu",
    "Ctrl+G": "goToLineMenu",
    "Ctrl+1": "mark:1",
    "Ctrl+2": "mark:2",
    "Ctrl+3": "mark:3",
    "Ctrl+4": "mark:4",
    "Ctrl+5": "mark:5",
};

/**
 * The name of a script's shortcut in the form of {@link shortcuts}, or `undefined` if it can't be used. A shortcut
 * needs Ctrl, or it must be a function key, so that it doesn't take a key that is typed.
 */
const shortcutName = (shortcut: string | null) => {
    const parts = shortcut?.split("+").map(part => part.trim().toUpperCase()) ?? [];
    const key = parts.pop();
    const control = parts.some(part => ["CTRL", "CONTROL", "CMD", "COMMAND"].includes(part));
    const shift = parts.includes("SHIFT");
    const known = parts.every(part => ["CTRL", "CONTROL", "CMD", "COMMAND", "SHIFT"].includes(part));
    if (key === undefined || key === "" || !known || !(control || /^F\d{1,2}$/.test(key))) {
        return undefined;
    }
    return `${control ? "Ctrl+" : ""}${shift ? "Shift+" : ""}${key}`;
};

export { App };
