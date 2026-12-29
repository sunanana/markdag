// 原文なし。
// 書き換える部分に書いた参照の定義のうち、残るもののリンク先を決めているものを、残る所へ移す直し。
// - 消すか動かす部分のものは、その部分の前へ出す
// - 書き換えるか外す詳細の中のものは、引用の下 (項目の中) へ出す
use std::collections::HashSet;
use std::ops::Range;

use super::blocks::{ParsedSource, start_line};
use super::cutting::{is_bare_marker, reads_as_break};
use super::first_line::definition_row;
use super::frontmatter::with_markdag;
use super::items::ItemId;
use super::lines::{LinePlan, is_blank, split_carriage};
use super::names::joined_body;
use super::ready_for_key::adds_key;
use super::reshape::without_indent;
use super::shape::{is_atx_line, write_indent};
use super::titled::front_end;
use crate::model::util::to_u32;
use crate::parse::{Leaf, LeafKind, WrittenBody, WrittenDefinition, WrittenKind};
use crate::types::{EditOp, OutlineNode};

// 参照の定義の行き先を、残るもののどれが使っているかを見るための印
const PROBE: &str = "markdag-definition-";

/// 消すか動かす部分の定義のうち、残るもののリンク先を決めているものを、その部分の前へ出した行の列。書ける所が違うものを、試す順に並べる
pub(super) fn definitions_left<'a>(
    read: &'a ParsedSource<'a>,
    body: &WrittenBody,
    op: &EditOp,
    carriage: &str,
) -> Vec<LinePlan<'a>> {
    ways_to_leave(read, body, op, carriage).unwrap_or_default()
}

/// ノードを動かすと、同じ名前の定義の先と後が入れ替わるとき、リンク先を決めている定義の写しを、文書の始めに書いた行の列。
/// 動かす部分から取り除けない書き方 (引用の中など) でも、どのリンク先も変わらない
pub(super) fn definitions_on_top<'a>(
    read: &'a ParsedSource<'a>,
    body: &WrittenBody,
    op: &EditOp,
    carriage: &str,
) -> Option<LinePlan<'a>> {
    let EditOp::MoveNode { node, .. } = op else {
        return None;
    };
    let lines = read.block_lines(read.find(node)?)?;
    let mut inside: Vec<usize> = (body.definitions.iter())
        .filter(|definition| lines.contains(&definition.lines.start))
        .map(|definition| definition.first)
        .collect();
    inside.sort_unstable();
    inside.dedup();
    let deciding: Vec<&WrittenDefinition> = inside
        .into_iter()
        .filter(|first| {
            let mut same = body.definitions.iter();
            same.any(|other| other.first == *first && !lines.contains(&other.lines.start))
        })
        .filter_map(|first| body.definitions.get(first))
        .collect();
    let mut plan = LinePlan::new(&read.lines);
    let top = (to_u32(front_end(read)), 0);
    write_definitions(read, &top, &deciding, carriage, &mut plan)?;
    (!deciding.is_empty()).then_some(plan)
}

