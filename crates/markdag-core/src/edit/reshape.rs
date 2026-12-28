// 原文なし。
// 本文のブロック 1 つの書き方の直し。直しても文書の読み方は変わらず、まわりを書き換えても読み方が崩れにくい形になる。
// - 引用と項目の印や字下げを省いた段落の続きの行に、省いた字を書き足す
// - すぐ上の行と続けて書いたブロックの前に、空行を足す
// - 項目の外のものなのに、字下げが項目の中身と同じだけある中身 (Markdown では、空の項目は次の空行で終わる) を、入っている所の桁まで浅くする。
//   字下げのコードは、浅くすると読まれないので囲みのコードにする
// - 閉じのない囲みのコードを閉じる
// - 項目の印の行から始まるブロック (コード、見出し、引用、表、HTML) と、内側の項目と、参照の定義を、次の行に書く
// - 参照の定義のすぐ下に続けて書いた段落を、空行で分ける
// - 参照の定義の形なのに文字に読まれている字を、逃がす
// - 深く書いてあるおかげで文字に読まれている段落の 2 行目を、浅く書いて逃がす
// - 並んだ 2 つのブロックの間に、図に出ないコメントを置く
// - 動かすと字か入る所が変わるコードを、読んだ字のとおりの空白の、囲みのコードで書く
use std::ops::Range;

use super::blocks::ParsedSource;
use super::cutting::{is_bare_marker, needs_blank_before_bare_marker, reads_as_break};
use super::first_line::{definition_as_text, definition_row};
use super::lines::{is_blank, split_carriage};
use super::names::{name_line, reshaped_body};
use super::patch::Patch;
use super::shape::{advance, is_atx_line, write_indent};
use super::verify::EMPTY_COMMENT;
use crate::model::util::to_u32;
use crate::parse::{
    LeadingBlock, LineBlock, Marker, WrittenBlock, WrittenBody, WrittenDefinition, WrittenKind,
    continues_text, is_only_comments, leading_block, line_block, trailing_marks,
};

/// 直しの種類。並びは、試す順
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(super) enum Fix {
    /// 省いた印と字下げを書き足す
    Whole,
    /// 前に空行を足す
    Apart,
    /// 前に重なる空行を 1 つにする
    Tight,
    /// 参照の定義の後ろに空行を足す
    Ended,
    /// 入っている所の桁まで浅くする
    Shallow,
    /// 囲みを閉じる
    Closed,
    /// 印の行から、次の行へ移す
    BelowMarker,
    /// コードを、動かしても字の変わらない囲みで書く
    Movable,
    /// 参照の定義と同じ形の字を、文字のまま残るように逃がす
    Literal,
    /// 段落の 2 行目を、入っている所の桁に、文字のまま書く
    Raised,
    /// 前にコメントを置く
    Divided,
    /// BelowMarker と同じ。段落との間は、空行でなくコメントで分ける (空行があると、名前の段落の読まれ方が変わることがある)
    BelowComment,
    /// 前に、空行をはさまずにコメントを置く
    Commented,
}

/// 直す所
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(super) enum Place {
    /// ブロック (並びの添字)
    Block(usize),
    /// ひと続きの参照の定義の、最初のもの (並びの添字)
    Definitions(usize),
}

/// 直す原文と、そのブロックの場所
pub(super) struct Page<'a> {
    pub(super) read: &'a ParsedSource<'a>,
    pub(super) body: &'a WrittenBody,
    pub(super) carriage: &'static str,
}

