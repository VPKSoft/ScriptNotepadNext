import { Input, Modal } from "antd";
import classNames from "classnames";
import * as React from "react";
import { styled } from "styled-components";
import { useAntdToken } from "../../context/AntdThemeContext";
import type { TabInfo } from "../../editor/Backend";
import { filterTabs } from "../../editor/TabFilter";
import { useTranslate } from "../../localization/Localization";
import type { CommonProps } from "../Types";

type TabSwitcherProps = {
    open: boolean;
    /** The tabs of the session, in their order. */
    tabs: TabInfo[];
    /** The active tab, which is chosen first while nothing has been typed. */
    active: string | null | undefined;
    /** The title shown for a tab. */
    tabTitle: (tab: TabInfo) => string;
    /** A tab was chosen; the popup is closed by the owner. */
    onSelect: (id: string) => void;
    onClose: () => void;
    /** The popup has closed, after its animation. */
    afterClose?: () => void;
} & CommonProps;

/**
 * Finds a tab by its title or file. The keys stay in the search box: Up and Down choose a tab, Enter activates it and
 * Esc closes the popup.
 */
let TabSwitcher = ({
    className,
    id,
    open,
    tabs,
    active,
    tabTitle,
    onSelect,
    onClose,
    afterClose,
}: TabSwitcherProps) => {
    const { translate } = useTranslate();
    const { token } = useAntdToken();
    const [text, setText] = React.useState("");
    // The chosen tab is kept by its id, so that it stays chosen when the list changes, e.g. when a tab is closed.
    const [chosen, setChosen] = React.useState<string | null>();
    const list = React.useRef<HTMLUListElement>(null);

    const found = React.useMemo(
        () =>
            filterTabs(
                tabs.map(tab => ({ tab, title: tabTitle(tab), path: tab.path })),
                text
            ),
        [tabs, tabTitle, text]
    );
    // The first tab if the chosen one isn't in the list.
    const selected = Math.max(
        0,
        found.findIndex(item => item.tab.id === chosen)
    );

    // Each opening starts again from the active tab.
    // biome-ignore lint/correctness/useExhaustiveDependencies: only when the popup opens.
    React.useEffect(() => {
        if (open) {
            setText("");
            setChosen(active);
        }
    }, [open]);

    const onChange = React.useCallback(
        (event: React.ChangeEvent<HTMLInputElement>) => {
            const value = event.target.value;
            setText(value);
            // The best match, or the active tab when all the tabs are shown.
            setChosen(value.trim() === "" ? active : undefined);
        },
        [active]
    );

    React.useEffect(() => {
        list.current?.children[selected]?.scrollIntoView({ block: "nearest" });
    }, [selected]);

    const onKeyDown = React.useCallback(
        (event: React.KeyboardEvent<HTMLInputElement>) => {
            const count = found.length;
            const move = (index: number) => {
                event.preventDefault();
                if (count > 0) {
                    setChosen(found[(index + count) % count].tab.id);
                }
            };
            switch (event.key) {
                case "ArrowDown":
                    move(selected + 1);
                    break;
                case "ArrowUp":
                    move(selected - 1);
                    break;
                case "PageDown":
                    move(Math.min(selected + PAGE, count - 1));
                    break;
                case "PageUp":
                    move(Math.max(selected - PAGE, 0));
                    break;
                case "Escape":
                    // antd closes only the popup it thinks is on top, and a hidden menu opened before this popup may
                    // count as one. The focus is always here, so this popup closes itself.
                    event.preventDefault();
                    event.stopPropagation();
                    onClose();
                    break;
                case "Enter": {
                    event.preventDefault();
                    const tab = found[selected];
                    if (tab !== undefined) {
                        onSelect(tab.tab.id);
                    }
                    break;
                }
            }
        },
        [found, selected, onSelect, onClose]
    );

    return (
        <Modal
            open={open}
            title={translate("goToTabTitle")}
            footer={null}
            closable={false}
            keyboard
            onCancel={onClose}
            afterClose={afterClose}
            destroyOnHidden
            style={{ top: 60 }}
        >
            <div
                id={id}
                className={classNames("TabSwitcher", className)}
            >
                <Input
                    id={`${id}-search`}
                    autoFocus
                    allowClear
                    aria-label={translate("goToTabTitle")}
                    placeholder={translate("tabName")}
                    value={text}
                    onChange={onChange}
                    onKeyDown={onKeyDown}
                    aria-controls={`${id}-list`}
                    aria-activedescendant={found.length > 0 ? `${id}-tab-${selected}` : undefined}
                />
                <ul
                    id={`${id}-list`}
                    className="TabSwitcher-list"
                    role="listbox"
                    ref={list}
                >
                    {found.map(({ tab, title }, index) => (
                        <li
                            key={tab.id}
                            id={`${id}-tab-${index}`}
                            role="option"
                            aria-selected={index === selected}
                            className={classNames("TabSwitcher-item", { active: tab.id === active })}
                            style={index === selected ? { background: token.controlItemBgActive } : undefined}
                            // The focus stays in the search box.
                            onMouseDown={event => event.preventDefault()}
                            onMouseMove={() => setChosen(tab.id)}
                            onClick={() => onSelect(tab.id)}
                        >
                            <span className="TabSwitcher-title">
                                {tab.path !== null && tab.modified ? "● " : ""}
                                {title}
                            </span>
                            {tab.path !== null && <span className="TabSwitcher-path">{tab.path}</span>}
                        </li>
                    ))}
                    {found.length === 0 && <li className="TabSwitcher-none">{translate("noTabsFound")}</li>}
                </ul>
            </div>
        </Modal>
    );
};

TabSwitcher = styled(TabSwitcher)`
    .TabSwitcher-list {
        list-style: none;
        margin: 8px 0 0 0;
        padding: 0;
        max-height: 50vh;
        overflow-y: auto;
    }
    .TabSwitcher-item {
        display: flex;
        flex-direction: column;
        padding: 4px 8px;
        border-radius: 4px;
        cursor: pointer;
    }
    .TabSwitcher-item.active .TabSwitcher-title {
        font-weight: 600;
    }
    .TabSwitcher-path,
    .TabSwitcher-none {
        opacity: 0.65;
        font-size: 0.85em;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .TabSwitcher-none {
        padding: 4px 8px;
    }
`;

/** How many tabs Page Up and Page Down move. */
const PAGE = 10;

export { TabSwitcher };
