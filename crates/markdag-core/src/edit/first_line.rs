// 原文なし。
// 項目の 1 行目の、行の数が変わる書き直し。
// - 名前が印の次の行から始まる項目 (`-` と、次の行に `設計`) は、名前を変えるかタスクの記号を付けるとき、2 行をつないで 1 行にする。
//   印の行に参照の定義がある項目は、名前の変更なら名前の行だけを書き、記号を付けるなら (記号は印の行にしか書けない) 段落を印の行へ上げて、
//   定義を段落の下に置く。
// - 中の項目と行を分け合う外側の項目 (`- 1. a` の `-` がノードのとき) は、名前か印を書くとき、外側の行と中の項目の行に分ける。
use std::cmp::Ordering;
use std::ops::Range;

use super::blocks::{FirstLine, ParsedSource};
use super::cutting::{is_bare_marker, needs_blank_before_bare_marker, reads_as_break};
use super::items::ItemId;
use super::lines::{LinePlan, is_blank, split_carriage};
use super::names::{added_line, body_after_mark, heading_body, input_label, joined_body};
use super::raised_html::{Raised, ways_to_raise};
use super::shape::{advance, write_indent};
use super::verify::{Expectation, comparable_name, keeps_structure};
use crate::model::util::to_u32;
use crate::parse::{Leaf, LeafKind, continues_text, joins_above, label_length};
use crate::types::{NodeKind, OutlineNode};

/// ノードの 1 行目からの書き直し: 原文の start 行目から count 行を lines (行末の \r を含む) にする
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Rewrite {
    pub(super) start: usize,
    pub(super) count: usize,
    pub(super) lines: Vec<String>,
    /// ノード自身の行が lines の何番目か
    pub(super) own: usize,
    /// 前にはさむ空行
    pub(super) blank_before: Option<String>,
}

impl Rewrite {
    pub(super) fn new(start: u32, count: u32, lines: Vec<String>) -> Self {
        Rewrite {
            start: start as usize,
            count: count as usize,
            lines,
            own: 0,
            blank_before: None,
        }
    }

    pub(super) fn line(first: &FirstLine<'_>, text: String) -> Self {
        Rewrite::new(first.index, 1, vec![text])
    }

    /// 行の列に当てる。いくつも当てるときは、後ろの行から
    pub(super) fn apply(&self, plan: &mut LinePlan<'_>) {
        let mut lines = self.lines.iter().cloned();
        if let Some(text) = lines.next() {
            plan.rewrite(self.start, text);
        }
        plan.remove(self.start + 1, self.count.saturating_sub(1));
        plan.insert(self.start + 1, lines.collect());
        plan.insert(self.start, self.blank_before.iter().cloned().collect());
    }
}

/// 名前が印の行にない項目の名前を name にする書き直し
pub(super) fn renamed(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
    name: &str,
) -> Option<Rewrite> {
    if read.head_of(node).holds_item {
        return apart(read, node, first, name);
    }
    let name_as_written = Raised {
        text: name.to_string(),
        below: None,
    };
    if let Some(joined) = joined(read, node, first, "", &name_as_written) {
        return Some(joined);
    }
    if let Some(end) = definitions_end(read, node, first) {
        return match heading_below_definitions(read, node, first) {
            Some(lines) => heading_as_name(read, first, name, lines),
            None => below_definitions(read, first, name, end),
        };
    }
    let written = read.written_name(node)?;
    let body = joined_body(written.lead, name, written.rest);
    let line = format!("{}{body}{}{}", written.lead, written.rest, written.carriage);
    Some(Rewrite::new(written.index, 1, vec![line]))
}

