// 枠のメンバーの集合。同じ集合の枠を 1 つの番号にまとめ、包含を枠の組ごとではなく集合どうしで 1 回だけ調べる。
// メンバーから、それを持つ枠や範囲を引く表も置く。
use std::cmp::Reverse;
use std::collections::HashMap;

use indexmap::IndexSet;

use crate::layout::frames::{Frame, FrameBlocks};

pub(super) struct MemberSets {
    /// frames の添字 → 集合の番号
    pub(super) set_of: Vec<usize>,
    // 集合ごとのメンバー (id の昇順)。並びが番号
    members: IndexSet<Vec<u32>>,
}

impl MemberSets {
    /// 同じメンバーを 2 度持つ枠が 1 つでもあれば None (メンバーの数と集合の大きさが合わず、集合だけでは枠を比べられない)
    pub(super) fn new(frames: &[Frame]) -> Option<Self> {
        let mut members: IndexSet<Vec<u32>> = IndexSet::new();
        let mut set_of: Vec<usize> = Vec::with_capacity(frames.len());
        for frame in frames {
            let mut sorted = frame.members.clone();
            sorted.sort_unstable();
            if sorted.windows(2).any(|pair| pair[0] == pair[1]) {
                return None;
            }
            set_of.push(members.insert_full(sorted).0);
        }
        Some(MemberSets { set_of, members })
    }

    /// 枠ごとの、内側に含む枠の段数。frames は new に渡したもの、order はグループのキー → groups の順。
    /// ほかの集合を含む枠は、含む集合のいちばん外側の枠の次の段。同じ集合の枠どうしは、groups で後に定義されたものから
    /// 1 段ずつ外側になり、順が同じなら段も同じ
    pub(super) fn levels(&self, frames: &[Frame], order: &HashMap<&str, usize>) -> Vec<u32> {
        // 集合ごとの、枠の (groups の順, frames の添字)
        let mut frames_of: Vec<Vec<(usize, usize)>> = vec![Vec::new(); self.members.len()];
        for (index, (frame, &set)) in frames.iter().zip(&self.set_of).enumerate() {
            let defined = order.get(frame.group.id.as_str()).copied().unwrap_or(0);
            frames_of[set].push((defined, index));
        }
        // 含まれる集合は必ず小さいので、小さい順に決めれば、内側の段は先に決まっている
        let mut ascending: Vec<usize> = (0..self.members.len()).collect();
        ascending.sort_by_key(|&set| self.members[set].len());
        let relations = SetRelations::new(self.members.iter().map(Vec::as_slice).collect());
        // 集合ごとの、すぐ外側に来る枠の段
        let mut outside: Vec<u32> = vec![0; self.members.len()];
        let mut levels: Vec<u32> = vec![0; frames.len()];
        for set in ascending {
            let size = self.members[set].len();
            let mut inner: Vec<usize> = relations
                .maybe_inside(set)
                .filter(|&inner| self.members[inner].len() < size)
                .collect();
            // 段の高いものから調べれば、初めに見つかった内側の集合の段で決まる
            inner.sort_unstable_by_key(|&inner| Reverse(outside[inner]));
            let mut level = inner
                .into_iter()
                .find(|&inner| relations.holds(set, inner))
                .map_or(0, |inner| outside[inner]);
            frames_of[set].sort_by_key(|&(defined, _)| Reverse(defined));
            for same_order in frames_of[set].chunk_by(|a, b| a.0 == b.0) {
                for &(_, index) in same_order {
                    levels[index] = level;
                }
                level = level.saturating_add(1);
            }
            outside[set] = level;
        }
        levels
    }
}

/// 集合どうしの包含と共有を、全部の組を比べずに引く表。集合は、重なりのない id の昇順の並び
pub(super) struct SetRelations<'s> {
    sets: Vec<&'s [u32]>,
    // (メンバー, それを持つ集合) の昇順
    holders: Vec<(u32, usize)>,
    // (持つ集合がいちばん少ないメンバー, 集合) の昇順。含まれる集合のメンバーは外側の集合にもいるので、
    // 内側の集合はここから引ける
    by_rarest: Vec<(u32, usize)>,
    // 空の集合。どの集合にも含まれる
    empty: Vec<usize>,
}

// 昇順の組の並びのうち、id のもの
fn entries_of(pairs: &[(u32, usize)], id: u32) -> &[(u32, usize)] {
    let from = &pairs[pairs.partition_point(|pair| pair.0 < id)..];
    &from[..from.partition_point(|pair| pair.0 == id)]
}

