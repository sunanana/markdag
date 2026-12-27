// ノードの中身 (飾りを当てる前の HTML) の比較。HTML を、語・改行・数式・画像・ロゴ・コードと、かたまり (段落、項目、行、セル) の
// 始まりと終わりの列にし、2 つの列の差分を 1 本に並べる。前だけ、後だけを読んでも、始まりと終わりの対は崩れない。
// 画面に描かれない違い (続いた空白、コメント、行の位置の属性) は列に入らない。
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::ops::Range;

use super::sequence::{
    Interner, Phrase, Scorer, Table, Vocabulary, Work, common_subsequence, degree, heaviest_common,
    split_words,
};
use super::shape::LINES_ATTRIBUTE;
use super::types::{CodeLine, CodeOp, ContentDiff, ContentPart, Enclosure, LineDiff, Op};
use crate::parse::{
    CLOSES_P, HEADINGS, ICON_ATTRIBUTE, ICON_CLASS, RAW_TEXT_ELEMENTS, RC_DATA_ELEMENTS,
    VOID_ELEMENTS, char_ref, decode_attribute_refs, decode_char_refs,
};

// 数式の要素のクラス (行の中と、独立した行)
const MATH_CLASS: &str = "mdag-math";
const MATH_BLOCK_CLASS: &str = "mdag-math-block";
// コードの行どうし、コードのブロックどうしを組にする、似ている度合いの下限
const SIMILAR_LINE: f64 = 0.5;
// 似ている行を探す表の、1 欄の計算の量 (似ている度合いを求める分のほか)
const SIMILAR_COST: u64 = 4;
// 同じ文字でリンク先か飾りの違うものを、いちばんよい組み方で組にするのに使う、計算の量の上限
const CLOSEST_COST: u64 = 1 << 16;

// ---- HTML の字句 ----

/// HTML の字句 1 つ。raw は書いてあるとおりの文字
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Piece<'h> {
    /// 文字 (文字参照は読む前)
    Text(&'h str),
    Open(Tag<'h>),
    Close {
        name: String,
        raw: &'h str,
    },
    /// 中身をタグとして読まない要素の中の文字
    Raw {
        text: &'h str,
        kind: RawText,
    },
    /// 画面に描かれないもの (コメント、宣言)
    Unseen,
}

/// 中身をタグとして読まない要素の、中の文字の読み方
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RawText {
    /// 文字参照だけを読む
    References,
    /// 書いてあるとおりに読む
    Plain,
    /// 画面に文字として描かれない (script と style)
    Undrawn,
}

impl RawText {
    pub(super) fn of(element: &str) -> Option<Self> {
        match element {
            "script" | "style" => Some(RawText::Undrawn),
            "plaintext" => Some(RawText::Plain),
            _ if RAW_TEXT_ELEMENTS.contains(&element) => Some(RawText::Plain),
            _ if RC_DATA_ELEMENTS.contains(&element) => Some(RawText::References),
            _ => None,
        }
    }
}

/// 開きのタグ。closed は、閉じのタグを持たないか、自分で閉じているもの
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Tag<'h> {
    pub(super) name: String,
    pub(super) raw: &'h str,
    pub(super) closed: bool,
    /// タグのすぐ後ろの、描かれない改行 (書いたとおりの文字)。なければ空
    pub(super) undrawn: &'h str,
}

impl<'h> Tag<'h> {
    /// 属性の値 (文字参照を読んだもの)
    pub(super) fn attribute(&self, wanted: &str) -> Option<String> {
        self.attributes()
            .find(|attribute| attribute.name.eq_ignore_ascii_case(wanted))
            .map(|attribute| decode_attribute_refs(attribute.value))
    }

    pub(super) fn attributes(&self) -> Attributes<'h> {
        Attributes {
            tag: self.raw,
            at: 1 + self.name.len(),
        }
    }
}

/// 開きのタグの属性 1 つ。range は、タグの中の、名前の始まりから値の終わりまで
pub(super) struct Attribute<'h> {
    pub(super) name: &'h str,
    value: &'h str,
    pub(super) range: Range<usize>,
}

/// タグの属性を、前から順に読む。読み終えると、at はタグの閉じの `>` か、閉じのないタグの終わりを指す
pub(super) struct Attributes<'h> {
    tag: &'h str,
    at: usize,
}

impl<'h> Iterator for Attributes<'h> {
    type Item = Attribute<'h>;

    fn next(&mut self) -> Option<Attribute<'h>> {
        let tag = self.tag;
        let until = |from: usize, stops: fn(char) -> bool| {
            tag[from..].find(stops).map_or(tag.len(), |at| from + at)
        };
        let start = until(self.at, |c| !is_blank(c) && c != '/');
        self.at = start;
        let first = tag[start..].chars().next().filter(|&c| c != '>')?;
        // 名前の最初の字は `=` でもよい
        let name = start..until(start + first.len_utf8(), |c| {
            is_blank(c) || matches!(c, '/' | '>' | '=')
        });
        let mut value = name.end..name.end;
        self.at = name.end;
        let equal = until(name.end, |c| !is_blank(c));
        if tag[equal..].starts_with('=') {
            let from = until(equal + 1, |c| !is_blank(c));
            let quote = (tag[from..].chars().next()).filter(|c| matches!(c, '"' | '\''));
            value = match quote {
                None => from..until(from, |c| is_blank(c) || c == '>'),
                Some(quote) => {
                    let from = from + 1;
                    let end = tag[from..].find(quote).map(|at| from + at);
                    from..end.unwrap_or(tag.len())
                }
            };
            self.at = (value.end + usize::from(quote.is_some())).min(tag.len());
        }
        Some(Attribute {
            name: &tag[name],
            value: &tag[value],
            range: start..self.at,
        })
    }
}

fn is_blank(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{c}')
}

/// HTML を字句に分けて、前から順に渡す。切れ目は、ノードを作る解析と同じ
pub(super) struct Pieces<'h> {
    rest: &'h str,
    // 中身をタグとして読まない要素の中にいるときの、その要素の名前
    raw: Option<(String, RawText)>,
    // 開いている svg と math の数。この中だけは、`/>` で終わるタグが要素を閉じる
    foreign: usize,
}

pub(super) fn pieces(html: &str) -> Pieces<'_> {
    Pieces {
        rest: html,
        raw: None,
        foreign: 0,
    }
}

impl<'h> Pieces<'h> {
    fn split(&mut self, at: usize) -> &'h str {
        let (piece, rest) = self.rest.split_at(at);
        self.rest = rest;
        piece
    }

    fn open(&mut self) -> Piece<'h> {
        let (end, slashed) = tag_end(self.rest, 1);
        let raw = self.split(end);
        let name = tag_name(&raw[1..]);
        let foreign = matches!(name.as_str(), "svg" | "math");
        let kind = RawText::of(&name);
        let closed = VOID_ELEMENTS.contains(&name.as_str())
            || (slashed && kind.is_none() && (foreign || self.foreign > 0));
        self.foreign += usize::from(foreign && !closed);
        self.raw = kind.map(|kind| (name.clone(), kind));
        let undrawn = if skips_first_line_break(&name) {
            self.split(leading_line_break(self.rest))
        } else {
            ""
        };
        Piece::Open(Tag {
            name,
            raw,
            closed,
            undrawn,
        })
    }

    fn close(&mut self) -> Piece<'h> {
        let (end, _) = tag_end(self.rest, 2);
        let raw = self.split(end);
        let name = tag_name(&raw[2..]);
        if matches!(name.as_str(), "svg" | "math") {
            self.foreign = self.foreign.saturating_sub(1);
        }
        Piece::Close { name, raw }
    }
}

impl<'h> Iterator for Pieces<'h> {
    type Item = Piece<'h>;

    fn next(&mut self) -> Option<Piece<'h>> {
        if let Some((name, kind)) = self.raw.take() {
            let text = self.split(raw_text_end(self.rest, &name));
            return Some(Piece::Raw { text, kind });
        }
        let rest = self.rest;
        let mut chars = rest.chars();
        if chars.next()? != '<' {
            let end = rest.find('<').unwrap_or(rest.len());
            return Some(Piece::Text(self.split(end)));
        }
        let second = chars.next();
        let third = chars.next();
        match second {
            Some(c) if c.is_ascii_alphabetic() => Some(self.open()),
            Some('/') if third.is_some_and(|c| c.is_ascii_alphabetic()) => Some(self.close()),
            Some('/') if third.is_none() => Some(Piece::Text(self.split(rest.len()))),
            Some('!' | '?' | '/') => {
                let end = match rest.strip_prefix("<!--") {
                    Some(comment) => 4 + comment_end(comment),
                    None => rest.find('>').map_or(rest.len(), |at| at + 1),
                };
                self.split(end);
                Some(Piece::Unseen)
            }
            // タグにならない `<` は文字
            _ => {
                let end = rest[1..].find('<').map_or(rest.len(), |at| at + 1);
                Some(Piece::Text(self.split(end)))
            }
        }
    }
}

fn tag_name(after: &str) -> String {
    after
        .split(|c: char| is_blank(c) || matches!(c, '/' | '>'))
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase()
}

// タグの `>` までの長さ (属性の値の中の `>` は数えない) と、`/>` で終わるか。name_at は、名前の始まり
fn tag_end(rest: &str, name_at: usize) -> (usize, bool) {
    let mut attributes = Attributes {
        tag: rest,
        at: name_at + tag_name(&rest[name_at..]).len(),
    };
    let mut last = attributes.at;
    for attribute in attributes.by_ref() {
        last = attribute.range.end;
    }
    let end = attributes.at;
    let closed_by_slash = rest[last..end].ends_with('/');
    ((end + 1).min(rest.len()), closed_by_slash)
}

// `<!--` のあとの、コメントの終わりまでの長さ
fn comment_end(comment: &str) -> usize {
    for empty in [">", "->"] {
        if comment.starts_with(empty) {
            return empty.len();
        }
    }
    let mut from = 0;
    while let Some(at) = comment[from..].find("--") {
        let after = &comment[from + at + 2..];
        for end in [">", "!>"] {
            if after.starts_with(end) {
                return from + at + 2 + end.len();
            }
        }
        from += at + 1;
    }
    comment.len()
}

// 中身をタグとして読まない要素の、閉じのタグ (`</名前` のあとに空白か `/` か `>`) の前までの長さ。閉じがなければ最後まで
fn raw_text_end(rest: &str, name: &str) -> usize {
    if name == "plaintext" {
        return rest.len();
    }
    let closes = |after: &str| {
        (after.get(..name.len())).is_some_and(|own| own.eq_ignore_ascii_case(name))
            && after[name.len()..].starts_with(|c: char| is_blank(c) || matches!(c, '/' | '>'))
    };
    (rest.match_indices("</"))
        .map(|(at, _)| at)
        .find(|at| closes(&rest[at + 2..]))
        .unwrap_or(rest.len())
}

// ---- 終了タグの決まり ----
// HTML の構文 (Parsing HTML documents の tree construction) のうち、開いている要素を閉じる所だけのもの

// 開いている要素を探すとき、その外まで探しに行かない要素 (scope)。リストの項目と段落は、止まる要素が多い
const SCOPE: &[&str] = &[
    "applet", "caption", "html", "table", "td", "th", "marquee", "object", "template",
];
const LIST_ITEM_SCOPE: &[&str] = &[
    "applet", "caption", "html", "table", "td", "th", "marquee", "object", "template", "ol", "ul",
];
const BUTTON_SCOPE: &[&str] = &[
    "applet", "caption", "html", "table", "td", "th", "marquee", "object", "template", "button",
];
// 行の中の文字の飾り (formatting)
const FORMATTING_ELEMENTS: &[&str] = &[
    "a", "b", "big", "code", "em", "font", "i", "nobr", "s", "small", "strike", "strong", "tt", "u",
];
// 行の中の飾りでない要素 (special)
const SPECIAL_ELEMENTS: &[&str] = &[
    "address",
    "applet",
    "area",
    "article",
    "aside",
    "base",
    "basefont",
    "bgsound",
    "blockquote",
    "body",
    "br",
    "button",
    "caption",
    "center",
    "col",
    "colgroup",
    "dd",
    "details",
    "dir",
    "div",
    "dl",
    "dt",
    "embed",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "frame",
    "frameset",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "head",
    "header",
    "hgroup",
    "hr",
    "html",
    "iframe",
    "img",
    "input",
    "keygen",
    "li",
    "link",
    "listing",
    "main",
    "marquee",
    "menu",
    "meta",
    "nav",
    "noembed",
    "noframes",
    "noscript",
    "object",
    "ol",
    "p",
    "param",
    "plaintext",
    "pre",
    "script",
    "search",
    "section",
    "select",
    "source",
    "style",
    "summary",
    "table",
    "tbody",
    "td",
    "template",
    "textarea",
    "tfoot",
    "th",
    "thead",
    "title",
    "tr",
    "track",
    "ul",
    "wbr",
    "xmp",
];

/// 前後の空白を描かない要素か (かたまりの要素と、改行)
pub(super) fn breaks_line(name: &str) -> bool {
    enclosure_of(name).is_some()
        || is_preformatted(name)
        || matches!(
            name,
            "br" | "hr"
                | "ul"
                | "ol"
                | "dir"
                | "menu"
                | "dl"
                | "table"
                | "thead"
                | "tbody"
                | "tfoot"
        )
}

/// 開始タグのすぐ後ろの改行 1 つを描かない要素か
pub(super) fn skips_first_line_break(name: &str) -> bool {
    name == "textarea" || is_preformatted(name)
}

/// 頭にある改行 1 つの、書いたとおりの長さ (改行で始まらなければ 0)。文字参照で書いた改行も、改行の字と同じに読む
pub(super) fn leading_line_break(text: &str) -> usize {
    if let Some(after) = text.strip_prefix('&') {
        let read = char_ref(after, false).filter(|(decoded, _)| decoded == "\n");
        return read.map_or(0, |(_, rest)| text.len() - rest.len());
    }
    match text.as_bytes() {
        [b'\r', b'\n', ..] => 2,
        [b'\r' | b'\n', ..] => 1,
        _ => 0,
    }
}

/// 空白と改行を書いたまま描く、コードの要素か
pub(super) fn is_preformatted(name: &str) -> bool {
    matches!(name, "pre" | "listing")
}

fn enclosure_of(name: &str) -> Option<Enclosure> {
    match name {
        "li" | "dt" | "dd" => Some(Enclosure::Item),
        "tr" => Some(Enclosure::Row),
        "td" | "th" => Some(Enclosure::Cell),
        "p" | "blockquote" | "div" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "section"
        | "article" | "aside" | "header" | "footer" | "main" | "nav" | "address" | "details"
        | "summary" | "figure" | "figcaption" | "caption" | "form" | "fieldset" | "legend"
        | "dialog" | "search" | "hgroup" | "center" | "plaintext" | "xmp" => Some(Enclosure::Block),
        _ => None,
    }
}

// ---- 語の列 ----

/// 中身の列の 1 つ
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(super) enum Token {
    /// 語
    Text(String),
    /// 行の中の改行
    Break,
    Open(Enclosure),
    Close(Enclosure),
    Math {
        tex: String,
        block: bool,
    },
    Image {
        src: String,
        alt: String,
    },
    Icon(String),
    Code {
        language: Option<String>,
        lines: Vec<String>,
    },
}

// 開いている要素
struct OpenElement {
    name: String,
    enclosure: Option<Enclosure>,
    // 中の語に足した、リンク先と飾りを見分ける数
    look: u64,
}

// 中身の文字をまとめて 1 つにする要素 (数式、ロゴ、コード) の、読んでいる途中のもの
struct Gathering {
    // 要素の名前と、中で開いた同じ名前の要素の数
    name: String,
    depth: usize,
    text: String,
    kind: GatheringKind,
}

impl Gathering {
    // コードの中の、行を分けて描く要素の始まりか終わり。改行は必ず行を分け、ほかの要素は、行の途中のときだけ分ける
    fn break_line(&mut self, element: &str) {
        let is_code = matches!(self.kind, GatheringKind::Code { .. });
        let in_line = !self.text.is_empty() && !self.text.ends_with('\n');
        if is_code && breaks_line(element) && (element == "br" || in_line) {
            self.text.push('\n');
        }
    }
}

enum GatheringKind {
    Math { block: bool },
    Icon { alias: String },
    Code { language: Option<String> },
}

#[derive(Default)]
struct Reader {
    content: Content,
    // 開いている行の中の要素 (リンク、太字など) を見分ける数の合計に、frame を足したもの
    look: u64,
    // いちばん内側のセル・見出し・項目の、見た目 (揃え、段数、チェックの印) を見分ける数
    frame: u64,
    open: Vec<OpenElement>,
    // 開いている要素の、名前ごとの数 (開いていない名前を、深い入れ子の中で探さないため)
    open_names: HashMap<String, usize>,
    gathering: Option<Gathering>,
    // 語に分ける前の、続いた文字。行の中の飾りをまたいで続くので、文字のほかのものが来るまでためる
    text: String,
    // text の中の、リンク先と飾りが変わる所と、そこからの数
    looks: Vec<(usize, u64)>,
    // 行の途中にいるか (行の頭の空白は描かれない)
    in_line: bool,
    // まだ書いていない空白の、リンク先と飾り (行の終わりの空白は描かれない)
    blank: Option<u64>,
}

/// HTML を読んだ列
#[derive(Debug, Default)]
pub(super) struct Content {
    pub(super) tokens: Vec<Token>,
    // tokens の 1 つ 1 つの、リンク先と飾りを見分ける数 (ハッシュ)。同じ語が並ぶときに、どれとどれを組にするかを選ぶのに使う。
    // 囲みの見た目 (セルの揃え、見出しの段数、項目のチェックの印) も含む。
    // かたまりの始まりと終わり、改行、リンクも飾りもない語は 0。0 でないものが 1 つもなければ、空のまま
    looks: Vec<u64>,
}

impl Content {
    /// HTML を列にする。省かれた終了タグは HTML の決まりどおりに補い、閉じていない要素は最後で閉じる。開きのない閉じのタグは読まない
    pub(super) fn of(html: &str) -> Self {
        let mut reader = Reader::default();
        for piece in pieces(html) {
            match piece {
                Piece::Text(raw) => reader.text(&decode_char_refs(raw)),
                Piece::Open(tag) => reader.open(&tag),
                Piece::Close { name, .. } => reader.close(&name),
                Piece::Raw { text, kind } => match kind {
                    RawText::References => reader.raw_text(&decode_char_refs(text)),
                    RawText::Plain => reader.raw_text(text),
                    RawText::Undrawn => {}
                },
                Piece::Unseen => {}
            }
        }
        reader.finish_gathering();
        reader.close_down_to(0);
        reader.end_text();
        reader.content
    }

    fn push(&mut self, token: Token, look: u64) {
        if look != 0 && self.looks.is_empty() {
            self.looks.resize(self.tokens.len(), 0);
        }
        if look != 0 || !self.looks.is_empty() {
            self.looks.push(look);
        }
        self.tokens.push(token);
    }

    /// 名前 (文字のある 1 行目の、行の中のものだけ) と、その終わりの切れ目を除いた残りに分ける。表かコードから始まるなら、名前は空
    pub(super) fn split_name(mut self) -> (Content, Content) {
        let steps = self.tokens.iter().map(|token| match token {
            Token::Code { .. } | Token::Open(Enclosure::Row) => NameStep::Block,
            Token::Break | Token::Open(_) | Token::Close(_) => NameStep::Gap,
            _ => NameStep::Word {
                filled: !plain_text(std::slice::from_ref(token)).is_empty(),
            },
        });
        let end = name_end(steps).unwrap_or(self.tokens.len());
        let gap = matches!(self.tokens.get(end), Some(Token::Break | Token::Close(_)));
        let from = end + usize::from(gap);
        let mut looks = std::mem::take(&mut self.looks).into_iter();
        let is_gap =
            |token: &Token| matches!(token, Token::Break | Token::Open(_) | Token::Close(_));
        let (mut name, mut rest) = (Content::default(), Content::default());
        for (at, token) in self.tokens.into_iter().enumerate() {
            let look = looks.next().unwrap_or(0);
            if at >= from {
                rest.push(token, look);
            } else if !is_gap(&token) {
                name.push(token, look);
            }
        }
        (name, rest)
    }
}

/// 名前の終わりを探すときに見る、列の 1 つの種類
pub(super) enum NameStep {
    /// 行の中に書くもの。filled は、空白のほかの文字があるか
    Word { filled: bool },
    /// 行の切れ目
    Gap,
    /// 名前に入らないもの (表の行、コード)
    Block,
}

/// 名前 (文字のある 1 行目) の終わりが、何番目か。表かコードから始まるなら、その手前。列の終わりまでが名前なら None
pub(super) fn name_end(mut steps: impl Iterator<Item = NameStep>) -> Option<usize> {
    let mut has_letters = false;
    steps.position(|step| match step {
        NameStep::Block => true,
        NameStep::Word { filled } => {
            has_letters |= filled;
            false
        }
        NameStep::Gap => has_letters,
    })
}

/// HTML を列だけにする
pub(super) fn tokens_of(html: &str) -> Vec<Token> {
    Content::of(html).tokens
}

impl Reader {
    fn text(&mut self, text: &str) {
        if let Some(gathering) = &mut self.gathering {
            gathering.text.push_str(text);
            return;
        }
        if self.looks.last().is_none_or(|last| last.1 != self.look) {
            self.looks.push((self.text.len(), self.look));
        }
        self.text.push_str(text);
    }

    // 空白も描く文字
    fn raw_text(&mut self, text: &str) {
        if self.gathering.is_some() {
            return self.text(text);
        }
        self.end_text();
        for (at, line) in text.split('\n').enumerate() {
            if at > 0 {
                self.block(Token::Break);
            }
            for word in split_words(line.strip_suffix('\r').unwrap_or(line)) {
                self.draw(Token::Text(word.to_string()), self.look);
            }
        }
    }

    // ためた文字を語に分ける
    fn end_text(&mut self) {
        let text = std::mem::take(&mut self.text);
        let looks = std::mem::take(&mut self.looks);
        let (mut at, mut from) = (0, 0);
        for word in split_words(&text) {
            let end = at + word.len();
            from += looks[from..].partition_point(|&(start, _)| start <= at) - 1;
            let inside = looks[from + 1..].iter();
            // 語の途中で飾りが変われば、変わる所も合わせて見分ける
            let look = inside
                .take_while(|&&(start, _)| start < end)
                .fold(looks[from].1, |look, &(start, own)| {
                    hash_of(&(look, start - at, own))
                });
            at = end;
            if word.starts_with(is_blank) && word.chars().all(is_blank) {
                self.blank = self.blank.or(self.in_line.then_some(look));
            } else {
                self.draw(Token::Text(word.to_string()), look);
            }
        }
    }

