// 本文に書いた、字を持つブロック (段落、見出し、コード、HTML、表、区切り線) の並び。図に出ないものと、引用の中のものも、文書の順に全部並べる。
// 書き換えの層が、操作で触らない所の、ブロックの種類と深さ、コードの字、リンクと画像の行き先が変わらないことを確かめるのに使う。
use std::cell::OnceCell;
use std::collections::HashMap;
use std::ops::Range;
use std::sync::LazyLock;

use comrak::nodes::{AstNode, NodeValue};
use regex::Regex;

use crate::model::util::to_u32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LeafKind {
    Text,
    Heading,
    Code,
    Html,
    Table,
    Break,
}

/// 字を持つブロック 1 つ
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Leaf {
    /// 原文の行 (文書の全体での添字)。閉じのない囲みのコードでは、終わりが短いことがある
    pub(crate) lines: Range<u32>,
    pub(crate) kind: LeafKind,
    /// 入っている項目と引用の数
    pub(crate) depth: u32,
    /// コードは、末尾の改行まで含めた字の全部。HTML は、行ごとに前後の空白を除いた字。ほかは、リンクと画像の行き先を 1 行に 1 つずつ
    pub(crate) text: String,
    /// 項目の外の段落の字 (間の空白は 1 つにそろえる)。図に出ないことがあり、ノードの中身では比べられない
    pub(crate) prose: Option<String>,
    /// 中のリンクと画像 (書いた順)。HTML で書いた `<a …>` と `<img …>` も入る
    pub(crate) links: Vec<LeafLink>,
}

/// 字の中のリンクか画像 1 つ
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LeafLink {
    /// 行き先。HTML で書いたものは、開きのタグの字 (行ごとに前後の空白を除く)
    pub(crate) target: String,
    pub(crate) is_image: bool,
    pub(crate) is_html: bool,
    /// 始まる行 (ブロックの 1 行目が 0)
    pub(crate) row: u32,
    /// 原文の始まる行の中の、始まりのバイトの位置
    pub(crate) column: usize,
}

/// 本文 text を読んだ木の、字を持つブロックの並び。深い入れ子でも再帰しないよう、読むものを積んでたどる
pub(super) fn leaves_of<'a>(
    document: &'a AstNode<'a>,
    text: &str,
    frontmatter_lines: usize,
) -> Vec<Leaf> {
    let mut leaves = Vec::new();
    // HTML のブロックがあるときだけ分ける
    let rows: OnceCell<Vec<&str>> = OnceCell::new();
    let mut stack = vec![(document, 0, false)];
    while let Some((node, depth, in_item)) = stack.pop() {
        let data = node.data();
        let mut push_children = |depth, in_item| {
            let children =
                std::iter::successors(node.last_child(), |child| child.previous_sibling());
            stack.extend(children.map(|child| (child, depth, in_item)));
        };
        let (kind, literal) = match &data.value {
            NodeValue::Document | NodeValue::List(_) => {
                push_children(depth, in_item);
                continue;
            }
            NodeValue::Item(_) => {
                push_children(depth + 1, true);
                continue;
            }
            NodeValue::BlockQuote => {
                push_children(depth + 1, in_item);
                continue;
            }
            NodeValue::CodeBlock(code) => (LeafKind::Code, Some(ended(&code.literal))),
            NodeValue::HtmlBlock(html) => (LeafKind::Html, Some(trimmed_rows(&html.literal))),
            NodeValue::Heading(_) => (LeafKind::Heading, None),
            NodeValue::Table(_) => (LeafKind::Table, None),
            NodeValue::ThematicBreak => (LeafKind::Break, None),
            _ => (LeafKind::Text, None),
        };
        let links = match &data.value {
            NodeValue::CodeBlock(_) => Vec::new(),
            NodeValue::HtmlBlock(html) => {
                let rows = rows.get_or_init(|| text.split('\n').collect());
                html_links_of(
                    &html.literal,
                    rows.get(data.sourcepos.start.line.saturating_sub(1)..)
                        .unwrap_or_default(),
                )
            }
            _ => links_of(node),
        };
        let line = |line: usize| to_u32(line.saturating_sub(1) + frontmatter_lines);
        let start = line(data.sourcepos.start.line);
        leaves.push(Leaf {
            lines: start..line(data.sourcepos.end.line + 1).max(start + 1),
            kind,
            depth,
            text: literal.unwrap_or_else(|| destinations(&links)),
            prose: (kind == LeafKind::Text && !in_item).then(|| prose_of(node)),
            links,
        });
    }
    leaves
}

