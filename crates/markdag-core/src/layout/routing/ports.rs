// 線がノードのどこから出て、どこへ入るか。向きは、線の両端を含むいちばん内側の範囲の向き。
// 左から右の線は横から、上から下の線は上下から出入りする。横からの高さは下線 (箱の下の端) か、題の 1 行目の真ん中になる。
use std::cell::OnceCell;

use super::nests::Nests;
use super::numbers::{
    ARROW_ABOVE, ARROW_RUNS, EXIT_RUN, EXIT_STEP, OPEN_ARROW_LIFT, OPEN_TREE_DROP, PORT_EDGE,
    PORT_SHIFT, TITLE_MIDDLE, TITLE_TOP,
};
use super::quick_map::{QuickMap, QuickSet};
use super::scene::Scene;
use super::sides::sides_of;
use super::space::Axis;
use crate::layout::project::{VisibleEdge, VisibleEdgeKind};
use crate::layout::range_tables::RangeTables;
use crate::layout::ranges::{FOLD_HANG, FOLD_RADIUS, bottom, fold_owners, right};
use crate::layout::rect_index::{Extent, RectIndex};
use crate::types::{Direction, Rect};

pub(super) struct Ports<'s> {
    pub scene: &'s Scene<'s>,
    pub nests: Nests<'s>,
    ranges: RangeTables<'s>,
    // 開閉の丸を持つノード
    folds: QuickSet<u32>,
    // ノードの矩形の索引と、配置上の親。向きの混ざる図でだけ使う
    index: OnceCell<RectIndex>,
    parents: OnceCell<QuickMap<u32, u32>>,
    // 範囲ごとの、ノードのある横の幅
    spans: OnceCell<QuickMap<usize, [f64; 2]>>,
    // ツリーの線が入るノードと、矢印が入るノード。線の向きごとに、入る辺が違う
    entered_by_tree: QuickSet<(u32, Direction)>,
    entered_by_arrow: QuickSet<(u32, Direction)>,
    // 後ろの列へ戻る矢印が、左の辺から出るノード
    left_backward: QuickSet<u32>,
    // 高さのわずかに違う子へまっすぐ進むために、出口をずらす幅。線の向きごと
    exit_shifts: QuickMap<(u32, Direction), f64>,
}

impl<'s> Ports<'s> {
    pub fn new(scene: &'s Scene<'s>) -> Self {
        let mut ports = Ports {
            scene,
            nests: Nests::new(scene),
            ranges: RangeTables::new(&scene.ranges),
            folds: fold_owners(scene.graph),
            index: OnceCell::new(),
            parents: OnceCell::new(),
            spans: OnceCell::new(),
            entered_by_tree: QuickSet::default(),
            entered_by_arrow: QuickSet::default(),
            left_backward: QuickSet::default(),
            exit_shifts: QuickMap::default(),
        };
        for edge in scene.graph.edges.iter() {
            if !is_drawn(scene, edge) {
                continue;
            }
            let VisibleEdge { source, target, .. } = *edge;
            let direction = ports.direction_in(ports.range_between(source, target));
            if !has_arrow(edge.kind) {
                let direction = ports.nests.direction_into(source, target, direction);
                ports.entered_by_tree.insert((target, direction));
            } else if sides_of(&ports, [source, target], direction)
                .is_some_and(|sides| sides.enters_ahead())
            {
                ports.entered_by_arrow.insert((target, direction));
            }
        }
        ports.exit_shifts = ports.shifts_to_children();
        // どちらの辺から出るかは、ツリーの線の入る辺で変わる
        let backward = scene.graph.edges.iter().filter(|edge| {
            let VisibleEdge { source, target, .. } = **edge;
            let direction = ports.direction_in(ports.range_between(source, target));
            is_drawn(scene, edge)
                && has_arrow(edge.kind)
                && sides_of(&ports, [source, target], direction)
                    .is_some_and(|sides| sides.leaves_backward())
        });
        ports.left_backward = backward.map(|edge| edge.source).collect();
        ports
    }

    // 開閉の丸を持つ親の出口を、差のいちばん小さい子の高さへずらす幅。差が大きければ、ずらさない
    fn shifts_to_children(&self) -> QuickMap<(u32, Direction), f64> {
        let mut shifts: QuickMap<(u32, Direction), f64> = QuickMap::default();
        for edge in self.scene.graph.edges.iter() {
            let VisibleEdge { source, target, .. } = *edge;
            if !is_drawn(self.scene, edge) || has_arrow(edge.kind) || !self.folds.contains(&source)
            {
                continue;
            }
            let direction = self.direction_in(self.range_between(source, target));
            let enters = self.nests.direction_into(source, target, direction);
            if enters != direction || self.direction_at(source) != direction {
                continue;
            }
            let exit = self.exit_of(source, direction);
            let Some((from, to)) = exit.zip(self.entry_of(target, direction, false)) else {
                continue;
            };
            let across = Axis::of(direction).other();
            let shift = across.get(to) - across.get(from);
            if shift.abs() <= EXIT_STEP {
                let least = shifts.entry((source, direction)).or_insert(shift);
                if shift.abs() < least.abs() {
                    *least = shift;
                }
            }
        }
        shifts
    }