impl<'s> SetRelations<'s> {
    pub(super) fn new(sets: Vec<&'s [u32]>) -> Self {
        let mut holders: Vec<(u32, usize)> = Vec::new();
        for (set, members) in sets.iter().enumerate() {
            holders.extend(members.iter().map(|&id| (id, set)));
        }
        // 集合ごとに昇順なので、初めから昇順の続きが多い。安定な並べ替えはそれを生かす
        holders.sort();
        // 集合ごとの、(持つ集合の数, メンバー) のいちばん小さいもの
        let mut rarest: Vec<Option<(usize, u32)>> = vec![None; sets.len()];
        for held in holders.chunk_by(|a, b| a.0 == b.0) {
            for &(id, set) in held {
                let own = (held.len(), id);
                rarest[set] = Some(rarest[set].map_or(own, |other| other.min(own)));
            }
        }
        let mut by_rarest: Vec<(u32, usize)> = Vec::new();
        let mut empty: Vec<usize> = Vec::new();
        for (set, rarest) in rarest.into_iter().enumerate() {
            match rarest {
                Some((_, id)) => by_rarest.push((id, set)),
                None => empty.push(set),
            }
        }
        by_rarest.sort_unstable();
        SetRelations {
            sets,
            holders,
            by_rarest,
            empty,
        }
    }

    /// outer が inner のメンバーを全部持つか
    pub(super) fn holds(&self, outer: usize, inner: usize) -> bool {
        self.common(inner, outer).count() == self.sets[inner].len()
    }

    /// 1 つでもメンバーを共有するか
    pub(super) fn share(&self, a: usize, b: usize) -> bool {
        let (few, many) = if self.sets[a].len() <= self.sets[b].len() {
            (a, b)
        } else {
            (b, a)
        };
        self.common(few, many).next().is_some()
    }

    // of のメンバーのうち、other にもいるもの
    fn common(&self, of: usize, other: usize) -> impl Iterator<Item = u32> + '_ {
        let other = self.sets[other];
        let members = self.sets[of].iter().copied();
        members.filter(|id| other.binary_search(id).is_ok())
    }

    /// set に含まれる、ほかの集合
    pub(super) fn inside(&self, set: usize) -> impl Iterator<Item = usize> + '_ {
        self.maybe_inside(set)
            .filter(move |&inner| inner != set && self.holds(set, inner))
    }

    // set に含まれうる集合 (自身も入る)
    fn maybe_inside(&self, set: usize) -> impl Iterator<Item = usize> + '_ {
        let members = self.sets[set].iter();
        members
            .flat_map(|&id| entries_of(&self.by_rarest, id))
            .map(|&(_, inner)| inner)
            .chain(self.empty.iter().copied())
    }

    /// set を含む、ほかの集合。空の集合には答えない
    pub(super) fn around(&self, set: usize) -> impl Iterator<Item = usize> + '_ {
        let holders = self.sets[set]
            .iter()
            .map(|&id| entries_of(&self.holders, id));
        holders
            .min_by_key(|holders| holders.len())
            .into_iter()
            .flatten()
            .map(|&(_, outer)| outer)
            .filter(move |&outer| outer != set && self.holds(outer, set))
    }
}

/// メンバーから、それを持つ枠 (か範囲) を引く表
#[derive(Default)]
pub(super) struct Holders {
    // メンバー → 持つものの添字 (昇順)
    of: HashMap<u32, Vec<usize>>,
    // 足したものの全部 (昇順)
    all: Vec<usize>,
}

impl Holders {
    /// 枠の並びの全部
    pub(super) fn of_frames(frames: &[Frame]) -> Self {
        let mut holders = Holders::default();
        for (index, frame) in frames.iter().enumerate() {
            holders.add(index, &frame.members);
        }
        holders
    }

    /// 箱にした枠だけ
    pub(super) fn of_blocks(frames: &[Frame], blocks: &FrameBlocks) -> Self {
        let mut boxed: Vec<usize> = blocks.blocks.iter().map(|block| block.frame).collect();
        boxed.sort_unstable();
        let mut holders = Holders::default();
        for index in boxed {
            holders.add(index, &frames[index].members);
        }
        holders
    }

    /// index は、前に足したものより大きいこと。同じメンバーを 2 度持っていても 1 度だけ入れる
    pub(super) fn add(&mut self, index: usize, members: &[u32]) {
        for &id in members {
            let around = self.of.entry(id).or_default();
            if around.last() != Some(&index) {
                around.push(index);
            }
        }
        if self.all.last() != Some(&index) {
            self.all.push(index);
        }
    }

