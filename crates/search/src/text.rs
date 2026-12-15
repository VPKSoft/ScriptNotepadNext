use std::ops::Range;

use serde::{Deserialize, Serialize};

use crate::pattern::Found;

/// A range as the editor counts it: the lines and columns start from one, and the columns are
/// UTF-16 units.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub start_line: usize,
    pub start_column: usize,
    pub end_line: usize,
    pub end_column: usize,
}

/// A part of the line around a match, for the list of results.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Preview {
    pub before: String,
    pub text: String,
    pub after: String,
}

struct Cursor<'a> {
    text: &'a str,
    offset: usize,
    line: usize,
    column: usize,
}

impl Cursor<'_> {
    /// Moves forward. Counting continues from the previous place, so that a line with a huge number
    /// of matches isn't counted from its beginning for each of them.
    fn move_to(&mut self, offset: usize) -> (usize, usize) {
        let mut passed = &self.text[self.offset..offset];
        if let Some(last) = passed.rfind('\n') {
            self.line += passed.bytes().filter(|byte| *byte == b'\n').count();
            self.column = 1;
            passed = &passed[last + 1..];
        }
        self.column += passed.chars().map(char::len_utf16).sum::<usize>();
        self.offset = offset;
        (self.line, self.column)
    }
}

/// The positions of the matches, which must be in order.
pub fn positions(text: &str, found: &[Found]) -> Vec<Position> {
    let mut cursor = Cursor {
        text,
        offset: 0,
        line: 1,
        column: 1,
    };
    let position = |found: &Found| {
        let (start_line, start_column) = cursor.move_to(found.range.start);
        let (end_line, end_column) = cursor.move_to(found.range.end);
        Position {
            start_line,
            start_column,
            end_line,
            end_column,
        }
    };
    found.iter().map(position).collect()
}

/// The byte offsets of a range given by the editor.
pub fn offsets(text: &str, position: &Position) -> Range<usize> {
    let offset = |line: usize, column: usize| {
        let start = if line <= 1 {
            0
        } else {
            let mut ends = text.match_indices('\n');
            ends.nth(line - 2).map_or(text.len(), |(at, _)| at + 1)
        };
        let mut units = 1;
        for (at, character) in text[start..].char_indices() {
            if units >= column || character == '\n' {
                return start + at;
            }
            units += character.len_utf16();
        }
        text.len()
    };
    let start = offset(position.start_line, position.start_column);
    start..offset(position.end_line, position.end_column).max(start)
}

/// The text around a match. The length is limited, because a line can be very long.
pub fn preview(text: &str, range: &Range<usize>) -> Preview {
    const BEFORE: usize = 60;
    const MATCH: usize = 200;
    const AFTER: usize = 120;

    let line = |characters: &mut dyn Iterator<Item = char>, length| {
        let part = characters.take_while(|character| *character != '\n');
        part.take(length).collect::<String>()
    };
    let reversed = line(&mut text[..range.start].chars().rev(), BEFORE);
    let before: String = reversed.chars().rev().collect();
    let shown: String = text[range.clone()].chars().take(MATCH).collect();
    let after = if text[range.clone()].contains('\n') {
        String::new()
    } else {
        line(&mut text[range.end..].chars(), AFTER)
    };
    Preview {
        before: before.trim_start().into(),
        text: shown.replace('\n', "⏎"),
        after,
    }
}

/// Replaces matches found in the normalized text from the original one, in which the line endings
/// can be of any kind. Nothing else changes.
pub fn replace(original: &str, found: &[Found], eol: &str) -> String {
    let bytes = original.as_bytes();
    let (mut offset, mut normalized) = (0, 0);
    let mut move_to = |target: usize| {
        while normalized < target {
            offset += if bytes[offset..].starts_with(b"\r\n") {
                2
            } else {
                1
            };
            normalized += 1;
        }
        offset
    };
    let mut result = String::with_capacity(original.len());
    let mut copied = 0;
    for Found { range, replacement } in found {
        let start = move_to(range.start);
        let end = move_to(range.end);
        result.push_str(&original[copied..start]);
        if let Some(replacement) = replacement {
            result.push_str(&replacement.replace('\n', eol));
        }
        copied = end;
    }
    result.push_str(&original[copied..]);
    result
}
