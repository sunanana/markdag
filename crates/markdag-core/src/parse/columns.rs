// 解析器 (comrak) が返す文字の位置を、原文の位置に直す。
// comrak は次の所で字や行を取り除いてから文字を読み、位置をその分だけずらして返す。
// - 表のセルと、表のすぐ上に続く段落: `\|` の `\` を落とすので、そのあとの桁が左へずれる
// - 段落と下線の見出しの頭にある、リンクの参照の定義: 定義の行を落とすので、行が上へずれ、桁は落とした行の字下げで数えられる
// - 表の本体の行: 桁が、行の字下げでなく、表の最初の行の字下げで数えられる
// - 引用や項目の印を書かずに続けた行: タブの途中から読むとき、残りの幅の空白を足すので、桁が右へずれる
// 文字の入れ物 (段落、見出し、セル) ごとに、読まれた行と原文の行の対応 (ReadLines) を作り、どの位置もそれで直す。
// ノードの 1 行目を文字として読むために行を書き換えた分は、その前の行と突き合わせて直す (before_rewriting)。
use std::ops::Range;

use comrak::nodes::{AstNode, LineColumn, NodeValue};

use super::definitions::{is_above_table, text_line};
use super::line_starts::{TextStart, containers_of, text_start};

/// 文字の入れ物の、解析器が読んだ行
#[derive(Debug, Default)]
pub(super) struct ReadLines {
    /// lines の最初の行の、解析器の行の番号 (1 始まり)
    first: usize,
    /// 解析器の行の順。空なら、どの位置も原文のまま
    lines: Vec<ReadLine>,
}

#[derive(Debug)]
struct ReadLine {
    /// 原文の行 (1 始まり)
    number: usize,
    /// 原文の行と違う字で読まれた行。同じなら None
    changed: Option<Changed>,
    /// 解析器の桁に足すと、読まれた字の中の桁になる数
    shift: isize,
}

#[derive(Debug)]
struct Changed {
    text: String,
    /// text の 1 バイトごとの、原文の行の中のバイト位置。最後に、終わりの位置を足したもの
    places: Vec<usize>,
}

impl Changed {
    /// 行の range の、読まれた字。dropped は落とした `\` の位置 (昇順)、tab は残りの幅 (added) の空白に替わるタブ
    fn new(line: &str, range: Range<usize>, dropped: &[usize], tab: Option<TextStart>) -> Self {
        let mut text = String::new();
        let mut places = Vec::new();
        for (at, c) in line.get(range.clone()).unwrap_or_default().char_indices() {
            let at = range.start + at;
            if dropped.binary_search(&at).is_ok() {
                continue;
            }
            if let Some(tab) = tab.filter(|tab| tab.byte == at + 1) {
                text.extend(std::iter::repeat_n(' ', tab.added));
                places.extend(std::iter::repeat_n(at, tab.added));
                continue;
            }
            text.push(c);
            places.extend(at..at + c.len_utf8());
        }
        places.push(range.end);
        Changed { text, places }
    }
}