    // 行の中に描く、文字のほかのもの
    fn inline(&mut self, token: Token, look: u64) {
        self.end_text();
        self.draw(token, look);
    }

    fn draw(&mut self, token: Token, look: u64) {
        if let Some(look) = self.blank.take() {
            self.push(Token::Text(" ".to_string()), look);
        }
        self.in_line = true;
        self.push(token, look);
    }

    fn push(&mut self, token: Token, look: u64) {
        self.content.push(token, look);
    }

    fn end_line(&mut self) {
        self.end_text();
        self.blank = None;
        self.in_line = false;
    }

    // 行を区切るもの
    fn block(&mut self, token: Token) {
        self.end_line();
        self.push(token, 0);
    }

    fn open(&mut self, tag: &Tag<'_>) {
        if let Some(gathering) = &mut self.gathering {
            if tag.name == gathering.name && !tag.closed {
                gathering.depth += 1;
            }
            if let GatheringKind::Code { language } = &mut gathering.kind
                && language.is_none()
                && tag.name == "code"
            {
                *language = language_of(tag);
            }
            return gathering.break_line(&tag.name);
        }
        self.close_omitted(&tag.name);
        if let Some(kind) = gathering_kind(tag) {
            self.gathering = Some(Gathering {
                name: tag.name.clone(),
                depth: 1,
                text: String::new(),
                kind,
            });
            return;
        }
        match tag.name.as_str() {
            "br" => return self.block(Token::Break),
            "img" => {
                let image = Token::Image {
                    src: tag.attribute("src").unwrap_or_default(),
                    alt: tag.attribute("alt").unwrap_or_default(),
                };
                return self.inline(image, self.look.wrapping_add(look_of(tag)));
            }
            "path" => self.check_mark(tag),
            _ => {}
        }
        let breaks_line = breaks_line(&tag.name);
        if breaks_line {
            self.end_line();
        }
        if tag.closed {
            return;
        }
        let enclosure = enclosure_of(&tag.name);
        if let Some(of) = enclosure {
            self.push(Token::Open(of), 0);
        }
        let look = if breaks_line {
            // 外側の囲みの見た目は、内側の囲みの語には足さない
            let frame = frame_of(tag).unwrap_or(self.frame);
            let look = frame.wrapping_sub(self.frame);
            self.frame = frame;
            look
        } else {
            look_of(tag)
        };
        self.look = self.look.wrapping_add(look);
        *self.open_names.entry(tag.name.clone()).or_default() += 1;
        self.open.push(OpenElement {
            name: tag.name.clone(),
            enclosure,
            look,
        });
    }

    // 項目の頭の絵 (チェックの印) の形を、その項目の見た目に足す
    fn check_mark(&mut self, path: &Tag<'_>) {
        let is_at_head = matches!(self.content.tokens.last(), Some(Token::Open(_)))
            && self.text.chars().all(is_blank);
        let mut outer = self.open.iter_mut().rev();
        if !is_at_head || outer.next().is_none_or(|element| element.name != "svg") {
            return;
        }
        if let Some(item) = outer.find(|element| element.name != "p")
            && item.name == "li"
        {
            let look = look_of(path);
            for sum in [&mut item.look, &mut self.look, &mut self.frame] {
                *sum = sum.wrapping_add(look);
            }
        }
    }

    fn close(&mut self, name: &str) {
        if let Some(gathering) = &mut self.gathering {
            if gathering.name == name {
                gathering.depth -= 1;
                if gathering.depth == 0 {
                    return self.finish_gathering();
                }
            }
            if name != "br" {
                gathering.break_line(name);
            }
            return;
        }
        if breaks_line(name) {
            self.end_line();
        }
        let names_block = SPECIAL_ELEMENTS.contains(&name) || name == "dialog";
        let (own, walls): (&[&str], &[&str]) = match name {
            "li" => (&["li"], LIST_ITEM_SCOPE),
            "p" => (&["p"], BUTTON_SCOPE),
            // 見出しの終わりは、段数が違っても開いている見出しを閉じる
            _ if HEADINGS.contains(&name) => (HEADINGS, SCOPE),
            "tr" | "td" | "th" | "thead" | "tbody" | "tfoot" | "caption" => {
                (std::slice::from_ref(&name), &["table"])
            }
            "table" => (&["table"], &[]),
            _ if names_block || FORMATTING_ELEMENTS.contains(&name) => {
                (std::slice::from_ref(&name), SCOPE)
            }
            // ほかの要素の終わりは、その中で始まったかたまりがあれば読まない
            _ => (std::slice::from_ref(&name), SPECIAL_ELEMENTS),
        };
        let Some(at) = self.innermost(own, |element| walls.contains(&element)) else {
            return;
        };
        if FORMATTING_ELEMENTS.contains(&name) {
            // 行の中の飾りの終わりは、その中で始まったかたまりを閉じない
            let element = self.open.remove(at);
            self.forget(&element);
        } else {
            self.close_down_to(at);
        }
    }

    // 開いている要素のうち、names のどれかで一番内側のもの。先に wall に当たれば None
    fn innermost(&self, names: &[&str], wall: impl Fn(&str) -> bool) -> Option<usize> {
        let open = |name: &&str| self.open_names.get(*name).is_some_and(|&count| count > 0);
        if !names.iter().any(open) {
            return None;
        }
        for (at, element) in self.open.iter().enumerate().rev() {
            if names.contains(&element.name.as_str()) {
                return Some(at);
            }
            if wall(&element.name) {
                return None;
            }
        }
        None
    }

    // 要素 name が始まるときに、終了タグが省かれている要素を閉じる (HTML の構文の、終了タグを省ける所)
    fn close_omitted(&mut self, name: &str) {
        let passes = |element: &str| {
            SPECIAL_ELEMENTS.contains(&element) && !matches!(element, "address" | "div" | "p")
        };
        let in_table = |names: &[&str], reader: &Self| {
            let table = reader.innermost(&["table"], |_| false)?;
            let inside = &reader.open[table + 1..];
            let first = (inside.iter()).position(|element| names.contains(&&*element.name))?;
            Some(table + 1 + first)
        };
        let ended = match name {
            "li" => self.innermost(&["li"], passes),
            "dt" | "dd" => self.innermost(&["dt", "dd"], passes),
            "td" | "th" => in_table(&["td", "th", "caption"], self),
            "tr" => in_table(&["tr", "td", "th", "caption"], self),
            "thead" | "tbody" | "tfoot" | "colgroup" | "caption" => in_table(
                &[
                    "thead", "tbody", "tfoot", "colgroup", "tr", "td", "th", "caption",
                ],
                self,
            ),
            _ => None,
        };
        if let Some(at) = ended {
            self.close_down_to(at);
        }
        if CLOSES_P.contains(&name)
            && let Some(at) = self.innermost(&["p"], |element| BUTTON_SCOPE.contains(&element))
        {
            self.close_down_to(at);
        }
        if HEADINGS.contains(&name)
            && (self.open.last()).is_some_and(|last| HEADINGS.contains(&&*last.name))
        {
            self.close_down_to(self.open.len() - 1);
        }
    }

    fn close_down_to(&mut self, depth: usize) {
        while self.open.len() > depth {
            let Some(element) = self.open.pop() else {
                return;
            };
            self.forget(&element);
            if let Some(of) = element.enclosure {
                self.block(Token::Close(of));
            }
        }
    }

    fn forget(&mut self, element: &OpenElement) {
        self.look = self.look.wrapping_sub(element.look);
        if breaks_line(&element.name) {
            self.frame = self.frame.wrapping_sub(element.look);
        }
        if let Some(count) = self.open_names.get_mut(&element.name) {
            *count -= 1;
        }
    }

    fn finish_gathering(&mut self) {
        let Some(gathering) = self.gathering.take() else {
            return;
        };
        let text = gathering.text;
        match gathering.kind {
            GatheringKind::Math { block: true } => self.block(Token::Math {
                tex: text,
                block: true,
            }),
            GatheringKind::Math { block: false } => {
                let math = Token::Math {
                    tex: text,
                    block: false,
                };
                self.inline(math, self.look);
            }
            GatheringKind::Icon { alias } => self.inline(Token::Icon(alias), self.look),
            GatheringKind::Code { language } => self.block(Token::Code {
                language,
                lines: code_lines(&text),
            }),
        }
    }
}

// 要素を、名前と属性で見分ける数。属性を書いた順は問わない
fn look_of(tag: &Tag<'_>) -> u64 {
    hash_of(&tag.name).wrapping_add(attributes_look(tag))
}

// 属性を見分ける数。なければ 0。原文の行の番号は、見た目に関わらないので数えない
fn attributes_look(tag: &Tag<'_>) -> u64 {
    let attributes = tag.attributes().filter_map(|attribute| {
        let name = attribute.name.to_ascii_lowercase();
        let value = decode_attribute_refs(attribute.value);
        (name != LINES_ATTRIBUTE).then(|| hash_of(&(name, value)))
    });
    attributes.fold(0, u64::wrapping_add)
}

// 中の文字の見た目を決める囲み (表のセル、見出し、項目) なら、それを見分ける数。属性のないデータのセルと、印のない項目は 0
fn frame_of(tag: &Tag<'_>) -> Option<u64> {
    match tag.name.as_str() {
        "td" => Some(attributes_look(tag)),
        "th" => Some(look_of(tag)),
        "li" => Some(0),
        name if HEADINGS.contains(&name) => Some(hash_of(&name)),
        _ => None,
    }
}

fn hash_of(value: &impl Hash) -> u64 {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish()
}

fn gathering_kind(tag: &Tag<'_>) -> Option<GatheringKind> {
    if tag.closed {
        return None;
    }
    let class = |tag: &Tag<'_>| tag.attribute("class").unwrap_or_default();
    match tag.name.as_str() {
        name if is_preformatted(name) => Some(GatheringKind::Code { language: None }),
        "span" => match class(tag).as_str() {
            MATH_CLASS => Some(GatheringKind::Math { block: false }),
            ICON_CLASS => tag
                .attribute(ICON_ATTRIBUTE)
                .map(|alias| GatheringKind::Icon { alias }),
            _ => None,
        },
        "div" if class(tag) == MATH_BLOCK_CLASS => Some(GatheringKind::Math { block: true }),
        _ => None,
    }
}

fn language_of(code: &Tag<'_>) -> Option<String> {
    code.attribute("class")?
        .split_ascii_whitespace()
        .find_map(|class| class.strip_prefix("language-"))
        .map(str::to_string)
}

// 最後の改行は行に数えない
fn code_lines(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    text.strip_suffix('\n')
        .unwrap_or(text)
        .split('\n')
        .map(str::to_string)
        .collect()
}

/// 列を 1 行の文字にする。かたまりと行の境目と、コードの中の続いた空白は、空白 1 つにする
pub(super) fn plain_text(tokens: &[Token]) -> String {
    let mut out = String::new();
    let mut apart = false;
    for token in tokens {
        let text = match token {
            Token::Text(text) => text.clone(),
            Token::Break | Token::Open(_) | Token::Close(_) => {
                apart = true;
                continue;
            }
            Token::Math { tex, block } => {
                apart |= block;
                tex.clone()
            }
            Token::Image { src, alt } => format!("{alt} {src}"),
            Token::Icon(alias) => format!(":{alias}:"),
            Token::Code { lines, .. } => {
                apart = true;
                let words: Vec<&str> = lines
                    .iter()
                    .flat_map(|line| line.split_ascii_whitespace())
                    .collect();
                words.join(" ")
            }
        };
        if apart && !out.is_empty() {
            out.push(' ');
        }
        apart = matches!(token, Token::Code { .. } | Token::Math { block: true, .. });
        out.push_str(&text);
    }
    out.trim().to_string()
}

// ---- 比較 ----

/// 2 つの列の差分。語ごとに比べたものと、前と後の両方にある行・項目・段落をひとまとまりのまま組にしたものの、
/// 変わらない文字の多いほうをとる。同じなら、リンク先と飾りまで同じ文字の多いほう、それも同じなら、ひとまとまりのまま組にしたほう
pub(super) fn content_diff(base: &Content, next: &Content, work: &mut Work) -> ContentDiff {
    let (base_ids, next_ids) = ids_of(&base.tokens, &next.tokens);
    let base = Column::of(base, &base_ids);
    let next = Column::of(next, &next_ids);
    let mut unsure = false;
    let settled = |pairs, work: &mut Work| {
        let pairs = settled(pairs, base, next);
        match rows_lined_up(&pairs, base, next, work) {
            Some(pairs) => settled(pairs, base, next),
            None => pairs,
        }
    };
    let by_word = token_pairs(base, next, work, &mut unsure);
    let by_word = settled(by_word, work);
    let whole = whole_pairs(&by_word, base, next, work, &mut unsure);
    let whole = whole.map(|pairs| settled(pairs, work));
    // 離れた所の違いに左右されないように、所ごとによいほうをとる
    let whole = whole.map(|pairs| match better_of_each(&pairs, &by_word, base, next) {
        Some(mixed) => settled(mixed, work),
        None => pairs,
    });
    let mut compared = |pairs: Vec<(usize, usize)>| {
        let same = letters_kept(&pairs, base, next).same;
        let diff = paired_diff(pairs, base.tokens, next.tokens, work);
        ((equal_letters(&diff), same), diff)
    };
    let by_word = compared(by_word);
    let whole = whole.map(&mut compared);
    let (kept, diff) = match whole {
        Some(whole) if whole.0 >= by_word.0 => whole,
        _ => by_word,
    };
    work.limited |= unsure && kept.1 < most_same(base, next);
    diff
}

// 比べる 2 つの列の片方
#[derive(Clone, Copy)]
struct Column<'c> {
    tokens: &'c [Token],
    // 同じものに、同じ番号を付けたもの
    ids: &'c [u32],
    // リンク先と飾りを見分ける数。どれも 0 なら空のことがある
    looks: &'c [u64],
}

// 比べる列の 1 つを、番号と重みにしたもの
#[derive(Clone, Copy, PartialEq)]
struct Mark {
    id: u32,
    look: u64,
    // 描いた文字の数
    letters: u64,
}

impl<'c> Column<'c> {
    fn of(content: &'c Content, ids: &'c [u32]) -> Self {
        Column {
            tokens: &content.tokens,
            ids,
            looks: &content.looks,
        }
    }

    fn len(&self) -> usize {
        self.tokens.len()
    }

    fn part(&self, range: Range<usize>) -> Self {
        Column {
            tokens: &self.tokens[range.clone()],
            ids: &self.ids[range.clone()],
            looks: self.looks.get(range).unwrap_or_default(),
        }
    }

    fn mark(&self, at: usize) -> Mark {
        Mark {
            id: self.ids[at],
            look: self.looks.get(at).copied().unwrap_or(0),
            letters: letters_of(&self.tokens[at]),
        }
    }

    fn marks(self) -> impl Iterator<Item = Mark> + use<'c> {
        (0..self.len()).map(move |at| self.mark(at))
    }

    // 範囲の中の、リンク先と飾りを見分ける数。リンクも飾りもなければ空
    fn looks_in(&self, range: Range<usize>) -> &'c [u64] {
        let looks = self.looks.get(range).unwrap_or_default();
        if looks.iter().all(|look| *look == 0) {
            &[]
        } else {
            looks
        }
    }
}

// 組になった文字の数。same は、そのうちリンク先と飾りまで同じもの
#[derive(Debug, Default, PartialEq, PartialOrd)]
struct Kept {
    letters: u64,
    same: u64,
}

fn letters_kept<'p>(
    pairs: impl IntoIterator<Item = &'p (usize, usize)>,
    base: Column<'_>,
    next: Column<'_>,
) -> Kept {
    let mut kept = Kept::default();
    for &(left, right) in pairs {
        let (left, right) = (base.mark(left), next.mark(right));
        kept.letters += left.letters;
        kept.same += same_letters(&left, &right);
    }
    kept
}

// 同じ番号のものどうしの、リンク先と飾りまで同じ文字の数
fn same_letters(base: &Mark, next: &Mark) -> u64 {
    if base.look == next.look {
        base.letters
    } else {
        0
    }
}

// 大きい順に比べる 3 つの数を、1 つの数にする。どれも、足し合わせても 42 ビットに収まる
fn ranked(first: u64, second: u64, third: u64) -> u128 {
    (u128::from(first) << 84) + (u128::from(second) << 42) + u128::from(third)
}

// 組の列から作った差分
fn paired_diff(
    mut pairs: Vec<(usize, usize)>,
    base: &[Token],
    next: &[Token],
    work: &mut Work,
) -> ContentDiff {
    pair_changed_code(&mut pairs, base, next, work);
    let mut parts = Parts::default();
    for step in lined_up(steps(&pairs, base.len(), next.len()), base, next) {
        match step {
            Step::Pair(left, right) => match (&base[left], &next[right]) {
                (
                    Token::Code {
                        language: base_language,
                        lines: base_lines,
                    },
                    Token::Code { language, lines },
                ) => {
                    let op = if base[left] == next[right] {
                        CodeOp::Equal
                    } else {
                        CodeOp::Change
                    };
                    parts.code(
                        op,
                        base_language.clone(),
                        language.clone(),
                        code_line_diff(base_lines, lines, work),
                    );
                }
                _ => parts.token(Op::Equal, &next[right]),
            },
            Step::Delete(range) => parts.tokens(Op::Delete, &base[range]),
            Step::Insert(range) => parts.tokens(Op::Insert, &next[range]),
        }
    }
    ContentDiff { parts: parts.parts }
}

/// 行を、行ごとに比べる
pub(super) fn line_diff(base: &[&str], next: &[&str], work: &mut Work) -> Vec<LineDiff> {
    let (base_ids, next_ids) = ids_of(base, next);
    let pairs = common_subsequence(&base_ids, &next_ids, work).unwrap_or_default();
    let mut lines = Vec::new();
    for step in steps(&pairs, base.len(), next.len()) {
        let (op, range) = match step {
            Step::Pair(_, right) => (Op::Equal, &next[right..=right]),
            Step::Delete(range) => (Op::Delete, &base[range]),
            Step::Insert(range) => (Op::Insert, &next[range]),
        };
        lines.extend(range.iter().map(|text| LineDiff {
            op,
            text: (*text).to_string(),
        }));
    }
    lines
}

fn ids_of<T: Hash + Eq>(base: &[T], next: &[T]) -> (Vec<u32>, Vec<u32>) {
    let mut interner: Interner<&T> = Interner::new();
    let base = base.iter().map(|item| interner.id(item)).collect();
    let next = next.iter().map(|item| interner.id(item)).collect();
    (base, next)
}

// 組の列を、同じもの・消えた続き・足した続きに直したもの
enum Step {
    Pair(usize, usize),
    Delete(Range<usize>),
    Insert(Range<usize>),
}

fn steps(pairs: &[(usize, usize)], base_len: usize, next_len: usize) -> Vec<Step> {
    let mut steps = Vec::new();
    let (mut base_from, mut next_from) = (0, 0);
    for (left, right) in pairs.iter().copied().chain([(base_len, next_len)]) {
        if base_from < left {
            steps.push(Step::Delete(base_from..left));
        }
        if next_from < right {
            steps.push(Step::Insert(next_from..right));
        }
        if left < base_len {
            steps.push(Step::Pair(left, right));
        }
        (base_from, next_from) = (left + 1, right + 1);
    }
    steps
}

// 同じ所で消えた続きと足した続きを、行の切れ目で分けたもの。前と後のそれぞれの、最初の行の終わりと、最後の行の始まり。
// 隣の変わらない文字と同じ行になるものどうしをそろえるためのもので、そろえない側は、続きの始まりか終わりのまま
struct LinedUp {
    first: (usize, usize),
    last: (usize, usize),
}

impl LinedUp {
    // すぐ前に変わらない文字があれば (starts) 最初の行どうしを、すぐ後ろにあれば (ends) 最後の行どうしをそろえ、間の行はその間に残す。
    // 前にも後ろにもあって、片方が 1 行だけなら、最初の行をそろえる
    fn of(
        (base, gone): (&[Token], &Range<usize>),
        (next, came): (&[Token], &Range<usize>),
        starts: bool,
        ends: bool,
    ) -> Self {
        let mut first = (gone.start, came.start);
        if starts {
            let own = (&base[gone.clone()], &next[came.clone()]);
            let lines = first_lines(own.0, own.1);
            // どちらも空白だけなら、そろえるものがない
            if !(is_blank_line(&own.0[..lines.0]) && is_blank_line(&own.1[..lines.1])) {
                first = (first.0 + lines.0, first.1 + lines.1);
            }
        }
        let mut last = (gone.end, came.end);
        if ends && first.0 < gone.end && first.1 < came.end {
            last = last_lines(&base[first.0..gone.end], &next[first.1..came.end]);
            last = (first.0 + last.0, first.1 + last.1);
        }
        LinedUp { first, last }
    }
}

// 消えた続きと足した続きが隣り合う所を、行をそろえた順に並べ直したもの
fn lined_up(steps: Vec<Step>, base: &[Token], next: &[Token]) -> Vec<Step> {
    let mut out: Vec<Step> = Vec::with_capacity(steps.len());
    let mut steps = steps.into_iter().peekable();
    while let Some(step) = steps.next() {
        let came =
            steps.next_if(|next| matches!((&step, next), (Step::Delete(_), Step::Insert(_))));
        let (Step::Delete(gone), Some(Step::Insert(came))) = (&step, came) else {
            out.push(step);
            continue;
        };
        let is_text = |step: Option<&Step>| matches!(step, Some(Step::Pair(_, right)) if is_in_line(&next[*right]));
        let (starts, ends) = (is_text(out.last()), is_text(steps.peek()));
        let LinedUp { first, last } = LinedUp::of((base, gone), (next, &came), starts, ends);
        for (gone, came) in [
            (gone.start..first.0, came.start..first.1),
            (first.0..last.0, first.1..last.1),
            (last.0..gone.end, last.1..came.end),
        ] {
            out.extend((!gone.is_empty()).then_some(Step::Delete(gone)));
            out.extend((!came.is_empty()).then_some(Step::Insert(came)));
        }
    }
    out
}

fn is_blank_line(tokens: &[Token]) -> bool {
    tokens.iter().all(is_blank_token)
}

// 前と後の、最初の行の終わり (切れ目の手前)。どちらかの行だけにセルの区切りがあれば、どちらも最初のセルの中だけにする
fn first_lines(base: &[Token], next: &[Token]) -> (usize, usize) {
    let end = |tokens: &[Token], splits: fn(&Token) -> bool| {
        let at = tokens.iter().position(splits).unwrap_or(tokens.len());
        at - usize::from(at > 0 && tokens[at - 1] == Token::Close(Enclosure::Cell))
    };
    let ends = (end(base, splits_line), end(next, splits_line));
    if has_cells(&base[..ends.0]) == has_cells(&next[..ends.1]) {
        return ends;
    }
    let ends_cell = |token: &Token| !is_in_line(token);
    (end(base, ends_cell), end(next, ends_cell))
}

