use std::borrow::Cow;
use std::fmt::Write;
use std::ops::Range;
use std::sync::atomic::{AtomicBool, Ordering};

use fancy_regex::{Captures, Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

use crate::Error;

/// How the search text is interpreted. Every mode is translated to a regular expression, so that
/// the rest works the same way in all of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Normal,
    /// `\n`, `\t`, `\xE4` and so on are interpreted.
    Extended,
    /// `*` is one or more characters, `#` one or more digits, `?` a character and `%` a digit.
    Wildcard,
    Regex,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub text: String,
    pub mode: Mode,
    pub match_case: bool,
    pub whole_word: bool,
}

/// A compiled query. Searches only in text whose line endings are `\n`; see [`normalize`].
pub struct Searcher {
    regex: Regex,
    mode: Mode,
}

/// What to put in the place of a match.
pub struct Replacement(Vec<Part>);

enum Part {
    Text(String),
    Group(usize),
}

/// A match as byte offsets, and the text to replace it with if a replacement was given.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub range: Range<usize>,
    pub replacement: Option<String>,
}

/// Makes all line endings `\n`, so that a pattern gives the same result in all files.
pub fn normalize(text: &str) -> Cow<'_, str> {
    if text.contains('\r') {
        Cow::Owned(text.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(text)
    }
}

impl Searcher {
    pub fn new(query: &Query) -> Result<Self, Error> {
        if query.text.is_empty() {
            return Err(Error::Pattern("The search text is empty".into()));
        }
        let pattern = match query.mode {
            Mode::Normal => literal(&normalize(&query.text), query.whole_word),
            Mode::Extended => literal(&normalize(&unescape(&query.text)), query.whole_word),
            Mode::Wildcard => whole(&wildcard(&normalize(&query.text)), query.whole_word),
            Mode::Regex => whole(&line_endings(&normalize(&query.text)), query.whole_word),
        };
        let regex = RegexBuilder::new(&pattern)
            .case_insensitive(!query.match_case)
            .multi_line(true)
            .build()
            .map_err(|error| Error::Pattern(error.to_string()))?;
        Ok(Self {
            regex,
            mode: query.mode,
        })
    }

    /// Interprets a replacement in the same mode as the query.
    pub fn replacement(&self, text: &str) -> Replacement {
        let text = normalize(text);
        match self.mode {
            Mode::Normal | Mode::Wildcard => Replacement(vec![Part::Text(text.into_owned())]),
            Mode::Extended => {
                let text = normalize(&unescape(&text)).into_owned();
                Replacement(vec![Part::Text(text)])
            }
            Mode::Regex => self.groups(&text),
        }
    }

    /// Finds the matches in the order they appear, and tells whether there are more than `limit`.
    pub fn find(
        &self,
        text: &str,
        replacement: Option<&Replacement>,
        limit: usize,
        cancel: &AtomicBool,
    ) -> Result<(Vec<Found>, bool), Error> {
        let mut result = Vec::new();
        let mut add = |found: Found| {
            if cancel.load(Ordering::Relaxed) {
                return Err(Error::Cancelled);
            }
            let full = result.len() == limit;
            if !full {
                result.push(found);
            }
            Ok(full)
        };
        let mut truncated = false;
        if let Some(replacement) = replacement.filter(|replacement| replacement.has_groups()) {
            for captures in self.regex.captures_iter(text) {
                let captures = captures.map_err(|error| Error::Pattern(error.to_string()))?;
                let range = captures.get(0).expect("the whole match").range();
                let replacement = Some(replacement.expand(Some(&captures)));
                truncated = add(Found { range, replacement })?;
                if truncated {
                    break;
                }
            }
        } else {
            let replacement = replacement.map(|replacement| replacement.expand(None));
            for found in self.regex.find_iter(text) {
                let range = found
                    .map_err(|error| Error::Pattern(error.to_string()))?
                    .range();
                let replacement = replacement.clone();
                truncated = add(Found { range, replacement })?;
                if truncated {
                    break;
                }
            }
        }
        Ok((result, truncated))
    }

    /// `$1`, `${1}`, `${name}`, `$0` and `$&` are groups and `$$` is a dollar sign, as in .NET. In
    /// addition `\n`, `\t` and `\\` are interpreted. Anything else stays as it is.
    fn groups(&self, text: &str) -> Replacement {
        let mut parts = Vec::new();
        let mut plain = String::new();
        let mut rest = text;
        while let Some(at) = rest.find(['$', '\\']) {
            plain.push_str(&rest[..at]);
            rest = &rest[at..];
            let group = if rest.starts_with('$') {
                self.group(rest)
            } else {
                None
            };
            if let Some((group, length)) = group {
                parts.push(Part::Text(std::mem::take(&mut plain)));
                parts.push(Part::Group(group));
                rest = &rest[length..];
                continue;
            }
            let (replaced, length) = match rest.get(..2) {
                Some("$$") => ("$", 2),
                Some("\\n") => ("\n", 2),
                Some("\\r") if rest.starts_with("\\r\\n") => ("\n", 4),
                Some("\\r") => ("\n", 2),
                Some("\\t") => ("\t", 2),
                Some("\\\\") => ("\\", 2),
                _ => (&rest[..1], 1),
            };
            plain.push_str(replaced);
            rest = &rest[length..];
        }
        plain.push_str(rest);
        parts.push(Part::Text(plain));
        Replacement(parts)
    }

