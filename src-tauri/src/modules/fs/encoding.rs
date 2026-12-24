//! Text encodings a "super editor" is expected to just open.
//!
//! Only what actually shows up on a Windows laptop full of legacy files: UTF-8
//! (with or without a BOM), UTF-16 in both byte orders (BOM'd or not — the
//! Windows tooling that writes `.reg`, PowerShell transcripts and old logs is
//! not consistent about it), and Windows-1252 as the last resort for anything
//! byte-oriented that has no NULs. Hand-rolled instead of pulling `encoding_rs`
//! in: these four are the whole set, and the round trip has to be exact.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum Encoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    Windows1252,
}

impl Encoding {
    /// What the editor's status line says. Short enough to sit next to the EOL.
    pub fn label(self) -> &'static str {
        match self {
            Encoding::Utf8 => "UTF-8",
            Encoding::Utf8Bom => "UTF-8 BOM",
            Encoding::Utf16Le => "UTF-16 LE",
            Encoding::Utf16Be => "UTF-16 BE",
            Encoding::Windows1252 => "Windows-1252",
        }
    }
}

/// The 0x80..=0x9F window is the only place Windows-1252 disagrees with
/// Latin-1; the rest of the byte range maps straight to the code point.
const CP1252_HIGH: [char; 32] = [
    '\u{20AC}', '\u{FFFD}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{FFFD}', '\u{017D}', '\u{FFFD}',
    '\u{FFFD}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{FFFD}', '\u{017E}', '\u{0178}',
];

fn cp1252_decode(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|&b| match b {
            0x80..=0x9F => CP1252_HIGH[(b - 0x80) as usize],
            _ => b as char,
        })
        .collect()
}

/// `None` for any character the codepage cannot carry — the caller falls back
/// to UTF-8 rather than writing a lossy `?` into the human's file.
fn cp1252_encode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len());
    for ch in s.chars() {
        let c = ch as u32;
        if c < 0x80 || (0xA0..=0xFF).contains(&c) {
            out.push(c as u8);
        } else {
            let i = CP1252_HIGH.iter().position(|&h| h == ch && h != '\u{FFFD}')?;
            out.push(0x80 + i as u8);
        }
    }
    Some(out)
}

fn utf16_decode(bytes: &[u8], little: bool) -> Option<String> {
    if !bytes.len().is_multiple_of(2) {
        return None;
    }
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| {
            if little {
                u16::from_le_bytes(*c)
            } else {
                u16::from_be_bytes(*c)
            }
        })
        .collect();
    String::from_utf16(&units).ok()
}

fn utf16_encode(s: &str, little: bool) -> Vec<u8> {
    // The BOM goes back in: a UTF-16 file without one is unreadable to half the
    // Windows tools that will open it next.
    let mut out = Vec::with_capacity(2 + s.len() * 2);
    let bom: u16 = 0xFEFF;
    let push = |out: &mut Vec<u8>, u: u16| {
        if little {
            out.extend_from_slice(&u.to_le_bytes());
        } else {
            out.extend_from_slice(&u.to_be_bytes());
        }
    };
    push(&mut out, bom);
    for u in s.encode_utf16() {
        push(&mut out, u);
    }
    out
}

/// A NUL in the high byte of every unit, and never in the low one, is the shape
/// ASCII takes when widened to 16 bits: UTF-16 that forgot its BOM. Checked on
/// a prefix, so a huge file costs the same as a small one.
fn looks_like_bomless_utf16(bytes: &[u8], little: bool) -> bool {
    const SAMPLE: usize = 4096;
    let n = bytes.len().min(SAMPLE) & !1;
    if n < 16 || !bytes.len().is_multiple_of(2) {
        return false;
    }
    for i in (0..n).step_by(2) {
        let (hi, lo) = if little { (i + 1, i) } else { (i, i + 1) };
        // A non-NUL high byte breaks the pattern; a NUL low byte would be a
        // real NUL character, which text does not have.
        if bytes[hi] != 0 || bytes[lo] == 0 {
            return false;
        }
    }
    true
}

pub struct Decoded {
    pub text: String,
    pub encoding: Encoding,
}

