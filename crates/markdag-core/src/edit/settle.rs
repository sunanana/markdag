// 原文なし。
// 操作が、原文の書き方のために触らないものまで変えてしまうときに、書き方を直して操作をやり直す。
// 直しは、文書の読み方が変わらないものだけを当てる。操作の相手に近い所から 1 つずつ試し、直した原文で操作が通れば、そこで止める。
// 1 つで通らなければ、近い順に重ねていき、通ったあとで、なくても通る直しを外す。
// 相手がいくつもあるときは、どの相手から見ても同じ位置にある所の同じ種類の直しを、まとめて 1 つと数える。
use std::collections::{BTreeMap, HashSet};
use std::ops::Range;

use super::blocks::{ParsedSource, start_line};
use super::is_misread;
use super::left_definitions::{definitions_below_details, definitions_left, definitions_on_top};
use super::lines::{LinePlan, carriage_of, composed, split_carriage};
use super::patch::{after, applied, merged, without};
use super::ready_for_key::adds_key;
use super::reshape::{Fix, Page, Place};
use super::titled::{Titled, titled};
use super::verify::reads_the_same;
use crate::parse::{WrittenBlock, WrittenBody, WrittenKind};
use crate::types::{EditOp, EditSourceResult, LineSplice, NodeKind, NodeTarget, OutlineNode};

// 重ねた直しを外せるかを試す回数の上限。外せるものが残っても、読み方は変わらない
const TAKE_BACKS: usize = 48;
// 重ねる直しを組み直す回数の上限。直した所には同じ直しを当てないので、ふつうは 2、3 回で直す所がなくなる
const ROUNDS: usize = 8;
// まとめて当てると読み方が変わる直しを、分けて調べる回数の上限
const SPLITS: usize = 32;
// 相手の下に続くブロックのうち、直しを試す数
const FOLLOWING: usize = 4;

/// 書き方を直して操作をやり直した結果
pub(super) struct Settled {
    /// 書き方の直し
    pub(super) splices: Vec<LineSplice>,
    /// 直した原文
    pub(super) text: String,
    /// 直した原文に操作を当てた結果
    pub(super) result: EditSourceResult,
}

// 同じ原文に当てる直しのまとまり。部分ごとに外せる
type Step = Vec<Vec<LineSplice>>;

/// 操作 op が原文の書き方のために断られた原文 source を、書き方を直してやり直す。run は、原文に操作を当てる (題を書くと、相手の名前が変わることがある)。
/// has_comments なら、ブロックの前に、空行をはさまないコメントを置く直しも試す。直しても通らなければ None
pub(super) fn settled(
    source: &str,
    op: &EditOp,
    run: &dyn Fn(&str, &EditOp) -> EditSourceResult,
    has_comments: bool,
) -> Option<Settled> {
    let read = ParsedSource::read(source);
    if let Some(titled) = titled(source, &read, op) {
        let Titled {
            splices,
            text,
            op,
            notes,
        } = titled;
        let result = run(&text, &op);
        let mut settled = if is_misread(&result) {
            // 題を書くのは 1 回だけで、あとは書き方の直しだけを試す
            let next = Search {
                source: &text,
                read: ParsedSource::read(&text),
                op: &op,
                run,
                has_comments,
            };
            let next = next.settled()?;
            Settled {
                splices: composed(source, &splices, &next.splices),
                ..next
            }
        } else {
            Settled {
                splices,
                text,
                result,
            }
        };
        if let EditSourceResult::Edited { notes: own, .. } = &mut settled.result {
            own.splice(0..0, notes);
        }
        return Some(settled);
    }
    let search = Search {
        source,
        read,
        op,
        run,
        has_comments,
    };
    search.settled()
}

struct Search<'a> {
    source: &'a str,
    read: ParsedSource<'a>,
    op: &'a EditOp,
    run: &'a dyn Fn(&str, &EditOp) -> EditSourceResult,
    has_comments: bool,
}

