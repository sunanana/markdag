// 本文に書いた、字を持つブロック (段落、見出し、コード、HTML、表、区切り線) の並び。図に出ないものと、引用の中のものも、文書の順に全部並べる。
// 書き換えの層が、操作で触らない所の、ブロックの種類と深さ、コードの字、リンクと画像の行き先が変わらないことを確かめるのに使う。
use std::ops::Range;

use comrak::nodes::{AstNode, NodeValue};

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
}

/// 読んだ木の、字を持つブロックの並び。深い入れ子でも再帰しないよう、読むものを積んでたどる
pub(super) fn leaves_of<'a>(document: &'a AstNode<'a>, frontmatter_lines: usize) -> Vec<Leaf> {
    let mut leaves = Vec::new();
    let mut stack = vec![(document, 0, false)];
    while let Some((node, depth, in_item)) = stack.pop() {
        let data = node.data();
        let mut push_children = |depth, in_item| {
            let children =
                std::iter::successors(node.last_child(), |child| child.previous_sibling());
            stack.extend(children.map(|child| (child, depth, in_item)));
        };
        let (kind, text) = match &data.value {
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
            NodeValue::CodeBlock(code) => (LeafKind::Code, ended(&code.literal)),
            NodeValue::HtmlBlock(html) => (LeafKind::Html, trimmed_rows(&html.literal)),
            NodeValue::Heading(_) => (LeafKind::Heading, destinations(node)),
            NodeValue::Table(_) => (LeafKind::Table, destinations(node)),
            NodeValue::ThematicBreak => (LeafKind::Break, String::new()),
            _ => (LeafKind::Text, destinations(node)),
        };
        let line = |line: usize| to_u32(line.saturating_sub(1) + frontmatter_lines);
        let start = line(data.sourcepos.start.line);
        leaves.push(Leaf {
            lines: start..line(data.sourcepos.end.line + 1).max(start + 1),
            kind,
            depth,
            text,
            prose: (kind == LeafKind::Text && !in_item).then(|| prose_of(node)),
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

fn destinations<'a>(block: &'a AstNode<'a>) -> String {
    let mut found = String::new();
    for node in block.descendants() {
        if let NodeValue::Link(link) | NodeValue::Image(link) = &node.data().value {
            found.push_str(&link.url);
            found.push('\n');
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use comrak::Arena;

    use super::super::outline::parse_body;
    use super::*;

    #[test]
    fn leaves_hold_blocks_that_no_node_shows() {
        let body = concat!(
            "# R\n\nhidden [T][s]\n\n- A\n  > ~~~\n  > x\n\n  <div>\n   y\n  </div>\n",
            "- ~~~\n  code\n\n---\n\n| [a](/b) |\n| - |\n\n[s]: /two\n"
        );
        let arena = Arena::new();
        let leaves: Vec<_> = leaves_of(parse_body(&arena, body), 2)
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
}
