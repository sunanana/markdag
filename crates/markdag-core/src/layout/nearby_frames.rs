// 合流の行き先の配置上の親を替えると、行き先のいる描く枠が箱でなくなるかを調べる部品。
// 付け替えで変わりうるのは、行き先と、元の親、先の親、その前後に並ぶ子のいる枠だけなので、図の全部の枠を作り直さない。
// 行き先の箱が変わらないと言えるか、根が並ばなくなって箱でなくなると言えるときは、行き先のまわりだけで決める。
// どちらでもなければ、かかわる枠とメンバーの重なりでつながる枠 (集まり) だけを作り直す
use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};

use indexmap::IndexMap;

use crate::layout::frames::{
    Frame, compute_frames_directed, find, frame_blocks, frame_blocks_reached, nodes_reached, union,
};
use crate::layout::pipeline::ChildOrder;
use crate::layout::project::{VisibleGraph, VisibleNode};
use crate::types::GroupDef;

pub(super) struct NearbyFrames<'a> {
    groups: &'a [GroupDef],
    groups_of: &'a IndexMap<u32, Vec<String>>,
    // まわりだけで決めるための表。同じ id のノードやグループがあるか、配置上の親子がルートからの 1 本の木にならない
    // (付け替えでそうなることのあるものも) 図では持たない
    tables: Option<Tables>,
    // 表を持たない図で、最後に作った、箱にした枠。次の判定の、付け替える前の枠として使う。
    // 枠が変わらないとして調べずに済ませた付け替えのあとも、作り直さない。ルートから届かないノードのある図では、
    // そのあいだに枠が変わっていることがあり、作り直すと答えが変わる
    boxed: Option<Vec<Frame>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct HeldBy {
    // 枠の番号
    frame: usize,
    boxed: bool,
}

struct Tables {
    // ノード → 自分のいる描くグループ (groups の添字、昇順)
    own: HashMap<u32, Vec<usize>>,
    // ノード → Markdown の子
    tree_children: HashMap<u32, Vec<u32>>,
    // (グループ, メンバー) → そのメンバーのいる枠
    frame_of: HashMap<(usize, u32), HeldBy>,
    // 描くグループのメンバー → 集まりと、集まりの全部のメンバー
    cluster_of: HashMap<u32, usize>,
    clusters: HashMap<usize, Vec<u32>>,
    // 枠と集まりに、まだ使っていない番号
    unused: usize,
}

impl<'a> NearbyFrames<'a> {
    pub fn new(
        graph: &VisibleGraph,
        groups: &'a [GroupDef],
        groups_of: &'a IndexMap<u32, Vec<String>>,
        order: &ChildOrder,
        // これからの付け替えのあとも、どのノードもルートから届くか
        stays_reached: bool,
    ) -> Self {
        let mut near = NearbyFrames {
            groups,
            groups_of,
            tables: None,
            boxed: None,
        };
        let place_of: HashMap<&str, usize> = groups
            .iter()
            .enumerate()
            .map(|(place, group)| (group.id.as_str(), place))
            .collect();
        let ids: HashSet<u32> = graph.nodes.iter().map(|node| node.id).collect();
        if !stays_reached
            || place_of.len() < groups.len()
            || ids.len() < graph.nodes.len()
            || graph.layout_parent.contains_key(&graph.root_id)
            || nodes_reached(graph, &order.children_of).len() < ids.len()
        {
            return near;
        }
        let mut own: HashMap<u32, Vec<usize>> = HashMap::new();
        let mut tree_children: HashMap<u32, Vec<u32>> = HashMap::new();
        for node in &graph.nodes {
            let mut places: Vec<usize> = groups_of
                .get(&node.id)
                .into_iter()
                .flatten()
                .filter_map(|name| place_of.get(name.as_str()).copied())
                .filter(|&place| groups[place].boundary)
                .collect();
            places.sort_unstable();
            places.dedup();
            if !places.is_empty() {
                own.insert(node.id, places);
            }
            if let Some(parent) = node.tree_parent {
                tree_children.entry(parent).or_default().push(node.id);
            }
        }
        let members: Vec<u32> = own.keys().copied().collect();
        let mut tables = Tables {
            own,
            tree_children,
            frame_of: HashMap::new(),
            cluster_of: HashMap::new(),
            clusters: HashMap::new(),
            unused: 0,
        };
        let (frames, boxed) = near.frames_among(&tables, graph, order, &members, None);
        tables.replace(&members, &frames, &boxed, &place_of);
        near.tables = Some(tables);
        near
    }

