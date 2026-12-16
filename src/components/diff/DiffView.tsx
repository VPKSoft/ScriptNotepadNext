import { faArrowDown, faArrowUp, faRightLeft, faXmark } from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { Button, Checkbox, Tooltip, theme } from "antd";
import classNames from "classnames";
import * as React from "react";
import { styled } from "styled-components";
import { useTranslate } from "../../localization/Localization";
import { monaco } from "../../utilities/app/Monaco";
import type { Settings } from "../../utilities/app/Settings";
import type { CommonProps } from "../Types";

type DiffViewProps = {
    left: DiffSide;
    right: DiffSide;
    settings: Settings;
    onClose: () => void;
} & CommonProps;

/** Compares two texts with Monaco's diff editor. The texts are copies, so they can't be changed here. */
let DiffView = ({ className, id, left, right, settings, onClose }: DiffViewProps) => {
    const { translate } = useTranslate();
    const { token } = theme.useToken();
    const container = React.useRef<HTMLDivElement>(null);
    const [diffEditor, setDiffEditor] = React.useState<monaco.editor.IStandaloneDiffEditor>();
    const [swapped, setSwapped] = React.useState(false);
    const [sideBySide, setSideBySide] = React.useState(true);
    const [ignoreTrimWhitespace, setIgnoreTrimWhitespace] = React.useState(false);
    const [count, setCount] = React.useState<number>();

    const [original, modified] = swapped ? [right, left] : [left, right];

    React.useEffect(() => {
        const element = container.current;
        if (element === null) {
            return;
        }
        const created = monaco.editor.createDiffEditor(element, {
            automaticLayout: true,
            readOnly: true,
            originalEditable: false,
            // The user chooses between side by side and inline.
            useInlineViewWhenSpaceIsLimited: false,
            renderOverviewRuler: true,
            unusualLineTerminators: "off",
        });
        const listener = created.onDidUpdateDiff(() => setCount(created.getLineChanges()?.length));
        setDiffEditor(created);
        return () => {
            listener.dispose();
            const model = created.getModel();
            created.dispose();
            model?.original.dispose();
            model?.modified.dispose();
        };
    }, []);

    React.useEffect(() => {
        if (diffEditor === undefined) {
            return;
        }
        const previous = diffEditor.getModel();
        setCount(undefined);
        diffEditor.setModel({
            original: monaco.editor.createModel(original.text, original.language),
            modified: monaco.editor.createModel(modified.text, modified.language),
        });
        previous?.original.dispose();
        previous?.modified.dispose();
    }, [diffEditor, original, modified]);

    React.useEffect(() => {
        diffEditor?.updateOptions({
            renderSideBySide: sideBySide,
            ignoreTrimWhitespace,
            fontFamily: settings.font_family.trim() || undefined,
            fontSize: settings.font_size,
            wordWrap: settings.word_wrap ? "on" : "off",
            renderWhitespace: settings.show_whitespace ? "all" : "selection",
        });
    }, [diffEditor, sideBySide, ignoreTrimWhitespace, settings]);

    const go = React.useCallback(
        (target: "next" | "previous") => {
            diffEditor?.goToDiff(target);
            diffEditor?.getModifiedEditor().focus();
        },
        [diffEditor]
    );

    React.useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            const dialogs = [...document.querySelectorAll(".ant-modal-wrap")];
            if (dialogs.some(dialog => dialog.getClientRects().length > 0)) {
                return;
            }
            if (event.key === "F7") {
                go(event.shiftKey ? "previous" : "next");
            } else if (event.key === "Escape") {
                onClose();
            } else {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [go, onClose]);

    const status =
        count === undefined
            ? ""
            : count === 0
              ? translate("noDifferences")
              : translate("differenceCount", undefined, { count });

    return (
        <div
            id={id}
            className={classNames("DiffView", className)}
            style={{ backgroundColor: token.colorBgContainer, color: token.colorText }}
        >
            <div className="toolbar">
                <span
                    className="titles"
                    title={`${original.title}\n${modified.title}`}
                >
                    <span className="title">{original.title}</span>
                    <span className="arrow">↔</span>
                    <span className="title">{modified.title}</span>
                </span>
                <span className="count">{status}</span>
                <Tooltip title={`${translate("previousDifference")} (Shift+F7)`}>
                    <Button
                        size="small"
                        aria-label={translate("previousDifference")}
                        icon={<FontAwesomeIcon icon={faArrowUp} />}
                        disabled={count === 0}
                        onClick={() => go("previous")}
                    />
                </Tooltip>
                <Tooltip title={`${translate("nextDifference")} (F7)`}>
                    <Button
                        size="small"
                        aria-label={translate("nextDifference")}
                        icon={<FontAwesomeIcon icon={faArrowDown} />}
                        disabled={count === 0}
                        onClick={() => go("next")}
                    />
                </Tooltip>
                <Tooltip title={translate("swapSides")}>
                    <Button
                        size="small"
                        aria-label={translate("swapSides")}
                        icon={<FontAwesomeIcon icon={faRightLeft} />}
                        onClick={() => setSwapped(value => !value)}
                    />
                </Tooltip>
                <Checkbox
                    checked={sideBySide}
                    onChange={event => setSideBySide(event.target.checked)}
                >
                    {translate("sideBySide")}
                </Checkbox>
                <Checkbox
                    checked={ignoreTrimWhitespace}
                    onChange={event => setIgnoreTrimWhitespace(event.target.checked)}
                >
                    {translate("ignoreTrailingSpaces")}
                </Checkbox>
                <Tooltip title={`${translate("closeComparison")} (Esc)`}>
                    <Button
                        size="small"
                        className="close"
                        aria-label={translate("closeComparison")}
                        icon={<FontAwesomeIcon icon={faXmark} />}
                        onClick={onClose}
                    />
                </Tooltip>
            </div>
            <div
                className="diff"
                ref={container}
            />
        </div>
    );
};

DiffView = styled(DiffView)`
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    z-index: 5;
    .toolbar {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 8px;
        min-width: 0;
    }
    .titles {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex: 1;
        overflow: hidden;
    }
    .title {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 600;
    }
    .count {
        white-space: nowrap;
        opacity: 0.75;
    }
    .diff {
        flex: 1;
        min-height: 0;
    }
`;

/** One of the texts that are compared. */
type DiffSide = {
    title: string;
    text: string;
    language: string;
};

export type { DiffSide };
export { DiffView };
