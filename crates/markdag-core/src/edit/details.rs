// 原文なし。
// 詳細の書き換え (setDetails)。項目の詳細は項目の直下の引用 (子の後ろのものも)、見出しの詳細は見出しのすぐ下 (空行だけをはさんでよい) の引用で、
// どちらも引用の中の怠惰な続きの行 (行頭に > のない続きの行) を含む。どの行が引用かは解析が渡す (コードの中の > は引用ではない)。
// 入力を改行で行に分け、先頭と末尾の空の行を外して、行ごとに `> ` で書く (空の行は `>` だけ)。
// 書いてある詳細の行があれば怠惰な続きの行ごと全部を外し、最初の詳細の行の位置に書く (中身が今と同じでも、怠惰な続きの行があれば > 付きで書き直す)。
// なければ、項目は最初の段落のあと (段落がなければ、最後のブロックのあとに空行をはさんで) に、見出しは見出しの行 (下線の見出しは下線の行) の
// すぐ次に入れる。字下げは、項目は子の項目の字下げで、子の後ろに書くときは項目の内容の桁 (深いと子の中身に読まれる)、見出しは字下げなし。
// 書いた引用か、引用を外した所の上の行に、すぐ下の行が続けて読まれるなら、空行を 1 つはさむ。見出しに足すときは、次の行が空でなければいつもはさむ。
// 空の入力は詳細の行を外し、重なった空行を詰める。ただ 1 つの中身だった詳細を外すと、子を持つ項目は図から消え、中の最初の項目を選ぶ。
// 行のないルート、表とコードと画像は断る。
// markdag キーのない文書は、書き換えが要るときだけ markdag: を足してから書く (詳細は markdag キーのある文書でだけ抜き出されるため)。
// 見出しの下の引用は、キーがなければ図に出ないが、足せば詳細に読まれるので、詳細として読んで書き換える。図に出ていないので、
// 字が同じなら書き方も直さず、外すだけなら markdag: を足さない。
// 書いたあとの原文を解析し直し、本文の形が変わらず、詳細がねらいの文字と、書いた行の引用 1 つに読まれることを確かめる。
use super::blocks::ParsedSource;
use super::body::{BodyEdit, finish};
use super::cutting::is_bare_marker;
use super::first_line::below_marker;
use super::frontmatter::Marking;
use super::lines::{LinePlan, carriage_of, collapse_blank_runs, cut_lines, is_blank};
use super::names::input_lines;
use super::refs::Follow;
use super::shape::{Indentation, LineShape, content_indent, nested_shape};
use super::verify::{Correspondence, Expectation, keeps_structure, target_of};
use super::{STALE_NODE, STRUCTURE_CHANGED, refused, unchanged};
use crate::model::util::js_trim;
use crate::parse::joins_above;
use crate::types::{
    EditOp, EditReasonCode, EditSelection, EditSourceResult, LineRange, NodeKind, NodeTarget,
    OutlineNode,
};

// 詳細を変えない理由の文
const SAME_DETAILS: &str = "詳細が今と同じです";

