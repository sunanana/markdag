// 並べるときに、隣との間をふつうより広く空けておく所。
// 外から横に入る矢印は、上から下の範囲で横に並ぶ隣のノードとのすき間へ下りて (上って) から入る。ふつうの兄弟の間隔では、
// 三角も、隣のノードからの空きも入らないので、その矢印が通るすき間だけを広げる。どちらの側から入るかは場所で決まるので、
// 1 度並べた結果から求める。並ぶ兄弟が左から右の枠のときは、その枠の端にいるノードへ入る矢印のために、枠の横を空ける。
// 描かない枠は余白を持たず、外との間が兄弟と同じ狭さになる。そこから出る矢印が曲がれない所も、同じように広げる。

use super::numbers::{ARROW_RUNS, GAP_DROP, NODE_ABOVE, NODE_SIDE};
use super::ports::{Ports, has_arrow, is_drawn};
use super::quick_map::QuickMap;
use super::scene::Scene;
use super::sides::{Sides, sides_of};
use crate::layout::placement::Slot;
use crate::layout::project::{VisibleEdge, VisibleGraph};
use crate::layout::range_tables::RangeTables;
use crate::layout::ranges::RangeTree;
use crate::types::Direction;

// 三角の手前のまっすぐと、隣のノードからの空きに、線を動かせる幅を 1 だけ足したもの。出口からのまっすぐは、三角の手前より短い
const ENTRY_ROOM: f64 = ARROW_RUNS[1] + NODE_SIDE + 1.0;
// 横に並ぶ兄弟の間を下りた線が、次の行の上で曲がれる幅に、線を動かせる幅を 1 だけ足したもの
const ROW_ROOM: f64 = GAP_DROP + NODE_ABOVE + 1.0;

/// すき間を空けておくノードと枠と、空ける幅
#[derive(Debug, Default)]
pub struct EntryRooms {
    // 並びの手前 (左か上) を空けるものと、先 (右か下) を空けるもの
    before: QuickMap<Slot, f64>,
    after: QuickMap<Slot, f64>,
}

impl EntryRooms {
    /// 並べた結果で、すき間に三角の入らない矢印の行き先と、出た先で曲がれない矢印の始点
    pub fn new(scene: &Scene) -> Self {
        let ports = Ports::new(scene);
        let mut rooms = EntryRooms::default();
        for edge in &scene.graph.edges {
            if !has_arrow(edge.kind) || !is_drawn(scene, edge) {
                continue;
            }
            let direction = ports.direction_in(ports.range_between(edge.source, edge.target));
            let Some(sides) = sides_of(&ports, [edge.source, edge.target], direction) else {
                continue;
            };
            if direction == Direction::Lr {
                rooms.add_entry(&ports, edge, &sides);
            }
            rooms.add_exit(&ports, edge.source, &sides);
        }
        rooms
    }

    fn add_entry(&mut self, ports: &Ports, edge: &VisibleEdge, sides: &Sides) {
        let is_across = ports.direction_at(edge.target) == Direction::Lr;
        let slot = if is_across {
            box_beside(ports.scene, edge.target)
        } else {
            Some(Slot::Node(edge.target))
        };
        let side = if is_across {
            sides.to.shut_side(ports, edge.target)
        } else {
            sides.to.squeezed_side()
        };
        if let Some((slot, side)) = slot.zip(side) {
            self.widen(slot, side, ENTRY_ROOM);
        }
    }

    fn add_exit(&mut self, ports: &Ports, source: u32, sides: &Sides) {
        let shut = sides.from.shut_exit(ports, source);
        let shut = shut.map(|(side, neighbor)| (side, neighbor, ENTRY_ROOM));
        let below = || Some((1.0, sides.from.row_below(ports, source)?, ROW_ROOM));
        let Some((side, neighbor, room)) = shut.or_else(below) else {
            return;
        };
        let range = ports.range_between(source, neighbor);
        if let Some(slot) = slot_in(ports.scene, range, source) {
            self.widen(slot, side, room);
        }
    }

    fn widen(&mut self, slot: Slot, side: f64, room: f64) {
        let rooms = if side > 0.0 {
            &mut self.after
        } else {
            &mut self.before
        };
        let kept = rooms.entry(slot).or_insert(room);
        *kept = kept.max(room);
    }

    /// 隣り合う 2 つの間隔。first は並びの手前で、base はふつうの間隔
    pub fn between(&self, first: Slot, second: Slot, base: f64) -> f64 {
        let rooms = [self.after.get(&first), self.before.get(&second)];
        rooms.into_iter().flatten().copied().fold(base, f64::max)
    }
}

// 範囲 outer にじかに並ぶもののうち、ノード id か、id のいる枠
fn slot_in(scene: &Scene, outer: usize, id: u32) -> Option<Slot> {
    let mut at = scene.ranges.innermost_of(id);
    if at == outer {
        return Some(Slot::Node(id));
    }
    loop {
        let range = scene.ranges.ranges.get(at)?;
        if range.parent? == outer {
            return box_of(scene, range.frame?);
        }
        at = range.parent?;
    }
}

fn box_of(scene: &Scene, frame: usize) -> Option<Slot> {
    let mut blocks = scene.blocks?.blocks.iter();
    blocks
        .position(|block| block.frame == frame)
        .map(Slot::Block)
}

// 上から下の範囲に並ぶ、ノード id のいる枠
fn box_beside(scene: &Scene, id: u32) -> Option<Slot> {
    let mut range = scene.ranges.ranges.get(scene.ranges.innermost_of(id))?;
    loop {
        let outer = scene.ranges.ranges.get(range.parent?)?;
        if outer.direction == Direction::Tb {
            return box_of(scene, range.frame?);
        }
        range = outer;
    }
}

/// 空ける所のありうる矢印があるか。端のノードが、両端を含む範囲と向きの違う枠の中にいる。なければ、求めるために並べなくてよい
pub fn has_mixed_arrows(graph: &VisibleGraph, ranges: &RangeTree) -> bool {
    let tables = RangeTables::new(ranges);
    let direction = |range: usize| ranges.ranges[range].direction;
    let is_mixed_within = |range: usize, outer: usize| {
        let parent = |range: &usize| ranges.ranges[*range].parent;
        let mut around = std::iter::successors(Some(range), parent);
        around
            .by_ref()
            .take_while(|&range| range != outer)
            .any(|range| direction(range) != direction(outer))
    };
    graph.edges.iter().any(|edge| {
        let ends = [edge.source, edge.target].map(|id| ranges.innermost_of(id));
        let common = tables.common(ends[0], ends[1]);
        has_arrow(edge.kind) && ends.iter().any(|&end| is_mixed_within(end, common))
    })
}
