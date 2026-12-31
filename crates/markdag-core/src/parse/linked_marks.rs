// `[表示](URL)` と書いた値のある印の並びを読む。リンクの中には空白と印の字が入るので、行末から 1 つずつ取る読み方では
// 印の始まりが 1 つに決まらない。値をリンクとして読むか、囲まない値として読むかも、行末まで印だけで読めるかで決まる。
// 印と値の始まりになりうる所を行の後ろから順に見て、そこから行末まで読めるかを覚え、前の所はその答えを使う。
use std::collections::HashMap;
use std::ops::Range;
use std::sync::LazyLock;

use regex::Regex;

use super::document::{QUOTED_UNIT, TrailingMark, tag_key_pattern};
use super::tag_links::{LinkReader, LinkValue};
use crate::model::util::JS_WHITESPACE;

const BLANKS: [char; 2] = [' ', '\t'];

// 印の、値の並びの前まで
static MARK_HEAD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"^(?:%[\p{{L}}\p{{N}}_-]+|\$[A-Za-z][A-Za-z0-9_-]*|#{})",
        tag_key_pattern()
    ))
    .expect("固定の正規表現")
});
static QUOTED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r#"^"{QUOTED_UNIT}*""#)).expect("固定の正規表現"));

/// 行末まで印だけが並ぶ所のうち、いちばん左から始まるものを、文書の順に返す。リンクの形の値がありえない行では読まずに空を返す。
/// 数字だけの名前と 2 つ目の $id で止まる決まりは、呼ぶ側が当てる
pub(super) fn linked_marks(line: &str) -> Vec<TrailingMark> {
    if !line.contains("](") {
        return Vec::new();
    }
    let Some(from) = line
        .match_indices(BLANKS)
        .map(|(at, _)| at + 1)
        .find(|at| line[*at..].starts_with(['%', '#', '$']))
    else {
        return Vec::new();
    };
    let heads: Vec<usize> = line[from..]
        .match_indices([':', ','])
        .map(|(at, _)| from + at + 1)
        .filter(|at| line[*at..].starts_with('['))
        .collect();
    if heads.is_empty() {
        return Vec::new();
    }
    let mut reader = LinkReader::new(line, from);
    let links: HashMap<usize, LinkValue> = heads
        .into_iter()
        .filter_map(|at| Some((at, reader.link_at(at)?)))
        .collect();
    if links.is_empty() {
        return Vec::new();
    }
    MarkTable::new(line, from, links).marks()
}

// 印 1 つの、値の並びの前 (値がなければ印) の終わりと、印の終わり
struct MarkEnds {
    head: usize,
    token: usize,
}

// 値 1 つの終わりと、その値のある印の終わり
struct ValueEnds {
    value: usize,
    token: usize,
}

// 行末まで印だけで読める所の表。キーはどれも行の中のバイトの位置
struct MarkTable<'l> {
    line: &'l str,
    // 値の始まりごとの、リンクの形
    links: HashMap<usize, LinkValue>,
    // 値の前の字 (`:` か `,`) ごと
    values: HashMap<usize, ValueEnds>,
    // 印の字 (`%` `#` `$`) ごと
    marks: HashMap<usize, MarkEnds>,
    // marks のいちばん左
    first: Option<usize>,
}

impl<'l> MarkTable<'l> {
    fn new(line: &'l str, from: usize, links: HashMap<usize, LinkValue>) -> Self {
        let mut table = MarkTable {
            line,
            links,
            values: HashMap::new(),
            marks: HashMap::new(),
            first: None,
        };
        for (at, c) in line[from..].char_indices().rev() {
            let at = from + at;
            match c {
                ',' => {
                    if let Some(ends) = table.value_after(at) {
                        table.values.insert(at, ends);
                    }
                }
                '%' | '#' | '$' if line[..at].ends_with(BLANKS) => {
                    if let Some(ends) = table.mark_at(at) {
                        table.marks.insert(at, ends);
                        table.first = Some(at);
                    }
                }
                _ => {}
            }
        }
        table
    }