// 印の行から、下の行とひとまとまりのブロック (コード、表、HTML、2 行以上の数式) を始める項目の、そのブロック。見出しと引用と、1 行で終わる
// ブロックは、1 行目が名前なので含まない。字下げのコードは、始まりの行を持たないので、1 行でも含む
fn block_on_marker_line<'r>(read: &'r ParsedSource<'_>, node: &OutlineNode) -> Option<&'r Leaf> {
    if let Some(math) = math_on_marker_line(read, node) {
        return Some(math);
    }
    let head = read.head_of(node);
    let marker = head
        .marker
        .filter(|_| !head.holds_item && head.name_line.is_none())?;
    let line = read.lines.get(marker.line as usize)?;
    if read.kind_of(node) != NodeKind::Item || line.get(marker.content as usize..)?.starts_with('>')
    {
        return None;
    }
    let leaf = read
        .leaves
        .iter()
        .find(|leaf| leaf.lines.start == marker.line)?;
    match leaf.kind {
        LeafKind::Table => Some(leaf),
        LeafKind::Html => (leaf.lines.len() > 1).then_some(leaf),
        LeafKind::Code => {
            let has_more = leaf.lines.len() > 1 || leaf.text.is_empty();
            (has_more || is_indented(read, node)).then_some(leaf)
        }
        LeafKind::Text | LeafKind::Heading | LeafKind::Break => None,
    }
}

// 印の行の `$$` から始まり、下の行の `$$` で終わる数式のある段落
fn math_on_marker_line<'r>(read: &'r ParsedSource<'_>, node: &OutlineNode) -> Option<&'r Leaf> {
    let marker = read.head_of(node).marker?;
    let line = read.lines.get(marker.line as usize)?;
    let math = line.get(marker.content as usize..)?;
    let math = math.trim_start_matches([' ', '\t']).strip_prefix("$$")?;
    let mut leaves = read.leaves.iter();
    let leaf = leaves.find(|leaf| leaf.lines.start == marker.line)?;
    let closes = |line: u32| {
        let line = read.lines.get(line as usize);
        line.is_some_and(|line| line.contains("$$"))
    };
    let mut below = marker.line + 1..leaf.lines.end;
    (leaf.kind == LeafKind::Text && !math.contains("$$") && below.any(closes)).then_some(leaf)
}

// コードから始まる項目の、そのコードが字下げのコードか
fn is_indented(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    read.head_of(node).marker.is_some_and(|marker| {
        let line = read.lines.get(marker.line as usize);
        let body = line.and_then(|line| line.get(marker.content as usize..));
        body.is_some_and(|body| body.starts_with([' ', '\t']))
    })
}

/// 印の行からブロックが始まり、名前を書くときにブロックを残す項目か
pub(super) fn starts_with_block(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    block_on_marker_line(read, node).is_some()
}

/// 印の行の中身を次の行へ移して、その上に名前の行を書いた書き直し。blank なら、間に空行をはさむ
pub(super) fn above_block(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    name: &str,
    blank: bool,
) -> Option<Rewrite> {
    let marker = read.head_of(node).marker?;
    let (line, carriage) = split_carriage(read.lines.get(marker.line as usize)?);
    let (written, block) = (
        line.get(..marker.content as usize)?,
        line.get(marker.content as usize..)?,
    );
    let text = block.trim_start_matches([' ', '\t']);
    // 字下げのコードから始まる項目の中身は、印のあとに空白を 1 つ置いた桁から始まる
    let (lead, indent) = match block_on_marker_line(read, node) {
        Some(leaf) if leaf.kind == LeafKind::Code && is_indented(read, node) => {
            let lead = format!("{} ", written.trim_end_matches([' ', '\t']));
            let code = leaf.text.lines().next().unwrap_or_default();
            let spaces = &code[..code.len() - code.trim_start_matches([' ', '\t']).len()];
            let indent = write_indent(advance(0, &lead) + 4, false);
            (lead, format!("{indent}{spaces}"))
        }
        _ => {
            let width = advance(advance(0, written), &block[..block.len() - text.len()]);
            (
                written.to_string(),
                write_indent(width, written.contains('\t')),
            )
        }
    };
    let mut lines = vec![format!("{lead}{}{carriage}", joined_body(&lead, name, ""))];
    if blank {
        lines.push(carriage.to_string());
    }
    lines.push(format!("{indent}{text}{carriage}"));
    Some(Rewrite::new(marker.line, 1, lines))
}