impl Search<'_> {
    fn settled(&self) -> Option<Settled> {
        self.one_step().or_else(|| self.steps())
    }

    // 直した原文が、もとと同じに読まれるときだけ、操作を当てる
    fn result_of(&self, text: &str) -> Option<EditSourceResult> {
        reads_the_same(&self.read, &ParsedSource::read(text)).then(|| (self.run)(text, self.op))
    }

    // 1 つの直しで通るもの
    fn one_step(&self) -> Option<Settled> {
        steps_for(self.source, &self.read, self.op, self.has_comments)
            .into_iter()
            .find_map(|step| {
                let (step, text, result) = self.tried(&self.read.lines, step)?;
                (!is_misread(&result)).then(|| self.trimmed(vec![step], text, result))
            })
    }

    // 行の列 lines に直しを当てて、操作を試す。返すのは、当てた部分と、直した原文と、操作の結果。離れた所の部分のうち、
    // 文書の読み方を変えるものは当てない
    fn tried(&self, lines: &[&str], step: Step) -> Option<(Step, String, EditSourceResult)> {
        let text = applied(lines, &merged(&step)?);
        if let Some(result) = self.result_of(&text) {
            return Some((step, text, result));
        }
        let step = self.harmless(lines, step);
        if step.is_empty() {
            return None;
        }
        let text = applied(lines, &merged(&step)?);
        let result = self.result_of(&text)?;
        Some((step, text, result))
    }

    // 全部を当てると読み方が変わる直しの、変えない部分。半分ずつに分けて調べる
    fn harmless(&self, lines: &[&str], step: Step) -> Step {
        let mut kept = Step::new();
        let mut parts = vec![step];
        for _ in 0..SPLITS {
            let Some(mut part) = parts.pop() else {
                break;
            };
            if part.len() < 2 {
                continue;
            }
            let rest = part.split_off(part.len() / 2);
            for half in [part, rest] {
                let is_harmless = merged(&half).is_some_and(|splices| {
                    let text = applied(lines, &splices);
                    reads_the_same(&self.read, &ParsedSource::read(&text))
                });
                if is_harmless {
                    kept.extend(half);
                } else {
                    parts.push(half);
                }
            }
        }
        kept
    }

    // 近い順に重ねて、通った所で止める
    fn steps(&self) -> Option<Settled> {
        let mut text = self.source.to_string();
        let mut taken: Vec<Step> = Vec::new();
        let mut seen: HashSet<String> = HashSet::from([text.clone()]);
        for _ in 0..ROUNDS {
            let read = ParsedSource::read(&text);
            let steps = steps_for(&text, &read, self.op, self.has_comments);
            // この読み取りのあとに当てた直し
            let mut over: Vec<LineSplice> = Vec::new();
            let mut next = text.clone();
            for step in steps {
                let parts: Option<Step> = step.iter().map(|part| after(part, &over)).collect();
                let Some((step, splices)) =
                    parts.and_then(|step| merged(&step).map(|splices| (step, splices)))
                else {
                    continue;
                };
                let lines: Vec<&str> = next.split('\n').collect();
                if seen.contains(&applied(&lines, &splices)) {
                    continue;
                }
                let Some((step, written, result)) = self.tried(&lines, step) else {
                    continue;
                };
                let Some(splices) = merged(&step) else {
                    continue;
                };
                over = composed(&text, &over, &splices);
                taken.push(step);
                seen.insert(written.clone());
                next = written;
                if !is_misread(&result) {
                    return Some(self.trimmed(taken, next, result));
                }
            }
            if over.is_empty() {
                break;
            }
            text = next;
        }
        None
    }

    // 通った直しの列から、なくても通るものを外す。遠いものから、同じ種類のまとまりごとに外してみて、残ったものは、まとめて外せるだけ外していく
    fn trimmed(&self, steps: Vec<Step>, text: String, result: EditSourceResult) -> Settled {
        let mut best = (steps, text, result);
        let mut tries = TAKE_BACKS;
        for index in (0..best.0.len()).rev() {
            if best.0.len() > 1 && tries > 0 {
                tries -= 1;
                best = self
                    .taken_back(&best.0, |step, _| step == index)
                    .unwrap_or(best);
            }
        }
        let mut units = units_of(&best.0);
        let mut size = units.len().div_ceil(2).max(1);
        while units.len() > 1 && tries > 0 {
            let mut end = units.len();
            let mut has_changed = false;
            while end > 0 && units.len() > 1 && tries > 0 {
                let start = end.saturating_sub(size);
                let chosen: HashSet<(usize, usize)> = units
                    .get(start..end)
                    .unwrap_or_default()
                    .iter()
                    .copied()
                    .collect();
                end = start;
                if chosen.len() == units.len() {
                    continue;
                }
                tries -= 1;
                if let Some(fewer) =
                    self.taken_back(&best.0, |step, part| chosen.contains(&(step, part)))
                {
                    best = fewer;
                    units = units_of(&best.0);
                    end = end.min(units.len());
                    has_changed = true;
                }
            }
            // 1 つずつは試しきれない数なら、まとめて外せなくなった所で止める
            if !has_changed && (size == 1 || units.len() > TAKE_BACKS) {
                break;
            }
            size = (size / 2).max(1);
        }
        let (steps, text, result) = best;
        Settled {
            splices: self.composed(&steps),
            text,
            result,
        }
    }

    // chosen の直しを外しても通るなら、外したあとの列と、直した原文と、操作の結果
    fn taken_back(
        &self,
        steps: &[Step],
        chosen: impl Fn(usize, usize) -> bool,
    ) -> Option<(Vec<Step>, String, EditSourceResult)> {
        let steps = without(steps, chosen)?;
        let text = self.text_of(&steps)?;
        let result = self.result_of(&text)?;
        (!is_misread(&result)).then_some((steps, text, result))
    }

    fn text_of(&self, steps: &[Step]) -> Option<String> {
        steps
            .iter()
            .try_fold(self.source.to_string(), |text, step| {
                let lines: Vec<&str> = text.split('\n').collect();
                Some(applied(&lines, &merged(step)?))
            })
    }

    fn composed(&self, steps: &[Step]) -> Vec<LineSplice> {
        steps.iter().fold(Vec::new(), |splices, step| {
            composed(self.source, &splices, &merged(step).unwrap_or_default())
        })
    }
}