    /// 行き先のまわりだけで決められるか
    pub fn has_tables(&self) -> bool {
        self.tables.is_some()
    }

    /// target の配置上の親を from から to に替えると、target を含む箱のどれかが箱でなくなるか。
    /// 箱でなくなるなら元のままにし、そうでなければ order ごと替える
    pub fn move_unless_broken(
        &mut self,
        graph: &VisibleGraph,
        order: &mut ChildOrder,
        target: u32,
        ends: [u32; 2],
    ) -> bool {
        let [from, to] = ends;
        let Some(mut tables) = self.tables.take() else {
            return self.breaks_in_the_whole_graph(graph, order, target, ends);
        };
        let beside = ends.map(|parent| order.neighbours(parent, target));
        order.move_child(target, from, to);
        let breaks = match tables.effect_of(graph, order, target, ends, beside) {
            Effect::Nothing => false,
            Effect::Breaks => true,
            Effect::Unknown => {
                let near: BTreeSet<usize> = [target, from, to]
                    .into_iter()
                    .chain(beside.into_iter().flatten().flatten())
                    .filter_map(|id| tables.cluster_of.get(&id).copied())
                    .collect();
                let members: Vec<u32> = near
                    .iter()
                    .filter_map(|cluster| tables.clusters.get(cluster))
                    .flatten()
                    .copied()
                    .collect();
                let (frames, boxed) =
                    self.frames_among(&tables, graph, order, &members, Some((target, to)));
                let boxed_frames = boxed.iter().map(|&index| &frames[index]);
                let kept: HashSet<&str> = groups_holding(boxed_frames, target).collect();
                let breaks = tables.own(target).iter().any(|&group| {
                    tables.is_boxed(group, target) && !kept.contains(self.groups[group].id.as_str())
                });
                if !breaks {
                    for cluster in near {
                        tables.clusters.remove(&cluster);
                    }
                    let place_of = members
                        .iter()
                        .flat_map(|&id| tables.own(id))
                        .map(|&place| (self.groups[place].id.as_str(), place))
                        .collect();
                    tables.replace(&members, &frames, &boxed, &place_of);
                }
                breaks
            }
        };
        if breaks {
            order.move_child(target, to, from);
        }
        self.tables = Some(tables);
        breaks
    }

