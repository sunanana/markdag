// 原文なし。
// ノードを原文から外す書き換え (消すときと、動かすノードを切り出すとき)。
// 外すノードのブロックと、子が残らない包みの行を外す。1 行に並ぶ印の内側だけがなくなるときは、残る外側の項目の、残る最初の中身を
// 外側の印の行へ上げる: 項目なら、その行の字下げを外側の印に替え、段落なら、外側の印のあとに同じ文字に読まれるように書く。
// 引用、表、コードなどは 1 行目に上げると読み方が変わるので、外側の印だけの行を残し、すぐ次の行から続ける
// (印だけの項目を上げると区切り線の形になるときも同じ)。
// 包みに書いた参照の定義は、ほかの項目のリンクが使うので、包みが入っていた所の字下げで残す (行の終わりの印は包みのものなので消える)。
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::blocks::ParsedSource;
use super::first_line::{definition_row, interrupts_paragraph};
use super::items::{ItemId, Leaving, WrittenItem};
use super::lines::{LinePlan, cut_lines, is_blank, split_carriage};
use super::names::joined_body;
use super::shape::{advance, is_atx_line, write_indent};
use crate::model::util::to_u32;
use crate::parse::{
    LeadingBlock, WrittenKind, is_mark_line, leading_block, trailing_marks, written_body,
};

// 印のあとの空白がこの幅を超えると、内容が字下げのコードに読まれる
const MAX_MARKER_GAP: usize = 4;

/// ノードを外した結果
pub(super) struct Cut<'a> {
    pub(super) plan: LinePlan<'a>,
    /// 1 行目の行が変わった、残るノード (id と、外したあとの行)
    pub(super) starts: Vec<(u32, u32)>,
    /// 行の中の印の順がずれた、残るノード (id と、前に並ぶ印が増えた数)
    pub(super) shifts: Vec<(u32, isize)>,
    /// 残った中身が 1 行目に来たノード。中身は同じで、名前だけが変わる
    pub(super) named: Vec<u32>,
}

/// nodes (配下に含まれるものは重ねて渡さない) を外す。carries なら、外したブロックは別の所に書かれる。
/// 行を持たないノードがあるか、残る中身が見つからなければ None
pub(super) fn cut_nodes<'a>(
    read: &'a ParsedSource<'a>,
    nodes: &[u32],
    carries: bool,
    carriage: &str,
) -> Option<Cut<'a>> {
    let leaving = Leaving::of(read, nodes);
    let mut cutting = Cutting::new(read, &leaving);
    let mut leaving_items: Vec<ItemId> = Vec::new();
    for &id in nodes {
        let lines = read.block_lines(read.node(id)?)?;
        if carries {
            cutting.carried.push(lines.clone());
        }
        cutting.remove(lines);
        leaving_items.push(ItemId::Node(id));
    }
    let wrappers: Vec<u32> = leaving.wrappers(read).collect();
    for &index in &wrappers {
        let id = ItemId::Wrapper(index);
        leaving_items.push(id);
        cutting.remove(match read.item(id) {
            Some(item) => item.lines.start..item.lines.end.max(read.wrapper_end(index)?),
            None => {
                let lines = read.wrappers.get(index as usize)?.lines.as_ref()?;
                lines.start..lines.end
            }
        });
    }
    cutting.keep_definitions()?;
    // 下の行から決める (上へ上がる中身は、下で決めたあとの行)
    let lines: BTreeSet<u32> = leaving_items
        .iter()
        .filter_map(|id| read.item(*id))
        .map(|item| item.marker.line)
        .collect();
    for line in lines.into_iter().rev() {
        cutting.hand_over(line)?;
    }
    for id in &leaving_items {
        if let Some(holder) = read.holder_of(*id).filter(|holder| !leaving.has(*holder)) {
            cutting.close_up(holder);
            // 名前のなかった項目は、残った最初の中身が段落なら、それが名前になる
            if let ItemId::Node(id) = holder
                && read.head_of(read.node(id)?).name_line.is_none()
            {
                cutting.named.push(id);
            }
        }
    }
    Some(cutting.finish(carriage))
}

