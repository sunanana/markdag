// 原文なし。
// markdag キーを足す操作の前の、書き方の直し。キーのある文書では、項目の 1 行目を文字に読む。キーのない文書で項目の印の行から始まるコードは、
// キーを足すと、コードでなくなるか、別の行がコードに読まれるので、先に次の行へ移して、見え方と中身を保つ。
// 見出し、引用、表、HTML から始まる項目は、文字に変わってよい。ただし、その項目のほかのものの読まれ方まで変わるなら、同じように移す。
// そのほかに読み方の変わる所 (印だけになる行の下の字、引用の中の参照の定義、引用の続きの表の形の行など) は、前と後を比べて見つけ、
// 変わらない書き方に直す。
use std::collections::{BTreeMap, BTreeSet};

use super::blocks::{ParsedSource, start_line};
use super::details::needs_key;
use super::frontmatter::with_markdag;
use super::keyed::{Change, Keyed};
use super::left_definitions::write_definitions;
use super::lines::{LinePlan, carriage_of, composed};
use super::patch::{applied, merged};
use super::reshape::{Fix, Page, Place, without_indent};
use super::verify::reads_the_same;
use crate::model::util::to_u32;
use crate::parse::{
    LeafKind, LineBlock, WrittenBlock, WrittenBody, WrittenDefinition, WrittenKind, line_block,
};
use crate::types::{EditOp, LineSplice};

// 直しを試す回数の上限
const TRIES: usize = 64;
// 1 つの変わる所の中で、直しを試すブロックの数
const OWN_BLOCKS: usize = 4;
// 移す所を探し直す回数の上限。移したあとに読まれ方の変わる所が残るのは、移せない形だけなので、ふつうは 1 回か 2 回で終わる
const ROUNDS: usize = 8;

/// markdag キーを足すと、触らないものの読まれ方が変わる書き方を、変わらない書き方にした原文と、その差し替え。直す所がなければ None
pub(super) fn ready_for_key(source: &str, op: &EditOp) -> Option<(Vec<LineSplice>, String)> {
    let read = ParsedSource::read(source);
    if read.parsed.extracted || !adds_key(&read, op) {
        return None;
    }
    let (mut splices, mut text) = (Vec::new(), source.to_string());
    if starts_items_with_blocks(&read) {
        for _ in 0..ROUNDS {
            let Some((next, written)) = moved_for_key(&text) else {
                break;
            };
            splices = composed(source, &splices, &next);
            text = written;
        }
    }
    for _ in 0..ROUNDS {
        let Some((next, written)) = kept_for_key(&text) else {
            break;
        };
        splices = composed(source, &splices, &next);
        text = written;
    }
    (!splices.is_empty()).then_some((splices, text))
}

/// 詳細を書くノードの、項目の印の行から始まる引用を、次の行へ移した原文と、その差し替え。キーを足しても引用のまま読まれるので、
/// 中の定義や下に続く字の読まれ方が変わらない。キーを足さない操作と、そういう引用のないノードは None
pub(super) fn with_own_quote_below(source: &str, op: &EditOp) -> Option<(Vec<LineSplice>, String)> {
    let EditOp::SetDetails { node, .. } = op else {
        return None;
    };
    let read = ParsedSource::read(source);
    if read.parsed.extracted {
        return None;
    }
    let page = Page {
        read: &read,
        body: read.body(),
        carriage: carriage_of(source),
    };
    let line = read.find(node).and_then(start_line)?;
    let mut blocks = page.body.blocks.iter();
    let quote =
        blocks.position(|block| block.kind == WrittenKind::Quote && block.lines.start == line)?;
    let splices = page.fixed(Fix::BelowMarker, Place::Block(quote))?.splices();
    let text = applied(&read.lines, &splices);
    reads_the_same(&read, &ParsedSource::read(&text)).then_some((splices, text))
}

// 1 か所に当てる直し
struct Part {
    // 直しで変わらなくなるはずの所
    place: usize,
    splices: Vec<LineSplice>,
}