/// 見出しか項目の詳細を text にする (空なら詳細を外す)。選ぶのは同じノード
pub(super) fn set_details(source: &str, target: &NodeTarget, text: &str) -> EditSourceResult {
    let before = ParsedSource::read(source);
    let Some(node) = before.find(target) else {
        return refused(EditReasonCode::StaleNode, STALE_NODE);
    };
    match before.kind_of(node) {
        NodeKind::Block => {
            return refused(
                EditReasonCode::BlockNode,
                "表、コード、画像のノードは詳細を持てないので、詳細を書けません",
            );
        }
        NodeKind::Root => {
            return refused(
                EditReasonCode::NoSourceLine,
                "このノードは原文に自分の行を持たない (行のないルート) ので、詳細を書けません",
            );
        }
        NodeKind::Heading | NodeKind::Item => {}
    }
    let rows = detail_rows(text);
    let aim = (!rows.is_empty()).then(|| rows.join("\n"));
    // 同じかは今の詳細の読み方 (inspectNode の details) で比べる。markdag キーのない文書でも、変わらなければ markdag: を足さない。
    // ただし今の詳細に怠惰な続きの行があれば、中身が同じでも詳細の行を全部 > 付きで書き直す (図の詳細は変わらない)
    if before.details_of(node) == aim && !before.has_lazy_detail_lines(node) {
        return unchanged(EditReasonCode::NothingToChange, SAME_DETAILS);
    }
    // markdag: を足すと 1 行目は文字に読まれるので、そこから始まるブロックは、中身が変わらないよう次の行へ移しておく
    let mut settled = LinePlan::new(&before.lines);
    let moved = (!before.parsed.extracted)
        .then(|| below_marker(&before, node))
        .flatten();
    if let Some(moved) = &moved {
        moved.apply(&mut settled);
    }
    let settled_text = moved.as_ref().map(|_| settled.text());
    let source = settled_text.as_deref().unwrap_or(source);
    // 置き換えてよいのは、今の詳細の行だけ
    let old_rows: Vec<u32> = before
        .detail_lines(node)
        .into_iter()
        .filter_map(|line| u32::try_from(settled.position_of(line)?).ok())
        .collect();
    let unmarked = ParsedSource::read(source);
    let Some(node) = unmarked.node(node.id) else {
        return refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
    };
    let marking = if unmarked.parsed.extracted || !needs_key(&unmarked, node, text) {
        None
    } else {
        match Marking::of(source, &unmarked, &[node]) {
            Ok(marking) => Some(marking),
            Err(result) => return result,
        }
    };
    let marked_text = marking
        .as_ref()
        .map_or(source, |marking| marking.text.as_str());
    let marked = ParsedSource::read(marked_text);
    let id = match &marking {
        Some(marking) => marking
            .ids(&unmarked, &marked, &[node])
            .and_then(|ids| ids.first().copied()),
        None => Some(node.id),
    };
    let Some(node) = id.and_then(|id| marked.node(id)) else {
        return refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
    };
    // markdag: を足すと、コードの中の > の行も引用に読まれることがあるので、足したあとの木の詳細の行は使わない
    let quoted = match &marking {
        Some(marking) => old_rows
            .into_iter()
            .filter_map(|line| u32::try_from(marking.plan.position_of(line)?).ok())
            .collect(),
        None => old_rows,
    };
    let Some((plan, written)) =
        details_plan(&marked, node, &quoted, &rows, carriage_of(marked_text))
    else {
        return refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
    };
    let text = plan.text();
    let aim = Aim {
        id: node.id,
        details: aim,
        kept: marked
            .detail_lines(node)
            .into_iter()
            .filter(|line| !quoted.contains(line))
            .collect(),
    };
    let (correspondence, selected) = match verified(&marked, &plan, &text, &aim, written) {
        Ok(verified) => verified,
        Err(result) => return result,
    };
    let Some(marking) = &marking else {
        let edit = BodyEdit {
            plan,
            text,
            correspondence,
            selected,
            rename: false,
            follow: Follow::default(),
        };
        return finish(&marked, Ok(edit));
    };
    // markdag キーのなかった文書に参照はないので、本文だけを書き換える
    let after = ParsedSource::read(&text);
    EditSourceResult::Edited {
        splices: settled.then(&marking.plan.then(&plan)).splices(),
        select: EditSelection::Nodes {
            nodes: after.node(selected).map(target_of).into_iter().collect(),
        },
        rename: None,
        notes: marking.notes(&unmarked),
        tag: None,
    }
}

/// markdag キーのない文書の見出しの下の引用を、今と同じ字にする操作なら、変えない理由。図に出ていない引用なので、怠惰な続きの行も
/// 前後の空の行も、書いてあるまま残す。書き方を直してやり直すと引用の字も変わりうるので、もとの原文 source で比べる
pub(super) fn same_unshown_details(source: &str, op: &EditOp) -> Option<EditSourceResult> {
    let EditOp::SetDetails { node, text } = op else {
        return None;
    };
    let read = ParsedSource::read(source);
    let node = read.find(node)?;
    if read.parsed.extracted || read.kind_of(node) != NodeKind::Heading {
        return None;
    }
    let is_same = detail_rows(&read.details_of(node)?) == detail_rows(text);
    is_same.then(|| unchanged(EditReasonCode::NothingToChange, SAME_DETAILS))
}

/// markdag キーのない文書 read のノードの詳細を text にするのに、markdag: を足すか。見出しの下の引用は、外すだけなら足さない
pub(super) fn needs_key(read: &ParsedSource<'_>, node: &OutlineNode, text: &str) -> bool {
    read.kind_of(node) != NodeKind::Heading || !detail_rows(text).is_empty()
}

