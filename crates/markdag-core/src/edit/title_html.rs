// 原文なし。
// 題の HTML を、見出しに書ける Markdown に直す候補と、書いたあとに何が残ったかの見比べ。Markdown に同じ書き方のないタグと属性だけを
// 落とし、字、改行、リンク、画像、飾りは残す。
use std::ops::Range;
use std::sync::LazyLock;

use regex::{Captures, Regex};

use super::raised_html::{one_line_ways, with_same_decorations, writable_tag};
use crate::parse::{RawHtml, entity_text};

static ENTITY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"&#?[A-Za-z0-9]+;").expect("固定の正規表現"));
// HTML のコメントとタグ。引用符で囲んだ属性の値には > があってよい
static TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"<!--(?s:.)*?-->|</?[A-Za-z](?:"[^"]*"|'[^']*'|[^>"'])*>|</?[A-Za-z][^>]*>"#)
        .expect("固定の正規表現")
});
// 改行のタグ (両側の空白ごと)
static BREAK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)[ \t]*<br[ \t]*/?>[ \t]*").expect("固定の正規表現"));
// 図の名前に数えない要素
static PICTURE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<svg[\s/>].*?</svg>").expect("固定の正規表現"));
static LAST_BREAKS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:\s|<br[ \t]*/?>)+$").expect("固定の正規表現"));

// 落とす組の全部を試す飾りの数。残りは 1 つずつ試す
const FEW_EMPHASES: usize = 5;
// 飾りがこれより多い題は、組を試さずに飾りを全部落とす
const MANY_EMPHASES: usize = 20;

/// 題の HTML のうち、書いた名前に残ったもの (残るものが多いほど小さい)
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Remains {
    All,
    /// 字、改行、リンク、画像
    LinksAndImages,
    /// 字と改行
    Text,
}

/// 題の見え方。書いた名前の見え方と比べる
pub(super) struct TitleLook {
    all: String,
    links_and_images: String,
    text: String,
}

impl TitleLook {
    pub(super) fn new(html: &str) -> Self {
        let kept = writable(html);
        let dropped: Vec<Pair> = (pairs_of(&kept).into_iter())
            .filter(|pair| !pair.is_link)
            .collect();
        let plain = without(&kept, &dropped);
        TitleLook {
            all: look_of(html),
            links_and_images: look_of(&LAST_BREAKS.replace(&plain, "")),
            text: look_of(&LAST_BREAKS.replace(&only_text(&plain), "")),
        }
    }

    /// 書いた名前 written に残ったもの。字か改行が違えば None
    pub(super) fn remains_in(&self, written: &TitleLook) -> Option<Remains> {
        if self.all == written.all {
            Some(Remains::All)
        } else if self.links_and_images == written.links_and_images {
            Some(Remains::LinksAndImages)
        } else {
            (self.text == written.text).then_some(Remains::Text)
        }
    }

    pub(super) fn has_no_text(&self) -> bool {
        self.text.is_empty()
    }

    pub(super) fn has_break(&self) -> bool {
        BREAK.is_match(&self.text)
    }
}

/// HTML を書いた題を Markdown に直したもの。飾りの多く残るものからの組で、組の中も試す順。改行のタグは、行の終わりの `\` と改行にする。
/// タグがなければ空
pub(super) fn in_markdown(title: &str) -> impl Iterator<Item = Vec<String>> {
    let groups = if TAG.is_match(title) {
        bodies_to_write(title)
    } else {
        Vec::new()
    };
    groups.into_iter().map(|bodies| {
        let bodies = bodies.iter().map(|body| body.trim());
        let bodies = bodies.filter(|body| !body.is_empty());
        bodies.flat_map(ways_to_write).collect()
    })
}

// 題を、書けるタグだけにしたもの。飾りを全部残したものの組、少ない数の飾りを落としたもの、飾りのないもの、字と改行だけのものの順
fn bodies_to_write(title: &str) -> Vec<Vec<String>> {
    let kept = writable(title);
    let rows = writable(&with_rows_apart(&kept));
    let emphases: Vec<Pair> = (pairs_of(&rows).into_iter())
        .filter(|pair| !pair.is_link)
        .collect();
    let tried = if emphases.len() > MANY_EMPHASES {
        &[]
    } else {
        emphases.as_slice()
    };
    let few = tried.len().min(FEW_EMPHASES);
    let mut choices: Vec<u32> = (1..1 << few).collect();
    choices.sort_by_key(|choice| choice.count_ones());
    let mut bodies = vec![vec![kept, rows.clone()]];
    bodies.extend(choices.into_iter().map(|choice| {
        let chosen = (0..few).filter(|at| choice & (1 << at) != 0);
        let dropped: Vec<Pair> = chosen.map(|at| tried[at].clone()).collect();
        vec![without(&rows, &dropped)]
    }));
    let others = tried.chunks(1).skip(few);
    bodies.extend(others.map(|pair| vec![without(&rows, pair)]));
    bodies.push(vec![without(&rows, &emphases)]);
    bodies.push(vec![only_text(&rows)]);
    bodies
}