// 前と後の、最後の行の始まり (切れ目の次)。どちらかの行だけにセルの区切りがあれば、どちらも最後のセルの中だけにする
fn last_lines(base: &[Token], next: &[Token]) -> (usize, usize) {
    let start = |tokens: &[Token], splits: fn(&Token) -> bool| {
        let at = tokens.iter().rposition(splits).map_or(0, |at| at + 1);
        at + usize::from(tokens.get(at) == Some(&Token::Open(Enclosure::Cell)))
    };
    let starts = (start(base, splits_line), start(next, splits_line));
    if has_cells(&base[starts.0..]) == has_cells(&next[starts.1..]) {
        return starts;
    }
    let ends_cell = |token: &Token| !is_in_line(token);
    (start(base, ends_cell), start(next, ends_cell))
}

fn has_cells(line: &[Token]) -> bool {
    line.iter().any(|token| !is_in_line(token))
}

// 行を分けるものか。表のセルの区切りは、行を分けない
fn splits_line(token: &Token) -> bool {
    let is_cell = matches!(
        token,
        Token::Open(Enclosure::Cell) | Token::Close(Enclosure::Cell)
    );
    !is_cell && !is_in_line(token)
}

// 行の中に続けて描くものか
fn is_in_line(token: &Token) -> bool {
    match token {
        Token::Text(_) | Token::Image { .. } | Token::Icon(_) => true,
        Token::Math { block, .. } => !block,
        Token::Break | Token::Open(_) | Token::Close(_) | Token::Code { .. } => false,
    }
}

// 列の同じものどうしの組。長すぎるときは行ごとに比べてから、変わった行の中だけを語で比べる。
// それでも計算の量が足りなければ、組を作らない (全体が消えたと足したになる)
fn token_pairs(
    base: Column<'_>,
    next: Column<'_>,
    work: &mut Work,
    unsure: &mut bool,
) -> Vec<(usize, usize)> {
    word_pairs(base, next, work, unsure)
        .or_else(|| pairs_by_line(base, next, work))
        .unwrap_or_default()
}

// 語ごとの、同じものどうしの組。変わらない文字の数が同じになる組み方がいくつもあれば、リンク先と飾りまで同じ文字の多いもの。
// 計算の量が足りなければ None。文字だけは比べられて、リンク先と飾りまで比べるには足りなければ、unsure を真にする
fn word_pairs(
    base: Column<'_>,
    next: Column<'_>,
    work: &mut Work,
    unsure: &mut bool,
) -> Option<Vec<(usize, usize)>> {
    let by_text = common_subsequence(base.ids, next.ids, work)?;
    let mut pairs = closest_to(by_text, base, next, work, unsure);
    keep_near_head(&mut pairs, base, next);
    Some(pairs)
}

// 文字だけで組にした by_text を、リンク先と飾りまで同じ文字の多い組み方に直したもの
fn closest_to(
    by_text: Vec<(usize, usize)>,
    base: Column<'_>,
    next: Column<'_>,
    work: &mut Work,
    unsure: &mut bool,
) -> Vec<(usize, usize)> {
    let (by_text, is_chosen) = work.spare(CLOSEST_COST, |work| {
        closest_alone(by_text, base, next, work)
    });
    if is_chosen {
        return by_text;
    }
    let by_look = work.spare(u64::MAX, |work| pairs_by_look(base, next, work));
    let better = by_look.and_then(|by_look| better_of_each(&by_text, &by_look, base, next));
    closest_in_ranges(better.unwrap_or(by_text), base, next, work, unsure)
}

// リンクか飾りのある続きが片方だけにあって、その前後に同じものがあれば、頭に近いほうを組にする。
// 並びの終わりから先に組にした所でも、ほかの所と同じ選び方になる
fn keep_near_head(pairs: &mut [(usize, usize)], base: Column<'_>, next: Column<'_>) {
    let mut from = (0, 0);
    // 前の組をずらしたか。ずらしても、続きの中のリンクと飾りは変わらない
    let mut is_moving = false;
    for pair in pairs {
        let in_next = from.0 == pair.0;
        let is_one_sided = in_next || from.1 == pair.1;
        let (column, start, end) = if in_next {
            (next, from.1, &mut pair.1)
        } else {
            (base, from.0, &mut pair.0)
        };
        is_moving = is_one_sided
            && start < *end
            && column.mark(start) == column.mark(*end)
            && (is_moving || !column.looks_in(start..*end).is_empty());
        if is_moving {
            *end = start;
        }
        from = (pair.0 + 1, pair.1 + 1);
    }
}

// 2 つの組み方を、どちらにもある組で区切り、間ごとに、変わらない文字の数とリンク先と飾りまで同じ文字の数の多いほうをとったもの。
// 離れた所の違いが、ほかの所の組み方に影響しないようにする。間のどれでも first でよければ None
fn better_of_each(
    first: &[(usize, usize)],
    second: &[(usize, usize)],
    base: Column<'_>,
    next: Column<'_>,
) -> Option<Vec<(usize, usize)>> {
    let mut out = Vec::with_capacity(first.len());
    let mut is_mixed = false;
    // 前の区切りの次
    let mut from = (0, 0);
    let (mut left, mut right) = (0, 0);
    loop {
        let is_shared = match (first.get(left), second.get(right)) {
            (Some(own), Some(other)) if own != other => {
                left += usize::from(own.0 <= other.0);
                right += usize::from(other.0 <= own.0);
                continue;
            }
            (Some(_), Some(_)) => true,
            _ => false,
        };
        let ends = if is_shared {
            (left, right)
        } else {
            (first.len(), second.len())
        };
        let (own, other) = (&first[from.0..ends.0], &second[from.1..ends.1]);
        let is_better = letters_kept(other, base, next) > letters_kept(own, base, next);
        is_mixed |= is_better;
        out.extend_from_slice(if is_better { other } else { own });
        if !is_shared {
            return is_mixed.then_some(out);
        }
        out.push(first[left]);
        (left, right) = (left + 1, right + 1);
        from = (left, right);
    }
}

// リンク先と飾りまで丸ごと同じ行が組になっている所は動かさず、その間ごとに、そこだけを比べたときと同じ組み方に直したもの。
// 計算の量は、全部の間を合わせて CLOSEST_COST まで。足りずに、いちばんよいと言えない所があれば、unsure を真にする
fn closest_in_ranges(
    pairs: Vec<(usize, usize)>,
    base: Column<'_>,
    next: Column<'_>,
    work: &mut Work,
    unsure: &mut bool,
) -> Vec<(usize, usize)> {
    let end = pairs.len()..pairs.len();
    let mut out = Vec::with_capacity(pairs.len());
    let mut from = (0, 0);
    let mut done = 0;
    work.spare(CLOSEST_COST, |work| {
        for line in same_lines(&pairs, base, next).into_iter().chain([end]) {
            let own = &pairs[done..line.start];
            let to = (pairs[line.clone()].first().copied()).unwrap_or((base.len(), next.len()));
            let (left, right) = (base.part(from.0..to.0), next.part(from.1..to.1));
            let kept = letters_kept(own, base, next);
            let closest = common_subsequence(left.ids, right.ids, work)
                .map(|by_text| closest_alone(by_text, left, right, work))
                .filter(|(_, is_chosen)| *is_chosen)
                .map(|(pairs, _)| -> Vec<(usize, usize)> {
                    let pairs = pairs.into_iter();
                    pairs.map(|(at, to)| (from.0 + at, from.1 + to)).collect()
                });
            *unsure |= closest.is_none() && !is_closest(&kept, left, right);
            let closest = closest.filter(|pairs| letters_kept(pairs, base, next) >= kept);
            out.extend_from_slice(closest.as_deref().unwrap_or(own));
            out.extend_from_slice(&pairs[line.clone()]);
            done = line.end;
            from = pairs[..done]
                .last()
                .map_or((0, 0), |last| (last.0 + 1, last.1 + 1));
        }
    });
    out
}

// by_text を、変わらない文字の数、リンク先と飾りまで同じ文字の数の順で、いちばん多い組み方に直したもの。
// by_text がもういちばん多ければ、そのまま。計算の量が足りずに選べなければ、by_text と偽を返す
fn closest_alone(
    by_text: Vec<(usize, usize)>,
    base: Column<'_>,
    next: Column<'_>,
    work: &mut Work,
) -> (Vec<(usize, usize)>, bool) {
    let kept = letters_kept(&by_text, base, next);
    if is_closest(&kept, base, next) {
        return (by_text, true);
    }
    match closest_pairs(base, next, work) {
        Some(closest) if letters_kept(&closest, base, next) > kept => (closest, true),
        Some(_) => (by_text, true),
        None => (by_text, false),
    }
}

// リンク先と飾りまで丸ごと同じ、文字のある行 (段落、項目、表の行) どうしの組。pairs の添字の範囲
fn same_lines(pairs: &[(usize, usize)], base: Column<'_>, next: Column<'_>) -> Vec<Range<usize>> {
    let starts_line =
        |column: Column<'_>, at: usize| at == 0 || splits_line(&column.tokens[at - 1]);
    let ends_line =
        |column: Column<'_>, at: usize| at + 1 == column.len() || splits_line(&column.tokens[at]);
    let mut lines = Vec::new();
    // 途切れずに組になっている、行の始まりからの組の始まりと、その文字の数
    let mut open: Option<(usize, u64)> = None;
    for (at, &(left, right)) in pairs.iter().enumerate() {
        let follows = at > 0 && pairs[at - 1] == (left.wrapping_sub(1), right.wrapping_sub(1));
        if !follows {
            open = None;
        }
        if starts_line(base, left) && starts_line(next, right) {
            open = Some((at, 0));
        }
        let (own, other) = (base.mark(left), next.mark(right));
        open = open
            .filter(|_| own.letters == 0 || own.look == other.look)
            .map(|(start, letters)| (start, letters + own.letters));
        if ends_line(base, left) && ends_line(next, right) {
            let line = open.take().filter(|(_, letters)| *letters > 0);
            lines.extend(line.map(|(start, _)| start..at + 1));
        }
    }
    lines
}

// 変わらない文字の数、リンク先と飾りまで同じ文字の数、組の数の順で、いちばん多い組み方
fn closest_pairs(
    base: Column<'_>,
    next: Column<'_>,
    work: &mut Work,
) -> Option<Vec<(usize, usize)>> {
    let weight = |left: &Mark, right: &Mark| ranked(left.letters, same_letters(left, right), 1);
    let marks = |column: Column<'_>| column.marks().collect::<Vec<_>>();
    heaviest_common(&marks(base), &marks(next), |mark| mark.id, weight, work)
}

// 先に文字のあるものだけを、リンク先と飾りまで同じものどうしで組にして、残った間を、文字とかたまりの同じものどうしで埋めたもの
fn pairs_by_look(
    base: Column<'_>,
    next: Column<'_>,
    work: &mut Work,
) -> Option<Vec<(usize, usize)>> {
    let mut looks: Interner<(u32, u64)> = Interner::new();
    let mut words = |column: Column<'_>| -> (Vec<usize>, Vec<u32>) {
        let marks = column.marks().enumerate();
        marks
            .filter(|(_, mark)| mark.letters > 0)
            .map(|(at, mark)| (at, looks.id((mark.id, mark.look))))
            .unzip()
    };
    let ((base_at, base_looks), (next_at, next_looks)) = (words(base), words(next));
    let same = common_subsequence(&base_looks, &next_looks, work)?;
    let same = (same.into_iter()).map(|(left, right)| (base_at[left], next_at[right]));
    let each = same.map(|(left, right)| (left..left + 1, right..right + 1));
    filled(each, base, next, |left, right| {
        common_subsequence(left.ids, right.ids, work)
    })
}

// 組になった範囲の間を between で埋めて、全部の組にしたもの。範囲は、組どうしで同じ長さで、頭から順に並んでいること
fn filled(
    ranges: impl Iterator<Item = (Range<usize>, Range<usize>)>,
    base: Column<'_>,
    next: Column<'_>,
    mut between: impl FnMut(Column<'_>, Column<'_>) -> Option<Vec<(usize, usize)>>,
) -> Option<Vec<(usize, usize)>> {
    let mut pairs = Vec::new();
    let (mut base_from, mut next_from) = (0, 0);
    let ends = (base.len()..base.len(), next.len()..next.len());
    for (left, right) in ranges.chain([ends]) {
        let inner = between(
            base.part(base_from..left.start),
            next.part(next_from..right.start),
        )?;
        let inner = inner.into_iter();
        pairs.extend(inner.map(|(at, to)| (base_from + at, next_from + to)));
        (base_from, next_from) = (left.end, right.end);
        pairs.extend(left.zip(right));
    }
    Some(pairs)
}

// 変わらない文字を減らさずには、これより良くならないとわかる組み方か。組のどれもがリンク先と飾りまで同じか、
// どの文字も残っているか (組み方が 1 通りしかない)、同じ文字で、リンク先と飾りまで同じものがほかにない
fn is_closest(kept: &Kept, base: Column<'_>, next: Column<'_>) -> bool {
    let letters = |column: Column<'_>| column.tokens.iter().map(letters_of).sum::<u64>();
    kept.same == kept.letters
        || (kept.letters == letters(base) && kept.letters == letters(next))
        || kept.same == most_same(base, next)
}

// 順を考えずに組にしたときの、リンク先と飾りまで同じ文字の数
fn most_same(base: Column<'_>, next: Column<'_>) -> u64 {
    let keyed = |mark: Mark| ((mark.id, mark.look), mark.letters);
    most(base.marks().map(keyed), next.marks().map(keyed))
}

fn pairs_by_line(
    base: Column<'_>,
    next: Column<'_>,
    work: &mut Work,
) -> Option<Vec<(usize, usize)>> {
    let (base_lines, next_lines) = (token_lines(base.tokens), token_lines(next.tokens));
    if base_lines.len() == 1 && next_lines.len() == 1 {
        return None;
    }
    let mut interner: Interner<&[u32]> = Interner::new();
    let base_keys: Vec<u32> = base_lines
        .iter()
        .map(|line| interner.id(&base.ids[line.clone()]))
        .collect();
    let next_keys: Vec<u32> = next_lines
        .iter()
        .map(|line| interner.id(&next.ids[line.clone()]))
        .collect();
    let line_pairs = common_subsequence(&base_keys, &next_keys, work)?;
    let same = (line_pairs.into_iter())
        .map(|(left, right)| (base_lines[left].clone(), next_lines[right].clone()));
    filled(same, base, next, |left, right| {
        common_subsequence(left.ids, right.ids, work)
    })
}

// 列の中の、文字のある行・項目・段落 1 つ。始まりから終わりまで
#[derive(Clone)]
struct Unit {
    range: Range<usize>,
    // 中身まで全部同じものに、同じ番号を付けたもの
    id: u32,
    // 描いた文字の数
    letters: u64,
}

// 組にするかたまりを選ぶときに見るもの
#[derive(PartialEq)]
struct Choice {
    // 何番目のかたまりか
    at: usize,
    id: u32,
    letters: u64,
    // id も、リンク先と飾りも同じものに、同じ番号を付けたもの
    look: u32,
    // 後の列での始まり。前のかたまりなら、語ごとの比較で丸ごと組になっていた相手の始まり (なければ None)
    next_start: Option<usize>,
}

// 前と後の両方にある行・項目・段落をひとまとまりのまま組にして、間だけを語で比べた、同じものどうしの組。
// 語ごとの組 by_word で、もう十分に組になっていれば、その必要がないので None。計算の量が足りないときも None
fn whole_pairs(
    by_word: &[(usize, usize)],
    base: Column<'_>,
    next: Column<'_>,
    work: &mut Work,
    unsure: &mut bool,
) -> Option<Vec<(usize, usize)>> {
    work.take((base.len() + next.len()) as u64).then_some(())?;
    let mut interner = Interner::new();
    let base_units = units_of(base, &mut interner);
    let next_units = units_of(next, &mut interner);
    let (base_units, next_units) = (
        outermost_shared(&base_units, &next_units),
        outermost_shared(&next_units, &base_units),
    );
    let mut looks: Interner<(u32, &[u64])> = Interner::new();
    let base_kept = kept_units(by_word, base.len(), &base_units);
    let base_choices: Vec<Choice> = (base_units.iter().zip(base_kept).enumerate())
        .map(|(at, (unit, next_start))| Choice {
            at,
            id: unit.id,
            letters: unit.letters,
            look: looks.id((unit.id, base.looks_in(unit.range.clone()))),
            next_start,
        })
        .collect();
    let next_choices: Vec<Choice> = (next_units.iter().enumerate())
        .map(|(at, unit)| Choice {
            at,
            id: unit.id,
            letters: unit.letters,
            look: looks.id((unit.id, next.looks_in(unit.range.clone()))),
            next_start: Some(unit.range.start),
        })
        .collect();
    let choices = (&base_choices[..], &next_choices[..]);
    let most_letters = most_of(choices, |it| it.id);
    if is_best(choices, most_letters) {
        return None;
    }
    // 文字の数がいちばん多い組み方。同じ数なら、リンク先と飾りまで同じ文字の多いもの、それも同じなら、
    // 語ごとの比較で丸ごと組になっていたものを多く残すもの
    let same_in = |left: &Choice, right: &Choice| -> u64 {
        if left.look == right.look {
            return left.letters;
        }
        let left = base.part(base_units[left.at].range.clone());
        let right = next.part(next_units[right.at].range.clone());
        let each = left.marks().zip(right.marks());
        each.map(|(left, right)| same_letters(&left, &right)).sum()
    };
    let weight = |left: &Choice, right: &Choice| {
        let kept = u64::from(left.next_start == right.next_start);
        ranked(left.letters, same_in(left, right), kept)
    };
    let mut heaviest = |id_of: fn(&Choice) -> u32| {
        work.spare(u64::MAX, |work| {
            heaviest_common(&base_choices, &next_choices, id_of, weight, work)
        })
    };
    // リンク先と飾りまで同じものだけを組にして、文字の数がもう増やせなければ、それでよい
    // (同じ文字でリンク先の違うものが多いと、文字だけで組にするのは長くかかる)。どの文字にもリンク先と飾りが 1 通りなら、結果は同じ
    let same = heaviest(|it| it.look);
    let all = || base_choices.iter().chain(&next_choices);
    let one_each = all().map(|it| it.id).collect::<HashSet<_>>().len()
        == all().map(|it| it.look).collect::<HashSet<_>>().len();
    let is_enough = |units: &Vec<(usize, usize)>| {
        let letters = units.iter().map(|&(left, _)| base_choices[left].letters);
        letters.sum::<u64>() == most_letters
    };
    let units = match same {
        same if one_each => same,
        Some(units) if is_enough(&units) => Some(units),
        same => heaviest(|it| it.id).or(same),
    };
    // 同じものが多すぎて文字の数で選べなければ、組の数だけで選ぶ
    let units = match units {
        Some(units) => units,
        None => {
            let looks =
                |choices: &[Choice]| -> Vec<u32> { choices.iter().map(|it| it.look).collect() };
            common_subsequence(&looks(&base_choices), &looks(&next_choices), work)?
        }
    };
    let ranges = (units.into_iter()).map(|(left, right)| {
        (
            base_units[left].range.clone(),
            next_units[right].range.clone(),
        )
    });
    filled(ranges, base, next, |left, right| {
        word_pairs(left, right, work, unsure)
    })
}

// 順を考えずに、鍵が同じものどうしをなるべく多く組にしたときの、文字の数の合計。鍵と文字の数を渡す
fn most<K: Hash + Eq>(
    base: impl Iterator<Item = (K, u64)>,
    next: impl Iterator<Item = (K, u64)>,
) -> u64 {
    let mut left: HashMap<K, usize> = HashMap::new();
    for (key, _) in base {
        *left.entry(key).or_default() += 1;
    }
    let mut sum = 0;
    for (key, letters) in next {
        if let Some(count) = left.get_mut(&key).filter(|count| **count > 0) {
            *count -= 1;
            sum += letters;
        }
    }
    sum
}

fn most_of(choices: (&[Choice], &[Choice]), key: fn(&Choice) -> u32) -> u64 {
    let keyed = |choice: &Choice| (key(choice), choice.letters);
    most(choices.0.iter().map(keyed), choices.1.iter().map(keyed))
}

// 語ごとの比較で丸ごと残った組が、文字の数でも、リンク先と飾りまで同じ文字の数でも、これより増やせないか
fn is_best(choices: (&[Choice], &[Choice]), most_letters: u64) -> bool {
    let nexts: HashMap<Option<usize>, &Choice> = (choices.1.iter())
        .map(|choice| (choice.next_start, choice))
        .collect();
    let (mut letters, mut same) = (0, 0);
    for choice in choices.0 {
        if let Some(partner) = nexts.get(&choice.next_start) {
            letters += choice.letters;
            same += choice.letters * u64::from(choice.look == partner.look);
        }
    }
    letters == most_letters && same == most_of(choices, |it| it.look)
}

// 列の中の、文字のある行・項目・段落の全部。始まりの順。入れ子のものも、外側と内側の両方が入る
fn units_of(column: Column<'_>, interner: &mut Interner<Vec<u32>>) -> Vec<Unit> {
    // 開いているかたまり。中身は、語の番号と、中のかたまりの番号を見分けられる数にして並べる
    struct Open {
        start: usize,
        content: Vec<u32>,
        letters: u64,
        blank: bool,
    }
    let mut units = Vec::new();
    let mut open: Vec<Open> = Vec::new();
    for (at, (token, id)) in column.tokens.iter().zip(column.ids).enumerate() {
        if let Token::Open(_) = token {
            open.push(Open {
                start: at,
                content: vec![id * 2],
                letters: 0,
                blank: true,
            });
            continue;
        }
        let Token::Close(of) = token else {
            if let Some(inside) = open.last_mut() {
                inside.content.push(id * 2);
                inside.letters += letters_of(token);
                inside.blank &= is_blank_token(token);
            }
            continue;
        };
        let Some(closed) = open.pop() else {
            continue;
        };
        let id = interner.id(closed.content);
        if let Some(outside) = open.last_mut() {
            outside.content.push(id * 2 + 1);
            outside.letters += closed.letters;
            outside.blank &= closed.blank;
        }
        if *of != Enclosure::Cell && !closed.blank {
            units.push(Unit {
                range: closed.start..at + 1,
                id,
                letters: closed.letters,
            });
        }
    }
    units.sort_unstable_by_key(|unit| unit.range.start);
    units
}

// もう片方の列にもあるもののうち、ほかのものの中に入っていないもの
fn outermost_shared(units: &[Unit], others: &[Unit]) -> Vec<Unit> {
    let known: HashSet<u32> = others.iter().map(|unit| unit.id).collect();
    let mut end = 0;
    let mut shared = Vec::new();
    for unit in units.iter().filter(|unit| known.contains(&unit.id)) {
        if unit.range.start >= end {
            end = unit.range.end;
            shared.push(unit.clone());
        }
    }
    shared
}

