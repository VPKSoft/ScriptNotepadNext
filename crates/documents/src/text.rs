use std::borrow::Cow;
use std::fmt;

use encoding_rs::{EncoderResult, UTF_16BE, UTF_16LE, UTF_8};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Eol {
    Lf,
    Crlf,
    /// Used by the old Mac OS.
    Cr,
}

impl Eol {
    pub const PLATFORM: Self = if cfg!(windows) { Self::Crlf } else { Self::Lf };

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lf => "\n",
            Self::Crlf => "\r\n",
            Self::Cr => "\r",
        }
    }
}

impl Default for Eol {
    fn default() -> Self {
        Self::PLATFORM
    }
}

/// A character encoding by its name in the WHATWG Encoding Standard, e.g. `windows-1252`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Encoding(&'static encoding_rs::Encoding);

impl Encoding {
    pub const UTF8: Self = Self(UTF_8);

    pub fn name(self) -> &'static str {
        self.0.name()
    }
}

impl TryFrom<String> for Encoding {
    type Error = String;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        encoding_rs::Encoding::for_label(name.as_bytes())
            .map(Self)
            .ok_or_else(|| format!("Unknown encoding: {name}"))
    }
}

impl From<Encoding> for String {
    fn from(encoding: Encoding) -> Self {
        encoding.name().into()
    }
}

/// How a text is stored in a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Format {
    pub encoding: Encoding,
    /// Whether the file starts with a byte order mark.
    pub bom: bool,
    pub eol: Eol,
}

impl Default for Format {
    fn default() -> Self {
        Self {
            encoding: Encoding::UTF8,
            bom: false,
            eol: Eol::default(),
        }
    }
}

#[derive(Debug)]
pub struct Decoded {
    /// Without the byte order mark. The line endings are as in the file.
    pub text: String,
    pub format: Format,
    /// The file has several kinds of line endings. Saving makes them all the same.
    pub mixed_eol: bool,
    /// Encoding the text again doesn't give the original bytes, so saving would change parts of
    /// the file the user hasn't touched. Usually the encoding is wrong.
    pub lossy: bool,
    /// The text has null characters, so the file probably isn't text.
    pub binary: bool,
}

/// Characters that can't be saved in the encoding.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unmappable {
    /// The first different ones in the order they appear.
    pub characters: Vec<char>,
}

impl fmt::Display for Unmappable {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let characters: String = self.characters.iter().collect();
        write!(f, "The encoding doesn't have the characters {characters}")
    }
}

/// Decodes a file, detecting its encoding.
///
/// `preferred` is used if the bytes don't tell the encoding for certain, e.g. the encoding the
/// file had the previous time.
pub fn decode(bytes: &[u8], preferred: Option<Encoding>) -> Decoded {
    if let Some((encoding, _)) = encoding_rs::Encoding::for_bom(bytes) {
        return decode_as(bytes, Encoding(encoding));
    }
    if let Some(encoding) = utf16_without_bom(bytes) {
        return decode_as(bytes, encoding);
    }
    if std::str::from_utf8(bytes).is_ok() {
        // Plain ASCII looks like UTF-8 too, but can have been created in the preferred encoding.
        let encoding =
            preferred.filter(|encoding| bytes.is_ascii() && encoding.0.is_ascii_compatible());
        return decode_as(bytes, encoding.unwrap_or(Encoding::UTF8));
    }
    if let Some(decoded) = preferred.map(|encoding| decode_as(bytes, encoding)) {
        if !decoded.lossy {
            return decoded;
        }
    }
    let mut detector = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    detector.feed(bytes, true);
    decode_as(
        bytes,
        Encoding(detector.guess(None, chardetng::Utf8Detection::Deny)),
    )
}

/// Decodes a file with the given encoding.
pub fn decode_as(bytes: &[u8], encoding: Encoding) -> Decoded {
    let (contents, bom) = match encoding_rs::Encoding::for_bom(bytes) {
        Some((found, length)) if found == encoding.0 => (&bytes[length..], true),
        _ => (bytes, false),
    };
    let (text, _) = encoding.0.decode_without_bom_handling(contents);
    let text = text.into_owned();
    let (eol, mixed_eol) = detect_eol(&text);
    let restored = to_bytes(&text, encoding, bom);
    Decoded {
        format: Format { encoding, bom, eol },
        mixed_eol,
        lossy: restored.as_deref() != Ok(bytes),
        binary: text.contains('\0'),
        text,
    }
}

/// Converts a text to the bytes of a file. All line endings become the one in `format`.
pub fn encode(text: &str, format: Format) -> Result<Vec<u8>, Unmappable> {
    to_bytes(&with_eol(text, format.eol), format.encoding, format.bom)
}