/// 印の行から始まるブロックの 1 行目を name に替えた書き直し。同じ種類の、同じ行で終わるブロックに読まれないか、始まりの行を持たない
/// 字下げのコードか、始まりの行に名前のない数式なら None
pub(super) fn opened_with(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
    name: &str,
) -> Option<Rewrite> {
    let leaf = block_on_marker_line(read, node)?;
    if leaf.kind == LeafKind::Text || (leaf.kind == LeafKind::Code && is_indented(read, node)) {
        return None;
    }
    let line = format!("{}{}{name}{}", first.outer, first.lead, first.carriage);
    let mut plan = LinePlan::new(&read.lines);
    plan.rewrite(first.index as usize, line.clone());
    let text = plan.text();
    let after = ParsedSource::read(&text);
    let block = |read: &ParsedSource<'_>| {
        let leaf = read
            .leaves
            .iter()
            .find(|leaf| leaf.lines.start == first.index);
        leaf.map(|leaf| (leaf.kind, leaf.lines.clone()))
    };
    (block(read) == block(&after)).then(|| Rewrite::line(first, line))
}

/// 印の行の見出しから始まる項目の、見出しの印を残して字を name (空でない) にした書き直し
pub(super) fn with_heading_name(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
    name: &str,
) -> Option<Rewrite> {
    let count = first.body.len() - first.body.trim_start_matches('#').len();
    let starts_heading = read
        .leaves
        .iter()
        .any(|leaf| leaf.kind == LeafKind::Heading && leaf.lines == (first.index..first.index + 1));
    if read.kind_of(node) != NodeKind::Item || count == 0 || !starts_heading || name.is_empty() {
        return None;
    }
    let lead = format!("{}{}{} ", first.outer, first.lead, "#".repeat(count));
    let body = heading_body(&lead, name, first.rest);
    Some(Rewrite::line(
        first,
        format!("{lead}{body}{}{}", first.rest, first.carriage),
    ))
}

/// 名前のない項目が、印の行に参照の定義だけを書いているなら、続く定義の終わりの次の行
pub(super) fn definitions_end(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
) -> Option<u32> {
    let has_no_name =
        read.kind_of(node) == NodeKind::Item && read.head_of(node).name_line.is_none();
    if !has_no_name || !first.body.starts_with('[') {
        return None;
    }
    read.definitions_end_at(first.index)
}

// 印の行の参照の定義のすぐ下の下線の見出しが、項目の名前に読まれているなら、その見出しの行 (下線の行も)
fn heading_below_definitions(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
) -> Option<Range<u32>> {
    let end = definitions_end(read, node, first)?;
    let mut leaves = read.leaves.iter();
    let heading = leaves
        .find(|leaf| leaf.lines.start == first.index && leaf.kind == LeafKind::Heading)
        .filter(|_| !comparable_name(read, node).is_empty())?;
    Some(end..heading.lines.end)
}

/// 名前の入力の初めの値。参照の定義だけの項目では空
pub(super) fn label_of(read: &ParsedSource<'_>, node: &OutlineNode) -> String {
    let Some(first) = read.first_line(node) else {
        return String::new();
    };
    if definitions_end(read, node, &first).is_some() {
        let lines = heading_below_definitions(read, node, &first);
        let own = lines.and_then(|lines| read.lines.get(lines.start as usize));
        return own.map(|own| own.trim().to_string()).unwrap_or_default();
    }
    let written = read.written_name(node);
    written
        .map(|written| input_label(&written, read.kind_of(node) == NodeKind::Heading))
        .unwrap_or_default()
}

// 参照の定義のすぐ下から始まる下線の見出し (lines の行) の、1 行目を名前に替えて、下線の行を外した書き直し
fn heading_as_name(
    read: &ParsedSource<'_>,
    first: &FirstLine<'_>,
    name: &str,
    lines: Range<u32>,
) -> Option<Rewrite> {
    let lead = format!("{}{}", first.outer, first.marker);
    let indent = write_indent(advance(0, &lead), lead.contains('\t'));
    let rows = read.lines.get(lines.start as usize..lines.end as usize)?;
    let (own, rest) = rows.split_first()?;
    let (underline, more) = rest.split_last()?;
    let body = joined_body(&indent, name, "");
    let mut written = vec![format!("{indent}{body}{}", split_carriage(own).1)];
    written.extend(more.iter().map(|line| line.to_string()));
    // すぐ下の行が、名前の続きに読まれないようにする
    let next = read.lines.get(lines.end as usize);
    let next = next.map(|next| split_carriage(next).0.trim_start_matches([' ', '\t']));
    if next.is_some_and(|next| !next.is_empty() && joins_above("x", next)) {
        written.push(split_carriage(underline).1.to_string());
    }
    let count = lines.end - lines.start;
    Some(Rewrite::new(lines.start, count, written))
}