// 改行のない終わりは、文書が改行なしで終わっているだけなので、改行で終わる形にそろえる
fn ended(code: &str) -> String {
    let end = if code.is_empty() || code.ends_with('\n') {
        ""
    } else {
        "\n"
    };
    format!("{code}{end}")
}

fn prose_of<'a>(block: &'a AstNode<'a>) -> String {
    let mut found = String::new();
    for node in block.descendants() {
        match &node.data().value {
            NodeValue::Text(text) => found.push_str(text),
            NodeValue::Code(code) => found.push_str(&code.literal),
            NodeValue::HtmlInline(html) => found.push_str(html),
            NodeValue::SoftBreak | NodeValue::LineBreak => found.push(' '),
            _ => {}
        }
    }
    // 文書の先頭に上がった行の頭の U+FEFF は、BOM として外れる
    let words: Vec<&str> = found
        .trim_start_matches('\u{FEFF}')
        .split_whitespace()
        .collect();
    words.join(" ")
}

fn trimmed_rows(html: &str) -> String {
    let rows: Vec<&str> = html.trim().split('\n').map(str::trim).collect();
    rows.join("\n")
}

fn links_of<'a>(block: &'a AstNode<'a>) -> Vec<LeafLink> {
    let first = block.data().sourcepos.start.line;
    let links = block.descendants().filter_map(|node| {
        let data = node.data();
        let (target, is_image, is_html) = match &data.value {
            NodeValue::Link(link) => (link.url.clone(), false, false),
            NodeValue::Image(link) => (link.url.clone(), true, false),
            NodeValue::HtmlInline(tag) => (trimmed_rows(tag), is_image_tag(tag)?, true),
            _ => return None,
        };
        let start = data.sourcepos.start;
        Some(LeafLink {
            target,
            is_image,
            is_html,
            row: to_u32(start.line.saturating_sub(first)),
            column: start.column.saturating_sub(1),
        })
    });
    links.collect()
}

// 生の HTML が `<a …>` なら false、`<img …>` なら true。ほかの要素、閉じのタグ、コメントは None
fn is_image_tag(tag: &str) -> Option<bool> {
    let is_end = |c: char| c.is_ascii_whitespace() || matches!(c, '/' | '>');
    let name = tag.strip_prefix('<')?.split(is_end).next()?;
    match name.to_ascii_lowercase().as_str() {
        "a" => Some(false),
        "img" => Some(true),
        _ => None,
    }
}

// コメントか、開きのタグ。閉じないコメントは終わりまで続く (そうしないと、並んだ `<!--` のたびに終わりまで探す)
static HTML_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"<!--(?:-?>|(?s:.)*?(?:-->|\z))|<[A-Za-z](?:"[^"]*"|'[^']*'|[^>"'])*>"#)
        .expect("固定の正規表現")
});

// HTML のブロックの字 html の中の `<a …>` と `<img …>`。rows は、ブロックの 1 行目からの本文の行。
// ブロックの字は行の頭の字下げや `>` を除いてあるので、行の中の位置は行末から数える
fn html_links_of(html: &str, rows: &[&str]) -> Vec<LeafLink> {
    let mut links = Vec::new();
    // 読み終えた所と、そこの行の番号と終わり
    let (mut passed, mut row, mut row_end) = (0, 0, None);
    for tag in HTML_TAG.find_iter(html) {
        let Some(is_image) = is_image_tag(tag.as_str()) else {
            continue;
        };
        let breaks = html[passed..tag.start()].matches('\n').count();
        passed = tag.start();
        if breaks > 0 {
            row += breaks;
            row_end = None;
        }
        let row_end = *row_end.get_or_insert_with(|| {
            let rest = html[passed..].find('\n');
            rest.map_or(html.len(), |rest| passed + rest)
        });
        links.push(LeafLink {
            target: trimmed_rows(tag.as_str()),
            is_image,
            is_html: true,
            row: to_u32(row),
            column: (rows.get(row)).map_or(0, |row| row.len().saturating_sub(row_end - passed)),
        });
    }
    links
}

