import {
    closestCenter,
    DndContext,
    type DragEndEvent,
    MouseSensor,
    TouchSensor,
    useSensor,
    useSensors,
} from "@dnd-kit/core";
import { restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import { horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Alert, Button, Dropdown, Input, type MenuProps, Modal, Select, Tabs, type TabsProps } from "antd";
import classNames from "classnames";
import * as React from "react";
import { styled } from "styled-components";
import { backend, type TabInfo } from "../../editor/Backend";
import { LanguageServers } from "../../editor/LanguageServers";
import { languageOf } from "../../editor/Languages";
import { clearMarks, MARK_STYLES, type MarkStyle, markOccurrences } from "../../editor/Marks";
import { type Question, Workspace, type WorkspaceOptions, type WorkspaceState } from "../../editor/Workspace";
import { errorText, type LocalizeFunction, useTranslate } from "../../localization/Localization";
import type { MenuKeys } from "../../menu/MenuItems";
import type { Script, ScriptTemplate } from "../../scripts/ScriptBackend";
import type { TextCommand } from "../../scripts/TextCommands";
import { monaco } from "../../utilities/app/Monaco";
import type { useNotify } from "../../utilities/app/Notify";
import type { Settings } from "../../utilities/app/Settings";
import { type DiffSide, DiffView } from "../diff/DiffView";
import { useScripts } from "../scripts/UseScripts";
import { SearchPanel } from "../search/SearchPanel";
import { SearchResults } from "../search/SearchResults";
import { useSearch } from "../search/UseSearch";
import type { CommonProps } from "../Types";
import { StatusBar } from "./StatusBar";
import { TabSwitcher } from "./TabSwitcher";

type EditorPageProps = {
    darkMode: boolean;
    settings: Settings;
    notify: ReturnType<typeof useNotify>[1];
    /** The list of the files used last has changed. */
    onRecentFiles: (paths: string[]) => void;
    /** The list of scripts has changed. */
    onScripts: (scripts: Script[]) => void;
    ref?: React.Ref<EditorHandle>;
} & CommonProps;

let EditorPage = ({ id, className, darkMode, settings, notify, onRecentFiles, onScripts, ref }: EditorPageProps) => {
    const { translate } = useTranslate();
    const container = React.useRef<HTMLDivElement>(null);
    const workspace = React.useRef<Workspace>(null);
    const [editor, setEditor] = React.useState<monaco.editor.IStandaloneCodeEditor>();
    const [state, setState] = React.useState<WorkspaceState>();
    const [dialog, setDialog] = React.useState<NameDialog>();
    const [tabSwitcher, setTabSwitcher] = React.useState(false);
    const [comparison, setComparison] = React.useState<{ left: DiffSide; right: DiffSide }>();
    /** The order of the tabs after a drag, shown until the backend has moved the tab. */
    const [dragOrder, setDragOrder] = React.useState<string[]>();
    const [modal, modalContext] = Modal.useModal();
    const session = state?.session;
    const active = session?.tabs.find(tab => tab.id === session.active);

    const tabTitle = React.useCallback((tab: TabInfo) => tab.title || translate("recoveredTab"), [translate]);

    // The workspace is created only once, so it gets the latest callbacks through a ref.
    const options = React.useRef<WorkspaceOptions>(null);
    options.current = {
        defaultSessionName: () => translate("defaultSession"),
        newTabTitle: number => translate("newTabTitle", undefined, { number }),
        onChange: setState,
        onError: error => notify("error", errorText(error, translate), 0),
        onRecovery: ({ recoveredTabs }) =>
            notify("warning", translate("sessionRecovered", undefined, { count: recoveredTabs }), 0),
        onMixedEol: tab => notify("warning", translate("mixedLineEndings", undefined, { title: tab.title }, false), 10),
        confirm: async question => {
            const [content, okText] = questionTexts(question, translate);
            return await modal.confirm({ title: content, okText, cancelText: translate("cancel") });
        },
        choosePath: async tab => {
            const defaultPath = tab.path ?? (tab.title.includes(".") ? tab.title : `${tabTitle(tab)}.txt`);
            return await save({ defaultPath });
        },
    };

    const openFiles = React.useCallback(async () => {
        try {
            const paths = await open({ multiple: true });
            workspace.current?.openFiles(paths ?? []);
        } catch (error) {
            options.current?.onError(error);
        }
    }, []);

    React.useEffect(() => {
        const element = container.current;
        if (element === null) {
            return;
        }
        let close = () => undefined as void;
        // Deferred, because React's strict mode mounts twice in development and only the second one should open the
        // session.
        const timer = setTimeout(() => {
            const created = monaco.editor.create(element, {
                model: null,
                automaticLayout: true,
                mouseWheelZoom: true,
                // The page has its own menu in the user's language.
                contextmenu: false,
                // Monaco would offer to remove rare line separators, which aren't line endings for anybody else.
                unusualLineTerminators: "off",
            });
            const current = () => options.current as WorkspaceOptions;
            // The files of the tabs may change with any change of the workspace, e.g. when a tab is saved as a file.
            let languageServers: LanguageServers | undefined;
            const newWorkspace = new Workspace(created, {
                defaultSessionName: () => current().defaultSessionName(),
                newTabTitle: number => current().newTabTitle(number),
                onChange: newState => {
                    current().onChange(newState);
                    languageServers?.update();
                },
                onError: error => current().onError(error),
                onRecovery: recovery => current().onRecovery(recovery),
                onMixedEol: tab => current().onMixedEol(tab),
                confirm: question => current().confirm(question),
                choosePath: tab => current().choosePath(tab),
            });
            languageServers = new LanguageServers(model => newWorkspace.pathOf(model));
            workspace.current = newWorkspace;
            setEditor(created);
            void newWorkspace.open();
            void newWorkspace.openPendingFiles();

            // The user may shut down the computer after moving to another program.
            const saveWorkspace = () => void newWorkspace.save().catch(error => current().onError(error));
            const check = () => void newWorkspace.checkFiles();
            window.addEventListener("blur", saveWorkspace);
            window.addEventListener("focus", check);
            const interval = setInterval(check, FILE_CHECK_INTERVAL);
            const listeners = [
                listen("open-files", () => void newWorkspace.openPendingFiles()),
                getCurrentWebview().onDragDropEvent(({ payload }) => {
                    if (payload.type === "drop") {
                        newWorkspace.openFiles(payload.paths);
                    }
                }),
            ];
            close = () => {
                window.removeEventListener("blur", saveWorkspace);
                window.removeEventListener("focus", check);
                clearInterval(interval);
                for (const listener of listeners) {
                    void listener.then(stop => stop());
                }
                workspace.current = null;
                setEditor(undefined);
                languageServers?.dispose();
                newWorkspace.dispose();
                created.dispose();
            };
        });
        return () => {
            clearTimeout(timer);
            close();
        };
    }, []);

    React.useEffect(() => {
        monaco.editor.setTheme(darkMode ? "vs-dark" : "vs");
    }, [darkMode]);

    React.useEffect(() => {
        editor?.updateOptions({
            // Monaco uses its default font when the option is undefined.
            fontFamily: settings.font_family.trim() || undefined,
            fontSize: settings.font_size,
            tabSize: settings.tab_size,
            insertSpaces: settings.insert_spaces,
            wordWrap: settings.word_wrap ? "on" : "off",
            renderWhitespace: settings.show_whitespace ? "all" : "selection",
            minimap: { enabled: settings.minimap },
        });
    }, [editor, settings]);

    const confirmSearch = React.useCallback(
        async (title: string, okText: string) =>
            await modal.confirm({ title, okText, cancelText: translate("cancel") }),
        [modal, translate]
    );
    const search = useSearch({
        editor,
        workspace,
        activePath: active?.path,
        notify,
        translate,
        confirm: confirmSearch,
    });

    const scripts = useScripts({ workspace, translate });
    React.useEffect(() => {
        onScripts(scripts.scripts);
    }, [scripts.scripts, onScripts]);
    // A saved script may have a new name or shortcut in its JSON file.
    const folder = scripts.folder?.replace(/\\/g, "/").toLowerCase();
    const savedScripts = session?.tabs
        .filter(tab => folder !== undefined && tab.path?.replace(/\\/g, "/").toLowerCase().startsWith(`${folder}/`))
        .map(tab => `${tab.path}:${tab.modified}`)
        .join("\n");
    // biome-ignore lint/correctness/useExhaustiveDependencies: refreshed when a script is saved.
    React.useEffect(() => {
        void scripts.refresh();
    }, [savedScripts, scripts.refresh]);

    const indent = settings.insert_spaces ? " ".repeat(settings.tab_size) : "\t";
    const insertDateTime = React.useCallback(() => {
        const selections = editor?.getSelections();
        if (editor === undefined || selections === null || selections === undefined) {
            return;
        }
        const text = new Date().toLocaleString();
        editor.pushUndoStop();
        editor.executeEdits(
            "insertDateTime",
            selections.map(range => ({ range, text, forceMoveMarkers: true }))
        );
        editor.pushUndoStop();
        editor.focus();
    }, [editor]);

    const recent = session?.recent;
    const recentKey = recent?.join("\n");
    // biome-ignore lint/correctness/useExhaustiveDependencies: the array is a new one after every change of any tab.
    React.useEffect(() => {
        onRecentFiles(recent ?? []);
    }, [recentKey, onRecentFiles]);

    const deleteSession = React.useCallback(async () => {
        const confirmed = await modal.confirm({
            title: translate("deleteSessionQuestion", undefined, { name: session?.name }, false),
            content: translate("deleteSessionInfo", undefined, { count: session?.tabs.length }),
            okText: translate("deleteSession"),
            okButtonProps: { danger: true },
            cancelText: translate("cancel"),
        });
        if (confirmed) {
            await workspace.current?.deleteSession();
        }
    }, [modal, translate, session]);

    // ----- Comparing -----

    const tabSide = React.useCallback(
        async (id: string): Promise<DiffSide | undefined> => {
            const found = await workspace.current?.tabText(id);
            return found && { title: tabTitle(found.tab), text: found.text, language: found.language };
        },
        [tabTitle]
    );

    const fileSide = React.useCallback(
        async (path: string, language: string, title: string, encoding?: string): Promise<DiffSide | undefined> => {
            const file = await backend.readFileText(path, encoding);
            if (file.binary) {
                notify("warning", translate("binaryCompare", undefined, { name: title }, false), 10);
                return undefined;
            }
            return { title, text: file.text, language };
        },
        [notify, translate]
    );

    const compare = React.useCallback(
        async (sides: () => Promise<[DiffSide | undefined, DiffSide | undefined] | undefined>) => {
            try {
                const [left, right] = (await sides()) ?? [];
                if (left !== undefined && right !== undefined) {
                    setComparison({ left, right });
                }
            } catch (error) {
                options.current?.onError(error);
            }
        },
        []
    );

    /** Compares the active tab with another tab. */
    const compareTabs = React.useCallback(
        (other: string | undefined) => {
            const current = session?.active;
            if (current === undefined || current === null || other === undefined || other === current) {
                notify("info", translate("noTabToCompare"), 5);
                return;
            }
            void compare(async () => [await tabSide(current), await tabSide(other)]);
        },
        [compare, tabSide, notify, translate, session?.active]
    );

    /** Compares the active tab with its file on the disk. */
    const compareWithFile = React.useCallback(() => {
        const tab = active;
        if (tab?.path === undefined || tab.path === null) {
            return;
        }
        const path = tab.path;
        const title = translate("onDisk", undefined, { name: tabTitle(tab) }, false);
        void compare(async () => [await fileSide(path, tab.language, title, tab.encoding), await tabSide(tab.id)]);
    }, [active, compare, fileSide, tabSide, tabTitle, translate]);

    const compareFiles = React.useCallback(() => {
        void compare(async () => {
            const first = await open({ title: translate("selectFirstFile") });
            if (first === null) {
                return undefined;
            }
            const second = await open({ title: translate("selectSecondFile") });
            if (second === null) {
                return undefined;
            }
            const side = (path: string) => {
                const name = path.split(/[\\/]/).pop() ?? path;
                return fileSide(path, languageOf(name, monaco.languages.getLanguages()), name);
            };
            return [await side(first), await side(second)];
        });
    }, [compare, fileSide, translate]);

    const closeComparison = React.useCallback(() => {
        setComparison(undefined);
        editor?.focus();
    }, [editor]);

    const execute = React.useCallback(
        (key: MenuKeys): boolean => {
            const action = editorActions[key];
            if (action !== undefined) {
                editor?.focus();
                editor?.trigger("menu", action, null);
                return true;
            }
            if (key.startsWith("recent:")) {
                workspace.current?.openFiles([key.slice("recent:".length)]);
                return true;
            }
            if (key.startsWith("script:")) {
                void scripts.run(key.slice("script:".length));
                return true;
            }
            if (key.startsWith("editScript:")) {
                workspace.current?.openFiles([key.slice("editScript:".length)]);
                return true;
            }
            if (key.startsWith("mark:")) {
                const style = Number(key.slice("mark:".length)) as MarkStyle;
                if (editor !== undefined && markOccurrences(editor, style) === undefined) {
                    notify("info", translate("nothingToMark"), 5);
                }
                editor?.focus();
                return true;
            }
            if (key.startsWith("clearMark:") || key === "clearMarksMenu") {
                const name = key.slice("clearMark:".length);
                const style =
                    key === "clearMarksMenu" ? undefined : name === "search" ? "search" : (Number(name) as MarkStyle);
                const model = editor?.getModel();
                if (model) {
                    clearMarks(model, style);
                }
                editor?.focus();
                return true;
            }
            if (key.startsWith("text:")) {
                const command = key.slice("text:".length) as TextCommand;
                if (command === "wrapLines") {
                    setDialog({ kind: "wrapWidth", name: DEFAULT_WRAP_WIDTH });
                } else {
                    void scripts.runText(command, { indent, width: 0 });
                }
                return true;
            }
            const template = newScripts[key];
            if (template !== undefined) {
                setDialog({ kind: "newScript", name: "", template });
                return true;
            }
            const current = workspace.current;
            const commands: Partial<Record<MenuKeys, () => void>> = {
                newTabMenu: () => void current?.addTab(),
                openMenu: () => void openFiles(),
                saveMenu: () => void current?.saveFile(),
                saveAsMenu: () => void current?.saveFileAs(),
                saveAllMenu: () => void current?.saveAllFiles(),
                reloadMenu: () => void current?.reloadFile(),
                closeTabMenu: () => void current?.closeTab(),
                reopenTabMenu: () => void current?.reopenTab(),
                nextTabMenu: () => void current?.activateNeighbor(1),
                previousTabMenu: () => void current?.activateNeighbor(-1),
                goToTabMenu: () => setTabSwitcher(true),
                clearRecentMenu: () => void current?.clearRecent(),
                newSessionMenu: () => setDialog({ kind: "newSession", name: "" }),
                renameSessionMenu: () => setDialog({ kind: "renameSession", name: session?.name ?? "" }),
                deleteSessionMenu: () => void deleteSession(),
                findMenu: () => search.show({ scope: "tab" }),
                replaceMenu: () => search.show({ scope: "tab", replace: true }),
                findInFilesMenu: () => search.show({ scope: "folder" }),
                findNextMenu: () => void search.go(1),
                findPreviousMenu: () => void search.go(-1),
                insertDateTimeMenu: insertDateTime,
                goToLineMenu: () =>
                    setDialog({ kind: "lineNumber", name: "", lines: editor?.getModel()?.getLineCount() }),
                compareRightMenu: () => compareTabs(current?.neighborTab(1)),
                compareLeftMenu: () => compareTabs(current?.neighborTab(-1)),
                compareFileMenu: compareWithFile,
                compareFilesMenu: compareFiles,
                openScriptsFolderMenu: scripts.openFolder,
            };
            commands[key]?.();
            return commands[key] !== undefined;
        },
        [
            editor,
            notify,
            translate,
            openFiles,
            deleteSession,
            session?.name,
            search.show,
            search.go,
            scripts.run,
            scripts.runText,
            scripts.openFolder,
            indent,
            insertDateTime,
            compareTabs,
            compareWithFile,
            compareFiles,
        ]
    );

    React.useImperativeHandle(
        ref,
        () => ({
            execute,
            focus: () => editor?.focus(),
            save: async () => workspace.current?.save(),
            saveAndStop: async () => workspace.current?.saveAndStop(),
        }),
        [execute, editor]
    );

    const onEdit = React.useCallback((target: unknown, action: "add" | "remove") => {
        if (action === "add") {
            void workspace.current?.addTab();
        } else {
            void workspace.current?.closeTab(target as string);
        }
    }, []);

    const onTabSelect = React.useCallback((id: string) => {
        setTabSwitcher(false);
        void workspace.current?.activateTab(id);
    }, []);

    const onDialogOk = React.useCallback(() => {
        if (dialog === undefined || !validDialog(dialog)) {
            return;
        }
        const name = dialog.name.trim();
        setDialog(undefined);
        if (dialog.kind === "lineNumber") {
            const lineNumber = Number(name);
            editor?.setPosition({ lineNumber, column: 1 });
            editor?.revealLineInCenter(lineNumber);
            // As soon as the dialog has closed, so that no key is lost during its animation. The dialog keeps the focus
            // while it is open, so earlier would be too early.
            setTimeout(() => editor?.focus());
        } else if (dialog.kind === "wrapWidth") {
            void scripts.runText("wrapLines", { indent, width: Number(name) });
        } else if (dialog.kind === "newScript") {
            void scripts.create(dialog.template ?? "typescript", name);
        } else if (dialog.kind === "newSession") {
            void workspace.current?.createSession(name);
        } else if (dialog.kind === "renameSession") {
            void workspace.current?.renameSession(name);
        } else if (dialog.tab !== undefined) {
            void workspace.current?.renameTab(dialog.tab, name);
        }
    }, [dialog, editor, scripts.runText, scripts.create, indent]);

    const dialogLabel =
        dialog?.kind === "wrapWidth"
            ? translate("width")
            : dialog?.kind === "lineNumber"
              ? translate("lineRange", undefined, { last: dialog.lines ?? 1 })
              : translate("name");

    /** The menu of the editor, instead of Monaco's own, which is only in English. */
    const editorMenu = React.useMemo(
        (): MenuProps => ({
            items: [
                { key: "undoMenu", label: translate("undo"), extra: "Ctrl+Z" },
                { key: "redoMenu", label: translate("redo"), extra: "Ctrl+Y" },
                { type: "divider" },
                { key: "cutMenu", label: translate("cut"), extra: "Ctrl+X" },
                { key: "copyMenu", label: translate("copy"), extra: "Ctrl+C" },
                { key: "pasteMenu", label: translate("paste"), extra: "Ctrl+V" },
                { type: "divider" },
                { key: "selectAllMenu", label: translate("selectAll"), extra: "Ctrl+A" },
                {
                    key: "markMenu",
                    label: translate("markMenu"),
                    children: [
                        ...MARK_STYLES.map(style => ({
                            key: `mark:${style}`,
                            label: translate("markStyle", undefined, { style }),
                            extra: `Ctrl+${style}`,
                        })),
                        { type: "divider" as const },
                        { key: "clearMarksMenu", label: translate("clearMarks") },
                    ],
                },
                { key: "commentMenu", label: translate("toggleComment") },
            ],
            onClick: ({ key }) => execute(key as MenuKeys),
        }),
        [translate, execute]
    );

    const tabMenu = React.useCallback(
        (tab: TabInfo): MenuProps => {
            const { id, path } = tab;
            const current = () => workspace.current;
            return {
                items: [
                    { key: "close", label: translate("closeTab"), onClick: () => void current()?.closeTab(id) },
                    {
                        key: "closeOthers",
                        label: translate("closeOtherTabs"),
                        onClick: () => void current()?.closeOtherTabs(id),
                    },
                    { type: "divider" },
                    {
                        key: "rename",
                        label: translate("renameTab"),
                        // The title of a file is its name on the disk.
                        disabled: path !== null,
                        onClick: () => setDialog({ kind: "renameTab", name: tab.title, tab: id }),
                    },
                    {
                        key: "copyPath",
                        label: translate("copyPath"),
                        disabled: path === null,
                        onClick: () => void navigator.clipboard.writeText(path ?? ""),
                    },
                    {
                        key: "compare",
                        label: translate("compareWithActive"),
                        disabled: id === session?.active,
                        onClick: () => compareTabs(id),
                    },
                    { type: "divider" },
                    { key: "left", label: translate("moveLeft"), onClick: () => void current()?.moveTab(id, -1) },
                    { key: "right", label: translate("moveRight"), onClick: () => void current()?.moveTab(id, 1) },
                ],
            };
        },
        [translate, compareTabs, session?.active]
    );

    const tabs = React.useMemo(
        () =>
            orderTabs(session?.tabs ?? [], dragOrder).map(tab => ({
                key: tab.id,
                label: (
                    <Dropdown
                        // React passes a click in the menu on to the tab, which would make it active.
                        menu={{ ...tabMenu(tab), onClick: ({ domEvent }) => domEvent.stopPropagation() }}
                        trigger={["contextMenu"]}
                    >
                        <span
                            className="tab-title"
                            title={tab.path ?? undefined}
                        >
                            {tab.path !== null && tab.modified ? "● " : ""}
                            {tabTitle(tab)}
                        </span>
                    </Dropdown>
                ),
            })),
        [session, dragOrder, tabMenu, tabTitle]
    );

    // A drag starts only after the mouse has moved a little, so that clicks still activate and close
    // tabs, and on a touch screen only after a long press, so that the tab bar can still be scrolled.
    const sensors = useSensors(
        useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
        useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } })
    );

    const onDragEnd = React.useCallback(
        ({ active, over }: DragEndEvent) => {
            const keys = orderTabs(session?.tabs ?? [], dragOrder).map(tab => tab.id);
            const from = keys.indexOf(String(active.id));
            const to = over === null ? -1 : keys.indexOf(String(over.id));
            if (from < 0 || to < 0 || from === to) {
                return;
            }
            keys.splice(to, 0, ...keys.splice(from, 1));
            setDragOrder(keys);
            void workspace.current?.moveTabTo(String(active.id), to).finally(() => setDragOrder(undefined));
        },
        [session, dragOrder]
    );

    const renderTabBar = React.useCallback<NonNullable<TabsProps["renderTabBar"]>>(
        (props, DefaultTabBar) => (
            <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                modifiers={[restrictToHorizontalAxis]}
                onDragEnd={onDragEnd}
            >
                <SortableContext
                    items={tabs?.map(tab => tab.key) ?? []}
                    strategy={horizontalListSortingStrategy}
                >
                    <DefaultTabBar {...props}>
                        {(node: React.ReactElement) => (
                            <DraggableTab
                                key={node.key}
                                id={String(node.key)}
                                node={node}
                            />
                        )}
                    </DefaultTabBar>
                </SortableContext>
            </DndContext>
        ),
        [sensors, onDragEnd, tabs]
    );

    const conflict = active && state?.conflicts.get(active.id);

    return (
        <div
            id={id}
            className={classNames("EditorPage", className)}
        >
            {modalContext}
            {scripts.contextHolder}
            <Tabs
                type="editable-card"
                size="small"
                activeKey={session?.active ?? undefined}
                items={tabs}
                renderTabBar={renderTabBar}
                onChange={id => void workspace.current?.activateTab(id)}
                onEdit={onEdit}
                tabBarExtraContent={
                    <Select
                        size="small"
                        className="session"
                        aria-label={translate("session")}
                        value={session?.id}
                        options={state?.sessions.map(({ id, name }) => ({ value: id, label: name }))}
                        onChange={id => void workspace.current?.switchSession(id)}
                    />
                }
            />
            {active !== undefined && conflict === "changed" && (
                <Alert
                    banner
                    type="warning"
                    title={translate("fileChanged")}
                    action={
                        <>
                            <Button
                                size="small"
                                onClick={() => void workspace.current?.reloadFile(active.id)}
                            >
                                {translate("loadFromDisk")}
                            </Button>
                            <Button
                                size="small"
                                onClick={() => void workspace.current?.keepContents(active.id)}
                            >
                                {translate("keepThisText")}
                            </Button>
                        </>
                    }
                />
            )}
            {active !== undefined && conflict === "deleted" && (
                <Alert
                    banner
                    type="warning"
                    title={translate("fileDeleted")}
                    action={
                        <>
                            <Button
                                size="small"
                                onClick={() => void workspace.current?.keepContents(active.id)}
                            >
                                {translate("keepTab")}
                            </Button>
                            <Button
                                size="small"
                                onClick={() => void workspace.current?.closeTab(active.id)}
                            >
                                {translate("closeTab")}
                            </Button>
                        </>
                    }
                />
            )}
            {active?.lossy && (
                <Alert
                    banner
                    type="warning"
                    title={translate("lossyFile", undefined, { encoding: active.encoding })}
                />
            )}
            {search.visible && (
                <SearchPanel
                    id="search-panel"
                    search={search}
                />
            )}
            <div className="editorArea">
                <Dropdown
                    menu={editorMenu}
                    trigger={["contextMenu"]}
                >
                    <div
                        className="editor"
                        ref={container}
                    />
                </Dropdown>
                {comparison !== undefined && (
                    <DiffView
                        id="diff-view"
                        left={comparison.left}
                        right={comparison.right}
                        settings={settings}
                        onClose={closeComparison}
                    />
                )}
            </div>
            <SearchResults
                id="search-results"
                search={search}
            />
            <StatusBar
                id="status-bar"
                editor={editor}
                tab={active}
                onLanguage={language => void workspace.current?.setLanguage(language)}
                onFormat={format => void workspace.current?.setFormat(format)}
                onReopen={encoding => void workspace.current?.reloadFile(undefined, encoding)}
            />
            <TabSwitcher
                id="tab-switcher"
                open={tabSwitcher}
                tabs={session?.tabs ?? []}
                active={session?.active}
                tabTitle={tabTitle}
                onSelect={onTabSelect}
                onClose={() => setTabSwitcher(false)}
                // The editor gets the keys again.
                afterClose={() => editor?.focus()}
            />
            <Modal
                open={dialog !== undefined}
                title={translate(dialog?.kind ?? "newSession")}
                okText={translate("ok")}
                cancelText={translate("cancel")}
                okButtonProps={{ disabled: dialog === undefined || !validDialog(dialog) }}
                onOk={onDialogOk}
                onCancel={() => setDialog(undefined)}
                // The editor gets the keys again.
                afterClose={() => editor?.focus()}
                destroyOnHidden
            >
                <Input
                    autoFocus
                    aria-label={dialogLabel}
                    placeholder={dialogLabel}
                    value={dialog?.name ?? ""}
                    onChange={e => setDialog(value => value && { ...value, name: e.target.value })}
                    onPressEnter={onDialogOk}
                />
            </Modal>
        </div>
    );
};