    /// 両端を含むいちばん内側の範囲
    pub fn range_between(&self, source: u32, target: u32) -> usize {
        let tree = self.ranges.tree;
        self.ranges
            .common(tree.innermost_of(source), tree.innermost_of(target))
    }

    pub fn direction_in(&self, range: usize) -> Direction {
        let ranges = &self.ranges.tree.ranges;
        ranges
            .get(range)
            .map_or(Direction::Lr, |range| range.direction)
    }

    /// extent にかかる、id のほかのノード。描かない根は入らない
    pub fn nodes_near(&self, id: u32, extent: Extent) -> impl Iterator<Item = (u32, &'s Rect)> {
        let nodes = self.scene.nodes;
        let index = self.index.get_or_init(|| {
            let extents = nodes.values().map(|placed| Extent::of(&placed.rect));
            RectIndex::new(extents)
        });
        let found = index.matching(|other| other.meets(&extent)).into_iter();
        let found = found.filter_map(|at| nodes.get_index(at));
        found
            .map(|(&other, placed)| (other, &placed.rect))
            .filter(move |(other, _)| *other != id && self.scene.hidden_root != Some(*other))
    }

    /// ノードと同じ範囲のノードがある、横の幅
    pub fn span_around(&self, id: u32) -> Option<[f64; 2]> {
        let tree = self.ranges.tree;
        let spans = self.spans.get_or_init(|| {
            let mut spans = QuickMap::default();
            for (&other, placed) in self.scene.nodes {
                let [low, high] = [placed.rect.x, right(&placed.rect)];
                let span = spans.entry(tree.innermost_of(other)).or_insert([low, high]);
                *span = [span[0].min(low), span[1].max(high)];
            }
            spans
        });
        spans.get(&tree.innermost_of(id)).copied()
    }

    /// いちばん内側の範囲が同じか
    pub fn share_range(&self, one: u32, other: u32) -> bool {
        let tree = self.ranges.tree;
        tree.innermost_of(one) == tree.innermost_of(other)
    }

    /// 配置上の親が同じか
    pub fn are_siblings(&self, one: u32, other: u32) -> bool {
        let parents = self.parents();
        parents
            .get(&one)
            .is_some_and(|parent| parents.get(&other) == Some(parent))
    }

    /// 配置上の親が同じノードが、ほかにもいるか
    pub fn has_siblings(&self, id: u32) -> bool {
        let parent = self.parents().get(&id);
        let children = parent.and_then(|parent| self.scene.children_of.get(parent));
        children.is_some_and(|children| children.len() > 1)
    }

    fn parents(&self) -> &QuickMap<u32, u32> {
        self.parents.get_or_init(|| {
            let families = self.scene.children_of.iter();
            families
                .flat_map(|(&parent, children)| children.iter().map(move |&child| (child, parent)))
                .collect()
        })
    }

    /// 線が出る点
    pub fn exit_of(&self, id: u32, direction: Direction) -> Option<[f64; 2]> {
        let rect = self.scene.rect_of(id)?;
        let shift = self.exit_shifts.get(&(id, direction));
        let shift = shift.copied().unwrap_or(0.0);
        Some(match direction {
            Direction::Lr if self.shows_details(id) => {
                [right(rect), self.title_of(id, rect) + shift]
            }
            Direction::Lr => [right(rect), bottom(rect) + shift],
            Direction::Tb => match self.fold_of(id) {
                Some([x, y]) if self.direction_at(id) == Direction::Tb => {
                    [x + shift, y + FOLD_RADIUS]
                }
                _ => [middle(rect) + shift, bottom(rect)],
            },
        })
    }

    /// 線が入る点。arrow は三角の付く線か
    pub fn entry_of(&self, id: u32, direction: Direction, arrow: bool) -> Option<[f64; 2]> {
        let rect = self.scene.rect_of(id)?;
        Some(match direction {
            Direction::Lr => [rect.x, self.entry_height(id, rect, arrow)],
            Direction::Tb if arrow => [middle(rect), rect.y - ARROW_ABOVE],
            Direction::Tb if self.entered_by_arrow.contains(&(id, direction)) => {
                [middle(rect) - shift_of(rect), rect.y]
            }
            Direction::Tb => [middle(rect), rect.y],
        })
    }

