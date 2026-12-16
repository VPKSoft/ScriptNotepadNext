import { CloseOutlined } from "@ant-design/icons";
import { Button, Spin, Tree, type TreeDataNode } from "antd";
import classNames from "classnames";
import * as React from "react";
import { styled } from "styled-components";
import type { FileResult, ListedMatch } from "../../editor/SearchBackend";
import { useTranslate } from "../../localization/Localization";
import type { CommonProps } from "../Types";
import { fileKey, matchKey, type Search } from "./UseSearch";

type SearchResultsProps = { search: Search } & CommonProps;

let SearchResults = ({ className, id, search }: SearchResultsProps) => {
    const { translate } = useTranslate();
    const { list, unchecked, setUnchecked } = search;
    const [collapsed, setCollapsed] = React.useState<ReadonlySet<React.Key>>(new Set());
    const files = list?.files;
    const replacing = list?.replacement !== undefined;

    const nodes = React.useMemo(
        (): Node[] =>
            files?.map(file => ({
                key: fileKey(file),
                file,
                title: (
                    <span title={file.path ?? undefined}>
                        <b>{file.title || translate("recoveredTab")}</b> ({file.matches.length})
                    </span>
                ),
                children: file.matches.map((match, index) => ({
                    key: matchKey(file, index),
                    file,
                    match,
                    isLeaf: true,
                    title: (
                        <span className="match">
                            <span className="line">{match.startLine}</span>
                            {match.before}
                            {match.replacement === null ? (
                                <mark>{match.text}</mark>
                            ) : (
                                <>
                                    <del>{match.text}</del>
                                    <ins>{match.replacement}</ins>
                                </>
                            )}
                            {match.after}
                        </span>
                    ),
                })),
            })) ?? [],
        [files, translate]
    );

    const keys = React.useMemo(() => nodes.flatMap(node => node.children?.map(child => child.key) ?? []), [nodes]);
    const checkedKeys = React.useMemo(() => keys.filter(key => !unchecked.has(key as string)), [keys, unchecked]);
    const expandedKeys = React.useMemo(
        () => nodes.map(node => node.key).filter(key => !collapsed.has(key)),
        [nodes, collapsed]
    );

    if (list === undefined) {
        return null;
    }

    const { summary } = list;
    const status = () => {
        const numbers = { matches: keys.length, files: list.files.length, searched: list.searched };
        const parts = [translate("searchStatus", undefined, numbers)];
        if (summary?.truncated) {
            parts.push(translate("searchTruncated"));
        }
        if (summary?.cancelled) {
            parts.push(translate("searchStopped"));
        }
        if (search.form.replace && search.outdated) {
            parts.push(translate("searchOutdated"));
        }
        return parts.join(" ");
    };

    return (
        <div
            id={id}
            className={classNames("SearchResults", className)}
        >
            <div className="header">
                {summary === undefined && <Spin size="small" />}
                <span className="status">{status()}</span>
                {summary !== undefined && summary.errors.length > 0 && (
                    <span
                        className="errors"
                        title={summary.errors.join("\n")}
                    >
                        {translate("searchErrors", undefined, { count: summary.errors.length })}
                    </span>
                )}
                {replacing && (
                    <Button
                        size="small"
                        type="primary"
                        className="replace-selected"
                        loading={search.replacing}
                        disabled={summary === undefined || search.outdated || search.selectedCount === 0}
                        onClick={() => void search.replaceInList()}
                    >
                        {translate("replaceSelected", undefined, { count: search.selectedCount })}
                    </Button>
                )}
                <Button
                    size="small"
                    type="text"
                    icon={<CloseOutlined />}
                    aria-label={translate("close")}
                    onClick={search.closeList}
                />
            </div>
            <Tree<Node>
                blockNode
                height={HEIGHT}
                checkable={replacing}
                treeData={nodes}
                checkedKeys={checkedKeys}
                expandedKeys={expandedKeys}
                selectedKeys={[]}
                onExpand={expanded => {
                    const open = new Set(expanded);
                    setCollapsed(new Set(nodes.map(node => node.key).filter(key => !open.has(key))));
                }}
                onCheck={checked => {
                    const selected = new Set(Array.isArray(checked) ? checked : checked.checked);
                    setUnchecked(new Set(keys.filter(key => !selected.has(key)) as string[]));
                }}
                onSelect={(_, { node }) => {
                    const match = node.match ?? node.file.matches[0];
                    void search.open(node.file, match);
                }}
            />
        </div>
    );
};

SearchResults = styled(SearchResults)`
    border-top: 1px solid rgba(128, 128, 128, 0.4);
    .header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 0;
    }
    .status {
        flex: 1;
    }
    .errors {
        color: #faad14;
        cursor: help;
    }
    .ant-tree {
        min-height: ${() => HEIGHT}px;
    }
    .match {
        font-family: Consolas, "Courier New", monospace;
        white-space: pre;
    }
    .line {
        display: inline-block;
        min-width: 48px;
        padding-right: 12px;
        text-align: right;
        opacity: 0.6;
    }
    mark {
        color: inherit;
        background-color: rgba(234, 92, 0, 0.33);
    }
    del {
        background-color: rgba(255, 0, 0, 0.2);
    }
    ins {
        text-decoration: none;
        background-color: rgba(0, 160, 0, 0.25);
    }
`;

const HEIGHT = 240;

type Node = TreeDataNode & { file: FileResult; match?: ListedMatch; children?: Node[] };

export { SearchResults };
