// 原文なし。
// 次の行から始まる名前を印の行へ上げるときの、名前の中の生の HTML の直し。印の行に書いた HTML は文字に読まれるので、Markdown に同じ
// 書き方のある飾り (属性のない <em> など)、リンク、画像はその記号に替え、ほかの HTML は、その手前で行を分けて次の行に残す。
// 題を見出しに書くときも、同じ直しを使う。
use std::ops::Range;
use std::sync::LazyLock;

use regex::{Captures, Regex};
use unicode_normalization::char::is_combining_mark;

use super::verify::words;
use crate::parse::{RawHtml, decode_attribute_refs, normalize_link, parse_document, raw_html_in};

// 飾りの要素のタグ
static DECORATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<(/?)(em|i|strong|b|del|s|code)>").expect("固定の正規表現"));
static PARTED_DECORATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"</(em|strong|del)>( ?)<(em|strong|del)>").expect("固定の正規表現")
});

// リンクと画像の開きのタグ
static LINKED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<(a|img)(\s(?:[^>"']|"[^"]*"|'[^']*')*)>"#).expect("固定の正規表現")
});
static ATTRIBUTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"([A-Za-z][A-Za-z-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`][^\s>]*))"#)
        .expect("固定の正規表現")
});

static ELEMENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^<(/?)([A-Za-z][A-Za-z0-9-]*)((?s:.)*)>$").expect("固定の正規表現")
});
// 値のないものも、名前に - のほかの記号があるものも含む、タグの属性
static ANY_ATTRIBUTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"([^\s"'<>/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`][^\s>]*))?"#)
        .expect("固定の正規表現")
});

// 行を分ける所の候補の上限
const CUTS: usize = 4;
// 太字を 2 つに分ける書き方の候補の上限
const BOLD_WAYS: usize = 3;

/// 名前の字の、印の行に書く部分と、次の行に残す部分
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Raised {
    pub(super) text: String,
    pub(super) below: Option<String>,
}

/// 名前の 1 行 body を印の行へ上げる書き方 (試す順)。HTML がなければそのまま。HTML の前に印の行へ書く字がなければ、書き方はない
pub(super) fn ways_to_raise(body: &str) -> Vec<Raised> {
    raised_ways(body, &raw_html_in(body))
}

fn raised_ways(body: &str, tags: &[RawHtml]) -> Vec<Raised> {
    let Some(first) = tags.first().map(|tag| tag.range.start) else {
        return vec![Raised {
            text: body.to_string(),
            below: None,
        }];
    };
    let pairs = decorations(body, tags);
    let is_paired = |tag: &RawHtml| {
        let mut ends = pairs.iter().flat_map(|pair| [&pair.open, &pair.close]);
        ends.any(|end| *end == tag.range)
    };
    // 直せない HTML を囲む飾りも、記号に替えると中の HTML ごと印の行に残るので、その手前で分ける
    let mut end = tags
        .iter()
        .find(|tag| !is_paired(tag))
        .map_or(body.len(), |tag| tag.range.start);
    while let Some(around) = pairs
        .iter()
        .find(|pair| pair.open.start < end && end < pair.close.end)
    {
        end = around.open.start;
    }
    // 直して書いても同じに読まれない飾りは、その手前で分ける
    let is_outermost = |pair: &&Decoration<'_>| {
        let mut others = pairs.iter();
        pair.open.start < end
            && !others
                .any(|other| other.open.start < pair.open.start && pair.close.end < other.close.end)
    };
    let mut cuts: Vec<usize> = (pairs.iter().filter(is_outermost))
        .map(|pair| pair.open.start)
        .collect();
    cuts.sort_unstable();
    let cuts = cuts.into_iter().rev().take(CUTS).chain([first]);
    let mut ways: Vec<Raised> = Vec::new();
    for cut in std::iter::once(end).chain(cuts) {
        // `*` は、並ぶ記号と 1 つに読まれることがある
        for emphasis in ['*', '_'] {
            ways.push(parted(&marked_up(body, &pairs, cut, emphasis), body, cut));
        }
        let halves = bold_in_two(body, &pairs, cut).into_iter();
        ways.extend(halves.map(|text| parted(&text, body, cut)));
    }
    ways.retain(|way| !way.text.is_empty());
    ways.dedup();
    ways
}