    /// 上から下の戻る線が、下から入る点。下へ出る線とは、横へずらして離す
    pub fn entry_from_below(&self, id: u32) -> Option<[f64; 2]> {
        let rect = self.scene.rect_of(id)?;
        Some([middle(rect) + shift_of(rect), bottom(rect) + ARROW_ABOVE])
    }

    // 左から右の線が入る高さ。詳細を開いたノードには下線がないので、ツリーの線も題の高さに入る
    fn entry_height(&self, id: u32, rect: &Rect, arrow: bool) -> f64 {
        let title = self.title_of(id, rect);
        match (self.shows_details(id), arrow) {
            (false, false) => bottom(rect),
            (true, false) if self.entered_by_arrow.contains(&(id, Direction::Lr)) => {
                title + OPEN_TREE_DROP
            }
            (true, true) if self.entered_by_tree.contains(&(id, Direction::Lr)) => {
                title - OPEN_ARROW_LIFT
            }
            _ => title,
        }
    }

    /// ツリーの線が、どれかの辺から入るノードか
    pub fn is_entered_by_tree(&self, id: u32) -> bool {
        let mut directions = [Direction::Lr, Direction::Tb].into_iter();
        directions.any(|direction| self.entered_by_tree.contains(&(id, direction)))
    }

    /// ツリーの線が、左の辺から入るノードか
    pub fn is_entered_from_left(&self, id: u32) -> bool {
        self.entered_by_tree.contains(&(id, Direction::Lr))
    }

    /// 後ろの列へ戻る矢印が、左の辺から出るノードか
    pub fn is_left_backward(&self, id: u32) -> bool {
        self.left_backward.contains(&id)
    }

    /// 開閉の丸の中心。丸のないノードは None
    pub fn fold_of(&self, id: u32) -> Option<[f64; 2]> {
        let rect = self
            .folds
            .contains(&id)
            .then(|| self.scene.rect_of(id))
            .flatten()?;
        Some(match self.direction_at(id) {
            Direction::Lr if self.shows_details(id) => [right(rect), self.title_of(id, rect)],
            Direction::Lr => [right(rect), bottom(rect)],
            Direction::Tb => [middle(rect), bottom(rect) + FOLD_RADIUS * FOLD_HANG],
        })
    }

    // 横から出入りする線を題の高さでつなぐノードか: 左から右の範囲で詳細を開いたノードと、下線のない箱
    pub fn shows_details(&self, id: u32) -> bool {
        let title = self.scene.measured.titles.get(&id);
        title.is_some_and(|title| {
            title.boxed || title.open && self.direction_at(id) == Direction::Lr
        })
    }

    /// ノードのいる範囲の向き
    pub fn direction_at(&self, id: u32) -> Direction {
        self.direction_in(self.ranges.tree.innermost_of(id))
    }

    /// 題の 1 行目の真ん中の高さ
    pub fn title_height(&self, id: u32) -> Option<f64> {
        Some(self.title_of(id, self.scene.rect_of(id)?))
    }

    // 題の 1 行目の真ん中の高さ。箱の中に収める
    fn title_of(&self, id: u32, rect: &Rect) -> f64 {
        let titles = &self.scene.measured.titles;
        let down = titles.get(&id).map_or(TITLE_MIDDLE, |title| title.middle);
        (rect.y + down).max(rect.y + TITLE_TOP).min(bottom(rect))
    }
}

/// 三角の付く種類の線か
pub(super) fn has_arrow(kind: VisibleEdgeKind) -> bool {
    kind != VisibleEdgeKind::Tree
}

/// 描く線か。並べていないノード、同じノードどうし、描かない根から出る線は描かない
pub(super) fn is_drawn(scene: &Scene, edge: &VisibleEdge) -> bool {
    edge.source != edge.target
        && scene.hidden_root != Some(edge.source)
        && scene.nodes.contains_key(&edge.source)
        && scene.nodes.contains_key(&edge.target)
}

/// 出口から行き先の端まで、逆へ戻らずに曲がれる幅がない矢印か
pub(super) fn turns_back(from: [f64; 2], to: [f64; 2], direction: Direction) -> bool {
    let axis = Axis::of(direction);
    let [_, least] = ARROW_RUNS;
    axis.get(to) - least < axis.get(from) + EXIT_RUN
}

// 上から下の図で、同じ辺から 2 本が出入りするときに、真ん中から横へずらす幅。狭いノードでは、端から少し残す
fn shift_of(rect: &Rect) -> f64 {
    (rect.width / 2.0 - PORT_EDGE).clamp(0.0, PORT_SHIFT)
}

fn middle(rect: &Rect) -> f64 {
    rect.x + rect.width / 2.0
}