// 読み方の変わる所の数と、変わるものの種類の数の合計
#[derive(Clone, Copy)]
struct Left {
    places: usize,
    changes: usize,
}

impl Left {
    fn of(changed: &[Change]) -> Self {
        Left {
            places: changed.len(),
            changes: changed.iter().map(|change| change.count).sum(),
        }
    }
}

// キーを足すと読み方の変わる所を、変わらない書き方にする。1 種類の直しのうち、変わるもののいちばん残らないものを当てる。効くものがなければ None
fn kept_for_key(text: &str) -> Option<(Vec<LineSplice>, String)> {
    let read = ParsedSource::read(text);
    let changed = changed_by_key(text, &read);
    if changed.is_empty() {
        return None;
    }
    let page = Page {
        read: &read,
        body: read.body(),
        carriage: carriage_of(text),
    };
    let mut tries = TRIES;
    let mut best: Option<(Left, Vec<Vec<LineSplice>>)> = None;
    let ways = ways_to_keep_definitions(&page, text)
        .into_iter()
        .chain(ways_to_keep_blocks(&page, &changed));
    // 印だけの行のすぐ下の HTML は、浅く書くと段落から分かれるので、キーを足したあとの読み方で比べる
    let html = [false, true].map(|is_apart| (html_below_marks(&page, &changed, is_apart), true));
    for (parts, is_html) in ways.map(|parts| (parts, false)).chain(html) {
        let count = Left::of(&changed);
        let (left, kept) = useful(&read, count, parts, is_html, &mut tries);
        let is_done = left.places == 0;
        if best.as_ref().map_or(count, |best| best.0).changes > left.changes {
            best = Some((left, kept));
        }
        if is_done {
            break;
        }
    }
    let splices = merged(&best?.1)?;
    let text = applied(&read.lines, &splices);
    Some((splices, text))
}

// 原文 text (read) に、キーを足すと読み方の変わる所
fn changed_by_key(text: &str, read: &ParsedSource<'_>) -> Vec<Change> {
    changed_from(read, text, &[])
}

// もとの原文 before の読み方から、splices を当てた原文 text にキーを足すと、変わる所
fn changed_from(before: &ParsedSource<'_>, text: &str, splices: &[LineSplice]) -> Vec<Change> {
    let lines: Vec<&str> = text.split('\n').collect();
    let Ok((plan, _)) = with_markdag(text, &lines) else {
        return Vec::new();
    };
    Keyed::over(before, &ParsedSource::read(&plan.text()), splices).changed()
}

// parts のうち、もとの読み方を変えずに、キーを足して変わるものを減らすもの。count は、直す前の数。まとめて当てて、
// 直すはずの所が全部直れば採り、そうでなければ半分ずつに分けて調べる。分けると減らないが、全部を当てれば何も残らないなら、全部を採る。
// 返すのは、残る数と、採ったもの
fn useful(
    read: &ParsedSource<'_>,
    mut count: Left,
    parts: Vec<Part>,
    is_html: bool,
    tries: &mut usize,
) -> (Left, Vec<Vec<LineSplice>>) {
    let mut kept: Vec<Vec<LineSplice>> = Vec::new();
    let all: Vec<Vec<LineSplice>> = parts.iter().map(|part| part.splices.clone()).collect();
    let mut left_by_all = None;
    let mut sets = vec![parts];
    while let Some(mut set) = sets.pop() {
        if set.is_empty() || *tries == 0 {
            continue;
        }
        *tries -= 1;
        let places: BTreeSet<usize> = set.iter().map(|part| part.place).collect();
        let left =
            merged(kept.iter().chain(set.iter().map(|part| &part.splices))).and_then(|splices| {
                let text = applied(&read.lines, &splices);
                let is_same = || reads_the_same(read, &ParsedSource::read(&text));
                (is_html || is_same()).then(|| Left::of(&changed_from(read, &text, &splices)))
            });
        if kept.is_empty() && set.len() == all.len() {
            left_by_all = left.filter(|left| left.places == 0);
        }
        let is_enough = places.len() == set.len()
            && left.is_some_and(|left| {
                left.changes < count.changes
                    && (set.len() == 1 || left.places + places.len() <= count.places)
            });
        if is_enough {
            count = left.unwrap_or(count);
            kept.extend(set.into_iter().map(|part| part.splices));
        } else if set.len() > 1 {
            let rest = set.split_off(set.len() / 2);
            sets.extend([rest, set]);
        }
    }
    match left_by_all.filter(|_| count.places > 0) {
        Some(left) => (left, all),
        None => (count, kept),
    }
}

