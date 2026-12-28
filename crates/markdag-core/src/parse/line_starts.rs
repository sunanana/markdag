// 引用と項目の中の段落の、続きの行の読み始め。
// 解析器 (comrak) は、行ごとに読み始めた桁を外に出さないので、同じ数え方で原文の行から求める。
use std::borrow::Cow;

use comrak::nodes::{AstNode, NodeValue};

/// 行の頭に印か字下げを要る入れ物
#[derive(Debug, Clone, Copy)]
pub(super) enum Container {
    Quote,
    /// 項目。中身の始まる幅 (字下げ + 印 + あとの空白)
    Item(usize),
}

/// ブロックを囲む入れ物 (外側から)
pub(super) fn containers_of<'a>(block: &'a AstNode<'a>) -> Vec<Container> {
    let around = block.ancestors().skip(1);
    let mut found: Vec<Container> = around
        .filter_map(|node| match &node.data().value {
            NodeValue::BlockQuote => Some(Container::Quote),
            NodeValue::Item(item) => Some(Container::Item(item.marker_offset + item.padding)),
            _ => None,
        })
        .collect();
    found.reverse();
    found
}

// 行の読み始め。タブは 4 桁ごとの位置まで進む
struct Cursor<'s> {
    line: &'s str,
    byte: usize,
    column: usize,
    /// タブの途中で止まっているか (byte はそのタブ)
    inside_tab: bool,
}

impl Cursor<'_> {
    fn next(&self) -> Option<u8> {
        self.line.as_bytes().get(self.byte).copied()
    }

    // 続く空白のあとのバイト位置と、そこまでの幅
    fn blank(&self) -> (usize, usize) {
        let (mut byte, mut column) = (self.byte, self.column);
        for c in self.line.as_bytes().iter().skip(self.byte) {
            match c {
                b' ' => column += 1,
                b'\t' => column += 4 - column % 4,
                _ => break,
            }
            byte += 1;
        }
        (byte, column - self.column)
    }

    // 止まった所から、空白ごと読む
    fn rest(&self) -> TextStart {
        if self.inside_tab {
            TextStart {
                byte: self.byte + 1,
                added: 4 - self.column % 4,
            }
        } else {
            TextStart {
                byte: self.byte,
                added: 0,
            }
        }
    }

    // 幅の分だけ進む。タブの途中で止まるときは、タブを残す
    fn advance(&mut self, width: usize) {
        let end = self.column + width;
        while self.column < end {
            let step = if self.next() == Some(b'\t') {
                4 - self.column % 4
            } else {
                1
            };
            self.inside_tab = self.column + step > end;
            if self.inside_tab {
                self.column = end;
                return;
            }
            self.column += step;
            self.byte += 1;
        }
    }
}

/// 解析器が段落の行を読み始める所
#[derive(Debug, Clone, Copy)]
pub(super) struct TextStart {
    pub(super) byte: usize,
    /// 読んだ字の頭に足した空白の数。0 でなければ、byte のすぐ前がそのタブ
    pub(super) added: usize,
}

/// 解析器が、入れ物の中の段落の続きの行を読み始める所。入れ物の印がそろった行は、最初の空白でない字から読まれる。
/// 途中までしかない行 (印を書かずに続けた行) は、そろった所のすぐあとから、空白ごと読まれる。タブの途中なら、
/// タブのあとから読み、タブの残りの幅を空白にして頭に足す
pub(super) fn text_start(line: &str, containers: &[Container]) -> TextStart {
    let mut cursor = Cursor {
        line,
        byte: 0,
        column: 0,
        inside_tab: false,
    };
    for container in containers {
        let (text, indent) = cursor.blank();
        match *container {
            Container::Quote if indent <= 3 && line.as_bytes().get(text) == Some(&b'>') => {
                cursor.advance(indent + 1);
                if matches!(cursor.next(), Some(b' ' | b'\t')) {
                    cursor.advance(1);
                }
            }
            Container::Item(width) if indent >= width => cursor.advance(width),
            _ => return cursor.rest(),
        }
    }
    TextStart {
        byte: cursor.blank().0,
        added: 0,
    }
}