fn units_of(steps: &[Step]) -> Vec<(usize, usize)> {
    let units = (0..).zip(steps);
    units
        .flat_map(|(index, step)| (0..step.len()).map(move |part| (index, part)))
        .collect()
}

// ---- 直しを試す所 ----

// キーを足すと文字に読まれる、項目の印の行のブロックの、すぐ下のブロックとの間に空行をはさむ直し (続きの行に読まれないように)
fn below_openings(page: &Page<'_>) -> Step {
    let blocks = &page.body.blocks;
    let opens = |block: &WrittenBlock| {
        matches!(block.kind, WrittenKind::Quote | WrittenKind::Other)
            && block
                .holder
                .and_then(|holder| blocks.get(holder))
                .is_some_and(|holder| {
                    matches!(holder.kind, WrittenKind::Item { .. })
                        && holder.lines.start == block.lines.start
                })
    };
    let below = (0..)
        .zip(blocks)
        .filter(|(_, block)| opens(block))
        .filter_map(|(at, block)| {
            let mut next = (at + 1..).zip(blocks.get(at + 1..)?);
            let (next, _) = next.find(|(_, next)| next.lines.start >= block.lines.end)?;
            page.fixed(Fix::Apart, Place::Block(next))
        });
    below.map(|patch| patch.splices()).collect()
}