// キーを足すと字になる引用の中の、リンクの行き先を決めている定義を残す直し。定義だけの引用は次の行へ移し、ほかは、写しをリストの前に書く。
// 写しを書くと、字になった引用の中の `[r]` がリンクになって変わるときは、字のある引用も次の行へ移す。
// HTML の中の字が、キーを足すと定義に読まれるときは、その HTML を次の行へ移す
fn ways_to_keep_definitions(page: &Page<'_>, text: &str) -> Vec<Vec<Part>> {
    let (read, body) = (page.read, page.body);
    let Ok((plan, _)) = with_markdag(text, &read.lines) else {
        return Vec::new();
    };
    let keyed = plan.text();
    let after = ParsedSource::read(&keyed);
    let kept = Kept {
        before: read,
        after: &after,
        added: to_u32(after.lines.len().saturating_sub(read.lines.len())),
    };
    let lost: Vec<&WrittenDefinition> = (0..)
        .zip(&body.definitions)
        .filter(|(index, found)| found.first == *index && !kept.keeps_definition(found))
        .map(|(_, found)| found)
        .collect();
    let holds = |block: &WrittenBlock| {
        let mut found = lost.iter();
        found.any(|found| block.lines.contains(&found.lines.start))
    };
    let has_text = |block: &WrittenBlock| {
        let mut leaves = read.leaves.iter();
        leaves.any(|leaf| block.lines.contains(&leaf.lines.start))
    };
    let gains = |block: &WrittenBlock| {
        let mut found = after.body().definitions.iter();
        found.any(|found| {
            let line = found.lines.start.checked_sub(kept.added);
            line.is_some_and(|line| block.lines.contains(&line))
        })
    };
    let moved = |is_chosen: &dyn Fn(&WrittenBlock) -> bool| -> Vec<Part> {
        let blocks = (0..).zip(&body.blocks);
        let chosen = blocks.filter(|(_, block)| is_chosen(block));
        let parts = chosen.filter_map(|(place, _)| {
            let patch = page.fixed(Fix::BelowMarker, Place::Block(place))?;
            Some(Part {
                place,
                splices: patch.splices(),
            })
        });
        parts.collect()
    };
    // いちばん外側のリストごとに、その最初の項目の前
    let mut lists: BTreeMap<usize, Vec<&WrittenDefinition>> = BTreeMap::new();
    for definition in &lost {
        let holders =
            std::iter::successors(definition.holder, |holder| body.blocks.get(*holder)?.holder);
        let Some(kind) = holders
            .last()
            .and_then(|item| Some(body.blocks.get(item)?.kind))
        else {
            continue;
        };
        if let Some(first) = body.blocks.iter().position(|block| block.kind == kind) {
            lists.entry(first).or_default().push(definition);
        }
    }
    let copied = lists.into_iter().filter_map(|(place, definitions)| {
        let first = body.blocks.get(place)?;
        let mut plan = LinePlan::new(&read.lines);
        let at = (first.lines.start, first.column);
        write_definitions(read, &at, &definitions, page.carriage, &mut plan)?;
        Some(Part {
            place,
            splices: plan.splices(),
        })
    });
    let is_quote = |block: &WrittenBlock| block.kind == WrittenKind::Quote && holds(block);
    let is_defining = |block: &WrittenBlock| block.kind == WrittenKind::Html && gains(block);
    // 1 つずつでは減らない所の、定義のある引用を全部
    let has_lost = |block: &WrittenBlock| {
        let mut found = body.definitions.iter();
        block.kind == WrittenKind::Quote
            && found.any(|found| {
                block.lines.contains(&found.lines.start) && !kept.keeps_definition(found)
            })
    };
    let all = moved(&has_lost);
    let all = merged(all.iter().map(|part| &part.splices)).unwrap_or_default();
    let together = Vec::from_iter((!all.is_empty()).then_some(Part {
        place: 0,
        splices: all,
    }));
    vec![
        moved(&|block| is_quote(block) && !has_text(block)),
        copied.collect(),
        moved(&|block| is_quote(block) && has_text(block)),
        moved(&is_defining),
        together,
    ]
}