/// 名前の 1 行 body の生の HTML を全部 Markdown に直して、1 行に書いたもの (試す順)。HTML がないか、直せないものがあれば空
pub(super) fn ways_on_one_line(body: &str) -> Vec<String> {
    one_line_ways(body, &raw_html_in(body))
}

/// タグ tags を持つ 1 行 body の、ways_on_one_line と同じもの
pub(super) fn one_line_ways(body: &str, tags: &[RawHtml]) -> Vec<String> {
    if tags.is_empty() {
        return Vec::new();
    }
    let ways = raised_ways(body, tags).into_iter();
    ways.filter(|way| way.below.is_none())
        .map(|way| way.text)
        .collect()
}

/// 飾りの要素の書き方をそろえた内容。同じ飾りの別の名前 (<b> と <strong> など) は 1 つにし、隣り合う同じ飾りはつなぎ、リンクと画像の
/// 属性は、書いた順によらず同じ字にする
pub(super) fn with_same_decorations(html: &str) -> String {
    let html = DECORATION.replace_all(html, |tag: &Captures<'_>| {
        let name = match tag[2].to_ascii_lowercase().as_str() {
            "i" => "em",
            "b" => "strong",
            "s" => "del",
            name => name,
        }
        .to_string();
        format!("<{}{name}>", &tag[1])
    });
    let mut html = LINKED
        .replace_all(&html, |tag: &Captures<'_>| {
            with_same_attributes(tag).unwrap_or_else(|| tag[0].to_string())
        })
        .into_owned();
    // 入れ子の飾りは、外側をつなぐと内側が隣り合う
    loop {
        let joined = PARTED_DECORATION.replace_all(&html, |found: &Captures<'_>| {
            let (closed, gap, opened) = (&found[1], &found[2], &found[3]);
            if closed == opened {
                gap.to_string()
            } else {
                found[0].to_string()
            }
        });
        if joined == html {
            return html;
        }
        html = joined.into_owned();
    }
}

/// 開きか閉じのタグ tag を、Markdown に書ける属性だけにしたもの。Markdown に同じ書き方のない要素と、行き先のないリンクと画像なら None
pub(super) fn writable_tag(tag: &str) -> Option<String> {
    let found = ELEMENT.captures(tag)?;
    let element = found[2].to_ascii_lowercase();
    let (known, needed): (&[&str], Option<&str>) = match element.as_str() {
        "em" | "i" | "strong" | "b" | "del" | "s" | "code" => (&[], None),
        "a" => (&["href", "title"], Some("href")),
        "img" => (&["src", "alt", "title"], Some("src")),
        _ => return None,
    };
    if !found[1].is_empty() {
        return Some(format!("</{element}>"));
    }
    let mut names: Vec<String> = Vec::new();
    let mut written = format!("<{element}");
    for attribute in ANY_ATTRIBUTE.captures_iter(&found[3]) {
        let name = attribute[1].to_ascii_lowercase();
        let is_known = known.contains(&name.as_str()) && attribute[0].contains('=');
        if is_known && !names.contains(&name) {
            written.push(' ');
            written.push_str(&attribute[0]);
            names.push(name);
        }
    }
    written.push('>');
    let has_needed = needed.is_none_or(|needed| names.iter().any(|name| name == needed));
    has_needed.then_some(written)
}

fn with_same_attributes(tag: &Captures<'_>) -> Option<String> {
    let mut written: Vec<String> = attributes(&tag[2])?
        .into_iter()
        .filter(|(name, value)| !(value.is_empty() && matches!(name.as_str(), "alt" | "title")))
        .map(|(name, value)| {
            let value = decode_attribute_refs(value);
            let value = match name.as_str() {
                "href" | "src" => normalize_link(&value),
                _ => value,
            };
            format!(" {name}=\"{value}\"")
        })
        .collect();
    written.sort();
    Some(format!(
        "<{}{}>",
        tag[1].to_ascii_lowercase(),
        written.concat()
    ))
}

