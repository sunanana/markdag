// 本文に書いたブロックと参照の定義の、原文での場所。図に出ない段落や HTML も含めて、項目と、文書か項目の直下のブロックを文書の順に並べる。
// 図の木は、段落の場所も、参照の定義の行も持たない。書き換えの層が、隣り合う行が 1 つのブロックに読まれるかと、
// 項目の外にあるのに字下げの深いブロックと、消す部分にある定義を見つけるのに使う。
use std::ops::Range;

use comrak::Arena;
use comrak::nodes::{AstNode, NodeValue};
use indexmap::IndexMap;

use super::definitions::{definition_counts, text_line};
use super::document::{probe_frontmatter, read_frontmatter, strip_annotations};
use super::line_starts::{Container, LazyLine, containers_of, lazy_line, read_text};
use super::mark_lines::{Filler, is_filled, without_fillers};
use super::outline::{OutlineBody, normalize_source, parse_body, parse_outline_body};
use crate::model::util::{js_slice, to_u32};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WrittenKind {
    /// リストの項目。どのリストに入っているか
    Item {
        list: usize,
    },
    /// 字下げのコード
    IndentedCode,
    /// 囲みのコード。囲みの字と、その数、閉じの行があるか
    FencedCode {
        fence: u8,
        count: usize,
        closed: bool,
    },
    /// HTML のブロック
    Html,
    Paragraph,
    /// 引用
    Quote,
    /// それ以外 (見出し、表、区切り線)
    Other,
}

/// 項目か、文書か項目の直下のブロック
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct WrittenBlock {
    /// 原文の行 (0 始まり。最後の空でない行の次まで)
    pub(crate) lines: Range<u32>,
    pub(crate) kind: WrittenKind,
    /// 入っている項目 (並びの添字)。文書の直下なら None
    pub(crate) holder: Option<usize>,
    /// 入っている項目の中身が始まる桁 (文書の直下なら 0)
    pub(crate) column: usize,
    /// コードの、読んだ字の行ごとの頭の空白。コードでなければ空。タブが桁の途中で切れる行は、原文の桁から数えた空白と合わないことがある
    pub(crate) spaces: Vec<String>,
}

/// 参照の定義 1 つ
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct WrittenDefinition {
    pub(crate) lines: Range<u32>,
    /// 書いた名前 (`[` と `]` の間)
    pub(crate) label: String,
    /// 同じ名前に読まれる定義のうち、最初のもの (並びの添字)。リンク先は、最初のものの行き先
    pub(crate) first: usize,
    /// 字下げと印を除いた行
    pub(crate) text: Vec<String>,
    /// 入っている項目 (ブロックの並びの添字)。文書の直下なら None
    pub(crate) holder: Option<usize>,
    pub(crate) in_quote: bool,
    /// ひと続きの行に書いた定義に共通の番号
    pub(crate) run: usize,
}

#[derive(Debug, Default)]
pub(crate) struct WrittenBody {
    pub(crate) blocks: Vec<WrittenBlock>,
    pub(crate) definitions: Vec<WrittenDefinition>,
    /// 引用と項目の印や字下げを省いた、段落の続きの行 (引用の中のものも。行の順)。段落のすぐ下に続く表の見出しの行も
    pub(crate) lazy_lines: Vec<(u32, LazyLine)>,
}

