use super::books::BOOKS;
use super::parser::parse_spoken_number;

/// A fuzzy match of a Bible book name found in text.
#[derive(Debug, Clone)]
pub struct FuzzyMatch {
    pub book_name: String,
    pub book_number: i32,
    pub start: usize,
    pub end: usize,
    pub distance: usize,
}

/// Compute the Levenshtein edit distance between two strings.
fn levenshtein(a: &str, b: &str) -> usize {
    let a_len = a.len();
    let b_len = b.len();

    if a_len == 0 {
        return b_len;
    }
    if b_len == 0 {
        return a_len;
    }

    // Use a single-row DP approach for efficiency
    let mut prev_row: Vec<usize> = (0..=b_len).collect();
    let mut curr_row: Vec<usize> = vec![0; b_len + 1];

    for (i, a_ch) in a.chars().enumerate() {
        curr_row[0] = i + 1;
        for (j, b_ch) in b.chars().enumerate() {
            let cost = usize::from(a_ch != b_ch);
            curr_row[j + 1] = (prev_row[j] + cost)
                .min(prev_row[j + 1] + 1)
                .min(curr_row[j] + 1);
        }
        std::mem::swap(&mut prev_row, &mut curr_row);
    }

    prev_row[b_len]
}

/// Determine the maximum allowed edit distance for a book name.
/// Short names (≤4 chars like "Mark", "Ruth", "Joel") only allow 1 edit
/// to prevent false positives like "Mara" → "Mark".
fn max_distance_for(name: &str) -> usize {
    if name.len() <= 4 {
        1  // "Mark", "Ruth", "Joel" — only 1 edit allowed
    } else if name.len() <= 8 {
        2
    } else {
        3  // "Philippians", "Deuteronomy" — allow 3 for very long names
    }
}

/// Whether `word` (lowercase, punctuation-trimmed) introduces a chapter:
/// "4", "4:13", "chapter", or a spoken number like "four".
fn starts_chapter(word: &str) -> bool {
    word.starts_with(|c: char| c.is_ascii_digit())
        || word == "chapter"
        || parse_spoken_number(word).is_some_and(|n| n > 0)
}