    fn mark_at(&mut self, at: usize) -> Option<MarkEnds> {
        let head = at + MARK_HEAD.find(&self.line[at..])?.end();
        let is_tag = self.line[at..].starts_with('#');
        let token = if is_tag && self.line[head..].starts_with(':') {
            let ends = self.value_after(head)?;
            let token = ends.token;
            self.values.insert(head, ends);
            token
        } else {
            self.reads_on(head).then_some(head)?
        };
        Some(MarkEnds { head, token })
    }

    // at の `:` か `,` のあとの値。リンクを先に試し、そこから行末まで読めなければ、囲んだ値か囲まない値として読む
    fn value_after(&self, at: usize) -> Option<ValueEnds> {
        let start = at + 1;
        let linked = self
            .links
            .get(&start)
            .and_then(|link| self.value_until(link.range.end));
        if linked.is_some() {
            return linked;
        }
        let rest = &self.line[start..];
        let length = if rest.starts_with('"') {
            QUOTED.find(rest)?.end()
        } else {
            rest.find(|c| matches!(c, '"' | ',') || JS_WHITESPACE.contains(&c))
                .unwrap_or(rest.len())
        };
        // `,` のあとの値は空でもよく、`:` のあとには値か `,` が要る
        if length == 0 && self.line[at..].starts_with(':') && !rest.starts_with(',') {
            return None;
        }
        self.value_until(start + length)
    }

    // 値が end で終わるとき、そこから行末まで読めるか
    fn value_until(&self, end: usize) -> Option<ValueEnds> {
        let token = if self.line[end..].starts_with(',') {
            self.values.get(&end)?.token
        } else {
            self.reads_on(end).then_some(end)?
        };
        Some(ValueEnds { value: end, token })
    }

    // 印が end で終わるとき、残りが空白だけか、空白と印の並びか
    fn reads_on(&self, end: usize) -> bool {
        let rest = &self.line[end..];
        let next = rest.trim_start_matches(BLANKS);
        next.is_empty()
            || next.len() < rest.len() && self.marks.contains_key(&(self.line.len() - next.len()))
    }

    // いちばん左の印から行末まで
    fn marks(&self) -> Vec<TrailingMark> {
        let mut marks = Vec::new();
        let mut next = self.first;
        while let Some((at, ends)) = next.and_then(|at| Some((at, self.marks.get(&at)?))) {
            marks.push(TrailingMark {
                start: self.line[..at].trim_end_matches(BLANKS).len(),
                token: at..ends.token,
                links: self.links_in(at, ends),
            });
            let rest = self.line[ends.token..].trim_start_matches(BLANKS);
            next = Some(self.line.len() - rest.len());
        }
        marks
    }

    // 印の中の、リンクとして読んだ値。位置は印の字から数える
    fn links_in(&self, at: usize, ends: &MarkEnds) -> Vec<LinkValue> {
        let mut links = Vec::new();
        let mut before = ends.head;
        while before < ends.token
            && let Some(value) = self.values.get(&before)
        {
            let link = self.links.get(&(before + 1));
            if let Some(link) = link.filter(|link| link.range.end == value.value) {
                links.push(LinkValue {
                    range: moved(&link.range, at),
                    ..link.clone()
                });
            }
            before = value.value;
        }
        links
    }
}