// 変わる所 changed のうち、印だけの行のすぐ下に HTML のある所の、HTML を項目の中身の桁に書く直し。is_apart なら、下の行が HTML の続きに
// 読まれないよう、間に空行をはさむ
fn html_below_marks(page: &Page<'_>, changed: &[Change], is_apart: bool) -> Vec<Part> {
    let parts = (0..).zip(changed).filter_map(|(place, change)| {
        let lines = &change.lines;
        let mut blocks = page.body.blocks.iter();
        let (block, at) = blocks.find_map(|block| {
            let is_own = lines.contains(&block.lines.start);
            Some((block, page.second_line(block).filter(|_| is_own)?))
        })?;
        let line = page.read.lines.get(at as usize)?;
        if line_block(without_indent(line)) != LineBlock::Html {
            return None;
        }
        let splices = page.raised(block, is_apart)?.splices();
        Some(Part { place, splices })
    });
    parts.collect()
}

// 変わる所 changed のブロックの、書き方の直し。印だけの行の下の字は、項目の中身の桁に文字のまま書く
fn ways_to_keep_blocks(page: &Page<'_>, changed: &[Change]) -> Vec<Vec<Part>> {
    let blocks = &page.body.blocks;
    let ways = [
        Fix::Literal,
        Fix::Whole,
        Fix::Raised,
        Fix::BelowMarker,
        Fix::BelowComment,
        Fix::Apart,
        Fix::Shallow,
    ];
    let parts_of = |fix: Fix| -> Vec<Part> {
        let parts = (0..).zip(changed).flat_map(|(place, change)| {
            let lines = &change.lines;
            let is_below = matches!(fix, Fix::Apart | Fix::Shallow);
            let is_own = move |block: &WrittenBlock| {
                if is_below {
                    block.lines.start >= lines.end
                } else {
                    lines.contains(&block.lines.start)
                        && !matches!(block.kind, WrittenKind::Item { .. })
                }
            };
            let from = blocks.partition_point(|block| block.lines.start < lines.start);
            (from..blocks.len())
                .filter(move |index| blocks.get(*index).is_some_and(is_own))
                .take(if is_below { 1 } else { OWN_BLOCKS })
                .filter_map(move |index| {
                    let splices = page.fixed(fix, Place::Block(index))?.splices();
                    (!splices.is_empty()).then_some(Part { place, splices })
                })
        });
        parts.collect()
    };
    let mut found: Vec<Vec<Part>> = ways.map(parts_of).into_iter().collect();
    // 1 つずつでは減らない所の、印だけの行の下の字と、その下の項目の印の行から始まるブロックを、一緒に直す
    let (raised, moved) = (parts_of(Fix::Raised), parts_of(Fix::BelowMarker));
    let both = moved.into_iter().filter_map(|moved| {
        let raised = raised.iter().find(|raised| raised.place == moved.place)?;
        let splices = merged([&raised.splices, &moved.splices])?;
        Some(Part { splices, ..moved })
    });
    found.push(both.collect());
    // 項目の印の行から始まる HTML が字になると、続きだった行が項目に読まれて、下のブロックの入る所が変わることがある
    let html_above = (0..).zip(changed).filter_map(|(place, change)| {
        let below = blocks.partition_point(|block| block.lines.start < change.lines.start);
        let mut above = blocks.iter().take(below);
        let index = above.rposition(|block| block.kind == WrittenKind::Html)?;
        let splices = page.fixed(Fix::BelowMarker, Place::Block(index))?.splices();
        Some(Part { place, splices })
    });
    found.push(html_above.collect());
    found
}