// 前のかたまりごとの、語ごとの組で丸ごと組になった相手の、後の列での始まり。途中で切れているか、組がなければ None
fn kept_units(pairs: &[(usize, usize)], length: usize, units: &[Unit]) -> Vec<Option<usize>> {
    let mut partners = vec![None; length];
    for &(at, partner) in pairs {
        partners[at] = Some(partner);
    }
    let kept = units.iter().map(|unit| {
        let own = &partners[unit.range.clone()];
        let first = own.first().copied().flatten()?;
        let whole = (own.iter().enumerate()).all(|(step, partner)| *partner == Some(first + step));
        whole.then_some(first)
    });
    kept.collect()
}

// 空白のほかの文字がないか
fn is_blank_token(token: &Token) -> bool {
    matches!(token, Token::Text(text) if text.trim().is_empty()) || letters_of(token) == 0
}

// 描いた文字の数
fn letters_of(token: &Token) -> u64 {
    let count = |text: &str| text.chars().count() as u64;
    match token {
        Token::Text(text) => count(text),
        Token::Math { tex, .. } => count(tex),
        Token::Image { src, alt } => count(src) + count(alt),
        Token::Icon(alias) => count(alias),
        Token::Code { lines, .. } => lines.iter().map(|line| count(line)).sum(),
        Token::Break | Token::Open(_) | Token::Close(_) => 0,
    }
}

// 差分の中の、変わっていない文字の数
fn equal_letters(diff: &ContentDiff) -> usize {
    let count = |text: &str| text.chars().count();
    let of_line = |line: &CodeLine| match (&line.op, &line.text) {
        (CodeOp::Equal, Some(text)) => count(text),
        _ => (line.parts.iter().flatten())
            .filter(|part| part.op == Op::Equal)
            .map(|part| count(&part.text))
            .sum(),
    };
    let letters = diff.parts.iter().map(|part| match part {
        ContentPart::Text {
            op: Op::Equal,
            text,
        } => count(text),
        ContentPart::Math {
            op: Op::Equal, tex, ..
        } => count(tex),
        ContentPart::Image {
            op: Op::Equal,
            src,
            alt,
        } => count(src) + count(alt),
        ContentPart::Icon {
            op: Op::Equal,
            alias,
        } => count(alias),
        ContentPart::Code { lines, .. } => lines.iter().map(of_line).sum(),
        _ => 0,
    });
    letters.sum()
}

// 列を行に分ける。行の区切り (改行、かたまりの始まりと終わり、コード、独立した行の数式) は、前の行の終わりに含める
fn token_lines(tokens: &[Token]) -> Vec<Range<usize>> {
    let mut lines = Vec::new();
    let mut start = 0;
    for (at, token) in tokens.iter().enumerate() {
        let ends = match token {
            Token::Text(_) | Token::Image { .. } | Token::Icon(_) => false,
            Token::Math { block, .. } => *block,
            Token::Break | Token::Open(_) | Token::Close(_) | Token::Code { .. } => true,
        };
        if ends {
            lines.push(start..at + 1);
            start = at + 1;
        }
    }
    if start < tokens.len() {
        lines.push(start..tokens.len());
    }
    lines
}

// 表の行を、変わらない文字のある行どうしでそろえた組。変わらない文字の組が 2 つの行にまたがっている所だけを、行ごと、列ごとに
// 組み直す。そうすると変わらない文字が減る所は、そのままにする。組み直す所がなければ None
fn rows_lined_up(
    pairs: &[(usize, usize)],
    base: Column<'_>,
    next: Column<'_>,
    work: &mut Work,
) -> Option<Vec<(usize, usize)>> {
    let (base_rows, next_rows) = (rows_of(base.tokens), rows_of(next.tokens));
    if base_rows.is_empty() || next_rows.is_empty() {
        return None;
    }
    let mut out = Vec::new();
    let mut done = 0;
    for (base_part, next_part) in torn_rows(pairs, base, &base_rows, &next_rows) {
        let base_range = base_rows[base_part.start].start..base_rows[base_part.end - 1].end;
        let next_range = next_rows[next_part.start].start..next_rows[next_part.end - 1].end;
        let is_before =
            |pair: &(usize, usize)| pair.0 < base_range.start && pair.1 < next_range.start;
        let is_inside =
            |pair: &(usize, usize)| base_range.contains(&pair.0) && next_range.contains(&pair.1);
        let from = pairs.partition_point(is_before);
        let inside = pairs[from..]
            .iter()
            .take_while(|pair| is_inside(pair))
            .count();
        let old = &pairs[from..from + inside];
        // 行の外の文字との組があれば、行どうしの組み直しはできない
        let is_closed = (pairs.get(from + inside))
            .is_none_or(|pair| pair.0 >= base_range.end && pair.1 >= next_range.end);
        if !is_closed {
            continue;
        }
        let rows = (&base_rows[base_part], &next_rows[next_part]);
        let new = work.spare(u64::MAX, |work| row_by_row(old, base, next, rows, work));
        if let Some(new) =
            new.filter(|new| text_kept(new, base, next) >= text_kept(old, base, next))
        {
            out.extend_from_slice(&pairs[done..from]);
            out.extend(new);
            done = from + inside;
        }
    }
    if done == 0 {
        return None;
    }
    out.extend_from_slice(&pairs[done..]);
    Some(out)
}

// 組になった、空白のほかの文字の数
fn text_kept(pairs: &[(usize, usize)], base: Column<'_>, next: Column<'_>) -> Kept {
    let is_text = |pair: &&(usize, usize)| !is_blank_token(&base.tokens[pair.0]);
    letters_kept(pairs.iter().filter(is_text), base, next)
}

// セルが 2 つ以上ある表の行の、始まりから終わりまで。中に別の行が入っているものは除く
fn rows_of(tokens: &[Token]) -> Vec<Range<usize>> {
    let mut rows = Vec::new();
    // いちばん内側の開いている行の始まりと、その中のセルの数
    let mut open: Option<(usize, usize)> = None;
    for (at, token) in tokens.iter().enumerate() {
        match token {
            Token::Open(Enclosure::Row) => open = Some((at, 0)),
            Token::Open(Enclosure::Cell) => {
                open = open.map(|(start, cells)| (start, cells + 1));
            }
            Token::Close(Enclosure::Row) => {
                if let Some((start, _)) = open.take().filter(|(_, cells)| *cells > 1) {
                    rows.push(start..at + 1);
                }
            }
            _ => {}
        }
    }
    rows
}

// 変わらない文字の組が 2 つの行にまたがっている所の、前の行の範囲と後の行の範囲 (行の並びの中の添字)。
// 途切れずに並ぶ行のうち、変わらない文字がないか、またがっている行だけを含める
fn torn_rows(
    pairs: &[(usize, usize)],
    base: Column<'_>,
    base_rows: &[Range<usize>],
    next_rows: &[Range<usize>],
) -> Vec<(Range<usize>, Range<usize>)> {
    // 変わらない文字の組がある行どうし。前でも後でも、頭から順に並ぶ
    let mut shared: Vec<(usize, usize)> = Vec::new();
    // 始まりと終わりが組になっている行どうし
    let mut framed: HashSet<(usize, usize)> = HashSet::new();
    let mut opened = None;
    let (mut left, mut right) = (0, 0);
    for &(at, to) in pairs {
        while base_rows.get(left).is_some_and(|row| row.end <= at) {
            left += 1;
        }
        while next_rows.get(right).is_some_and(|row| row.end <= to) {
            right += 1;
        }
        let (Some(row), Some(other)) = (base_rows.get(left), next_rows.get(right)) else {
            break;
        };
        if at < row.start || to < other.start {
            continue;
        }
        if (at, to) == (row.start, other.start) {
            opened = Some((left, right));
        }
        if (at + 1, to + 1) == (row.end, other.end) && opened == Some((left, right)) {
            framed.insert((left, right));
        }
        if !is_blank_token(&base.tokens[at]) && shared.last() != Some(&(left, right)) {
            shared.push((left, right));
        }
    }
    // ほかの行とは文字の組がなく、始まりと終わりも組になっている行どうしか
    let is_whole = |at: usize| {
        let (left, right) = shared[at];
        let is_apart = |other: Option<&(usize, usize)>| {
            other.is_none_or(|other| other.0 != left && other.1 != right)
        };
        framed.contains(&shared[at])
            && is_apart(at.checked_sub(1).map(|before| &shared[before]))
            && is_apart(shared.get(at + 1))
    };
    let touches = |rows: &[Range<usize>], at: usize| rows[at - 1].end == rows[at].start;
    let mut torn: Vec<(Range<usize>, Range<usize>)> = Vec::new();
    // すぐ前のそろった行どうしの、次の行
    let mut free = (0, 0);
    let mut at = 0;
    while at < shared.len() {
        let (left, right) = shared[at];
        if is_whole(at) {
            free = (left + 1, right + 1);
            at += 1;
            continue;
        }
        let (mut base_part, mut next_part) = (left..left + 1, right..right + 1);
        while base_part.start > free.0 && touches(base_rows, base_part.start) {
            base_part.start -= 1;
        }
        while next_part.start > free.1 && touches(next_rows, next_part.start) {
            next_part.start -= 1;
        }
        // 続きの、またがっている行と、文字の組のない行
        loop {
            at += 1;
            let limit = match shared.get(at) {
                Some(&(left, right)) if is_whole(at) => (left, right),
                Some(&(left, right)) => (left + 1, right + 1),
                None => (base_rows.len(), next_rows.len()),
            };
            while base_part.end < limit.0 && touches(base_rows, base_part.end) {
                base_part.end += 1;
            }
            while next_part.end < limit.1 && touches(next_rows, next_part.end) {
                next_part.end += 1;
            }
            let goes_on = (base_part.end, next_part.end) == limit;
            if !goes_on || at >= shared.len() || is_whole(at) {
                break;
            }
        }
        free = (base_part.end, next_part.end);
        torn.push((base_part, next_part));
    }
    torn
}

// 変わらない文字の組 old のある行どうしから、文字の数がいちばん多く残る行の組み方を選び、行の中を列ごとに、
// 残りの行の間を語ごとに比べた組。計算の量が足りなければ None
fn row_by_row(
    old: &[(usize, usize)],
    base: Column<'_>,
    next: Column<'_>,
    (base_rows, next_rows): (&[Range<usize>], &[Range<usize>]),
    work: &mut Work,
) -> Option<Vec<(usize, usize)>> {
    struct Joined {
        rows: (usize, usize),
        pairs: Vec<(usize, usize)>,
        // ここまでの、いちばんよい組み方の文字の数と、その 1 つ前
        kept: (u64, u64),
        previous: Option<usize>,
    }
    let row_at = |rows: &[Range<usize>], at: usize| rows.partition_point(|row| row.end <= at);
    let mut joined: Vec<Joined> = Vec::new();
    // joined の、それぞれの所までで、いちばんよいもの
    let mut best: Vec<usize> = Vec::new();
    for &(at, to) in old {
        let rows = (row_at(base_rows, at), row_at(next_rows, to));
        if is_blank_token(&base.tokens[at]) || joined.last().is_some_and(|last| last.rows == rows) {
            continue;
        }
        let (row, other) = (base_rows[rows.0].clone(), next_rows[rows.1].clone());
        let pairs = cell_by_cell(base.part(row.clone()), next.part(other.clone()), work)?;
        let pairs: Vec<(usize, usize)> = (pairs.into_iter())
            .map(|(at, to)| (row.start + at, other.start + to))
            .collect();
        let own = text_kept(&pairs, base, next);
        // 行の並びは、どちらの側でも頭から順なので、前の行とも後の行とも重ならないものは、頭から続いている
        let free = joined.partition_point(|it| it.rows.0 < rows.0 && it.rows.1 < rows.1);
        let previous = free.checked_sub(1).map(|last| best[last]);
        let before = previous.map_or((0, 0), |at| joined[at].kept);
        joined.push(Joined {
            rows,
            pairs,
            kept: (before.0 + own.letters, before.1 + own.same),
            previous,
        });
        let last = joined.len() - 1;
        let is_better = |old: &&usize| joined[**old].kept >= joined[last].kept;
        let top = best.last().filter(is_better).copied().unwrap_or(last);
        best.push(top);
    }
    let mut chosen = Vec::new();
    let mut last = best.last().copied();
    while let Some(at) = last {
        chosen.push(at);
        last = joined[at].previous;
    }
    let mut pairs = Vec::new();
    let mut from = (base_rows[0].start, next_rows[0].start);
    let ends = (
        base_rows[base_rows.len() - 1].end,
        next_rows[next_rows.len() - 1].end,
    );
    let mut between =
        |from: (usize, usize), to: (usize, usize), pairs: &mut Vec<(usize, usize)>| {
            let (left, right) = (base.part(from.0..to.0), next.part(from.1..to.1));
            let inner = common_subsequence(left.ids, right.ids, work)?;
            pairs.extend((inner.into_iter()).map(|(at, to)| (from.0 + at, from.1 + to)));
            Some(())
        };
    for at in chosen.into_iter().rev() {
        let own = &joined[at];
        let (row, other) = (&base_rows[own.rows.0], &next_rows[own.rows.1]);
        between(from, (row.start, other.start), &mut pairs)?;
        pairs.extend_from_slice(&own.pairs);
        from = (row.end, other.end);
    }
    between(from, ends, &mut pairs)?;
    Some(pairs)
}

// 表の行どうしの、同じものどうしの組。セルの数が同じなら、列ごとに比べる
fn cell_by_cell(
    base: Column<'_>,
    next: Column<'_>,
    work: &mut Work,
) -> Option<Vec<(usize, usize)>> {
    // セルごとの、始まりから終わりまで
    let cells_of = |tokens: &[Token]| -> Vec<Range<usize>> {
        let is = |token: Token| {
            (tokens.iter().enumerate()).filter_map(move |(at, own)| (*own == token).then_some(at))
        };
        let starts = is(Token::Open(Enclosure::Cell));
        let ends = is(Token::Close(Enclosure::Cell));
        starts
            .zip(ends)
            .map(|(start, end)| start..end + 1)
            .collect()
    };
    let (base_cells, next_cells) = (cells_of(base.tokens), cells_of(next.tokens));
    // 行の始まりと終わりのほかは、セルだけか
    let is_plain = |tokens: &[Token], cells: &[Range<usize>]| {
        cells.iter().map(Range::len).sum::<usize>() + 2 == tokens.len()
    };
    if base_cells.len() != next_cells.len()
        || !is_plain(base.tokens, &base_cells)
        || !is_plain(next.tokens, &next_cells)
    {
        return common_subsequence(base.ids, next.ids, work);
    }
    let mut pairs = vec![(0, 0)];
    for (cell, other) in base_cells.into_iter().zip(next_cells) {
        let (left, right) = (base.part(cell.clone()), next.part(other.clone()));
        let inner = common_subsequence(left.ids, right.ids, work)?;
        pairs.extend((inner.into_iter()).map(|(at, to)| (cell.start + at, other.start + to)));
    }
    pairs.push((base.len() - 1, next.len() - 1));
    Some(pairs)
}

// 片側だけの続き (足しただけ、消えただけ) を、前後の同じものの分だけずらして、かたまりの始まりから終わりまでに合わせる。
// 表の行を 1 つ消したとき、前の行の途中から次の行の途中までが消えたことにしないため。
// 書き換えた行の隣に足した行 (消えた行) も、行をそろえたあとの間の行として、同じように合わせる
fn settled(
    mut pairs: Vec<(usize, usize)>,
    base: Column<'_>,
    next: Column<'_>,
) -> Vec<(usize, usize)> {
    let (base_depths, next_depths) = (depths_of(base.tokens), depths_of(next.tokens));
    for at in 0..=pairs.len() {
        let (base_from, next_from) = match at.checked_sub(1) {
            Some(before) => (pairs[before].0 + 1, pairs[before].1 + 1),
            None => (0, 0),
        };
        let (base_to, next_to) = pairs.get(at).copied().unwrap_or((base.len(), next.len()));
        let (mut gone, mut came) = (base_from..base_to, next_from..next_to);
        // ずらせる向き (前、後ろ)
        let mut free = (true, true);
        if !gone.is_empty() && !came.is_empty() {
            let is_text = |pair: Option<&(usize, usize)>| {
                pair.is_some_and(|pair| is_in_line(&next.tokens[pair.1]))
            };
            let (starts, ends) = (is_text(pairs[..at].last()), is_text(pairs.get(at)));
            let LinedUp { first, last } =
                LinedUp::of((base.tokens, &gone), (next.tokens, &came), starts, ends);
            free = (
                first == (gone.start, came.start),
                last == (gone.end, came.end),
            );
            (gone, came) = (first.0..last.0, first.1..last.1);
        }
        let in_next = gone.is_empty();
        let (tokens, depths, run) = if in_next {
            (next.tokens, &next_depths, came)
        } else if came.is_empty() {
            (base.tokens, &base_depths, gone)
        } else {
            continue;
        };
        let length = run.len();
        let shift = shift_to_whole(tokens, depths, run, free);
        // 続きのある側の添字だけを、続きの長さの分ずらす。ずらせるのは、続いた組がすぐ隣にある間だけ
        let count = shift.unsigned_abs() as usize;
        let moving = if shift < 0 {
            at.checked_sub(count).map(|from| from..at)
        } else {
            (at + count <= pairs.len()).then_some(at..at + count)
        };
        let Some(moving) = moving.filter(|range| is_run(&pairs[range.clone()])) else {
            continue;
        };
        let longer = -shift.signum() * length as i64;
        let moved: Vec<(usize, usize)> = (pairs[moving.clone()].iter())
            .map(|&(left, right)| {
                let by_longer = |at: usize| (at as i64 + longer) as usize;
                if in_next {
                    (left, by_longer(right))
                } else {
                    (by_longer(left), right)
                }
            })
            .collect();
        // リンク先や飾りの同じものどうしの組は、ずらして崩さない
        let kept = |pairs: &[(usize, usize)]| letters_kept(pairs, base, next).same;
        if kept(&moved) >= kept(&pairs[moving.clone()]) {
            pairs[moving].copy_from_slice(&moved);
        }
    }
    pairs
}

// 前も後も途切れずに続く組か
fn is_run(pairs: &[(usize, usize)]) -> bool {
    pairs
        .windows(2)
        .all(|two| two[0].0 + 1 == two[1].0 && two[0].1 + 1 == two[1].1)
}

// 欄 i は、列の i 個目の手前での、開いているかたまりの数
fn depths_of(tokens: &[Token]) -> Vec<i64> {
    let mut depth = 0;
    let mut depths = vec![0];
    for token in tokens {
        match token {
            Token::Open(_) => depth += 1,
            Token::Close(_) => depth -= 1,
            _ => {}
        }
        depths.push(depth);
    }
    depths
}

// 続き run を、中のどのかたまりも途中で切れない所までずらす数 (負なら前へ)。free は、前と後ろのそれぞれへずらせるか。
// ずらせないか、その必要がなければ 0
fn shift_to_whole(tokens: &[Token], depths: &[i64], run: Range<usize>, free: (bool, bool)) -> i64 {
    let (start, end) = (run.start, run.end);
    if depths[start] != depths[end] {
        return 0;
    }
    let Some(lowest) = depths[start..end].iter().min().copied() else {
        return 0;
    };
    if depths[start] == lowest {
        return 0;
    }
    let length = end - start;
    let backward = (1..length.min(start + 1))
        .take_while(|&count| tokens[start - count] == tokens[end - count])
        .find(|&count| depths[start - count] == lowest);
    let forward = (1..length.min(tokens.len() - end + 1))
        .take_while(|&count| tokens[start + count - 1] == tokens[end + count - 1])
        .find(|&count| depths[start + count] == lowest);
    let backward = backward.filter(|_| free.0);
    let forward = forward.filter(|_| free.1);
    match (backward, forward) {
        (Some(count), _) => -(count as i64),
        (None, Some(count)) => count as i64,
        (None, None) => 0,
    }
}

// 同じ所で消えたコードと足したコードを組にして、行の単位で比べられるようにする。
// どちらも 1 つなら似ていなくても組にし、いくつもあれば似ているものを順を保って組にする
fn pair_changed_code(
    pairs: &mut Vec<(usize, usize)>,
    base: &[Token],
    next: &[Token],
    work: &mut Work,
) {
    let blocks_in = |tokens: &[Token], range: Range<usize>| -> Vec<usize> {
        range
            .filter(|&at| matches!(tokens[at], Token::Code { .. }))
            .collect()
    };
    let mut found = Vec::new();
    let (mut base_from, mut next_from) = (0, 0);
    for (left, right) in pairs.iter().copied().chain([(base.len(), next.len())]) {
        let (gone, came) = (
            blocks_in(base, base_from..left),
            blocks_in(next, next_from..right),
        );
        (base_from, next_from) = (left + 1, right + 1);
        if gone.is_empty() || came.is_empty() {
            continue;
        }
        if let ([only_gone], [only_came]) = (gone.as_slice(), came.as_slice()) {
            found.push((*only_gone, *only_came));
            continue;
        }
        let text = |tokens: &[Token], at: &usize| plain_text(&tokens[*at..=*at]);
        let gone_texts: Vec<String> = gone.iter().map(|at| text(base, at)).collect();
        let came_texts: Vec<String> = came.iter().map(|at| text(next, at)).collect();
        found.extend(
            similar_pairs(&gone_texts, &came_texts, work)
                .into_iter()
                .map(|(left, right)| (gone[left], came[right])),
        );
    }
    pairs.extend(found);
    pairs.sort_unstable();
}

// 似ているもの (度合いが SIMILAR_LINE 以上) を、順を保って組にする。度合いの合計がいちばん大きい組み方をとる
fn similar_pairs<'t, T: AsRef<str>>(
    base: &'t [T],
    next: &'t [T],
    work: &mut Work,
) -> Vec<(usize, usize)> {
    if base.is_empty() || next.is_empty() {
        return Vec::new();
    }
    let held = work.held();
    let pairs = similar_pairs_within(base, next, work).unwrap_or_default();
    work.release(work.held() - held);
    pairs
}

// 計算の量かメモリが足りなければ None (全部が消えた行と足した行になる)
fn similar_pairs_within<'t, T: AsRef<str>>(
    base: &'t [T],
    next: &'t [T],
    work: &mut Work,
) -> Option<Vec<(usize, usize)>> {
    let mut words = Vocabulary::new();
    let mut phrases = |texts: &'t [T]| -> Option<Vec<Phrase>> {
        (texts.iter())
            .map(|text| words.phrase(text.as_ref(), work))
            .collect()
    };
    let (base, next) = (phrases(base)?, phrases(next)?);
    let mut scorer = Scorer::new(&base, &next, &words, work)?;
    let weight = |left: usize, right: usize, work: &mut Work| {
        let (left, right) = (&base[left], &next[right]);
        // 長さだけで、似ていないと必ず言えるもの
        if degree(left.len().min(right.len()), left.len() + right.len()) < SIMILAR_LINE {
            return Some(None);
        }
        let similar = scorer.similarity(left, right, &words, work)?;
        Some((similar >= SIMILAR_LINE).then_some(similar))
    };
    Table::new(base.len(), next.len()).heaviest_pairs(SIMILAR_COST, work, weight)
}