fn ways_to_write(body: &str) -> Vec<String> {
    let mut ways = Vec::new();
    for is_escaped in [false, true] {
        ways.extend(ways_of(body, is_escaped));
        // 1 行目だけが 1 つの太字なら、1 行目だけを 2 つに分ける
        let Some(first) = BREAK.find(body) else {
            continue;
        };
        let is_across =
            |pair: &Pair| pair.open.start < first.start() && first.end() <= pair.close.start;
        if pairs_of(body).iter().any(is_across) {
            continue;
        }
        let (head, below) = (&body[..first.start()], &body[first.end()..]);
        let below: Vec<String> = ways_of(below, is_escaped).into_iter().take(2).collect();
        let heads = ways_of(head, is_escaped).into_iter();
        ways.extend(heads.flat_map(|head| {
            let below = below.iter();
            below
                .map(|below| format!("{head}<br>{below}"))
                .collect::<Vec<_>>()
        }));
    }
    ways.iter()
        .map(|way| BREAK.replace_all(way, "\\\n").into_owned())
        .collect()
}

// 書けるタグだけの題 body の、改行のほかのタグを記号に直したもの (試す順)。is_escaped なら、ほかの字の記号を逃がす
fn ways_of(body: &str, is_escaped: bool) -> Vec<String> {
    let tags = |body: &str| -> Vec<Range<usize>> {
        let tags = TAG
            .find_iter(body)
            .filter(|tag| !BREAK.is_match(tag.as_str()));
        tags.map(|tag| tag.range()).collect()
    };
    // コードに書く字は、逃がす前の字
    let own = tags(body);
    let ends = own.iter().skip(1).map(|next| next.start);
    let texts: Vec<Option<String>> = (own.iter().zip(ends))
        .map(|(tag, end)| body.get(tag.end..end).map(with_entities_read))
        .chain([None])
        .collect();
    let written = if is_escaped {
        with_text_escaped(body)
    } else {
        body.to_string()
    };
    let tags = tags(&written).into_iter().zip(texts);
    let tags: Vec<RawHtml> = tags.map(|(range, text)| RawHtml { range, text }).collect();
    if tags.is_empty() {
        vec![written]
    } else {
        one_line_ways(&written, &tags)
    }
}

// 対になるタグ
#[derive(Debug, Clone)]
struct Pair {
    open: Range<usize>,
    close: Range<usize>,
    is_link: bool,
}

// 書けるタグだけの html の、対になるタグ (開きの順)
fn pairs_of(html: &str) -> Vec<Pair> {
    let mut open: Vec<regex::Match<'_>> = Vec::new();
    let mut pairs = Vec::new();
    for tag in TAG.find_iter(html) {
        let element = element_of(tag.as_str());
        if element == "br" || element == "img" {
            continue;
        }
        if !tag.as_str().starts_with("</") {
            open.push(tag);
        } else if let Some(opened) = open.pop() {
            pairs.push(Pair {
                open: opened.range(),
                close: tag.range(),
                is_link: element == "a",
            });
        }
    }
    pairs.sort_by_key(|pair| pair.open.start);
    pairs
}

fn element_of(tag: &str) -> String {
    let name = tag.trim_start_matches(['<', '/']);
    let end = name.find(|c: char| !c.is_ascii_alphanumeric());
    name[..end.unwrap_or(name.len())].to_ascii_lowercase()
}

fn without(html: &str, pairs: &[Pair]) -> String {
    let mut dropped: Vec<Range<usize>> = (pairs.iter())
        .flat_map(|pair| [pair.open.clone(), pair.close.clone()])
        .collect();
    dropped.sort_by_key(|range| range.start);
    replaced(html, dropped.into_iter().map(|range| (range, "")))
}

// html の範囲を、それぞれの字に替えたもの (前から順)。空の字に替えた所の両側に空白があれば、1 つにする
fn replaced<'a>(html: &str, parts: impl Iterator<Item = (Range<usize>, &'a str)>) -> String {
    let mut text = String::with_capacity(html.len());
    let mut at = 0;
    let mut is_dropped = false;
    let add = |text: &mut String, part: &str, is_dropped: bool| {
        let is_doubled = is_dropped && (text.is_empty() || text.ends_with(' '));
        text.push_str(if is_doubled {
            part.trim_start_matches(' ')
        } else {
            part
        });
    };
    for (range, written) in parts {
        add(&mut text, &html[at..range.start], is_dropped);
        text.push_str(written);
        is_dropped = written.is_empty();
        at = range.end;
    }
    add(&mut text, &html[at..], is_dropped);
    text
}

// 改行のほかのタグを落としたもの
fn only_text(html: &str) -> String {
    let text = TAG.replace_all(html, |tag: &Captures<'_>| {
        if BREAK.is_match(&tag[0]) { &tag[0] } else { "" }.to_string()
    });
    text.into_owned()
}