// 名前のない項目の、印の行から書いた参照の定義の下に、名前の行を足す書き直し
fn below_definitions(
    read: &ParsedSource<'_>,
    first: &FirstLine<'_>,
    name: &str,
    end: u32,
) -> Option<Rewrite> {
    let lead = format!("{}{}", first.outer, first.marker);
    let indent = write_indent(advance(0, &lead), lead.contains('\t'));
    let last = read.lines.get(end as usize - 1)?;
    let (text, last_carriage) = split_carriage(last);
    let mut lines = vec![
        format!("{text}{}", first.carriage),
        format!("{indent}{}{last_carriage}", joined_body(&indent, name, "")),
    ];
    let mut count = 1;
    if let Some(next) = read.lines.get(end as usize).filter(|next| !is_blank(next)) {
        let (next, carriage) = split_carriage(next);
        let text = next.trim_start_matches([' ', '\t']);
        // 定義から続く段落と下線の見出しの行
        let continues = read.leaves.iter().any(|leaf| {
            leaf.lines.start == first.index
                && leaf.lines.end > end
                && matches!(leaf.kind, LeafKind::Text | LeafKind::Heading)
        });
        if continues || joins_above("x", text) {
            lines.push(first.carriage.to_string());
        }
        // 上の行がなければ、印や字下げのコードに読まれる書き方のことがある
        if continues {
            lines.push(format!(
                "{indent}{}{carriage}",
                joined_body(&indent, text, "")
            ));
            count += 1;
        }
    }
    Some(Rewrite::new(end - 1, count, lines))
}

/// 名前が印の行にない項目に、タスクの記号 mark を付ける書き直し (試す順)。最初の中身が段落でないか、印の行へ上げられる字がなければ空
pub(super) fn marked(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
    mark: &str,
) -> Vec<Rewrite> {
    let Some(written) = read.written_name(node) else {
        return Vec::new();
    };
    let names = if read.parsed.extracted {
        ways_to_raise(written.body)
    } else {
        vec![Raised {
            text: written.body.to_string(),
            below: None,
        }]
    };
    let ways = names.iter().filter_map(|name| {
        joined(read, node, first, mark, name)
            .or_else(|| above_definitions(read, node, first, mark, name))
    });
    ways.collect()
}

// 印だけの行と、すぐ次の行の名前をつないだ書き直し。印の行に書いた印は行の終わりに置く。間に参照の定義があれば None
fn joined(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
    mark: &str,
    name: &Raised,
) -> Option<Rewrite> {
    let written = read.written_name(node)?;
    if !first.body.is_empty() || written.index != first.index + 1 {
        return None;
    }
    let mut lines = raised_lines(read, first, mark, name, &written);
    let last = lines.last_mut()?;
    last.push_str(written.carriage);
    Some(Rewrite::new(first.index, 2, lines))
}

// 印の行へ上げた名前の行と、その下に残す行。終わりの行には行末の \r を付けない
fn raised_lines(
    read: &ParsedSource<'_>,
    first: &FirstLine<'_>,
    mark: &str,
    name: &Raised,
    written: &FirstLine<'_>,
) -> Vec<String> {
    let Some(below) = &name.below else {
        return vec![text_on_marker_line(first, mark, &name.text, written.rest)];
    };
    let above = text_on_marker_line(first, mark, &name.text, "");
    let mut lines = vec![
        format!("{above}{}", first.carriage),
        format!("{}{below}{}", written.lead, written.rest),
    ];
    // HTML のブロックを始める字なら、続きの行を飲み込まないよう空行をはさむ
    let next = read.lines.get(written.index as usize + 1);
    if next.is_some_and(|next| !is_blank(next)) && !continues_text(below) {
        if let Some(last) = lines.last_mut() {
            last.push_str(first.carriage);
        }
        lines.push(String::new());
    }
    lines
}

