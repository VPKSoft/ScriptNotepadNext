import { monaco } from "../utilities/app/Monaco";

/** The five styles of the old program (Ctrl+1 to Ctrl+5), and "search" for the matches marked by the search panel. */
export type MarkStyle = 1 | 2 | 3 | 4 | 5 | "search";

export const MARK_STYLES = [1, 2, 3, 4, 5] as const;

/** The colours of the old program's default settings. The CSS classes in App.css use the same ones. */
export const MARK_COLORS: Record<MarkStyle, string> = {
    1: "#00ffff",
    2: "#ff8000",
    3: "#ffff00",
    4: "#8000ff",
    5: "#008000",
    search: "#ff1493",
};

/** More would make typing slow. */
export const MAX_MARKS = 10_000;

const className = (style: MarkStyle) => `Mark Mark-${style}`;

/**
 * The marks of each text. They are decorations of the model, not of the editor, so they stay when another tab is
 * shown, and Monaco moves them when the text is edited. They aren't saved.
 */
const marks = new WeakMap<monaco.editor.ITextModel, Map<MarkStyle, string[]>>();

/** Marks the ranges with a style, replacing the earlier marks of the style. Returns the number of marks. */
export const setMarks = (model: monaco.editor.ITextModel, style: MarkStyle, ranges: monaco.IRange[]) => {
    const styles = marks.get(model) ?? new Map<MarkStyle, string[]>();
    marks.set(model, styles);
    const limited = ranges.slice(0, MAX_MARKS);
    const ids = model.deltaDecorations(
        styles.get(style) ?? [],
        limited.map(range => ({
            range,
            options: {
                className: className(style),
                stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
                overviewRuler: { color: `${MARK_COLORS[style]}b0`, position: monaco.editor.OverviewRulerLane.Right },
            },
        }))
    );
    styles.set(style, ids);
    return limited.length;
};

/** Removes the marks of a style, or all marks. */
export const clearMarks = (model: monaco.editor.ITextModel, style?: MarkStyle) => {
    const styles = marks.get(model);
    for (const [key, ids] of styles ?? []) {
        if (style === undefined || key === style) {
            model.deltaDecorations(ids, []);
            styles?.delete(key);
        }
    }
};

/** The text to mark: the selection, or the word at the cursor. */
export const markText = (editor: monaco.editor.ICodeEditor) => {
    const model = editor.getModel();
    const selection = editor.getSelection();
    if (model === null || selection === null) {
        return "";
    }
    if (!selection.isEmpty()) {
        return model.getValueInRange(selection);
    }
    return model.getWordAtPosition(selection.getPosition())?.word ?? "";
};

/**
 * Marks every occurrence of the selected text, or of the word at the cursor, with a style. Like the old program, the
 * case of the letters doesn't matter. Returns the number of marks, or `undefined` if there was nothing to mark.
 */
export const markOccurrences = (editor: monaco.editor.ICodeEditor, style: MarkStyle) => {
    const model = editor.getModel();
    const text = markText(editor);
    if (model === null || text === "") {
        return undefined;
    }
    const found = model.findMatches(text, false, false, false, null, false, MAX_MARKS);
    return setMarks(
        model,
        style,
        found.map(match => match.range)
    );
};