/// Converts a text to the bytes of a file without changing its line endings.
pub fn encode_exactly(text: &str, format: Format) -> Result<Vec<u8>, Unmappable> {
    to_bytes(text, format.encoding, format.bom)
}

/// A quick test for files that surely aren't text, without decoding them.
pub fn looks_binary(bytes: &[u8]) -> bool {
    let sample = &bytes[..bytes.len().min(8 * 1024)];
    sample.contains(&0)
        && encoding_rs::Encoding::for_bom(bytes).is_none()
        && utf16_without_bom(bytes).is_none()
}

fn to_bytes(text: &str, encoding: Encoding, bom: bool) -> Result<Vec<u8>, Unmappable> {
    // The encoding standard has no encoder for UTF-16, because web pages must not be written in it.
    if encoding.0 == UTF_16LE || encoding.0 == UTF_16BE {
        let convert = if encoding.0 == UTF_16LE {
            u16::to_le_bytes
        } else {
            u16::to_be_bytes
        };
        let mark = bom.then_some(0xFEFF);
        let units = mark.into_iter().chain(text.encode_utf16());
        return Ok(units.flat_map(convert).collect());
    }
    if encoding.0 == UTF_8 {
        let mark: &[u8] = if bom { b"\xEF\xBB\xBF" } else { b"" };
        return Ok([mark, text.as_bytes()].concat());
    }

    const MAX_CHARACTERS: usize = 10;
    let mut encoder = encoding.0.new_encoder();
    let mut bytes = Vec::with_capacity(text.len() + 16);
    let mut characters = Vec::new();
    let mut rest = text;
    loop {
        let (result, read) =
            encoder.encode_from_utf8_to_vec_without_replacement(rest, &mut bytes, true);
        rest = &rest[read..];
        match result {
            EncoderResult::InputEmpty => break,
            EncoderResult::OutputFull => bytes.reserve(rest.len() * 2 + 16),
            EncoderResult::Unmappable(character) => {
                if !characters.contains(&character) {
                    characters.push(character);
                }
                if characters.len() == MAX_CHARACTERS {
                    break;
                }
            }
        }
    }
    if characters.is_empty() {
        Ok(bytes)
    } else {
        Err(Unmappable { characters })
    }
}

/// Text in UTF-16 has a null byte in every character of the Latin alphabet, always on the same side.
fn utf16_without_bom(bytes: &[u8]) -> Option<Encoding> {
    let sample = &bytes[..bytes.len().min(64 * 1024) & !1];
    let pairs = sample.len() / 2;
    if pairs == 0 || !bytes.len().is_multiple_of(2) {
        return None;
    }
    let nulls = |side: usize| {
        sample
            .iter()
            .skip(side)
            .step_by(2)
            .filter(|byte| **byte == 0)
            .count()
    };
    let (first, second) = (nulls(0), nulls(1));
    if first == 0 && second * 2 > pairs {
        Some(Encoding(UTF_16LE))
    } else if second == 0 && first * 2 > pairs {
        Some(Encoding(UTF_16BE))
    } else {
        None
    }
}

/// The most common line ending and whether there are others.
fn detect_eol(text: &str) -> (Eol, bool) {
    let bytes = text.as_bytes();
    let (mut lf, mut crlf, mut cr) = (0_usize, 0_usize, 0_usize);
    for (i, byte) in bytes.iter().enumerate() {
        match byte {
            b'\n' if i > 0 && bytes[i - 1] == b'\r' => crlf += 1,
            b'\n' => lf += 1,
            b'\r' if bytes.get(i + 1) != Some(&b'\n') => cr += 1,
            _ => {}
        }
    }
    let most = lf.max(crlf).max(cr);
    let eol = match most {
        0 => Eol::PLATFORM,
        _ if most == crlf => Eol::Crlf,
        _ if most == lf => Eol::Lf,
        _ => Eol::Cr,
    };
    (eol, most != lf + crlf + cr)
}

fn with_eol(text: &str, eol: Eol) -> Cow<'_, str> {
    let (found, mixed) = detect_eol(text);
    if !mixed && found == eol {
        return Cow::Borrowed(text);
    }
    let mut result = String::with_capacity(text.len() + text.len() / 16);
    let mut rest = text;
    while let Some(at) = rest.find(['\r', '\n']) {
        result.push_str(&rest[..at]);
        result.push_str(eol.as_str());
        let length = if rest[at..].starts_with("\r\n") { 2 } else { 1 };
        rest = &rest[at + length..];
    }
    result.push_str(rest);
    Cow::Owned(result)
}