// 詳細の入力を行に分けたもの。先頭と末尾の空の行 (空白だけの行を含む) を外す。空白だけの入力は行なし (詳細を外す)
fn detail_rows(text: &str) -> Vec<&str> {
    let rows = input_lines(text);
    let filled = |row: &str| !js_trim(row).is_empty();
    let Some(first) = rows.iter().position(|row| filled(row)) else {
        return Vec::new();
    };
    let last = rows.iter().rposition(|row| filled(row)).unwrap_or(first);
    rows[first..=last].to_vec()
}

// 詳細の行を書いた行の列と、書いた引用の行の位置 (書き換えたあとの行の添字。詳細を外したときは None)
// quoted は、置き換える今の詳細の行
fn details_plan<'a>(
    read: &'a ParsedSource<'a>,
    node: &OutlineNode,
    quoted: &[u32],
    rows: &[&str],
    carriage: &str,
) -> Option<(LinePlan<'a>, Option<LineRange>)> {
    let Some(&first) = quoted.first() else {
        return inserted(read, node, rows, carriage);
    };
    let original = &read.lines;
    // 外す行: 詳細の行と、2 つ以上の引用ブロックに分かれた詳細の間の空行 (間が空行だけのもの)
    let mut removed = vec![false; original.len()];
    for index in quoted {
        removed[*index as usize] = true;
    }
    for pair in quoted.windows(2) {
        let between = pair[0] as usize + 1..pair[1] as usize;
        if original
            .get(between.clone())
            .is_some_and(|lines| lines.iter().all(|line| is_blank(line)))
        {
            removed[between].fill(true);
        }
    }
    // 印だけの行のすぐ下の詳細を外すときは、あとの空行も外す。印だけの行の次が空行だと、中身が項目から外れる
    let bare = node.lines.as_ref().filter(|lines| {
        let marker_line = original.get(lines.start as usize);
        rows.is_empty()
            && first == lines.start + 1
            && marker_line.is_some_and(|line| is_bare_marker(line))
    });
    if let Some(lines) = bare {
        for index in first as usize..lines.end as usize {
            if !(removed[index] || is_blank(original[index])) {
                break;
            }
            removed[index] = true;
        }
    }
    // 外した所の上の行に、下の行が続けて読まれるなら、外す行の 1 つを空行にして残す
    let kept_blank: Vec<usize> = runs(&removed)
        .filter(|run| run.start != first as usize || (rows.is_empty() && bare.is_none()))
        .filter(|run| {
            let above = run.start.checked_sub(1).and_then(|at| original.get(at));
            above.is_some_and(|line| !is_blank(line)) && continues(read, node, run.end, true)
        })
        .map(|run| run.start)
        .collect();
    for &index in &kept_blank {
        removed[index] = false;
    }
    let blank_out = |plan: &mut LinePlan<'_>| {
        for &index in &kept_blank {
            let at = u32::try_from(index)
                .ok()
                .and_then(|index| plan.position_of(index));
            if let Some(at) = at {
                plan.rewrite(at, carriage.to_string());
            }
        }
    };
    if rows.is_empty() {
        // 詳細を外す: 重なった空行を詰める (文書の終わり方は消すときの規則で保つ)
        let mut plan = cut_lines(original, &removed);
        blank_out(&mut plan);
        return Some((plan, None));
    }
    let mut written = quote_rows(read, node, first, rows, carriage)?;
    let count = written.len();
    // 書いてある詳細の行を全部外し、最初の詳細の行の位置に書く。外した所をはさんで重なった空行は詰める
    removed[first as usize] = false;
    collapse_blank_runs(original, &mut removed);
    // 改行で終わる文書の最後の空の要素は外さない (改行で終わる形を保つ)
    if original.last() == Some(&"")
        && let Some(last) = removed.last_mut()
    {
        *last = false;
    }
    let ends_changed = removed.last() == Some(&true) || first as usize + 1 == original.len();
    let below = (first as usize + 1..original.len()).find(|&index| !removed[index]);
    if below.is_some_and(|below| continues(read, node, below, false)) {
        written.push(carriage.to_string());
    }
    let mut plan = LinePlan::new(original);
    blank_out(&mut plan);
    for index in (0..original.len()).rev().filter(|index| removed[*index]) {
        plan.remove(index, 1);
    }
    let at = first as usize;
    plan.remove(at, 1);
    let end = at + written.len();
    plan.insert(at, written);
    if ends_changed {
        // 原文の最後の行を外したら、書いた行のあとに残った空行を外し、新しい最後の行の \r を外す
        // (改行で終わらない形を保ち、単独の \r を作らない)
        while plan.len() > end && plan.line(plan.len() - 1).is_some_and(is_blank) {
            plan.remove(plan.len() - 1, 1);
        }
        if let Some(last) = plan.len().checked_sub(1)
            && let Some(content) = plan.line(last).and_then(|line| line.strip_suffix('\r'))
        {
            let content = content.to_string();
            plan.rewrite(last, content);
        }
    }
    Some((plan, Some(span(at, count))))
}