// 印の行に置いた記号と名前。rest は、印の行に印がないときに名前のあとに残す字
fn text_on_marker_line(first: &FirstLine<'_>, mark: &str, name: &str, rest: &str) -> String {
    let rest = if first.marks.is_empty() {
        rest
    } else {
        first.marks
    };
    // 印と本文の間は元の幅のまま。印だけの行の中身は、印のあとに空白を 1 つ置いた桁から始まる
    let lead = if first.body.is_empty() {
        format!("{} {mark}", first.marker.trim_end_matches([' ', '\t']))
    } else {
        format!("{}{mark}", first.marker)
    };
    let body = if mark.is_empty() {
        joined_body(&lead, name, rest)
    } else {
        body_after_mark(&lead, name, rest)
    };
    format!("{}{lead}{body}{rest}", first.outer)
}

// 参照の定義の下にある段落を、記号を付けて印の行へ上げ、定義を段落の下に空行をはさんで置いた書き直し。
// 段落に割り込めない項目は、定義のすぐ下だと定義の続きに読まれるので、間にも空行をはさむ
fn above_definitions(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
    mark: &str,
    name: &Raised,
) -> Option<Rewrite> {
    let written = read.written_name(node)?;
    let end = read.head_of(node).name_end?;
    let more = read
        .lines
        .get(written.index as usize + 1..end as usize)?
        .iter()
        .map(|line| split_carriage(line).0.to_string());
    let lead = format!("{}{}", first.outer, first.marker);
    let marker_end = lead.trim_end_matches([' ', '\t']);
    let column = if first.body.is_empty() {
        advance(0, marker_end) + 1
    } else {
        advance(0, &lead)
    };
    let indent = write_indent(column, lead.contains('\t'));
    let below = read
        .lines
        .get(first.index as usize + 1..written.index as usize)?
        .iter()
        .map(|line| split_carriage(line).0.trim_start_matches([' ', '\t']));
    let definitions = std::iter::once(first.body)
        .filter(|body| !body.is_empty())
        .chain(below)
        .enumerate()
        .map(|(at, line)| format!("{indent}{}", definition_row(line, at == 0)));
    let next_joins = read.lines.get(end as usize).is_some_and(|line| {
        let text = split_carriage(line).0.trim_start_matches([' ', '\t']);
        !is_blank(line) && !interrupts_paragraph(text)
    });
    let mut lines: Vec<String> = (raised_lines(read, first, mark, name, &written).into_iter())
        .map(|line| split_carriage(&line).0.to_string())
        .chain(more)
        .chain(std::iter::once(String::new()))
        .chain(definitions)
        .chain(next_joins.then(String::new))
        .collect();
    let (_, last_carriage) = split_carriage(read.lines.get(end as usize - 1)?);
    let last = lines.len() - 1;
    for (at, line) in lines.iter_mut().enumerate() {
        line.push_str(if at == last {
            last_carriage
        } else {
            first.carriage
        });
    }
    Some(Rewrite::new(first.index, end - first.index, lines))
}

/// 参照の定義の形の字を、文字に読まれる形に書いたもの。同じ名前のリンクは残るよう、名前のあとの `:` を逃がす
pub(super) fn definition_as_text(text: &str) -> Option<String> {
    let colon = text.strip_prefix('[').map(|_| label_length(text) + 2)?;
    let (name, rest) = (text.get(..colon)?, text.get(colon..)?);
    rest.starts_with(':').then(|| format!("{name}\\{rest}"))
}

/// 参照の定義の行 (字下げを除いたもの) を、まとまりの字下げのあとに書く字。名前や URL の続きの行は `===` のような字でもありうるので、
/// すぐ上の字の続きに読まれないものは、ブロックに読まれない深さまで下げる
pub(super) fn definition_row(text: &str, is_first: bool) -> String {
    if is_first || continues_text(text) {
        text.to_string()
    } else {
        format!("    {text}")
    }
}

