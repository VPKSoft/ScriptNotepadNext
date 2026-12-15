import * as React from "react";
import { setMarks } from "../../editor/Marks";
import {
    type FileResult,
    type FolderOptions,
    type ListedMatch,
    type Query,
    type ReplaceSummary,
    type SearchHistory,
    type SearchMode,
    type SearchSummary,
    type SkipReason,
    searchBackend,
} from "../../editor/SearchBackend";
import { TabSearch, type TabSearchState } from "../../editor/TabSearch";
import type { Workspace } from "../../editor/Workspace";
import { errorText, type LocalizeFunction } from "../../localization/Localization";
import type { monaco } from "../../utilities/app/Monaco";
import type { useNotify } from "../../utilities/app/Notify";

const HISTORY_LENGTH = 30;
const LIST_UPDATE_INTERVAL = 200;
const MEGABYTE = 1024 * 1024;

export type SearchScope = "tab" | "selection" | "tabs" | "folder" | "folderAndTabs";

export type SearchForm = {
    text: string;
    replacement: string;
    mode: SearchMode;
    matchCase: boolean;
    wholeWord: boolean;
    wrap: boolean;
    /** Whether the replacement is shown and used. */
    replace: boolean;
    scope: SearchScope;
    folder: string;
    filter: string;
    subfolders: boolean;
    hidden: boolean;
    respectIgnore: boolean;
    /** In megabytes. */
    maxSize: number;
};

export type ResultList = {
    query: Query;
    replacement: string | undefined;
    files: FileResult[];
    searched: number;
    /** `undefined` while searching. */
    summary: SearchSummary | undefined;
};

const emptyForm: SearchForm = {
    text: "",
    replacement: "",
    mode: "normal",
    matchCase: false,
    wholeWord: false,
    wrap: true,
    replace: false,
    scope: "tab",
    folder: "",
    filter: "",
    subfolders: true,
    hidden: false,
    respectIgnore: false,
    maxSize: 50,
};

const emptyHistory: SearchHistory = { searches: [], replacements: [], folders: [], filters: [] };

const queryOf = ({ text, mode, matchCase, wholeWord }: SearchForm): Query => ({ text, mode, matchCase, wholeWord });

const folderOf = (form: SearchForm): FolderOptions => ({
    path: form.folder.trim(),
    filter: form.filter,
    subfolders: form.subfolders,
    hidden: form.hidden,
    respectIgnore: form.respectIgnore,
    maxSize: form.maxSize * MEGABYTE,
});

const isFolderScope = (scope: SearchScope) => scope === "folder" || scope === "folderAndTabs";
export const isListScope = (scope: SearchScope) => scope === "tabs" || isFolderScope(scope);
export const usesFolder = isFolderScope;

const remember = (values: string[], value: string) =>
    value === "" ? values : [value, ...values.filter(item => item !== value)].slice(0, HISTORY_LENGTH);

export const fileKey = (file: FileResult) => file.tab ?? file.path ?? file.title;
export const matchKey = (file: FileResult, index: number) => `${fileKey(file)}\n${index}`;

/** Tabs come first in their own order, then the files by their paths. */
const sorted = (files: FileResult[]) => {
    const tabs = files.filter(file => file.tab !== null);
    const others = files.filter(file => file.tab === null);
    return [...tabs, ...others.sort((a, b) => a.title.localeCompare(b.title))];
};

type UseSearchOptions = {
    editor: monaco.editor.IStandaloneCodeEditor | undefined;
    workspace: React.RefObject<Workspace | null>;
    /** The file of the active tab. Its folder is the default one to search. */
    activePath: string | null | undefined;
    notify: ReturnType<typeof useNotify>[1];
    translate: LocalizeFunction;
    confirm: (title: string, okText: string) => Promise<boolean>;
};