struct Cutting<'a, 'l> {
    read: &'a ParsedSource<'a>,
    leaving: &'l Leaving,
    texts: Vec<String>,
    removed: Vec<bool>,
    // 別の所に書かれる行
    carried: Vec<std::ops::Range<u32>>,
    // 残る中身の行へ移った項目と、移った先の行
    moved: HashMap<ItemId, u32>,
    // 移った先の行と、そこに並ぶいちばん外の印の始まり
    outermost: HashMap<u32, u32>,
    // 前に並ぶ印の数が変わった項目と、増えた数
    shifts: HashMap<ItemId, isize>,
    // 前の中身がなくなって、項目の最初の中身になった行
    leading: Vec<u32>,
    // 移した参照の定義の行 (ひとまとまりの最初と最後と、入る項目の印だけの行。その行のすぐ下なら、空行をはさまずに中身として続く)
    definitions: Vec<(u32, u32, Option<u32>)>,
    // 印だけにした行
    bare: Vec<u32>,
    // 印だけにした行のすぐ次に足す、いちばん内側の項目の印だけの行
    split: Vec<(u32, ItemId, String)>,
    named: Vec<u32>,
    // リストごとの、残る最初の項目 (何度も引くので覚えておく)
    first_left: RefCell<HashMap<u32, Option<ItemId>>>,
}

impl<'a, 'l> Cutting<'a, 'l> {
    fn new(read: &'a ParsedSource<'a>, leaving: &'l Leaving) -> Self {
        Cutting {
            read,
            leaving,
            texts: read.lines.iter().map(|line| (*line).to_string()).collect(),
            removed: vec![false; read.lines.len()],
            carried: Vec::new(),
            moved: HashMap::new(),
            outermost: HashMap::new(),
            leading: Vec::new(),
            shifts: HashMap::new(),
            definitions: Vec::new(),
            bare: Vec::new(),
            split: Vec::new(),
            named: Vec::new(),
            first_left: RefCell::default(),
        }
    }

    fn remove(&mut self, lines: std::ops::Range<u32>) {
        for line in lines {
            self.mark(line, true);
        }
    }

    fn mark(&mut self, line: u32, removed: bool) {
        if let Some(mark) = self.removed.get_mut(line as usize) {
            *mark = removed;
        }
    }

    fn is_removed(&self, line: u32) -> bool {
        self.removed.get(line as usize).copied().unwrap_or(true)
    }

    fn text(&self, line: u32) -> &str {
        self.texts.get(line as usize).map_or("", String::as_str)
    }

    fn write(&mut self, line: u32, content: &str) {
        if let Some(text) = self.texts.get_mut(line as usize) {
            let (_, carriage) = split_carriage(text);
            *text = format!("{content}{carriage}");
        }
    }

    // なくなる包みのいちばん外側ごとに、中に直接書いた参照の定義の行を、包みが入っていた所の字下げで残す
    fn keep_definitions(&mut self) -> Option<()> {
        // いちばん外側のなくなる包み → 中の定義の行
        let mut kept: BTreeMap<u32, Vec<(u32, String)>> = BTreeMap::new();
        for index in 0..to_u32(self.read.wrappers.len()) {
            let mut written = self.read.definitions_in(index);
            written.retain(|definition| {
                !(self.carried.iter()).any(|lines| lines.contains(&definition.lines.start))
            });
            if written.is_empty() {
                continue;
            }
            let leaves = |outer: &u32| self.leaving.has(ItemId::Wrapper(*outer));
            let around = self.read.wrappers_around(Some(index));
            let Some(outermost) = around.take_while(leaves).last() else {
                continue;
            };
            let holder = self.read.holder_of(ItemId::Wrapper(outermost));
            if holder.is_some_and(|holder| self.leaving.has(holder)) {
                continue;
            }
            for definition in written {
                let lines = definition
                    .lines
                    .clone()
                    .zip(definition.text.iter().cloned());
                kept.entry(outermost).or_default().extend(lines);
            }
        }
        for (index, lines) in kept {
            let holder = self.read.holder_of(ItemId::Wrapper(index));
            self.place_definitions(holder, lines)?;
        }
        Some(())
    }