fn ways_to_leave<'a>(
    read: &'a ParsedSource<'a>,
    body: &WrittenBody,
    op: &EditOp,
    carriage: &str,
) -> Option<Vec<LinePlan<'a>>> {
    let (nodes, moves): (Vec<&OutlineNode>, bool) = match op {
        EditOp::DeleteNodes { nodes } => (
            nodes.iter().filter_map(|node| read.find(node)).collect(),
            false,
        ),
        EditOp::MoveNode { node, .. } => (read.find(node).into_iter().collect(), true),
        _ => return None,
    };
    let ranges: Vec<(&OutlineNode, Range<u32>)> = nodes
        .into_iter()
        .filter_map(|node| Some((node, read.block_lines(node)?)))
        .collect();
    let range_of = |definition: &WrittenDefinition| {
        ranges
            .iter()
            .position(|(_, lines)| lines.contains(&definition.lines.start))
    };
    let inside: Vec<(usize, &WrittenDefinition)> = body
        .definitions
        .iter()
        .filter_map(|definition| Some((range_of(definition)?, definition)))
        .collect();
    let chosen: Vec<(usize, &WrittenDefinition)> = if moves {
        // 動かすと、同じ名前の定義の先と後が入れ替わりうる
        let elsewhere: HashSet<usize> = body
            .definitions
            .iter()
            .filter(|definition| range_of(definition).is_none())
            .map(|definition| definition.first)
            .collect();
        let is_shared = |definition: &WrittenDefinition| elsewhere.contains(&definition.first);
        inside
            .into_iter()
            .filter(|(_, found)| is_shared(found))
            .collect()
    } else {
        let left: Vec<&WrittenDefinition> = inside.iter().map(|(_, found)| *found).collect();
        let lines: Vec<Range<u32>> = ranges.iter().map(|(_, lines)| lines.clone()).collect();
        let used = used_by_the_rest(read, &left, &lines, false)?;
        inside
            .into_iter()
            .zip(used)
            .filter_map(|(found, used)| used.then_some(found))
            .collect()
    };
    if chosen.is_empty() {
        return None;
    }
    let deleted: Vec<Range<u32>> = ranges.iter().map(|(_, lines)| lines.clone()).collect();
    let written = |(without, place): (bool, Place)| {
        let mut plan = LinePlan::new(&read.lines);
        if without {
            for (_, definition) in chosen.iter().rev() {
                taken_out(read, definition, &mut plan)?;
            }
        }
        for (index, (node, _)) in ranges.iter().enumerate().rev() {
            let rows = chosen
                .iter()
                .filter(|(range, _)| *range == index)
                .map(|(_, definition)| *definition);
            let rows: Vec<&WrittenDefinition> = rows.collect();
            if !rows.is_empty() {
                let place = place_of(read, body, node, &deleted, place)?;
                write_definitions(read, &place, &rows, carriage, &mut plan)?;
            }
        }
        Some(plan)
    };
    // 動かす部分には残さない。取り除けない書き方なら、前に写しを書くだけにする
    let places = [Place::Before, Place::Above, Place::List];
    let ways = [moves, false].map(|without| places.map(|place| (without, place)));
    Some(ways.into_iter().flatten().filter_map(written).collect())
}

// 定義ごとに、消さない所のリンク先を決めているか。行き先を 1 つずつ違う印に替えて読み、残る所のブロック (図に出ないものも) に出る印を見る。
// adds_key なら、markdag キーを足したあとにリンクになるものも見る
fn used_by_the_rest(
    read: &ParsedSource<'_>,
    inside: &[&WrittenDefinition],
    ranges: &[Range<u32>],
    adds_key: bool,
) -> Option<Vec<bool>> {
    if inside.is_empty() {
        return Some(Vec::new());
    }
    let mut plan = LinePlan::new(&read.lines);
    for (index, definition) in inside.iter().enumerate().rev() {
        let first = definition.lines.start as usize;
        let line = read.lines.get(first)?;
        let start = line.find(definition.text.first()?.as_str())?;
        plan.rewrite(
            first,
            format!(
                "{}[{}]: {PROBE}{index}-",
                line.get(..start)?,
                definition.label
            ),
        );
        plan.remove(first + 1, definition.lines.len() - 1);
    }
    let text = plan.text();
    let probed = ParsedSource::read(&text);
    if probed.leaves.len() != read.leaves.len() {
        return None;
    }
    let is_left = |start: u32| !ranges.iter().any(|lines| lines.contains(&start));
    let lines: Vec<&str> = text.split('\n').collect();
    let keyed = (adds_key && !read.parsed.extracted)
        .then(|| with_markdag(&text, &lines).ok())
        .flatten()
        .map(|(plan, _)| plan.text());
    let keyed = keyed.as_deref().map(ParsedSource::read);
    // 印に替えた定義は 1 行になっているので、2 行目からの分を足して、もとの行に戻す
    let old_line = |line: u32| {
        inside.iter().fold(line, |line, definition| {
            let rows = &definition.lines;
            if line > rows.start {
                line + (rows.end - rows.start - 1)
            } else {
                line
            }
        })
    };
    let after = keyed.iter().flat_map(|keyed| {
        let added = to_u32(keyed.lines.len().saturating_sub(lines.len()));
        let leaves = keyed.leaves.iter();
        leaves.filter(move |leaf| is_left(old_line(leaf.lines.start.saturating_sub(added))))
    });
    let rest: Vec<&str> = (read.leaves.iter().zip(probed.leaves.iter()))
        .filter(|(leaf, _)| is_left(leaf.lines.start))
        .map(|(_, probed)| probed)
        .chain(after)
        .map(|probed| probed.text.as_str())
        .collect();
    let is_used = |index: usize| {
        let probe = format!("{PROBE}{index}-");
        rest.iter().any(|text| text.contains(&probe))
    };
    Some((0..inside.len()).map(is_used).collect())
}

