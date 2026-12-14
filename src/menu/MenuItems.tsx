import type { IconProp } from "@fortawesome/fontawesome-svg-core";
import {
    faCircleQuestion,
    faDoorOpen,
    faFile,
    faGear,
    faInfo,
    faLayerGroup,
    faPen,
    faPlus,
    faRotateLeft,
    faXmark,
} from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import * as React from "react";
import type { LocalizeFunction } from "../localization/Localization";
import type { MenuItems } from "./AppMenu";

export const appMenuItems = (localize?: LocalizeFunction): MenuItems => [
    {
        key: "fileMenu",
        label: localize?.("fileMenu") ?? "File",
        icon: <FontAwesomeIcon icon={faFile as IconProp} />,
        children: [
            {
                key: "newTabMenu",
                label: localize?.("newTab") ?? "New tab",
                icon: <FontAwesomeIcon icon={faPlus as IconProp} />,
            },
            {
                key: "closeTabMenu",
                label: localize?.("closeTab") ?? "Close tab",
                icon: <FontAwesomeIcon icon={faXmark as IconProp} />,
            },
            {
                key: "reopenTabMenu",
                label: localize?.("reopenTab") ?? "Reopen closed tab",
                icon: <FontAwesomeIcon icon={faRotateLeft as IconProp} />,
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