fn moved(range: &Range<usize>, from: usize) -> Range<usize> {
    range.start - from..range.end - from
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse::document::trailing_marks;
    use crate::parse::last_mark::tests::{Random, searched_from_the_head};

    // 行の残りの全体を毎回読み直し、いちばん左から順に試す読み方。答えの基準にする
    struct Alone<'l> {
        line: &'l str,
        links: HashMap<usize, LinkValue>,
    }

    impl Alone<'_> {
        // at の印から行末までの、印の始まりと終わりとリンクの数
        fn marks(&self, at: usize) -> Option<Vec<(usize, usize, usize)>> {
            let head = at + MARK_HEAD.find(&self.line[at..])?.end();
            let (token, links, mut rest) =
                if self.line[at..].starts_with('#') && self.line[head..].starts_with(':') {
                    self.values(head)?
                } else {
                    (head, 0, self.after(head)?)
                };
            rest.insert(0, (at, token, links));
            Some(rest)
        }

        // before の字のあとの値から行末まで。(印の終わり、印の中のリンクの数、後ろの印)
        #[allow(clippy::type_complexity)]
        fn values(&self, before: usize) -> Option<(usize, usize, Vec<(usize, usize, usize)>)> {
            let start = before + 1;
            let rest = &self.line[start..];
            let link = self.links.get(&start).map(|link| (link.range.end, 1));
            let plain = match QUOTED.find(rest) {
                Some(quoted) => Some((start + quoted.end(), 0)),
                None if rest.starts_with('"') => None,
                None => {
                    let length = rest
                        .find(|c| matches!(c, '"' | ',') || JS_WHITESPACE.contains(&c))
                        .unwrap_or(rest.len());
                    let needs = self.line[before..].starts_with(':') && !rest.starts_with(',');
                    (length > 0 || !needs).then_some((start + length, 0))
                }
            };
            [link, plain].into_iter().flatten().find_map(|(end, link)| {
                if self.line[end..].starts_with(',') {
                    let (token, links, rest) = self.values(end)?;
                    Some((token, links + link, rest))
                } else {
                    Some((end, link, self.after(end)?))
                }
            })
        }

        fn after(&self, end: usize) -> Option<Vec<(usize, usize, usize)>> {
            let rest = &self.line[end..];
            let next = rest.trim_start_matches(BLANKS);
            if next.is_empty() {
                return Some(Vec::new());
            }
            if next.len() == rest.len() {
                return None;
            }
            self.marks(self.line.len() - next.len())
        }
    }

    const LETTERS: &[&str] = &[
        " ",
        " ",
        "\t",
        "[",
        "[",
        "]",
        "](",
        "](u)",
        "(",
        ")",
        ")",
        ",",
        ",[",
        ":",
        ":[",
        "#",
        " #k:",
        " #k:[",
        " #k:[a b](u)",
        " #k:[a](u),",
        ",[c d](v)",
        " #\"a b\":[",
        " %g",
        " $id",
        " #12",
        " #k",
        "\"",
        "\"",
        "\\",
        "`",
        "a",
        "あ",
        "\u{3000}",
        "\r",
    ];

    #[test]
    fn linked_marks_agree_with_trying_every_start_from_the_left() {
        let mut random = Random(53);
        let (mut linked, mut fallen) = (0, 0);
        for _ in 0..40_000 {
            let mut line = String::from("- a");
            for _ in 0..=random.below(14) {
                line.push_str(random.pick(LETTERS));
            }
            let from = line
                .match_indices(BLANKS)
                .map(|(at, _)| at + 1)
                .find(|at| line[*at..].starts_with(['%', '#', '$']));
            let expected = from.map_or_else(Vec::new, |from| {
                let mut reader = LinkReader::new(&line, from);
                let links = line
                    .match_indices('[')
                    .filter(|(at, _)| *at > from && line[..*at].ends_with([':', ',']))
                    .filter_map(|(at, _)| Some((at, reader.link_at(at)?)))
                    .collect();
                let alone = Alone { line: &line, links };
                line.match_indices(['%', '#', '$'])
                    .filter(|(at, _)| line[..*at].ends_with(BLANKS))
                    .find_map(|(at, _)| alone.marks(at))
                    .unwrap_or_default()
            });
            let found = linked_marks(&line);
            if !found.is_empty() {
                let found: Vec<(usize, usize, usize)> = found
                    .iter()
                    .map(|mark| (mark.token.start, mark.token.end, mark.links.len()))
                    .collect();
                assert_eq!(found, expected, "{line:?}");
            }

            // 止まる決まりを当てたあとにリンクの形の値が残らなければ、行末から取る読み方と同じ
            let marks = trailing_marks(&line);
            if marks.iter().any(|mark| !mark.links.is_empty()) {
                linked += 1;
                for mark in &marks {
                    for link in &mark.links {
                        let written = &line[mark.token.clone()][link.range.clone()];
                        assert!(
                            written.starts_with('[') && written.ends_with(')'),
                            "{line:?}: {written:?}"
                        );
                    }
                }
            } else {
                assert_eq!(marks, searched_from_the_head(&line).marks, "{line:?}");
                fallen += usize::from(line.contains("]("));
            }
        }
        assert!(linked > 5_000 && fallen > 5_000, "{linked}、{fallen}");
    }
}
