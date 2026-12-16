//! The messages of the Language Server Protocol: a `Content-Length` header, an empty line, and
//! that many bytes of UTF-8 JSON.

use std::io::{self, BufRead, Write};

/// Reads the next message; `None` at the end of the stream.
pub fn read_message(reader: &mut impl BufRead) -> io::Result<Option<String>> {
    let mut length: Option<usize> = None;
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return if length.is_none() {
                Ok(None)
            } else {
                Err(io::ErrorKind::UnexpectedEof.into())
            };
        }
        let header = line.trim_end_matches(['\r', '\n']);
        if header.is_empty() {
            if length.is_some() {
                break;
            }
            // Tolerate empty lines between messages.
            continue;
        }
        if let Some((name, value)) = header.split_once(':') {
            if name.trim().eq_ignore_ascii_case("Content-Length") {
                length = Some(value.trim().parse().map_err(|_| invalid(header))?);
            }
        } else {
            return Err(invalid(header));
        }
    }
    let mut body = vec![0; length.unwrap_or(0)];
    reader.read_exact(&mut body)?;
    String::from_utf8(body)
        .map(Some)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

/// Writes a message and flushes it.
pub fn write_message(writer: &mut impl Write, message: &str) -> io::Result<()> {
    write!(writer, "Content-Length: {}\r\n\r\n", message.len())?;
    writer.write_all(message.as_bytes())?;
    writer.flush()
}

fn invalid(header: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!("Invalid header: {header}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::BufReader;

    #[test]
    fn messages_go_both_ways() {
        let mut written = Vec::new();
        write_message(&mut written, r#"{"text":"äö"}"#).unwrap();
        write_message(&mut written, "{}").unwrap();
        assert!(written.starts_with(b"Content-Length: 15\r\n\r\n"));

        let mut reader = BufReader::new(written.as_slice());
        assert_eq!(
            read_message(&mut reader).unwrap().as_deref(),
            Some(r#"{"text":"äö"}"#)
        );
        assert_eq!(read_message(&mut reader).unwrap().as_deref(), Some("{}"));
        assert_eq!(read_message(&mut reader).unwrap(), None);
    }

    #[test]
    fn other_headers_are_ignored() {
        let input = b"Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: 2\r\n\r\n{}";
        let mut reader = BufReader::new(&input[..]);
        assert_eq!(read_message(&mut reader).unwrap().as_deref(), Some("{}"));
    }

    #[test]
    fn a_cut_message_is_an_error() {
        let mut reader = BufReader::new(&b"Content-Length: 10\r\n\r\n{}"[..]);
        assert!(read_message(&mut reader).is_err());
        let mut reader = BufReader::new(&b"Content-Length: 10\r\n"[..]);
        assert!(read_message(&mut reader).is_err());
    }
}
