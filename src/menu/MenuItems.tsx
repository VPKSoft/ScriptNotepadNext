import type { IconProp } from "@fortawesome/fontawesome-svg-core";
import {
    faArrowDown,
    faArrowDownAZ,
    faArrowLeft,
    faArrowRight,
    faArrowUp,
    faArrowUpZA,
    faCalendarDays,
    faCircleQuestion,
    faClockRotateLeft,
    faCode,
    faCodeCompare,
    faCopy,
    faDoorOpen,
    faEraser,
    faEye,
    faFile,
    faFileCode,
    faFilePen,
    faFloppyDisk,
    faFolderOpen,
    faFolderTree,
    faFont,
    faGear,
    faHighlighter,
    faICursor,
    faIndent,
    faInfo,
    faLayerGroup,
    faListOl,
    faMagnifyingGlass,
    faMagnifyingGlassMinus,
    faMagnifyingGlassPlus,
    faPaste,
    faPen,
    faPenToSquare,
    faPlus,
    faRightLeft,
    faRotate,
    faRotateLeft,
    faRotateRight,
    faScissors,
    faScroll,
    faSquare,
    faSquareCheck,
    faTerminal,
    faTrash,
    faXmark,
} from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { type } from "@tauri-apps/plugin-os";
import * as React from "react";
import { MARK_COLORS, MARK_STYLES, type MarkStyle } from "../editor/Marks";
import type { LocalizeFunction } from "../localization/Localization";
import type { Script } from "../scripts/ScriptBackend";
import type { TextCommand } from "../scripts/TextCommands";
import type { Settings } from "../utilities/app/Settings";
import type { MenuItems } from "./AppMenu";

/** Mobile systems can only run TypeScript and JavaScript scripts. */
const programs = type() !== "ios" && type() !== "android";

const textItem = (localize: LocalizeFunction | undefined, command: TextCommand, label: string) => ({
    key: `text:${command}` as const,
    label: localize?.(command) ?? label,
});

