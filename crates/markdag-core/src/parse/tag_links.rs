// タグの値 1 つに付いたリンクを読む。リンクになるのは、`[表示](URL "題")` と書いた値と、値の全部が URL のもの。
// `[表示](URL)` の範囲、URL、題は、題のリンクを読むのと同じ解析器に決めさせ、かっこ、`\`、`<…>` をここで数えない。
// 同じ行のほかの字 (逆引用符、`<`、`$` など) が値の中の字と組になると、解析器にはリンクが見えなくなるので、
// 行を続けて読んで見つからなかった値だけ、その値の頭から読み直す。
use std::ops::Range;

use comrak::arena_tree::NodeEdge;
use comrak::nodes::{AstNode, NodeValue, Sourcepos};
use comrak::{Arena, parse_document};

use super::html::{normalize_link, validate_link};
use super::inline_marks::comrak_options;
use crate::model::util::{JS_WHITESPACE, js_trim};

// 読み直しで見る字の数の上限。値ごとに決まった量しか読まないので、時間が行の長さに比例する
const REREAD_CHARS: usize = 4096;
// 読み直しで、切り取る終わりを試す数の上限
const REREAD_ENDS: usize = 4;

/// `[表示](URL)` と書いた値 1 つ
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct LinkValue {
    /// `[` から `)` までの、バイトの位置
    pub(crate) range: Range<usize>,
    /// 表示の文字。字は `\` の逃がしと文字参照を戻したもの、飾りは書いたままの字
    pub(crate) text: String,
    pub(crate) href: String,
    pub(crate) title: Option<String>,
}

/// 値の全部が URL (`スキーム://…` か `mailto:…`) なら、そのリンク先。空白のある値と、題のリンクでも断る URL は None
pub(super) fn url_href(value: &str) -> Option<String> {
    let (scheme, rest) = value.split_once(':')?;
    let is_scheme = scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        && scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'));
    let place = if scheme.eq_ignore_ascii_case("mailto") {
        rest
    } else {
        rest.strip_prefix("//")?
    };
    if !is_scheme || place.is_empty() || value.contains(JS_WHITESPACE) {
        return None;
    }
    checked_href(value)
}

// 題のリンクの href と同じ形に直した URL。題のリンクで断るものは None
fn checked_href(url: &str) -> Option<String> {
    Some(normalize_link(url)).filter(|href| validate_link(href))
}

/// 1 つの行の、値の頭からのリンクの形を読む。値は前から順に尋ねると、読み直しの結果を使い回せる
pub(super) struct LinkReader<'l> {
    line: &'l str,
    // 行を続けて読んだもの
    whole: Reading,
    // いちばん新しい読み直し
    again: Option<Reading>,
    // `](` の位置
    middles: Vec<usize>,
    // すぐ後ろで値が終わる `)` の、後ろの位置
    ends: Vec<usize>,
    // 行の字の始まりの位置
    chars: Vec<usize>,
    reread_chars: usize,
}

impl<'l> LinkReader<'l> {
    /// from は、行の中で印になりうる最初の字の位置
    pub(super) fn new(line: &'l str, from: usize) -> Self {
        Self::with_limit(line, from, REREAD_CHARS)
    }

    fn with_limit(line: &'l str, from: usize, reread_chars: usize) -> Self {
        LinkReader {
            line,
            whole: Reading::new(line, from..line.len()),
            again: None,
            middles: line.match_indices("](").map(|(at, _)| at).collect(),
            ends: line
                .match_indices(')')
                .map(|(at, _)| at + 1)
                .filter(|end| ends_value(line, *end))
                .collect(),
            chars: line.char_indices().map(|(at, _)| at).collect(),
            reread_chars,
        }
    }

    /// at (値の頭。`:` か `,` のすぐ後ろ) から始まり、すぐ後ろで値が終わるリンク。リンクにしない形 (URL か表示が空、断る URL) は None
    pub(super) fn link_at(&mut self, at: usize) -> Option<LinkValue> {
        self.found_at(at)?.accepted(self.line)
    }