// 詳細のないノードに詳細を書いた行の列と、書いた引用の行の位置
fn inserted<'a>(
    read: &'a ParsedSource<'a>,
    node: &OutlineNode,
    rows: &[&str],
    carriage: &str,
) -> Option<(LinePlan<'a>, Option<LineRange>)> {
    let (line, apart) = details_position(read, node)?;
    let mut written = quote_rows(read, node, line, rows, carriage)?;
    let mut at = line as usize;
    let quote = at + usize::from(apart);
    let range = span(quote, written.len());
    // 見出しの詳細は、次の行が何でも空行で分ける
    let parted = match read.kind_of(node) {
        NodeKind::Heading => read.lines.get(at).is_some_and(|line| !is_blank(line)),
        _ => continues(read, node, at, false),
    };
    if parted {
        written.push(carriage.to_string());
    }
    if apart {
        written.insert(0, carriage.to_string());
    }
    let mut plan = LinePlan::new(&read.lines);
    at = at.min(plan.len());
    if at == plan.len() {
        // 改行で終わらない文書の末尾: 前の最後の行に \r を足し、書く最後の行には付けない (単独の \r を作らない)
        if let Some(last) = written.last_mut()
            && last.ends_with('\r')
        {
            last.pop();
        }
        let previous = plan.line(at.checked_sub(1)?)?.to_string();
        if !carriage.is_empty() {
            plan.rewrite(at - 1, format!("{previous}{carriage}"));
        }
    }
    plan.insert(at, written);
    Some((plan, Some(range)))
}

// 詳細のないノードに、詳細を足す行と、その前に空行をはさむか
fn details_position(read: &ParsedSource<'_>, node: &OutlineNode) -> Option<(u32, bool)> {
    let lines = node.lines.as_ref()?;
    if read.kind_of(node) == NodeKind::Heading {
        return Some((lines.end, false));
    }
    let head = read.head_of(node);
    if let Some(end) = head.text_end {
        return Some((end, false));
    }
    if let Some(end) = head.body_end {
        return Some((read.filled_end(lines.start, end), !head.hollow));
    }
    if !head.hollow {
        // HTML だけの中身は、読んだ木に行を持たない。印だけの行のすぐ下は、空行をはさむと項目の中身でなくなる
        // 子が、図に出ない項目の中にあることもある
        let children = read.children_start(node);
        let items = (lines.start + 1..children).find(|&line| read.has_items(line..line + 1));
        let end = read.filled_end(lines.start, items.unwrap_or(children));
        let is_below_marker = end.checked_sub(1).is_some_and(|above| {
            let line = read.lines.get(above as usize);
            line.is_some_and(|line| is_bare_marker(line)) && read.has_items(above..end)
        });
        return Some((end, !is_below_marker));
    }
    // 中身がなければ 1 行目のあと。続く空でない行は、参照の定義
    let end = (lines.start + 1..lines.end)
        .find(|&line| {
            read.lines
                .get(line as usize)
                .is_none_or(|text| is_blank(text))
                || read.has_items(line..line + 1)
        })
        .unwrap_or_else(|| lines.end.max(lines.start + 1));
    Some((end, false))
}

// 詳細の字を、line の行に書く引用の行にしたもの
fn quote_rows(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    line: u32,
    rows: &[&str],
    carriage: &str,
) -> Option<Vec<String>> {
    let start = node.lines.as_ref()?.start;
    let indent = if read.kind_of(node) == NodeKind::Heading {
        String::new()
    } else if read.head_of(node).holds_item || read.has_items(start + 1..line) {
        content_indent(read, node)?
    } else {
        match nested_shape(read, node, &Indentation::of(read))? {
            LineShape::Item { indent, .. } => indent,
            LineShape::Heading { .. } => return None,
        }
    };
    let rows = rows.iter().map(|row| {
        let space = if row.is_empty() { "" } else { " " };
        format!("{indent}>{space}{row}{carriage}")
    });
    Some(rows.collect())
}