/// 原文 (frontmatter を含む) を解析と同じ決まりで読んだ、ブロックと定義の場所
pub(crate) fn written_body(source: &str) -> WrittenBody {
    let extracted = probe_frontmatter(source).extracted;
    let (text, marks) = if extracted {
        let stripped = strip_annotations(source);
        (stripped.text, stripped.marks)
    } else {
        (source.to_string(), IndexMap::new())
    };
    let (body, frontmatter_lines) = match read_frontmatter(&text) {
        Some(info) => (js_slice(&text, info.offset, text.len()), info.lines),
        None => (text.as_str(), 0),
    };
    let body = normalize_source(body);
    let arena = Arena::new();
    let OutlineBody {
        document,
        text,
        fillers,
        ..
    } = parse_outline_body(&arena, &body, extracted, &marks, frontmatter_lines);
    let text = without_fillers(text, &fillers);
    let lines: Vec<&str> = text.split('\n').collect();
    let mut reader = Reader {
        lines: &lines,
        fillers: &fillers,
        frontmatter_lines,
        lists: 0,
        contents: vec![None; lines.len()],
        in_blocks: vec![false; lines.len()],
        runs: 0,
        insides: Vec::new(),
        found: WrittenBody::default(),
    };
    reader.read(document);
    reader.definitions_outside_blocks();
    let WrittenBody {
        blocks,
        mut definitions,
        lazy_lines,
    } = reader.found;
    definitions.sort_by_key(|definition| definition.lines.start);
    let firsts = same_names(&definitions);
    for (definition, first) in definitions.iter_mut().zip(firsts) {
        definition.first = first;
    }
    WrittenBody {
        blocks,
        definitions,
        lazy_lines,
    }
}

const NAME: &str = "markdag-name-";

// 定義ごとの、同じ名前に読まれる最初の定義 (並びの添字)。名前の比べ方は解析器のものなので、行き先を番号に替えた定義と、
// その名前だけのリンクを並べて読ませ、リンク先の番号を見る
fn same_names(definitions: &[WrittenDefinition]) -> Vec<usize> {
    let mut firsts: Vec<usize> = (0..definitions.len()).collect();
    if definitions.len() < 2 {
        return firsts;
    }
    let mut text = String::new();
    for (index, definition) in definitions.iter().enumerate() {
        text += &format!("[{}]: {NAME}{index}\n\n", definition.label);
    }
    for (index, definition) in definitions.iter().enumerate() {
        text += &format!("[{index}](.) [{}]\n\n", definition.label);
    }
    let arena = Arena::new();
    for paragraph in parse_body(&arena, &text).children() {
        let mut links = paragraph
            .children()
            .filter_map(|child| match &child.data().value {
                NodeValue::Link(link) => Some((child, link.url.clone())),
                _ => None,
            });
        let index = links
            .next()
            .and_then(|(link, _)| match &link.first_child()?.data().value {
                NodeValue::Text(text) => text.parse::<usize>().ok(),
                _ => None,
            });
        let first = links
            .next()
            .and_then(|(_, url)| url.strip_prefix(NAME)?.parse().ok());
        if let (Some(index), Some(first)) = (index, first)
            && let Some(slot) = firsts.get_mut(index)
        {
            *slot = first;
        }
    }
    firsts
}

/// 書いた定義の名前 (`[` のあとから、`\` で逃がしていない最初の `]` の前まで) の長さ
pub(crate) fn label_length(written: &str) -> usize {
    let mut escaped = false;
    let end = written.char_indices().skip(1).find(|(_, c)| {
        let ends = *c == ']' && !escaped;
        escaped = *c == '\\' && !escaped;
        ends
    });
    end.map_or(0, |(end, _)| end - 1)
}

// 行の、後ろの rest バイトの前までの幅 (タブは 4 桁ごと)
fn column_of(line: &str, rest: usize) -> usize {
    let head = line.get(..line.len() - rest).unwrap_or_default();
    head.chars().fold(0, |column, c| match c {
        '\t' => column + 4 - column % 4,
        _ => column + 1,
    })
}

struct Reader<'t> {
    // 読んだ本文の行
    lines: &'t [&'t str],
    // 仮の中身を置いて読んだ行 (lines からは除いてある)
    fillers: &'t [Filler],
    frontmatter_lines: usize,
    lists: usize,
    // 行ごとの、その行に書いた最後の項目の印のあと (バイトの位置)
    contents: Vec<Option<usize>>,
    // 行ごとの、段落やコードなどのブロックに入っているか
    in_blocks: Vec<bool>,
    runs: usize,
    // ブロックごとの、中身の始まる桁 (項目だけが意味を持つ)
    insides: Vec<usize>,
    found: WrittenBody,
}