    fn found_at(&mut self, at: usize) -> Option<ReadLink> {
        let line = self.line;
        let whole_value = |link: &ReadLink| ends_value(line, link.range.end);
        if let Some(link) = self.whole.link_from(at).filter(|link| whole_value(link)) {
            return Some(link.clone());
        }
        let limit = self.chars_after(at, self.reread_chars);
        let next_middle = self.middles.partition_point(|middle| *middle < at);
        let middle = *self.middles.get(next_middle)?;
        if middle >= limit {
            return None;
        }
        // 前の字がリンクを隠すとき
        if let Some(link) = self.read_again(at, limit).filter(whole_value) {
            return Some(link);
        }
        // 後ろの字がリンクを隠すとき
        let first = self.ends.partition_point(|end| *end <= middle);
        let ends: Vec<usize> = self
            .ends
            .iter()
            .skip(first)
            .take(REREAD_ENDS)
            .copied()
            .filter(|end| *end <= limit)
            .collect();
        ends.into_iter().find_map(|end| {
            self.read_again(at, end)
                .filter(|link| link.range.end == end)
        })
    }

    // at から end までの字だけを読ませたときに、at から始まるリンク。前に読んだものから同じ答えが分かれば、読み直さない
    fn read_again(&mut self, at: usize, end: usize) -> Option<ReadLink> {
        let known = [Some(&self.whole), self.again.as_ref()];
        if let Some(link) = (known.into_iter().flatten()).find_map(|read| read.answer(at, end)) {
            return link.cloned();
        }
        // 後ろの値にも使えるよう、上限の 2 倍の先まで読む
        let far = self.chars_after(at, 2 * self.reread_chars);
        let again = self.again.insert(Reading::new(self.line, at..far));
        match again.answer(at, end) {
            Some(link) => link.cloned(),
            None => Reading::new(self.line, at..end).link_from(at).cloned(),
        }
    }

    // at から count 字だけ後ろの位置。行が先に終われば行末
    fn chars_after(&self, at: usize, count: usize) -> usize {
        let index = self.chars.partition_point(|start| *start < at);
        self.chars
            .get(index + count)
            .copied()
            .unwrap_or(self.line.len())
    }
}

// 値の終わりの、すぐ後ろに書ける字か
fn ends_value(line: &str, end: usize) -> bool {
    matches!(line.as_bytes().get(end), None | Some(b',' | b' ' | b'\t'))
}

// 解析器が読んだリンク 1 つ
#[derive(Debug, Clone)]
struct ReadLink {
    range: Range<usize>,
    text: String,
    url: String,
    title: String,
    // 表示の中に別のリンクがある
    holds_link: bool,
}

impl ReadLink {
    fn accepted(self, line: &str) -> Option<LinkValue> {
        // 解析器に渡すときに替えた字を含むものは、書いた字と違う読み方になるので採らない
        let is_changed = line
            .get(self.range.clone())
            .is_none_or(|written| written.contains(UNREADABLE));
        if self.holds_link || is_changed || self.url.is_empty() || js_trim(&self.text).is_empty() {
            return None;
        }
        Some(LinkValue {
            href: checked_href(&self.url)?,
            range: self.range,
            text: self.text,
            title: Some(self.title).filter(|title| !title.is_empty()),
        })
    }
}

// 行を分けるか、字の数が変わるために、そのまま解析器に渡せない字。空白にして渡す
const UNREADABLE: [char; 2] = ['\r', '\0'];

// 行の一部を、段落の字として解析器に読ませた結果。位置はどれも行の中のバイトの位置
struct Reading {
    range: Range<usize>,
    // 始まりの順
    links: Vec<ReadLink>,
    // 途中で切ると読み方の変わるもの (リンク、画像、コード、数式、生の HTML) の範囲。始まりの順で、重なるものはまとめる
    solids: Vec<Range<usize>>,
}

