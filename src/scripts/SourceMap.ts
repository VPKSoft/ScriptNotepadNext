// Finds the line of a TypeScript script from a line of the JavaScript compiled from it. Pure functions, so that Node
// can test them.

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Decodes the base64 VLQ numbers of one segment of a source map. */
export const decodeSegment = (segment: string): number[] => {
    const numbers: number[] = [];
    let value = 0;
    let shift = 0;
    for (const char of segment) {
        const digit = BASE64.indexOf(char);
        if (digit === -1) {
            return [];
        }
        value += (digit & 31) * 2 ** shift;
        if (digit & 32) {
            shift += 5;
        } else {
            numbers.push(value & 1 ? -Math.floor(value / 2) : value / 2);
            value = 0;
            shift = 0;
        }
    }
    return numbers;
};

/**
 * The line of the source that a line of the generated code comes from, both starting from one: the line of the
 * last segment at or before `column`, or of the first segment of the line. `undefined` if the line has none.
 */
export const originalLine = (mappings: string, line: number, column = 1): number | undefined => {
    let sourceLine = 0;
    let found: number | undefined;
    const lines = mappings.split(";");
    for (let index = 0; index < lines.length && index < line; index++) {
        let generatedColumn = 0;
        for (const segment of lines[index].split(",")) {
            const numbers = decodeSegment(segment);
            if (numbers.length < 4) {
                continue;
            }
            generatedColumn += numbers[0];
            sourceLine += numbers[2];
            if (index === line - 1 && (found === undefined || generatedColumn <= column - 1)) {
                found = sourceLine + 1;
            }
        }
    }
    return found;
};

/** The line and column in the code of a blob worker where an error was thrown, from its stack. */
export const stackPosition = (stack: string | undefined): { line: number; column: number } | undefined => {
    const match = stack?.match(/blob:[^\s)]*:(\d+):(\d+)/);
    return match === null || match === undefined ? undefined : { line: Number(match[1]), column: Number(match[2]) };
};