// at の行が、すぐ上に引用か、引用を外して残った行が来ると、それに続けて読まれるか。
// bare は、上が引用でなく、残った行 (段落でありうる) のとき
fn continues(read: &ParsedSource<'_>, node: &OutlineNode, at: usize, bare: bool) -> bool {
    let Some(line) = read.lines.get(at).filter(|line| !is_blank(line)) else {
        return false;
    };
    let Ok(index) = u32::try_from(at) else {
        return false;
    };
    let text = line.trim_matches([' ', '\t', '\r']);
    // 残った行が見出しか、下の行が次の項目なら、続かない
    let is_next_item = || {
        read.has_items(index..index + 1)
            && node.lines.as_ref().is_none_or(|lines| index >= lines.end)
    };
    if text.starts_with('>')
        || (bare && (read.kind_of(node) == NodeKind::Heading || is_next_item()))
    {
        return false;
    }
    joins_above(if bare { "x" } else { "> x" }, text)
}

// 真の並びの範囲
fn runs(marked: &[bool]) -> impl Iterator<Item = std::ops::Range<usize>> + '_ {
    let mut next = 0;
    std::iter::from_fn(move || {
        let start = next + marked.get(next..)?.iter().position(|marked| *marked)?;
        let rest = &marked[start..];
        let end = start
            + rest
                .iter()
                .position(|marked| !*marked)
                .unwrap_or(rest.len());
        next = end;
        Some(start..end)
    })
}

fn span(at: usize, count: usize) -> LineRange {
    let start = u32::try_from(at).unwrap_or(u32::MAX);
    LineRange {
        start,
        end: start.saturating_add(u32::try_from(count).unwrap_or(u32::MAX)),
    }
}

// 詳細を書くノードと、書いたあとの詳細
struct Aim {
    id: u32,
    // 書いた詳細。外したときは None
    details: Option<String>,
    // 書き換えない引用の行 (書き換える前の行)。1 行目から次の行へ移した引用は、中身のまま残る
    kept: Vec<u32>,
}

// 書き換えたあとの原文を解析し直し、本文の形 (ノードの数、親子、名前、種類) が変わらず、そのノードの詳細がねらいの文字に読まれ、
// 解析が詳細として抜き出す引用が書いた行のちょうど 1 つ (詳細を外したときはなし) か。詳細を外して図に出なくなったノードは、
// 代わりのノードを選ぶ。通れば、書き換える前と後のノードの対応と、選ぶノード
fn verified(
    before: &ParsedSource<'_>,
    plan: &LinePlan<'_>,
    text: &str,
    aim: &Aim,
    written: Option<LineRange>,
) -> Result<(Correspondence, u32), EditSourceResult> {
    let after = ParsedSource::read(text);
    let id = aim.id;
    let expectation = Expectation {
        detailed: Some(id),
        without_details: aim.details.is_none().then_some(id),
        ..Expectation::default()
    };
    let changed = || refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
    let correspondence =
        keeps_structure(before, &after, &plan.splices(), &expectation).ok_or_else(changed)?;
    let selected = correspondence.selectable(id).ok_or_else(changed)?;
    let Some(node) = correspondence.new_id(id).and_then(|id| after.node(id)) else {
        return Ok((correspondence, selected));
    };
    let kept: Vec<u32> = aim
        .kept
        .iter()
        .filter_map(|line| u32::try_from(plan.position_of(*line)?).ok())
        .collect();
    let is_written = |line: &u32| {
        let written = written.as_ref();
        written.is_some_and(|written| (written.start..written.end).contains(line))
    };
    let (details, rest): (Vec<u32>, Vec<u32>) =
        after.detail_lines(node).into_iter().partition(is_written);
    let holds_kept = |range: &&LineRange| {
        kept.iter()
            .any(|line| (range.start..range.end).contains(line))
    };
    let ranges = after.detail_ranges(node).iter();
    if after.quoted_lines(&details) != aim.details
        || rest != kept
        || node.details.is_some() != (aim.details.is_some() || !kept.is_empty())
        || !ranges
            .filter(|range| !holds_kept(range))
            .eq(written.as_ref())
    {
        return Err(refused(
            EditReasonCode::StructureChanged,
            "書いた詳細が、書いたとおりの引用として読まれない (前後の行が引用に続けて読まれるなど) ので、書き換えません",
        ));
    }
    Ok((correspondence, selected))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_details_rows_split_on_every_line_break() {
        assert_eq!(
            detail_rows("a\r\nb\rc\nd\u{2028}e\u{2029}f"),
            ["a", "b", "c", "d", "e", "f"]
        );
        assert_eq!(detail_rows("1 行目\n\n3 行目"), ["1 行目", "", "3 行目"]);
    }
}