// 原文 text に当てる直し。操作の相手に近い順で、同じ所では Fix の順
fn steps_for(text: &str, read: &ParsedSource<'_>, op: &EditOp, has_comments: bool) -> Vec<Step> {
    let body = read.body();
    let carriage = carriage_of(text);
    let page = Page {
        read,
        body,
        carriage,
    };
    let whole = |plan: LinePlan<'_>| vec![plan.splices()];
    let mut steps: Vec<Step> = definitions_left(read, body, op, carriage)
        .into_iter()
        .chain(definitions_below_details(read, body, op, carriage))
        .chain(parted(read, carriage))
        .map(whole)
        .collect();
    let mut by_place: BTreeMap<(bool, usize, Fix), Step> = BTreeMap::new();
    // 解除するグループの印を外すノード
    let is_held = |node: &&OutlineNode| match op {
        EditOp::Ungroup { group } => node.groups.contains(group),
        _ => false,
    };
    let places = targets(op)
        .into_iter()
        .filter_map(|target| read.find(target))
        .chain(read.parsed.nodes.iter().filter(is_held))
        .map(|node| places_around(read, body, node));
    let mut seen: HashSet<(Place, Fix)> = HashSet::new();
    for (rank, place) in places.flat_map(|places| (0..).zip(places)) {
        for fix in [
            Fix::Whole,
            Fix::Apart,
            Fix::Tight,
            Fix::Ended,
            Fix::Shallow,
            Fix::Closed,
            Fix::BelowMarker,
            Fix::Literal,
            Fix::Divided,
            Fix::Commented,
        ] {
            if !seen.insert((place, fix)) {
                continue;
            }
            // 名前を変える項目の、印の行から始まるブロックは、名前の変更の側が書き直す
            let is_renamed = is_named_block(read, body, op, place) && fix == Fix::BelowMarker;
            if is_renamed || (fix == Fix::Commented && !has_comments) {
                continue;
            }
            if let Some(patch) = page.fixed(fix, place) {
                let is_comment = matches!(fix, Fix::Divided | Fix::Commented);
                let key = (is_comment, rank, fix);
                by_place.entry(key).or_default().push(patch.splices());
            }
        }
    }
    if let EditOp::MoveNode { node, .. } = op
        && let Some(node) = read.find(node)
        && let Some(lines) = read.block_lines(node)
    {
        // 見出しは、下に書いたものも一緒に動く
        let from = (body.blocks).partition_point(|block| block.lines.start < lines.start);
        let holder = body.blocks.get(from).and_then(|block| block.holder);
        let movable: Step = (from..)
            .zip(body.blocks.iter().skip(from))
            .take_while(|(_, block)| block.lines.start < lines.end)
            .filter(|(_, block)| block.holder == holder)
            .filter_map(|(index, _)| page.fixed(Fix::Movable, Place::Block(index)))
            .map(|patch| patch.splices())
            .collect();
        by_place.insert((false, usize::MAX, Fix::Movable), movable);
    }
    // コメントは、ほかの直しで通らないときだけ書く
    let divided = by_place.split_off(&(true, 0, Fix::Whole));
    steps.extend(by_place.into_values().map(disjoint));
    if !read.parsed.extracted && adds_key(read, op) {
        steps.push(disjoint(below_openings(&page)));
    }
    steps.extend(ended(read, carriage).map(whole));
    steps.extend(divided.into_values().map(disjoint));
    steps.extend(definitions_on_top(read, body, op, carriage).map(whole));
    steps.retain(|step| step.iter().any(|part| !part.is_empty()));
    steps
}

// 名前を変えるノードの 1 行目から始まる、項目でないブロックか
fn is_named_block(read: &ParsedSource<'_>, body: &WrittenBody, op: &EditOp, place: Place) -> bool {
    let (EditOp::RenameNode { node, .. }, Place::Block(index)) = (op, place) else {
        return false;
    };
    let line = read.find(node).and_then(start_line);
    body.blocks.get(index).is_some_and(|block| {
        Some(block.lines.start) == line && !matches!(block.kind, WrittenKind::Item { .. })
    })
}

// 重なる部分のうち、先のものだけを残す
fn disjoint(step: Step) -> Step {
    if step.len() < 2 || merged(&step).is_some() {
        return step;
    }
    let mut kept: Step = Vec::new();
    for part in step {
        let Some(all) = merged(&kept) else {
            break;
        };
        if merged([&all, &part]).is_some() {
            kept.push(part);
        }
    }
    kept
}