EditorPage = styled(EditorPage)`
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    .ant-tabs-nav {
        margin-bottom: 0;
    }
    .editorArea {
        position: relative;
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
    }
    .editor {
        flex: 1;
        min-height: 0;
    }
    .SearchMatch {
        background-color: rgba(234, 92, 0, 0.33);
    }
    /* The colours of MARK_COLORS in src/editor/Marks.ts, light enough to read the text on them. */
    .Mark-1 {
        background-color: rgba(0, 255, 255, 0.35);
    }
    .Mark-2 {
        background-color: rgba(255, 128, 0, 0.35);
    }
    .Mark-3 {
        background-color: rgba(255, 255, 0, 0.4);
    }
    .Mark-4 {
        background-color: rgba(128, 0, 255, 0.3);
    }
    .Mark-5 {
        background-color: rgba(0, 128, 0, 0.3);
    }
    .Mark-search {
        background-color: rgba(255, 20, 147, 0.3);
    }
    .SearchArea {
        background-color: rgba(128, 160, 255, 0.15);
    }
    .session {
        min-width: 120px;
        margin-left: 8px;
    }
    .ant-alert-actions .ant-btn {
        margin-left: 8px;
    }
`;

/** A tab of the tab bar that can be dragged to another place; `id` is the key of the tab. */
const DraggableTab = ({ id, node }: { id: string; node: React.ReactElement }) => {
    const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
    const { style } = node.props as { style?: React.CSSProperties };
    // Only the listeners: the attributes would replace the tab's own role and keyboard focus.
    return React.cloneElement(node, {
        ref: setNodeRef,
        style: {
            ...style,
            transform: CSS.Translate.toString(transform),
            transition,
            zIndex: isDragging ? 1 : undefined,
        },
        ...listeners,
    } as React.Attributes);
};

