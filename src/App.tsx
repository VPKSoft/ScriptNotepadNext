import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type } from "@tauri-apps/plugin-os";
import { Drawer, Modal } from "antd";
import classNames from "classnames";
import * as React from "react";
import { styled } from "styled-components";
import "./App.css";
import { StyledTitle } from "./components/app/WindowTitle";
import { type EditorHandle, EditorPage } from "./components/editor/EditorPage";
import { FeasibilityPage } from "./components/feasibility/FeasibilityPage";
import { AboutPopup } from "./components/popups/AboutPopup";
import { PreferencesPopup } from "./components/popups/PreferencesPopup";
import type { CommonProps } from "./components/Types";
import { useAntdTheme, useAntdToken } from "./context/AntdThemeContext";
import { useSaveAndClose } from "./hooks/UseSaveAndClose";
import { useWindowStateSaver } from "./hooks/UseWindowStateListener";
import { useTranslate } from "./localization/Localization";
import { AppMenu } from "./menu/AppMenu";
import { AppMenuToolbar } from "./menu/AppMenuToolbar";
import { appMenuItems, type MenuKeys } from "./menu/MenuItems";
import { appTitle } from "./utilities/app/AppInfo";
import { useNotify } from "./utilities/app/Notify";
import { useSettings } from "./utilities/app/Settings";

type AppProps = CommonProps;
const osType = type();
const mobile = osType === "ios" || osType === "android";

/**
 * Renders the main application component.
 *
 * @return {JSX.Element} The rendered application component.
 */
const App = ({ className }: AppProps) => {
    const [aboutPopupVisible, setAboutPopupVisible] = React.useState(false);
    const [preferencesVisible, setPreferencesVisible] = React.useState(false);
    const [notificationContext, notification] = useNotify();
    const [modal, modalContext] = Modal.useModal();
    const editor = React.useRef<EditorHandle>(null);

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
                content: translate("closeSaveFailedInfo", undefined, { error: String(error) }, false),
                okText: translate("closeAnyway"),
                okButtonProps: { danger: true },
                cancelText: translate("cancel"),
            }),
        [modal, translate]
    );
    useSaveAndClose(saveAll, confirmClose);

    const saveBeforeUpdate = React.useCallback(async () => {
        await editor.current?.save();
    }, []);

    // Only asks the window to close: it is closed when everything has been saved.
    const onClose = React.useCallback(() => false, []);

    React.useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            const key = event.key.toLowerCase();
            const control = (event.ctrlKey || event.metaKey) && !event.altKey;
            // Reloading the page would skip the latest changes.
            const reload = key === "f5" || (control && key === "r");
            const actions: Record<string, (() => void) | undefined> = {
                n: () => editor.current?.newTab(),
                w: () => editor.current?.closeTab(),
                T: () => editor.current?.reopenTab(),
            };
            const action = control ? actions[event.shiftKey ? key.toUpperCase() : key] : undefined;
            if (action !== undefined || (reload && import.meta.env.PROD)) {
                event.preventDefault();
                event.stopPropagation();
                action?.();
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
        return appMenuItems(translate);
    }, [translate]);

    const onMenuItemClick = React.useCallback((key: unknown) => {
        const keyValue = key as MenuKeys;
        switch (keyValue) {
            case "exitMenu": {
                void getCurrentWindow().close();
                break;
            }
            case "newTabMenu": {
                editor.current?.newTab();
                break;
            }
            case "closeTabMenu": {
                editor.current?.closeTab();
                break;
            }
            case "reopenTabMenu": {
                editor.current?.reopenTab();
                break;
            }
            case "newSessionMenu": {
                editor.current?.newSession();
                break;
            }
            case "renameSessionMenu": {
                editor.current?.renameSession();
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
            default: {
                break;
            }
        }
    }, []);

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
                <StyledTitle //
                    title={appTitle}
                    closeViaEventAccept
                    onClose={onClose}
                    darkMode={previewDarkMode ?? settings.dark_mode ?? false}
                    maximizeTitle={translate("maximize")}
                    minimizeTitle={translate("minimize")}
                    closeTitle={translate("close")}
                />
            )}
            <AppMenuToolbar //
                mobile={mobile}
                menuItems={menuItems}
                onItemClick={onMenuItemClick}
                darkMode={previewDarkMode ?? settings.dark_mode ?? false}
            />
            <div //
                className={classNames(App.name, className)}
            >
                {testing === true && <FeasibilityPage darkMode={previewDarkMode ?? settings.dark_mode ?? false} />}
                {testing === false && (
                    <EditorPage //
                        ref={editor}
                        darkMode={previewDarkMode ?? settings.dark_mode ?? false}
                        notify={notification}
                    />
                )}
            </div>
            <AboutPopup //
                visible={aboutPopupVisible}
                onClose={aboutPopupClose}
                textColor="white"
                beforeInstall={saveBeforeUpdate}
            />
            {updateSettings && (
                <PreferencesPopup //
                    visible={preferencesVisible}
                    onClose={onPreferencesClose}
                    updateSettings={updateSettings}
                    settings={settings}
                    translate={translate}
                    toggleDarkMode={toggleDarkMode}
                />
            )}
            <Drawer //
                onClose={onCloseDrawer}
                open={drawerVisible}
                size="70%"
                closable={false}
            >
                <AppMenu //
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

const SyledApp = styled(App)`
    height: 100%;
    width: 100%;
    display: contents;
    .AppMenu {
        overflow: hidden;
    }
`;

export { SyledApp as App };