// 操作の相手のノード (書き直すものと、足す先)
fn targets(op: &EditOp) -> Vec<&NodeTarget> {
    match op {
        EditOp::AddChild { parent: node, .. }
        | EditOp::AddSibling { node, .. }
        | EditOp::AddSiblingBefore { node, .. }
        | EditOp::RenameNode { node, .. }
        | EditOp::SetDetails { node, .. } => vec![node],
        EditOp::MoveNode { node, parent } => vec![node, parent],
        EditOp::DeleteNodes { nodes }
        | EditOp::SetTag { nodes, .. }
        | EditOp::RemoveTag { nodes, .. }
        | EditOp::ToggleTag { nodes, .. }
        | EditOp::ToggleTaskMark { nodes }
        | EditOp::GroupNodes { nodes }
        | EditOp::AddToGroup { nodes, .. } => nodes.iter().collect(),
        EditOp::AddRelation { from, to } => vec![from, to],
        EditOp::JoinInto { sources, target } => sources.iter().chain([target]).collect(),
        EditOp::JoinIntoNew { sources, .. } => sources.iter().collect(),
        EditOp::DefineGroup
        | EditOp::RenameGroup { .. }
        | EditOp::SetGroupColor { .. }
        | EditOp::SetGroupBoundary { .. }
        | EditOp::SetGroupDirection { .. }
        | EditOp::Ungroup { .. }
        | EditOp::SetDirection { .. } => Vec::new(),
    }
}

// ノードの近くの、直しを試す所: 自分の 1 行目、中身の終わり、その下に続くもの、すぐ上のもの、残りの中身
fn places_around(read: &ParsedSource<'_>, body: &WrittenBody, node: &OutlineNode) -> Vec<Place> {
    let blocks = &body.blocks;
    let mut places: Vec<Place> = Vec::new();
    let first_from = |line: u32| blocks.partition_point(|block| block.lines.start < line);
    let definitions_in = |lines: Range<u32>| {
        let mut runs = HashSet::new();
        (0..)
            .zip(&body.definitions)
            .filter(move |(_, found)| lines.contains(&found.lines.start) && runs.insert(found.run))
            .map(|(index, _)| Place::Definitions(index))
    };
    // 前に並ぶブロックと、それを囲む項目
    let around = |index: usize| {
        let holders = std::iter::successors(Some(index), |index| blocks.get(*index)?.holder);
        holders.map(Place::Block)
    };
    let own = start_line(node);
    if let Some(line) = own {
        places.extend((first_from(line)..first_from(line + 1)).map(Place::Block));
        let content = read.children_start(node).max(line + 1);
        places.extend(definitions_in(line..content));
        places.extend((first_from(line + 1)..first_from(content)).map(Place::Block));
    }
    // 消すか動かすと、図に出ない外側の項目と見出しも一緒になくなることがある
    let wrappers: Vec<u32> = read.wrappers_around(read.wrapper_of(node.id)).collect();
    let wrapper_ends = wrappers.iter().filter_map(|index| read.wrapper_end(*index));
    for end in ends_of(read, node).into_iter().chain(wrapper_ends) {
        let next = first_from(end);
        places.extend(next.checked_sub(1).into_iter().flat_map(around));
        let below = blocks.get(next).map_or(end, |block| block.lines.start);
        places.extend(definitions_in(end..below.max(end + 1)));
        places.extend((next..blocks.len()).take(FOLLOWING).map(Place::Block));
        let holder = blocks.get(next).and_then(|block| block.holder);
        let siblings = (next..blocks.len()).filter(|index| {
            blocks
                .get(*index)
                .is_some_and(|block| block.holder == holder)
        });
        places.extend(siblings.take(FOLLOWING).map(Place::Block));
    }
    let wrapper_lines = wrappers.iter().filter_map(|index| {
        let wrapper = read.wrappers.get(*index as usize)?;
        let start = wrapper.lines.as_ref()?.start;
        Some((start..read.wrapper_end(*index)?, wrapper.level.is_none()))
    });
    let is_item = read.kind_of(node) == NodeKind::Item;
    let own_lines = own.map(|line| (line..read.block_end(node), is_item));
    let parts: Vec<(Range<u32>, bool)> = own_lines.into_iter().chain(wrapper_lines).collect();
    for (lines, _) in &parts {
        let above = first_from(lines.start).checked_sub(1);
        places.extend(above.into_iter().flat_map(around));
        let from = above.and_then(|above| blocks.get(above));
        places.extend(definitions_in(
            from.map_or(0, |block| block.lines.start)..lines.start,
        ));
    }
    // すぐ下の中身
    for (lines, is_item) in parts {
        let inside = first_from(lines.start)..first_from(lines.end);
        let holder_of = |index: usize| blocks.get(index).and_then(|block| block.holder);
        let holder = if is_item {
            Some(inside.start)
        } else {
            holder_of(inside.start)
        };
        let direct: Vec<usize> = inside.filter(|index| holder_of(*index) == holder).collect();
        let last = direct.len().saturating_sub(FOLLOWING).max(FOLLOWING);
        let near = direct
            .iter()
            .take(FOLLOWING)
            .chain(direct.iter().skip(last));
        places.extend(near.copied().map(Place::Block));
    }
    let mut seen = HashSet::new();
    places.retain(|place| seen.insert(*place));
    places
}