/// リンクの始まりの位置を、読むために字を替えた行のものから、原文の行のものに直す。
/// body は、字を替える前の本文。grown は、行の頭を文字に読ませるために書き足した行 (本文での添字) と、増えたバイトの数
pub(super) fn place_in_source(
    leaves: &mut [Leaf],
    frontmatter_lines: usize,
    body: &str,
    grown: &HashMap<usize, isize>,
) {
    // NUL は、読むときに 3 バイトの字に替わる
    let has_nul = body.contains('\0');
    if !has_nul && grown.is_empty() {
        return;
    }
    let body = if has_nul {
        body.replace("\r\n", "\n")
    } else {
        String::new()
    };
    let rows: Vec<&str> = body.split(['\n', '\r']).collect();
    for leaf in leaves {
        let first = (leaf.lines.start as usize).saturating_sub(frontmatter_lines);
        for links in leaf.links.chunk_by_mut(|a, b| a.row == b.row) {
            let row = links
                .first()
                .map_or(first, |link| first + link.row as usize);
            let nuls = rows.get(row).map(|text| text.match_indices('\0'));
            let nuls: Vec<usize> = (nuls.into_iter().flatten().enumerate())
                .map(|(count, (at, _))| at + count * NUL_GROWTH)
                .collect();
            let grown = grown.get(&row).copied().unwrap_or_default();
            for link in links {
                let column = link.column.saturating_add_signed(-grown);
                let before = nuls.partition_point(|at| *at < column);
                link.column = column - before * NUL_GROWTH;
            }
        }
    }
}

// NUL (1 バイト) を U+FFFD に替えて増えるバイトの数
const NUL_GROWTH: usize = '\u{FFFD}'.len_utf8() - 1;

fn destinations(links: &[LeafLink]) -> String {
    let written = links.iter().filter(|link| !link.is_html);
    written.map(|link| format!("{}\n", link.target)).collect()
}

#[cfg(test)]
mod tests {
    use comrak::Arena;

    use indexmap::IndexMap;

    use super::super::outline::{build_outline, parse_body};
    use super::*;

    #[test]
    fn leaves_hold_blocks_that_no_node_shows() {
        let body = concat!(
            "# R\n\nhidden [T][s]\n\n- A\n  > ~~~\n  > x\n\n  <div>\n   y\n  </div>\n",
            "- ~~~\n  code\n\n---\n\n| [a](/b) |\n| - |\n\n[s]: /two\n"
        );
        let arena = Arena::new();
        let leaves: Vec<_> = leaves_of(parse_body(&arena, body), body, 2)
            .into_iter()
            .map(|leaf| (leaf.lines.start, leaf.kind, leaf.depth, leaf.text))
            .collect();
        let expected = [
            (2, LeafKind::Heading, 0, ""),
            (4, LeafKind::Text, 0, "/two\n"),
            (6, LeafKind::Text, 1, ""),
            (7, LeafKind::Code, 2, "x\n"),
            (10, LeafKind::Html, 1, "<div>\ny\n</div>"),
            (13, LeafKind::Code, 1, "code\n\n"),
            (16, LeafKind::Break, 0, ""),
            (18, LeafKind::Table, 0, "/b\n"),
        ]
        .map(|(line, kind, depth, text)| (line, kind, depth, text.to_string()));
        assert_eq!(leaves, expected);
    }
    #[test]
    fn links_tell_where_they_start() {
        let body = concat!(
            "# [h](/h) ![i](/i)\n\n- [x] 日 [a](/a)\n  b [![c](/c)](/d)\n- 1. > q <https://e.f>\n",
            "\n[r]\n\n[r]: /r\n"
        );
        let rows: Vec<&str> = body.split('\n').collect();
        let arena = Arena::new();
        let leaves = leaves_of(parse_body(&arena, body), body, 0);
        let links: Vec<_> = (leaves.iter())
            .flat_map(|leaf| leaf.links.iter().map(move |link| (leaf, link)))
            .map(|(leaf, link)| {
                let row = rows[(leaf.lines.start + link.row) as usize];
                (link.target.as_str(), link.is_image, &row[link.column..])
            })
            .collect();
        let expected = [
            ("/h", false, "[h](/h) ![i](/i)"),
            ("/i", true, "![i](/i)"),
            ("/a", false, "[a](/a)"),
            ("/d", false, "[![c](/c)](/d)"),
            ("/c", true, "![c](/c)](/d)"),
            ("https://e.f", false, "<https://e.f>"),
            ("/r", false, "[r]"),
        ];
        assert_eq!(links, expected);
    }