// タグの名前のあとの字に書いた、属性の名前と値 (原文の字)。値のない属性があれば None
fn attributes(text: &str) -> Option<Vec<(String, &str)>> {
    let mut found = Vec::new();
    let mut at = 0;
    for attribute in ATTRIBUTE.captures_iter(text) {
        let whole = attribute.get(0)?;
        if !text.get(at..whole.start())?.trim().is_empty() {
            return None;
        }
        at = whole.end();
        let value = (2..=4).find_map(|group| attribute.get(group))?;
        found.push((attribute[1].to_ascii_lowercase(), value.as_str()));
    }
    matches!(text.get(at..)?.trim(), "" | "/").then_some(found)
}

fn parted(text: &str, body: &str, cut: usize) -> Raised {
    let below = body.get(cut..).filter(|below| !below.is_empty());
    let text = text.trim_start_matches([' ', '\t']);
    Raised {
        text: match below {
            Some(_) => text.trim_end_matches([' ', '\t']).to_string(),
            None => text.to_string(),
        },
        below: below.map(str::to_string),
    }
}

// Markdown に同じ書き方のある飾りの、開きと閉じのタグ (画像は、閉じが空)
#[derive(Debug, Clone)]
struct Decoration<'n> {
    kind: Kind,
    open: Range<usize>,
    close: Range<usize>,
    inside: &'n str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Kind {
    Emphasis,
    Strong,
    Strike,
    // 読んだ字
    Code(String),
    // 字のあとに書く行き先 (`](/x)`)
    Link(String),
    // 書く字の全部 (`![a](/x)`)
    Image(String),
}

impl<'n> Decoration<'n> {
    // at が、飾りの外か、飾りの端か
    fn is_apart_from(&self, at: usize) -> bool {
        at <= self.open.start || self.close.end <= at
    }

    // at で 2 つに分けて書ける飾りの、中の字の間か
    fn can_part_at(&self, at: usize) -> bool {
        self.kind == Kind::Emphasis && self.open.end < at && at < self.close.start
    }

    // gap の前と後ろの、2 つの同じ飾りに分けたもの
    fn parted_at(&self, body: &'n str, gap: &Range<usize>) -> [Self; 2] {
        let half = |open: Range<usize>, close: Range<usize>| Decoration {
            kind: self.kind.clone(),
            inside: body.get(open.end..close.start).unwrap_or_default(),
            open,
            close,
        };
        let split = gap.end..gap.end;
        [
            half(self.open.clone(), split.clone()),
            half(split, self.close.clone()),
        ]
    }
}

fn decorations<'b>(body: &'b str, tags: &[RawHtml]) -> Vec<Decoration<'b>> {
    let mut open: Vec<(&str, Kind, usize)> = Vec::new();
    let mut pairs = Vec::new();
    for (at, tag) in tags.iter().enumerate() {
        let name = body
            .get(tag.range.clone())
            .and_then(|text| text.strip_prefix('<')?.strip_suffix('>'))
            .unwrap_or_default();
        if let Some(name) = name.strip_prefix('/') {
            let is_same = |(opened, ..): &(&str, _, _)| opened.eq_ignore_ascii_case(name);
            let Some((_, kind, opened)) = open.pop_if(|opened| is_same(opened)) else {
                continue;
            };
            // コードの字は、すぐ次のタグで閉じるときだけ、そのまま書ける
            let is_apart = matches!(kind, Kind::Code(_)) && opened + 1 != at;
            if let Some(opening) = tags.get(opened).filter(|_| !is_apart) {
                pairs.push(Decoration {
                    kind,
                    open: opening.range.clone(),
                    close: tag.range.clone(),
                    inside: body
                        .get(opening.range.end..tag.range.start)
                        .unwrap_or_default(),
                });
            }
        } else if let Some(kind) = kind_of(name, tag) {
            if matches!(kind, Kind::Image(_)) {
                pairs.push(Decoration {
                    kind,
                    open: tag.range.clone(),
                    close: tag.range.end..tag.range.end,
                    inside: "",
                });
            } else {
                let element = name.split_whitespace().next().unwrap_or_default();
                open.push((element, kind, at));
            }
        }
    }
    pairs
}

fn kind_of(name: &str, tag: &RawHtml) -> Option<Kind> {
    match name.to_ascii_lowercase().as_str() {
        "em" | "i" => Some(Kind::Emphasis),
        "strong" | "b" => Some(Kind::Strong),
        "del" | "s" => Some(Kind::Strike),
        "code" => tag.text.clone().map(Kind::Code),
        _ => link_or_image(name),
    }
}