// 操作で中身が増えるか、なくなる所の終わりの行: 相手のブロックと、その最後の子孫のブロックの終わり
fn ends_of(read: &ParsedSource<'_>, target: &OutlineNode) -> Vec<u32> {
    let mut ends = Vec::new();
    // 1 行目がすぐ下の行に続くだけの空の項目は、子のブロックと別に、自分の行の終わりも見る
    ends.extend(start_line(target).map(|line| line + 1));
    // 詳細の引用は、子の項目のあとに書いてあることがある。キーのない文書の引用も、詳細として書き直せる
    let quotes = (read.detail_ranges(target).iter()).chain(read.editable_quotes_of(target));
    ends.extend(quotes.map(|lines| lines.start));
    let mut nodes = vec![target];
    while let Some(node) = nodes.pop() {
        ends.push(read.block_end(node));
        if let Some(index) = read.blank_child(node) {
            ends.extend(read.wrapper_end(index));
        }
        // 項目を足すなら、子の見出しより前の、最後の項目の下に書く
        let last = read.last_child(node);
        let is_item = |child: &&OutlineNode| read.kind_of(child) == NodeKind::Item;
        let last_item = read.children(node).filter(is_item).last();
        nodes.extend(last_item.filter(|item| last.is_some_and(|last| last.id != item.id)));
        // 項目の子がなければ、最初の子の見出しの前に書く
        let is_heading = |child: &&OutlineNode| read.kind_of(child) == NodeKind::Heading;
        let first = read.children(node).find(is_heading);
        ends.extend(first.filter(|_| last_item.is_none()).and_then(start_line));
        nodes.extend(last);
    }
    let mut seen = HashSet::new();
    ends.retain(|end| seen.insert(*end));
    ends
}

// ---- 文書の終わり ----

// 改行のない `---` で終わる文書は、あとに行を足すと、1 行目の区切り線の `---` との間が frontmatter に読まれるので、1 行目を `***` と書く
fn parted<'a>(read: &'a ParsedSource<'a>, carriage: &str) -> Option<LinePlan<'a>> {
    let first = read.lines.first()?;
    if read.lines.len() < 2 || split_carriage(first).0 != "---" || read.lines.last() != Some(&"---")
    {
        return None;
    }
    let mut plan = LinePlan::new(&read.lines);
    plan.rewrite(0, format!("***{carriage}"));
    Some(plan)
}

// 改行で終わらない文書の終わりの、番号だけの行は、項目に読まれない。書いてあるものは文字のまま残るよう逃がし、
// なければ、書き換えたあとの終わりが番号だけの行になっても項目に読まれるよう、終わりの改行を足す
fn ended<'a>(read: &'a ParsedSource<'a>, carriage: &str) -> Option<LinePlan<'a>> {
    let last = read.lines.last().filter(|line| !line.is_empty())?;
    let at = read.lines.len() - 1;
    let mut plan = LinePlan::new(&read.lines);
    let is_number = |number: &&str| {
        let digits = number.trim_start_matches([' ', '\t']);
        !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit())
    };
    if let Some(number) = last.strip_suffix(['.', ')']).filter(is_number) {
        plan.rewrite(at, format!("{number}\\{}", last.get(number.len()..)?));
    } else {
        plan.rewrite(at, format!("{last}{carriage}"));
        plan.insert(at + 1, vec![String::new()]);
    }
    Some(plan)
}