impl<'a> Page<'a> {
    /// place に fix を当てる行の書き直し。直す所がなければ None。読み方が変わらないことは、呼ぶ側が読み直して確かめる
    pub(super) fn fixed(&self, fix: Fix, place: Place) -> Option<Patch<'a>> {
        match place {
            Place::Block(index) => {
                let block = self.body.blocks.get(index)?;
                match fix {
                    Fix::Whole => self.whole(block),
                    Fix::Apart => self.apart(block),
                    Fix::Tight => self.tight(block),
                    Fix::Shallow => self.shallow(index, block),
                    Fix::Closed => self.closed(block),
                    Fix::BelowMarker => self.below_marker(block, false),
                    Fix::BelowComment => self.below_marker(block, true),
                    Fix::Movable => self.movable(block),
                    Fix::Literal => self.literal(block),
                    Fix::Raised => self.raised(block, false),
                    Fix::Ended => None,
                    Fix::Divided => self.divided(block, true),
                    Fix::Commented => self.divided(block, false),
                }
            }
            Place::Definitions(index) => {
                let definition = self.body.definitions.get(index)?;
                match fix {
                    Fix::Apart => self.blank_above(definition.lines.start),
                    Fix::Ended => self.definitions_ended(definition),
                    Fix::BelowMarker => self.definitions_below_marker(definition),
                    _ => None,
                }
            }
        }
    }

    fn patch(&self) -> Patch<'a> {
        Patch::new(&self.read.lines)
    }

    fn line(&self, at: u32) -> &'a str {
        self.read
            .lines
            .get(at as usize)
            .copied()
            .unwrap_or_default()
    }

    fn is_blank_at(&self, at: u32) -> bool {
        self.read
            .lines
            .get(at as usize)
            .is_none_or(|line| is_blank(line))
    }

    fn above(&self, at: u32) -> Option<&'a str> {
        self.read.lines.get(at.checked_sub(1)? as usize).copied()
    }

    // 項目の印の始まる桁
    fn marker_column(&self, block: &WrittenBlock) -> usize {
        let line = self.line(block.lines.start);
        let outer = self.markers_above(block);
        let markers = self.markers_on(block.lines.start);
        let start = (markers.get(outer)).map_or(0, |marker| marker.start as usize);
        advance(0, line.get(..start).unwrap_or_default())
    }

    // 行に並ぶ項目の印 (外側から)。最初の見出しより前にあって図に出ない項目も、キーを足すと読まれ方が変わるので数える
    fn markers_on(&self, at: u32) -> Vec<Marker> {
        let items = self.read.items_on_line(at);
        if !items.is_empty() {
            return items.iter().map(|item| item.marker).collect();
        }
        let asides: Vec<Marker> = (self.read.before_heading.iter())
            .filter_map(|aside| aside.head.marker)
            .filter(|marker| marker.line == at)
            .collect();
        let Some(first) = asides.first() else {
            return asides;
        };
        // 中の項目だけがある外側の項目は、並びにないので、前に書いた印から数える
        let mut markers: Vec<Marker> = Vec::new();
        let outer = self.line(at).get(..first.start as usize);
        for (start, c) in outer.unwrap_or_default().char_indices() {
            if matches!(c, ' ' | '\t') {
                continue;
            }
            let start = to_u32(start);
            match markers.last_mut() {
                // 番号の続きの字
                Some(last) if last.content == start => last.content = start + 1,
                last => {
                    if let Some(last) = last {
                        last.content = start;
                    }
                    markers.push(Marker {
                        line: at,
                        start,
                        content: start + 1,
                    });
                }
            }
        }
        if let Some(last) = markers.last_mut() {
            last.content = first.start;
        }
        markers.extend(asides);
        markers
    }

    // 同じ行で外側に並ぶ項目の数
    fn markers_above(&self, block: &WrittenBlock) -> usize {
        let holders =
            std::iter::successors(block.holder, |holder| self.body.blocks.get(*holder)?.holder);
        let on_line = holders.map_while(|holder| self.body.blocks.get(holder));
        on_line
            .take_while(|holder| holder.lines.start == block.lines.start)
            .count()
    }

    fn whole(&self, block: &WrittenBlock) -> Option<Patch<'a>> {
        let mut patch = self.patch();
        // すぐ上から続けて書き足した行
        let mut above: Option<(u32, String)> = None;
        for (at, lazy) in &self.body.lazy_lines {
            if !block.lines.contains(at) {
                continue;
            }
            let text = self.line(*at).get(lazy.start..)?;
            let row = split_carriage(text).0;
            let before = above.filter(|(last, _)| last + 1 == *at);
            let before = before.map(|(_, rows)| rows + "\n").unwrap_or_default();
            // 印と字下げがそろうとブロック (上の行と合わせた表も) に読まれる字は、ブロックに読まれない深さに書く
            let deep = if continues_text(&format!("{before}{row}")) {
                ""
            } else {
                "    "
            };
            patch.rewrite(*at, format!("{}{deep}{text}", lazy.prefix));
            above = Some((*at, format!("{before}{deep}{row}")));
        }
        above.map(|_| patch)
    }

    fn apart(&self, block: &WrittenBlock) -> Option<Patch<'a>> {
        let at = block.lines.start;
        // 印だけの行のすぐ下は、空行をはさむと項目の中身でなくなる
        let holder = block.holder.and_then(|holder| self.body.blocks.get(holder));
        let is_below_marker = holder.is_some_and(|holder| holder.lines.start + 1 == at)
            && self.above(at).is_some_and(is_bare_marker);
        if self.markers_above(block) > 0 || is_below_marker {
            return None;
        }
        self.blank_above(at)
    }

    // 参照の定義は中身に数えられないので、定義だけの項目は、下に空行が 2 つ続くとそこで終わる
    fn tight(&self, block: &WrittenBlock) -> Option<Patch<'a>> {
        let at = block.lines.start;
        let first = (0..at).rev().take_while(|above| self.is_blank_at(*above));
        let extra = (first.last()?..at).skip(1);
        let mut patch = self.patch();
        let mut has_extra = false;
        for above in extra {
            patch.remove(above);
            has_extra = true;
        }
        has_extra.then_some(patch)
    }

    fn blank_above(&self, at: u32) -> Option<Patch<'a>> {
        if is_blank(self.above(at)?) {
            return None;
        }
        let mut patch = self.patch();
        patch.insert(at, [self.carriage.to_string()]);
        Some(patch)
    }

    // 段落の行のうち、ほかの行と切り離すと段落に読まれない字を逃がす。表のすぐ上の段落では、参照の定義の形の字も文字に読まれる。
    // 定義の名前と同じ名前のリンクは残るよう、名前のあとの `:` を逃がす
    fn literal(&self, block: &WrittenBlock) -> Option<Patch<'a>> {
        let is_quote = block.kind == WrittenKind::Quote;
        if !(is_quote || block.kind == WrittenKind::Paragraph) {
            return None;
        }
        let is_definition = |at: u32| {
            self.body
                .definitions
                .iter()
                .any(|found| found.lines.start == at)
        };
        let mut found: Vec<(u32, bool, String)> = Vec::new();
        for at in block.lines.clone() {
            let line = self.line(at);
            let start = match self.markers_on(at).last() {
                Some(marker) => marker.content as usize,
                None => line.len() - without_indent(line).len(),
            };
            // 引用の中は、定義と表の形の字だけを見る
            let start = match line.get(start..)? {
                text if is_quote => {
                    start + text.len() - text.trim_start_matches(['>', ' ', '\t']).len()
                }
                _ => start,
            };
            let (head, text) = (line.get(..start)?, line.get(start..)?);
            let is_rule = at > block.lines.start && is_table_rule(text);
            if is_quote && (is_definition(at) || !(text.starts_with('[') || is_rule)) {
                continue;
            }
            if text.starts_with('[') {
                if let Some(text) = definition_as_text(text) {
                    found.push((at, true, format!("{head}{text}")));
                }
            } else if (text.starts_with(['-', '+', '*', '=', '#', '>', '|'])
                && !continues_text(text))
                || is_rule
            {
                found.push((at, false, format!("{head}\\{text}")));
            }
        }
        // 印の形の字がある段落の、上の定義の形の字は、本物の定義のことがある
        let has_marker = found.iter().any(|(_, is_definition, _)| !is_definition);
        found.retain(|(_, is_definition, _)| !(has_marker && *is_definition));
        if found.is_empty() {
            return None;
        }
        let mut patch = self.patch();
        for (at, _, written) in found {
            patch.rewrite(at, written);
        }
        Some(patch)
    }

    /// 段落の 2 行目を、入っている所の桁に、文字のまま書く。コメントの行は段落から分かれるので、その下の行も同じに書く。
    /// is_apart なら、ほかの HTML も下の行と空行で分ける
    pub(super) fn raised(&self, block: &WrittenBlock, is_apart: bool) -> Option<Patch<'a>> {
        let lines = self.second_line(block)?..block.lines.end;
        let indent = write_indent(block.column, false);
        let mut patch = self.patch();
        for at in lines {
            let (text, carriage) = split_carriage(self.line(at));
            let text = without_indent(text);
            let body = if let Some((code, rows)) = self.code_on_one_line(at..block.lines.end) {
                rows.for_each(|row| patch.remove(row));
                code
            } else if let Some(text) = definition_as_text(text) {
                text
            } else if text.starts_with('=') {
                format!("\\{text}")
            } else {
                reshaped_body(&indent, text, "", false)
            };
            patch.rewrite(at, format!("{indent}{body}{carriage}"));
            let is_comment = text.starts_with("<!--") && is_only_comments(text);
            if is_apart && !is_comment && line_block(text) == LineBlock::Html {
                patch.insert(at + 1, [self.carriage.to_string()]);
            } else if !is_comment {
                break;
            }
        }
        Some(patch)
    }

    // 行の頭の ``` が別の行で閉じるインラインのコードを、閉じる行までつないだ 1 行と、つないだ行。分けて書くと、囲みのコードの始まりに読まれる
    fn code_on_one_line(&self, lines: Range<u32>) -> Option<(String, Range<u32>)> {
        let text = |at: u32| {
            let mut lazy_lines = self.body.lazy_lines.iter();
            let spaces = lazy_lines.find(|(line, _)| *line == at && at > lines.start);
            let spaces = spaces.map_or("", |(_, lazy)| lazy.spaces.as_str());
            format!(
                "{spaces}{}",
                without_indent(split_carriage(self.line(at)).0)
            )
        };
        let first = text(lines.start);
        if !first.starts_with("```") || first.trim_start_matches('`').contains('`') {
            return None;
        }
        let end = (lines.start + 1..lines.end).find(|at| text(*at).contains('`'))?;
        let rows: Vec<String> = (lines.start..=end).map(text).collect();
        Some((rows.join(" "), lines.start + 1..end + 1))
    }

    /// 段落か、下線の見出しの 2 行目
    pub(super) fn second_line(&self, block: &WrittenBlock) -> Option<u32> {
        let at = block.lines.start + 1;
        let is_text = matches!(block.kind, WrittenKind::Paragraph | WrittenKind::Other);
        (is_text && at < block.lines.end).then_some(at)
    }

    fn shallow(&self, index: usize, block: &WrittenBlock) -> Option<Patch<'a>> {
        if self.markers_above(block) > 0 {
            return None;
        }
        let indent = self.indent_of(block);
        let mut patch = self.patch();
        let WrittenKind::Item { .. } = block.kind else {
            if indent <= block.column {
                return None;
            }
            if block.kind == WrittenKind::IndentedCode {
                self.fence(block, &mut patch);
            } else {
                self.shift(block, block.column, indent - block.column, &mut patch);
                self.keep_name(block, &mut patch);
            }
            return Some(patch);
        };
        // 同じリストの項目は、すぐ上の項目の印の桁にそろえる
        let is_sibling =
            |other: &&WrittenBlock| other.kind == block.kind && other.holder == block.holder;
        let above = self.body.blocks.get(..index)?.iter().rev().find(is_sibling);
        let column = above.map_or(block.column, |above| self.marker_column(above));
        if indent <= column {
            return None;
        }
        let below = self.body.blocks.get(index..)?.iter().filter(is_sibling);
        for item in below {
            let indent = self.indent_of(item);
            // 印の幅より浅い字下げでは、上の項目の中身に読まれない
            if item.lines.start == block.lines.start || indent >= column + 2 {
                self.shift(item, column, indent.saturating_sub(column), &mut patch);
            }
        }
        Some(patch)
    }

    // 字下げのある見出しの行の終わりの、印の形の字は、名前の字。字下げを除いても印に読まれないよう逃がす
    fn keep_name(&self, block: &WrittenBlock, patch: &mut Patch<'_>) {
        let at = block.lines.start;
        let content = split_carriage(self.line(at)).0;
        let is_heading = block.kind == WrittenKind::Other && is_atx_line(content);
        let has_marks = !trailing_marks(without_indent(content)).is_empty();
        if !(self.read.parsed.extracted && is_heading && has_marks) {
            return;
        }
        if let Some(first) = self.read.heading_line(at) {
            let written = name_line(&first, first.body, true);
            patch.rewrite(at, without_indent(&written).to_string());
        }
    }

    fn closed(&self, block: &WrittenBlock) -> Option<Patch<'a>> {
        let WrittenKind::FencedCode {
            fence,
            count,
            closed: false,
        } = block.kind
        else {
            return None;
        };
        let indent = write_indent(block.column, false);
        let fence = char::from(fence).to_string().repeat(count);
        let mut patch = self.patch();
        let count = to_u32(self.read.lines.len());
        // 中身の終わりの空行も、コードの字
        let at = (block.lines.start + 1 + to_u32(block.spaces.len())).min(count);
        if at == count {
            // 改行で終わらない文書
            let last = self.line(at - 1);
            patch.rewrite(at - 1, format!("{last}{}", self.carriage));
            patch.insert(at, [format!("{indent}{fence}")]);
        } else {
            patch.insert(at, [format!("{indent}{fence}{}", self.carriage)]);
        }
        Some(patch)
    }

    // 印の行の、内側の項目か、項目の中身のブロックを、次の行に書く
    fn below_marker(&self, block: &WrittenBlock, has_comment: bool) -> Option<Patch<'a>> {
        let outer = self.markers_above(block);
        if outer == 0 || block.kind == WrittenKind::Paragraph {
            return None;
        }
        let markers = self.markers_on(block.lines.start);
        let start = match block.kind {
            WrittenKind::Item { .. } => markers.get(outer)?.start,
            _ => markers.get(outer - 1)?.content,
        };
        let at = block.lines.start;
        // 字下げのコードの幅は、中のタブが字に読まれていることがあるので、読んだ字のとおりに書く
        let code = (block.spaces.first()).filter(|_| block.kind == WrittenKind::IndentedCode);
        let indent =
            code.map(|spaces| format!("{}{spaces}", write_indent(block.column + 4, false)));
        let mut patch = self.split_line(at, start as usize, outer, indent, has_comment)?;
        // コードの行の頭のタブは、囲みか中身の始まる桁が変わると、読んだ字の空白の数が変わる
        let below = block.lines.start + 1..block.lines.end;
        let has_tab = |at: u32| indent_text(self.line(at)).contains('\t');
        if !block.spaces.is_empty() && below.clone().any(has_tab) {
            let deeper = match block.kind {
                WrittenKind::IndentedCode => 4,
                _ => 0,
            };
            let is_fenced = deeper == 0;
            let rows = below.zip(block.spaces.iter().skip(usize::from(!is_fenced)));
            for (at, spaces) in rows {
                let indent = write_indent(block.column + deeper, false);
                patch.rewrite(
                    at,
                    format!("{indent}{spaces}{}", without_indent(self.line(at))),
                );
            }
            if let WrittenKind::FencedCode { closed: true, .. } = block.kind {
                let last = block.lines.end - 1;
                let indent = write_indent(block.column, false);
                patch.rewrite(last, format!("{indent}{}", without_indent(self.line(last))));
            }
        }
        Some(patch)
    }

    // 印の行を、start (バイトの位置) から後ろを次の行に書いて分ける。outer は、start より前に並ぶ印の数。indent は次の行の字下げで、
    // なければ元の桁。has_comment なら、すぐ上の段落との間を、空行でなくコメントで分ける
    fn split_line(
        &self,
        at: u32,
        start: usize,
        outer: usize,
        indent: Option<String>,
        has_comment: bool,
    ) -> Option<Patch<'a>> {
        let (line, carriage) = split_carriage(self.line(at));
        let (head, rest) = (line.get(..start)?, line.get(start..)?);
        let trimmed = |text: &str| text.trim_end_matches([' ', '\t']).to_string();
        let mut rows: Vec<String> = Vec::new();
        if reads_as_break(&trimmed(head)) {
            // 印だけを並べると区切り線に読まれるので、1 行に 1 つずつ書く
            let markers = self.markers_on(at);
            let starts: Vec<usize> = (markers.iter().take(outer))
                .map(|marker| marker.start as usize)
                .chain([start])
                .collect();
            for pair in starts.windows(2) {
                let indent = write_indent(advance(0, line.get(..pair[0])?), false);
                rows.push(format!("{indent}{}", trimmed(line.get(pair[0]..pair[1])?)));
            }
        } else {
            rows.push(trimmed(head));
        }
        // 囲みの字下げの幅は、タブの幅では数えられないことがあるので、空白で書く
        let width = || advance(0, head) + self.width_after(head, rest);
        let indent = indent.unwrap_or_else(|| write_indent(width(), false));
        rows.push(format!("{indent}{}", rest.trim_start_matches([' ', '\t'])));
        let mut rows = rows.into_iter().map(|row| format!("{row}{carriage}"));
        let mut patch = self.patch();
        patch.rewrite(at, rows.next()?);
        patch.insert(at + 1, rows);
        // 段落のすぐ下の印だけの行は、下線の見出しか段落の続きに読まれる
        // コードのすぐ下では、印だけの行も項目を始める。閉じのないコードに空行を足すと、コードの字が増える。
        // 参照の定義のすぐ下の `-` だけの行は、印の形の字の段落
        let above = self
            .body
            .blocks
            .iter()
            .rfind(|block| block.lines.start < at);
        let needs_blank = match above.filter(|above| above.lines.end == at) {
            Some(above) if matches!(above.kind, WrittenKind::FencedCode { .. }) => false,
            Some(above) if above.kind == WrittenKind::Paragraph => true,
            _ => needs_blank_before_bare_marker(self.above(at)),
        };
        if needs_blank && self.starts_a_list(at) {
            let indent = indent_text(line);
            let row = if has_comment {
                format!("{indent}{EMPTY_COMMENT}{carriage}")
            } else {
                carriage.to_string()
            };
            patch.insert(at, [row]);
        } else if has_comment {
            return None;
        }
        Some(patch)
    }

    // head のあとの、rest の頭の空白の幅
    fn width_after(&self, head: &str, rest: &str) -> usize {
        let blank = &rest[..rest.len() - rest.trim_start_matches([' ', '\t']).len()];
        let column = advance(0, head);
        advance(column, blank) - column
    }

    // 行のいちばん外側の項目が、リストの最初の項目か。図に出ない項目は、どのリストのものか分からないので、最初と見る
    fn starts_a_list(&self, at: u32) -> bool {
        let items = self.read.items_on_line(at);
        items.first().is_none_or(|outermost| {
            let list = self.read.list_items(outermost.list);
            list.first().is_some_and(|first| first.id == outermost.id)
        })
    }

    fn divided(&self, block: &WrittenBlock, has_blanks: bool) -> Option<Patch<'a>> {
        let at = block.lines.start;
        if self.markers_above(block) > 0 || at == 0 {
            return None;
        }
        let mut above = (0..at).rev().map(|above| self.line(above));
        let filled = above.find(|line| !is_blank(line))?;
        if [filled, self.line(at)]
            .iter()
            .any(|line| line.trim() == EMPTY_COMMENT)
        {
            return None;
        }
        let indent = write_indent(block.column, false);
        let blank = || self.carriage.to_string();
        let mut rows = vec![format!("{indent}{EMPTY_COMMENT}{}", self.carriage)];
        if has_blanks {
            rows.push(blank());
        }
        if has_blanks && !self.is_blank_at(at - 1) {
            rows.insert(0, blank());
        }
        let mut patch = self.patch();
        patch.insert(at, rows);
        Some(patch)
    }

    fn definitions_ended(&self, definition: &WrittenDefinition) -> Option<Patch<'a>> {
        let run = self.body.definitions.iter();
        let end = run
            .filter(|other| other.run == definition.run)
            .map(|other| other.lines.end)
            .max()?;
        if self.is_blank_at(end) {
            return None;
        }
        let mut patch = self.patch();
        let next = self.line(end);
        let quoted = definition.in_quote && next.trim_start().starts_with('>');
        let blank = if quoted {
            let at = next.find('>')?;
            format!("{}{}", next.get(..=at)?, self.carriage)
        } else {
            self.carriage.to_string()
        };
        patch.insert(end, [blank]);
        Some(patch)
    }

    fn definitions_below_marker(&self, definition: &WrittenDefinition) -> Option<Patch<'a>> {
        let at = definition.lines.start;
        let items = self.read.items_on_line(at);
        let innermost = items.last().filter(|_| !definition.in_quote)?;
        let line = split_carriage(self.line(at)).0;
        let start = line.find(definition.text.first()?.as_str())?;
        if start < innermost.marker.content as usize {
            return None;
        }
        let mut patch = self.split_line(at, start, items.len(), None, false)?;
        // 名前の途中か、行き先が次の行にある定義は、続きの行も中身の桁に書く
        let lead = line.get(..innermost.marker.content as usize)?;
        let column = advance(0, lead.trim_end_matches([' ', '\t'])) + 1;
        let rows = (at + 1..definition.lines.end).zip(definition.text.iter().skip(1));
        for (at, text) in rows {
            let carriage = split_carriage(self.line(at)).1;
            let indent = write_indent(column, line.contains('\t'));
            patch.rewrite(
                at,
                format!("{indent}{}{carriage}", definition_row(text, false)),
            );
        }
        Some(patch)
    }

    // 表などの、入っている所より深い字下げを除く。囲みのコードの字下げは読んだ字のとおりの空白で書き、字下げのコード
    // (リストのあとでは項目の中身に読まれ、中のタブの幅も桁で変わる) は囲みにする
    fn movable(&self, block: &WrittenBlock) -> Option<Patch<'a>> {
        let mut patch = self.patch();
        let is_inside = |code: &&WrittenBlock| {
            !code.spaces.is_empty() && block.lines.contains(&code.lines.start)
        };
        for code in self.body.blocks.iter().filter(is_inside) {
            let on_marker_line = !self.markers_on(code.lines.start).is_empty();
            if code.kind == WrittenKind::IndentedCode && !on_marker_line {
                self.fence(code, &mut patch);
            } else {
                self.write_code(code, code.column, &mut patch);
            }
        }
        if !matches!(block.kind, WrittenKind::Item { .. }) && block.spaces.is_empty() {
            let extra = self.indent_of(block).saturating_sub(block.column);
            self.shift(block, block.column, extra, &mut patch);
        }
        Some(patch)
    }

    fn indent_of(&self, block: &WrittenBlock) -> usize {
        width_of(self.line(block.lines.start))
    }

    // ブロックの行を、column の桁までの字下げを残して delta 桁だけ浅くする。コードの行は、読んだ字の頭の空白を変えない
    fn shift(&self, block: &WrittenBlock, column: usize, delta: usize, patch: &mut Patch<'_>) {
        let lines = match block.kind {
            // 1 行目のほかの空白は、読んだ字の一部
            WrittenKind::Html => block.lines.start..block.lines.start + 1,
            _ => block.lines.clone(),
        };
        for at in lines {
            let line = self.line(at);
            let width = width_of(split_carriage(line).0);
            if width > column {
                let text = without_indent(line);
                let left = (width - column).saturating_sub(delta);
                // ブロックの書き始めの形の字は、4 桁より深い段落の続きの行にあるから文字に読まれている
                let is_deep_text =
                    matches!(block.kind, WrittenKind::Paragraph | WrittenKind::Other)
                        && at > block.lines.start
                        && width - column >= 4
                        && left < 4
                        && !(continues_text(text) && self.is_text_below(at, text));
                let left = if is_deep_text { 4 } else { left };
                let indent = write_indent(column + left, line.starts_with('\t'));
                patch.rewrite(at, format!("{indent}{text}"));
            }
        }
        let is_inside = |code: &&WrittenBlock| {
            block.lines.contains(&code.lines.start) && !code.spaces.is_empty()
        };
        for code in self.body.blocks.iter().filter(is_inside) {
            let to = if code.lines.start == block.lines.start && code.kind == block.kind {
                column
            } else {
                code.column.saturating_sub(delta)
            };
            self.write_code(code, to, patch);
        }
    }

    // 上の行と続けて読んで、表の区切りの行にならないか
    fn is_text_below(&self, at: u32, text: &str) -> bool {
        let above = self.above(at).map(without_indent).unwrap_or_default();
        !text.contains('-') || leading_block(&[above, text]) != LeadingBlock::Other
    }

    // コードを、column の桁から始まる入れ物の中身として書く。項目の印の行から始まるコードの、印の行の字下げは変えない
    fn write_code(&self, code: &WrittenBlock, column: usize, patch: &mut Patch<'_>) {
        let first = code.lines.start;
        let is_on_marker_line = !self.markers_on(first).is_empty();
        let is_fenced = matches!(code.kind, WrittenKind::FencedCode { .. });
        // 閉じのない囲みでは、ブロックの行に入らない終わりの空白だけの行も、コードの字
        let (last, end) = match code.kind {
            WrittenKind::FencedCode { closed: true, .. } => (code.lines.end - 1, code.lines.end),
            WrittenKind::FencedCode { .. } => {
                let end = first + 1 + to_u32(code.spaces.len());
                let end = end.min(to_u32(self.read.lines.len())).max(code.lines.end);
                (end, end)
            }
            _ => (code.lines.end, code.lines.end),
        };
        let added = self.added_fence(code, first + 1..last);
        for at in first..end {
            let line = self.line(at);
            if at == first && is_on_marker_line {
                let fence = (self.markers_on(first).last())
                    .and_then(|marker| line.split_at_checked(marker.content as usize));
                if let Some((marks, text)) = fence.filter(|_| !added.is_empty()) {
                    patch.rewrite(at, format!("{marks}{added}{text}"));
                }
                continue;
            }
            let tabs = line.starts_with('\t');
            let text = without_indent(line);
            let indent = if is_fenced && (at == first || at == last) {
                format!("{}{added}", write_indent(column, tabs))
            } else {
                let row = (at - first) as usize - usize::from(is_fenced);
                let spaces = code.spaces.get(row).map_or("", String::as_str);
                if is_blank(line) && spaces.is_empty() {
                    String::new()
                } else if is_fenced {
                    format!("{}{spaces}", write_indent(column, tabs))
                } else if column.is_multiple_of(4) {
                    format!("{}{spaces}", write_indent(column + 4, tabs))
                } else {
                    format!("{}    {spaces}", write_indent(column, tabs))
                }
            };
            patch.rewrite(at, format!("{indent}{text}"));
        }
    }

    // 囲みのコードの中 (lines の行) に、深さのおかげで閉じの印に読まれていない行があるとき、囲みを長くするために足す字
    fn added_fence(&self, code: &WrittenBlock, lines: Range<u32>) -> String {
        let WrittenKind::FencedCode { fence, count, .. } = code.kind else {
            return String::new();
        };
        let fence = char::from(fence);
        let closers = lines
            .map(|at| self.line(at).trim_matches([' ', '\t', '\r']))
            .filter(|text| text.chars().all(|c| c == fence));
        let longest = closers.map(str::len).max().unwrap_or_default();
        fence
            .to_string()
            .repeat((longest + 1).saturating_sub(count))
    }

    // 字下げのコードを囲みのコードにする
    fn fence(&self, block: &WrittenBlock, patch: &mut Patch<'_>) {
        let indent = write_indent(block.column, false);
        let rows: Vec<(String, &str)> = (block.lines.clone())
            .zip(&block.spaces)
            .map(|(at, spaces)| {
                let (text, carriage) = split_carriage(self.line(at));
                (format!("{spaces}{}", without_indent(text)), carriage)
            })
            .collect();
        let ticks = |text: &str| {
            let text = without_indent(text);
            text.len() - text.trim_start_matches('`').len()
        };
        let longest = rows.iter().map(|(text, _)| ticks(text)).max();
        let fence = "`".repeat(longest.unwrap_or_default().max(2) + 1);
        let (first, last) = (
            rows.first().map_or("", |(_, carriage)| carriage),
            rows.last().map_or("", |(_, carriage)| carriage),
        );
        let count = rows.len();
        for (row, (at, (text, carriage))) in block.lines.clone().zip(&rows).enumerate() {
            let indent = if text.is_empty() { "" } else { &indent };
            let carriage = if row + 1 == count { first } else { *carriage };
            patch.rewrite(at, format!("{indent}{text}{carriage}"));
        }
        patch.insert(block.lines.start, [format!("{indent}{fence}{first}")]);
        patch.insert(block.lines.end, [format!("{indent}{fence}{last}")]);
    }
}

// 表の見出しの下の、区切りの行の形か。列の数が上の行と違えば、文字に読まれている
fn is_table_rule(text: &str) -> bool {
    let text = split_carriage(text).0;
    (text.starts_with(['|', ':']) || (text.starts_with('-') && text.contains('|')))
        && text.contains('-')
        && text
            .chars()
            .all(|c| matches!(c, '|' | '-' | ':' | ' ' | '\t'))
}

fn width_of(line: &str) -> usize {
    advance(0, indent_text(line))
}

fn indent_text(line: &str) -> &str {
    &line[..line.len() - without_indent(line).len()]
}

pub(super) fn without_indent(line: &str) -> &str {
    line.trim_start_matches([' ', '\t'])
}