// 行き先と題のほかに属性のない、リンクか画像
fn link_or_image(tag: &str) -> Option<Kind> {
    let (element, text) = tag.split_once(char::is_whitespace)?;
    let (is_image, url_name) = match element.to_ascii_lowercase().as_str() {
        "a" => (false, "href"),
        "img" => (true, "src"),
        _ => return None,
    };
    let attributes = attributes(text)?;
    let is_known = |name: &str| name == url_name || name == "title" || (is_image && name == "alt");
    if !attributes.iter().all(|(name, _)| is_known(name)) {
        return None;
    }
    let value = |key: &str| {
        let mut attributes = attributes.iter();
        attributes
            .find(|(name, _)| name == key)
            .map(|(_, value)| *value)
    };
    let url = value(url_name)?.replace('\\', "\\\\");
    let is_bare =
        !url.is_empty() && !url.contains(|c: char| c.is_whitespace() || "()<>".contains(c));
    let url = if is_bare {
        url
    } else {
        format!("<{}>", url.replace('<', "\\<").replace('>', "\\>"))
    };
    let title = value("title").filter(|title| !title.is_empty());
    let title = title.map_or_else(String::new, |title| {
        format!(" \"{}\"", title.replace('\\', "\\\\").replace('"', "\\\""))
    });
    let destination = format!("]({url}{title})");
    if !is_image {
        return Some(Kind::Link(destination));
    }
    let mut alt = String::new();
    for c in value("alt").unwrap_or_default().chars() {
        // 文字参照は、そのまま書ける
        if c.is_ascii_punctuation() && !"&#;".contains(c) {
            alt.push('\\');
        }
        alt.push(c);
    }
    Some(Kind::Image(format!("![{alt}{destination}")))
}

// 読んだ字 text のコード。前後の空白は 1 つずつ外れて読まれるので、両方に空白のある字には 1 つずつ足す
fn code_of(text: &str) -> String {
    let runs = text.split(|c| c != '`').map(str::len);
    let mark = "`".repeat(runs.max().unwrap_or(0) + 1);
    let is_padded = text.starts_with(' ') && text.ends_with(' ') && !text.trim().is_empty();
    let gap = if is_padded || text.starts_with('`') || text.ends_with('`') {
        " "
    } else {
        ""
    };
    format!("{mark}{gap}{text}{gap}{mark}")
}