    // holder (なければ文書) の内容の桁に、定義の行を元の行のまま書く
    fn place_definitions(
        &mut self,
        holder: Option<ItemId>,
        mut lines: Vec<(u32, String)>,
    ) -> Option<()> {
        lines.sort_unstable();
        let (first, last) = (lines.first()?.0, lines.last()?.0);
        let mut bare_marker = None;
        let indent = match holder.and_then(|holder| self.read.item(holder)) {
            Some(holder) => {
                let line = split_carriage(self.text(holder.marker.line)).0;
                let lead = line.get(..holder.marker.content as usize)?;
                let is_bare = lead.len() == line.len();
                bare_marker = is_bare.then_some(holder.marker.line);
                // 印だけの行の内容の桁は、印のあとに空白を 1 つ置いた桁
                let gap = usize::from(!lead.ends_with([' ', '\t']));
                write_indent(advance(0, lead) + gap, lead.contains('\t'))
            }
            None => String::new(),
        };
        let mut previous = None;
        for (line, text) in lines {
            let continues = previous
                .replace(line)
                .is_some_and(|above| above + 1 == line);
            self.mark(line, false);
            self.write(
                line,
                &format!("{indent}{}", definition_row(&text, !continues)),
            );
        }
        self.definitions.push((first, last, bare_marker));
        Some(())
    }

    // 残る外側の印と、なくなる内側の印が並ぶ行を、残る最初の中身の行と 1 つにする
    fn hand_over(&mut self, line: u32) -> Option<()> {
        // 外側が残るなら、内側だけがなくなる (外側がなくなれば、内側も一緒になくなる)
        let (inners, outers): (Vec<WrittenItem>, Vec<WrittenItem>) = self
            .read
            .items_on_line(line)
            .into_iter()
            .partition(|item| self.leaving.has(item.id));
        let (Some(first), Some(last), Some(inner)) =
            (outers.first(), outers.last(), inners.first())
        else {
            return Some(());
        };
        let end = last.lines.end;
        let prefix = self.read.lines.get(line as usize)?;
        let prefix = prefix.get(..inner.marker.start as usize)?.to_string();
        if !self.is_removed(line) {
            // 参照の定義が、同じ行に残っている
            let kept = split_carriage(self.text(line))
                .0
                .trim_start_matches([' ', '\t']);
            let text = format!("{prefix}{kept}");
            self.write(line, &text);
            self.outermost.insert(line, first.marker.start);
            return Some(());
        }
        let next = (line + 1..end).find(|&at| !self.is_removed(at) && !is_blank(self.text(at)))?;
        if let Some((next, text)) = self.raised(&prefix, next, end) {
            self.remove(line..next);
            self.raise(next, &text, &outers, first.marker.start);
            return Some(());
        }
        // 外側の印だけの行を残す。それが区切り線に読まれるなら、いちばん内側の印だけを、残る中身の行へ分ける
        let mut bare = prefix.as_str();
        let mut next = next;
        if reads_as_break(&prefix) {
            let (around, own) = prefix.split_at(last.marker.start as usize);
            let indent = write_indent(advance(0, around), around.contains('\t'));
            let raised = self.raised(&format!("{indent}{own}"), next, end);
            if let Some((at, text)) = raised {
                next = at;
                let start = u32::try_from(indent.len()).ok()?;
                self.raise(next, &text, std::slice::from_ref(last), start);
            } else {
                // 上げられない中身なら、印だけの行をもう 1 つ書く
                let own = format!("{indent}{}", own.trim_end_matches([' ', '\t']));
                self.split.push((line, last.id, own));
            }
            *self.shifts.entry(last.id).or_default() -= outers.len().cast_signed() - 1;
            bare = around;
        }
        self.mark(line, false);
        self.write(line, bare.trim_end_matches([' ', '\t']));
        self.bare.push(line);
        self.remove(line + 1..next);
        Some(())
    }

