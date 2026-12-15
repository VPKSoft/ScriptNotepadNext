/** A place in a text: the line and the column. */
export type Place = [line: number, column: number];

type Range = { startLine: number; startColumn: number; endLine: number; endColumn: number };

export const compare = (a: Place, b: Place) => a[0] - b[0] || a[1] - b[1];

const startOf = (range: Range): Place => [range.startLine, range.startColumn];
const endOf = (range: Range): Place => [range.endLine, range.endColumn];

export const sameRange = (a: Range, b: Range) =>
    compare(startOf(a), startOf(b)) === 0 && compare(endOf(a), endOf(b)) === 0;

/** The first index whose match fulfills a condition that is false for the first matches and true for the rest. */
const firstIndex = (matches: Range[], condition: (match: Range) => boolean) => {
    let [low, high] = [0, matches.length];
    while (low < high) {
        const middle = (low + high) >> 1;
        if (condition(matches[middle])) {
            high = middle;
        } else {
            low = middle + 1;
        }
    }
    return low;
};

/** The index of the match that is exactly the selection, or -1. */
export const indexOfSelection = (matches: Range[], selection: Range) => {
    const index = firstIndex(matches, match => compare(startOf(match), startOf(selection)) >= 0);
    return index < matches.length && sameRange(matches[index], selection) ? index : -1;
};

/**
 * The index of the next or previous match from the selection, or -1 if there isn't one.
 * @param matches The matches in the order they are in the text.
 */
export const neighbor = (matches: Range[], selection: Range, step: 1 | -1, wrap: boolean) => {
    // If the selection is a match, continue from it. This matters with empty matches, which end where they start.
    const current = indexOfSelection(matches, selection);
    let index: number;
    if (current >= 0) {
        index = current + step;
    } else if (step === 1) {
        index = firstIndex(matches, match => compare(startOf(match), endOf(selection)) >= 0);
    } else {
        index = firstIndex(matches, match => compare(endOf(match), startOf(selection)) > 0) - 1;
    }
    if (index >= 0 && index < matches.length) {
        return index;
    }
    if (!wrap || matches.length === 0) {
        return -1;
    }
    return step === 1 ? 0 : matches.length - 1;
};

/** The index of the match nearest to a place, for finding it again after the text has changed; -1 if there are none. */
export const nearest = (matches: Range[], [line, column]: Place) => {
    let best = -1;
    let bestDistance: Place = [Number.POSITIVE_INFINITY, 0];
    for (const [index, match] of matches.entries()) {
        const distance: Place = [Math.abs(match.startLine - line), Math.abs(match.startColumn - column)];
        if (compare(distance, bestDistance) < 0) {
            best = index;
            bestDistance = distance;
        }
    }
    return best;
};
