import assert from "node:assert/strict";
import { test } from "node:test";
import { indexOfSelection, nearest, neighbor } from "../src/editor/Matches.ts";

const range = (startLine: number, startColumn: number, endLine = startLine, endColumn = startColumn) => ({
    startLine,
    startColumn,
    endLine,
    endColumn,
});

const matches = [range(1, 5, 1, 8), range(1, 8, 2, 2), range(4, 1, 4, 3)];

test("the next and previous match are found from the cursor", () => {
    assert.equal(neighbor(matches, range(1, 1), 1, false), 0);
    assert.equal(neighbor(matches, range(1, 6), 1, false), 1);
    assert.equal(neighbor(matches, range(3, 1), 1, false), 2);
    assert.equal(neighbor(matches, range(3, 1), -1, false), 1);
    assert.equal(neighbor(matches, range(1, 8), -1, false), 0);
    assert.equal(neighbor(matches, range(1, 1), -1, false), -1);
    assert.equal(neighbor(matches, range(1, 1), -1, true), 2);
    assert.equal(neighbor(matches, range(9, 1), 1, false), -1);
    assert.equal(neighbor(matches, range(9, 1), 1, true), 0);
    assert.equal(neighbor([], range(1, 1), 1, true), -1);
});

test("going through the matches visits each of them", () => {
    assert.equal(indexOfSelection(matches, matches[1]), 1);
    assert.equal(indexOfSelection(matches, range(1, 8, 1, 9)), -1);
    assert.equal(neighbor(matches, matches[0], 1, true), 1);
    assert.equal(neighbor(matches, matches[2], 1, true), 0);
    assert.equal(neighbor(matches, matches[2], 1, false), -1);
    assert.equal(neighbor(matches, matches[0], -1, true), 2);
    // Empty matches, e.g. the starts of the lines.
    const empty = [range(1, 1), range(2, 1), range(3, 1)];
    assert.equal(neighbor(empty, empty[0], 1, true), 1);
    assert.equal(neighbor(empty, empty[1], -1, true), 0);
});

test("the nearest match is on the nearest line", () => {
    assert.equal(nearest(matches, [3, 9]), 2);
    assert.equal(nearest(matches, [1, 7]), 1);
    assert.equal(nearest([], [1, 1]), -1);
});