    // 外側の項目 outers の印を、残る中身の行 next へ移す。text はその行の新しい字、start はいちばん外の印の始まり
    fn raise(&mut self, next: u32, text: &str, outers: &[WrittenItem], start: u32) {
        self.write(next, text);
        let here: Vec<ItemId> = self
            .moved
            .iter()
            .filter(|(_, at)| **at == next)
            .map(|(id, _)| *id)
            .chain(self.read.items_on_line(next).iter().map(|item| item.id))
            .collect();
        for id in here {
            *self.shifts.entry(id).or_default() += outers.len().cast_signed();
        }
        self.outermost.insert(next, start);
        self.leading.push(next);
        self.moved
            .extend(outers.iter().map(|outer| (outer.id, next)));
    }

    // 外側の印 prefix のあとに上げた、next の行 (と、その行の位置)。1 行目に上げられない中身なら None
    fn raised(&self, prefix: &str, next: u32, end: u32) -> Option<(u32, String)> {
        let content = split_carriage(self.text(next)).0;
        let item = self.outermost.get(&next).copied().or_else(|| {
            let items = self.read.items_on_line(next);
            let mut kept = items.iter().filter(|item| !self.leaving.has(item.id));
            kept.next().map(|item| item.marker.start)
        });
        if let Some(start) = item.map(|start| start as usize) {
            let text = format!(
                "{}{}",
                padded(prefix, advance(0, content.get(..start)?)),
                content.get(start..)?
            );
            return (!reads_as_break(&text)).then_some((next, text));
        }
        let text = content.trim_start_matches([' ', '\t']);
        if self.definitions.iter().any(|(first, ..)| *first == next) {
            return Some((next, format!("{prefix}{text}")));
        }
        let lines: Vec<&str> = (next..end)
            .map(|at| self.text(at).trim_start_matches([' ', '\t']))
            .collect();
        let text = match leading_block(&lines) {
            LeadingBlock::Definition => format!("{prefix}{text}"),
            // 印の行の生の HTML は文字になるので、次の行に残す
            LeadingBlock::Paragraph { html: true } if self.read.parsed.extracted => return None,
            LeadingBlock::Paragraph { .. } => {
                let body = text.trim_end_matches([' ', '\t']);
                let rest = &text[body.len()..];
                format!("{prefix}{}{rest}", joined_body(prefix, body, rest))
            }
            LeadingBlock::Other => return None,
        };
        Some((next, text))
    }

    // 行の from から後ろに、行の終わりの印のほかの字がないか
    fn has_no_text(&self, line: u32, from: usize) -> bool {
        let content = split_carriage(self.text(line)).0;
        let mark = (self.read.parsed.extracted && is_mark_line(content))
            .then(|| trailing_marks(content).first().map(|mark| mark.start))
            .flatten();
        let end = mark.unwrap_or(content.len()).max(from);
        content.get(from..end).is_none_or(is_blank)
    }

    // 印だけの行を持つ項目の最初の中身がなくなったら、残る中身との間の空行を外す (印だけの行のあとに空行があると、中身が項目から外れる)
    fn close_up(&mut self, holder: ItemId) {
        let Some(item) = self
            .read
            .item(holder)
            .filter(|_| !self.moved.contains_key(&holder))
        else {
            return;
        };
        let line = item.marker.line;
        if self.is_removed(line) || !self.has_no_text(line, item.marker.content as usize) {
            return;
        }
        let next =
            (line + 1..item.lines.end).find(|&at| !self.is_removed(at) && !is_blank(self.text(at)));
        let Some(next) = next.filter(|&next| (line + 1..next).any(|at| self.is_removed(at))) else {
            return;
        };
        self.leading.push(next);
        self.remove(line + 1..next);
    }