    // members だけの図で作った枠と、そのうち箱にしたもの (枠の添字)。
    // moved は graph にまだ入れていない付け替え (行き先, 先の親) で、order には入っている
    fn frames_among(
        &self,
        tables: &Tables,
        graph: &VisibleGraph,
        order: &ChildOrder,
        members: &[u32],
        moved: Option<(u32, u32)>,
    ) -> (Vec<Frame>, Vec<usize>) {
        let mut placed: Vec<(usize, u32)> = members
            .iter()
            .filter_map(|&id| Some((order.place(id)?, id)))
            .collect();
        placed.sort_unstable();
        let parent_of = |id: u32| match moved {
            Some((target, parent)) if target == id => Some(parent),
            _ => graph.layout_parent.get(&id).copied(),
        };
        let near = VisibleGraph {
            root_id: graph.root_id,
            nodes: placed
                .iter()
                .map(|&(_, id)| VisibleNode {
                    id,
                    label: String::new(),
                    width: 0.0,
                    height: 0.0,
                    groups: Vec::new(),
                    depth: 0,
                    tree_parent: order.tree_parent(id),
                    folded: false,
                })
                .collect(),
            edges: Vec::new(),
            layout_parent: placed
                .iter()
                .filter_map(|&(_, id)| Some((id, parent_of(id)?)))
                .collect(),
        };
        // メンバーが図の大半なら、メンバーだけの並びを作るより、元の並びをそのまま使うほうが早い (答えは同じ)
        let children_of = if near.nodes.len() * 2 > graph.nodes.len() {
            Cow::Borrowed(&order.children_of)
        } else {
            Cow::Owned(siblings_between_members(&near, order))
        };
        let places: BTreeSet<usize> = members
            .iter()
            .flat_map(|&id| tables.own(id))
            .copied()
            .collect();
        let groups: Vec<GroupDef> = places
            .into_iter()
            .map(|place| self.groups[place].clone())
            .collect();
        let frames = compute_frames_directed(&near, &groups, self.groups_of, &children_of);
        let blocks = frame_blocks_reached(&near, &frames, &children_of, &|_| true).blocks;
        let boxed = blocks.iter().map(|block| block.frame).collect();
        (frames, boxed)
    }

    // move_unless_broken の答えを、付け替える前と後の全部の枠で決める
    fn breaks_in_the_whole_graph(
        &mut self,
        graph: &VisibleGraph,
        order: &mut ChildOrder,
        target: u32,
        [from, to]: [u32; 2],
    ) -> bool {
        let boxed_frames = |graph: &VisibleGraph, order: &ChildOrder| -> Vec<Frame> {
            let children_of = &order.children_of;
            let frames = compute_frames_directed(graph, self.groups, self.groups_of, children_of);
            let blocks = frame_blocks(graph, &frames, children_of).blocks;
            blocks
                .iter()
                .map(|block| frames[block.frame].clone())
                .collect()
        };
        let last = self.boxed.take();
        let current = last.unwrap_or_else(|| boxed_frames(graph, order));
        let mut after = graph.clone();
        after.layout_parent.insert(target, to);
        order.move_child(target, from, to);
        let moved = boxed_frames(&after, order);
        let kept: HashSet<&str> = groups_holding(&moved, target).collect();
        let breaks = groups_holding(&current, target).any(|group| !kept.contains(group));
        if breaks {
            order.move_child(target, to, from);
        }
        self.boxed = Some(if breaks { current } else { moved });
        breaks
    }
}

// 付け替えが、行き先のまわりだけを見て言えること
enum Effect {
    // どの枠のメンバーも、箱になるかどうかも変わらない
    Nothing,
    // 行き先のいる箱のどれかが箱でなくなる
    Breaks,
    Unknown,
}

impl Tables {
    fn own(&self, id: u32) -> &[usize] {
        self.own.get(&id).map_or(&[], Vec::as_slice)
    }

    fn is_in(&self, id: u32, group: usize) -> bool {
        self.own(id).binary_search(&group).is_ok()
    }

    fn is_boxed(&self, group: usize, id: u32) -> bool {
        self.frame_of
            .get(&(group, id))
            .is_some_and(|held| held.boxed)
    }