export const appMenuItems = (
    localize: LocalizeFunction | undefined,
    recent: string[],
    view: Pick<Settings, "word_wrap" | "show_whitespace" | "minimap">,
    scripts: Script[] = []
): MenuItems => [
    {
        key: "fileMenu",
        label: localize?.("fileMenu") ?? "File",
        icon: <FontAwesomeIcon icon={faFile as IconProp} />,
        children: [
            {
                key: "newTabMenu",
                label: localize?.("newTab") ?? "New tab",
                icon: <FontAwesomeIcon icon={faPlus as IconProp} />,
                extra: "Ctrl+N",
            },
            {
                key: "openMenu",
                label: localize?.("open") ?? "Open…",
                icon: <FontAwesomeIcon icon={faFolderOpen as IconProp} />,
                extra: "Ctrl+O",
            },
            {
                key: "recentMenu",
                label: localize?.("recentFiles") ?? "Recent files",
                icon: <FontAwesomeIcon icon={faClockRotateLeft as IconProp} />,
                disabled: recent.length === 0,
                children: [
                    ...recent.map(path => ({ key: `recent:${path}`, label: path })),
                    { type: "divider" as const },
                    { key: "clearRecentMenu", label: localize?.("clearRecent") ?? "Clear the list" },
                ],
            },
            {
                type: "divider",
            },
            {
                key: "saveMenu",
                label: localize?.("save") ?? "Save",
                icon: <FontAwesomeIcon icon={faFloppyDisk as IconProp} />,
                extra: "Ctrl+S",
            },
            {
                key: "saveAsMenu",
                label: localize?.("saveAs") ?? "Save as…",
                icon: <FontAwesomeIcon icon={faFilePen as IconProp} />,
                extra: "Ctrl+Shift+S",
            },
            {
                key: "saveAllMenu",
                label: localize?.("saveAll") ?? "Save all",
                icon: <FontAwesomeIcon icon={faCopy as IconProp} />,
            },
            {
                key: "reloadMenu",
                label: localize?.("reloadFile") ?? "Load again from the disk",
                icon: <FontAwesomeIcon icon={faRotate as IconProp} />,
            },
            {
                type: "divider",
            },
            {
                key: "closeTabMenu",
                label: localize?.("closeTab") ?? "Close tab",
                icon: <FontAwesomeIcon icon={faXmark as IconProp} />,
                extra: "Ctrl+W",
            },
            {
                key: "reopenTabMenu",
                label: localize?.("reopenTab") ?? "Reopen closed tab",
                icon: <FontAwesomeIcon icon={faRotateLeft as IconProp} />,
                extra: "Ctrl+Shift+T",
            },
            {
                key: "nextTabMenu",
                label: localize?.("nextTab") ?? "Next tab",
                icon: <FontAwesomeIcon icon={faArrowRight as IconProp} />,
                extra: "Ctrl+Tab",
            },
            {
                key: "previousTabMenu",
                label: localize?.("previousTab") ?? "Previous tab",
                icon: <FontAwesomeIcon icon={faArrowLeft as IconProp} />,
                extra: "Ctrl+Shift+Tab",
            },
            {
                key: "goToTabMenu",
                label: localize?.("goToTab") ?? "Go to tab…",
                icon: <FontAwesomeIcon icon={faMagnifyingGlass as IconProp} />,
                extra: "Ctrl+E",
            },
            {
                type: "divider",
            },
            {
                key: "preferencesMenu",
                label: localize?.("preferences") ?? "Preferences",
                icon: <FontAwesomeIcon icon={faGear as IconProp} />,
            },
            {
                type: "divider",
            },
            {
                key: "exitMenu",
                label: localize?.("exitMenu") ?? "Exit",
                icon: <FontAwesomeIcon icon={faDoorOpen as IconProp} />,
            },
        ],
    },
    {
        key: "editMenu",
        label: localize?.("editMenu") ?? "Edit",
        icon: <FontAwesomeIcon icon={faPenToSquare as IconProp} />,
        children: [
            {
                key: "undoMenu",
                label: localize?.("undo") ?? "Undo",
                icon: <FontAwesomeIcon icon={faRotateLeft as IconProp} />,
                extra: "Ctrl+Z",
            },
            {
                key: "redoMenu",
                label: localize?.("redo") ?? "Redo",
                icon: <FontAwesomeIcon icon={faRotateRight as IconProp} />,
                extra: "Ctrl+Y",
            },
            {
                type: "divider",
            },
            {
                key: "cutMenu",
                label: localize?.("cut") ?? "Cut",
                icon: <FontAwesomeIcon icon={faScissors as IconProp} />,
                extra: "Ctrl+X",
            },
            {
                key: "copyMenu",
                label: localize?.("copy") ?? "Copy",
                icon: <FontAwesomeIcon icon={faCopy as IconProp} />,
                extra: "Ctrl+C",
            },
            {
                key: "pasteMenu",
                label: localize?.("paste") ?? "Paste",
                icon: <FontAwesomeIcon icon={faPaste as IconProp} />,
                extra: "Ctrl+V",
            },
            {
                key: "selectAllMenu",
                label: localize?.("selectAll") ?? "Select all",
                icon: <FontAwesomeIcon icon={faICursor as IconProp} />,
                extra: "Ctrl+A",
            },
            {
                type: "divider",
            },
            {
                key: "findMenu",
                label: localize?.("find") ?? "Find",
                icon: <FontAwesomeIcon icon={faMagnifyingGlass as IconProp} />,
                extra: "Ctrl+F",
            },
            {
                key: "replaceMenu",
                label: localize?.("replace") ?? "Replace",
                icon: <FontAwesomeIcon icon={faRightLeft as IconProp} />,
                extra: "Ctrl+H",
            },
            {
                key: "findInFilesMenu",
                label: localize?.("findInFiles") ?? "Find in files",
                icon: <FontAwesomeIcon icon={faFolderTree as IconProp} />,
                extra: "Ctrl+Shift+F",
            },
            {
                key: "findNextMenu",
                label: localize?.("findNext") ?? "Find next",
                icon: <FontAwesomeIcon icon={faArrowDown as IconProp} />,
                extra: "F3",
            },
            {
                key: "findPreviousMenu",
                label: localize?.("findPrevious") ?? "Find previous",
                icon: <FontAwesomeIcon icon={faArrowUp as IconProp} />,
                extra: "Shift+F3",
            },
            {
                key: "markMenu",
                label: localize?.("markMenu") ?? "Mark",
                icon: <FontAwesomeIcon icon={faHighlighter as IconProp} />,
                children: [
                    ...MARK_STYLES.map(style => ({
                        key: `mark:${style}` as const,
                        label: localize?.("markStyle", undefined, { style }) ?? `With style ${style}`,
                        icon: (
                            <FontAwesomeIcon
                                icon={faSquare as IconProp}
                                color={MARK_COLORS[style]}
                            />
                        ),
                        extra: `Ctrl+${style}`,
                    })),
                    { type: "divider" as const },
                    {
                        key: "clearMarkMenu",
                        label: localize?.("clearMarkStyle") ?? "Clear a style",
                        icon: <FontAwesomeIcon icon={faEraser as IconProp} />,
                        children: [...MARK_STYLES, "search" as const].map(style => ({
                            key: `clearMark:${style}` as const,
                            label:
                                style === "search"
                                    ? (localize?.("searchMarks") ?? "Search marks")
                                    : (localize?.("markStyleName", undefined, { style }) ?? `Style ${style}`),
                            icon: (
                                <FontAwesomeIcon
                                    icon={faSquare as IconProp}
                                    color={MARK_COLORS[style]}
                                />
                            ),
                        })),
                    },
                    {
                        key: "clearMarksMenu",
                        label: localize?.("clearMarks") ?? "Clear all marks",
                        icon: <FontAwesomeIcon icon={faEraser as IconProp} />,
                    },
                ],
            },
            {
                key: "goToLineMenu",
                label: localize?.("goToLine") ?? "Go to line…",
                icon: <FontAwesomeIcon icon={faListOl as IconProp} />,
                extra: "Ctrl+G",
            },
            {
                type: "divider",
            },
            {
                key: "commentMenu",
                label: localize?.("toggleComment") ?? "Toggle comment",
                icon: <FontAwesomeIcon icon={faCode as IconProp} />,
            },
            {
                key: "formatMenu",
                label: localize?.("formatDocument") ?? "Format document",
                icon: <FontAwesomeIcon icon={faIndent as IconProp} />,
                extra: "Shift+Alt+F",
            },
        ],
    },
    {
        key: "textMenu",
        label: localize?.("textMenu") ?? "Text",
        icon: <FontAwesomeIcon icon={faFont as IconProp} />,
        children: [
            {
                key: "sortMenu",
                label: localize?.("sortMenu") ?? "Sort lines",
                icon: <FontAwesomeIcon icon={faArrowDownAZ as IconProp} />,
                children: [
                    textItem(localize, "sortAscending", "Ascending"),
                    textItem(localize, "sortDescending", "Descending"),
                    textItem(localize, "sortAscendingOrdinal", "Ascending by character codes"),
                    textItem(localize, "sortDescendingOrdinal", "Descending by character codes"),
                ],
            },
            {
                ...textItem(localize, "removeDuplicates", "Remove duplicate lines"),
                icon: <FontAwesomeIcon icon={faArrowUpZA as IconProp} />,
            },
            textItem(localize, "wrapLines", "Wrap long lines…"),
            { type: "divider" },
            {
                key: "jsonMenu",
                label: "JSON",
                icon: <FontAwesomeIcon icon={faCode as IconProp} />,
                children: [
                    textItem(localize, "jsonPretty", "Format"),
                    textItem(localize, "jsonCompact", "To one line"),
                ],
            },
            {
                key: "xmlMenu",
                label: "XML",
                icon: <FontAwesomeIcon icon={faCode as IconProp} />,
                children: [textItem(localize, "xmlPretty", "Format"), textItem(localize, "xmlCompact", "To one line")],
            },
            {
                key: "base64Menu",
                label: "Base64",
                children: [
                    textItem(localize, "base64Encode", "Text to Base64"),
                    textItem(localize, "base64Decode", "Base64 to text"),
                ],
            },
            { type: "divider" },
            {
                key: "insertDateTimeMenu",
                label: localize?.("insertDateTime") ?? "Insert date and time",
                icon: <FontAwesomeIcon icon={faCalendarDays as IconProp} />,
            },
        ],
    },
    {
        key: "scriptsMenu",
        label: localize?.("scriptsMenu") ?? "Scripts",
        icon: <FontAwesomeIcon icon={faScroll as IconProp} />,
        children: [
            ...scripts.map(script => ({
                key: `script:${script.path}`,
                label: script.name,
                icon: <FontAwesomeIcon icon={(script.language === "command" ? faTerminal : faFileCode) as IconProp} />,
                extra: script.shortcut ?? undefined,
            })),
            ...(scripts.length > 0
                ? [
                      { type: "divider" as const },
                      {
                          key: "editScriptMenu" as const,
                          label: localize?.("editScript") ?? "Edit script",
                          icon: <FontAwesomeIcon icon={faPenToSquare as IconProp} />,
                          children: scripts.map(script => ({
                              key: `editScript:${script.path}` as const,
                              label: script.name,
                          })),
                      },
                  ]
                : []),
            {
                key: "newScriptMenu",
                label: localize?.("newScript") ?? "New script",
                icon: <FontAwesomeIcon icon={faPlus as IconProp} />,
                children: [
                    { key: "newTypeScriptScriptMenu", label: "TypeScript" },
                    ...(programs
                        ? [
                              {
                                  key: "newCsharpScriptMenu" as const,
                                  label: localize?.("newCsharpScript") ?? "C# (.NET 10)",
                              },
                              {
                                  key: "newCommandScriptMenu" as const,
                                  label: localize?.("newCommandScript") ?? "Command",
                              },
                          ]
                        : []),
                ],
            },
            {
                key: "openScriptsFolderMenu",
                label: localize?.("openScriptsFolder") ?? "Open the scripts folder",
                icon: <FontAwesomeIcon icon={faFolderOpen as IconProp} />,
            },
        ],
    },
    {
        key: "viewMenu",
        label: localize?.("viewMenu") ?? "View",
        icon: <FontAwesomeIcon icon={faEye as IconProp} />,
        children: [
            {
                key: "wordWrapMenu",
                label: localize?.("wordWrap") ?? "Wrap long lines",
                icon: <FontAwesomeIcon icon={(view.word_wrap ? faSquareCheck : faSquare) as IconProp} />,
            },
            {
                key: "whitespaceMenu",
                label: localize?.("showWhitespace") ?? "Show spaces and tabs",
                icon: <FontAwesomeIcon icon={(view.show_whitespace ? faSquareCheck : faSquare) as IconProp} />,
            },
            {
                key: "minimapMenu",
                label: localize?.("minimap") ?? "Minimap",
                icon: <FontAwesomeIcon icon={(view.minimap ? faSquareCheck : faSquare) as IconProp} />,
            },
            {
                type: "divider",
            },
            {
                key: "compareMenu",
                label: localize?.("compareMenu") ?? "Compare",
                icon: <FontAwesomeIcon icon={faCodeCompare as IconProp} />,
                children: [
                    { key: "compareRightMenu", label: localize?.("compareRight") ?? "With the tab on the right" },
                    { key: "compareLeftMenu", label: localize?.("compareLeft") ?? "With the tab on the left" },
                    { key: "compareFileMenu", label: localize?.("compareFile") ?? "With the file on the disk" },
                    { key: "compareFilesMenu", label: localize?.("compareFiles") ?? "Two files…" },
                ],
            },
            {
                type: "divider",
            },
            {
                key: "zoomInMenu",
                label: localize?.("zoomIn") ?? "Zoom in",
                icon: <FontAwesomeIcon icon={faMagnifyingGlassPlus as IconProp} />,
            },
            {
                key: "zoomOutMenu",
                label: localize?.("zoomOut") ?? "Zoom out",
                icon: <FontAwesomeIcon icon={faMagnifyingGlassMinus as IconProp} />,
            },
            {
                key: "zoomResetMenu",
                label: localize?.("zoomReset") ?? "Reset zoom",
                icon: <FontAwesomeIcon icon={faMagnifyingGlass as IconProp} />,
            },
        ],
    },
    {
        key: "sessionMenu",
        label: localize?.("session") ?? "Session",
        icon: <FontAwesomeIcon icon={faLayerGroup as IconProp} />,
        children: [
            {
                key: "newSessionMenu",
                label: localize?.("newSession") ?? "New session",
                icon: <FontAwesomeIcon icon={faPlus as IconProp} />,
            },
            {
                key: "renameSessionMenu",
                label: localize?.("renameSession") ?? "Rename session",
                icon: <FontAwesomeIcon icon={faPen as IconProp} />,
            },
            {
                key: "deleteSessionMenu",
                label: localize?.("deleteSession") ?? "Delete session",
                icon: <FontAwesomeIcon icon={faTrash as IconProp} />,
            },
        ],
    },
    {
        key: "helpMenu",
        label: localize?.("helpMenu") ?? "Help",
        icon: <FontAwesomeIcon icon={faCircleQuestion as IconProp} />,
        children: [
            {
                key: "aboutMenu",
                label: localize?.("aboutMenu") ?? "About",
                icon: <FontAwesomeIcon icon={faInfo as IconProp} />,
            },
        ],
    },
];