/// 印の行からブロック (囲みのコード、見出し、HTML など) が始まる項目の、ブロックを次の行へ移した書き直し。
/// 1 行目を文字に読む文書でも、同じブロックに読まれる。引用は、1 行目が文字に読まれても残りの行が変わらず、次の行へ移すと
/// 詳細と 1 つになるので、移さない。形が変わって読まれるなら None
pub(super) fn below_marker(read: &ParsedSource<'_>, node: &OutlineNode) -> Option<Rewrite> {
    let head = read.head_of(node);
    let is_block = read.kind_of(node) == NodeKind::Item
        && !head.holds_item
        && head.name_line.is_none()
        && !read.first_line(node)?.body.is_empty();
    if !is_block {
        return None;
    }
    let marker = head.marker?;
    let (line, carriage) = split_carriage(read.lines.get(marker.line as usize)?);
    let (lead, block) = (
        line.get(..marker.content as usize)?,
        line.get(marker.content as usize..)?,
    );
    if block.starts_with('>') {
        return None;
    }
    let indent = write_indent(advance(0, lead), lead.contains('\t'));
    let bare = lead.trim_end_matches([' ', '\t']);
    let first = read.first_line(node)?;
    // 外側の印と並べると区切り線に読まれる印は、次の行に書く
    let mut lines = if reads_as_break(bare) {
        let outer = write_indent(advance(0, first.outer), first.outer.contains('\t'));
        let own = first.marker.trim_end_matches([' ', '\t']);
        let above = first.outer.trim_end_matches([' ', '\t']);
        vec![
            format!("{above}{carriage}"),
            format!("{outer}{own}{carriage}"),
        ]
    } else {
        vec![format!("{bare}{carriage}")]
    };
    let own = lines.len() - 1;
    lines.push(format!("{indent}{block}{carriage}"));
    let mut rewrite = Rewrite::new(marker.line, 1, lines);
    rewrite.own = own;
    let previous = marker
        .line
        .checked_sub(1)
        .and_then(|previous| read.lines.get(previous as usize))
        .copied();
    if starts_a_list(read, node) && needs_blank_before_bare_marker(previous) {
        rewrite.blank_before = Some(carriage.to_string());
    }
    let mut plan = LinePlan::new(&read.lines);
    rewrite.apply(&mut plan);
    let text = plan.text();
    let after = ParsedSource::read(&text);
    let expectation = Expectation {
        starts: starts_apart(read, node, &rewrite, &plan),
        ..Expectation::default()
    };
    keeps_structure(read, &after, &plan.splices(), &expectation).map(|_| rewrite)
}

/// 中の項目と行を分け合う外側の項目を、外側の行 (name は空でもよい) と中の項目の行に分けた書き直し
pub(super) fn apart(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
    name: &str,
) -> Option<Rewrite> {
    if first.nested.is_empty() {
        return None;
    }
    let lead = format!("{}{}", first.outer, first.marker);
    let own = added_line(first.marker, name, false);
    let line = format!("{}{own}", first.outer);
    // 外側の印と並べると区切り線に読まれる印は、次の行に書く
    let mut lines = if reads_as_break(&line) {
        let indent = write_indent(advance(0, first.outer), first.outer.contains('\t'));
        vec![
            first.outer.trim_end_matches([' ', '\t']).to_string(),
            format!("{indent}{own}"),
        ]
    } else {
        vec![line]
    };
    let own = lines.len() - 1;
    for line in &mut lines {
        line.push_str(first.carriage);
    }
    if !name.is_empty() && !interrupts_paragraph(first.nested) {
        lines.push(first.carriage.to_string());
    }
    lines.push(format!(
        "{}{}{}",
        write_indent(advance(0, &lead), lead.contains('\t')),
        first.nested,
        first.carriage
    ));
    let mut rewrite = Rewrite::new(first.index, 1, lines);
    rewrite.own = own;
    let previous = first
        .index
        .checked_sub(1)
        .and_then(|previous| read.lines.get(previous as usize))
        .copied();
    if name.is_empty() && starts_a_list(read, node) && needs_blank_before_bare_marker(previous) {
        rewrite.blank_before = Some(first.carriage.to_string());
    }
    Some(rewrite)
}