/** Gives the tabs in the order of `order`, if it has the same tabs. */
const orderTabs = (tabs: TabInfo[], order: string[] | undefined) => {
    if (order === undefined || order.length !== tabs.length) {
        return tabs;
    }
    const byId = new Map(tabs.map(tab => [tab.id, tab]));
    const ordered = order.map(id => byId.get(id)).filter(tab => tab !== undefined);
    return ordered.length === tabs.length ? ordered : tabs;
};

const FILE_CHECK_INTERVAL = 3000;

/** The menu items that only run an action of the editor. */
const editorActions: Partial<Record<MenuKeys, string>> = {
    undoMenu: "undo",
    redoMenu: "redo",
    cutMenu: "editor.action.clipboardCutAction",
    copyMenu: "editor.action.clipboardCopyAction",
    pasteMenu: "editor.action.clipboardPasteAction",
    selectAllMenu: "editor.action.selectAll",
    commentMenu: "editor.action.commentLine",
    formatMenu: "editor.action.formatDocument",
    zoomInMenu: "editor.action.fontZoomIn",
    zoomOutMenu: "editor.action.fontZoomOut",
    zoomResetMenu: "editor.action.fontZoomReset",
};

/** The actions the menu and the window can start. */
type EditorHandle = {
    /** Returns `false` if the key isn't for the editor. */
    execute: (key: MenuKeys) => boolean;
    focus: () => void;
    /** Saves everything; rejects if something couldn't be saved. */
    save: () => Promise<void>;
    /** Saves everything and stops editing. If it fails, editing can continue. */
    saveAndStop: () => Promise<void>;
};