    /// The group at the start of the text, and the length of the reference to it.
    fn group(&self, text: &str) -> Option<(usize, usize)> {
        let after = &text[1..];
        if after.starts_with('&') {
            return Some((0, 2));
        }
        let count = self.regex.captures_len();
        if let Some(name) = after
            .strip_prefix('{')
            .and_then(|after| after.split_once('}'))
        {
            let name = name.0;
            let number = name.parse().ok().filter(|number| *number < count);
            let named = || {
                self.regex
                    .capture_names()
                    .position(|group| group == Some(name))
            };
            return Some((number.or_else(named)?, name.len() + 3));
        }
        // "$12" is the group 1 and the digit 2 if there are fewer than 12 groups.
        let digits = after.bytes().take_while(u8::is_ascii_digit).count();
        (1..=digits.min(3)).rev().find_map(|length| {
            let number = after[..length].parse().ok()?;
            (number < count).then_some((number, length + 1))
        })
    }
}

impl Replacement {
    fn has_groups(&self) -> bool {
        self.0.iter().any(|part| matches!(part, Part::Group(_)))
    }

    fn expand(&self, captures: Option<&Captures<'_, str>>) -> String {
        let mut result = String::new();
        for part in &self.0 {
            match part {
                Part::Text(text) => result.push_str(text),
                Part::Group(group) => {
                    let found = captures.and_then(|captures| captures.get(*group));
                    result.push_str(found.map_or("", |found| found.as_str()));
                }
            }
        }
        result
    }
}

/// A word can't continue past the ends of the match.
///
/// `\b` beside a word character and `\B` beside another one mean exactly this, and unlike
/// look-around they don't prevent the fast search.
fn literal(text: &str, whole_word: bool) -> String {
    let boundary = |character: Option<char>| match character {
        Some(character) if character.is_alphanumeric() || character == '_' => r"\b",
        _ => r"\B",
    };
    let escaped = fancy_regex::escape(text);
    if whole_word {
        let (first, last) = (boundary(text.chars().next()), boundary(text.chars().last()));
        format!("{first}{escaped}{last}")
    } else {
        escaped.into_owned()
    }
}

fn whole(pattern: &str, whole_word: bool) -> String {
    if whole_word {
        format!(r"\b{{start-half}}(?:{pattern})\b{{end-half}}")
    } else {
        pattern.into()
    }
}

fn wildcard(text: &str) -> String {
    let mut result = String::new();
    for character in text.chars() {
        match character {
            '*' => result.push_str(".+"),
            '#' => result.push_str(r"\d+"),
            '?' => result.push('.'),
            '%' => result.push_str(r"\d"),
            _ => result.push_str(&fancy_regex::escape(character.encode_utf8(&mut [0; 4]))),
        }
    }
    result
}

/// The searched text has only `\n`, so `\r\n` in a pattern must become that. A lone `\r` never
/// matches, which makes `\r?\n` and `[^\r\n]` work as they are.
fn line_endings(pattern: &str) -> String {
    let mut result = String::new();
    let mut rest = pattern;
    while let Some(at) = rest.find('\\') {
        result.push_str(&rest[..at]);
        rest = &rest[at..];
        if let Some(after) = rest.strip_prefix(r"\r\n") {
            result.push_str(r"\n");
            rest = after;
        } else {
            // Copy the escaped character too, so that "\\r\n" isn't mistaken for a line ending.
            let length = 1 + rest[1..].chars().next().map_or(0, char::len_utf8);
            result.push_str(&rest[..length]);
            rest = &rest[length..];
        }
    }
    result.push_str(rest);
    result
}

/// Interprets the escapes of the extended mode. Unknown ones stay as they are.
fn unescape(text: &str) -> String {
    let mut result = String::new();
    let mut rest = text;
    while let Some(at) = rest.find('\\') {
        result.push_str(&rest[..at]);
        rest = &rest[at + 1..];
        let code = |digits: usize| {
            let digits = rest
                .get(1..=digits)
                .filter(|digits| !digits.contains('+'))?;
            char::from_u32(u32::from_str_radix(digits, 16).ok()?)
        };
        let (character, length) = match rest.chars().next() {
            Some('n') => (Some('\n'), 1),
            Some('r') => (Some('\r'), 1),
            Some('t') => (Some('\t'), 1),
            Some('0') => (Some('\0'), 1),
            Some('a') => (Some('\x07'), 1),
            Some('e') => (Some('\x1B'), 1),
            Some('f') => (Some('\x0C'), 1),
            Some('v') => (Some('\x0B'), 1),
            Some('\\') => (Some('\\'), 1),
            Some('x') => (code(2), 3),
            Some('u') => (code(4), 5),
            _ => (None, 0),
        };
        if let Some(character) = character {
            result.push(character);
            rest = &rest[length..];
        } else {
            let _ = result.write_char('\\');
        }
    }
    result.push_str(rest);
    result
}