    // order は付け替えたあとの並び、beside は元の親と先の親の下で行き先の前後に並ぶ子
    fn effect_of(
        &self,
        graph: &VisibleGraph,
        order: &ChildOrder,
        target: u32,
        ends: [u32; 2],
        beside: [[Option<u32>; 2]; 2],
    ) -> Effect {
        // 行き先を抜いた跡で隣り合う組と、入れた所で離れる組。親もメンバーなら、組は親を通してつながったまま
        let mut unchanged = ends.iter().zip(beside).all(|(&parent, pair)| {
            let [Some(previous), Some(next)] = pair else {
                return true;
            };
            let mut shared = self.own(previous).iter();
            // 行き先もメンバーなら、行き先のいる箱を見るほうで決める
            shared.all(|&group| {
                !self.is_in(next, group) || self.is_in(parent, group) || self.is_in(target, group)
            })
        });
        for &group in self.own(target) {
            let held = self.frame_of.get(&(group, target));
            let is_boxed = held.is_some_and(|held| held.boxed);
            let in_frame = |id: u32| held.is_some() && self.frame_of.get(&(group, id)) == held;
            let is_member = |id: &u32| self.is_in(*id, group);
            let mut arrived = beside[1].into_iter().flatten().filter(is_member);
            // Markdown の親子はどちらもメンバーならつながっているので、元の親が Markdown の親なら、付け替えても枠は分かれない
            let stays_linked = order.tree_parent(target) == Some(ends[0]);
            // 箱のメンバーはどれも配置上の親をたどって根に届き、根は隣り合う。行き先を抜いた跡では前後の根が隣り合うので、
            // 行き先が箱につながったままなら、メンバーも、根が隣り合うことも変わらない。
            // 箱でない枠は、メンバーが同じで根が減らなければ、箱でないまま
            let same = match ends.map(|end| self.is_in(end, group)) {
                [true, true] => in_frame(ends[1]) && (is_boxed || stays_linked),
                [false, true] => in_frame(ends[1]) && is_boxed,
                // 行き先は根になる。箱の根の隣に並ぶなら、箱につながったまま
                [true, false] if is_boxed => arrived.any(in_frame),
                [true, false] => stays_linked && arrived.all(in_frame),
                // 行き先は前も後も根。どの根とも隣り合わなければ、ほかのメンバーとのつながりは変わらない
                [false, false] => {
                    let mut beside = beside.iter().flatten().flatten();
                    !beside.any(is_member)
                }
            };
            if !same {
                unchanged = false;
                if is_boxed && !self.roots_stay_together(graph, order, target, ends[1], group) {
                    return Effect::Breaks;
                }
            }
        }
        if unchanged {
            Effect::Nothing
        } else {
            Effect::Unknown
        }
    }

    // 配置上の親を to に替えた target とグループの中でつながるメンバーの根が、1 つの親の下で隣り合うか
    fn roots_stay_together(
        &self,
        graph: &VisibleGraph,
        order: &ChildOrder,
        target: u32,
        to: u32,
        group: usize,
    ) -> bool {
        let parent_of = |id: u32| match id == target {
            true => Some(to),
            false => graph.layout_parent.get(&id).copied(),
        };
        let mut seen: HashSet<u32> = HashSet::from([target]);
        let mut pending: Vec<u32> = vec![target];
        let mut roots: Vec<usize> = Vec::new();
        let mut above: Option<Option<u32>> = None;
        while let Some(id) = pending.pop() {
            let parent = parent_of(id);
            let mut linked: Vec<u32> = order.children(id).to_vec();
            linked.extend(self.tree_children.get(&id).into_iter().flatten());
            match parent {
                Some(parent) if self.is_in(parent, group) => linked.push(parent),
                _ => {
                    // 親の違う根が見つかれば、残りのメンバーを調べずに終わる
                    if *above.get_or_insert(parent) != parent {
                        return false;
                    }
                    if let Some(parent) = parent {
                        roots.push(order.position(parent, id));
                        linked.extend(order.neighbours(parent, id).into_iter().flatten());
                    }
                }
            }
            linked.extend(order.tree_parent(id));
            for other in linked {
                if self.is_in(other, group) && seen.insert(other) {
                    pending.push(other);
                }
            }
        }
        roots.sort_unstable();
        roots.windows(2).all(|pair| pair[1] == pair[0] + 1)
    }