// body の end までの、飾りを記号に替えた字。強調の記号は emphasis から始め、同じ字の記号と隣り合うものは、もう片方の字にする
fn marked_up(body: &str, pairs: &[Decoration<'_>], end: usize, emphasis: char) -> String {
    let mut pairs: Vec<&Decoration<'_>> =
        pairs.iter().filter(|pair| pair.close.end <= end).collect();
    pairs.sort_by_key(|pair| (pair.open.start, std::cmp::Reverse(pair.close.end)));
    // 替える範囲と、書く字
    let mut marks: Vec<(Range<usize>, String)> = Vec::new();
    // 強調の記号を書いた所の左端と右端 (間に空白を書いた側は None) と、その字
    let mut written: Vec<([Option<usize>; 2], char)> = Vec::new();
    for pair in &pairs {
        match &pair.kind {
            Kind::Code(text) => marks.push((pair.open.start..pair.close.end, code_of(text))),
            Kind::Link(destination) => {
                marks.push((pair.open.clone(), "[".to_string()));
                marks.push((pair.close.clone(), destination.clone()));
            }
            Kind::Image(text) => marks.push((pair.open.clone(), text.clone())),
            Kind::Strike => {
                // 隣り合う打ち消し線は、間で切れない 1 つに書く
                let is_strike = |other: &&&Decoration<'_>| other.kind == Kind::Strike;
                let mut strikes = pairs.iter().filter(is_strike);
                let follows = strikes.any(|other| other.close.end == pair.open.start);
                let mut strikes = pairs.iter().filter(is_strike);
                let is_followed = strikes.any(|other| other.open.start == pair.close.end);
                let mark = |is_joined: bool| if is_joined { "" } else { "~~" }.to_string();
                marks.push((pair.open.clone(), mark(follows)));
                marks.push((pair.close.clone(), mark(is_followed)));
            }
            Kind::Emphasis | Kind::Strong => {
                // 記号は、内側に空白があると読まれないので、空白を外に書く
                let text = pair.inside;
                let blanks = |text: &str| text.len() - text.trim_start().len();
                let (before, after) = (blanks(text), text.len() - text.trim_end().len());
                let open = pair.open.start..pair.open.end + before;
                let close = pair.close.start - after..pair.close.end;
                let edges = [
                    [(before == 0).then_some(open.start), Some(open.end)],
                    [Some(close.start), (after == 0).then_some(close.end)],
                ];
                let touches = |[left, right]: &[Option<usize>; 2]| {
                    let mut same = written.iter().filter(|(_, mark)| *mark == emphasis);
                    same.any(|([start, end], _)| {
                        (end.is_some() && end == left) || (start.is_some() && start == right)
                    })
                };
                let other = if emphasis == '*' { '_' } else { '*' };
                let is_taken = edges.iter().any(touches);
                let mark = if is_taken { other } else { emphasis };
                let count = if pair.kind == Kind::Strong { 2 } else { 1 };
                let mark_text = mark.to_string().repeat(count);
                let blank = |count: usize| " ".repeat(count.min(1));
                marks.push((open, format!("{}{mark_text}", blank(before))));
                marks.push((close, format!("{mark_text}{}", blank(after))));
                written.extend(edges.map(|edges| (edges, mark)));
            }
        }
    }
    marks.sort_by_key(|(range, _)| range.start);
    let mut text = String::with_capacity(end);
    let mut at = 0;
    for (range, mark) in marks {
        text.push_str(body.get(at..range.start).unwrap_or_default());
        text.push_str(&mark);
        at = range.end;
    }
    text.push_str(body.get(at..end).unwrap_or_default());
    text
}

// body の end までの全部が 1 つの太字なら、それを 2 つの太字に分けて書いた字 (試す順)。1 つのまま書くと、マイルストーンに読まれることがある。
// 分ける所は、空白、字の間、記号のまわりの順で、どれも真ん中に近いほうから。書いてみて、同じに読まれるものだけ
fn bold_in_two(body: &str, pairs: &[Decoration<'_>], end: usize) -> Vec<String> {
    let text = body.get(..end).unwrap_or_default().trim_end();
    let is_whole = |pair: &&Decoration<'_>| {
        pair.kind == Kind::Strong && pair.open.start == 0 && pair.close.end == text.len()
    };
    let written = pairs.iter().find(is_whole).cloned();
    let Some(whole) = written.or_else(|| bold_in_markdown(text)) else {
        return Vec::new();
    };
    let others: Vec<&Decoration<'_>> = pairs.iter().filter(|pair| !is_whole(pair)).collect();
    let inner = whole.open.end..whole.close.start;
    // 記号や文字参照の間は、ほかに分ける所がないときだけ試す
    let is_mark = |(at, c): &(usize, char)| {
        "&\\*_~`<>[]!".contains(*c)
            && !(others.iter()).any(|other| (other.open.start..other.close.end).contains(at))
    };
    let chars = || body.char_indices().filter(|(at, _)| inner.contains(at));
    let marks = chars().find(is_mark).zip(chars().rfind(is_mark));
    let middle = inner.start.midpoint(inner.end);
    let mut places: Vec<_> = chars()
        .filter_map(|(at, c)| {
            let before = body.get(inner.start..at)?.chars().next_back()?;
            let is_blank = c == ' ';
            if before.is_whitespace() || (c.is_whitespace() && !is_blank) || joins(before, c) {
                return None;
            }
            let around = others.iter().filter(|other| !other.is_apart_from(at));
            let is_nested = around.clone().next().is_some();
            if around.clone().any(|other| !other.can_part_at(at)) {
                return None;
            }
            let is_in_marks = marks.is_some_and(|(first, last)| first.0 < at && at <= last.0);
            let is_in_word = c.is_alphanumeric() && before.is_alphanumeric();
            let order = (is_nested, is_in_marks, !is_blank, !is_blank && !is_in_word);
            Some((order, at.abs_diff(middle), at..at + usize::from(is_blank)))
        })
        .collect();
    places.sort_by_key(|(order, distance, _)| (*order, *distance));
    let expected = look_below_marker(text);
    let ways = places.into_iter().map(|(_, _, gap)| {
        let (nested, mut parts): (Vec<&Decoration<'_>>, Vec<&Decoration<'_>>) =
            (others.iter().copied()).partition(|other| !other.is_apart_from(gap.start));
        let halves: Vec<Decoration<'_>> = std::iter::once(&whole)
            .chain(nested)
            .flat_map(|pair| pair.parted_at(body, &gap))
            .collect();
        parts.extend(&halves);
        let parts: Vec<Decoration<'_>> = parts.into_iter().cloned().collect();
        marked_up(body, &parts, end, '*')
    });
    ways.filter(|way| look_on_marker_line(way.trim_end()) == expected)
        .take(BOLD_WAYS)
        .collect()
}

// Markdown で書いた 1 つの太字
fn bold_in_markdown(text: &str) -> Option<Decoration<'_>> {
    let inside = ["**", "__"].into_iter().find_map(|mark| {
        let inside = text.strip_prefix(mark)?.strip_suffix(mark)?;
        (!inside.is_empty() && !inside.contains(mark)).then_some(inside)
    })?;
    Some(Decoration {
        kind: Kind::Strong,
        open: 0..2,
        close: text.len() - 2..text.len(),
        inside,
    })
}

