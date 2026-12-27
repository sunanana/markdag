// ノードを比べるための形。解析が HTML と名前に混ぜた、項目の番号・タスクの記号・詳細の引用・行の位置と、画面に描かれない違い
// (続いた空白、コメント) を外し、名前・本体・詳細に分ける。組にするときも、変化を調べるときも、この形だけを使う。
use std::collections::{BTreeMap, BTreeSet, HashMap};

use indexmap::{IndexMap, IndexSet};
use unicode_normalization::UnicodeNormalization;

use super::content::{
    Piece, RawText, Tag, Token, breaks_line, is_preformatted, leading_line_break, pieces,
    plain_text, skips_first_line_break, tokens_of,
};
use crate::edit::blocks::ParsedSource;
use crate::parse::BlockTag;
use crate::parse::task::TASK_MARKS;
use crate::types::{NodeKind, OutlineNode, TaskState};

// 解析がブロックのタグに付ける、行の位置の属性
pub(super) const LINES_ATTRIBUTE: &str = "data-lines";

/// ノードを見分ける名前
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(super) struct Name {
    /// 名前の文字を持たないノードの種類。このとき text は中身の文字
    pub(super) nameless: Option<ContentKind>,
    pub(super) text: String,
}

/// 組にしてよいかを見分ける、ノードの種類
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum ContentKind {
    Heading,
    Item,
    Table,
    Code,
    Image,
    /// リストの入れ物か、行を持たないルート
    Container,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Shape {
    pub(super) kind: ContentKind,
    pub(super) name: Name,
    /// 番号・タスクの記号・詳細と、1 行目を包む段落を外した HTML
    pub(super) body: String,
    /// 詳細の HTML (詳細がなければ None)
    pub(super) details: Option<String>,
}

impl Shape {
    pub(super) fn of(read: &ParsedSource<'_>, node: &OutlineNode) -> Self {
        let number = read.list_number(node);
        let (body, mark_in_text) =
            body_of(read.html_without_details(node), number, node.task.is_some());
        let kind = match read.tag_of(node) {
            None | Some(BlockTag::Ul | BlockTag::Ol) => ContentKind::Container,
            Some(BlockTag::Heading(_)) => ContentKind::Heading,
            Some(BlockTag::Li) => ContentKind::Item,
            Some(BlockTag::Table) => ContentKind::Table,
            Some(BlockTag::Pre) => ContentKind::Code,
            Some(BlockTag::Img) => ContentKind::Image,
        };
        // 1 つだけのドキュメントの表・コード・画像は、解析が名前に frontmatter の title を入れるので、名前を読まない
        let text = match kind {
            ContentKind::Table | ContentKind::Code | ContentKind::Image => String::new(),
            // ゆるい番号付きの項目は、解析の名前が番号だけになるので、本体の 1 行目から読む
            _ if number.is_some_and(|number| node.ref_text == format!("{number}.")) => {
                first_line(&tokens_of(&body))
            }
            _ => name_text(&node.ref_text, number, mark_in_text),
        };
        let name = if text.is_empty() {
            Name {
                nameless: Some(kind),
                text: plain_text(&tokens_of(&body)),
            }
        } else {
            Name {
                nameless: None,
                text,
            }
        };
        Shape {
            kind,
            name,
            body,
            details: node
                .details
                .as_deref()
                .map(|details| written(details, false)),
        }
    }
}

/// 比べる木。入れ物 (リストの入れ物と、行を持たないルート) を外し、その子を上の親の子として扱ったもの。
/// entries は解析のノードと同じ順 (番号 - 1 が添字) で、入れ物も持つ (子は持たせない)
#[derive(Debug)]
pub(super) struct CompareTree {
    pub(super) entries: Vec<Entry>,
    /// 最上位のノード (見えない親「一番上」の子)
    pub(super) top: Vec<usize>,
}

#[derive(Debug)]
pub(super) struct Entry {
    pub(super) shape: Shape,
    pub(super) container: bool,
    /// 比べる木での親 (最上位なら None)
    pub(super) parent: Option<usize>,
    pub(super) children: Vec<usize>,
    /// 図の木での親 (入れ物のこともある)
    pub(super) drawn_parent: Option<usize>,
    /// 項目が入っていた Markdown のリスト (項目が 1 つのリストは図では入れ物にならないので、図の木からは分からない)
    pub(super) list: Option<u32>,
    pub(super) marks: Marks,
}

/// 項目の入っているリストの、同じ親のすぐ下のリストの中での場所。項目が 1 つのリストも数える
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct ListPlace {
    /// 何番目か (1 から)
    pub(super) order: u32,
    /// 親のすぐ下のリストが、ほかにないか
    pub(super) only: bool,
    /// すぐ前のリストの、最後の項目
    pub(super) before: Option<usize>,
}

/// 名前・本体・詳細のほかに、ノードの変化を調べるときに比べるもの。順と重なりの違いは変化にしないので、集まりにして持つ
#[derive(Debug, PartialEq, Eq, Hash)]
pub(super) struct Marks {
    task: Option<TaskState>,
    tags: BTreeMap<String, BTreeSet<String>>,
    /// 直接決まる所属 (項目に書いたものと、グループの定義の members の両方。祖先から受け継いだ分は入れない)
    groups: BTreeSet<String>,
    pub(super) ref_id: Option<String>,
    fold: u8,
    /// 同じ太字の 1 行でも、番号付きの項目ならマイルストーンにならないので、本体の HTML からは分からない
    milestone: bool,
}

impl Marks {
    fn of(node: &OutlineNode, own_groups: Option<&IndexSet<String>>) -> Self {
        let mut tags: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for tag in &node.tags {
            let values = tags.entry(tag.key.clone()).or_default();
            values.extend(tag.values.iter().cloned());
        }
        Marks {
            task: node.task.as_ref().map(|task| task.state),
            tags,
            groups: own_groups.into_iter().flatten().cloned().collect(),
            ref_id: node.ref_id.clone(),
            fold: node.fold_hint as u8,
            milestone: node.milestone,
        }
    }
}

impl CompareTree {
    /// own_groups は、ノードの番号ごとの直接決まる所属
    pub(super) fn of(
        read: &ParsedSource<'_>,
        own_groups: &IndexMap<u32, IndexSet<String>>,
    ) -> Self {
        let mut entries: Vec<Entry> = Vec::with_capacity(read.parsed.nodes.len());
        let mut top = Vec::new();
        for (at, node) in read.parsed.nodes.iter().enumerate() {
            let container = matches!(read.kind_of(node), NodeKind::List | NodeKind::Root);
            let drawn_parent = node.parent.map(|parent| parent as usize - 1);
            // 親は自分より前にあり、入れ物の親はもう外した先を指している
            let parent = drawn_parent.and_then(|parent| {
                if entries[parent].container {
                    entries[parent].parent
                } else {
                    Some(parent)
                }
            });
            if !container {
                match parent {
                    Some(parent) => entries[parent].children.push(at),
                    None => top.push(at),
                }
            }
            entries.push(Entry {
                shape: Shape::of(read, node),
                container,
                parent,
                children: Vec::new(),
                drawn_parent,
                list: read.list_of(node),
                marks: Marks::of(node, own_groups.get(&node.id)),
            });
        }
        CompareTree { entries, top }
    }

    /// 子の並び (None は「一番上」)
    pub(super) fn children(&self, parent: Option<usize>) -> &[usize] {
        parent.map_or(&self.top, |parent| &self.entries[parent].children)
    }

    /// ノードごとの、入っているリストの場所 (リストの項目でなければ None)
    pub(super) fn list_places(&self) -> Vec<Option<ListPlace>> {
        // 親ごとの、最後に見たリストと、その最後に見た項目と、そのリストの場所。同じリストの項目は、同じ親の下で続いている
        let mut seen: HashMap<Option<usize>, (u32, usize, ListPlace)> = HashMap::new();
        let mut places: Vec<Option<ListPlace>> = (self.entries.iter().enumerate())
            .map(|(at, entry)| {
                let list = entry.list?;
                let first = ListPlace {
                    order: 1,
                    only: true,
                    before: None,
                };
                let (last, item, place) = seen.entry(entry.parent).or_insert((list, at, first));
                if *last != list {
                    *place = ListPlace {
                        order: place.order + 1,
                        only: false,
                        before: Some(*item),
                    };
                }
                (*last, *item) = (list, at);
                Some(*place)
            })
            .collect();
        for (place, entry) in places.iter_mut().zip(&self.entries) {
            if let (Some(place), Some((_, _, last))) = (place, seen.get(&entry.parent)) {
                place.only = last.order == 1;
            }
        }
        places
    }

    /// 図の木で at がじかに入っている入れ物 (親が入れ物でなければ None)
    pub(super) fn container_of(&self, at: usize) -> Option<usize> {
        (self.entries[at].drawn_parent).filter(|&parent| self.entries[parent].container)
    }
}

fn name_text(ref_text: &str, number: Option<u64>, mark_in_text: bool) -> String {
    let mut text = without_number(ref_text, number);
    if mark_in_text && let Some(after) = after_text_mark(text) {
        text = after;
    }
    text.trim_start_matches(' ').to_string()
}

// 列の 1 行目の、文字と数式だけをつなげたもの (解析の名前の読み方と同じく、画像とロゴは入れない)
fn first_line(tokens: &[Token]) -> String {
    let text: String = tokens
        .iter()
        .map_while(|token| match token {
            Token::Text(text) => Some(text.as_str()),
            Token::Math { tex, block: false } => Some(tex.as_str()),
            Token::Image { .. } | Token::Icon(_) => Some(""),
            _ => None,
        })
        .collect();
    text.nfc().collect::<String>().trim().to_string()
}

fn without_number(text: &str, number: Option<u64>) -> &str {
    number
        .and_then(|number| text.strip_prefix(&format!("{number}.")))
        .map_or(text, |after| after.trim_start_matches(' '))
}

// 文字のままのタスクの記号 (`[/]` など) のあと
fn after_text_mark(text: &str) -> Option<&str> {
    let after = text.strip_prefix('[')?;
    TASK_MARKS
        .iter()
        .find_map(|mark| after.strip_prefix(mark.as_str())?.strip_prefix(']'))
}

// 比べるための本体と、タスクの記号が文字のまま残っていたか
fn body_of(html: &str, number: Option<u64>, task: bool) -> (String, bool) {
    let mut rest = without_number(html, number).trim_start_matches(is_blank);
    let paragraph = match pieces(rest).next() {
        Some(Piece::Open(tag)) if tag.name == "p" && has_only_lines(&tag) => Some(tag.raw.len()),
        _ => None,
    };
    let wrapped = paragraph.is_some();
    rest = &rest[paragraph.unwrap_or(0)..];
    let mut mark_in_text = false;
    if task {
        if rest.starts_with("<svg") {
            rest = rest.split_once("</svg>").map_or("", |(_, after)| after);
        } else if let Some(after) = after_text_mark(rest) {
            rest = after;
            mark_in_text = true;
        }
    }
    (written(rest, wrapped), mark_in_text)
}

fn is_blank(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{c}')
}

// 画面に描かれない違いを外した HTML。wrapped なら、始まりのタグを外した段落の、終わりのタグも外す
fn written(html: &str, wrapped: bool) -> String {
    let mut writer = Writer {
        out: String::with_capacity(html.len()),
        in_line: false,
        blank: false,
    };
    let mut wrapped = wrapped;
    // コードの、中で開いた同じ要素の数
    let mut code = 0usize;
    // すぐ後ろの改行を描かない開始タグの直後か。描く改行が続くときは、読み直しても残るように、描かない改行を 1 つ足す
    let mut skips = false;
    for piece in pieces(html) {
        if let Piece::Text(text) | Piece::Raw { text, .. } = &piece
            && std::mem::take(&mut skips)
            && leading_line_break(text) > 0
        {
            writer.out.push('\n');
        }
        match piece {
            Piece::Unseen => {}
            Piece::Text(text) if code > 0 => writer.out.push_str(text),
            Piece::Text(text) => writer.text(text),
            Piece::Raw { text, .. } => writer.out.push_str(text),
            Piece::Open(tag) => {
                writer.tag(&tag.name, &without_lines(&tag));
                // 文字参照で書いた改行は、原文の書き方の違いとして残す
                let written = tag.undrawn.starts_with('&');
                if written {
                    writer.out.push_str(tag.undrawn);
                }
                skips = !written && skips_first_line_break(&tag.name);
                if tag.closed || RawText::of(&tag.name).is_some() {
                    writer.in_line |= !breaks_line(&tag.name);
                } else if is_preformatted(&tag.name) {
                    code += 1;
                }
            }
            Piece::Close { name, raw } => {
                skips = false;
                if wrapped && name == "p" {
                    wrapped = false;
                    writer.end_line();
                    continue;
                }
                writer.tag(&name, raw);
                if is_preformatted(&name) {
                    code = code.saturating_sub(1);
                }
            }
        }
    }
    writer.out
}

// 属性が行の位置だけのタグか (解析が書く段落のタグ。書き手が付けた見た目の属性は落とさない)
fn has_only_lines(tag: &Tag<'_>) -> bool {
    let mut attributes = tag.attributes();
    let first = attributes.next();
    first.is_some_and(|attribute| attribute.name == LINES_ATTRIBUTE) && attributes.next().is_none()
}

// 行の位置の属性を外したタグ
fn without_lines(tag: &Tag<'_>) -> String {
    let mut out = String::with_capacity(tag.raw.len());
    let mut from = 0;
    for attribute in tag.attributes() {
        if attribute.name.eq_ignore_ascii_case(LINES_ATTRIBUTE) {
            out.push_str(tag.raw[from..attribute.range.start].trim_end_matches(is_blank));
            from = attribute.range.end;
        }
    }
    out.push_str(&tag.raw[from..]);
    out
}

// 描かれない空白 (行の頭と終わり、続いたもの) を除きながら書く
struct Writer {
    out: String,
    in_line: bool,
    blank: bool,
}

impl Writer {
    fn text(&mut self, text: &str) {
        for c in text.chars() {
            if is_blank(c) {
                self.blank = self.in_line;
            } else {
                self.flush_blank();
                self.in_line = true;
                self.out.push(c);
            }
        }
    }

    fn tag(&mut self, name: &str, raw: &str) {
        if breaks_line(name) {
            self.end_line();
        } else {
            self.flush_blank();
        }
        self.out.push_str(raw);
    }

    fn flush_blank(&mut self) {
        if std::mem::take(&mut self.blank) {
            self.out.push(' ');
        }
    }

    fn end_line(&mut self) {
        self.blank = false;
        self.in_line = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shapes(body: &str) -> Vec<Shape> {
        let source = format!("---\nmarkdag:\n  icons:\n    gh: ./gh.svg\n---\n{body}");
        let read = ParsedSource::read(&source);
        read.parsed
            .nodes
            .iter()
            .map(|node| Shape::of(&read, node))
            .collect()
    }

    fn last(body: &str) -> Shape {
        shapes(body).pop().expect("ノードがある")
    }

    fn named(text: &str) -> Name {
        Name {
            nameless: None,
            text: text.to_string(),
        }
    }

    fn nameless(kind: ContentKind, text: &str) -> Name {
        Name {
            nameless: Some(kind),
            text: text.to_string(),
        }
    }

    #[test]
    fn task_marks_are_in_neither_the_name_nor_the_body() {
        // {} に記号が入る。どの書き方でも、状態を変えただけなら名前と本体は同じで、記号のない項目とも同じ
        let writings = [
            ("箇条書き", "# R\n\n- {}a **b**\n"),
            ("番号付き", "# R\n\n1. {}a **b**\n"),
            ("途中から始まる番号", "# R\n\n7. {}a **b**\n"),
            ("ゆるいリスト", "# R\n\n- {}a **b**\n\n    続き\n"),
            ("ゆるい番号付き", "# R\n\n1. {}a **b**\n\n    続き\n"),
            ("詳細のある項目", "# R\n\n- {}a **b**\n\n    > d\n"),
            ("見出し", "# R\n\n## {}a **b**\n"),
            ("下線の見出し", "# R\n\n{}a **b**\n---\n"),
            ("詳細のある見出し", "# R\n\n## {}a **b**\n\n> d\n"),
        ];
        for (title, writing) in writings {
            let plain = last(&writing.replace("{}", ""));
            assert_eq!(plain.name, named("a b"), "{title}");
            for mark in ["[ ] ", "[/] ", "[x] ", "[X] ", "[-] ", "[/]\t"] {
                let task = last(&writing.replace("{}", mark));
                assert_eq!(task, plain, "{title} {mark:?}");
            }
        }
    }

    #[test]
    fn a_bracket_that_is_not_the_mark_stays() {
        assert_eq!(last("- [x] [ ] a\n").name, named("[ ] a"));
        assert_eq!(last("- [x] [ ] a\n").body, "[ ] a");
        assert_eq!(last("- [y] a\n").name, named("[y] a"));
        assert_eq!(last("1. [/] [/] a\n").name, named("[/] a"));
        assert_eq!(last("1. 2. a\n").name.text, "2. a");
    }

    // 記号や行の位置と同じ文字が、属性の値や、タグとして読まない文字の中にあっても外さない
    #[test]
    fn values_that_look_like_marks_stay() {
        let details = |html: &str| last(&format!("# R\n> {html}\n")).details;
        let lines_removed = |html: &str| match pieces(html).next() {
            Some(Piece::Open(tag)) => without_lines(&tag),
            piece => panic!("{piece:?}"),
        };
        let tag = |color: &str| format!("<img src=\"/a.png\" alt='tag data-lines=\"{color}\"'>");
        assert_ne!(details(&tag("red")), details(&tag("blue")));
        assert_eq!(details(&tag("red")), Some(tag("red")));
        assert_eq!(
            lines_removed("<p title='a > b' DATA-LINES=1,2 class=\"x\">"),
            "<p title='a > b' class=\"x\">"
        );
        assert_eq!(lines_removed("<p data-lines=\"1,2\">"), "<p>");
        assert_eq!(
            lines_removed("<img data-lines2=\"1\" x-data-lines=\"2\">"),
            "<img data-lines2=\"1\" x-data-lines=\"2\">"
        );
        let text = |color: &str| format!("<textarea><p data-lines=\"{color}\"></textarea>");
        assert_ne!(details(&text("red")), details(&text("blue")));
        let image = last("- [x] <img alt='</svg><p data-lines=\"1\">'> a\n");
        assert_eq!(image, last("- <img alt='</svg><p data-lines=\"1\">'> a\n"));
    }

    // タグとして読まない文字は、空白も書いたまま残る
    #[test]
    fn raw_text_keeps_its_blanks() {
        let details = |html: &str| last(&format!("# R\n> {html}\n")).details;
        for name in ["textarea", "title", "style", "script"] {
            let html = |text: &str| format!("a <{name}>{text}</{name}>  b");
            assert_ne!(details(&html("x  y")), details(&html("x y")), "{name}");
            let spaced = details(&html("x  y").replace("  b", " b"));
            assert_eq!(details(&html("x  y")), spaced, "{name}");
        }
    }

    #[test]
    fn a_blank_line_before_the_details_changes_nothing() {
        let tight = last("- a\n    > d1\n    > d2\n");
        let loose = last("- a\n\n    > d1\n    > d2\n");
        assert_eq!(tight, loose);
        assert_eq!(tight.body, "a");
        assert_eq!(tight.details.as_deref(), Some("<p>d1<br>d2</p>"));
        assert_eq!(last("## a\n> d\n"), last("## a\n\n> d\n"));
        let numbered = last("3. a $x$ :gh:\n    > d\n");
        assert_eq!(numbered, last("3. a $x$ :gh:\n\n    > d\n"));
        assert_eq!(numbered.name, named("a x"));
        // 入れ子の引用も詳細の中に入ったまま
        let nested = last("- a\n    > d1\n    > > d2\n\n    b\n");
        assert_eq!(nested.body, "a<p>b</p>");
        assert_eq!(
            nested.details.as_deref(),
            Some("<p>d1</p><blockquote><p>d2</p></blockquote>")
        );
    }

    #[test]
    fn only_the_first_paragraph_loses_its_wrapper() {
        let shape = last("- a\n  b\n\n    c\n\n    d\n");
        assert_eq!(shape.body, "a<br>b<p>c</p><p>d</p>");
        assert_eq!(shape.name, named("a"));
        // 続きがコードのとき、間の空行があってもなくても同じ
        let code = "    ```js\n    x  y\n    ```\n";
        let tight = last(&format!("- a\n{code}"));
        assert_eq!(tight, last(&format!("- a\n\n{code}")));
        assert_eq!(
            tight.body,
            "a<pre><code class=\"language-js\">x  y\n</code></pre>"
        );
    }

    #[test]
    fn line_positions_and_undrawn_blanks_are_not_compared() {
        assert_eq!(last("# R\n\n\n\n- a  b\n"), last("# R\n- a b\n"));
        assert_eq!(last("# R\n\n- a\n\n    b <!-- 注 -->\n").body, "a<p>b</p>");
        let table = last("# R\n\n| a | b |\n| - | - |\n| c  d | e |\n");
        assert_eq!(table, last("# R\n\n\n|a|b|\n|-|-|\n|c d|e|\n"));
        assert!(!table.body.contains("data-lines"));
        let crlf = last("# R\r\n\r\n- a\r\n  b\r\n");
        assert_eq!(crlf, last("# R\n\n- a\n  b\n"));
    }

    #[test]
    fn nodes_without_a_name_use_their_kind_and_content() {
        assert_eq!(
            last("# R\n\n| a | b |\n| - | - |\n| c | d |\n").name,
            nameless(ContentKind::Table, "a b c d")
        );
        assert_eq!(
            last("# R\n\n```js\nx\ny\n```\n").name,
            nameless(ContentKind::Code, "x y")
        );
        assert_eq!(
            last("# R\n\n![図](a.png)\n").name,
            nameless(ContentKind::Image, "図 a.png")
        );
        assert_eq!(
            last("# R\n\n-\n  ```\n  x\n  ```\n").name,
            nameless(ContentKind::Item, "x")
        );
        assert_eq!(
            last("# R\n\n1. ![図](a.png)\n").name,
            nameless(ContentKind::Item, "図 a.png")
        );
        assert_eq!(
            last("# R\n\n- :gh:\n").name,
            nameless(ContentKind::Item, ":gh:")
        );
        assert_eq!(
            last("# R\n\n## [x] ![図](a.png)\n").name,
            nameless(ContentKind::Heading, "図 a.png")
        );
    }

    #[test]
    fn a_lone_table_or_code_is_not_named_by_the_title() {
        let shape = |body: &str| {
            let source = format!("---\ntitle: 題\nmarkdag:\n---\n{body}");
            let read = ParsedSource::read(&source);
            Shape::of(&read, &read.parsed.nodes[0])
        };
        assert_eq!(
            shape("```\nx\n```\n").name,
            nameless(ContentKind::Code, "x")
        );
        assert_eq!(
            shape("| a |\n| - |\n").name,
            nameless(ContentKind::Table, "a")
        );
        assert_eq!(
            shape("![図](a.png)\n").name,
            nameless(ContentKind::Image, "図 a.png")
        );
    }

    #[test]
    fn a_document_without_the_markdag_key_keeps_quotes_in_the_body() {
        let read = ParsedSource::read("- [/] a\n\n    > d\n");
        let shape = Shape::of(&read, read.parsed.nodes.last().expect("ノードがある"));
        assert_eq!(shape.body, "a<blockquote><p>d</p></blockquote>");
        assert_eq!(shape.details, None);
        assert_eq!(shape.name, named("a"));
    }
}