impl Reading {
    fn new(line: &str, range: Range<usize>) -> Self {
        // 書き始めがブロックに読まれないよう、字を 1 つ前に置く
        const LEAD: &str = "a";
        let part = line.get(range.clone()).unwrap_or_default();
        let source = format!("{LEAD}{}", part.replace(UNREADABLE, " "));
        let place = |sourcepos: Sourcepos| {
            // 解析器の桁は 1 始まりで、終わりの字を含む
            let start = range.start + sourcepos.start.column.saturating_sub(1 + LEAD.len());
            start..range.start + sourcepos.end.column.saturating_sub(LEAD.len())
        };
        // 字と飾りが、中身の前 (starts) か後ろに書いている字。字は読んだもの、飾りは書いたまま
        let own_text = |node: &AstNode<'_>, starts: bool| {
            let data = node.data();
            let at = place(data.sourcepos);
            let written = match (&data.value, starts) {
                (NodeValue::Text(text), true) => return text.to_string(),
                (NodeValue::Text(_), false) => return String::new(),
                (_, true) => {
                    let child = node
                        .first_child()
                        .map(|child| place(child.data().sourcepos));
                    at.start..child.map_or(at.end, |child| child.start)
                }
                (_, false) => {
                    let child = node.last_child().map(|child| place(child.data().sourcepos));
                    child.map_or(at.end, |child| child.end)..at.end
                }
            };
            line.get(written).unwrap_or_default().to_string()
        };

        let arena = Arena::new();
        let mut links: Vec<ReadLink> = Vec::new();
        let mut solids: Vec<Range<usize>> = Vec::new();
        // いま中にいるリンク (links の添字)。字はいちばん内側のものだけに足す (外側は、別のリンクを持つので採らない)
        let mut open: Vec<usize> = Vec::new();
        for edge in parse_document(&arena, &source, &comrak_options()).traverse() {
            let (node, starts) = match edge {
                NodeEdge::Start(node) => (node, true),
                NodeEdge::End(node) => (node, false),
            };
            let data = node.data();
            let at = place(data.sourcepos);
            if starts && is_solid(&data.value) {
                match solids.last_mut().filter(|last| at.start < last.end) {
                    Some(last) => last.end = last.end.max(at.end),
                    None => solids.push(at.clone()),
                }
            }
            let outer = open.last().and_then(|index| links.get_mut(*index));
            match (&data.value, starts) {
                (NodeValue::Link(link), true) => {
                    if let Some(outer) = outer {
                        outer.holds_link = true;
                    }
                    open.push(links.len());
                    links.push(ReadLink {
                        range: at,
                        text: String::new(),
                        url: link.url.clone(),
                        title: link.title.clone(),
                        holds_link: false,
                    });
                }
                (NodeValue::Link(_), false) => {
                    open.pop();
                }
                _ => {
                    if let Some(outer) = outer {
                        outer.text.push_str(&own_text(node, starts));
                    }
                }
            }
        }
        Reading {
            range,
            links,
            solids,
        }
    }

    fn link_from(&self, at: usize) -> Option<&ReadLink> {
        self.links
            .binary_search_by_key(&at, |link| link.range.start)
            .ok()
            .and_then(|index| self.links.get(index))
    }

    // at から end までの字だけを読ませたときの、at から始まるリンク (なければ内側が None)。この結果から分からなければ外側が None。
    // 解析器は前から順に読み、切り取って読み方が変わるのは、切った所をまたぐもの (solids) だけなので、どちらの端もまたがれて
    // いなければ同じ答えになる。リンクが end までに閉じていれば、その後ろがまたがれていても同じ
    fn answer(&self, at: usize, end: usize) -> Option<Option<&ReadLink>> {
        if at < self.range.start || self.cuts(at) {
            return None;
        }
        match self.link_from(at) {
            Some(link) if link.range.end <= end => Some(Some(link)),
            _ => (end <= self.range.end && !self.cuts(end)).then_some(None),
        }
    }

    fn cuts(&self, at: usize) -> bool {
        let next = self.solids.partition_point(|solid| solid.start < at);
        next.checked_sub(1)
            .and_then(|index| self.solids.get(index))
            .is_some_and(|solid| at < solid.end)
    }
}