// コードと、移すとほかのものの読まれ方が保たれるブロックを、次の行へ移す
fn moved_for_key(text: &str) -> Option<(Vec<LineSplice>, String)> {
    let (codes, others) = openings(&ParsedSource::read(text));
    let moved = |others: Vec<usize>| {
        let chosen: BTreeSet<usize> = codes.iter().copied().chain(others).collect();
        (!chosen.is_empty()).then(|| moved_down(text, &chosen))?
    };
    let owners: Vec<usize> = codes.union(&others).copied().collect();
    let mut spoiled = if others.is_empty() {
        BTreeMap::new()
    } else {
        spoiled_by_key(text, &owners)
    };
    spoiled.retain(|index, _| others.contains(index));
    let all = moved(spoiled.keys().copied().collect());
    if spoiled.is_empty() {
        return all;
    }
    // 移しても読まれ方の変わるものが減らなければ、そのブロックのせいではない
    let left = all.map(|(_, text)| spoiled_by_key(&text, &owners));
    let left = left.unwrap_or_default();
    spoiled.retain(|index, count| left.get(index).is_none_or(|left| left < count));
    moved(spoiled.into_keys().collect())
}

// 項目の印の行から、段落でないブロックが始まる所があるか
fn starts_items_with_blocks(read: &ParsedSource<'_>) -> bool {
    read.leaves.iter().any(|leaf| {
        let start = leaf.lines.start;
        let is_quoted = || {
            let line = read.lines.get(start as usize);
            line.is_some_and(|line| line.contains('>'))
        };
        (leaf.kind != LeafKind::Text || is_quoted())
            && (!read.before_heading.is_empty() || read.has_items(start..start + 1))
    })
}

fn is_code(block: &WrittenBlock) -> bool {
    matches!(
        block.kind,
        WrittenKind::IndentedCode | WrittenKind::FencedCode { .. }
    )
}

// 項目の印の行から始まるブロック (並びの添字): コードと、ほかのもの (見出し、引用、表、HTML)
fn openings(read: &ParsedSource<'_>) -> (BTreeSet<usize>, BTreeSet<usize>) {
    let blocks = &read.body().blocks;
    let is_opening = |block: &WrittenBlock| {
        let holder = block.holder.and_then(|holder| blocks.get(holder));
        holder.is_some_and(|holder| holder.lines.start == block.lines.start)
            && !matches!(
                block.kind,
                WrittenKind::Item { .. } | WrittenKind::Paragraph
            )
    };
    let mut found = (BTreeSet::new(), BTreeSet::new());
    for (index, block) in (0..).zip(blocks).filter(|(_, block)| is_opening(block)) {
        let (codes, others) = &mut found;
        let same_kind = if is_code(block) { codes } else { others };
        same_kind.insert(index);
    }
    found
}

