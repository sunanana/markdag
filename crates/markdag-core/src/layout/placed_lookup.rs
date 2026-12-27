// 配置を終えたノードと枠を、場所と向きの範囲で引く表。線 1 本を決めるたびに全部のノードと枠を見ないために、配置ごとに 1 回作る。
// どの表も、要る線が初めて出たときに作る。引いた結果は、配置の結果のノード (枠は枠) の並びの順
use std::cell::OnceCell;
use std::collections::HashMap;

use crate::layout::frames::LABEL_HEIGHT;
use crate::layout::range_tables::RangeTables;
use crate::layout::ranges::{EdgeInput, along_axis};
use crate::layout::rect_index::{Extent, RectIndex};
use crate::types::Rect;

pub(super) struct PlacedLookup<'a> {
    pub input: &'a EdgeInput<'a>,
    pub ranges: RangeTables<'a>,
    nodes: OnceCell<RectIndex>,
    // 描く枠の outline と、その索引
    outlines: OnceCell<(Vec<Rect>, RectIndex)>,
    // 範囲ごとの、その範囲と内側の範囲にいるノード
    inside: OnceCell<Vec<Vec<u32>>>,
    // ノード → 配置上の親の子の並びでの位置。同じノードが 2 度並ぶ (同じ id のノードが 2 つある) ときは None
    places: OnceCell<Option<HashMap<u32, usize>>>,
    // (枠, 兄弟の方向の軸) → 同じ枠の同じ側に並ぶ集約点の、深さの方向のいちばん奥
    deepest: OnceCell<HashMap<(Option<usize>, usize), f64>>,
}

// 兄弟がこの数までなら、索引を引かずに全部を調べる
const FEW_SIBLINGS: usize = 16;

impl<'a> PlacedLookup<'a> {
    pub fn new(input: &'a EdgeInput<'a>) -> Self {
        PlacedLookup {
            input,
            ranges: RangeTables::new(input.ranges),
            nodes: OnceCell::new(),
            outlines: OnceCell::new(),
            inside: OnceCell::new(),
            places: OnceCell::new(),
            deepest: OnceCell::new(),
        }
    }

    /// area にかかりうるノード。本当にかかるかは呼ぶ側が確かめる
    pub fn nodes_near(&self, area: &Extent) -> impl Iterator<Item = (u32, Rect)> {
        let nodes = &self.input.nodes;
        self.nodes
            .get_or_init(|| RectIndex::new(nodes.values().map(|node| Extent::of(&node.rect))))
            .matching(|extent| extent.meets(area))
            .into_iter()
            .filter_map(|index| nodes.get_index(index))
            .map(|(&id, node)| (id, node.rect))
    }

    /// 上の辺の上のラベルの行までの間で area にかかりうる、描く枠の outline。本当にかかるかは呼ぶ側が確かめる
    pub fn outlines_near(&self, area: &Extent) -> impl Iterator<Item = Rect> {
        let (outlines, index) = self.outlines.get_or_init(|| {
            let outlines: Vec<Rect> = self
                .input
                .frames
                .iter()
                .zip(self.input.outlines)
                .filter(|(frame, _)| frame.drawn())
                .filter_map(|(_, outline)| *outline)
                .collect();
            let index = RectIndex::new(outlines.iter().map(|outline| {
                let label = Rect {
                    y: outline.y - LABEL_HEIGHT,
                    height: 0.0,
                    ..*outline
                };
                Extent::of(outline).union(&Extent::of(&label))
            }));
            (outlines, index)
        });
        index
            .matching(|extent| extent.meets(area))
            .into_iter()
            .filter_map(|index| outlines.get(index).copied())
    }

    /// 範囲 range と、その内側の範囲にいるノード
    pub fn nodes_in(&self, range: usize) -> &[u32] {
        let ranges = self.input.ranges;
        let inside = self.inside.get_or_init(|| {
            let mut inside: Vec<Vec<u32>> = vec![Vec::new(); ranges.ranges.len()];
            for &id in self.input.nodes.keys() {
                for range in ranges.around(ranges.innermost_of(id)) {
                    inside[range].push(id);
                }
            }
            inside
        });
        &inside[range]
    }

    /// 同じ配置上の親を持つほかのノードのうち、area にかかりうるもの。本当にかかるかは呼ぶ側が確かめる。並びは決めない
    pub fn siblings_near(&self, id: u32, area: &Extent) -> Vec<Rect> {
        let parent_of = &self.input.graph.layout_parent;
        let siblings = parent_of
            .get(&id)
            .and_then(|parent| Some((parent, self.input.children_of.get(parent)?)));
        let Some((parent, siblings)) = siblings else {
            return Vec::new();
        };
        if siblings.len() > FEW_SIBLINGS {
            return self
                .nodes_near(area)
                .filter(|(other, _)| *other != id && parent_of.get(other) == Some(parent))
                .map(|(_, rect)| rect)
                .collect();
        }
        siblings
            .iter()
            .filter(|&&other| other != id)
            .filter_map(|other| Some(self.input.nodes.get(other)?.rect))
            .collect()
    }

    /// 枠 frame に置く集約点のうち、兄弟の方向の軸が axis のものの、深さの方向のいちばん奥
    pub fn deepest_point(&self, frame: Option<usize>, axis: usize) -> f64 {
        let deepest = self.deepest.get_or_init(|| {
            let mut deepest = HashMap::new();
            for (aggregate, point) in self.input.aggregates.iter().zip(self.input.points) {
                let range = &self.input.ranges.ranges[aggregate.point_range];
                let axis = along_axis(range.direction);
                let end = deepest
                    .entry((aggregate.frame, axis))
                    .or_insert(f64::NEG_INFINITY);
                *end = end.max(point[1 - axis]);
            }
            deepest
        });
        deepest
            .get(&(frame, axis))
            .copied()
            .unwrap_or(f64::NEG_INFINITY)
    }

    /// 同じ配置上の親を持つほかのノードのうち、範囲 range とその内側にいるもの。親の子の並びの順
    pub fn siblings_in(&self, id: u32, range: usize) -> Vec<(u32, Rect)> {
        let EdgeInput {
            graph,
            children_of,
            nodes,
            ranges,
            ..
        } = *self.input;
        let Some((&parent, siblings)) = graph
            .layout_parent
            .get(&id)
            .and_then(|parent| Some((parent, children_of.get(parent)?)))
        else {
            return Vec::new();
        };
        let inside = self.nodes_in(range);
        let places = || {
            let mut places = HashMap::new();
            let lists = children_of.values();
            for (place, &child) in lists.flat_map(|list| list.iter().enumerate()) {
                if places.insert(child, place).is_some() {
                    return None;
                }
            }
            Some(places)
        };
        // 兄弟から範囲にいるものを選ぶのと、範囲のノードから兄弟を選ぶのと、少ないほうを調べる。
        // 範囲のノードは 1 度ずつしか並ばないので、2 度並ぶ兄弟があるときは兄弟から選ぶ
        let mut found: Vec<u32> = if inside.len() < siblings.len()
            && let Some(places) = self.places.get_or_init(places)
        {
            let mut found: Vec<u32> = inside
                .iter()
                .copied()
                .filter(|other| graph.layout_parent.get(other) == Some(&parent))
                .collect();
            found.sort_by_key(|other| places.get(other));
            found
        } else {
            siblings
                .iter()
                .copied()
                .filter(|&other| self.ranges.holds(range, ranges.innermost_of(other)))
                .collect()
        };
        found.retain(|&other| other != id);
        found
            .into_iter()
            .filter_map(|other| Some((other, nodes.get(&other)?.rect)))
            .collect()
    }
}