/// Find Bible book names in text using fuzzy (Levenshtein) matching.
///
/// Each whitespace-delimited token (and each consecutive pair of tokens for
/// multi-word book names like "1 Corinthians" or "Song of Solomon") is
/// compared against all 66 canonical book names. A match is returned when
/// the edit distance is within the allowed threshold.
///
/// Two guards keep everyday words from becoming books (live-transcript false
/// positives: "in the house. Next verse." → Hosea 1:1, "came from verse 1" →
/// James 1:1):
/// - Tokens are trimmed of surrounding punctuation, so `"house."` is compared
///   as `"house"` rather than gaining an edit that happens to land on "hosea".
/// - A near-miss is only accepted when a chapter follows it — a digit, a
///   spoken number, or the word "chapter". A misheard book name is only worth
///   rescuing when the speaker is clearly citing a reference.
pub fn fuzzy_find_books(text: &str) -> Vec<FuzzyMatch> {
    let mut matches: Vec<FuzzyMatch> = Vec::new();
    let text_lower = text.to_lowercase();

    // Collect word spans: (start_byte, end_byte) into `text_lower`,
    // punctuation-trimmed.
    let words: Vec<(usize, usize)> = {
        let mut v = Vec::new();
        let mut i = 0;
        let bytes = text_lower.as_bytes();
        while i < bytes.len() {
            // Skip whitespace
            if bytes[i].is_ascii_whitespace() {
                i += 1;
                continue;
            }
            let mut start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            let mut end = i;
            while start < end && bytes[start].is_ascii_punctuation() {
                start += 1;
            }
            while end > start && bytes[end - 1].is_ascii_punctuation() {
                end -= 1;
            }
            if start < end {
                v.push((start, end));
            }
        }
        v
    };

    // Try single-word matches and multi-word windows (up to 4 tokens for
    // names like "Song of Solomon").
    for window_size in 1..=4 {
        for wi in 0..words.len() {
            if wi + window_size > words.len() {
                break;
            }
            let span_start = words[wi].0;
            let span_end = words[wi + window_size - 1].1;
            let candidate = &text_lower[span_start..span_end];
            let next_word = words
                .get(wi + window_size)
                .map(|&(s, e)| &text_lower[s..e]);
            if !next_word.is_some_and(starts_chapter) {
                continue;
            }

            for book in BOOKS {
                let book_lower = book.name.to_lowercase();
                let max_dist = max_distance_for(&book_lower);

                // Quick length filter: if lengths differ by more than max_dist, skip
                let len_diff = if candidate.len() > book_lower.len() {
                    candidate.len() - book_lower.len()
                } else {
                    book_lower.len() - candidate.len()
                };
                if len_diff > max_dist {
                    continue;
                }

                let dist = levenshtein(candidate, &book_lower);
                if dist > 0 && dist <= max_dist {
                    // Avoid overlapping with an already-found match at the same position
                    let dominated = matches.iter().any(|m| {
                        m.start == span_start && m.end == span_end && m.distance <= dist
                    });
                    if !dominated {
                        matches.push(FuzzyMatch {
                            book_name: book.name.to_string(),
                            book_number: book.number,
                            start: span_start,
                            end: span_end,
                            distance: dist,
                        });
                    }
                }
            }
        }
    }

    // De-duplicate: for overlapping spans keep the lowest-distance match.
    matches.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.distance.cmp(&b.distance)));
    let mut result: Vec<FuzzyMatch> = Vec::new();
    let mut last_end: usize = 0;
    for m in matches {
        if m.start >= last_end {
            last_end = m.end;
            result.push(m);
        }
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_levenshtein_identical() {
        assert_eq!(levenshtein("hello", "hello"), 0);
    }

    #[test]
    fn test_levenshtein_empty() {
        assert_eq!(levenshtein("", "abc"), 3);
        assert_eq!(levenshtein("abc", ""), 3);
    }

    #[test]
    fn test_levenshtein_substitution() {
        // filipians vs philippians: f→ph (1 sub), i→i ok, l→l ok, i→i ok, p→p ok, i→i ok, a→a ok, n→n ok, s→s ok
        // Actually: "filipians" (9 chars) vs "philippians" (11 chars)
        let d = levenshtein("filipians", "philippians");
        assert!(d <= 3, "distance was {d}");
    }

    #[test]
    fn test_fuzzy_filipians() {
        let matches = fuzzy_find_books("in Filipians chapter 4");
        assert!(!matches.is_empty());
        assert_eq!(matches[0].book_name, "Philippians");
    }

    #[test]
    fn test_fuzzy_revelations() {
        // Common misspelling: "Revelations" (extra 's' but that's just 1 edit from "Revelation")
        let matches = fuzzy_find_books("Revelations 21:1");
        assert!(!matches.is_empty());
        assert_eq!(matches[0].book_name, "Revelation");
    }

    #[test]
    fn test_fuzzy_no_false_positive() {
        // A totally unrelated word should not match any book
        let matches = fuzzy_find_books("programming is fun");
        assert!(matches.is_empty());
    }

    // Regressions from a live service transcript (2026-11-05): everyday words
    // within two edits of a book name were promoted to auto-queued references.
    #[test]
    fn test_fuzzy_house_is_not_hosea() {
        let text = "There was news spreading everywhere that he was in the house. Next verse.";
        assert!(fuzzy_find_books(text).is_empty());
    }

    #[test]
    fn test_fuzzy_came_is_not_james() {
        let text = "No. Really came from verse 1. You see the whole story. Really came from verse 1.";
        assert!(fuzzy_find_books(text).is_empty());
    }

    #[test]
    fn test_fuzzy_requires_following_chapter() {
        assert!(fuzzy_find_books("we read in Filipians today").is_empty());
        assert!(fuzzy_find_books("Hebrws").is_empty());
        let spoken = fuzzy_find_books("open to Filipians four verse thirteen");
        assert_eq!(spoken[0].book_name, "Philippians");
    }

    #[test]
    fn test_fuzzy_trims_punctuation() {
        let matches = fuzzy_find_books("turn to \"Filipians\" 4:13");
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].book_name, "Philippians");
        // Span excludes the quote so the parser sees the reference right after.
        let text = "turn to \"Filipians\" 4:13";
        assert_eq!(&text[matches[0].start..matches[0].end], "Filipians");
    }

    #[test]
    fn test_fuzzy_hebrews_misspelled() {
        let matches = fuzzy_find_books("in Hebrws chapter 11");
        assert!(!matches.is_empty());
        assert_eq!(matches[0].book_name, "Hebrews");
    }
}