// キーを足すと読まれ方の変わるものの数。すぐ上の、owners (項目の印の行から始まるブロックの添字) のものごとに数える
fn spoiled_by_key(text: &str, owners: &[usize]) -> BTreeMap<usize, usize> {
    let mut spoiled = BTreeMap::new();
    let lines: Vec<&str> = text.split('\n').collect();
    let Ok((plan, _)) = with_markdag(text, &lines) else {
        return spoiled;
    };
    let keyed = plan.text();
    let (read, after) = (ParsedSource::read(text), ParsedSource::read(&keyed));
    let blocks = &read.body().blocks;
    let added = after.lines.len().saturating_sub(lines.len());
    let kept = Kept {
        before: &read,
        after: &after,
        added: u32::try_from(added).unwrap_or(u32::MAX),
    };
    for (index, block) in (0..).zip(blocks) {
        let above = owners.partition_point(|owner| *owner <= index);
        let Some(owner) = above.checked_sub(1).and_then(|at| owners.get(at)) else {
            continue;
        };
        // 文字に変わる項目に直接書いた段落や見出しは、その項目の字と一緒に読まれてよい
        let is_part = *owner == index
            || (!matches!(block.kind, WrittenKind::Item { .. })
                && !is_code(block)
                && block.holder == blocks.get(*owner).and_then(|owner| owner.holder));
        if !is_part && !kept.keeps(block) {
            *spoiled.entry(*owner).or_default() += 1;
        }
    }
    for definition in &read.body().definitions {
        let above = owners.partition_point(|owner| {
            let owner = blocks.get(*owner);
            owner.is_some_and(|owner| owner.lines.start <= definition.lines.start)
        });
        let owner = above.checked_sub(1).and_then(|at| owners.get(at));
        if let Some(owner) = owner.filter(|_| !kept.keeps_definition(definition)) {
            *spoiled.entry(*owner).or_default() += 1;
        }
    }
    spoiled
}

// キーを足す前と後の、同じ原文の読み取り。added は、キーを足して増えた行の数
struct Kept<'k> {
    before: &'k ParsedSource<'k>,
    after: &'k ParsedSource<'k>,
    added: u32,
}

impl Kept<'_> {
    // 同じ行の定義が、定義のまま読まれるか
    fn keeps_definition(&self, definition: &WrittenDefinition) -> bool {
        let start = definition.lines.start + self.added;
        let after = &self.after.body().definitions;
        (after.iter()).any(|other| other.lines.start == start && other.label == definition.label)
    }

    // 同じ行から、同じ種類のブロックが、同じ深さに読まれるか。コードは字も同じか
    fn keeps(&self, block: &WrittenBlock) -> bool {
        let (before, after) = (self.before.body(), self.after.body());
        let start = block.lines.start + self.added;
        let from = (after.blocks).partition_point(|other| other.lines.start < start);
        let mut same_line = (after.blocks.iter().skip(from))
            .take_while(|other| other.lines.start == start)
            .filter(|other| {
                std::mem::discriminant(&other.kind) == std::mem::discriminant(&block.kind)
                    && depth_of(after, other) == depth_of(before, block)
            });
        let text_at = |read: &ParsedSource<'_>, line: u32| {
            let leaf = (read.leaves.iter())
                .find(|leaf| leaf.kind == LeafKind::Code && leaf.lines.start == line);
            leaf.map(|leaf| leaf.text.clone())
        };
        same_line.next().is_some()
            && (!is_code(block)
                || text_at(self.before, block.lines.start) == text_at(self.after, start))
    }
}

// 入っている項目の数
fn depth_of(body: &WrittenBody, block: &WrittenBlock) -> usize {
    std::iter::successors(block.holder, |holder| body.blocks.get(*holder)?.holder).count()
}

/// markdag キーのない文書 read に、キーを足すことのある操作か
pub(super) fn adds_key(read: &ParsedSource<'_>, op: &EditOp) -> bool {
    match op {
        EditOp::SetDetails { node, text } => read
            .find(node)
            .is_some_and(|node| needs_key(read, node, text)),
        EditOp::SetTag { .. }
        | EditOp::ToggleTag { .. }
        | EditOp::GroupNodes { .. }
        | EditOp::AddToGroup { .. }
        | EditOp::DefineGroup
        | EditOp::AddRelation { .. }
        | EditOp::JoinInto { .. }
        | EditOp::JoinIntoNew { .. }
        | EditOp::SetDirection { .. } => true,
        EditOp::AddChild { .. }
        | EditOp::AddSibling { .. }
        | EditOp::AddSiblingBefore { .. }
        | EditOp::RenameNode { .. }
        | EditOp::DeleteNodes { .. }
        | EditOp::MoveNode { .. }
        | EditOp::ToggleTaskMark { .. }
        | EditOp::RemoveTag { .. }
        | EditOp::RenameGroup { .. }
        | EditOp::SetGroupColor { .. }
        | EditOp::SetGroupBoundary { .. }
        | EditOp::SetGroupDirection { .. }
        | EditOp::Ungroup { .. } => false,
    }
}

