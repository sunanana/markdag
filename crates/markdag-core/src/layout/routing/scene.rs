// 道筋の計算の入力。並べ終えたノードと枠の矩形と、向きの範囲だけを持ち、どう並べたかは持たない。
// 並べ方が違っても、差し替えた配置でも、同じ計算を通すための形。
use std::borrow::Cow;
use std::collections::HashMap;

use indexmap::IndexMap;

use super::{ExtraLine, FrameEntry, Measured, RoutingInput};
use crate::layout::aggregate::JoinAggregate;
use crate::layout::frames::{Frame, FrameBlocks};
use crate::layout::layout::{LayoutOptions, PlacedNode};
use crate::layout::project::VisibleGraph;
use crate::layout::ranges::{DirectionRange, RangeTree};
use crate::types::{Direction, GroupDef, Rect};

/// 並べた結果のうち、向きの範囲があってもなくても同じ形のもの
pub struct Arranged<'a> {
    pub graph: &'a VisibleGraph,
    /// 配置上の親ごとの子の並び
    pub children_of: &'a IndexMap<u32, Vec<u32>>,
    pub nodes: &'a IndexMap<u32, PlacedNode>,
    /// 描く枠のあとに、範囲にした見えない枠
    pub frames: &'a [Frame],
    /// 枠の矩形 (frames の添字ごと)
    pub outlines: &'a [Option<Rect>],
    pub blocks: Option<&'a FrameBlocks>,
    /// 書いたとおりのグループ
    pub groups: &'a [GroupDef],
    pub frame_entries: &'a [FrameEntry],
    pub options: &'a LayoutOptions,
    pub routing: &'a RoutingInput,
}

pub struct Scene<'a> {
    pub graph: &'a VisibleGraph,
    pub children_of: &'a IndexMap<u32, Vec<u32>>,
    pub nodes: &'a IndexMap<u32, PlacedNode>,
    pub frames: &'a [Frame],
    pub outlines: &'a [Option<Rect>],
    pub blocks: Option<&'a FrameBlocks>,
    /// frames の添字 → groups の並びの番号
    pub group_of_frame: Vec<usize>,
    pub frame_entries: &'a [FrameEntry],
    pub ranges: Cow<'a, RangeTree>,
    pub aggregates: &'a [JoinAggregate],
    pub options: &'a LayoutOptions,
    pub measured: &'a Measured,
    pub extra_lines: &'a [ExtraLine],
    pub hidden_root: Option<u32>,
}

impl<'a> Scene<'a> {
    /// 全部が左から右の図。向きの範囲は図全体の 1 つで、集約はない
    pub fn undirected(arranged: Arranged<'a>) -> Self {
        let whole = RangeTree {
            ranges: vec![DirectionRange {
                frame: None,
                direction: Direction::Lr,
                parent: None,
            }],
            range_of: IndexMap::new(),
        };
        Scene::over(arranged, Cow::Owned(whole), &[])
    }

    /// 向きの範囲か集約のある図
    pub fn directed(
        arranged: Arranged<'a>,
        ranges: &'a RangeTree,
        aggregates: &'a [JoinAggregate],
    ) -> Self {
        Scene::over(arranged, Cow::Borrowed(ranges), aggregates)
    }

    fn over(
        arranged: Arranged<'a>,
        ranges: Cow<'a, RangeTree>,
        aggregates: &'a [JoinAggregate],
    ) -> Self {
        // 同じ id のグループが 2 つあれば、先に書いたほう
        let mut group_at: HashMap<&str, usize> = HashMap::new();
        for (index, group) in arranged.groups.iter().enumerate() {
            group_at.entry(group.id.as_str()).or_insert(index);
        }
        let group_of_frame = arranged
            .frames
            .iter()
            .map(|frame| {
                let found = group_at.get(frame.group.id.as_str());
                found.copied().unwrap_or(arranged.groups.len())
            })
            .collect();
        Scene {
            graph: arranged.graph,
            children_of: arranged.children_of,
            nodes: arranged.nodes,
            frames: arranged.frames,
            outlines: arranged.outlines,
            blocks: arranged.blocks,
            group_of_frame,
            frame_entries: arranged.frame_entries,
            ranges,
            aggregates,
            options: arranged.options,
            measured: &arranged.routing.measured,
            extra_lines: &arranged.routing.extra_lines,
            hidden_root: arranged.routing.hidden_root,
        }
    }

    /// 並べてあるノードの矩形
    pub(super) fn rect_of(&self, id: u32) -> Option<&'a Rect> {
        self.nodes.get(&id).map(|placed| &placed.rect)
    }
}