// ノードの前の、定義を書く所
#[derive(Clone, Copy)]
enum Place {
    // ノードのすぐ前。ノードが入っている所の桁
    Before,
    // すぐ上の項目の中身の終わり。番号付きのリストは、間に定義を書くと番号が書いたとおりの数から始まる
    Above,
    // ノードの入っているリストの前
    List,
}

// 定義を書く行と桁。deleted の行に入る所は選ばない
fn place_of(
    read: &ParsedSource<'_>,
    body: &WrittenBody,
    node: &OutlineNode,
    deleted: &[Range<u32>],
    place: Place,
) -> Option<(u32, usize)> {
    let line = start_line(node)?;
    let index = body
        .blocks
        .iter()
        .position(|block| block.lines.start == line)?;
    let block = body.blocks.get(index)?;
    let is_deleted = |line: u32| deleted.iter().any(|lines| lines.contains(&line));
    let mut above = body
        .blocks
        .iter()
        .enumerate()
        .take(index)
        .filter(|(_, above)| {
            above.holder == block.holder
                && above.kind == block.kind
                && !matches!(above.kind, WrittenKind::Other)
        });
    match place {
        Place::Before => Some((line, block.column)),
        Place::Above => above
            .rev()
            .filter(|(_, above)| !is_deleted(above.lines.start))
            .find_map(|(index, above)| {
                let mut inside = body.blocks.iter().skip(index + 1);
                let inside = inside.find(|block| block.holder == Some(index))?;
                Some((above.lines.end, inside.column))
            }),
        Place::List => above
            .next()
            .map(|(_, first)| (first.lines.start, first.column)),
    }
    .filter(|(line, _)| (*line as usize) < read.lines.len())
}

/// 定義 definitions の写しを、行と桁の所に、前後と空行で分けて書く
pub(super) fn write_definitions(
    read: &ParsedSource<'_>,
    (line, column): &(u32, usize),
    definitions: &[&WrittenDefinition],
    carriage: &str,
    plan: &mut LinePlan<'_>,
) -> Option<()> {
    let at = plan.position_of(*line)?;
    let text = read.lines.get(*line as usize)?;
    let indent = write_indent(*column, text.starts_with('\t'));
    let rows = definitions.iter().flat_map(|definition| {
        let rows = definition.text.iter().enumerate();
        rows.map(|(row, text)| format!("{indent}{}{carriage}", definition_row(text, row == 0)))
    });
    let mut rows: Vec<String> = rows.collect();
    if !is_blank(text) {
        rows.push(carriage.to_string());
    }
    let above = at.checked_sub(1).and_then(|above| plan.line(above));
    if above.is_some_and(|above| {
        !(is_blank(above) || is_atx_line(above) || is_bare_marker(above) || at == front_end(read))
    }) {
        rows.insert(0, carriage.to_string());
    }
    plan.insert(at, rows);
    Some(())
}

// 定義を、書いてある所から取り除く
fn taken_out(
    read: &ParsedSource<'_>,
    definition: &WrittenDefinition,
    plan: &mut LinePlan<'_>,
) -> Option<()> {
    let (first, end) = (definition.lines.start, definition.lines.end);
    let marker_item = read.items_on_line(first).pop();
    let blank = |line: u32| {
        let line = read.lines.get(line as usize);
        line.is_none_or(|line| is_blank(line))
    };
    let Some(item) = marker_item else {
        let at = plan.position_of(first)?;
        // 定義から続く段落の行は、定義がなければ、印に読まれる形のことがある
        let continues = read.leaves.iter().any(|leaf| {
            leaf.kind != LeafKind::Html && leaf.lines.contains(&first) && leaf.lines.contains(&end)
        });
        if continues && let Some(below) = plan.position_of(end) {
            let (line, carriage) = split_carriage(plan.line(below)?);
            let text = without_indent(line);
            let indent = &line[..line.len() - text.len()];
            let line = format!("{indent}{}{carriage}", joined_body(indent, text, ""));
            plan.rewrite(below, line);
        }
        plan.remove(at, (end - first) as usize);
        // 前後の空行が重なれば 1 つにする
        let is_blank_at = |at: Option<usize>| at.and_then(|at| plan.line(at)).is_some_and(is_blank);
        if is_blank_at(at.checked_sub(1)) && is_blank_at(Some(at)) {
            plan.remove(at, 1);
        }
        return Some(());
    };
    // 印の行に書いた定義: あとに続く中身を印の行へ上げる。上げられなければ、印だけの行にする
    let line = read.lines.get(first as usize)?;
    let (text, carriage) = split_carriage(line);
    let lead = text.get(..item.marker.content as usize)?;
    let next = (end..item.lines.end).find(|line| !blank(*line));
    let node = match item.id {
        ItemId::Node(id) => read.node(id),
        ItemId::Wrapper(_) => None,
    };
    let name = node.and_then(|node| read.head_of(node).name_line);
    let at = plan.position_of(first)?;
    match next {
        Some(next) if next == end && name == Some(next) => {
            let name = split_carriage(plan.line(plan.position_of(next)?)?).0;
            let name = without_indent(name).to_string();
            let body = name.trim_end_matches([' ', '\t']);
            let rest = &name[body.len()..];
            plan.rewrite(
                at,
                format!("{lead}{}{rest}{carriage}", joined_body(lead, body, rest)),
            );
            plan.remove(at + 1, (next - first) as usize);
        }
        _ => {
            let bare = lead.trim_end_matches([' ', '\t']);
            if reads_as_break(bare) {
                return None;
            }
            plan.rewrite(at, format!("{bare}{carriage}"));
            plan.remove(at + 1, (next.unwrap_or(end) - first) as usize - 1);
        }
    }
    Some(())
}