// 行をまたぐ飾りを、行ごとの飾りに分けたもの (太字を 1 行目だけ書き直せるように)。リンクはまたいだまま書けるので、分けない
fn with_rows_apart(html: &str) -> String {
    let pairs = pairs_of(html);
    let mut text = String::with_capacity(html.len());
    let mut at = 0;
    for found in BREAK.find_iter(html) {
        let across: Vec<&Pair> = (pairs.iter())
            .filter(|pair| pair.open.start < found.start() && found.end() <= pair.close.start)
            .collect();
        text.push_str(&html[at..found.start()]);
        at = found.end();
        if across.iter().any(|pair| pair.is_link) {
            text.push_str(found.as_str());
            continue;
        }
        let closes = across.iter().rev().map(|pair| &html[pair.close.clone()]);
        let opens = across.iter().map(|pair| &html[pair.open.clone()]);
        text.extend(closes.chain(["<br>"]).chain(opens));
    }
    text.push_str(&html[at..]);
    text
}

// Markdown に同じ書き方のあるタグだけを、書ける属性だけで残した html。見えない終わりの改行も落とす
fn writable(html: &str) -> String {
    let mut html = PICTURE.replace_all(html, "").into_owned();
    loop {
        // タグを落とすと、中が空になる飾りがある
        let next = with_writable_tags(&html);
        if next == html {
            return html;
        }
        html = next;
    }
}

fn with_writable_tags(html: &str) -> String {
    let tags: Vec<regex::Match<'_>> = TAG.find_iter(html).collect();
    // 残すタグの書き方
    let mut written: Vec<Option<String>> = vec![None; tags.len()];
    let mut open: Vec<(usize, String)> = Vec::new();
    for (at, tag) in tags.iter().enumerate() {
        if BREAK.is_match(tag.as_str()) {
            written[at] = Some(tag.as_str().to_string());
            continue;
        }
        let Some(kept) = writable_tag(tag.as_str()) else {
            continue;
        };
        let element = element_of(&kept);
        if element == "img" {
            written[at] = Some(kept);
            continue;
        }
        if !kept.starts_with("</") {
            open.push((at, kept));
            continue;
        }
        // 入れ違いに閉じたタグは、落とす
        let is_same = |(_, opened): &(usize, String)| element_of(opened) == element;
        let Some(found) = open.iter().rposition(is_same) else {
            continue;
        };
        open.truncate(found + 1);
        let Some((opened, opening)) = open.pop() else {
            continue;
        };
        let is_empty = html[tags[opened].end()..tag.start()].trim().is_empty() && element != "a";
        // コードの中には、字だけを書ける
        let holds_tag = written[opened + 1..at].iter().any(Option::is_some);
        if !is_empty && !(element == "code" && holds_tag) {
            written[opened] = Some(opening);
            written[at] = Some(kept);
        }
    }
    let parts = tags.iter().zip(&written);
    let parts = parts.map(|(tag, written)| (tag.range(), written.as_deref().unwrap_or_default()));
    let text = replaced(html, parts);
    LAST_BREAKS.replace(text.trim_start(), "").into_owned()
}

fn with_entities_read(text: &str) -> String {
    let read = ENTITY.replace_all(text, |entity: &Captures<'_>| entity_text(&entity[0]));
    read.into_owned()
}

// 図に出る字とタグの並び。文字参照は展開し、コメントは見ない。同じ飾りの別の書き方と、改行のまわりの空白は見分けない
fn look_of(html: &str) -> String {
    let html = with_same_decorations(html);
    let mut look = String::with_capacity(html.len());
    let add_text = |look: &mut String, text: &str| {
        look.push_str(&with_entities_read(text).replace('\u{1}', " "));
    };
    let mut at = 0;
    for tag in TAG.find_iter(&html) {
        add_text(&mut look, html.get(at..tag.start()).unwrap_or_default());
        if !tag.as_str().starts_with("<!--") {
            // 字の < と見分ける
            let is_break = BREAK.is_match(tag.as_str());
            look.push_str(if is_break { " \u{1}<br> " } else { "\u{1}" });
            look.push_str(if is_break { "" } else { tag.as_str() });
        }
        at = tag.end();
    }
    add_text(&mut look, html.get(at..).unwrap_or_default());
    look.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// タグと文字参照のほかの記号を逃がした字
pub(super) fn with_text_escaped(name: &str) -> String {
    let mut escaped = String::with_capacity(name.len() * 2);
    let mut at = 0;
    let mut kept: Vec<Range<usize>> = (TAG.find_iter(name).chain(ENTITY.find_iter(name)))
        .map(|found| found.range())
        .collect();
    kept.sort_by_key(|range| range.start);
    for range in kept {
        // タグの属性の中の文字参照は、タグと一緒に書いてある
        if range.start < at {
            continue;
        }
        escaped.push_str(&with_all_escaped(
            name.get(at..range.start).unwrap_or_default(),
        ));
        escaped.push_str(name.get(range.clone()).unwrap_or_default());
        at = range.end;
    }
    escaped.push_str(&with_all_escaped(name.get(at..).unwrap_or_default()));
    escaped
}

pub(super) fn with_all_escaped(name: &str) -> String {
    let mut escaped = String::with_capacity(name.len() * 2);
    for c in name.chars() {
        if c.is_ascii_punctuation() {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
}