// コードの行の差分。消えた続きと足した続きが隣り合えば、似ている行どうしを組にして、その中を語で比べる
fn code_line_diff(base: &[String], next: &[String], work: &mut Work) -> Vec<CodeLine> {
    let (base_ids, next_ids) = ids_of(base, next);
    let pairs = common_subsequence(&base_ids, &next_ids, work).unwrap_or_default();
    let mut lines = Vec::new();
    let (mut base_from, mut next_from) = (0, 0);
    for (left, right) in pairs.into_iter().chain([(base.len(), next.len())]) {
        let (gone, came) = (&base[base_from..left], &next[next_from..right]);
        let similar = similar_pairs(gone, came, work);
        for step in steps(&similar, gone.len(), came.len()) {
            match step {
                Step::Pair(left, right) => lines.push(CodeLine {
                    op: CodeOp::Change,
                    text: None,
                    parts: Some(word_diff(&gone[left], &came[right], work)),
                }),
                Step::Delete(range) => {
                    lines.extend(gone[range].iter().map(|text| whole_line(Op::Delete, text)));
                }
                Step::Insert(range) => {
                    lines.extend(came[range].iter().map(|text| whole_line(Op::Insert, text)));
                }
            }
        }
        if let Some(text) = base.get(left) {
            lines.push(whole_line(Op::Equal, text));
        }
        (base_from, next_from) = (left + 1, right + 1);
    }
    lines
}

fn whole_line(op: Op, text: &str) -> CodeLine {
    CodeLine {
        op: op.into(),
        text: Some(text.to_string()),
        parts: None,
    }
}

// 1 行の中を語で比べる
fn word_diff(base: &str, next: &str, work: &mut Work) -> Vec<LineDiff> {
    let (base, next) = (split_words(base), split_words(next));
    let (base_ids, next_ids) = ids_of(&base, &next);
    let pairs = common_subsequence(&base_ids, &next_ids, work).unwrap_or_default();
    let mut parts: Vec<LineDiff> = Vec::new();
    for step in steps(&pairs, base.len(), next.len()) {
        let (op, text) = match step {
            Step::Pair(_, right) => (Op::Equal, next[right].to_string()),
            Step::Delete(range) => (Op::Delete, base[range].concat()),
            Step::Insert(range) => (Op::Insert, next[range].concat()),
        };
        match parts.last_mut() {
            Some(last) if last.op == op => last.text.push_str(&text),
            _ => parts.push(LineDiff { op, text }),
        }
    }
    parts
}

// 差分の並び。続いた同じ op の文字を 1 つにまとめながら足す
#[derive(Default)]
struct Parts {
    parts: Vec<ContentPart>,
}

impl Parts {
    fn tokens(&mut self, op: Op, tokens: &[Token]) {
        for token in tokens {
            self.token(op, token);
        }
    }

    fn token(&mut self, op: Op, token: &Token) {
        let part = match token {
            Token::Text(word) => {
                if let Some(ContentPart::Text { op: last, text }) = self.parts.last_mut()
                    && *last == op
                {
                    text.push_str(word);
                    return;
                }
                ContentPart::Text {
                    op,
                    text: word.clone(),
                }
            }
            Token::Break => ContentPart::Break { op },
            Token::Open(of) => ContentPart::Open { op, of: *of },
            Token::Close(of) => ContentPart::Close { op, of: *of },
            Token::Math { tex, block } => ContentPart::Math {
                op,
                tex: tex.clone(),
                block: *block,
            },
            Token::Image { src, alt } => ContentPart::Image {
                op,
                src: src.clone(),
                alt: alt.clone(),
            },
            Token::Icon(alias) => ContentPart::Icon {
                op,
                alias: alias.clone(),
            },
            Token::Code { language, lines } => {
                let lines = lines.iter().map(|text| whole_line(op, text)).collect();
                self.code(op.into(), language.clone(), language.clone(), lines);
                return;
            }
        };
        self.parts.push(part);
    }