    // members の箱と集まりを、作り直した枠から決め直す。place_of は枠のグループのキー → groups の添字
    fn replace(
        &mut self,
        members: &[u32],
        frames: &[Frame],
        boxed: &[usize],
        place_of: &HashMap<&str, usize>,
    ) {
        for &id in members {
            for &group in self.own.get(&id).into_iter().flatten() {
                self.frame_of.remove(&(group, id));
            }
        }
        let boxed: HashSet<usize> = boxed.iter().copied().collect();
        for (index, frame) in frames.iter().enumerate() {
            let group = place_of[frame.group.id.as_str()];
            let held = HeldBy {
                frame: self.unused,
                boxed: boxed.contains(&index),
            };
            for &id in &frame.members {
                self.frame_of.insert((group, id), held);
            }
            self.unused += 1;
        }
        let index_of: HashMap<u32, usize> = members.iter().copied().zip(0..).collect();
        let mut leader: Vec<usize> = (0..members.len()).collect();
        for frame in frames {
            for pair in frame.members.windows(2) {
                union(&mut leader, index_of[&pair[0]], index_of[&pair[1]]);
            }
        }
        for (index, &id) in members.iter().enumerate() {
            let cluster = self.unused + find(&mut leader, index);
            self.cluster_of.insert(id, cluster);
            self.clusters.entry(cluster).or_default().push(id);
        }
        self.unused += members.len();
    }
}

// メンバーの配置上の親ごとの、メンバーだけの子の並び。間にメンバーでない子がいる所には、その 1 つを残し、
// 隣り合っているかどうかを元の並びと同じにする
fn siblings_between_members(near: &VisibleGraph, order: &ChildOrder) -> IndexMap<u32, Vec<u32>> {
    let mut places: IndexMap<u32, Vec<usize>> = IndexMap::new();
    for (&id, &parent) in &near.layout_parent {
        let at = order.position(parent, id);
        if order.children(parent).get(at) == Some(&id) {
            places.entry(parent).or_default().push(at);
        }
    }
    places
        .into_iter()
        .map(|(parent, mut places)| {
            let all = order.children(parent);
            places.sort_unstable();
            let mut list: Vec<u32> = Vec::with_capacity(places.len());
            let mut next = None;
            for at in places {
                if let Some(next) = next.filter(|&next| next != at) {
                    list.push(all[next]);
                }
                list.push(all[at]);
                next = Some(at + 1);
            }
            (parent, list)
        })
        .collect()
}