/// 中の項目と行を分け合う外側の項目を、自分だけの行を持つ形にする書き直し。形が変わって読まれるなら None。
/// 上の行が印の形の字でも段落の続きのことがあるので、空行なしで読まれなければ、はさんでもう 1 度確かめる
pub(super) fn own_line(read: &ParsedSource<'_>, node: &OutlineNode) -> Option<Rewrite> {
    let first = read.first_line(node)?;
    let tight = apart(read, node, &first, "")?;
    let mut spaced = tight.clone();
    spaced.blank_before = Some(first.carriage.to_string());
    [tight, spaced].into_iter().find(|rewrite| {
        let mut plan = LinePlan::new(&read.lines);
        rewrite.apply(&mut plan);
        let text = plan.text();
        let after = ParsedSource::read(&text);
        let expectation = Expectation {
            starts: starts_apart(read, node, rewrite, &plan),
            ..Expectation::default()
        };
        keeps_structure(read, &after, &plan.splices(), &expectation).is_some()
    })
}

/// 行の数を変えずに印を外した列 plan で、項目の印だけになった行 (原文の添字の並び) と、下の中身との間の空行を外す。印だけの項目は
/// 次の空行で終わるので、空行があると、中身が項目の外に出る
pub(super) fn close_gaps(read: &ParsedSource<'_>, plan: &mut LinePlan<'_>, mut lines: Vec<u32>) {
    let line = |at: u32| read.lines.get(at as usize).copied();
    lines.sort_unstable();
    // 下から外すと、上の行の位置は変わらない
    for index in lines.into_iter().rev() {
        let is_emptied = plan.line(index as usize).is_some_and(is_bare_marker)
            && !line(index).is_some_and(is_bare_marker);
        let end = read.items_on_line(index).last().map(|item| item.lines.end);
        let Some(end) = end.filter(|_| is_emptied) else {
            continue;
        };
        let below = index + 1..end;
        let gap = below
            .clone()
            .take_while(|at| line(*at).is_none_or(is_blank));
        let gap = gap.count();
        if gap < below.len() {
            plan.remove(index as usize + 1, gap);
        }
    }
}

/// 書き直しで 1 行目の行が変わるノードと、書き直しを当てた列 plan での行。分けた項目と同じ行の項目と、上の参照の定義を残して
/// 書き直した見出し
pub(super) fn starts_apart(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    rewrite: &Rewrite,
    plan: &LinePlan<'_>,
) -> Vec<(u32, u32)> {
    let Some(own) = read.item(ItemId::Node(node.id)) else {
        let line = plan.position_of(to_u32(rewrite.start));
        let line = line.map(|line| (node.id, to_u32(line)));
        return line.into_iter().collect();
    };
    let Some(top) = plan.position_of(own.marker.line) else {
        return Vec::new();
    };
    let line_of = |at: usize| to_u32(top + at);
    read.items_on_line(own.marker.line)
        .into_iter()
        .filter_map(|item| {
            let at = match item.marker.start.cmp(&own.marker.start) {
                Ordering::Less => 0,
                Ordering::Equal => rewrite.own,
                Ordering::Greater => rewrite.lines.len() - 1,
            };
            match item.id {
                ItemId::Node(id) => Some((id, line_of(at))),
                ItemId::Wrapper(_) => None,
            }
        })
        .collect()
}

// 行のいちばん外側の項目が、リストの最初の項目か
fn starts_a_list(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    let Some(own) = read.item(ItemId::Node(node.id)) else {
        return false;
    };
    let Some(outermost) = read.items_on_line(own.marker.line).into_iter().next() else {
        return false;
    };
    read.list_items(outermost.list)
        .first()
        .is_some_and(|first| first.id == outermost.id)
}

/// 項目の書き始め (字下げを外したもの) が、すぐ上の段落に割り込んでリストを始められるか。
/// 2 以上の番号と、印だけの行は、段落の続きか下線の見出しに読まれる
pub(super) fn interrupts_paragraph(item: &str) -> bool {
    let digits = item.len() - item.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let after = item.get(digits + 1..).unwrap_or_default();
    (digits == 0 || item[..digits].parse() == Ok(1_u64))
        && !after.trim_matches([' ', '\t']).is_empty()
}