/// 入れ物の印と字下げを途中までしか書いていない、段落の続きの行。書き足すと、全部そろった行になるもの
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LazyLine {
    /// 行の中の、書いてある字の始まり (バイトの位置)
    pub(crate) start: usize,
    /// 字の前に書く、入れ物の印と字下げの全部
    pub(crate) prefix: String,
    /// 解析器が、字の前に読む空白。コードの中では、コードの字になる
    pub(crate) spaces: String,
}

/// 段落の続きの行 line が、入れ物の印と字下げを途中までしか書いていなければ、書き足すもの
pub(super) fn lazy_line(line: &str, containers: &[Container]) -> Option<LazyLine> {
    let mut cursor = Cursor {
        line,
        byte: 0,
        column: 0,
        inside_tab: false,
    };
    let is_whole = containers.iter().all(|container| {
        let (text, indent) = cursor.blank();
        match *container {
            Container::Quote if indent <= 3 && line.as_bytes().get(text) == Some(&b'>') => {
                cursor.advance(indent + 1);
                if matches!(cursor.next(), Some(b' ' | b'\t')) {
                    cursor.advance(1);
                }
                true
            }
            Container::Item(width) if indent >= width => {
                cursor.advance(width);
                true
            }
            _ => false,
        }
    });
    if is_whole {
        return None;
    }
    let prefix = containers.iter().map(|container| match container {
        Container::Quote => "> ".to_string(),
        Container::Item(width) => " ".repeat(*width),
    });
    let (start, from) = (cursor.blank().0, cursor.rest());
    let spaces = line.get(from.byte..start).unwrap_or_default();
    Some(LazyLine {
        start,
        prefix: prefix.collect(),
        spaces: format!("{}{spaces}", " ".repeat(from.added)),
    })
}

/// 解析器が段落の続きの行として読む字
pub(super) fn read_text<'l>(line: &'l str, containers: &[Container]) -> Cow<'l, str> {
    let start = text_start(line, containers);
    let rest = line.get(start.byte..).unwrap_or_default();
    if start.added == 0 {
        return Cow::Borrowed(rest);
    }
    Cow::Owned(format!("{}{rest}", " ".repeat(start.added)))
}

#[cfg(test)]
mod tests {
    use comrak::Arena;

    use super::super::outline::parse_body;
    use super::*;

    // 解析器が行ごとに付けた桁と、読み始めの計算が合う
    #[test]
    fn text_start_matches_the_parser() {
        let mut seen = 0;
        let heads = [
            "", "- ", "1.  ", "> ", ">", "- > ", "> - ", "> > ", "- - ", "-\t", ">\t",
        ];
        let nexts = [
            "", " ", "  ", "    ", "\t", "> ", ">", ">  ", " > ", ">\t", "  > ", "  >   ", "> > ",
            "> >\t", ">   ", "     > ", "\t> ", "\t\t",
        ];
        for head in heads {
            for next in nexts {
                let body = format!("{head}甲\n{next}乙\n{next}丙\n");
                let lines: Vec<&str> = body.split('\n').collect();
                let arena = Arena::new();
                let document = parse_body(&arena, &body);
                for block in document.descendants() {
                    if !matches!(block.data().value, NodeValue::Paragraph) {
                        continue;
                    }
                    let first = block.data().sourcepos.start.line;
                    let containers = containers_of(block);
                    for child in block.children() {
                        let at = child.data().sourcepos.start;
                        if !matches!(child.data().value, NodeValue::Text(_)) || at.line == first {
                            continue;
                        }
                        let line = lines[at.line - 1];
                        let start = text_start(line, &containers);
                        let rest = line.get(start.byte..).expect("文字の境界");
                        let blank = rest.len() - rest.trim_start_matches([' ', '\t']).len();
                        let read = start.byte + start.added + blank + 1;
                        assert_eq!(read, at.column, "{body:?}");
                        seen += 1;
                    }
                }
            }
        }
        assert!(seen > 150, "{seen}");
    }
}