// 枠のうち、id をメンバーに含むもののグループ
fn groups_holding<'a>(
    frames: impl IntoIterator<Item = &'a Frame>,
    id: u32,
) -> impl Iterator<Item = &'a str> {
    frames
        .into_iter()
        .filter(move |frame| frame.members.contains(&id))
        .map(|frame| frame.group.id.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::aggregate::{
        JoinAggregate, join_aggregates, place_after_common_parent_unless,
    };
    use crate::layout::pipeline::place_aggregate_targets;
    use crate::layout::project::project;
    use crate::types::{
        LayoutInput, LayoutInputEdge, LayoutInputNode, LayoutInputRelation, RelationKind,
    };

    struct Random(u64);

    impl Random {
        fn below(&mut self, limit: u32) -> u32 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((self.0 >> 33) as u32) % limit
        }
    }

    // 枠の表を使う前の決め方を、そのまま写したもの。枠が変わらないと言える付け替えは調べずに済ませ、そうでなければ、
    // 付け替えたあとの図の全部の枠を作って、最後に作った一覧と比べる
    fn placed_by_the_whole_graph(
        graph: &mut VisibleGraph,
        aggregates: &[JoinAggregate],
        groups: &[GroupDef],
        groups_of: &IndexMap<u32, Vec<String>>,
        slow: &mut usize,
    ) -> HashSet<u32> {
        let boxed_frames = |graph: &VisibleGraph, children_of: &IndexMap<u32, Vec<u32>>| {
            let frames = compute_frames_directed(graph, groups, groups_of, children_of);
            let blocks = frame_blocks(graph, &frames, children_of).blocks;
            let boxed = blocks.iter().map(|block| frames[block.frame].clone());
            boxed.collect::<Vec<Frame>>()
        };
        let holding = |frames: &[Frame], id: u32| -> Vec<String> {
            let around = frames.iter().filter(|frame| frame.members.contains(&id));
            around.map(|frame| frame.group.id.clone()).collect()
        };
        let share = |a: u32, b: u32| {
            let of = |id: u32| groups_of.get(&id).into_iter().flatten();
            let drawn = |name: &String| {
                let mut groups = groups.iter();
                groups.any(|group| group.boundary && group.id == *name)
            };
            of(a).any(|name| drawn(name) && of(b).any(|other| other == name))
        };
        let mut order = ChildOrder::new(graph);
        let mut boxed: Option<Vec<Frame>> = None;
        place_after_common_parent_unless(graph, aggregates, |before, target, parent| {
            let Some(&from) = before.layout_parent.get(&target) else {
                return false;
            };
            if order.keeps_frames(target, from, parent, share) {
                order.move_child(target, from, parent);
                return false;
            }
            *slow += 1;
            let current = boxed
                .take()
                .unwrap_or_else(|| boxed_frames(before, &order.children_of));
            let mut after = before.clone();
            after.layout_parent.insert(target, parent);
            order.move_child(target, from, parent);
            let moved = boxed_frames(&after, &order.children_of);
            let kept = holding(&moved, target);
            let breaks = holding(&current, target)
                .iter()
                .any(|group| !kept.contains(group));
            if breaks {
                order.move_child(target, parent, from);
            }
            boxed = Some(if breaks { current } else { moved });
            breaks
        })
    }

    #[test]
    fn nearby_frames_agree_with_the_whole_graph() {
        let mut random = Random(20_261_227);
        let (mut slow, mut stayed, mut moved, mut broken, mut lost) = (0, 0, 0, 0, 0);
        for round in 0..30_000 {
            let total = 6 + random.below(18);
            let parents: Vec<u32> = (2..=total)
                .map(|id| match random.below(3) {
                    0 => 1,
                    _ => 1 + random.below(id - 1),
                })
                .collect();
            let group_count = 1 + random.below(4);
            // グループは、枝の全部か、ばらばらのノードに付ける
            let mut groups_of: IndexMap<u32, Vec<String>> =
                (1..=total).map(|id| (id, Vec::new())).collect();
            for group in 0..group_count {
                let name = format!("g{group}");
                let top = 2 + random.below(total - 1);
                let whole = random.below(3) > 0 && round % 3 != 0;
                for id in 2..=total {
                    let under =
                        id == top || groups_of[&parents[id as usize - 2]].contains(&name) && whole;
                    if under || random.below(if whole { 25 } else { 3 }) == 0 {
                        groups_of[&id].push(name.clone());
                    }
                }
            }
            let groups: Vec<GroupDef> = (0..group_count)
                .map(|group| GroupDef {
                    id: format!("g{group}"),
                    label: format!("g{group}"),
                    color: None,
                    boundary: random.below(6) > 0,
                    defined: true,
                    icon: None,
                    direction: None,
                })
                .collect();
            let mut relations: Vec<LayoutInputRelation> = Vec::new();
            // 合流が多いほど、前の付け替えのあとの枠の表を何度も使う
            for written in 0..1 + random.below(if round % 2 == 0 { 5 } else { 16 }) {
                let target = 2 + random.below(total - 1);
                let kind = match random.below(5) {
                    0 => RelationKind::Depends,
                    1 => RelationKind::Chain,
                    _ => RelationKind::Join,
                };
                for _ in 0..if kind == RelationKind::Join { 2 } else { 1 } {
                    let source = 2 + random.below(total - 1);
                    if source != target {
                        relations.push(LayoutInputRelation {
                            kind,
                            source,
                            target,
                            origin: written.to_string(),
                        });
                    }
                }
            }
            // ときどき、Markdown の親が図にいない 2 つのノードから見出しへ合流させる。見出しは配下ごと、図にいない親へ移る。
            // 見出しの配下どうしの合流も足す (配下の外からの合流では、行き先は見出しと一緒に動くので調べない)
            let heading = (0..4)
                .map(|_| parents[random.below(total - 1) as usize])
                .find(|&parent| parent != 1);
            let orphans: Vec<u32> = if let Some(heading) = heading.filter(|_| round % 3 == 0) {
                let mut under = vec![heading];
                for id in heading + 1..=total {
                    if under.contains(&parents[id as usize - 2]) {
                        under.push(id);
                    }
                }
                let mut join = |target: u32, sources: [u32; 2]| {
                    let origin = format!("見出し {}", relations.len());
                    let joined = sources.map(|source| LayoutInputRelation {
                        kind: RelationKind::Join,
                        source,
                        target,
                        origin: origin.clone(),
                    });
                    relations.extend(joined);
                };
                let outside: Vec<u32> = (2..=total).filter(|id| !under.contains(id)).collect();
                let orphans = match outside.len() as u32 {
                    0 => [total, total],
                    count => [1, 7].map(|step| outside[(round / step % count) as usize]),
                };
                join(heading, orphans);
                let count = under.len() as u32;
                for step in 1..3 {
                    let [target, a, b] = [1, 5, 11]
                        .map(|prime| under[((round / 3 * prime + step * 7) % count) as usize]);
                    if target != heading {
                        join(target, [a, b]);
                    }
                }
                orphans.to_vec()
            } else {
                Vec::new()
            };
            let input = LayoutInput {
                name: String::new(),
                nodes: (1..=total)
                    .map(|id| LayoutInputNode {
                        id,
                        label: String::new(),
                        width: 40.0,
                        height: 20.0,
                        groups: groups_of[&id].clone(),
                    })
                    .collect(),
                tree_edges: (2..)
                    .zip(&parents)
                    .map(|(target, &source)| LayoutInputEdge { source, target })
                    .collect(),
                relations,
                suppress_root_line: Vec::new(),
                folded: Vec::new(),
            };
            let mut graph = project(&input).expect("射影できる");
            // ときどき、ルートから届かないノードのある壊れた図にする
            if round % 8 == 0 {
                let (id, parent) = (2 + random.below(total - 1), 2 + random.below(total - 1));
                graph.layout_parent.insert(id, parent);
                broken += 1;
            }
            for node in graph.nodes.iter_mut().skip(1) {
                let is_orphan = orphans.contains(&node.id);
                if is_orphan || (round % 6 == 0 && random.below(3) == 0) {
                    node.tree_parent = Some(total + 9);
                }
            }
            let aggregates = join_aggregates(&input, &graph);
            lost += aggregates
                .iter()
                .filter(|aggregate| aggregate.common_parent > total)
                .count();
            let mut expected = graph.clone();
            let kept = placed_by_the_whole_graph(
                &mut expected,
                &aggregates,
                &groups,
                &groups_of,
                &mut slow,
            );
            let before = graph.layout_parent.clone();
            assert_eq!(
                place_aggregate_targets(&mut graph, &aggregates, &groups, &groups_of),
                kept,
                "{input:?}"
            );
            assert_eq!(graph.layout_parent, expected.layout_parent, "{input:?}");
            stayed += kept.len();
            moved += before
                .iter()
                .filter(|(id, parent)| graph.layout_parent[*id] != **parent)
                .count();
        }
        assert!(
            slow > 1_500 && stayed > 800 && moved > 4_000 && broken > 3_000 && lost > 300,
            "{slow} と {stayed} と {moved} と {broken} と {lost}"
        );
    }
}
