import { ArrowDownOutlined, ArrowUpOutlined, CloseOutlined, FolderOpenOutlined } from "@ant-design/icons";
import { open } from "@tauri-apps/plugin-dialog";
import { AutoComplete, Button, Checkbox, InputNumber, Select } from "antd";
import classNames from "classnames";
import * as React from "react";
import { styled } from "styled-components";
import type { SearchMode } from "../../editor/SearchBackend";
import { type LocalizationNames, useTranslate } from "../../localization/Localization";
import type { CommonProps } from "../Types";
import { isListScope, type Search, type SearchForm, type SearchScope, usesFolder } from "./UseSearch";

type SearchPanelProps = { search: Search } & CommonProps;

let SearchPanel = ({ className, id, search }: SearchPanelProps) => {
    const { translate } = useTranslate();
    const { form, history, tabState, change, onError } = search;
    const listScope = isListScope(form.scope);
    const searching = search.list !== undefined && search.list.summary === undefined;

    const onKeyDown = (event: React.KeyboardEvent) => {
        if (event.key === "Escape") {
            event.stopPropagation();
            search.hide();
        }
    };

    const onSearchKey = (event: React.KeyboardEvent) => {
        if (event.key === "Enter") {
            event.preventDefault();
            void (listScope ? search.findAll() : search.go(event.shiftKey ? -1 : 1));
        }
    };

    const onReplaceKey = (event: React.KeyboardEvent) => {
        if (event.key === "Enter") {
            event.preventDefault();
            void (listScope ? search.findAll() : search.replaceOne());
        }
    };

    const chooseFolder = React.useCallback(async () => {
        try {
            const folder = await open({ directory: true, defaultPath: form.folder || undefined });
            if (folder !== null) {
                change({ folder });
            }
        } catch (error) {
            onError(error);
        }
    }, [form.folder, change, onError]);

    const box = (key: keyof SearchForm, name: LocalizationNames) => (
        <Checkbox
            checked={form[key] as boolean}
            onChange={e => change({ [key]: e.target.checked })}
        >
            {translate(name)}
        </Checkbox>
    );

    const text = (
        key: "text" | "replacement" | "folder" | "filter",
        name: LocalizationNames,
        values: string[],
        onKey?: (event: React.KeyboardEvent) => void
    ) => (
        <AutoComplete
            className={classNames("text", key)}
            size="small"
            aria-label={translate(name)}
            placeholder={translate(name)}
            value={form[key]}
            options={toOptions(values)}
            showSearch={{
                filterOption: (typed, option) => option?.value !== typed && option?.value.startsWith(typed) === true,
            }}
            defaultActiveFirstOption={false}
            onChange={value => change({ [key]: value ?? "" })}
            onKeyDown={onKey}
        />
    );

    const count = () => {
        if (form.text === "" || tabState === undefined) {
            return "";
        }
        if (tabState.error !== undefined) {
            return tabState.error;
        }
        if (listScope) {
            return "";
        }
        const total = `${tabState.count}${tabState.truncated ? "+" : ""}`;
        return tabState.count === 0
            ? translate("noMatches")
            : translate("matchNumber", undefined, { current: tabState.current || "–", total });
    };

    const listNeedsFolder = usesFolder(form.scope) && form.folder.trim() === "";

    return (
        <search
            id={id}
            className={classNames("SearchPanel", className)}
            onKeyDown={onKeyDown}
        >
            <div
                className="row"
                ref={search.input}
            >
                {text("text", "searchText", history.searches, onSearchKey)}
                <Select
                    size="small"
                    className="mode"
                    popupMatchSelectWidth={false}
                    aria-label={translate("searchMode")}
                    value={form.mode}
                    options={modes.map(([value, name]) => ({ value, label: translate(name) }))}
                    onChange={mode => change({ mode })}
                />
                <Select
                    size="small"
                    className="scope"
                    popupMatchSelectWidth={false}
                    aria-label={translate("searchScope")}
                    value={form.scope}
                    options={scopes.map(([value, name]) => ({ value, label: translate(name) }))}
                    onChange={search.setScope}
                />
                {listScope ? (
                    <>
                        <Button
                            size="small"
                            type="primary"
                            className="find-all"
                            disabled={form.text === "" || listNeedsFolder}
                            onClick={() => void search.findAll()}
                        >
                            {translate("findAll")}
                        </Button>
                        {searching && (
                            <Button
                                size="small"
                                className="cancel"
                                onClick={search.cancel}
                            >
                                {translate("stop")}
                            </Button>
                        )}
                    </>
                ) : (
                    <>
                        <Button
                            size="small"
                            icon={<ArrowUpOutlined />}
                            aria-label={translate("findPrevious")}
                            title={translate("findPrevious")}
                            onClick={() => void search.go(-1)}
                        />
                        <Button
                            size="small"
                            icon={<ArrowDownOutlined />}
                            aria-label={translate("findNext")}
                            title={translate("findNext")}
                            onClick={() => void search.go(1)}
                        />
                        <Button
                            size="small"
                            className="mark-all"
                            disabled={form.text === ""}
                            onClick={() => void search.markAll()}
                        >
                            {translate("markAll")}
                        </Button>
                    </>
                )}
                <span
                    className={classNames("count", { error: tabState?.error !== undefined })}
                    title={count()}
                >
                    {count()}
                </span>
                <Button
                    size="small"
                    type="text"
                    icon={<CloseOutlined />}
                    aria-label={translate("close")}
                    onClick={search.hide}
                />
            </div>
            {form.replace && (
                <div className="row">
                    {text("replacement", "replaceWith", history.replacements, onReplaceKey)}
                    {!listScope && (
                        <>
                            <Button
                                size="small"
                                className="replace-one"
                                disabled={form.text === ""}
                                onClick={() => void search.replaceOne()}
                            >
                                {translate("replace")}
                            </Button>
                            <Button
                                size="small"
                                className="replace-all"
                                disabled={form.text === ""}
                                onClick={() => void search.replaceAllInTab()}
                            >
                                {translate("replaceAll")}
                            </Button>
                        </>
                    )}
                    {search.canRevert && (
                        <Button
                            size="small"
                            className="revert"
                            onClick={() => void search.revert()}
                        >
                            {translate("revertReplace")}
                        </Button>
                    )}
                </div>
            )}
            {usesFolder(form.scope) && (
                <div className="row">
                    {text("folder", "folder", history.folders, onSearchKey)}
                    <Button
                        size="small"
                        icon={<FolderOpenOutlined />}
                        aria-label={translate("chooseFolder")}
                        title={translate("chooseFolder")}
                        onClick={() => void chooseFolder()}
                    />
                    {text("filter", "fileFilter", history.filters, onSearchKey)}
                    <span>{translate("maxFileSize")}</span>
                    <InputNumber
                        size="small"
                        className="max-size"
                        min={1}
                        max={256}
                        precision={0}
                        aria-label={translate("maxFileSize")}
                        value={form.maxSize}
                        onChange={value => value !== null && change({ maxSize: value })}
                    />
                </div>
            )}
            <div className="row">
                {box("matchCase", "matchCase")}
                {box("wholeWord", "wholeWord")}
                {!listScope && box("wrap", "wrapAround")}
                {box("replace", "replace")}
                {usesFolder(form.scope) && (
                    <>
                        {box("subfolders", "subfolders")}
                        {box("hidden", "hiddenFiles")}
                        {box("respectIgnore", "respectIgnore")}
                    </>
                )}
            </div>
        </search>
    );
};

SearchPanel = styled(SearchPanel)`
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px 0;
    .row {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .text {
        flex: 1;
        max-width: 480px;
        min-width: 120px;
    }
    .mode,
    .scope {
        min-width: 130px;
    }
    .max-size {
        width: 70px;
    }
    .count {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .error {
        color: #ff4d4f;
    }
`;

const modes: [SearchMode, LocalizationNames][] = [
    ["normal", "modeNormal"],
    ["extended", "modeExtended"],
    ["wildcard", "modeWildcard"],
    ["regex", "modeRegex"],
];

const scopes: [SearchScope, LocalizationNames][] = [
    ["tab", "scopeTab"],
    ["selection", "scopeSelection"],
    ["tabs", "scopeTabs"],
    ["folder", "scopeFolder"],
    ["folderAndTabs", "scopeFolderAndTabs"],
];

const toOptions = (values: string[]) => values.map(value => ({ value }));

export { SearchPanel };