fn is_solid(value: &NodeValue) -> bool {
    matches!(
        value,
        NodeValue::Link(_)
            | NodeValue::Image(_)
            | NodeValue::Code(_)
            | NodeValue::Math(_)
            | NodeValue::HtmlInline(_)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse::last_mark::tests::Random;

    // 前に読んだものを使い回さない読み方。答えの基準にする
    fn read_alone(line: &str, from: usize, at: usize, reread_chars: usize) -> Option<LinkValue> {
        let whole_value = |link: &ReadLink| ends_value(line, link.range.end);
        let read = |start: usize, end: usize| {
            Reading::new(line, start..end)
                .link_from(at)
                .cloned()
                .filter(whole_value)
        };
        let limit = line[at..]
            .char_indices()
            .nth(reread_chars)
            .map_or(line.len(), |(length, _)| at + length);
        let middle = at + line[at..limit].find("](").unwrap_or(line.len());
        let cut = || {
            (at + 1..=limit)
                .filter(|end| {
                    *end > middle && line.as_bytes()[*end - 1] == b')' && ends_value(line, *end)
                })
                .take(REREAD_ENDS)
                .find_map(|end| read(at, end).filter(|link| link.range.end == end))
        };
        read(from, line.len())
            .or_else(|| (middle < line.len()).then(|| read(at, limit)).flatten())
            .or_else(cut)?
            .accepted(line)
    }

    const LETTERS: &[&str] = &[
        "[",
        "[",
        "]",
        "](",
        "](",
        "(",
        ")",
        ")",
        ",",
        ",[",
        ",[",
        " ",
        "`",
        "`",
        "``",
        "$",
        "$$",
        "<",
        ">",
        "<a b=\"",
        "\">",
        "<!--",
        "-->",
        "\\",
        "\"",
        "'",
        "!",
        "![",
        "a",
        "é",
        "1",
        "*",
        "~",
        "^",
        "&amp;",
        "\r",
        "<https://a.b>",
        "[x](u)",
        ",[y](v)",
    ];

    #[test]
    fn tag_links_reuse_gives_the_same_answer_as_reading_each_value_alone() {
        let mut random = Random(41);
        let (mut links, mut hidden) = (0, 0);
        for round in 0..30_000 {
            let mut line = String::from(" #k:");
            for _ in 0..=random.below(24) {
                line.push_str(random.pick(LETTERS));
            }
            // 上限の境目も通るよう、短い上限でも読む
            let reread_chars = [4, 9, 20, REREAD_CHARS][round % 4];
            let mut reader = LinkReader::with_limit(&line, 1, reread_chars);
            let heads = line.match_indices('[').map(|(at, _)| at);
            for at in heads.filter(|at| line[..*at].ends_with([':', ','])) {
                let found = reader.link_at(at);
                assert_eq!(
                    found,
                    read_alone(&line, 1, at, reread_chars),
                    "{line:?} の {at}、上限 {reread_chars}"
                );
                links += usize::from(found.is_some());
                hidden += usize::from(found.is_some() && reader.whole.link_from(at).is_none());
            }
        }
        // 読み直しで見つかるものも、十分に出ていること
        assert!(links > 2_000 && hidden > 100, "{links}、うち {hidden}");
    }

    #[test]
    fn tag_links_url_needs_a_scheme_and_a_place() {
        for (value, href) in [
            ("https://a.b", Some("https://a.b")),
            ("a://b", Some("a://b")),
            ("MAILTO:a@b.c", Some("MAILTO:a@b.c")),
            ("a://", None),
            ("a:b", None),
            ("mailto:", None),
            ("", None),
            (":", None),
            ("+a://b", None),
            ("é://b", None),
            ("https://a.b c", None),
            ("https://a.b\u{3000}c", None),
            ("file://a", None),
        ] {
            assert_eq!(url_href(value).as_deref(), href, "{value:?}");
        }
    }
}