/// `None` means "these bytes are not text in any encoding we speak" — the
/// caller shows them as bytes instead of pretending.
pub fn decode(bytes: &[u8]) -> Option<Decoded> {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        if let Ok(text) = std::str::from_utf8(rest) {
            return Some(Decoded {
                text: text.to_string(),
                encoding: Encoding::Utf8Bom,
            });
        }
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        if let Some(text) = utf16_decode(rest, true) {
            return Some(Decoded {
                text,
                encoding: Encoding::Utf16Le,
            });
        }
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        if let Some(text) = utf16_decode(rest, false) {
            return Some(Decoded {
                text,
                encoding: Encoding::Utf16Be,
            });
        }
    }
    // A NUL is the fork in the road. NUL is *valid* UTF-8, so testing UTF-8
    // first would hand back a "text" file full of \0 — which is how a widened
    // ASCII file (bomless UTF-16) used to read as garbage.
    const SNIFF: usize = 8 * 1024;
    if bytes[..bytes.len().min(SNIFF)].contains(&0) {
        for little in [true, false] {
            if looks_like_bomless_utf16(bytes, little) {
                if let Some(text) = utf16_decode(bytes, little) {
                    return Some(Decoded {
                        text,
                        encoding: if little {
                            Encoding::Utf16Le
                        } else {
                            Encoding::Utf16Be
                        },
                    });
                }
            }
        }
        return None; // real bytes: the editor shows them as bytes
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Some(Decoded {
            text: text.to_string(),
            encoding: Encoding::Utf8,
        });
    }
    // No NUL and not UTF-8: a byte-oriented codepage, and 1252 is the one this
    // laptop's legacy files are actually in. Never fails, by construction.
    Some(Decoded {
        text: cp1252_decode(bytes),
        encoding: Encoding::Windows1252,
    })
}

/// Writes the file back in the encoding it was opened in. Falls back to UTF-8
/// when the edit introduced characters the original encoding cannot hold —
/// losing the character would be worse than losing the codepage.
pub fn encode(text: &str, encoding: Encoding) -> Vec<u8> {
    match encoding {
        Encoding::Utf8 => text.as_bytes().to_vec(),
        Encoding::Utf8Bom => {
            let mut out = vec![0xEF, 0xBB, 0xBF];
            out.extend_from_slice(text.as_bytes());
            out
        }
        Encoding::Utf16Le => utf16_encode(text, true),
        Encoding::Utf16Be => utf16_encode(text, false),
        Encoding::Windows1252 => cp1252_encode(text).unwrap_or_else(|| text.as_bytes().to_vec()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_trip(text: &str, enc: Encoding) {
        let bytes = encode(text, enc);
        let back = decode(&bytes).expect("re-decodes as text");
        assert_eq!(back.text, text, "{enc:?} text survived");
        assert_eq!(back.encoding, enc, "{enc:?} encoding survived");
    }

    #[test]
    fn every_encoding_round_trips() {
        round_trip("hello\nworld", Encoding::Utf8);
        round_trip("hello\nworld", Encoding::Utf8Bom);
        round_trip("olá — ação\r\n", Encoding::Utf16Le);
        round_trip("olá — ação\r\n", Encoding::Utf16Be);
        round_trip("olá café ação", Encoding::Windows1252);
    }

    #[test]
    fn latin1_bytes_open_as_text_not_binary() {
        // "não" in Windows-1252: invalid UTF-8, no NUL, plainly a text file.
        let d = decode(&[0x6E, 0xE3, 0x6F]).expect("decodes");
        assert_eq!(d.text, "não");
        assert_eq!(d.encoding, Encoding::Windows1252);
    }

    #[test]
    fn bomless_utf16_is_still_text() {
        let mut bytes = Vec::new();
        for ch in "SELECT * FROM users WHERE id = 1;".encode_utf16() {
            bytes.extend_from_slice(&ch.to_le_bytes());
        }
        let d = decode(&bytes).expect("decodes");
        assert!(d.text.starts_with("SELECT"));
        assert_eq!(d.encoding, Encoding::Utf16Le);
    }

    #[test]
    fn a_real_binary_stays_binary() {
        assert!(decode(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01]).is_none());
    }

    #[test]
    fn an_edit_beyond_the_codepage_falls_back_to_utf8() {
        // 日 has no Windows-1252 byte: keep the character, drop the codepage.
        let bytes = encode("日", Encoding::Windows1252);
        assert_eq!(std::str::from_utf8(&bytes).unwrap(), "日");
    }
}
