import { Button, Dropdown, type MenuProps, Select } from "antd";
import classNames from "classnames";
import * as React from "react";
import { styled } from "styled-components";
import type { Eol, Format, TabInfo } from "../../editor/Backend";
import { useTranslate } from "../../localization/Localization";
import { monaco } from "../../utilities/app/Monaco";
import type { CommonProps } from "../Types";

type StatusBarProps = {
    editor: monaco.editor.IStandaloneCodeEditor | undefined;
    tab: TabInfo | undefined;
    onLanguage: (language: string) => void;
    onFormat: (format: Partial<Format>) => void;
    /** Loads the file again with another encoding. */
    onReopen: (encoding: string) => void;
} & CommonProps;

let StatusBar = ({ className, id, editor, tab, onLanguage, onFormat, onReopen }: StatusBarProps) => {
    const { translate } = useTranslate();
    const [position, setPosition] = React.useState("");

    React.useEffect(() => {
        if (editor === undefined) {
            return;
        }
        const update = () => {
            const selection = editor.getSelection();
            const model = editor.getModel();
            if (selection === null || model === null) {
                setPosition("");
                return;
            }
            const { positionLineNumber: line, positionColumn: column } = selection;
            const selected = model.getValueLengthInRange(selection);
            const count = selected === 0 ? "" : ` (${translate("selectedCharacters", undefined, { count: selected })})`;
            setPosition(translate("cursorPosition", undefined, { line, column }) + count);
        };
        update();
        const listeners = [editor.onDidChangeCursorSelection(update), editor.onDidChangeModel(update)];
        return () => {
            for (const listener of listeners) {
                listener.dispose();
            }
        };
    }, [editor, translate]);

    const languages = React.useMemo(
        () =>
            monaco.languages
                .getLanguages()
                .map(({ id, aliases }) => ({ value: id, label: aliases?.[0] ?? id }))
                .sort((a, b) => a.label.localeCompare(b.label)),
        []
    );

    const hasFile = tab !== undefined && tab.path !== null;
    const encodingMenu = React.useMemo((): MenuProps => {
        const formats = encodings.flatMap(encoding =>
            encoding === "UTF-8"
                ? [
                      { encoding, bom: false },
                      { encoding, bom: true },
                  ]
                : [{ encoding, bom: encoding.startsWith("UTF-16") }]
        );
        return {
            className: "EncodingMenu",
            items: [
                {
                    key: "reopen",
                    label: translate("reopenWithEncoding"),
                    popupClassName: "EncodingList",
                    disabled: !hasFile,
                    children: encodings.map(encoding => ({
                        key: `reopen-${encoding}`,
                        label: encoding,
                        onClick: () => onReopen(encoding),
                    })),
                },
                {
                    key: "save",
                    label: translate("saveWithEncoding"),
                    popupClassName: "EncodingList",
                    children: formats.map(format => ({
                        key: `save-${encodingName(format)}`,
                        label: encodingName(format),
                        onClick: () => onFormat(format),
                    })),
                },
            ],
        };
    }, [translate, hasFile, onReopen, onFormat]);

    return (
        <div
            id={id}
            className={classNames("StatusBar", className)}
        >
            <span
                className="path"
                title={tab?.path ?? undefined}
            >
                {tab?.path}
            </span>
            <span className="position">{position}</span>
            {tab !== undefined && (
                <>
                    <Select
                        className="language"
                        size="small"
                        variant="borderless"
                        showSearch={{ optionFilterProp: "label" }}
                        popupMatchSelectWidth={false}
                        aria-label={translate("textLanguage")}
                        value={tab.language}
                        options={languages}
                        onChange={onLanguage}
                    />
                    <Select
                        className="eol"
                        size="small"
                        variant="borderless"
                        aria-label={translate("lineEnding")}
                        value={tab.eol}
                        options={eolOptions}
                        onChange={eol => onFormat({ eol })}
                    />
                    <Dropdown
                        menu={encodingMenu}
                        trigger={["click"]}
                    >
                        <Button
                            className="encoding"
                            size="small"
                            type="text"
                            aria-label={translate("encoding")}
                        >
                            {encodingName(tab)}
                        </Button>
                    </Dropdown>
                </>
            )}
        </div>
    );
};

StatusBar = styled(StatusBar)`
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 2px 0;
    font-size: 12px;
    .path {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .position {
        white-space: nowrap;
    }
    .language {
        min-width: 110px;
    }
    .eol {
        min-width: 70px;
    }
`;

/** The names in the WHATWG Encoding Standard. */
const encodings = [
    "UTF-8",
    "UTF-16LE",
    "UTF-16BE",
    "windows-1252",
    "ISO-8859-15",
    "macintosh",
    "windows-1250",
    "ISO-8859-2",
    "windows-1257",
    "ISO-8859-4",
    "ISO-8859-13",
    "ISO-8859-10",
    "windows-1251",
    "KOI8-R",
    "KOI8-U",
    "IBM866",
    "windows-1253",
    "windows-1254",
    "windows-1255",
    "windows-1256",
    "Shift_JIS",
    "EUC-JP",
    "GBK",
    "gb18030",
    "Big5",
    "EUC-KR",
];

const eolOptions: { value: Eol; label: string }[] = [
    { value: "crlf", label: "CRLF" },
    { value: "lf", label: "LF" },
    { value: "cr", label: "CR" },
];

const encodingName = ({ encoding, bom }: Pick<Format, "encoding" | "bom">) =>
    bom && encoding === "UTF-8" ? `${encoding} BOM` : encoding;

export { StatusBar };