    #[test]
    fn html_links_tell_what_is_written_and_where_they_start() {
        let body = concat!(
            "- n <a href=\"/a\">x</a> <A\n  href=\"/b\">y</a> \0<img\n    src=/c> <b> <a-b> <abbr>\n",
            "  > <a>z</a>\n\n  > <div>\n  >  日<a title=\">\" href=\"/d\"> <!-- <a href=\"/no\"> -->\n",
            "  >\t<img\n  >   src=\"/e\"/><a href=/f>\n\n`<a>` <!-- <img> --> \\<a>\n"
        );
        let rows: Vec<&str> = body.split('\n').collect();
        let arena = Arena::new();
        let outline = build_outline(&arena, body, 0, None, false, &IndexMap::new());
        let links: Vec<_> = (outline.leaves.iter())
            .flat_map(|leaf| leaf.links.iter().map(move |link| (leaf, link)))
            .map(|(leaf, link)| {
                assert!(link.is_html);
                let row = rows[(leaf.lines.start + link.row) as usize];
                let rest = row.get(link.column..).unwrap_or("(字の途中)");
                (link.target.as_str(), link.is_image, rest)
            })
            .collect();
        let expected = [
            ("<a href=\"/a\">", false, "<a href=\"/a\">x</a> <A"),
            ("<A\nhref=\"/b\">", false, "<A"),
            ("<img\nsrc=/c>", true, "<img"),
            ("<a>", false, "<a>z</a>"),
            (
                "<a title=\">\" href=\"/d\">",
                false,
                "<a title=\">\" href=\"/d\"> <!-- <a href=\"/no\"> -->",
            ),
            ("<img\nsrc=\"/e\"/>", true, "<img"),
            ("<a href=/f>", false, "<a href=/f>"),
        ];
        assert_eq!(links, expected);
    }

    #[test]
    fn links_behind_an_escaped_block_start_where_the_source_has_them() {
        // 項目の 1 行目がブロックの書き始めなら、行の頭に字を足して読む
        let body =
            "# R\n- # n [a](/a)\n- > \0[b](/b)\n- -     [c](/c)\n- 1. [d](/d)\n- *** [e](/e)\n";
        let rows: Vec<&str> = body.split('\n').collect();
        let arena = Arena::new();
        let outline = build_outline(&arena, body, 0, None, true, &IndexMap::new());
        let links: Vec<_> = (outline.leaves.iter())
            .flat_map(|leaf| leaf.links.iter().map(move |link| (leaf, link)))
            .map(|(leaf, link)| {
                let row = rows[(leaf.lines.start + link.row) as usize];
                row.get(link.column..).unwrap_or("(字の途中)")
            })
            .collect();
        assert_eq!(
            links,
            ["[a](/a)", "[b](/b)", "[c](/c)", "[d](/d)", "[e](/e)"]
        );
    }

    #[test]
    fn links_beside_a_nul_start_where_the_source_has_them() {
        // 読むときに NUL は 3 バイトの字に替わるが、位置は原文のもの
        let body = "- \0\0a [b](/b)\0 \u{FFFD}[c](/c)\r\n  \0![d](/d)\n- [e](/e)\0\n";
        let rows: Vec<&str> = body.split('\n').collect();
        let arena = Arena::new();
        let outline = build_outline(&arena, body, 0, None, false, &IndexMap::new());
        let links: Vec<_> = (outline.leaves.iter())
            .flat_map(|leaf| leaf.links.iter().map(move |link| (leaf, link)))
            .map(|(leaf, link)| {
                let row = rows[(leaf.lines.start + link.row) as usize];
                row.get(link.column..).unwrap_or("(字の途中)")
            })
            .collect();
        let expected = [
            "[b](/b)\0 \u{FFFD}[c](/c)\r",
            "[c](/c)\r",
            "![d](/d)",
            "[e](/e)\0",
        ];
        assert_eq!(links, expected);
    }
}