    /// id を持つもの (昇順)
    pub(super) fn of(&self, id: u32) -> &[usize] {
        self.of.get(&id).map_or(&[], Vec::as_slice)
    }

    pub(super) fn holds(&self, index: usize, id: u32) -> bool {
        self.of(id).binary_search(&index).is_ok()
    }

    /// ids を全部持つもの (添字の大きい順)。空の ids は、どれもが持つとみなす
    pub(super) fn holding_all<'a>(&'a self, ids: &'a [u32]) -> impl Iterator<Item = usize> + 'a {
        let fewest = ids
            .iter()
            .map(|&id| self.of(id))
            .min_by_key(|around| around.len());
        fewest
            .unwrap_or(&self.all)
            .iter()
            .rev()
            .copied()
            .filter(|&index| ids.iter().all(|&id| self.holds(index, id)))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use indexmap::IndexMap;

    use super::*;
    use crate::layout::frames::{FrameBlock, frame_blocks, levels_of_pairs};
    use crate::layout::layout::layout_children_of;
    use crate::layout::project::{VisibleGraph, VisibleNode};
    use crate::types::GroupDef;

    struct Random(u64);

    impl Random {
        fn below(&mut self, limit: usize) -> usize {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            usize::try_from(self.0 >> 33).unwrap_or(0) % limit
        }

        fn id(&mut self, total: usize) -> u32 {
            u32::try_from(1 + self.below(total)).expect("小さい id")
        }
    }

    fn graph(random: &mut Random, total: usize) -> VisibleGraph {
        let ids = 1..=u32::try_from(total).expect("小さい図");
        let mut layout_parent: IndexMap<u32, u32> = IndexMap::new();
        for id in ids.clone().skip(1) {
            // まれに、後ろのノードを親にして閉路を作るか、親のないノードにする
            let parent = match random.below(40) {
                0 => random.id(total),
                1 => continue,
                _ => random.id(usize::try_from(id - 1).expect("小さい id")),
            };
            layout_parent.insert(id, parent);
        }
        VisibleGraph {
            root_id: 1,
            nodes: ids
                .map(|id| VisibleNode {
                    id,
                    label: String::new(),
                    width: 10.0,
                    height: 10.0,
                    groups: Vec::new(),
                    depth: 1,
                    tree_parent: layout_parent.get(&id).copied(),
                    folded: false,
                })
                .collect(),
            edges: Vec::new(),
            layout_parent,
        }
    }

    // 入れ子、同じ集合、一部だけの重なり、空、見えない枠を混ぜた枠の並び。repeated なら同じメンバーを 2 度持つ枠も混ぜる
    fn frames(random: &mut Random, graph: &VisibleGraph, repeated: bool) -> Vec<Frame> {
        let total = graph.nodes.len();
        let children = layout_children_of(graph);
        let mut frames: Vec<Frame> = Vec::new();
        for _ in 0..=random.below(9) {
            let mut members: Vec<u32> = match random.below(6) {
                // 前の枠と同じ集合か、その一部か、1 つ足したもの
                0..=2 if !frames.is_empty() => {
                    let mut members = frames[random.below(frames.len())].members.clone();
                    match random.below(4) {
                        0 => {
                            members.pop();
                        }
                        1 => members.push(random.id(total)),
                        2 => members.reverse(),
                        _ => {}
                    }
                    members
                }
                // 部分木
                3 | 4 => {
                    let mut members = vec![random.id(total)];
                    let mut at = 0;
                    while at < members.len() {
                        for &child in children.get(&members[at]).into_iter().flatten() {
                            if !members.contains(&child) {
                                members.push(child);
                            }
                        }
                        at += 1;
                    }
                    members
                }
                _ => (0..random.below(5)).map(|_| random.id(total)).collect(),
            };
            if !repeated {
                let mut seen = HashSet::new();
                members.retain(|id| seen.insert(*id));
            }
            let boundary = random.below(4) > 0;
            frames.push(Frame {
                group: GroupDef {
                    // g8 と g9 は定義のないグループ
                    id: format!("g{}", random.below(10)),
                    label: String::new(),
                    color: None,
                    boundary,
                    defined: true,
                    icon: None,
                    direction: None,
                },
                members,
                level: 0,
            });
        }
        frames
    }

    // 枠を 1 つずつ、先に箱にした枠の全部と比べて分ける。答えの基準にする
    fn blocks_one_by_one(
        graph: &VisibleGraph,
        frames: &[Frame],
        children_of: &IndexMap<u32, Vec<u32>>,
    ) -> FrameBlocks {
        let mut reachable: Vec<u32> = vec![graph.root_id];
        let mut index = 0;
        while let Some(id) = reachable.get(index) {
            for &child in children_of.get(id).into_iter().flatten() {
                if !reachable.contains(&child) {
                    reachable.push(child);
                }
            }
            index += 1;
        }
        let parent_of = |id: &u32| graph.layout_parent.get(id).copied();
        let mut candidates: Vec<FrameBlock> = Vec::new();
        let mut loose: Vec<usize> = Vec::new();
        for (index, frame) in frames.iter().enumerate() {
            let mut roots: Vec<u32> = frame
                .members
                .iter()
                .copied()
                .filter(|id| parent_of(id).is_none_or(|parent| !frame.members.contains(&parent)))
                .collect();
            let parent = roots.first().and_then(parent_of);
            let mut fits = !roots.is_empty()
                && roots
                    .iter()
                    .all(|root| reachable.contains(root) && parent_of(root) == parent);
            match parent {
                None => fits &= roots == [graph.root_id],
                Some(parent) => {
                    let position = |root: &u32| {
                        let children = children_of.get(&parent)?;
                        children.iter().position(|child| child == root)
                    };
                    roots.sort_by_key(position);
                    fits &= roots.iter().all(|root| position(root).is_some())
                        && roots.windows(2).all(|pair| {
                            position(&pair[1]) == position(&pair[0]).map(|position| position + 1)
                        });
                }
            }
            if fits {
                candidates.push(FrameBlock {
                    frame: index,
                    parent,
                    roots,
                    level: frame.level,
                });
            } else {
                loose.push(index);
            }
        }
        candidates.sort_by_key(|block| {
            let frame = &frames[block.frame];
            (!frame.drawn(), frame.members.len(), block.level)
        });
        let mut blocks: Vec<FrameBlock> = Vec::new();
        for block in candidates {
            let members = &frames[block.frame].members;
            let laminar = blocks.iter().all(|other| {
                let other = &frames[other.frame].members;
                // 重ねて書いたメンバーは、組の数だけ数える
                let common = members
                    .iter()
                    .flat_map(|id| other.iter().filter(move |&member| member == id))
                    .count();
                common == 0 || common == members.len() || common == other.len()
            });
            if laminar {
                blocks.push(block);
            } else {
                loose.push(block.frame);
            }
        }
        blocks.sort_by_key(|block| {
            let frame = &frames[block.frame];
            let written_later_first = if frame.drawn() { 0 } else { block.frame };
            (
                frame.members.len(),
                frame.drawn(),
                block.level,
                Reverse(written_later_first),
            )
        });
        loose.sort_unstable();
        FrameBlocks { blocks, loose }
    }

    #[test]
    fn member_sets_give_the_same_levels_and_blocks_as_comparing_every_pair() {
        let mut random = Random(5);
        let (mut nested, mut shared, mut boxed, mut loose, mut repeated_sets) = (0, 0, 0, 0, 0);
        for round in 0..6000 {
            let total = 2 + random.below(9);
            let graph = graph(&mut random, total);
            let mut frames = frames(&mut random, &graph, round % 5 == 0);
            let defined: Vec<String> = (0..8).map(|index| format!("g{index}")).collect();
            // まれに、違うグループの順を同じにする (同じキーのグループが 2 つあるときと同じ)
            let order: HashMap<&str, usize> = defined
                .iter()
                .enumerate()
                .map(|(index, id)| (id.as_str(), index / (1 + round % 3)))
                .collect();

            let expected = levels_of_pairs(&frames, &order);
            match MemberSets::new(&frames) {
                Some(sets) => {
                    assert_eq!(sets.levels(&frames, &order), expected, "{frames:?}");
                    shared += usize::from(sets.members.len() < frames.len());
                }
                None => repeated_sets += 1,
            }
            nested += usize::from(expected.iter().any(|&level| level > 1));
            for (frame, level) in frames.iter_mut().zip(expected) {
                frame.level = level;
            }
            let children_of = layout_children_of(&graph);
            let blocks = frame_blocks(&graph, &frames, &children_of);
            assert_eq!(
                blocks,
                blocks_one_by_one(&graph, &frames, &children_of),
                "{frames:?} {:?}",
                graph.layout_parent
            );
            boxed += blocks.blocks.len();
            loose += blocks.loose.len();
        }
        // どの形も十分に出ていること
        for count in [nested, shared, boxed, loose, repeated_sets] {
            assert!(
                count > 300,
                "{nested} {shared} {boxed} {loose} {repeated_sets}"
            );
        }
    }
}