// 項目の印の行から始まるブロックのうち chosen (並びの添字) のものを、次の行へ移した原文。まとめて移して読み方が変わるなら、1 つずつ移す
fn moved_down(source: &str, chosen: &BTreeSet<usize>) -> Option<(Vec<LineSplice>, String)> {
    let read = ParsedSource::read(source);
    let page = Page {
        read: &read,
        body: read.body(),
        carriage: carriage_of(source),
    };
    let parts: Vec<Vec<LineSplice>> = chosen
        .iter()
        .filter_map(|index| part_from_below(&page, *index))
        .collect();
    let written = |splices: Vec<LineSplice>| {
        let text = applied(&read.lines, &splices);
        reads_the_same(&read, &ParsedSource::read(&text)).then_some((splices, text))
    };
    let all = (parts.len() == chosen.len())
        .then(|| merged(&parts))
        .flatten();
    all.and_then(written).or_else(|| one_by_one(source, chosen))
}

// 項目の印の行から始まるブロックを、次の行へ移す。引用は、次の行に書くと詳細に読まれるので、下のブロックとの間に空行をはさむ
fn part_from_below(page: &Page<'_>, index: usize) -> Option<Vec<LineSplice>> {
    let is_quote = page.body.blocks.get(index)?.kind == WrittenKind::Quote;
    if is_quote {
        return Some(page.fixed(Fix::Apart, below(page, index)?)?.splices());
    }
    Some(page.fixed(Fix::BelowMarker, Place::Block(index))?.splices())
}

// ブロックの下に続く、ブロックか参照の定義
fn below(page: &Page<'_>, index: usize) -> Option<Place> {
    let (blocks, definitions) = (&page.body.blocks, &page.body.definitions);
    let end = blocks.get(index)?.lines.end;
    let next = blocks.partition_point(|other| other.lines.start < end);
    let line = blocks.get(next).map(|block| block.lines.start);
    let first = definitions.partition_point(|other| other.lines.start < end);
    let is_first = |found: &WrittenDefinition| line.is_none_or(|line| found.lines.start < line);
    if definitions.get(first).is_some_and(is_first) {
        return Some(Place::Definitions(first));
    }
    line.map(|_| Place::Block(next))
}

// 1 つずつ移す (移しても、ブロックの並びは変わらない)。移すと下の別のブロックが項目の中身に読まれるようになるなら、先にそのブロックを、
// 入っている所の桁まで浅くする。コードのほかは、移せなければ、下のブロックとの間に空行をはさむ
fn one_by_one(source: &str, chosen: &BTreeSet<usize>) -> Option<(Vec<LineSplice>, String)> {
    let mut text = source.to_string();
    let mut splices: Vec<LineSplice> = Vec::new();
    for &index in chosen {
        let read = ParsedSource::read(&text);
        let page = Page {
            read: &read,
            body: read.body(),
            carriage: carriage_of(&text),
        };
        let Some(block) = page.body.blocks.get(index) else {
            break;
        };
        let fixed_below = |fix| Some(page.fixed(fix, below(&page, index)?)?.splices());
        let moved = part_from_below(&page, index);
        let both = || merged([moved.as_ref()?, &fixed_below(Fix::Shallow)?]);
        let apart = || (!is_code(block)).then(|| fixed_below(Fix::Apart))?;
        let ways = [moved.clone(), both(), apart()];
        let written = ways.into_iter().flatten().find_map(|part| {
            let written = applied(&read.lines, &part);
            reads_the_same(&read, &ParsedSource::read(&written)).then_some((part, written))
        });
        if let Some((part, written)) = written {
            splices = composed(source, &splices, &part);
            text = written;
        }
    }
    (!splices.is_empty()).then_some((splices, text))
}