// 項目の名前の字と飾り。参照は読まない (書いたあとの文書で確かめる)
fn look_below_marker(name: &str) -> Vec<String> {
    look_of_item(&format!("-\n  {name}"))
}

fn look_on_marker_line(name: &str) -> Vec<String> {
    look_of_item(&format!("- {name}"))
}

fn look_of_item(item: &str) -> Vec<String> {
    let parsed = parse_document(&format!("---\nmarkdag: {{}}\n---\n{item}\n"));
    let node = parsed.nodes.first();
    node.map_or_else(Vec::new, |node| words(&with_same_decorations(&node.html)))
}

// 2 つの字が、合わせて 1 字に見えるか (結合文字、半角の濁点、タイ語とラオ語の am、ハングルの字母の続き、絵文字のつなぎと色、国旗)
fn joins(before: char, c: char) -> bool {
    const JOINER: char = '\u{200D}';
    let is_flag = |c: char| matches!(c, '\u{1F1E6}'..='\u{1F1FF}');
    is_combining_mark(c)
        || before == JOINER
        || (is_flag(before) && is_flag(c))
        || matches!(
            c,
            JOINER
                | '\u{E33}'
                | '\u{EB3}'
                | '\u{FF9E}'
                | '\u{FF9F}'
                | '\u{1160}'..='\u{11FF}'
                | '\u{1F3FB}'..='\u{1F3FF}'
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ways(body: &str) -> Vec<(String, Option<String>)> {
        let ways = ways_to_raise(body).into_iter();
        ways.map(|way| (way.text, way.below)).collect()
    }

    #[test]
    fn edit_raised_html_writes_plain_decorations_as_markdown() {
        for (body, expected) in [
            ("A *b*", "A *b*"),
            ("A `<u>`", "A `<u>`"),
            ("A <em>b</em>", "A *b*"),
            ("<I>a</I> <b>b</b> <s>c</s>", "*a* **b** ~~c~~"),
            ("<code>a`b</code>", "``a`b``"),
            ("A <!-- markdag: fold -->", "A <!-- markdag: fold -->"),
        ] {
            let ways = ways(body);
            assert_eq!(ways.first(), Some(&(expected.to_string(), None)), "{body}");
        }
    }

    #[test]
    fn edit_raised_html_leaves_the_rest_on_the_next_line() {
        for (body, text, below) in [
            ("A <u>b</u> c", "A", "<u>b</u> c"),
            ("<b>A</b> <u>b</u>", "**A**", "<u>b</u>"),
            ("A <em>b <u>c</u></em>", "A", "<em>b <u>c</u></em>"),
            ("A <em class=\"x\">b</em>", "A", "<em class=\"x\">b</em>"),
            ("A <em>b", "A", "<em>b"),
        ] {
            let expected = (text.to_string(), Some(below.to_string()));
            assert_eq!(ways(body).first(), Some(&expected), "{body}");
        }
        assert_eq!(ways("<u>a</u> b"), []);
    }
}