    fn finish(mut self, carriage: &str) -> Cut<'a> {
        self.keep_frontmatter_ending();
        let mut plan = LinePlan::new(&self.read.lines);
        for (at, text) in self.texts.iter().enumerate() {
            if self.read.lines.get(at) != Some(&text.as_str()) {
                plan.rewrite(at, text.clone());
            }
        }
        let texts: Vec<&str> = self.texts.iter().map(String::as_str).collect();
        let mut plan = plan.then(&cut_lines(&texts, &self.removed));
        let is_filled = |plan: &LinePlan<'_>, at: Option<usize>| {
            at.and_then(|at| plan.line(at))
                .is_some_and(|line| !is_blank(line))
        };
        for (first, last, bare_marker) in &self.definitions {
            let carries_marker = self.outermost.contains_key(first);
            let marker = bare_marker.and_then(|line| plan.position_of(line));
            let leads_item = carries_marker
                || marker.is_some_and(|marker| plan.position_of(*first) == Some(marker + 1));
            if let Some(at) = plan.position_of(*last) {
                if is_filled(&plan, Some(at + 1)) {
                    plan.insert(at + 1, vec![carriage.to_string()]);
                }
                if leads_item {
                    keep_one_blank(&mut plan, at);
                }
            }
            if let Some(at) = plan.position_of(*first)
                && !leads_item
                && is_filled(&plan, at.checked_sub(1))
            {
                plan.insert(at, vec![carriage.to_string()]);
            }
        }
        let opens_label = |line: &&u32| {
            let text = self.read.lines.get(**line as usize);
            text.is_some_and(|text| text.trim_start_matches([' ', '\t']).starts_with('['))
        };
        for line in self.leading.iter().filter(opens_label) {
            if let Some(end) = self.read.definitions_end_at(*line)
                && let Some(at) = plan.position_of(end - 1)
            {
                keep_one_blank(&mut plan, at);
            }
        }
        for line in &self.bare {
            if let Some(at) = plan.position_of(*line)
                && self.starts_a_list(*line)
                && needs_blank_before_bare_marker(at.checked_sub(1).and_then(|at| plan.line(at)))
            {
                plan.insert(at, vec![carriage.to_string()]);
            }
        }
        self.keep_apart(&mut plan, carriage);
        for (line, _, own) in &self.split {
            if let Some(at) = plan.position_of(*line) {
                plan.insert(at + 1, vec![format!("{own}{carriage}")]);
            }
        }
        let moved = self.moved.iter().map(|(id, line)| (*id, *line, 0));
        let split = self.split.iter().map(|(line, id, _)| (*id, *line, 1));
        let starts = moved
            .chain(split)
            .filter_map(|(id, line, below)| match id {
                ItemId::Node(id) => {
                    Some((id, u32::try_from(plan.position_of(line)? + below).ok()?))
                }
                ItemId::Wrapper(_) => None,
            })
            .collect();
        let shifts = self
            .shifts
            .iter()
            .filter_map(|(id, count)| match id {
                ItemId::Node(id) => Some((*id, *count)),
                ItemId::Wrapper(_) => None,
            })
            .collect();
        Cut {
            starts,
            shifts,
            named: self.named,
            plan,
        }
    }

    // 改行で終わらない文書の本文が全部なくなるときは、最後の行を空にして残す (閉じの行は、改行がないと frontmatter の終わりに読まれない)
    fn keep_frontmatter_ending(&mut self) {
        let is_fence = |line: &str| split_carriage(line).0 == "---";
        let lines = &self.read.lines;
        if !lines.first().copied().is_some_and(is_fence) {
            return;
        }
        let Some(close) = lines.iter().copied().skip(1).position(is_fence) else {
            return;
        };
        let mut body = self.texts.iter().zip(&self.removed).skip(close + 2);
        if body.len() == 0 || !body.all(|(text, removed)| *removed || is_blank(text)) {
            return;
        }
        if let (Some(removed), Some(text)) = (self.removed.last_mut(), self.texts.last_mut()) {
            *removed = false;
            text.clear();
        }
    }

    // 間の行がなくなって隣り合った 2 行が、前は別々のブロックだったのに 1 つのブロックに読まれるなら、間に空行をはさむ
    fn keep_apart(&self, plan: &mut LinePlan<'_>, carriage: &str) {
        let mut seams: Vec<usize> = Vec::new();
        let mut above: Option<u32> = None;
        for ((line, text), removed) in (0..).zip(&self.texts).zip(&self.removed) {
            if *removed {
                continue;
            }
            let previous = above.replace(line);
            if previous.is_none_or(|previous| previous + 1 == line) || self.stands_alone(line, text)
            {
                continue;
            }
            if let Some(at) = plan.position_of(line)
                && at
                    .checked_sub(1)
                    .and_then(|above| plan.line(above))
                    .is_some_and(|above| !is_blank(above))
            {
                seams.push(at);
            }
        }
        if seams.is_empty() {
            return;
        }
        let blocks = written_body(&plan.text()).blocks;
        for at in seams.into_iter().rev() {
            let line = to_u32(at);
            let joins = blocks.iter().any(|block| {
                !matches!(block.kind, WrittenKind::Item { .. })
                    && block.lines.start < line
                    && line < block.lines.end
            });
            if joins {
                plan.insert(at, vec![carriage.to_string()]);
            }
        }
    }

    // 上に何があっても、その続きには読まれない行か (空行、見出し、段落に割り込める項目と、残るリストの続きの項目)
    fn stands_alone(&self, line: u32, text: &str) -> bool {
        if is_blank(text) || is_atx_line(text) {
            return true;
        }
        let is_raised = self.outermost.contains_key(&line);
        (is_raised || !self.read.items_on_line(line).is_empty())
            && (interrupts_paragraph(split_carriage(text).0.trim_start_matches([' ', '\t']))
                || !(is_raised || self.starts_a_list(line)))
    }

    // 行のいちばん外側の項目が、残る項目の中でリストの最初か
    fn starts_a_list(&self, line: u32) -> bool {
        let on_line = self.read.items_on_line(line);
        on_line.first().is_none_or(|first| {
            let mut known = self.first_left.borrow_mut();
            let left = known.entry(first.list).or_insert_with(|| {
                let mut items = self.read.list_items(first.list).into_iter();
                let left = items.find(|item| !self.leaving.has(item.id));
                left.map(|item| item.id)
            });
            left.is_none_or(|left| left == first.id)
        })
    }
}