/** The state and the actions of searching, shared by the search panel and the list of results. */
export const useSearch = ({ editor, workspace, activePath, notify, translate, confirm }: UseSearchOptions) => {
    const [visible, setVisible] = React.useState(false);
    const [form, setForm] = React.useState(emptyForm);
    const [history, setHistory] = React.useState(emptyHistory);
    const [tabState, setTabState] = React.useState<TabSearchState>();
    const [list, setList] = React.useState<ResultList>();
    const [unchecked, setUnchecked] = React.useState<ReadonlySet<string>>(new Set());
    const [canRevert, setCanRevert] = React.useState(false);
    const [replacing, setReplacing] = React.useState(false);
    const tabSearch = React.useRef<TabSearch>(null);
    const listNumber = React.useRef(0);
    const input = React.useRef<HTMLDivElement>(null);

    const change = React.useCallback((changed: Partial<SearchForm>) => setForm(old => ({ ...old, ...changed })), []);
    const onError = React.useCallback(
        (error: unknown) => notify("error", errorText(error, translate), 10),
        [notify, translate]
    );

    React.useEffect(() => {
        void searchBackend
            .loadHistory()
            .then(loaded => setHistory({ ...emptyHistory, ...loaded }))
            .catch(() => undefined);
        void searchBackend
            .canRevert()
            .then(setCanRevert)
            .catch(() => undefined);
    }, []);

    React.useEffect(() => {
        if (editor === undefined || workspace.current === null) {
            return;
        }
        const created = new TabSearch(editor, workspace.current, setTabState);
        tabSearch.current = created;
        return () => {
            tabSearch.current = null;
            created.dispose();
        };
    }, [editor, workspace]);

    const request = React.useMemo(() => {
        const { replace, replacement, wrap } = form;
        return form.text === ""
            ? undefined
            : { query: queryOf(form), replacement: replace ? replacement : undefined, wrap };
    }, [form]);

    // biome-ignore lint/correctness/useExhaustiveDependencies: a new editor has a new TabSearch, which needs the request.
    React.useEffect(() => {
        tabSearch.current?.set(visible ? request : undefined);
    }, [visible, request, editor]);

    // The selection is forgotten when another tab is shown.
    React.useEffect(() => {
        if (tabState?.limited === false) {
            setForm(old => (old.scope === "selection" ? { ...old, scope: "tab" } : old));
        }
    }, [tabState]);

    const rememberForm = React.useCallback(
        (used: SearchForm) => {
            const next = {
                searches: remember(history.searches, used.text),
                replacements: used.replace ? remember(history.replacements, used.replacement) : history.replacements,
                folders: isFolderScope(used.scope) ? remember(history.folders, used.folder) : history.folders,
                filters: isFolderScope(used.scope) ? remember(history.filters, used.filter) : history.filters,
            };
            setHistory(next);
            void searchBackend.saveHistory(next).catch(onError);
        },
        [history, onError]
    );

    const focusInput = React.useCallback(() => {
        // The panel may not have been drawn yet.
        setTimeout(() => {
            const element = input.current?.querySelector("input");
            element?.focus();
            element?.select();
        });
    }, []);

    const show = React.useCallback(
        (changed: Partial<SearchForm>) => {
            const selection = editor?.getSelection();
            // A selected match is there because of the search text, so the text must not be changed to it.
            const isMatch = visible && (tabState?.current ?? 0) > 0;
            const selected = (!isMatch && selection && editor?.getModel()?.getValueInRange(selection)) || "";
            if (changed.scope !== undefined) {
                tabSearch.current?.limitToSelection(false);
            }
            const folder = activePath?.replace(/[\\/][^\\/]*$/, "") ?? "";
            setForm(old => {
                const next = { ...old, ...changed, folder: old.folder || folder };
                if (isFolderScope(old.scope) && isFolderScope(next.scope)) {
                    next.scope = old.scope;
                }
                // In the other modes special characters of the text would mean something else.
                const usable = next.mode === "normal" || /^[\p{L}\p{N}_ ]+$/u.test(selected);
                if (selected !== "" && selected.length <= 200 && !/[\r\n]/.test(selected) && usable) {
                    next.text = selected;
                }
                return next;
            });
            setVisible(true);
            focusInput();
        },
        [editor, activePath, focusInput, visible, tabState?.current]
    );

    const hide = React.useCallback(() => {
        setVisible(false);
        tabSearch.current?.limitToSelection(false);
        setForm(old => (old.scope === "selection" ? { ...old, scope: "tab" } : old));
        editor?.focus();
    }, [editor]);

    const setScope = React.useCallback(
        (scope: SearchScope) => {
            const limited = tabSearch.current?.limitToSelection(scope === "selection");
            if (scope === "selection" && !limited) {
                notify("info", translate("selectFirst"), 5);
            } else {
                change({ scope });
            }
        },
        [change, notify, translate]
    );

    const go = React.useCallback(
        async (step: 1 | -1) => {
            if (request === undefined) {
                show({});
                return;
            }
            setVisible(true);
            tabSearch.current?.set(request);
            rememberForm(form);
            await tabSearch.current?.go(step);
        },
        [request, form, rememberForm, show]
    );

    const replaceOne = React.useCallback(async () => {
        rememberForm(form);
        await tabSearch.current?.replace();
    }, [form, rememberForm]);

    const replaceAllInTab = React.useCallback(async () => {
        rememberForm(form);
        const count = (await tabSearch.current?.replaceAll()) ?? 0;
        notify("info", translate("replacedCount", undefined, { count }), 5);
    }, [form, rememberForm, notify, translate]);

    /** Marks the matches in the active tab with the search mark, replacing the earlier ones. */
    const markAll = React.useCallback(async () => {
        if (request === undefined) {
            return;
        }
        rememberForm(form);
        tabSearch.current?.set(request);
        const found = await tabSearch.current?.allMatches();
        if (found !== undefined) {
            const count = setMarks(found.model, "search", found.ranges);
            notify("info", translate("markedCount", undefined, { count }), 5);
        }
    }, [request, form, rememberForm, notify, translate]);

    const findAll = React.useCallback(async () => {
        if (request === undefined) {
            return;
        }
        rememberForm(form);
        const number = ++listNumber.current;
        const { query, replacement } = request;
        const files: FileResult[] = [];
        let searched = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const update = (summary?: SearchSummary) => {
            clearTimeout(timer);
            timer = undefined;
            // A newer search may have been started.
            if (number === listNumber.current) {
                const shown = summary === undefined ? [...files] : sorted(files);
                setList({ query, replacement, files: shown, searched: summary?.searched ?? searched, summary });
            }
        };
        setUnchecked(new Set());
        update();
        try {
            await workspace.current?.flush();
            const { scope } = form;
            const folder = isFolderScope(scope) ? folderOf(form) : undefined;
            const search = { tabs: scope !== "folder", folder, query, replacement };
            const summary = await searchBackend.searchList(search, batch => {
                files.push(...batch.files);
                searched = batch.searched;
                timer ??= setTimeout(update, LIST_UPDATE_INTERVAL);
            });
            update(summary);
        } catch (error) {
            clearTimeout(timer);
            if (number === listNumber.current) {
                setList(undefined);
                onError(error);
            }
        }
    }, [request, form, rememberForm, workspace, onError]);

    const cancel = React.useCallback(() => void searchBackend.cancel("list"), []);

    const closeList = React.useCallback(() => {
        listNumber.current++;
        cancel();
        setList(undefined);
    }, [cancel]);

    const open = React.useCallback(
        async (file: FileResult, match: ListedMatch) => {
            const current = workspace.current;
            if (current === null || list === undefined) {
                return;
            }
            if (file.tab !== null) {
                await current.activateTab(file.tab);
            }
            // The tab may have been closed after the search.
            if (file.tab === null || current.activeTab !== file.tab) {
                if (file.path === null) {
                    notify("info", translate("matchGone"), 5);
                    return;
                }
                if (!(await current.showFile(file.path))) {
                    return;
                }
            }
            // The text may have changed after the search, so find the place again.
            try {
                const place = [match.startLine, match.startColumn] as [number, number];
                if (!(await tabSearch.current?.goToNearest(list.query, place))) {
                    notify("info", translate("matchGone"), 5);
                }
            } catch (error) {
                onError(error);
            }
            editor?.focus();
        },
        [list, workspace, editor, notify, translate, onError]
    );

    const showSummary = React.useCallback(
        (message: string, { skipped }: Pick<ReplaceSummary, "skipped">) => {
            const explain = (reason: SkipReason) => {
                switch (reason.kind) {
                    case "changed":
                        return translate("skippedChanged");
                    case "opened":
                        return translate("skippedOpened");
                    case "lossy":
                        return translate("skippedLossy");
                    case "unmappable":
                        return translate("skippedUnmappable", undefined, { characters: reason.characters }, false);
                    case "error":
                        return reason.message;
                }
            };
            notify("success", message, 10);
            for (const { path, reason } of skipped.slice(0, 5)) {
                notify("warning", `${path}: ${explain(reason)}`, 0);
            }
            if (skipped.length > 5) {
                notify("warning", translate("skippedMore", undefined, { count: skipped.length - 5 }), 0);
            }
        },
        [notify, translate]
    );

    /** The search has been changed after the list was made, so the list doesn't show what would be replaced. */
    const outdated =
        list !== undefined &&
        (JSON.stringify(list.query) !== JSON.stringify(request?.query) || list.replacement !== request?.replacement);

    const selectedCount = React.useMemo(
        () =>
            list === undefined ? 0 : list.files.reduce((sum, file) => sum + file.matches.length, 0) - unchecked.size,
        [list, unchecked]
    );

    const replaceInList = React.useCallback(async () => {
        const current = workspace.current;
        if (list?.summary === undefined || list.replacement === undefined || current === null) {
            return;
        }
        const { query, replacement } = list;
        const targets = list.files
            .map(file => ({ file, selected: [...file.matches.keys()].filter(i => !unchecked.has(matchKey(file, i))) }))
            .filter(({ selected }) => selected.length > 0);
        const onDisk = targets.filter(({ file }) => file.tab === null);
        const question = translate("replaceQuestion", undefined, {
            matches: selectedCount,
            files: targets.length,
            disk: onDisk.length,
        });
        if (!(await confirm(question, translate("replace")))) {
            return;
        }
        setReplacing(true);
        try {
            const result: ReplaceSummary = { files: 0, matches: 0, skipped: [] };
            for (const { file, selected } of targets) {
                if (file.tab !== null) {
                    const count = await current.replaceInTab(file.tab, {
                        hash: file.hash,
                        selected,
                        query,
                        replacement,
                    });
                    if (count === undefined) {
                        result.skipped.push({ path: file.title, reason: { kind: "changed" } });
                    } else {
                        result.files++;
                        result.matches += count;
                    }
                }
            }
            if (onDisk.length > 0) {
                const files = onDisk.map(({ file, selected }) => ({
                    path: file.path as string,
                    hash: file.hash,
                    selected,
                }));
                const replaced = await searchBackend.replaceInFiles(files, query, replacement);
                result.files += replaced.files;
                result.matches += replaced.matches;
                result.skipped.push(...replaced.skipped);
                setCanRevert(await searchBackend.canRevert());
            }
            setList(undefined);
            const { matches, files } = result;
            showSummary(translate("replacedInFiles", undefined, { matches, files }), result);
            void current.checkFiles();
        } catch (error) {
            onError(error);
        } finally {
            setReplacing(false);
        }
    }, [list, unchecked, selectedCount, workspace, confirm, translate, showSummary, onError]);

    const revert = React.useCallback(async () => {
        if (!(await confirm(translate("revertQuestion"), translate("revertReplace")))) {
            return;
        }
        try {
            const result = await searchBackend.revert();
            showSummary(translate("revertedFiles", undefined, { files: result.files }), result);
            setCanRevert(await searchBackend.canRevert());
            void workspace.current?.checkFiles();
        } catch (error) {
            onError(error);
        }
    }, [confirm, translate, showSummary, workspace, onError]);

    return {
        visible,
        form,
        history,
        tabState,
        list,
        unchecked,
        setUnchecked,
        selectedCount,
        outdated,
        canRevert,
        replacing,
        input,
        change,
        setScope,
        show,
        hide,
        go,
        replaceOne,
        replaceAllInTab,
        markAll,
        findAll,
        cancel,
        closeList,
        open,
        replaceInList,
        revert,
        onError,
    };
};

export type Search = ReturnType<typeof useSearch>;
