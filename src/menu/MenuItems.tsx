import type { IconProp } from "@fortawesome/fontawesome-svg-core";
import {
    faArrowDown,
    faArrowLeft,
    faArrowRight,
    faArrowUp,
    faCircleQuestion,
    faClockRotateLeft,
    faCode,
    faCopy,
    faDoorOpen,
    faEye,
    faFile,
    faFilePen,
    faFloppyDisk,
    faFolderOpen,
    faFolderTree,
    faGear,
    faICursor,
    faIndent,
    faInfo,
    faLayerGroup,
    faListOl,
    faMagnifyingGlass,
    faMagnifyingGlassMinus,
    faMagnifyingGlassPlus,
    faPen,
    faPenToSquare,
    faPlus,
    faRightLeft,
    faRotate,
    faRotateLeft,
    faRotateRight,
    faSquare,
    faSquareCheck,
    faTrash,
    faXmark,
} from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import * as React from "react";
import type { LocalizeFunction } from "../localization/Localization";
import type { Settings } from "../utilities/app/Settings";
import type { MenuItems } from "./AppMenu";

export const appMenuItems = (
    localize: LocalizeFunction | undefined,
    recent: string[],
    view: Pick<Settings, "word_wrap" | "show_whitespace" | "minimap">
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
    | "openMenu"
    | "recentMenu"
    | "clearRecentMenu"
    | "saveMenu"
    | "saveAsMenu"
    | "saveAllMenu"
    | "reloadMenu"
    | "nextTabMenu"
    | "previousTabMenu"
    | "editMenu"
    | "undoMenu"
    | "redoMenu"
    | "selectAllMenu"
    | "findMenu"
    | "findInFilesMenu"
    | "findNextMenu"
    | "findPreviousMenu"
    | "replaceMenu"
    | "goToLineMenu"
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
