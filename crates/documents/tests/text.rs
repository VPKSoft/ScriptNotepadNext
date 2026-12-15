use notepad_documents::text::{decode, decode_as, encode};
use notepad_documents::{Encoding, Eol, Format};

const TEXT: &str = "Hyvää yötä\r\nÅbo\r\n";

fn encoding(name: &str) -> Encoding {
    name.to_string().try_into().unwrap()
}

/// Detects the encoding, and checks that the file stays the same when it is saved.
fn detected(bytes: &[u8]) -> (String, &'static str, bool) {
    let decoded = decode(bytes, None);
    assert!(!decoded.lossy && !decoded.mixed_eol);
    assert_eq!(encode(&decoded.text, decoded.format).unwrap(), bytes);
    (
        decoded.text,
        decoded.format.encoding.name(),
        decoded.format.bom,
    )
}

#[test]
fn the_encoding_is_detected_and_kept() {
    for (name, bom) in [
        ("UTF-8", false),
        ("UTF-8", true),
        ("UTF-16LE", true),
        ("UTF-16BE", true),
        ("UTF-16LE", false),
        ("UTF-16BE", false),
        ("windows-1252", false),
    ] {
        let format = Format {
            encoding: encoding(name),
            bom,
            eol: Eol::Crlf,
        };
        let bytes = encode(TEXT, format).unwrap();
        assert_eq!(detected(&bytes), (TEXT.into(), name, bom), "{name} {bom}");
    }
    assert_eq!(detected(b"\xEF\xBB\xBFa").0, "a");
    assert_eq!(detected("😀 \u{FEFF}\r\n".as_bytes()).1, "UTF-8");
    assert_eq!(detected(b""), (String::new(), "UTF-8", false));
}

#[test]
fn every_byte_survives_in_single_byte_encodings() {
    let bytes: Vec<u8> = (0..=255).filter(|b| !b"\r\n".contains(b)).collect();
    for name in [
        "windows-1252",
        "ISO-8859-2",
        "KOI8-R",
        "IBM866",
        "macintosh",
    ] {
        let decoded = decode_as(&bytes, encoding(name));
        assert!(!decoded.lossy, "{name}");
        assert_eq!(
            encode(&decoded.text, decoded.format).unwrap(),
            bytes,
            "{name}"
        );
    }
}

#[test]
fn a_wrong_encoding_is_noticed() {
    assert!(decode_as(b"Hyv\xE4\xE4", encoding("UTF-8")).lossy);
    // Half of a character at the end.
    assert!(decode_as(b"\xFF\xFEa\0b", encoding("UTF-16LE")).lossy);
    // Half of a surrogate pair.
    assert!(decode_as(b"\xFF\xFE\x3D\xD8a\0", encoding("UTF-16LE")).lossy);
}

#[test]
fn the_preferred_encoding_is_used_only_when_it_is_possible() {
    let name = |bytes: &[u8], preferred: &str| {
        decode(bytes, Some(encoding(preferred)))
            .format
            .encoding
            .name()
    };
    assert_eq!(name(b"\xE4", "ISO-8859-15"), "ISO-8859-15");
    assert_eq!(name(b"abc", "windows-1252"), "windows-1252");
    assert_eq!(name(b"abc", "UTF-16LE"), "UTF-8");
    assert_eq!(name("ä".as_bytes(), "windows-1252"), "UTF-8");
    assert_eq!(name(b"\xFF\xFEa\0", "windows-1252"), "UTF-16LE");
}

#[test]
fn characters_missing_from_the_encoding_are_listed() {
    let format = Format {
        encoding: encoding("windows-1252"),
        bom: false,
        eol: Eol::Lf,
    };
    assert_eq!(encode("ä€", format).unwrap(), b"\xE4\x80");
    assert_eq!(
        encode("a😀ЖäЖ", format).unwrap_err().characters,
        ['😀', 'Ж']
    );
    let many: String = ('а'..='я').collect();
    assert_eq!(encode(&many, format).unwrap_err().characters.len(), 10);
}

#[test]
fn line_endings_are_detected_and_converted() {
    let detect = |text: &str| {
        let decoded = decode(text.as_bytes(), None);
        (decoded.format.eol, decoded.mixed_eol)
    };
    assert_eq!(detect("a\nb\n"), (Eol::Lf, false));
    assert_eq!(detect("a\r\nb"), (Eol::Crlf, false));
    assert_eq!(detect("a\rb\r"), (Eol::Cr, false));
    assert_eq!(detect("a\r\nb\nc\n\rd"), (Eol::Lf, true));
    assert_eq!(detect("a"), (Eol::PLATFORM, false));

    let convert = |eol| {
        let format = Format {
            eol,
            ..Format::default()
        };
        String::from_utf8(encode("a\r\nb\nc\rd\n\r\n", format).unwrap()).unwrap()
    };
    assert_eq!(convert(Eol::Lf), "a\nb\nc\nd\n\n");
    assert_eq!(convert(Eol::Crlf), "a\r\nb\r\nc\r\nd\r\n\r\n");
    assert_eq!(convert(Eol::Cr), "a\rb\rc\rd\r\r");
}

#[test]
fn binary_files_are_recognized() {
    assert!(decode(b"MZ\x90\0\x03\0\0\0\x04", None).binary);
    assert!(!decode("ä\t\r\n".as_bytes(), None).binary);
}
