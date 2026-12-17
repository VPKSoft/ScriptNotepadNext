/** What {@link filterTabs} needs of a tab. */
type FilterableTab = {
    /** The title shown on the tab. */
    title: string;
    /** The file of the tab, if it has one. */
    path: string | null;
};

/**
 * The tabs whose title or file contains every word of the text, regardless of the case of the letters. Tabs whose
 * title contains the text come first: those whose title starts with it, then the others, then the tabs that match only
 * by their file. Each group keeps the order of the tabs. An empty text gives all the tabs.
 */
const filterTabs = <T extends FilterableTab>(tabs: readonly T[], text: string): T[] => {
    const query = text.trim().toLocaleLowerCase();
    if (query === "") {
        return [...tabs];
    }
    const words = query.split(/\s+/);
    const rank = (tab: T) => {
        const title = tab.title.toLocaleLowerCase();
        const path = tab.path?.toLocaleLowerCase() ?? "";
        if (!words.every(word => title.includes(word) || path.includes(word))) {
            return undefined;
        }
        if (title.startsWith(query)) {
            return 0;
        }
        return title.includes(query) ? 1 : 2;
    };
    return tabs
        .map((tab, index) => ({ tab, index, rank: rank(tab) }))
        .filter((item): item is { tab: T; index: number; rank: number } => item.rank !== undefined)
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(item => item.tab);
};

export type { FilterableTab };
export { filterTabs };