// これから読むブロックか入れ物
struct Pending<'a> {
    node: &'a AstNode<'a>,
    holder: Option<usize>,
    column: usize,
    list: usize,
    in_quote: bool,
}

impl Reader<'_> {
    // 深い入れ子でも再帰しないよう、読むものを積んでたどる
    fn read<'a>(&mut self, document: &'a AstNode<'a>) {
        let mut stack = vec![Pending {
            node: document,
            holder: None,
            column: 0,
            list: 0,
            in_quote: false,
        }];
        while let Some(pending) = stack.pop() {
            let node = pending.node;
            let mut inside = Pending { ..pending };
            match &node.data().value {
                NodeValue::Document => {}
                NodeValue::List(_) => {
                    self.lists += 1;
                    inside.list = self.lists;
                }
                NodeValue::Item(shape) => {
                    self.block(&pending, WrittenKind::Item { list: pending.list });
                    inside.column += shape.marker_offset + shape.padding;
                    if !pending.in_quote {
                        inside.holder = Some(self.found.blocks.len() - 1);
                        if let Some(own) = self.insides.last_mut() {
                            *own = inside.column;
                        }
                    }
                    self.mark_content(node);
                }
                NodeValue::BlockQuote => {
                    self.block(&pending, WrittenKind::Quote);
                    inside.in_quote = true;
                }
                value => {
                    let kind = match value {
                        NodeValue::CodeBlock(code) if !code.fenced => WrittenKind::IndentedCode,
                        NodeValue::CodeBlock(code) => WrittenKind::FencedCode {
                            fence: code.fence_char,
                            count: code.fence_length,
                            closed: code.closed,
                        },
                        NodeValue::HtmlBlock(_) => WrittenKind::Html,
                        NodeValue::Paragraph => WrittenKind::Paragraph,
                        _ => WrittenKind::Other,
                    };
                    self.block(&pending, kind);
                    self.cover(node);
                    if matches!(value, NodeValue::Paragraph | NodeValue::Heading(_)) {
                        self.lazy_lines_of(node);
                        self.definitions_above_text(node, pending.holder);
                    } else if matches!(value, NodeValue::Table(_)) {
                        self.lazy_lines_of(node);
                    }
                    continue;
                }
            }
            let first = stack.len();
            stack.extend(node.children().map(|child| Pending {
                node: child,
                ..inside
            }));
            if let Some(added) = stack.get_mut(first..) {
                added.reverse();
            }
        }
    }

    // 引用の中のブロックは並べない
    fn block(&mut self, pending: &Pending<'_>, kind: WrittenKind) {
        if !pending.in_quote {
            let spaces = match &pending.node.data().value {
                NodeValue::CodeBlock(code) => {
                    let lines = code.literal.split_terminator('\n');
                    let text = |line: &str| line.trim_start_matches([' ', '\t']).len();
                    lines
                        .map(|line| line[..line.len() - text(line)].to_string())
                        .collect()
                }
                _ => Vec::new(),
            };
            self.found.blocks.push(WrittenBlock {
                lines: self.lines_of(pending.node),
                kind,
                holder: pending.holder,
                column: pending.column,
                spaces,
            });
            self.insides.push(pending.column);
        }
    }

    fn line(&self, line: usize) -> &str {
        let index = line.checked_sub(1);
        index
            .and_then(|index| self.lines.get(index))
            .map_or("", |line| line)
    }

    fn whole(&self, lines: Range<usize>) -> Range<u32> {
        let line = |line: usize| to_u32(line.saturating_sub(1) + self.frontmatter_lines);
        line(lines.start)..line(lines.end)
    }

    // 終わりは、中の最後のブロックの終わりまで広げ、あとの空行を除く。字下げのコードと閉じのない囲みは、読んだ木の終わりの行が短いことがある
    fn lines_of<'a>(&self, node: &'a AstNode<'a>) -> Range<u32> {
        let start = node.data().sourcepos.start.line;
        let ends = std::iter::successors(Some(node), |last| last.last_child())
            .take_while(|last| last.data().value.block())
            .map(|last| {
                let data = last.data();
                let end = data.sourcepos.end.line;
                match &data.value {
                    NodeValue::CodeBlock(code) => {
                        let below = code.literal.matches('\n').count();
                        end.max(data.sourcepos.start.line + below - usize::from(!code.fenced))
                    }
                    _ => end,
                }
            });
        let mut end = ends.fold(start, usize::max);
        while end > start && self.line(end).trim_matches([' ', '\t']).is_empty() {
            end -= 1;
        }
        self.whole(start..end + 1)
    }

    // 段落か表 block の、印や字下げを省いた行。表は見出しの行だけが、もとは上の段落の続きなので省ける
    fn lazy_lines_of<'a>(&mut self, block: &'a AstNode<'a>) {
        let mut position = block.data().sourcepos;
        if matches!(block.data().value, NodeValue::Table(_)) {
            position.end.line = position.start.line;
        }
        // 印だけの行のすぐ下から始まる段落は、1 行目も字下げを省ける
        let on_marker_line = self
            .contents
            .get(position.start.line - 1)
            .is_some_and(Option::is_some);
        let start = position.start.line + usize::from(on_marker_line);
        if start > position.end.line {
            return;
        }
        let around = containers_of(block);
        if around.is_empty() {
            return;
        }
        for line in start..=position.end.line {
            if let Some(lazy) = lazy_line(self.line(line), &around) {
                let index = to_u32(line - 1 + self.frontmatter_lines);
                self.found.lazy_lines.push((index, lazy));
            }
        }
    }

    fn mark_content<'a>(&mut self, item: &'a AstNode<'a>) {
        let start = item.data().sourcepos.start;
        let marker = start.column.saturating_sub(1);
        let text = self.line(start.line).get(marker..).unwrap_or_default();
        let digits = text.len() - text.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        if let Some(content) = self.contents.get_mut(start.line - 1) {
            *content = Some(marker + digits + 1);
        }
    }

    fn cover<'a>(&mut self, node: &'a AstNode<'a>) {
        let lines = self.lines_of(node);
        let index = |line: u32| line as usize - self.frontmatter_lines;
        let covered = self.in_blocks.get_mut(index(lines.start)..index(lines.end));
        covered.unwrap_or_default().fill(true);
    }

    // どのブロックにも入らない空でない行。定義だけの段落は、読んだ木に残らない
    fn definitions_outside_blocks(&mut self) {
        let mut run: Vec<String> = Vec::new();
        let mut in_quote = false;
        // 前のまとまりの最初の行と、入っている項目
        let mut above: Option<(u32, Option<usize>)> = None;
        for index in 0..=self.lines.len() {
            let content = self.contents.get(index).copied().flatten();
            let is_free = self.in_blocks.get(index) == Some(&false);
            let text = match self.lines.get(index).filter(|_| is_free) {
                None => "",
                Some(line) => line.get(content.unwrap_or_default()..).unwrap_or_default(),
            };
            let text = text.trim_start_matches([' ', '\t', '>']);
            let text = text.trim_matches([' ', '\t']).to_string();
            if !run.is_empty() && (text.is_empty() || content.is_some()) {
                let first = index + 1 - run.len();
                let holder = self.holder_at(first, above);
                above = Some((to_u32(first - 1 + self.frontmatter_lines), holder));
                self.definitions(first, &std::mem::take(&mut run), holder, in_quote);
            }
            if !text.is_empty() {
                if run.is_empty() {
                    let line = self.line(index + 1);
                    let written = &line[..line.len() - text.len().min(line.len())];
                    in_quote = written.contains('>');
                }
                run.push(text);
            }
        }
    }

    // どのブロックにも入らない行 (sourcepos と同じ 1 始まり) の入っている項目: すぐ上のブロックか定義のまとまり (above) から外側へたどり、
    // 行の字下げが中身の桁に届く最初の項目
    fn holder_at(&self, line: usize, above: Option<(u32, Option<usize>)>) -> Option<usize> {
        let index = to_u32(line - 1 + self.frontmatter_lines);
        let blocks = &self.found.blocks;
        let last = blocks
            .iter()
            .rposition(|block| block.lines.start <= index)?;
        let block = blocks.get(last)?;
        let on_marker_line = self.contents.get(line - 1).is_some_and(Option::is_some);
        // 印だけの行のすぐあとが空行の項目は、そこで終わる (行末の印があれば、名前のない項目として続く)
        let is_over = |item: usize| {
            blocks.get(item).is_some_and(|item| {
                let start = item.lines.start as usize - self.frontmatter_lines;
                let content = self.contents.get(start).copied().flatten();
                let row = |at: usize| self.lines.get(at).copied().unwrap_or_default();
                let rest = content.and_then(|content| row(start).get(content..));
                let is_blank = |text: &str| text.trim_matches([' ', '\t']).is_empty();
                rest.is_some_and(is_blank)
                    && is_blank(row(start + 1))
                    && !is_filled(self.fillers, start)
            })
        };
        let mut holder = match (above, block.kind) {
            (Some((above, holder)), _) if above > block.lines.start => holder,
            (_, WrittenKind::Item { .. }) => Some(last),
            _ => block.holder,
        };
        let text = self.line(line);
        let indent = column_of(text, text.trim_start_matches([' ', '\t']).len());
        while let Some(item) = holder {
            let reaches = self
                .insides
                .get(item)
                .is_some_and(|inside| indent >= *inside);
            if on_marker_line || (reaches && !is_over(item)) {
                break;
            }
            holder = blocks.get(item)?.holder;
        }
        holder
    }

    // 段落の頭に書いた定義
    fn definitions_above_text<'a>(&mut self, paragraph: &'a AstNode<'a>, holder: Option<usize>) {
        let start = paragraph.data().sourcepos.start;
        let text = text_line(paragraph, self.lines);
        if text <= start.line {
            return;
        }
        let around = containers_of(paragraph);
        let first = self.line(start.line).get(start.column.saturating_sub(1)..);
        let lines: Vec<String> = std::iter::once(first.unwrap_or_default().to_string())
            .chain(
                (start.line + 1..text).map(|line| read_text(self.line(line), &around).into_owned()),
            )
            .map(|line| line.trim_matches([' ', '\t']).to_string())
            .collect();
        let in_quote = around
            .iter()
            .any(|container| matches!(container, Container::Quote));
        self.definitions(start.line, &lines, holder, in_quote);
    }

    fn definitions(
        &mut self,
        first: usize,
        lines: &[String],
        holder: Option<usize>,
        in_quote: bool,
    ) {
        self.runs += 1;
        let texts: Vec<&str> = lines.iter().map(String::as_str).collect();
        let mut from = 0;
        for count in definition_counts(&texts) {
            let text = lines.get(from..from + count).unwrap_or_default().to_vec();
            let written = text.join(" ");
            let label = written.get(1..=label_length(&written)).unwrap_or_default();
            self.found.definitions.push(WrittenDefinition {
                lines: self.whole(first + from..first + from + count),
                label: label.to_string(),
                first: 0,
                text,
                holder,
                in_quote,
                run: self.runs,
            });
            from += count;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEYED: &str = "---\nmarkdag: {}\n---\n";

    #[test]
    fn written_body_lists_blocks_with_their_items() {
        let source =
            "# R\n\n- A\n  ~~~\n  x\n\n  ~~~\n- 1. B\n\n     text\n  > q\n\n      code\n\n";
        for (source, offset) in [(source.to_string(), 0), (format!("{KEYED}{source}"), 3)] {
            let blocks: Vec<_> = written_body(&source)
                .blocks
                .into_iter()
                .map(|block| {
                    let lines = block.lines.start - offset..block.lines.end - offset;
                    (lines, block.kind, block.holder, block.column)
                })
                .collect();
            let item = |list| WrittenKind::Item { list };
            let (other, text) = (WrittenKind::Other, WrittenKind::Paragraph);
            let fenced = WrittenKind::FencedCode {
                fence: b'~',
                count: 3,
                closed: true,
            };
            assert_eq!(
                blocks,
                [
                    (0..1, other, None, 0),
                    (2..7, item(1), None, 0),
                    (2..3, text, Some(1), 2),
                    (3..7, fenced, Some(1), 2),
                    (7..13, item(1), None, 0),
                    (7..10, item(2), Some(4), 2),
                    (7..8, text, Some(5), 5),
                    (9..10, text, Some(5), 5),
                    (10..11, WrittenKind::Quote, Some(4), 2),
                    (12..13, WrittenKind::IndentedCode, Some(4), 2),
                ],
                "{source:?}"
            );
        }
    }

    #[test]
    fn written_body_lists_every_definition() {
        let source = concat!(
            "[a]: /a\n[B  b]:\n/b\n'title'\n\n",
            "# R\n\n",
            "- [c]: /c\n  text\n- [d]: /d\n- x\n\n  [e]: /e\n\n",
            "  > [f]: /f\n  > text\n\n",
            "[g]:\n    ===\ntext [h]: /h\n",
            "```\n[i]: /i\n```\n",
            "- y\n\n  [j]: /j\n\n- z\n",
        );
        for (source, offset) in [(source.to_string(), 0), (format!("{KEYED}{source}"), 3)] {
            let WrittenBody {
                blocks,
                definitions,
                ..
            } = written_body(&source);
            let found: Vec<_> = definitions
                .into_iter()
                .map(|found| {
                    let lines = found.lines.start - offset..found.lines.end - offset;
                    let holder = found
                        .holder
                        .map(|holder| blocks[holder].lines.start - offset);
                    (
                        lines,
                        found.text.join("|"),
                        found.label,
                        holder,
                        found.in_quote,
                    )
                })
                .collect();
            let expected = [
                (0..1, "[a]: /a", "a", None, false),
                (1..4, "[B  b]:|/b|'title'", "B  b", None, false),
                (7..8, "[c]: /c", "c", Some(7), false),
                (9..10, "[d]: /d", "d", Some(9), false),
                (12..13, "[e]: /e", "e", Some(10), false),
                (14..15, "[f]: /f", "f", Some(10), true),
                (17..19, "[g]:|===", "g", None, false),
                (25..26, "[j]: /j", "j", Some(23), false),
            ]
            .map(|(lines, text, label, holder, in_quote)| {
                (lines, text.to_string(), label.to_string(), holder, in_quote)
            });
            assert_eq!(found, expected, "{source:?}");
        }
    }

    #[test]
    fn written_body_lists_lines_that_leave_out_their_markers() {
        let source = "- > A\nB\n- C\n  D\n E\n\n> x\n> y\nz\n";
        let lazy: Vec<_> = written_body(source)
            .lazy_lines
            .into_iter()
            .map(|(line, lazy)| (line, lazy.start, lazy.prefix))
            .collect();
        let expected = [(1, 0, "  > "), (4, 1, "  "), (8, 0, "> ")]
            .map(|(line, start, prefix)| (line, start, prefix.to_string()));
        assert_eq!(lazy, expected);
    }

    #[test]
    fn definitions_are_the_same_name_when_the_parser_reads_them_so() {
        let source = concat!(
            "- [Straße]: /a\n- [STRASSE]: /b\n- [a\\]:b]: /c\n- [A\\]:B]: /d\n- [x\n  y]: /e\n",
            "- [X  Y]: /f\n- [z]: /g\n  [w]: /h\n- [Z]: /i\n"
        );
        let body = written_body(source);
        let firsts: Vec<_> = body.definitions.iter().map(|found| found.first).collect();
        assert_eq!(firsts, [0, 0, 2, 2, 4, 4, 6, 7, 6]);
        let runs: Vec<_> = body.definitions.iter().map(|found| found.run).collect();
        assert_eq!(runs[6], runs[7]);
        assert_ne!(runs[7], runs[8]);
    }
}