/** A dialog that asks for a name, the width of wrapped lines, or a line to go to. */
type NameDialog = {
    kind: "newSession" | "renameSession" | "renameTab" | "newScript" | "wrapWidth" | "lineNumber";
    name: string;
    tab?: string;
    template?: ScriptTemplate;
    /** The number of lines, for going to a line. */
    lines?: number;
};

const DEFAULT_WRAP_WIDTH = "80";

const newScripts: Partial<Record<MenuKeys, ScriptTemplate>> = {
    newTypeScriptScriptMenu: "typescript",
    newCsharpScriptMenu: "csharp",
    newCommandScriptMenu: "command",
};

const validWidth = (text: string) => /^\d+$/.test(text.trim()) && Number(text) > 0;

/** Whether the text of a dialog can be accepted. */
const validDialog = ({ kind, name, lines }: NameDialog) => {
    if (name.trim().length === 0) {
        return false;
    }
    if (kind === "wrapWidth") {
        return validWidth(name);
    }
    if (kind === "lineNumber") {
        return validWidth(name) && Number(name) <= (lines ?? 1);
    }
    return true;
};

const questionTexts = (question: Question, translate: LocalizeFunction) => {
    const { title } = question;
    switch (question.kind) {
        case "large":
            return [translate("openLarge", undefined, { title }, false), translate("openAnyway")];
        case "binary":
            return [translate("openBinary", undefined, { title }, false), translate("openAnyway")];
        case "changed":
            return [translate("saveChanged", undefined, { title }, false), translate("overwrite")];
        case "lossy":
            return [translate("saveLossy", undefined, { title }, false), translate("saveAnyway")];
        case "discard":
            return [translate("discardChanges", undefined, { title }, false), translate("discard")];
        case "unmappable": {
            const characters = [...question.characters].join(" ");
            const { encoding } = question;
            return [
                translate("saveUnmappable", undefined, { title, characters, encoding }, false),
                translate("saveAsUtf8"),
            ];
        }
    }
};

export type { EditorHandle };
export { EditorPage };