/// 詳細の引用の中の定義のうち、詳細のほかのリンク先を決めているものを、引用の下に出した行の列。書ける所が違うものを、試す順に並べる:
/// 詳細の最後の引用の下と、後ろに同じ名前の定義があっても先に読まれるよう、定義を書いてあった引用のすぐ下
pub(super) fn definitions_below_details<'a>(
    read: &'a ParsedSource<'a>,
    body: &WrittenBody,
    op: &EditOp,
    carriage: &str,
) -> Vec<LinePlan<'a>> {
    let EditOp::SetDetails { node, .. } = op else {
        return Vec::new();
    };
    let ranges: Vec<Range<u32>> = (read.find(node).into_iter())
        .flat_map(|node| read.editable_quotes_of(node).iter())
        .map(|range| range.start..range.end)
        .collect();
    let is_inside = |found: &&WrittenDefinition| {
        found.in_quote
            && ranges
                .iter()
                .any(|lines| lines.contains(&found.lines.start))
    };
    let inside: Vec<&WrittenDefinition> = body.definitions.iter().filter(is_inside).collect();
    let Some(used) = used_by_the_rest(read, &inside, &ranges, adds_key(read, op)) else {
        return Vec::new();
    };
    let chosen = inside.iter().zip(used).filter(|(_, used)| *used);
    let chosen: Vec<&WrittenDefinition> = chosen.map(|(found, _)| *found).collect();
    let Some(first) = chosen.first() else {
        return Vec::new();
    };
    // 詳細に残る同じ名前の定義は、引用の下へ出したものより先に読まれるので、一緒に外す
    let shadowed: Vec<&WrittenDefinition> = (inside.iter().copied())
        .filter(|found| chosen.iter().any(|chosen| chosen.first == found.first))
        .collect();
    let own = (ranges.iter()).position(|lines| lines.contains(&first.lines.start));
    let places = [
        Some(ranges.len() - 1),
        own.filter(|own| own + 1 < ranges.len()),
    ];
    let places = places.into_iter().flatten();
    // 外すと下に続く字の読まれ方が変わる書き方なら、引用の中のものは残して、写しを書くだけにする
    let ways = [true, false].map(|takes_out| places.clone().map(move |place| (takes_out, place)));
    let plans = ways.into_iter().flatten().filter_map(|(takes_out, place)| {
        let mut plan = LinePlan::new(&read.lines);
        write_below_quote(read, body, &mut plan, ranges.get(place)?, &chosen, carriage)?;
        for definition in shadowed.iter().rev().filter(|_| takes_out) {
            take_out_of_quote(read, body, &mut plan, &ranges, definition, carriage)?;
        }
        Some(plan)
    });
    plans.collect()
}

