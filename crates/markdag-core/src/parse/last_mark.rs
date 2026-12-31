// 行の残りから、いちばん後ろの印を 1 つ見つける。印が何千も並ぶ行でも、1 つにつき行末の近くだけを読む。
// 値を `[表示](URL)` と書いた印は扱わない (囲みの外に空白が入り、下の「始まりは 1 つ」が成り立たないため)。
use regex::Regex;

use crate::parse::document::TrailingMark;

const BLANKS: [char; 2] = [' ', '\t'];

// 囲みの中に空白のある印のために、行末から何語さかのぼって調べるか。越えたら行の全体を調べる
const NEAREST_WORDS: usize = 4;

/// pattern は、空白の並び、印 1 つ、空白、行末の順に一致する正規表現。印の字の並びは、" の囲みの中でしか空白を含まないこと。
///
/// 行末までが印 1 つになる始まりは、1 つの行に 1 つしかない (囲みの中から見た読み方と外から見た読み方は、片方しか閉じない)。
/// そのため、行末に近い語から順に調べて最初に一致した所が、行の全体から探したときの答えと同じになる
pub(super) fn last_mark(rest: &str, pattern: &Regex) -> Option<TrailingMark> {
    let written = rest.trim_end_matches(BLANKS);
    let nearest = blanks_before_last_word(written)?;
    // 最後の語に " がなければ、印はその語の全体で、前の語にはまたがらない
    let words = if written[nearest..].contains('"') {
        NEAREST_WORDS
    } else {
        1
    };
    let start = std::iter::successors(Some(nearest), |start| {
        blanks_before_last_word(&written[..*start])
    })
    .take(words)
    .find(|start| pattern.is_match(&rest[*start..]))
    .or_else(|| {
        (words > 1)
            .then(|| pattern.find(rest).map(|found| found.start()))
            .flatten()
    })?;
    let blanks = written[start..].len() - written[start..].trim_start_matches(BLANKS).len();
    Some(TrailingMark {
        start,
        token: start + blanks..written.len(),
        links: Vec::new(),
    })
}

// 最後の語の前にある空白の並びの始まり。語の前に空白がなければ None
fn blanks_before_last_word(text: &str) -> Option<usize> {
    let last = text.rfind(BLANKS)?;
    Some(text[..last].trim_end_matches(BLANKS).len())
}

#[cfg(test)]
pub(super) mod tests {
    use std::sync::LazyLock;

    use super::*;
    use crate::model::util::JS_WHITESPACE;
    use crate::parse::document::{merge_tags, parse_tag, strip_annotations, trailing_marks};
    use crate::types::{NodeTag, SourcePosition};

    static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
        let quoted_unit = r#"(?:[^"\\]|\\.)"#;
        let blanks: String = JS_WHITESPACE
            .iter()
            .map(|blank| format!(r"\x{{{:X}}}", u32::from(*blank)))
            .collect();
        let plain_value = format!(r#"[^{blanks}",]+"#);
        let value = format!(r#"(?:"{quoted_unit}*"|{plain_value})"#);
        let values = format!("(?:{value}(?:,{value}?)*|(?:,{value}?)+)");
        let key = format!(r#"(?:[\p{{L}}\p{{N}}_-]+|"{quoted_unit}+")"#);
        Regex::new(&format!(
            r#"[ \t]+(%[\p{{L}}\p{{N}}_-]+|#{key}(?::{values})?|\$[A-Za-z][A-Za-z0-9_-]*)[ \t]*$"#
        ))
        .expect("固定の正規表現")
    });

    #[derive(Debug, Default, PartialEq)]
    pub(crate) struct Reading {
        pub(crate) marks: Vec<TrailingMark>,
        text: String,
        groups: Vec<String>,
        tags: Vec<NodeTag>,
        ref_id: Option<String>,
    }

    // 印を 1 つ取るたびに、行の残りの全体から探し直す読み方。答えの基準にする
    pub(crate) fn searched_from_the_head(line: &str) -> Reading {
        let mut reading = Reading::default();
        let mut rest = line;
        while let Some(captures) = TOKEN.captures(rest) {
            let whole = captures.get(0).expect("一致の全体");
            let token = captures.get(1).expect("印の字");
            let (sigil, name) = token.as_str().split_at(1);
            let digits = name.split(':').next().unwrap_or_default();
            if sigil != "$" && !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
                break;
            }
            match sigil {
                "%" => reading.groups.insert(0, name.to_string()),
                "#" => {
                    let count = |text: &str| u32::try_from(text.chars().count()).expect("短い行");
                    let at = SourcePosition {
                        line: 1,
                        column: count(&rest[..token.start()]) + 1,
                        length: count(token.as_str()),
                    };
                    reading.tags.insert(0, parse_tag(token.as_str(), &[], at));
                }
                _ if reading.ref_id.is_some() => break,
                _ => reading.ref_id = Some(name.to_string()),
            }
            let mark = TrailingMark {
                start: whole.start(),
                token: token.range(),
                links: Vec::new(),
            };
            reading.marks.insert(0, mark);
            rest = &rest[..whole.start()];
        }
        reading.text = rest.to_string();
        reading.tags = merge_tags(reading.tags);
        reading
    }