impl ReadLines {
    /// 文字の入れ物の読み方。lines は解析器に渡した本文の行
    pub(super) fn of<'a>(block: &'a AstNode<'a>, lines: &[&str]) -> Self {
        match &block.data().value {
            NodeValue::TableCell => {
                let shift = block.parent().map_or(0, |row| row_shift(row, lines));
                Self::of_cell(block, shift, lines)
            }
            NodeValue::Paragraph if is_above_table(block) => Self::above_table(block, lines),
            NodeValue::Paragraph | NodeValue::Heading(_) => Self::below_definitions(block, lines),
            _ => Self::default(),
        }
    }

    /// 表のセルの読み方。shift は、セルのある行の row_shift
    pub(super) fn of_cell<'a>(cell: &'a AstNode<'a>, shift: isize, lines: &[&str]) -> Self {
        // セルの範囲は、`\` を落とす前の行の桁で付いている
        let position = cell.data().sourcepos;
        let number = position.start.line;
        let line = line_at(lines, number);
        let from = moved(position.start.column, shift).saturating_sub(1);
        let to = moved(position.end.column, shift).min(line.len());
        let dropped = dropped_backslashes(line, from, to);
        let read = if dropped.is_empty() {
            ReadLine {
                number,
                changed: None,
                shift,
            }
        } else {
            ReadLine {
                number,
                changed: Some(Changed::new(line, from..to, &dropped, None)),
                shift: shift - from.cast_signed(),
            }
        };
        Self::unless_plain(number, vec![read])
    }

    fn above_table<'a>(paragraph: &'a AstNode<'a>, lines: &[&str]) -> Self {
        let first = paragraph.data().sourcepos.start.line;
        Self::block_lines(paragraph, first, true, lines)
    }

    fn below_definitions<'a>(block: &'a AstNode<'a>, lines: &[&str]) -> Self {
        let position = block.data().sourcepos;
        let text = text_line(block, lines);
        let mut below = (position.start.line + 1..=position.end.line).map(|n| line_at(lines, n));
        if text == position.start.line && !below.any(|line| line.contains('\t')) {
            return Self::default();
        }
        Self::block_lines(block, text, false, lines)
    }

    // 段落か見出しの行。text は字の残る最初の行、pipes は `\|` の `\` を落として読まれたか
    fn block_lines<'a>(block: &'a AstNode<'a>, text: usize, pipes: bool, lines: &[&str]) -> Self {
        let position = block.data().sourcepos;
        let first = position.start.line;
        let containers = containers_of(block);
        let start_of = |number: usize| {
            if number == first {
                TextStart {
                    byte: position.start.column.saturating_sub(1),
                    added: 0,
                }
            } else {
                text_start(line_at(lines, number), &containers)
            }
        };
        let read = (text..=position.end.line).enumerate().map(|(at, number)| {
            let line = line_at(lines, number);
            let start = start_of(number);
            let tab = (start.added > 0).then_some(start);
            let dropped = if pipes {
                dropped_backslashes(line, 0, line.len())
            } else {
                Vec::new()
            };
            // 桁は、上から数えて同じ番目の行の読み始めから数えられている
            let shift = (start.byte - usize::from(tab.is_some())).cast_signed()
                - start_of(first + at).byte.cast_signed();
            ReadLine {
                number,
                changed: (tab.is_some() || !dropped.is_empty())
                    .then(|| Changed::new(line, 0..line.len(), &dropped, tab)),
                shift,
            }
        });
        Self::unless_plain(first, read.collect())
    }

    // どの行もそのまま読まれていれば、空にする
    fn unless_plain(first: usize, lines: Vec<ReadLine>) -> Self {
        let plain = (lines.iter().enumerate()).all(|(at, line)| {
            line.number == first + at && line.shift == 0 && line.changed.is_none()
        });
        if plain {
            return Self::default();
        }
        ReadLines { first, lines }
    }

    fn line(&self, number: usize) -> Option<&ReadLine> {
        self.lines.get(number.checked_sub(self.first)?)
    }

    /// 解析器の行 (1 始まり) の、読まれた字
    pub(super) fn text<'l>(&'l self, lines: &[&'l str], number: usize) -> &'l str {
        match self.line(number) {
            Some(line) => match &line.changed {
                Some(changed) => &changed.text,
                None => line_at(lines, line.number),
            },
            None => line_at(lines, number),
        }
    }

    /// 解析器の位置の、読まれた字 (text) の中のバイト位置
    pub(super) fn byte(&self, at: LineColumn) -> usize {
        let shift = self.line(at.line).map_or(0, |line| line.shift);
        moved(at.column, shift).saturating_sub(1)
    }

    /// 解析器の行と、読まれた字の中のバイト位置の、原文の行 (1 始まり) とバイト位置
    pub(super) fn written(&self, number: usize, byte: usize) -> (usize, usize) {
        let Some(line) = self.line(number) else {
            return (number, byte);
        };
        let place = line.changed.as_ref().map(|changed| {
            let places = &changed.places;
            places.get(byte).or(places.last()).copied()
        });
        (line.number, place.flatten().unwrap_or(byte))
    }
}

