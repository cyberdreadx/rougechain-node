//! Text helpers for log lines and short identifiers.

/// The first `n` bytes of `s`, cut back to a character boundary: never panics, whatever `s` is.
///
/// `&s[..n]` panics when `s` is shorter than `n` or when byte `n` falls inside a multi-byte
/// character. Strings that arrive from the network (keys, hashes, addresses in a block or a
/// request) are attacker-chosen, so they must never be sliced by byte position. For an ASCII string
/// of at least `n` bytes the result is identical to `&s[..n]`.
pub fn short(s: &str, n: usize) -> &str {
    if s.len() <= n {
        return s;
    }
    let mut end = n;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

#[cfg(test)]
mod tests {
    use super::short;

    #[test]
    fn ascii_matches_a_byte_slice() {
        let key = "0123456789abcdef0123456789abcdef";
        assert_eq!(short(key, 16), &key[..16]);
        assert_eq!(short(key, 8), &key[..8]);
        assert_eq!(short(key, 32), key);
        assert_eq!(short(key, 100), key);
    }

    #[test]
    fn short_and_empty_input_is_returned_whole() {
        assert_eq!(short("", 16), "");
        assert_eq!(short("abc", 16), "abc");
    }

    #[test]
    fn never_cuts_inside_a_character() {
        // 15 ASCII bytes then a two-byte character: byte 16 is inside it.
        let s = "aaaaaaaaaaaaaaa\u{e9}tail";
        assert!(!s.is_char_boundary(16));
        assert_eq!(short(s, 16), "aaaaaaaaaaaaaaa");
        // four-byte characters only
        let t = "\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}";
        assert_eq!(short(t, 16), "\u{1F600}\u{1F600}\u{1F600}\u{1F600}");
        assert_eq!(short(t, 3), "");
        assert_eq!(short(t, 0), "");
    }
}