export type MenuKeys =
    | `recent:${string}`
    | `script:${string}`
    | `editScript:${string}`
    | `text:${TextCommand}`
    | `mark:${MarkStyle}`
    | `clearMark:${MarkStyle}`
    | "markMenu"
    | "clearMarkMenu"
    | "clearMarksMenu"
    | "textMenu"
    | "sortMenu"
    | "jsonMenu"
    | "xmlMenu"
    | "base64Menu"
    | "insertDateTimeMenu"
    | "scriptsMenu"
    | "editScriptMenu"
    | "newScriptMenu"
    | "newCsharpScriptMenu"
    | "newTypeScriptScriptMenu"
    | "newCommandScriptMenu"
    | "openScriptsFolderMenu"
    | "openMenu"
    | "recentMenu"
    | "clearRecentMenu"
    | "saveMenu"
    | "saveAsMenu"
    | "saveAllMenu"
    | "reloadMenu"
    | "compareMenu"
    | "compareRightMenu"
    | "compareLeftMenu"
    | "compareFileMenu"
    | "compareFilesMenu"
    | "nextTabMenu"
    | "previousTabMenu"
    | "editMenu"
    | "undoMenu"
    | "cutMenu"
    | "copyMenu"
    | "pasteMenu"
    | "redoMenu"
    | "selectAllMenu"
    | "findMenu"
    | "findInFilesMenu"
    | "findNextMenu"
    | "findPreviousMenu"
    | "replaceMenu"
    | "goToLineMenu"
    | "goToTabMenu"
    | "commentMenu"
    | "formatMenu"
    | "viewMenu"
    | "wordWrapMenu"
    | "whitespaceMenu"
    | "minimapMenu"
    | "zoomInMenu"
    | "zoomOutMenu"
    | "zoomResetMenu"
    | "deleteSessionMenu"
    | "newTabMenu"
    | "closeTabMenu"
    | "reopenTabMenu"
    | "sessionMenu"
    | "newSessionMenu"
    | "renameSessionMenu"
    | "fileMenu"
    | "helpMenu"
    | "aboutMenu"
    | "exitMenu"
    | "preferencesMenu"
    | "menuDrawer";