    fn assert_same_reading(line: &str) -> usize {
        let expected = searched_from_the_head(line);
        assert_eq!(trailing_marks(line), expected.marks, "{line:?}");
        // 行末の \r は印の並びの外に置かれ、取り除いたあとも残る
        for carriage in ["", "\r"] {
            if carriage.is_empty() && line.ends_with('\r') {
                continue;
            }
            let mut stripped = strip_annotations(&format!("{line}{carriage}"));
            assert_eq!(
                stripped.text,
                format!("{}{carriage}", expected.text),
                "{line:?}"
            );
            let found = stripped.annotations.shift_remove(&0).unwrap_or_default();
            assert_eq!(found.groups, expected.groups, "{line:?}");
            assert_eq!(found.tags, expected.tags, "{line:?}");
            assert_eq!(found.ref_id, expected.ref_id, "{line:?}");
        }
        expected.marks.len()
    }

    pub(crate) struct Random(pub(crate) u64);

    impl Random {
        pub(crate) fn below(&mut self, limit: usize) -> usize {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            usize::try_from(self.0 >> 33).unwrap_or(0) % limit
        }

        pub(crate) fn pick<'a>(&mut self, items: &[&'a str]) -> &'a str {
            items[self.below(items.len())]
        }
    }

    const LETTERS: &[&str] = &[
        " ", " ", " ", "\t", "\"", "\"", "\"", "\\", ",", ":", "#", "%", "$", "a", "1", "-",
        "\u{3000}", "あ", "\u{a0}", "\r",
    ];
    const MARKS: &[&str] = &[
        " %g",
        " %あ",
        " %12",
        " #k",
        " #k:v",
        " #k:v,w",
        " #k:,",
        " #12",
        " #12:v",
        " #\"12\"",
        " $id",
        "\t$n1",
        " #\"a b\":c",
        " #k:\"a b\"",
        " #k:\"a b\",\"c %d\"",
        " #k:\"a\\\" #x\"",
        " #k:\"a\\\\\"",
        " #k:\"a b c d e f\"",
        " #k:\"　\"",
        " #k:\"",
        "\"",
        " #k:",
        "  #k:v \t",
        "　%g",
        " #k:v\"w\"",
    ];

    #[test]
    fn last_mark_agrees_with_searching_the_whole_line() {
        let mut random = Random(17);
        let (mut marks, mut longest) = (0, 0);
        for round in 0..40_000 {
            let mut line = String::from("- a");
            for _ in 0..=random.below(12) {
                // 印だけの行から、印の字をばらばらに並べただけの行まで混ぜる
                let from_marks = random.below(12) < round % 13;
                line.push_str(random.pick(if from_marks { MARKS } else { LETTERS }));
            }
            let count = assert_same_reading(&line);
            marks += count;
            longest = longest.max(count);
        }
        // 印がほとんど出ない行ばかりになっていないこと
        assert!(
            marks > 20_000 && longest > 8,
            "印 {marks}、いちばん多い行 {longest}"
        );
    }

    #[test]
    fn last_mark_reads_quoted_blanks_near_and_far_from_the_end() {
        for (line, count) in [
            ("- a #k:\"b c\"", 1),
            ("- a #k:\"b c d e\"", 1),
            ("- a #k:\"b c d e f\" %g", 2),
            ("- a #k:\"b c d e f g h i\"  ", 1),
            ("- a #x:\"b c d e f g h i\" #y:\"b c d e f g h i\"", 2),
            ("- a \"b c d e f g h i\"", 0),
            ("- a #k:\"b %c", 1),
            ("- a", 0),
            ("-  ", 0),
        ] {
            assert_eq!(assert_same_reading(line), count, "{line:?}");
        }
    }
}