/// 表の本体の行の、解析器の桁に足す数。見出しの行はずれない
pub(super) fn row_shift<'a>(row: &'a AstNode<'a>, lines: &[&str]) -> isize {
    let data = row.data();
    let (NodeValue::TableRow(false), Some(table)) = (&data.value, row.parent()) else {
        return 0;
    };
    let line = line_at(lines, data.sourcepos.start.line);
    let start = text_start(line, &containers_of(row)).byte + 1;
    start.cast_signed() - table.data().sourcepos.start.column.cast_signed()
}

/// 書き換えて読んだ行 (read) の中のバイト位置の、書き換える前の行 (written) でのバイト位置。
/// 書き換えは、ブロックの書き始めの前に `\` を足すことと、続く空白を減らすことだけ
pub(super) fn before_rewriting(written: &str, read: &str, byte: usize) -> usize {
    if written == read {
        return byte;
    }
    let rest = |at: usize| written.get(at..).unwrap_or_default();
    let mut at = 0;
    for (index, c) in read.char_indices() {
        if !matches!(c, ' ' | '\t') {
            at = written.len() - rest(at).trim_start_matches([' ', '\t']).len();
        }
        if index >= byte {
            return at;
        }
        let same = |next: &char| *next == c || (c == ' ' && *next == '\t');
        // 合わない字は、足した `\`
        at += rest(at)
            .chars()
            .next()
            .filter(same)
            .map_or(0, char::len_utf8);
    }
    written.len()
}

fn moved(column: usize, shift: isize) -> usize {
    column.saturating_add_signed(shift)
}

/// 本文の行 (1 始まり)。ない行は空
pub(super) fn line_at<'l>(lines: &[&'l str], number: usize) -> &'l str {
    let line = number.checked_sub(1).and_then(|index| lines.get(index));
    line.copied().unwrap_or_default()
}

// 行の from から to までのうち、comrak が落とす `\` (直後が `|` のもの) のバイト位置。
// comrak と同じく前から読み、`\` は次の 1 字と対にする。だから `\\|` の `\` は落とされず、`\\\|` は 3 つ目だけが落とされる
fn dropped_backslashes(line: &str, from: usize, to: usize) -> Vec<usize> {
    let mut found = Vec::new();
    let mut backslash = None;
    // TODO(port): Rust 側の不到達 (comrak の桁が文字の境界でない)。その場合は落としたものがないとみなす
    for (at, c) in line.get(from..to).unwrap_or_default().char_indices() {
        match backslash.take() {
            Some(before) if c == '|' => found.push(from + before),
            Some(_) => {}
            None if c == '\\' => backslash = Some(at),
            None => {}
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dropped_backslashes_pair_from_the_front() {
        for (line, found) in [
            (r"a \| b", vec![2]),
            (r"\|\|", vec![0, 2]),
            (r"a \\| b", vec![]),
            (r"a \\\| b", vec![4]),
            (r"あ \| い", vec![4]),
            (r"a \", vec![]),
        ] {
            assert_eq!(dropped_backslashes(line, 0, line.len()), found, "{line}");
        }
        assert_eq!(dropped_backslashes(r"\| \| \|", 2, 5), [3]);
    }

    #[test]
    fn rewritten_lines_map_back_to_what_was_written() {
        for (written, read) in [
            ("- > a", r"- \> a"),
            ("- ``` a", r"- \`\`\` a"),
            ("- * * * ", r"- \* \* \* "),
            ("-     a", "- a"),
            ("-\t\ta", "- a"),
            ("-\t\t \t> a", "-  \t\\> a"),
            (r"-      \# a", r"-  \# a"),
            ("  --- | :a", r"  \--- | :a"),
            ("- あ > a", "- あ > a"),
        ] {
            let place = |line: &str| line.find('a').unwrap_or(line.len());
            assert_eq!(
                before_rewriting(written, read, place(read)),
                place(written),
                "{written:?}"
            );
        }
        assert_eq!(before_rewriting("- > a", r"- \> a", 99), 5);
    }
}