    // 片方にしかないコードの言語は、その側だけに入れる
    fn code(
        &mut self,
        op: CodeOp,
        base_language: Option<String>,
        language: Option<String>,
        lines: Vec<CodeLine>,
    ) {
        self.parts.push(ContentPart::Code {
            op,
            base_language: base_language.filter(|_| op != CodeOp::Insert),
            language: language.filter(|_| op != CodeOp::Delete),
            lines,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff::types::{CodeLine, CodeOp, ContentPart, Op};
    use crate::parse::parse_document;

    const PLENTY: u64 = 1 << 32;

    fn diff(base: &str, next: &str) -> ContentDiff {
        content_diff(
            &Content::of(base),
            &Content::of(next),
            &mut Work::new(PLENTY),
        )
    }

    fn mark(op: Op, text: &str) -> String {
        match op {
            Op::Equal => text.to_string(),
            Op::Insert => format!("{{+{text}+}}"),
            Op::Delete => format!("[-{text}-]"),
        }
    }

    fn enclosure(of: Enclosure) -> &'static str {
        match of {
            Enclosure::Block => "block",
            Enclosure::Item => "item",
            Enclosure::Row => "row",
            Enclosure::Cell => "cell",
        }
    }

    // 1 行の文字にしたもの。足した所は {+ +}、消えた所は [- -]、かたまりは <item> と </item>、改行は /
    fn show(diff: &ContentDiff) -> String {
        diff.parts
            .iter()
            .map(|part| match part {
                ContentPart::Text { op, text } => mark(*op, text),
                ContentPart::Break { op } => mark(*op, "/"),
                ContentPart::Open { op, of } => mark(*op, &format!("<{}>", enclosure(*of))),
                ContentPart::Close { op, of } => mark(*op, &format!("</{}>", enclosure(*of))),
                ContentPart::Math { op, tex, block } => mark(
                    *op,
                    &if *block {
                        format!("$${tex}$$")
                    } else {
                        format!("${tex}$")
                    },
                ),
                ContentPart::Image { op, src, alt } => mark(*op, &format!("![{alt}]({src})")),
                ContentPart::Icon { op, alias } => mark(*op, &format!(":{alias}:")),
                ContentPart::Code {
                    op,
                    base_language,
                    language,
                    lines,
                } => {
                    let rows: Vec<String> = lines.iter().map(show_line).collect();
                    let head = match (base_language, language) {
                        (base, next) if base == next => next.clone().unwrap_or_default(),
                        // 片方にしかないコードの言語は、その側だけにある
                        (None, Some(only)) if *op == CodeOp::Insert => only.clone(),
                        (Some(only), None) if *op == CodeOp::Delete => only.clone(),
                        (base, next) => format!(
                            "{}->{}",
                            base.as_deref().unwrap_or("?"),
                            next.as_deref().unwrap_or("?")
                        ),
                    };
                    format!("{op:?}({head}|{})", rows.join("|"))
                }
            })
            .collect()
    }

    fn show_line(line: &CodeLine) -> String {
        let plain = line.text.as_deref().unwrap_or_default();
        match line.op {
            CodeOp::Equal => plain.to_string(),
            CodeOp::Insert => mark(Op::Insert, plain),
            CodeOp::Delete => mark(Op::Delete, plain),
            CodeOp::Change => line
                .parts
                .iter()
                .flatten()
                .map(|part| mark(part.op, &part.text))
                .collect(),
        }
    }

    fn compare(base: &str, next: &str) -> String {
        show(&diff(base, next))
    }

    // 続いた文字を 1 つにまとめた列
    fn merged(tokens: impl IntoIterator<Item = Token>) -> Vec<Token> {
        let mut out: Vec<Token> = Vec::new();
        for token in tokens {
            match (out.last_mut(), token) {
                (Some(Token::Text(last)), Token::Text(text)) => last.push_str(&text),
                (_, token) => out.push(token),
            }
        }
        out
    }

    // 差分のうち、片方のドキュメントの分だけを読んだ列 (skip はもう片方だけにある op)
    fn side(diff: &ContentDiff, skip: Op) -> Vec<Token> {
        let tokens = diff.parts.iter().filter_map(|part| match part {
            ContentPart::Text { op, text } => (*op != skip).then(|| Token::Text(text.clone())),
            ContentPart::Break { op } => (*op != skip).then_some(Token::Break),
            ContentPart::Open { op, of } => (*op != skip).then_some(Token::Open(*of)),
            ContentPart::Close { op, of } => (*op != skip).then_some(Token::Close(*of)),
            ContentPart::Math { op, tex, block } => (*op != skip).then(|| Token::Math {
                tex: tex.clone(),
                block: *block,
            }),
            ContentPart::Image { op, src, alt } => (*op != skip).then(|| Token::Image {
                src: src.clone(),
                alt: alt.clone(),
            }),
            ContentPart::Icon { op, alias } => (*op != skip).then(|| Token::Icon(alias.clone())),
            ContentPart::Code {
                op,
                base_language,
                language,
                lines,
            } => (*op != CodeOp::from(skip)).then(|| Token::Code {
                language: if skip == Op::Insert {
                    base_language.clone()
                } else {
                    language.clone()
                },
                lines: lines
                    .iter()
                    .filter(|line| line.op != CodeOp::from(skip))
                    .map(|line| match (&line.text, &line.parts) {
                        (Some(text), _) => text.clone(),
                        (None, parts) => parts
                            .iter()
                            .flatten()
                            .filter(|part| part.op != skip)
                            .map(|part| part.text.as_str())
                            .collect(),
                    })
                    .collect(),
            }),
        });
        merged(tokens)
    }

    fn assert_balanced(tokens: &[Token], context: &str) {
        let mut open = Vec::new();
        for token in tokens {
            match token {
                Token::Open(of) => open.push(*of),
                Token::Close(of) => assert_eq!(open.pop(), Some(*of), "{context}"),
                _ => {}
            }
        }
        assert!(open.is_empty(), "{context}");
    }

    // 守る関係: 前と後のどちらも元の列に戻り、始まりと終わりの対が崩れない
    fn assert_faithful(base: &str, next: &str) {
        let context = format!("{base:?}\n{next:?}");
        let diff = diff(base, next);
        let (before, after) = (side(&diff, Op::Insert), side(&diff, Op::Delete));
        assert_eq!(before, merged(tokens_of(base)), "前 {context}");
        assert_eq!(after, merged(tokens_of(next)), "後 {context}");
        assert_balanced(&before, &context);
        assert_balanced(&after, &context);
        for two in diff.parts.windows(2) {
            if let [
                ContentPart::Text { op: left, .. },
                ContentPart::Text { op: right, .. },
            ] = two
            {
                assert_ne!(left, right, "続いた同じ op の文字は 1 つ {context}");
            }
        }
    }

    #[test]
    fn text_is_compared_by_word() {
        assert_eq!(
            compare("テストする", "スマホでテストする"),
            "{+スマホで+}テストする"
        );
        assert_eq!(
            compare("Fix the login", "Fix the signup"),
            "Fix the [-login-]{+signup+}"
        );
        assert_eq!(compare("API を直す", "API v2 を直す"), "API {+v2 +}を直す");
        assert_eq!(compare("👍🏽 OK", "👍 OK"), "[-👍🏽-]{+👍+} OK");
        assert_eq!(compare("🇯🇵", "🇫🇷"), "[-🇯🇵-]{+🇫🇷+}");
        assert_eq!(compare("か\u{3099}く", "かく"), "[-か\u{3099}-]{+か+}く");
        assert_eq!(compare("同じ", "同じ"), "同じ");
        assert_eq!(compare("", "a"), "{+a+}");
        assert_eq!(compare("", ""), "");
    }

    #[test]
    fn blanks_that_are_not_drawn_are_not_compared() {
        assert_eq!(tokens_of("a  b\n c "), tokens_of("a b c"));
        assert_eq!(tokens_of("a<br>\nb"), tokens_of("a<br>b"));
        assert_eq!(
            tokens_of("<p>a</p>\n<p>b</p>\n"),
            tokens_of("<p>a</p><p>b</p>")
        );
        // 文字として描く空白 (改行しない空白、全角の空白) は残る
        assert_ne!(tokens_of("a\u{a0}b"), tokens_of("a b"));
        assert_ne!(tokens_of("a\u{3000}b"), tokens_of("ab"));
    }

    #[test]
    fn markup_inside_a_line_does_not_split_the_text() {
        assert_eq!(compare("<strong>a</strong> b", "<em>a</em> b"), "a b");
        assert_eq!(
            compare(
                "<kbd>K</kbd> &amp; <code>a &lt; b</code>",
                "<kbd>J</kbd> &amp; <code>a &lt; b</code>"
            ),
            "[-K-]{+J+} & a < b"
        );
        assert_eq!(compare("a<br>\nb", "a b"), "a[-/-]{+ +}b");
        // 描かれない中身は読まない
        assert_eq!(tokens_of("a<!-- b --><style>c</style>"), tokens_of("a"));
    }

    #[test]
    fn markup_inside_a_word_does_not_split_the_word() {
        for marked in [
            "he<strong>ll</strong>o",
            "<em>h</em>ello",
            "<strong>he</strong><em>llo</em>",
            "hel<!-- x -->lo",
            "h&#101;llo",
        ] {
            assert_eq!(tokens_of(marked), tokens_of("hello"), "{marked}");
        }
        assert_eq!(
            tokens_of("か<b>\u{3099}</b>く"),
            tokens_of("か\u{3099}く"),
            "重ねて描く字"
        );
        // 続いた空白は、飾りをまたいでも 1 つ
        assert_eq!(tokens_of("a <b> b</b>"), tokens_of("a b"));
        assert_eq!(
            compare("he<strong>ll</strong>o a", "he<strong>lp</strong> a"),
            "[-hello-]{+help+} a"
        );
        // 間に画像や改行があれば、別の語
        assert_eq!(tokens_of("a<br>b").len(), 3);
        assert_eq!(tokens_of("a<img src=\"x\">b").len(), 3);
    }

    // 終了タグを省いた HTML と、省かずに書いた HTML
    #[test]
    fn omitted_end_tags_are_read_as_browsers_do() {
        for (omitted, written) in [
            ("<ul><li>a<li>b</ul>", "<ul><li>a</li><li>b</li></ul>"),
            (
                "<ul><li>a<ul><li>b<li>c</ul><li>d</ul>",
                "<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>",
            ),
            (
                "<ul><li><b>a<li>b</ul>",
                "<ul><li><b>a</b></li><li>b</li></ul>",
            ),
            (
                "<ul><li><p>a<li><div>b</div></ul>c",
                "<ul><li><p>a</p></li><li><div>b</div></li></ul>c",
            ),
            ("<p>a<p>b", "<p>a</p><p>b</p>"),
            ("<p>a<ul><li>b</ul>", "<p>a</p><ul><li>b</li></ul>"),
            ("<p>a<hr>b", "<p>a</p><hr>b"),
            ("<p>a<pre>b</pre>", "<p>a</p><pre>b</pre>"),
            ("<div><p>a</div>b", "<div><p>a</p></div>b"),
            ("<p><span>a<p>b", "<p><span>a</span></p><p>b</p>"),
            (
                "<dl><dt>a<dd>b<dt>c<dd>d</dl>",
                "<dl><dt>a</dt><dd>b</dd><dt>c</dt><dd>d</dd></dl>",
            ),
            (
                "<table><caption>t<tr><th>a<td>b<tr><td>c</table>",
                "<table><caption>t</caption><tr><th>a</th><td>b</td></tr><tr><td>c</td></tr></table>",
            ),
            (
                "<table><thead><tr><th>a<tbody><tr><td><p>b<tr><td>c</table>d",
                "<table><thead><tr><th>a</th></tr></thead><tbody><tr><td><p>b</p></td></tr>\
                 <tr><td>c</td></tr></tbody></table>d",
            ),
            // 中の表は、外の表の行を閉じない
            (
                "<table><tr><td>a<table><tr><td>b</table><td>c</table>",
                "<table><tr><td>a<table><tr><td>b</td></tr></table></td><td>c</td></tr></table>",
            ),
            // 項目の中のリストの </li> は、外の項目を閉じない
            (
                "<ul><li>a<ul></li><li>b</ul>c</ul>",
                "<ul><li>a<ul><li>b</li></ul>c</li></ul>",
            ),
            // 行の中の飾りの終わりは、その中で始まったかたまりを閉じない
            (
                "<b>x<ul><li>a</b>b<li>c</ul>",
                "x<ul><li>ab</li><li>c</li></ul>",
            ),
            ("<h2>a<h3>b</h3>", "<h2>a</h2><h3>b</h3>"),
            ("<h2>a</h3>b", "<h2>a</h2>b"),
            // 外側の要素が終わると、中で開いたままの要素も終わる
            (
                "<dialog open><p>one</dialog>two",
                "<dialog open><p>one</p></dialog>two",
            ),
            (
                "<details><summary><p>a</summary><p>b</details>c",
                "<details><summary><p>a</p></summary><p>b</p></details>c",
            ),
            (
                "<fieldset><legend><b>a</legend>b</fieldset>",
                "<fieldset><legend>a</legend>b</fieldset>",
            ),
            // 知らない要素の終わりは、その中で始まったかたまりを閉じない
            ("<x-y><p>one</x-y>two", "<p>onetwo</p>"),
            // HTML の要素の `/>` は、終わりではない
            ("<div/>a</div>b", "<div>a</div>b"),
            ("<div title=x/>a</div>b", "<div>a</div>b"),
            ("<svg><path/></svg>b", "<svg><path></path></svg>b"),
        ] {
            assert_eq!(tokens_of(omitted), tokens_of(written), "{omitted}");
        }
        assert_eq!(
            compare("<ul><li>First<li>Old</ul>", "<ul><li>First<li>New</ul>"),
            "<item>First</item><item>[-Old-]{+New+}</item>"
        );
    }

    // かたまりとして描く要素は、すぐ後ろの文字とつながらない
    #[test]
    fn block_elements_stand_apart_from_the_text_around_them() {
        for name in [
            "address",
            "article",
            "aside",
            "blockquote",
            "center",
            "details",
            "dialog",
            "div",
            "fieldset",
            "figcaption",
            "figure",
            "footer",
            "form",
            "h1",
            "header",
            "hgroup",
            "legend",
            "main",
            "nav",
            "p",
            "search",
            "section",
            "summary",
            "xmp",
        ] {
            let tokens = tokens_of(&format!("a<{name}>b</{name}>c"));
            let block = [
                Token::Open(Enclosure::Block),
                Token::Close(Enclosure::Block),
            ];
            assert_eq!((&tokens[1], &tokens[3]), (&block[0], &block[1]), "{name}");
        }
        for name in ["dir", "menu", "ol", "ul"] {
            let tokens = tokens_of(&format!("a <{name}> <li>b</li> </{name}> c"));
            assert_eq!(tokens.len(), 5, "{name}: {tokens:?}");
        }
    }

    // 中身をタグとして読まない要素の中は、タグに見えるものも空白も文字
    #[test]
    fn raw_text_is_read_as_written() {
        assert_eq!(
            compare("<textarea>a  b</textarea>", "<textarea>a b</textarea>"),
            "a[-  -]{+ +}b"
        );
        assert_eq!(
            compare(
                "<textarea><b>Old</b></textarea>",
                "<textarea><b>New</b></textarea>"
            ),
            "<b>[-Old-]{+New+}</b>"
        );
        assert_eq!(
            tokens_of("<TEXTAREA>\n a&lt;\n  b</textareas></Textarea >c"),
            [
                Token::Text(" ".to_string()),
                Token::Text("a".to_string()),
                Token::Text("<".to_string()),
                Token::Break,
                Token::Text("  ".to_string()),
                Token::Text("b".to_string()),
                Token::Text("<".to_string()),
                Token::Text("/".to_string()),
                Token::Text("textareas".to_string()),
                Token::Text(">".to_string()),
                Token::Text("c".to_string()),
            ]
        );
        // 文字参照を読むのは textarea と title だけ
        for (name, text) in [
            ("title", "<"),
            ("xmp", "&lt;"),
            ("iframe", "&lt;"),
            ("noembed", "&lt;"),
            ("noframes", "&lt;"),
        ] {
            let read = plain_text(&tokens_of(&format!("<{name}><i>&lt;</i></{name}>")));
            assert_eq!(read, format!("<i>{text}</i>"), "{name}");
        }
        assert_eq!(
            plain_text(&tokens_of("<plaintext>a</plaintext><b>&lt;")),
            "a</plaintext><b>&lt;"
        );
        // 描かない要素の中は列に入らない
        for name in ["script", "style"] {
            let html = format!("a<{name}>x</{name}s><p>y</{name}>b");
            assert_eq!(tokens_of(&html), tokens_of("ab"), "{name}");
        }
    }

    // 字句の切れ目は、今の解析と同じ
    #[test]
    fn odd_markup_ends_where_the_parser_ends_it() {
        assert_eq!(tokens_of("<!-->a<!-- b -->"), tokens_of("a"));
        assert_eq!(tokens_of("<!--->a<!-- b --!>c"), tokens_of("ac"));
        assert_eq!(tokens_of("<p title=it's>a</p>'b"), tokens_of("<p>a</p>'b"));
        assert_eq!(tokens_of("<p title='>'>a</p>"), tokens_of("<p>a</p>"));
        assert_eq!(tokens_of("a<b title='x"), tokens_of("a"));
        assert_eq!(tokens_of("a</"), tokens_of("a&lt;/"));
        assert_eq!(
            tokens_of("<img alt=a/b src=c.png/ ALT=d>"),
            [Token::Image {
                src: "c.png/".to_string(),
                alt: "a/b".to_string()
            }]
        );
    }

    #[test]
    fn math_images_and_logos_are_one_word_each() {
        let math = |tex: &str| format!("式 <span class=\"mdag-math\">{tex}</span> 終");
        assert_eq!(
            compare(&math("x^2"), &math("x^3")),
            "式 [-$x^2$-]{+$x^3$+} 終"
        );
        assert_eq!(
            compare("<div class=\"mdag-math-block\">a &lt; b</div>", ""),
            "[-$$a < b$$-]"
        );
        assert_eq!(
            compare(
                "<img src=\"a.png\" alt=\"図\">",
                "<img src=\"b.png\" alt=\"図\">"
            ),
            "[-![図](a.png)-]{+![図](b.png)+}"
        );
        assert_eq!(
            tokens_of("<IMG alt='1 &gt; 0' src=a.png>"),
            [Token::Image {
                src: "a.png".to_string(),
                alt: "1 > 0".to_string()
            }]
        );
        let logo = |alias: &str| {
            format!("<span class=\"mdag-icon\" data-icon=\"{alias}\">:{alias}:</span> x")
        };
        assert_eq!(compare(&logo("gh"), &logo("aws")), "[-:gh:-]{+:aws:+} x");
    }

    #[test]
    fn code_is_compared_by_line_and_then_inside_similar_lines() {
        let code = |language: &str, text: &str| {
            format!("<pre><code class=\"language-{language}\">{text}</code></pre>")
        };
        assert_eq!(
            compare(&code("js", "a\nb\nc\n"), &code("js", "a\nx = 1\nb\nc\n")),
            "Change(js|a|{+x = 1+}|b|c)"
        );
        assert_eq!(
            compare(
                &code("js", "let a = 1;\nb\n"),
                &code("js", "let a = 2;\nb\n")
            ),
            "Change(js|let a = [-1-]{+2+};|b)"
        );
        // 似ていない行は、行ごと消えて足した
        assert_eq!(
            compare(&code("js", "let a = 1;\nb\n"), &code("js", "return\nb\n")),
            "Change(js|[-let a = 1;-]|{+return+}|b)"
        );
        // 言語だけの変化は、行が全部同じ
        assert_eq!(
            compare(&code("js", "a &lt; b\n"), &code("ts", "a &lt; b\n")),
            "Change(js->ts|a < b)"
        );
        assert_eq!(
            compare("<pre><code>a\n</code></pre>", &code("sh", "a\n")),
            "Change(?->sh|a)"
        );
        assert_eq!(
            compare(&code("js", "a\n"), &code("js", "a\n")),
            "Equal(js|a)"
        );
        assert_eq!(
            compare("", &code("js", "a\n\nb\n")),
            "Insert(js|{+a+}|{++}|{+b+})"
        );
        assert_eq!(
            compare(&code("js", ""), &code("js", "a\n")),
            "Change(js|{+a+})"
        );
        // 字下げのコードの空白は比べる
        assert_eq!(
            compare(&code("js", "a  b\n"), &code("js", "a b\n")),
            "Change(js|a[-  -]{+ +}b)"
        );
    }

    #[test]
    fn a_new_code_block_does_not_take_the_place_of_a_changed_one() {
        let code = |text: &str| format!("<pre><code>{text}</code></pre>");
        let base = code("one\ntwo\nthree\n");
        let next = format!("{}{}", code("new\n"), code("one\ntwo\nfour\n"));
        assert_eq!(
            compare(&base, &next),
            "Insert(|{+new+})Change(|one|two|[-three-]|{+four+})"
        );
    }

    #[test]
    fn a_removed_row_or_cell_is_enclosed() {
        let row = |cells: &[&str]| {
            let cells: String = cells
                .iter()
                .map(|cell| format!("\n<td>{cell}</td>"))
                .collect();
            format!("<tr>{cells}\n</tr>\n")
        };
        let table =
            |rows: &[String]| format!("<table>\n<tbody>\n{}</tbody>\n</table>", rows.concat());
        let base = table(&[row(&["a", "1"]), row(&["b", "2"]), row(&["c", "3"])]);
        assert_eq!(
            compare(&base, &table(&[row(&["a", "1"]), row(&["c", "3"])])),
            "<row><cell>a</cell><cell>1</cell></row>\
             [-<row>-][-<cell>-][-b-][-</cell>-][-<cell>-][-2-][-</cell>-][-</row>-]\
             <row><cell>c</cell><cell>3</cell></row>"
        );
        assert_eq!(
            compare(
                &table(&[row(&["a", "b", "c"])]),
                &table(&[row(&["a", "c"])])
            ),
            "<row><cell>a</cell>[-<cell>-][-b-][-</cell>-]<cell>c</cell></row>"
        );
        assert_eq!(
            compare(
                &table(&[row(&["a", "c"])]),
                &table(&[row(&["a", "b", "c"])])
            ),
            "<row><cell>a</cell>{+<cell>+}{+b+}{+</cell>+}<cell>c</cell></row>"
        );
    }

    // 語ごとに比べただけの差分
    fn diff_by_word(base: &str, next: &str) -> ContentDiff {
        let (base, next) = (Content::of(base), Content::of(next));
        let ids = ids_of(&base.tokens, &next.tokens);
        let (base, next) = (Column::of(&base, &ids.0), Column::of(&next, &ids.1));
        let mut work = Work::new(PLENTY);
        let pairs = token_pairs(base, next, &mut work, &mut false);
        paired_diff(
            settled(pairs, base, next),
            base.tokens,
            next.tokens,
            &mut work,
        )
    }

    // 種を固定した乱数
    fn numbers(seed: u64) -> impl FnMut(usize) -> usize {
        let mut state = seed;
        move |limit| {
            state = (state.wrapping_mul(6_364_136_223_846_793_005))
                .wrapping_add(1_442_695_040_888_963_407);
            (state >> 33) as usize % limit
        }
    }

    // 中に並べるもの (行・項目・段落) の書き方ごとの、全体の書き方
    fn listed(kind: usize, texts: &[String]) -> String {
        let each = |open: &str, close: &str| -> String {
            texts
                .iter()
                .map(|text| format!("{open}{text}{close}\n"))
                .collect()
        };
        match kind {
            0 => {
                let rows = texts.iter().map(|text| {
                    let cells = text.split(' ').map(|cell| format!("<td>{cell}</td>"));
                    format!("<tr>{}</tr>\n", cells.collect::<String>())
                });
                format!("<table><tbody>{}</tbody></table>", rows.collect::<String>())
            }
            1 => format!("<ul>{}</ul>", each("<li>", "</li>")),
            2 => each("<p>", "</p>"),
            // 項目の中の段落と項目
            _ => format!(
                "<ol>{}</ol>",
                each("<li><p>", "</p><ul><li>細部</li></ul></li>")
            ),
        }
    }

    #[test]
    fn a_moved_row_item_or_paragraph_moves_as_a_whole() {
        let of = |kind, texts: [&str; 3]| listed(kind, &texts.map(str::to_string));
        let expected = [
            "{+<row>+}{+<cell>+}{+c+}{+</cell>+}{+<cell>+}{+3+}{+</cell>+}{+</row>+}\
             <row><cell>a</cell><cell>1</cell></row><row><cell>b</cell><cell>2</cell></row>\
             [-<row>-][-<cell>-][-c-][-</cell>-][-<cell>-][-3-][-</cell>-][-</row>-]",
            "{+<item>+}{+c 3+}{+</item>+}<item>a 1</item><item>b 2</item>\
             [-<item>-][-c 3-][-</item>-]",
            "{+<block>+}{+c 3+}{+</block>+}<block>a 1</block><block>b 2</block>\
             [-<block>-][-c 3-][-</block>-]",
        ];
        for (kind, expected) in expected.into_iter().enumerate() {
            let (base, next) = (
                of(kind, ["a 1", "b 2", "c 3"]),
                of(kind, ["c 3", "a 1", "b 2"]),
            );
            assert_eq!(compare(&base, &next), expected);
        }
        // 動いたものの外で、ほかの項目の文字が変わっていても、残りは語で比べる
        let changed = compare(
            &of(1, ["入力を確認する", "b 2", "c 3"]),
            &of(1, ["c 3", "入力を記録する", "b 2"]),
        );
        assert_eq!(
            changed,
            "{+<item>+}{+c 3+}{+</item>+}<item>入力を[-確認-]{+記録+}する</item><item>b 2</item>\
             [-<item>-][-c 3-][-</item>-]"
        );
        // 同じ文字の段落を残すより、長い段落の中を比べたほうが、変わらない文字が多い
        let long = "画面の入力を検証してから、結果を記録に残して、担当の人に知らせる";
        let (base, next) = (
            of(2, [long, "a", "b"]),
            of(2, ["a", "b", &long.replace("検証", "確認")]),
        );
        assert_eq!(
            equal_letters(&diff(&base, &next)),
            equal_letters(&diff_by_word(&base, &next))
        );
    }

    // 並べ替えと書き直しを混ぜても、前だけ・後だけを読むと元の列に戻り、変わらない文字は語ごとに比べたときより少なくならない
    #[test]
    fn reordered_rows_items_and_paragraphs_read_back() {
        const WORDS: [&str; 7] = ["a", "b", "設計", "検証する", "", "1", "Build"];
        let mut random = numbers(5);
        let mut better = 0;
        for round in 0..1_200 {
            let count = random(7) + 1;
            let mut texts: Vec<String> = (0..count)
                .map(|_| format!("{} {}", WORDS[random(7)], WORDS[random(7)]))
                .collect();
            let base = listed(round % 4, &texts);
            for last in (1..texts.len()).rev() {
                texts.swap(last, random(last + 1));
            }
            for _ in 0..random(3) {
                let at = random(texts.len());
                texts[at] = format!("{} {}", WORDS[random(7)], WORDS[random(7)]);
            }
            // 別の種類の中へ移したものも見る
            let next = listed(if random(5) == 0 { random(4) } else { round % 4 }, &texts);
            assert_faithful(&base, &next);
            let (whole, by_word) = (diff(&base, &next), diff_by_word(&base, &next));
            let letters = (equal_letters(&whole), equal_letters(&by_word));
            assert!(letters.0 >= letters.1, "{base}\n{next}");
            better += usize::from(letters.0 > letters.1);
        }
        assert!(better > 100, "{better}");
    }

    // 文の中を少し直しただけなら、語ごとに比べた結果と 1 つも違わない
    #[test]
    fn small_edits_give_the_same_result_as_comparing_by_word() {
        let mut random = numbers(9);
        let mut count = 0;
        for source in crate::diff::samples::documents() {
            for node in parse_document(&source).nodes {
                for html in [Some(node.html), node.details].into_iter().flatten() {
                    // タグの外の文字の、どこか 1 か所
                    let places: Vec<usize> = (html.match_indices(['の', 'e', 'a', 'を', ' ']))
                        .map(|(at, _)| at)
                        .filter(|&at| html[..at].rfind('>') >= html[..at].rfind('<'))
                        .collect();
                    if places.is_empty() || !html.contains("</") {
                        continue;
                    }
                    let at = places[random(places.len())];
                    let end = at + html[at..].chars().next().map_or(0, char::len_utf8);
                    for edited in [
                        format!("{}{}", &html[..at], &html[end..]),
                        format!("{} 新しい {}", &html[..at], &html[end..]),
                    ] {
                        count += 1;
                        assert_eq!(
                            diff(&html, &edited),
                            diff_by_word(&html, &edited),
                            "{edited}"
                        );
                        assert_eq!(
                            diff(&edited, &html),
                            diff_by_word(&edited, &html),
                            "{edited}"
                        );
                    }
                }
            }
        }
        assert!(count > 200, "{count}");
    }

    // 描いた文字が同じでリンク先の違うものが並んでいても、触っていないほうは丸ごと残る
    #[test]
    fn untouched_rows_items_and_paragraphs_with_the_same_text_stay() {
        // 文字とリンク先
        type Linked<'t> = (&'t str, &'t str);
        let link = |text: &str, to: &str| format!("<a\thref=\"{to}\">{text}</a>");
        let of = |kind: usize, texts: &[Linked]| {
            let texts: Vec<String> = texts.iter().map(|(text, to)| link(text, to)).collect();
            listed(kind, &texts)
        };
        let cases: [(&[Linked], &[Linked], &str); 4] = [
            (
                &[("Pre-check", "api.md"), ("Precheck", "ui.md")],
                &[("Precheck", "api.md"), ("Precheck", "ui.md")],
                "<>[-Pre-check-]{+Precheck+}</><>Precheck</>",
            ),
            (
                &[("Precheck", "api.md"), ("Precheck", "ui.md")],
                &[("Pre-check", "api.md"), ("Precheck", "ui.md")],
                "<>[-Precheck-]{+Pre-check+}</><>Precheck</>",
            ),
            (
                &[("Precheck", "api.md"), ("Pre-check", "ui.md")],
                &[("Precheck", "api.md"), ("Precheck", "ui.md")],
                "<>Precheck</><>[-Pre-check-]{+Precheck+}</>",
            ),
            (
                &[
                    ("a", "1"),
                    ("Pre-check", "2"),
                    ("Precheck", "3"),
                    ("b", "4"),
                ],
                &[("a", "1"), ("Precheck", "2"), ("Precheck", "3"), ("b", "4")],
                "<>a</><>[-Pre-check-]{+Precheck+}</><>Precheck</><>b</>",
            ),
        ];
        for (base, next, expected) in cases {
            for (kind, open, close) in [
                (0, "<row><cell>", "</cell></row>"),
                (1, "<item>", "</item>"),
                (2, "<block>", "</block>"),
            ] {
                let expected = expected.replace("</>", close).replace("<>", open);
                assert_eq!(compare(&of(kind, base), &of(kind, next)), expected);
            }
        }
    }

    // 描いた文字が同じものが並ぶ中で 1 つを消したり動かしたりしても、リンク先と飾りまで同じものが残る
    #[test]
    fn the_one_with_the_same_link_and_format_stays() {
        let (api, ui) = ("<a\thref=\"api\">詳しく</a>", "<a\thref=\"ui\">詳しく</a>");
        let (pre_api, pre_ui) = (
            "<a\thref=\"api\">Precheck</a>",
            "<a\thref=\"ui\">Precheck</a>",
        );
        let dashed = "<a\thref=\"api\">Pre-check</a>";
        // 前、後、結果 (- は消えた、+ は足した、> は中の書き換え、= は残ったもの)
        let cases: [(&[&str], &[&str], &[&str]); 6] = [
            (
                &[dashed, pre_ui, "確認"],
                &[pre_api, pre_ui],
                &[">Pre-check>Precheck", "=Precheck", "-確認"],
            ),
            (
                &[api, ui, "確認"],
                &[ui, "確認"],
                &["-詳しく", "=詳しく", "=確認"],
            ),
            (
                &[ui, api, ui],
                &[ui, ui],
                &["=詳しく", "-詳しく", "=詳しく"],
            ),
            (
                &[api, ui, "確認の手順"],
                &[ui, "確認の手順", api],
                &["-詳しく", "=詳しく", "=確認の手順", "+詳しく"],
            ),
            (
                &["<b>a</b>", "a", "確認"],
                &["a", "確認"],
                &["-a", "=a", "=確認"],
            ),
            (
                &["a", "<b>a</b>", "確認"],
                &["<b>a</b>", "確認"],
                &["-a", "=a", "=確認"],
            ),
        ];
        for (base, next, expected) in cases {
            for (kind, open, close) in [
                (0, vec!["<row>", "<cell>"], vec!["</cell>", "</row>"]),
                (1, vec!["<item>"], vec!["</item>"]),
                (2, vec!["<block>"], vec!["</block>"]),
            ] {
                let whole = |op: Op, text: &str| -> String {
                    let tokens = open.iter().chain([&text]).chain(&close);
                    tokens.map(|token| mark(op, token)).collect()
                };
                let shown = |forward: bool| -> String {
                    let (gone, came) = if forward {
                        (Op::Delete, Op::Insert)
                    } else {
                        (Op::Insert, Op::Delete)
                    };
                    let one = |line: &&str| match line.split_at(1) {
                        ("-", text) => whole(gone, text),
                        ("+", text) => whole(came, text),
                        ("=", text) => whole(Op::Equal, text),
                        (_, texts) => {
                            let (from, to) = texts.split_once('>').expect("前と後");
                            let (from, to) = if forward { (from, to) } else { (to, from) };
                            let inside = mark(Op::Delete, from) + &mark(Op::Insert, to);
                            format!("{}{inside}{}", open.concat(), close.concat())
                        }
                    };
                    expected.iter().map(one).collect()
                };
                let of = |texts: &[&str]| {
                    let texts: Vec<String> = texts.iter().map(|text| text.to_string()).collect();
                    listed(kind, &texts)
                };
                assert_eq!(compare(&of(base), &of(next)), shown(true));
                assert_eq!(compare(&of(next), &of(base)), shown(false));
            }
        }
    }

    // いくつか消しただけか足しただけなら、残ったものはどれも、リンク先まで同じものと組になる
    #[test]
    fn what_was_not_removed_pairs_with_itself() {
        let mut random = numbers(17);
        for round in 0..1_500 {
            let kind = round % 3;
            let base: Vec<(usize, String)> = (0..random(8) + 1)
                .map(|_| {
                    let to = random(3);
                    let text = ["詳しく", "a", "確認 b"][random(3)];
                    (
                        to,
                        format!("<a\thref=\"{to}\">{}</a>", text.replace(' ', "")),
                    )
                })
                .collect();
            let next: Vec<_> = base.iter().filter(|_| random(3) > 0).cloned().collect();
            let of = |items: &[(usize, String)]| {
                let texts: Vec<String> = items.iter().map(|(_, text)| text.clone()).collect();
                listed(kind, &texts)
            };
            for (base, next) in [(&base, &next), (&next, &base)] {
                let (before, after) = (of(base), of(next));
                assert_faithful(&before, &after);
                // 変わっていない始まりが、それぞれの何番目のものか
                let (mut from, mut to, mut kept) = (0, 0, 0);
                for part in diff(&before, &after).parts {
                    let ContentPart::Open { op, of } = part else {
                        continue;
                    };
                    if of == Enclosure::Cell {
                        continue;
                    }
                    if op == Op::Equal {
                        assert_eq!(base[from], next[to], "{before}\n{after}");
                        kept += 1;
                    }
                    from += usize::from(op != Op::Insert);
                    to += usize::from(op != Op::Delete);
                }
                assert_eq!(kept, base.len().min(next.len()), "{before}\n{after}");
            }
        }
    }

    // 表の行 1 つ。前と後のどちらかにしかなければ、もう片方は None。セルは、変わらない文字 1 つを、変わる文字が前後で挟むもの
    struct RowEdit {
        base: Option<Vec<[String; 3]>>,
        next: Option<Vec<[String; 3]>>,
    }

    fn html_of_rows(
        rows: &[RowEdit],
        side: impl Fn(&RowEdit) -> &Option<Vec<[String; 3]>>,
    ) -> String {
        let row = |cells: &Vec<[String; 3]>| {
            let cells = cells
                .iter()
                .map(|cell| format!("<td>{}</td>", cell.concat()));
            format!("<tr>{}</tr>\n", cells.collect::<String>())
        };
        rows.iter()
            .filter_map(|it| side(it).as_ref().map(row))
            .collect()
    }

    // 行とセルがそろったときの、差分の書き方。逆向き (turned) なら、前と後を入れ替えたもの
    fn shown_rows(rows: &[RowEdit], turned: bool) -> String {
        let changed = |gone: &str, came: &str| {
            let of = |op: Op, text: &str| (!text.is_empty()).then(|| mark(op, text));
            let same = (gone == came).then(|| gone.to_string());
            same.unwrap_or_else(|| {
                of(Op::Delete, gone).unwrap_or_default() + &of(Op::Insert, came).unwrap_or_default()
            })
        };
        let shown = |row: &RowEdit| {
            let (base, next) = if turned {
                (&row.next, &row.base)
            } else {
                (&row.base, &row.next)
            };
            let (op, only) = match (base, next) {
                (Some(base), Some(next)) => {
                    let cells = base.iter().zip(next).map(|(base, next)| {
                        let both: Vec<_> = base.iter().zip(next).collect();
                        let cell: String = both
                            .iter()
                            .map(|(gone, came)| changed(gone, came))
                            .collect();
                        format!("<cell>{cell}</cell>")
                    });
                    return format!("<row>{}</row>", cells.collect::<String>());
                }
                (Some(only), None) => (Op::Delete, only),
                (None, Some(only)) => (Op::Insert, only),
                (None, None) => return String::new(),
            };
            let cells = only.iter().map(|cell| {
                let text = cell.concat();
                let text = Some(text).filter(|text| !text.is_empty());
                let text = text.map_or_else(String::new, |text| mark(op, &text));
                mark(op, "<cell>") + &text + &mark(op, "</cell>")
            });
            mark(op, "<row>") + &cells.collect::<String>() + &mark(op, "</row>")
        };
        rows.iter().map(shown).collect()
    }

    fn assert_rows_are_lined_up(rows: &[RowEdit]) {
        let (base, next) = (
            html_of_rows(rows, |it| &it.base),
            html_of_rows(rows, |it| &it.next),
        );
        assert_eq!(
            compare(&base, &next),
            shown_rows(rows, false),
            "{base}\n{next}"
        );
        assert_eq!(
            compare(&next, &base),
            shown_rows(rows, true),
            "{next}\n{base}"
        );
        assert_faithful(&base, &next);
        assert_faithful(&next, &base);
    }

    // 表に行を足して (消して)、その隣の行のセルも書き換えたら、残したセルのある行どうしを、列をそろえて比べる
    #[test]
    fn rows_are_lined_up_with_the_cells_that_stay() {
        let row = |text: &str| -> Option<Vec<[String; 3]>> {
            let cells = text
                .split('|')
                .map(|cell| [cell.to_string(), String::new(), String::new()]);
            (text != "-").then(|| cells.collect())
        };
        // 前の行、後の行 (- は、片方にないこと)
        let cases: [&[(&str, &str)]; 9] = [
            &[
                ("-", "鈴木|事前点検"),
                ("佐藤|本番へ反映", "田中|本番へ反映"),
            ],
            &[
                ("佐藤|本番へ反映", "田中|本番へ反映"),
                ("-", "鈴木|事前点検"),
            ],
            &[
                ("本番へ反映|佐藤", "本番へ反映|田中"),
                ("-", "事前点検|鈴木"),
            ],
            &[
                ("-", "事前点検|鈴木"),
                ("本番へ反映|佐藤", "本番へ反映|田中"),
            ],
            // 前後に変わらない行がある
            &[
                ("設計|甲", "設計|甲"),
                ("-", "鈴木|事前点検"),
                ("佐藤|本番へ反映", "田中|本番へ反映"),
                ("公開|乙", "公開|乙"),
            ],
            // 足した行が 2 つ
            &[
                ("-", "鈴木|事前点検"),
                ("-", "高橋|結合試験"),
                ("佐藤|本番へ反映", "田中|本番へ反映"),
            ],
            // 3 列のうち、頭の 2 列か、真ん中だけを残して両端を書き換えた
            &[
                ("-", "鈴木|甲|事前点検"),
                ("佐藤|乙|本番へ反映", "田中|丙|本番へ反映"),
            ],
            &[
                ("-", "鈴木|甲|事前点検"),
                ("佐藤|本番へ反映|乙", "田中|本番へ反映|丙"),
            ],
            // 空のセルがある
            &[
                ("-", "鈴木||事前点検"),
                ("佐藤||本番へ反映", "田中|乙|本番へ反映"),
            ],
        ];
        for rows in cases {
            let rows = rows.iter().map(|(base, next)| RowEdit {
                base: row(base),
                next: row(next),
            });
            assert_rows_are_lined_up(&rows.collect::<Vec<_>>());
        }
    }

    #[test]
    fn rows_are_lined_up_whatever_is_edited_beside_them() {
        let mut random = numbers(47);
        for round in 0..600 {
            let mut used = 0;
            // 1 つのセル。書き換えても変わらない文字が、まったくない、終わりにある、真ん中の空白だけ、のどれか
            let glue = ["", "の担当", " "][round % 3];
            let mut word = || {
                used += 1;
                let letters =
                    [0, 1].map(|at| char::from_u32(0x4e00 + used * 2 + at).expect("文字"));
                match glue {
                    " " => format!("w{used}"),
                    _ => letters.iter().collect::<String>(),
                }
            };
            let mut cell = || {
                let end = if glue == " " { word() } else { String::new() };
                [word(), glue.to_string(), end]
            };
            let columns = 2 + random(3);
            let mut fresh = || (0..columns).map(|_| cell()).collect::<Vec<_>>();
            let mut rows: Vec<RowEdit> = Vec::new();
            for _ in 0..random(3) {
                let own = fresh();
                rows.push(RowEdit {
                    base: Some(own.clone()),
                    next: Some(own),
                });
            }
            let (base, other) = (fresh(), fresh());
            // 1 つは残し、1 つは書き換える
            let kept = random(columns);
            let edited = (kept + 1 + random(columns - 1)) % columns;
            let next = (0..columns).map(|at| {
                let rewritten = at == edited || (at != kept && random(2) == 0);
                (if rewritten { &other } else { &base })[at].clone()
            });
            let own = RowEdit {
                next: Some(next.collect()),
                base: Some(base),
            };
            let mut around = [Vec::new(), Vec::new()];
            for _ in 0..1 + random(2) {
                around[random(2)].push(RowEdit {
                    base: None,
                    next: Some(fresh()),
                });
            }
            let [before, after] = around;
            rows.extend(before);
            rows.push(own);
            rows.extend(after);
            for _ in 0..random(3) {
                let own = fresh();
                rows.push(RowEdit {
                    base: Some(own.clone()),
                    next: Some(own),
                });
            }
            assert_rows_are_lined_up(&rows);
        }
    }

    // 行を足して (消して)、その隣の行の、変わらない文字とは反対の側も書き換えたら、書き換えた行どうしをそろえる
    #[test]
    fn changed_lines_are_lined_up_with_the_text_that_stays() {
        // 前の行、後の行、結果の行 (+ は足した行、= は前と後の両方にある行)
        let cases: [(&[&str], &[&str], &[&str]); 8] = [
            (
                &["甲", "新版を終了する"],
                &["甲", "詳しく", "旧版を終了する"],
                &["=甲", "+詳しく", "=[-新-]{+旧+}版を終了する"],
            ),
            (
                &["甲", "新版を終了する"],
                &["甲", "詳しく", "確認", "旧版を終了する"],
                &["=甲", "+詳しく", "+確認", "=[-新-]{+旧+}版を終了する"],
            ),
            (
                &["甲", "乙", "新版を終了する"],
                &["甲", "丙", "丁", "旧版を終了する"],
                &["=甲", "=[-乙-]{+丙+}", "+丁", "=[-新-]{+旧+}版を終了する"],
            ),
            (&["新版"], &["詳しく", "版"], &["+詳しく", "=[-新-]版"]),
            // 前にも変わらない文字のある行がある
            (
                &["甲を確認", "新版を終了する"],
                &["甲を点検", "詳しく", "旧版を終了する"],
                &[
                    "=甲を[-確認-]{+点検+}",
                    "+詳しく",
                    "=[-新-]{+旧+}版を終了する",
                ],
            ),
            // すぐ後ろに変わらない文字がなく、すぐ前にある
            (
                &["本番を確認"],
                &["本番を点検", "詳しく"],
                &["=本番を[-確認-]{+点検+}", "+詳しく"],
            ),
            (
                &["本番を確認"],
                &["本番を点検", "詳しく", "甲"],
                &["=本番を[-確認-]{+点検+}", "+詳しく", "+甲"],
            ),
            // 行の数が変わらない
            (
                &["甲", "新版を終了する"],
                &["乙", "旧版を終了する"],
                &["=[-甲-]{+乙+}", "=[-新-]{+旧+}版を終了する"],
            ),
        ];
        // 逆向きにしたもの。続いた変化は、いつも消えたものが先
        let turned = |line: &str| -> String {
            match line
                .split_once("[-")
                .map(|(head, from)| (head, from.split_once("-]")))
            {
                Some((head, Some((gone, tail)))) => {
                    let (added, tail) = (tail.strip_prefix("{+"))
                        .and_then(|tail| tail.split_once("+}"))
                        .unwrap_or(("", tail));
                    let gone = mark(Op::Insert, gone);
                    let added = (!added.is_empty()).then(|| mark(Op::Delete, added));
                    format!("{head}{}{gone}{tail}", added.unwrap_or_default())
                }
                _ => line.to_string(),
            }
        };
        for (base, next, expected) in cases {
            for (open, close) in [
                ("", ""),
                ("<p>", "</p>"),
                ("<li>", "</li>"),
                ("<tr><td>", "</td></tr>"),
            ] {
                let of = |lines: &[&str]| -> String {
                    let lines = lines.iter().map(|line| format!("{open}{line}{close}"));
                    let all: Vec<String> = lines.collect();
                    all.join(if open.is_empty() { "<br>" } else { "\n" })
                };
                // 囲みの始まりと終わり
                let around: (&[&str], &[&str]) = match open {
                    "" => (&[], &[]),
                    "<p>" => (&["<block>"], &["</block>"]),
                    "<li>" => (&["<item>"], &["</item>"]),
                    _ => (&["<row>", "<cell>"], &["</cell>", "</row>"]),
                };
                let shown = |added: Op| -> String {
                    let mut out = String::new();
                    let is_kept = |line: &&str| line.starts_with('=');
                    let last = expected.iter().rposition(is_kept).unwrap_or(0);
                    for (at, line) in expected.iter().enumerate() {
                        let (text, op) =
                            (&line[1..], if is_kept(line) { Op::Equal } else { added });
                        let text = match (op, added) {
                            (Op::Equal, Op::Insert) => text.to_string(),
                            (Op::Equal, _) => turned(text),
                            _ => mark(op, text),
                        };
                        let tokens = |tokens: &[&str]| -> String {
                            tokens.iter().map(|token| mark(op, token)).collect()
                        };
                        // 改行で並ぶときの切れ目は、足した行のものなら、残る行の側に付く
                        let gap = if open.is_empty() {
                            mark(op, "/")
                        } else {
                            String::new()
                        };
                        let (before, after) = match at {
                            _ if at > last => (gap, String::new()),
                            _ if at < last => (String::new(), gap),
                            _ => Default::default(),
                        };
                        let (start, end) = (tokens(around.0), tokens(around.1));
                        out.push_str(&format!("{before}{start}{text}{end}{after}"));
                    }
                    out
                };
                let (base, next) = (of(base), of(next));
                assert_eq!(compare(&base, &next), shown(Op::Insert));
                assert_eq!(compare(&next, &base), shown(Op::Delete));
                assert_faithful(&base, &next);
                assert_faithful(&next, &base);
            }
        }
        // 隣に変わらない文字がなければ、消えたもの、足したものの順
        assert_eq!(
            compare("甲<br>確認", "甲<br>点検<br>詳しく"),
            "甲/[-確認-]{+点検+}{+/+}{+詳しく+}"
        );
        assert_eq!(
            compare("甲<br>点検<br>詳しく", "甲<br>確認"),
            "甲/[-点検-][-/-][-詳しく-]{+確認+}"
        );
        // 表の行の途中のセルなら、同じセルの中のものどうしをそろえる
        assert_eq!(
            compare(
                "<tr><td>甲</td><td>新版</td></tr>",
                "<tr><td>甲</td><td>詳しく</td></tr><tr><td>乙</td><td>旧版</td></tr>"
            ),
            "<row><cell>甲</cell><cell>{+詳しく+}{+</cell>+}{+</row>+}{+<row>+}{+<cell>+}{+乙+}\
             {+</cell>+}{+<cell>+}[-新-]{+旧+}版</cell></row>"
        );
        assert_eq!(
            compare(
                "<tr><td>甲</td><td>新版</td></tr>",
                "<tr><td>甲</td><td>詳しく</td></tr><tr><td>甲</td><td>旧版</td></tr>"
            ),
            "{+<row>+}{+<cell>+}{+甲+}{+</cell>+}{+<cell>+}{+詳しく+}{+</cell>+}{+</row>+}\
             <row><cell>甲</cell><cell>[-新-]{+旧+}版</cell></row>"
        );
    }

    // 囲みの形が前と後で違っても、行の中や入れ子の中でも、リンク先まで同じものが残る
    #[test]
    fn the_same_link_stays_whatever_encloses_it() {
        let link = |to: &str| format!("<a\thref=\"{to}\">詳しく</a>");
        let (api, ui, ops) = (link("api"), link("ui"), link("ops"));
        let cases = [
            // 空行のある箇条書きから、空行も一緒に消す
            (
                format!("<ul><li><p>{api}</p></li><li><p>{ui}</p></li><li><p>確認</p></li></ul>"),
                format!("<ul><li>{ui}</li><li>確認</li></ul>"),
                "<item>[-<block>-][-詳しく-][-</block>-][-</item>-][-<item>-][-<block>-]詳しく\
                 [-</block>-]</item><item>[-<block>-]確認[-</block>-]</item>",
            ),
            // 入れ子の中
            (
                format!("<ul><li>準備<ul><li>{api}</li><li>{ui}</li></ul></li><li>{ops}</li></ul>"),
                format!("<ul><li>準備<ul><li>{ui}</li></ul></li><li>{ops}</li></ul>"),
                "<item>準備[-<item>-][-詳しく-][-</item>-]<item>詳しく</item></item><item>詳しく</item>",
            ),
            // 1 行の中
            (
                format!("{api} / {ui} / 確認"),
                format!("{ui} / 確認"),
                "[-詳しく / -]詳しく / 確認",
            ),
            // 改行で並ぶ
            (
                format!("{api}<br>{ui}<br>確認"),
                format!("{ui}<br>確認"),
                "[-詳しく-][-/-]詳しく/確認",
            ),
        ];
        for (base, next, expected) in cases {
            assert_eq!(compare(&base, &next), expected);
            let turned = (expected.replace("[-", "{+")).replace("-]", "+}");
            assert_eq!(compare(&next, &base), turned);
        }
    }

    // 並べ方ごとの、項目の全体の書き方と、項目 1 つずつの文字の続き (文字の中に改行はない)
    fn arranged(shape: usize, texts: &[String]) -> String {
        let wrap = |open: &str, close: &str| -> String {
            let each = texts.iter().map(|text| format!("{open}{text}{close}\n"));
            each.collect()
        };
        match shape {
            0 => format!("<ul>{}</ul>", wrap("<li>", "</li>")),
            1 => format!("<ul>{}</ul>", wrap("<li><p>", "</p></li>")),
            2 => format!("<ul><li>準備<ul>{}</ul></li></ul>", wrap("<li>", "</li>")),
            3 => format!(
                "<ul><li><p>準備</p><ul>{}</ul></li></ul>",
                wrap("<li><p>", "</p></li>")
            ),
            4 => wrap("<p>", "</p>"),
            5 => format!("<table>{}</table>", wrap("<tr><td>", "</td></tr>")),
            6 => format!(
                "<table>{}</table>",
                wrap("<tr><td>確認</td><td>", "</td></tr>")
            ),
            7 => format!("<table><tr>{}</tr></table>", wrap("<td>", "</td>")),
            8 => texts.join(" / "),
            _ => texts.join("<br>"),
        }
    }

    // 描いた文字が同じで、リンク先か飾りの違うものを並べて、いくつかを消すだけ・足すだけにする。
    // 文字が同じで、囲みに付いた見た目 (セルの揃え、見出しの段数、チェックの印) だけが違うものの 1 つを消しても、
    // 残したものに印を付けない
    #[test]
    fn what_looks_different_in_its_enclosure_is_not_mistaken() {
        let table = |first: &str, second: &str| {
            let row = |name: &str, cells: [&str; 2]| {
                format!(
                    "<tr>\n<{name}{first}>{}</{name}>\n<{name}{second}>{}</{name}>\n</tr>\n",
                    cells[0], cells[1]
                )
            };
            let (head, body) = (row("th", ["確認", "状態"]), row("td", ["本番", "OK"]));
            format!("<table>\n<thead>\n{head}</thead>\n<tbody>\n{body}</tbody>\n</table>\n")
        };
        let (left, right) = (
            r#" style="text-align:left""#,
            r#" style="text-align:right""#,
        );
        let marked = |mark: &str, text: &str| {
            format!(
                "<li data-lines=\"1,2\"><svg width=\"16\"><path d=\"{mark}\"/></svg> {text}</li>\n"
            )
        };
        let list = |items: &[String]| format!("<ul>\n{}</ul>\n", items.concat());
        let last = "<p>完了</p>\n";
        // 2 つ並べたもの、1 つ目だけ、2 つ目だけ
        let pairs = |first: String, second: String| {
            [
                format!("{first}{second}{last}"),
                format!("{first}{last}"),
                format!("{second}{last}"),
            ]
        };
        let lists = |first: String, second: String| {
            [
                vec![first.clone(), second.clone()],
                vec![first],
                vec![second],
            ]
            .map(|items| list(&items) + last)
        };
        let cases = [
            pairs(table(left, left), table(right, left)),
            pairs(table("", ""), table("", right)),
            pairs("<h3>確認</h3>\n".to_string(), "<h4>確認</h4>\n".to_string()),
            pairs("<h3>確認</h3>\n".to_string(), "<p>確認</p>\n".to_string()),
            lists(marked("空", "確認"), marked("済", "確認")),
            lists(marked("空", "確認"), "<li>確認</li>\n".to_string()),
            // 印のあとに段落ができる書き方と、入れ子の項目
            lists(
                "<li><p><svg><path d=\"空\"/></svg> 確認</p></li>\n".to_string(),
                "<li><p><svg><path d=\"済\"/></svg> 確認</p></li>\n".to_string(),
            ),
        ];
        for [both, first, second] in &cases {
            for (one, is_first) in [(first, true), (second, false)] {
                for (base, next, op) in [(both, one, Op::Delete), (one, both, Op::Insert)] {
                    let diff = diff(base, next);
                    let texts: Vec<Op> = (diff.parts.iter())
                        .filter_map(|part| match part {
                            ContentPart::Text { op, text } if text.trim() != "" => Some(*op),
                            _ => None,
                        })
                        .collect();
                    let kept = texts.iter().filter(|own| **own == Op::Equal).count();
                    let (only, both) = (texts.len() - kept, kept - 1);
                    assert_eq!(only, both, "{base}\n{next}\n{}", show(&diff));
                    // 残したものが前にあれば、印の付いたものはそのあと、「完了」の手前に来る
                    let mut expected = vec![op; only];
                    expected.splice(
                        if is_first { 0..0 } else { only..only },
                        vec![Op::Equal; both],
                    );
                    expected.push(Op::Equal);
                    assert_eq!(texts, expected, "{base}\n{next}\n{}", show(&diff));
                    assert_faithful(base, next);
                }
            }
        }
    }

    // 見出しの行とデータの行に同じ文字があるときも、残した行に印を付けない。印の違いは、入れ子の中の項目には影響しない
    #[test]
    fn only_the_own_enclosure_counts_as_a_look() {
        let row = |name: &str, text: &str| {
            format!("<tr><{name}>{text}</{name}><{name}>乙</{name}></tr>\n")
        };
        let (head, body) = (row("th", "甲"), row("td", "甲"));
        let shown = "<row><cell>甲</cell><cell>乙</cell></row>";
        let gone = "[-<row>-][-<cell>-][-甲-][-</cell>-][-<cell>-][-乙-][-</cell>-][-</row>-]";
        assert_eq!(
            compare(&format!("{head}{body}"), &body),
            format!("{gone}{shown}")
        );
        assert_eq!(
            compare(&format!("{head}{body}"), &head),
            format!("{shown}{gone}")
        );
        let looks = |html: &str| -> Vec<(String, u64)> {
            let Content { tokens, looks } = Content::of(html);
            let looks = looks.into_iter().chain(std::iter::repeat(0));
            let words = tokens
                .into_iter()
                .zip(looks)
                .filter_map(|(token, look)| match token {
                    Token::Text(text) if text != " " => Some((text, look)),
                    _ => None,
                });
            words.collect()
        };
        let nested = |mark: &str| {
            format!(
                "<ul><li data-lines=\"1,3\"><svg><path d=\"{mark}\"/></svg> 親<ul><li>子</li></ul>後</li><li>次</li></ul><p>外</p>"
            )
        };
        let (empty, done) = (looks(&nested("空")), looks(&nested("済")));
        let differs: Vec<&str> = (empty.iter().zip(&done))
            .filter(|(own, other)| own != other)
            .map(|(own, _)| own.0.as_str())
            .collect();
        assert_eq!(differs, ["親", "後"]);
        // 段落の有無、入れ子の深さ、並びの種類、原文の行の番号と、文字の途中の絵は、見た目の違いに数えない
        for (one, other) in [
            (
                "<ul><li>甲</li></ul>",
                "<ol><li data-lines=\"1,2\"><p>甲</p></li></ol>",
            ),
            (
                "<ul><li>甲</li></ul>",
                "<ul><li><ul><li>甲</li></ul></li></ul>",
            ),
            (
                "<table><tr><td>甲</td></tr></table>",
                "<table><tr><td data-lines=\"1,2\">甲</td></tr></table>",
            ),
            (
                "<ul><li>甲<svg><path d=\"空\"/></svg>乙</li></ul>",
                "<ul><li>甲<svg><path d=\"済\"/></svg>乙</li></ul>",
            ),
        ] {
            assert_eq!(looks(one), looks(other), "{one}\n{other}");
        }
    }

    // 同じ文字でリンク先の違うリンクを並べたもの
    fn links(targets: &[usize]) -> String {
        let each = |target: &usize| format!("<a href=\"{target}.md\">詳しく</a>");
        targets.iter().map(each).collect::<Vec<_>>().join(" / ")
    }

    // 離れた行のリンクも変えたときも、消したリンクと残したリンクを取り違えない
    #[test]
    fn a_change_far_away_does_not_decide_which_link_stays() {
        let table = |middle: usize, first: &[usize], last: &[usize]| {
            let row = |at: usize, targets: &[usize]| {
                let cells = [
                    &format!("手順{at}"),
                    "佐藤",
                    "検証環境",
                    "確認",
                    &links(targets),
                ];
                let cells = cells.map(|cell| format!("<td>{cell}</td>"));
                format!("<tr>{}</tr>\n", cells.concat())
            };
            let middle_rows = (0..middle).map(|at| row(at + 2, &[at + 100]));
            row(1, first) + &middle_rows.collect::<String>() + &row(middle + 2, last)
        };
        for middle in [8, 9, 10, 30, 200] {
            let both = table(middle, &[1, 2], &[3, 4]);
            let one = table(middle, &[2], &[4, 3]);
            for (base, next, op) in [(&both, &one, Op::Delete), (&one, &both, Op::Insert)] {
                let mut work = Work::new(PLENTY);
                let diff = content_diff(&Content::of(base), &Content::of(next), &mut work);
                let changed = diff.parts.iter().filter_map(|part| match part {
                    ContentPart::Text { op: Op::Equal, .. } => None,
                    ContentPart::Text { op, text } => Some((*op, text.as_str())),
                    _ => None,
                });
                assert_eq!(changed.collect::<Vec<_>>(), [(op, "詳しく / ")], "{middle}");
                let row = show(&diff);
                let row = row.split("</row>").next().expect("行");
                let marked = mark(op, "詳しく / ") + "詳しく</cell>";
                assert!(row.ends_with(&marked), "{middle} {row}");
                assert!(!work.limited, "{middle}");
            }
        }
    }

    // 行の多い表でも、変わった行 1 つ 1 つの中は、その行だけの表と同じように、いちばんよい組み方で比べる
    #[test]
    fn each_changed_row_is_compared_as_closely_as_a_single_one() {
        let row = |at: usize, targets: &[usize]| {
            format!(
                "<tr><td>手順{at}</td><td>検証環境</td><td>{}</td></tr>\n",
                links(targets)
            )
        };
        let mut random = numbers(59);
        for _ in 0..20 {
            let (mut base, mut next, mut expected) = (String::new(), String::new(), String::new());
            for at in 0..40 {
                let targets: Vec<usize> = (0..4).map(|own| at * 4 + own).collect();
                let mut changed = targets.clone();
                // 10 行に 1 つずつ、並べ替えて、頭のいくつかだけを残す
                if at % 10 == 5 {
                    for own in 0..4 {
                        changed.swap(own, random(4));
                    }
                    changed.truncate(1 + random(4));
                }
                let (own, other) = (row(at, &targets), row(at, &changed));
                expected += &compare(&own, &other);
                base += &own;
                next += &other;
            }
            let mut work = Work::new(PLENTY);
            let diff = content_diff(&Content::of(&base), &Content::of(&next), &mut work);
            assert_eq!(show(&diff), expected);
            assert!(!work.limited);
        }
    }

    // どの文字も残っていれば、組み方は 1 通りしかないので、計算の量が足りなくても、粗くしたことにならない
    #[test]
    fn links_in_another_order_are_not_compared_roughly() {
        let items = |targets: &mut dyn Iterator<Item = usize>| -> String {
            targets
                .map(|at| format!("<li>{}</li>\n", links(&[at])))
                .collect()
        };
        let mut work = Work::new(PLENTY);
        let (base, next) = (items(&mut (0..900)), items(&mut (0..900).rev()));
        let diff = content_diff(&Content::of(&base), &Content::of(&next), &mut work);
        assert!(!work.limited);
        let is_equal = |part: &ContentPart| matches!(part, ContentPart::Text { op: Op::Equal, .. });
        let texts = (diff.parts.iter()).filter(|part| matches!(part, ContentPart::Text { .. }));
        assert!(texts.clone().count() == 900 && texts.clone().all(is_equal));
        // 1 つ消したうえで順も変えると、どれを消したとみなすかを選ぶ計算がいる。足りなければ、粗くしたことを残す
        for (count, is_rough) in [(10, false), (900, true)] {
            let mut work = Work::new(PLENTY);
            let (base, next) = (items(&mut (0..count)), items(&mut (1..count).rev()));
            content_diff(&Content::of(&base), &Content::of(&next), &mut work);
            assert_eq!(work.limited, is_rough, "{count}");
        }
    }

    // 同じ語のどれを残すかをそろえるのは、リンクか飾りのある所だけ。囲みの終わりと、見分けのつかない語は動かさない
    #[test]
    fn plain_words_and_enclosures_stay_where_they_were_paired() {
        let cases = [
            (
                "<tr><td>甲</td><td>乙</td></tr><tr><td>丙</td><td>丁<br>丁</td></tr>",
                "<tr><td>甲</td><td>乙<br>戊</td></tr><tr><td>丙</td><td>丁</td></tr>",
                "<row><cell>甲</cell><cell>乙{+/+}{+戊+}</cell></row>\
                 <row><cell>丙</cell><cell>[-丁-][-/-]丁</cell></row>",
            ),
            (
                "<ul><li>準備<ul><li><a href=\"a\">詳しく</a></li><li><a href=\"b\">詳しく</a></li></ul></li>\
                 <li><a href=\"c\">詳しく</a></li></ul>",
                "<ul><li>準備<ul><li><a href=\"b\">詳しく</a></li><li><a href=\"c\">詳しく</a></li></ul></li></ul>",
                "<item>準備[-<item>-][-詳しく-][-</item>-]<item>詳しく</item>[-</item>-]\
                 <item>詳しく{+</item>+}</item>",
            ),
        ];
        for (base, next, expected) in cases {
            assert_eq!(compare(base, next), expected);
        }
    }

    // 行をひとまとまりのまま組にするかも、離れた所の違いに左右されない
    #[test]
    fn rows_are_kept_whole_place_by_place() {
        let rows = |texts: &[&str]| {
            listed(
                0,
                &texts.iter().map(|it| it.to_string()).collect::<Vec<_>>(),
            )
        };
        let changed = |base: &[&str], next: &[&str]| compare(&rows(base), &rows(next));
        // 短い行を頭へ動かした所と、長い行を書き換えて隣の短い行と入れ替えた所
        let (moved, moved_to) = (
            ["Design Ann Mon", "Build Bob Tue", "Test Cid Wed"],
            ["Test Cid Wed", "Design Ann Mon", "Build Bob Tue"],
        );
        let (written, written_to) = (
            ["甲 乙 丙", "長い文章を書いて確認する 子 丑"],
            ["長い文章を書いて確認した 子 寅", "甲 乙 丙"],
        );
        let fixed = ["固定 丸 角", "不動 点 線"];
        for (base, next) in [
            ((&moved[..], &written[..]), (&moved_to[..], &written_to[..])),
            ((&moved_to[..], &written_to[..]), (&moved[..], &written[..])),
        ] {
            let first = changed(
                &[base.0, &fixed[..]].concat(),
                &[next.0, &fixed[..]].concat(),
            );
            let second = changed(
                &[&fixed[..], base.1].concat(),
                &[&fixed[..], next.1].concat(),
            );
            let both = changed(
                &[base.0, &fixed[..], base.1].concat(),
                &[next.0, &fixed[..], next.1].concat(),
            );
            let plain = changed(&fixed, &fixed);
            assert_eq!(
                both,
                first + second.strip_prefix(&plain).expect("変わらない行")
            );
        }
    }

    // 1 か所のリンクへの直し
    #[derive(Clone, Copy, Debug)]
    enum LinkEdit {
        Drop,
        Add,
        // 次のリンクと入れ替える
        Swap,
    }

    // 離れた何か所かを変えたときの、それぞれの所の結果は、そこだけを変えたときの結果と同じ
    #[test]
    fn each_changed_place_reads_as_if_it_were_the_only_one() {
        // 行ごとの、並んだリンクのリンク先
        type Rows = Vec<Vec<usize>>;
        let written = |kind: usize, rows: &Rows| -> String {
            let row = |(at, targets): (usize, &Vec<usize>)| {
                let links = links(targets);
                match kind {
                    0 => format!(
                        "<tr><td>手順{at}</td><td>佐藤</td><td>検証環境</td><td>確認</td><td>{links}</td></tr>\n"
                    ),
                    1 => format!("<li>手順{at}の{links}を確認する</li>\n"),
                    // リンク 1 つだけの項目を並べたもの。どの項目も同じ文字になる
                    _ => format!("<li>{links}</li>\n"),
                }
            };
            rows.iter().enumerate().map(row).collect()
        };
        // 行の中のリンクを直す。項目がリンク 1 つだけなら、項目ごと直す
        let edited = |kind: usize, rows: &Rows, edits: &[(usize, LinkEdit)]| -> Rows {
            let mut out = rows.clone();
            for &(at, edit) in edits.iter().rev() {
                match (edit, kind) {
                    (LinkEdit::Drop, 2) => drop(out.remove(at)),
                    (LinkEdit::Add, 2) => out.insert(at, vec![900 + at]),
                    (LinkEdit::Swap, 2) => out.swap(at, at + 1),
                    (LinkEdit::Drop, _) => drop(out[at].remove(0)),
                    (LinkEdit::Add, _) => out[at].insert(1, 900 + at),
                    (LinkEdit::Swap, _) => out[at].swap(0, 1),
                }
            }
            out
        };
        // 差分を、行ごとに分けたもの
        let shown = |kind: usize, base: &Rows, next: &Rows| -> Vec<String> {
            let mut work = Work::new(PLENTY);
            let (base, next) = (written(kind, base), written(kind, next));
            let diff = content_diff(&Content::of(&base), &Content::of(&next), &mut work);
            assert!(!work.limited, "{base}\n{next}");
            let ends = |part: &ContentPart| {
                matches!(
                    part,
                    ContentPart::Close {
                        of: Enclosure::Row | Enclosure::Item,
                        ..
                    }
                )
            };
            let rows = diff.parts.split_inclusive(ends);
            rows.map(|parts| {
                show(&ContentDiff {
                    parts: parts.to_vec(),
                })
            })
            .collect()
        };
        let mut random = numbers(53);
        for round in 0..90 {
            let kind = round % 3;
            let count = 10 + random(31);
            let links_in_row = if kind == 2 { 1 } else { 2 };
            let rows: Rows = (0..count)
                .map(|at| (0..links_in_row).map(|own| at * 2 + own).collect())
                .collect();
            // どの項目も同じ文字なら、消すのと足すのを一緒にすると、文字は何も変わらないので、どちらかだけにする
            let only = [LinkEdit::Drop, LinkEdit::Add][random(2)];
            // 直す所の間には、変えない行を 2 つ以上置く。近すぎると、合わせて 1 か所の直しになり、組み方が変わりうる
            let places = 2 + random(2).min(count / 12);
            let apart = count / places;
            let edits: Vec<(usize, LinkEdit)> = (0..places)
                .map(|place| {
                    let at = place * apart + random(apart - 3);
                    let edit = match random(3) {
                        0 => LinkEdit::Swap,
                        1 if kind != 2 => LinkEdit::Drop,
                        2 if kind != 2 => LinkEdit::Add,
                        _ => only,
                    };
                    (at, edit)
                })
                .collect();
            let turned = random(2) == 1;
            let compare = |next: &Rows| match turned {
                true => shown(kind, next, &rows),
                false => shown(kind, &rows, next),
            };
            let plain = shown(kind, &rows, &rows);
            let mut expected = Vec::new();
            for at in 0..count {
                match edits.iter().find(|edit| edit.0 == at) {
                    Some(edit) => {
                        let alone = compare(&edited(kind, &rows, &[*edit]));
                        let pieces = 1 + alone.len() - alone.len().min(count);
                        expected.extend_from_slice(&alone[at..at + pieces]);
                    }
                    None => expected.push(plain[at].clone()),
                }
            }
            let together = compare(&edited(kind, &rows, &edits));
            assert_eq!(together, expected, "{kind} {turned} {count} {edits:?}");
        }
    }

    // 残したものの文字は全部残り、消した・足した文字は、消した・足したものの文字とちょうど同じになる
    #[test]
    fn only_the_removed_link_is_marked_in_any_arrangement() {
        let mut random = numbers(41);
        for round in 0..4_000 {
            let word = ["詳しく", "a", "Pre-check"][random(3)];
            // ときどき、いちばんよい組み方を調べきれないほど多く並べる
            let count = if round % 211 == 0 {
                random(80) + 80
            } else {
                random(6) + 2
            };
            let items: Vec<String> = (0..count)
                .map(|at| match random(5) {
                    0 if at > 0 => format!("<strong><a\thref=\"{at}\">{word}</a></strong>"),
                    _ => format!("<a\thref=\"{at}\">{word}</a>"),
                })
                .collect();
            let stays: Vec<bool> = (0..count).map(|_| random(3) > 0).collect();
            // 空行のある・なしは、前と後で変えてよい
            let shape = round % 10;
            let other = match shape {
                0..=3 if random(2) == 0 => shape ^ 1,
                _ => shape,
            };
            let kept: Vec<String> = (items.iter().zip(&stays))
                .filter(|(_, stays)| **stays)
                .map(|(item, _)| item.clone())
                .collect();
            let (all, few) = (arranged(shape, &items), arranged(other, &kept));
            for (base, next, gone) in [(&all, &few, Op::Delete), (&few, &all, Op::Insert)] {
                let result = diff(base, next);
                assert_faithful(base, next);
                let context = format!("{base}\n{next}\n{}", show(&result));
                // word の 1 つ 1 つが、残ったか
                let mut marks = Vec::new();
                let mut text = String::new();
                for part in &result.parts {
                    let ContentPart::Text { op, text: own } = part else {
                        continue;
                    };
                    assert!(*op == Op::Equal || *op == gone, "{context}");
                    for _ in own.matches(word) {
                        marks.push(*op == Op::Equal);
                    }
                    if *op == gone {
                        text.push_str(own);
                    }
                }
                assert_eq!(marks, stays, "{context}");
                let words = stays.iter().filter(|stays| !**stays).count();
                let around = match shape {
                    6 => "確認".repeat(words),
                    8 if words == count => " / ".repeat(words - 1),
                    8 => " / ".repeat(words),
                    _ => String::new(),
                };
                let sorted = |text: &str| {
                    let mut letters: Vec<char> = text.chars().collect();
                    letters.sort_unstable();
                    letters
                };
                assert_eq!(
                    sorted(&text),
                    sorted(&(word.repeat(words) + &around)),
                    "{context}"
                );
            }
        }
    }

    // 変わらない文字の数、リンク先と飾りまで同じ文字の数の順で、いちばん多い組み方を、全部の組み方を調べて求めたもの
    fn best_by_trying(base: Column<'_>, next: Column<'_>) -> Kept {
        let next: Vec<Mark> = next.marks().collect();
        let mut above = vec![(0, 0); next.len() + 1];
        for left in base.marks() {
            let mut row = vec![(0, 0)];
            for (to, right) in next.iter().enumerate() {
                let (letters, same): (u64, u64) = above[to];
                let paired = (letters + left.letters, same + same_letters(&left, right));
                let skipped = above[to + 1].max(row[to]);
                row.push(if left.id == right.id {
                    skipped.max(paired)
                } else {
                    skipped
                });
            }
            above = row;
        }
        let (letters, same) = above[next.len()];
        Kept { letters, same }
    }

    // 書き換えや並べ替えが混ざっても、変わらない文字の数を減らさずに、リンク先と飾りまで同じ文字がいちばん多く残る
    #[test]
    fn the_same_links_are_kept_as_many_as_possible() {
        let mut random = numbers(43);
        let mut chosen = 0;
        for round in 0..3_000 {
            let mut item = || {
                let text = ["詳しく", "確認", "a", "手順"][random(4)];
                match random(4) {
                    0 => text.to_string(),
                    1 => format!("<b>{text}</b>"),
                    to => format!("<a\thref=\"{to}\">{text}</a>"),
                }
            };
            let base: Vec<String> = (0..7).map(|_| item()).collect();
            let mut next = base.clone();
            let new = [item(), item()];
            for word in new {
                next.remove(random(next.len()));
                next.insert(random(next.len() + 1), word);
            }
            let moved = next.remove(random(next.len()));
            next.insert(random(next.len() + 1), moved);
            let shapes = (round % 10, random(10));
            let base = Content::of(&arranged(shapes.0, &base));
            let next = Content::of(&arranged(shapes.1, &next));
            let ids = ids_of(&base.tokens, &next.tokens);
            let (base, next) = (Column::of(&base, &ids.0), Column::of(&next, &ids.1));
            let mut work = Work::new(PLENTY);
            let by_text = common_subsequence(base.ids, next.ids, &mut work);
            let by_text = letters_kept(&by_text.expect("短い"), base, next);
            let mut unsure = false;
            let pairs = token_pairs(base, next, &mut work, &mut unsure);
            let kept = letters_kept(&pairs, base, next);
            assert!(!unsure && !work.limited && work.held() == 0);
            if by_text.same < by_text.letters && by_text.same < most_same(base, next) {
                assert_eq!(kept, best_by_trying(base, next), "{round}");
                chosen += 1;
            } else {
                assert_eq!(kept, by_text, "{round}");
            }
        }
        assert!(chosen > 1_000, "{chosen}");
    }

    // 同じ行が多すぎて重みを付けて組にできないときも、ひとまとまりのまま組にし、粗くしたことにしない
    #[test]
    fn a_table_of_one_repeated_row_is_not_rough() {
        let same = vec!["未定 なし".to_string(); 800];
        let moved = ["Design Ann".to_string()];
        let base = listed(0, &[&moved[..], &same[..]].concat());
        let next = listed(0, &[&same[..], &moved[..]].concat());
        let mut work = Work::new(PLENTY);
        let result = content_diff(&Content::of(&base), &Content::of(&next), &mut work);
        assert!(!work.limited && work.held() == 0);
        let rows = |op: Op| {
            let is_row = |part: &&ContentPart| matches!(part, ContentPart::Open { op: own, of: Enclosure::Row } if *own == op);
            result.parts.iter().filter(is_row).count()
        };
        assert_eq!(
            [rows(Op::Insert), rows(Op::Delete), rows(Op::Equal)],
            [1, 1, 800]
        );

        // 描いた文字が同じで、リンク先だけが違うもの
        let links: Vec<String> = (0..800)
            .map(|to| format!("<a\thref=\"{to}\">詳しく</a>"))
            .collect();
        let (base, next) = (listed(1, &links), listed(1, &links[1..]));
        let mut work = Work::new(PLENTY);
        let result = content_diff(&Content::of(&base), &Content::of(&next), &mut work);
        assert!(!work.limited && work.held() == 0);
        assert!(show(&result).starts_with("[-<item>-][-詳しく-][-</item>-]<item>"));
    }

    // 語ごとの比較のあとに計算の量が足りなくなったら、語ごとの結果を使い、粗くしたことを残す
    #[test]
    fn moving_whole_rows_counts_against_the_limit() {
        let rows: Vec<String> = (0..60).map(|at| format!("行{at} {}", at * 7)).collect();
        let turned: Vec<String> = rows.iter().rev().cloned().collect();
        // 描いた文字が同じで、リンク先だけが違うもの。空行をなくして、いくつかを消す
        let links: Vec<String> = (0..60)
            .map(|to| format!("<a\thref=\"{to}\">詳しく</a>"))
            .collect();
        let fewer: Vec<String> = links.iter().skip(1).step_by(2).cloned().collect();
        for (base, next) in [
            (listed(0, &rows), listed(0, &turned)),
            (arranged(1, &links), arranged(0, &fewer)),
        ] {
            let (base, next) = (Content::of(&base), Content::of(&next));
            let mut work = Work::new(PLENTY);
            let result = content_diff(&base, &next, &mut work);
            assert!(!work.limited && work.held() == 0);
            let enough = work.used();
            for limit in (0..enough).step_by((enough / 40).max(1) as usize) {
                let mut work = Work::new(limit);
                let rough = content_diff(&base, &next, &mut work);
                assert!(work.limited || rough == result, "{limit}");
                assert!(work.used() <= limit, "{limit}");
                assert_eq!(work.held(), 0, "{limit}");
                assert_eq!(side(&rough, Op::Insert), merged(base.tokens.clone()));
                assert_eq!(side(&rough, Op::Delete), merged(next.tokens.clone()));
            }
            let mut work = Work::new(enough);
            assert_eq!(content_diff(&base, &next, &mut work), result);
            assert!(!work.limited);
        }
    }

    #[test]
    fn nested_items_show_the_level_of_the_change() {
        let base = "<ul>\n<li>a\n<ul>\n<li>b</li>\n<li>c</li>\n</ul>\n</li>\n</ul>";
        // 入れ子の中の項目を消す
        assert_eq!(
            compare(base, "<ul><li>a<ul><li>b</li></ul></li></ul>"),
            "<item>a<item>b</item>[-<item>-][-c-][-</item>-]</item>"
        );
        // 深さだけを変える: 項目はひとまとまりのまま残り、外側の項目の終わりの場所だけが変わる
        assert_eq!(
            compare(
                "<ul><li>a</li><li>b</li></ul>",
                "<ul><li>a<ul><li>b</li></ul></li></ul>"
            ),
            "<item>a[-</item>-]<item>b</item>{+</item>+}"
        );
        // 入れ子の外へ戻ったあとの段落を消す
        assert_eq!(
            compare(
                "<ul><li><p>a</p><ul><li>b</li></ul><p>c</p></li></ul>",
                "<ul><li><p>a</p><ul><li>b</li></ul></li></ul>"
            ),
            "<item><block>a</block><item>b</item>[-<block>-][-c-][-</block>-]</item>"
        );
        // 入れ子の中の語を消す
        assert_eq!(
            compare(
                "<ul><li><p>a</p><ul><li>b c</li></ul><p>c</p></li></ul>",
                "<ul><li><p>a</p><ul><li>b</li></ul><p>c</p></li></ul>"
            ),
            "<item><block>a</block><item>b[- c-]</item><block>c</block></item>"
        );
    }

    #[test]
    fn broken_html_still_pairs_every_start_with_an_end() {
        for html in [
            "<p>a",
            "a</p>",
            "<div><p>a</div>b</p>",
            "<li><em>a</li></em>",
            "<p><b>a<p>b</b></p>",
            "<td>",
            "<",
            "a < b",
            "<p",
            "</",
            "<pre>a",
            "<span class=\"mdag-math\">x",
            "<!-- a",
            "<img src=\"a",
            "<svg><path d=\"M0 0\"/></svg>",
        ] {
            assert_balanced(&tokens_of(html), html);
            assert_faithful(html, "<p>a</p>");
            assert_faithful("<ul><li>a</li></ul>", html);
        }
        assert_eq!(compare("a < b", "a < c"), "a < [-b-]{+c+}");
    }

    #[test]
    fn every_pair_of_nodes_in_the_sample_documents_reads_back() {
        // 中身の形がなるべく違うノードを、リポジトリのドキュメントから集める
        let mut contents: Vec<String> = Vec::new();
        let mut shapes = std::collections::HashSet::new();
        for source in crate::diff::samples::documents() {
            let parsed = parse_document(&source);
            for node in parsed.nodes {
                for html in [Some(node.html), node.details].into_iter().flatten() {
                    let shape: String = html
                        .split('<')
                        .skip(1)
                        .filter_map(|tag| tag.split(['>', ' ']).next())
                        .collect::<Vec<_>>()
                        .join(" ");
                    if shapes.insert(shape) {
                        contents.push(html);
                    }
                }
            }
        }
        assert!(contents.len() > 60, "{}", contents.len());
        for (at, base) in contents.iter().enumerate() {
            assert_faithful(base, base);
            for next in contents.iter().skip(at + 1).step_by(3) {
                assert_faithful(base, next);
                assert_faithful(next, base);
            }
        }
    }

    #[test]
    fn lines_are_compared_as_a_whole() {
        let lines = line_diff(&["a", "b", "c"], &["a", "x", "c"], &mut Work::new(PLENTY));
        let shown: Vec<String> = lines.iter().map(|line| mark(line.op, &line.text)).collect();
        assert_eq!(shown, ["a", "[-b-]", "{+x+}", "c"]);
        assert_eq!(line_diff(&[], &["a"], &mut Work::new(PLENTY)).len(), 1);
        assert_eq!(line_diff(&[], &[], &mut Work::new(PLENTY)), []);
    }

    #[test]
    fn long_text_stays_within_the_limit() {
        const LIMIT: u64 = 200_000;
        // 長い 1 行を全部並べ替えたもの: 行に分けられないので、全体を消えたと足したにする
        let long: String = (0..60_000u32)
            .filter_map(|at| char::from_u32(0x4e00 + (at * 7919) % 20_000))
            .collect();
        let turned: String = long.chars().rev().collect();
        let mut work = Work::new(LIMIT);
        let result = content_diff(&Content::of(&long), &Content::of(&turned), &mut work);
        assert!(work.limited && work.used() <= LIMIT);
        assert_eq!(work.held(), 0);
        assert_eq!(result.parts.len(), 2);
        // 行に分けられるなら、変わった行の中だけを語で比べる
        let lines = |changed: &str| -> String {
            (0..3000)
                .map(|at| {
                    if at % 1000 == 500 {
                        format!("行 {at} {changed}<br>\n")
                    } else {
                        format!("行 {at} の文字<br>\n")
                    }
                })
                .collect()
        };
        let mut work = Work::new(LIMIT);
        let (base, next) = (lines("前"), lines("後"));
        let (base, next) = (Content::of(&base), Content::of(&next));
        let result = content_diff(&base, &next, &mut work);
        assert!(work.used() <= LIMIT);
        assert_eq!(side(&result, Op::Insert), merged(base.tokens));
        assert_eq!(side(&result, Op::Delete), merged(next.tokens));
        let deleted: Vec<&ContentPart> = result
            .parts
            .iter()
            .filter(|part| matches!(part, ContentPart::Text { op: Op::Delete, .. }))
            .collect();
        assert_eq!(deleted.len(), 3);
    }

    #[test]
    fn long_code_stays_within_the_limit() {
        const LIMIT: u64 = 200_000;
        let code = |text: String| Content {
            tokens: vec![Token::Code {
                language: None,
                lines: text.lines().map(str::to_string).collect(),
            }],
            looks: Vec::new(),
        };
        let base = code(
            (0..4000)
                .map(|at| format!("let value{at} = {at};\n"))
                .collect(),
        );
        let next = code(
            (0..4000)
                .rev()
                .map(|at| format!("let value{at} = {at}0;\n"))
                .collect(),
        );
        let mut work = Work::new(LIMIT);
        let result = content_diff(&base, &next, &mut work);
        assert!(work.limited && work.used() <= LIMIT);
        assert_eq!(work.held(), 0);
        assert_eq!(side(&result, Op::Insert), base.tokens);
        assert_eq!(side(&result, Op::Delete), next.tokens);
    }

    #[test]
    fn plain_text_separates_blocks_with_a_blank() {
        assert_eq!(plain_text(&tokens_of("<p>a</p><p>b<br>c</p>")), "a b c");
        assert_eq!(
            plain_text(&tokens_of("<tr><td>a</td><td>b</td></tr>")),
            "a b"
        );
        assert_eq!(
            plain_text(&tokens_of("<img src=\"a.png\" alt=\"図\">")),
            "図 a.png"
        );
        assert_eq!(
            plain_text(&tokens_of("<pre><code>a\nb\n</code></pre>")),
            "a b"
        );
    }
}