// 行の範囲 lines の引用の下に、空行をはさんで、定義 chosen を書く
fn write_below_quote(
    read: &ParsedSource<'_>,
    body: &WrittenBody,
    plan: &mut LinePlan<'_>,
    lines: &Range<u32>,
    chosen: &[&WrittenDefinition],
    carriage: &str,
) -> Option<()> {
    let end = read.filled_end(lines.start, lines.end) as usize;
    let quote = body
        .blocks
        .iter()
        .find(|block| block.kind == WrittenKind::Quote && block.lines.contains(&lines.start))?;
    let indent = write_indent(quote.column, false);
    let mut written = vec![carriage.to_string()];
    written.extend(chosen.iter().flat_map(|definition| {
        let texts = definition.text.iter().enumerate();
        texts.map(|(row, text)| format!("{indent}{}{carriage}", definition_row(text, row == 0)))
    }));
    // 浅い桁から始まる次の項目は、空行がなくても定義に続かない
    let marker = read
        .items_on_line(to_u32(end))
        .first()
        .map(|item| item.marker.start);
    let ends_here = marker.is_some_and(|start| (start as usize) < quote.column);
    if !ends_here && read.lines.get(end).is_some_and(|line| !is_blank(line)) {
        written.push(carriage.to_string());
    }
    if end == read.lines.len() {
        // 改行で終わらない文書
        let last = plan.line(end - 1)?.to_string();
        plan.rewrite(end - 1, format!("{last}{carriage}"));
        let text = written.pop()?;
        written.push(split_carriage(&text).0.to_string());
    }
    plan.insert(end, written);
    Some(())
}

// 詳細の引用 (行の範囲 ranges) から、定義 definition の行を外す
fn take_out_of_quote(
    read: &ParsedSource<'_>,
    body: &WrittenBody,
    plan: &mut LinePlan<'_>,
    ranges: &[Range<u32>],
    definition: &WrittenDefinition,
    carriage: &str,
) -> Option<()> {
    let first = definition.lines.start;
    let own = ranges.iter().find(|lines| lines.contains(&first))?;
    // 印を省いた行に書いた定義では、引用の 1 行目の印
    let row = split_carriage(read.lines.get(first as usize)?).0;
    let lead = row.get(..row.find(definition.text.first()?)?)?;
    // 引用の中の項目の、印の行に書いた定義は、外すと、下に続く字の入る所が変わる
    if lead.contains('>') && !lead.trim_end_matches([' ', '\t']).ends_with('>') {
        return None;
    }
    let marked = if lead.contains('>') { first } else { own.start };
    let line = split_carriage(read.lines.get(marked as usize)?).0;
    let quote_mark = line.get(..=line.find('>')?)?;
    if let Some(row) = row_below(read, body, definition, quote_mark)
        && let Some(at) = plan.position_of(definition.lines.end)
    {
        plan.rewrite(at, row);
    }
    // 引用の 1 行目は、引用が残るよう印だけの行にする
    let keeps_mark = own.start == first;
    let at = plan.position_of(first)?;
    if keeps_mark {
        plan.rewrite(at, format!("{quote_mark}{carriage}"));
    }
    let count = definition.lines.len() - usize::from(keeps_mark);
    plan.remove(at + usize::from(keeps_mark), count);
    Some(())
}

// 引用の中の定義 definition のすぐ下に続く段落か定義の行を、上に定義の行がなくても同じに読まれるよう、引用の印 quote_mark のあとに書いたもの。
// 段落の続きの行は、印を省くか深く下げて書けるので、そのままでは、字下げのコードなどに読まれることがある
fn row_below(
    read: &ParsedSource<'_>,
    body: &WrittenBody,
    definition: &WrittenDefinition,
    quote_mark: &str,
) -> Option<String> {
    let below = definition.lines.end;
    let is_text = |leaf: &Leaf| {
        leaf.kind == LeafKind::Text && leaf.lines.start < below && below < leaf.lines.end
    };
    let (line, carriage) = split_carriage(read.lines.get(below as usize)?);
    let line = line.trim_start_matches([' ', '\t']);
    let mut definitions = body.definitions.iter();
    if let Some(next) = definitions.find(|next| next.lines.start == below) {
        let has_no_mark = next.run == definition.run && !line.starts_with('>');
        return has_no_mark.then(|| format!("{quote_mark} {line}{carriage}"));
    }
    if !read.leaves.iter().any(is_text) {
        return None;
    }
    let text = if body.lazy_lines.iter().any(|(at, _)| *at == below) {
        line
    } else {
        let inner = line.strip_prefix('>')?.trim_start_matches([' ', '\t']);
        // 引用の中の引用
        (!inner.starts_with('>')).then_some(inner)?
    };
    let lead = format!("{quote_mark} ");
    Some(format!("{lead}{}{carriage}", joined_body(&lead, text, "")))
}