// 項目の最初の中身になった参照の定義の終わり (at) の下の空行を、1 つにする。定義は中身に数えられないので、空行が 2 つ続くと項目が終わる
fn keep_one_blank(plan: &mut LinePlan<'_>, at: usize) {
    let is_blank_at = |plan: &LinePlan<'_>, at: usize| plan.line(at).is_some_and(is_blank);
    while is_blank_at(plan, at + 1) && is_blank_at(plan, at + 2) {
        plan.remove(at + 2, 1);
    }
}

/// 印だけの行を、リストの最初の項目として書くとき、前の行 (previous) との間に空行が要るか。段落のすぐあとの `-` は、
/// 下線の見出しに読まれる。前の行が印だけの行なら、空行をはさむと中身が項目から外れるので、はさまない
pub(super) fn needs_blank_before_bare_marker(previous: Option<&str>) -> bool {
    previous.is_some_and(|line| !is_blank(line) && !is_atx_line(line) && !is_bare_marker(line))
}

/// 項目の印だけの行か (印が 2 つ以上並ぶものも)
pub(super) fn is_bare_marker(line: &str) -> bool {
    let is_marker = |word: &str| {
        let digits = word.trim_end_matches(['.', ')']);
        matches!(word, "-" | "*" | "+")
            || (digits.len() + 1 == word.len()
                && !digits.is_empty()
                && digits.chars().all(|c| c.is_ascii_digit()))
    };
    let mut words = split_carriage(line).0.split_ascii_whitespace().peekable();
    words.peek().is_some() && words.all(is_marker)
}

/// 印だけの行が、区切り線 (同じ記号が 3 つ以上。`- - -`、`1. * * *`) に読まれるか
pub(super) fn reads_as_break(line: &str) -> bool {
    let mut words = split_carriage(line).0.split_ascii_whitespace().rev();
    let last = words.next();
    is_bare_marker(line)
        && matches!(last, Some("-" | "*"))
        && words.next() == last
        && words.next() == last
}

// 外側の印のあとに、項目の印を元の桁 (column) に置く空白を足したもの。印との間が広くなりすぎるなら足さない
fn padded(prefix: &str, column: usize) -> String {
    let width = advance(0, prefix);
    let marker_end = advance(0, prefix.trim_end_matches([' ', '\t']));
    if column > width && column - marker_end <= MAX_MARKER_GAP {
        format!("{prefix}{}", " ".repeat(column - width))
    } else {
        prefix.to_string()
    }
}
