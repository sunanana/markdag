// 向きの範囲の木 (向きつきの経路だけ)。
// 範囲は図全体 (0 番) と、箱にした枠 (frame_blocks の blocks) ごとに 1 つ。loose の枠は範囲にしない。
// direction を書いた枠のないグループの見えない枠は、箱にでき、外の範囲と違う向きのときだけ範囲にする。
// 向きはグループの direction、書かなければ親の範囲の向きを継ぐ。図全体は書かなければ LR。
// 範囲は frames の順 (外の枠ほど level が大きく前に来る) に並べるので、親の範囲は必ず子より前にあり、
// あるノードの集合を包む範囲は親子の鎖になって、そのうち添字の最も大きいものがいちばん内側になる。
// 範囲ごとの配置 (layout_ranges) も置く。範囲を内側から解き、箱の中身を箱の座標で持ってから外の範囲の頂点として置く。
// 箱の outline の式 (directed_outline) は、配置の箱の大きさと配置後の枠の両方で使う。
use std::cell::{OnceCell, RefCell};
use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::Hash;
use std::rc::Rc;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

use crate::layout::aggregate::{JoinAggregate, PlacedAggregate};
use crate::layout::anchored::{AnchoredPlaced, AnchoredSize, AnchoredTree};
use crate::layout::frames::{
    Frame, FrameBlocks, FrameSpacing, LABEL_HEIGHT, frame_outline, frame_padding, frame_spacing,
};
use crate::layout::headings::{Course, Headings, UnderHeading, curve_touches};
use crate::layout::layout::{
    End, FlextreeParams, LayoutOptions, LayoutResult, PlacedEdge, PlacedNode, SpacingCall,
    bounds_of, edge_node, node_body, placed_edges, sibling_spacing, visible_node_getter,
};
use crate::layout::layout_tree::LargestAbove;
use crate::layout::member_sets::Holders;
use crate::layout::placed_lookup::PlacedLookup;
use crate::layout::placement::{PlacementTree, Slot};
use crate::layout::project::{VisibleEdgeKind, VisibleGraph, VisibleNode};
use crate::layout::range_tables::RangeTables;
use crate::layout::rect_index::{Extent, RectIndex};
use crate::model::cycle_check::AcyclicEdges;
use crate::types::{Direction, LayoutError, Rect};

#[derive(Debug, Clone, PartialEq)]
pub struct DirectionRange {
    /// frames の添字。図全体 (0 番) は None
    pub frame: Option<usize>,
    pub direction: Direction,
    /// 親の範囲の添字。図全体は None
    pub parent: Option<usize>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RangeTree {
    /// 0 番が図全体。ほかは外の範囲が先
    pub ranges: Vec<DirectionRange>,
    /// 見えているノード (ルートも) ごとの、いちばん内側の範囲
    pub range_of: IndexMap<u32, usize>,
}

impl RangeTree {
    // 範囲 range と、それを含む範囲 (内側から順)
    pub(super) fn around(&self, range: usize) -> impl Iterator<Item = usize> + '_ {
        std::iter::successors(Some(range), |&at| {
            self.ranges.get(at).and_then(|range| range.parent)
        })
    }

    /// ids を全部メンバーに含むいちばん内側の範囲。なければ 0 番 (図全体)
    pub fn innermost_containing(&self, frames: &[Frame], ids: &[u32]) -> usize {
        self.ranges
            .iter()
            .enumerate()
            .skip(1)
            .rev()
            .find(|(_, range)| {
                range
                    .frame
                    .is_some_and(|frame| ids.iter().all(|id| frames[frame].members.contains(id)))
            })
            .map_or(0, |(index, _)| index)
    }

    /// 2 つの範囲を含むいちばん内側の範囲 (親をたどった共通の範囲)
    pub fn common(&self, a: usize, b: usize) -> usize {
        let around: Vec<usize> = self.around(a).collect();
        self.around(b)
            .find(|range| around.contains(range))
            .unwrap_or(0)
    }

    /// 範囲 range の枠の outline が包む、内側の箱の枠 (frames の添字)。範囲の枠が見えない枠ならすぐ内側の範囲の枠を、
    /// 描く枠なら見えない範囲を飛ばしてその中の描く枠を返す (描く枠の入れ子の広げは描く枠だけで数える)
    pub fn nested_frames(&self, frames: &[Frame], range: usize) -> Vec<usize> {
        nested_frames_of(self, frames, range, |at| {
            let ranges = self.ranges.iter().enumerate();
            ranges
                .filter(move |(_, child)| child.parent == Some(at))
                .map(|(index, _)| index)
        })
    }

    /// ノードのいちばん内側の範囲。range_of にないノードは 0 番 (図全体)
    pub fn innermost_of(&self, id: u32) -> usize {
        self.range_of.get(&id).copied().unwrap_or(0)
    }

    /// ノードのいちばん内側の範囲の向き
    pub fn direction_of(&self, id: u32) -> Direction {
        self.ranges[self.innermost_of(id)].direction
    }

    /// 枠 (frames の添字) から作った範囲。範囲にしなかった枠は None
    pub fn range_of_frame(&self, frame: usize) -> Option<usize> {
        self.ranges
            .iter()
            .position(|range| range.frame == Some(frame))
    }
}

// RangeTree::nested_frames の本体。inner_of は範囲のすぐ内側の範囲 (昇順) を引く
pub(super) fn nested_frames_of<I: Iterator<Item = usize>>(
    tree: &RangeTree,
    frames: &[Frame],
    range: usize,
    inner_of: impl Fn(usize) -> I,
) -> Vec<usize> {
    let children = |at: usize| {
        inner_of(at).filter_map(|index| tree.ranges[index].frame.map(|frame| (index, frame)))
    };
    let hidden_box = tree
        .ranges
        .get(range)
        .and_then(|own| own.frame)
        .is_some_and(|frame| !frames[frame].drawn());
    if hidden_box {
        return children(range).map(|(_, frame)| frame).collect();
    }
    let mut found = Vec::new();
    let mut queue: VecDeque<usize> = VecDeque::from([range]);
    while let Some(at) = queue.pop_front() {
        for (index, frame) in children(at) {
            if frames[frame].drawn() {
                found.push(frame);
            } else {
                queue.push_back(index);
            }
        }
    }
    found
}

/// 範囲の木を作る。direction は図全体の値 (None なら LR)
pub fn direction_ranges(
    graph: &VisibleGraph,
    frames: &[Frame],
    blocks: &FrameBlocks,
    direction: Option<Direction>,
) -> RangeTree {
    // 範囲は外側から作る (frames の順は外側が先)。ただしメンバーも level も同じ枠 (同じ id のグループが 2 つあるときに
    // できる。contains がどちらも外側にしない) は、placement_tree と同じく blocks の順で後の箱を外側にする
    // (blocks は内側から並ぶ)。そうしないと、範囲の親子と配置の木の入れ子が逆になる
    let block_position: HashMap<usize, usize> = blocks
        .blocks
        .iter()
        .enumerate()
        .map(|(position, block)| (block.frame, position))
        .collect();
    let mut boxed: Vec<usize> = blocks
        .blocks
        .iter()
        .map(|block| block.frame)
        .filter(|&frame| frames[frame].drawn())
        .collect();
    boxed.sort_unstable();
    let mut first_twin: HashMap<(u32, &[u32]), usize> = HashMap::new();
    for &frame in &boxed {
        first_twin
            .entry((frames[frame].level, frames[frame].members.as_slice()))
            .or_insert(frame);
    }
    boxed.sort_unstable_by_key(|&frame| {
        (
            first_twin[&(frames[frame].level, frames[frame].members.as_slice())],
            std::cmp::Reverse(block_position[&frame]),
        )
    });
    // 箱にした見えない枠を、メンバーを真に含む最初の枠の前に差し込む。メンバーの多い順に差し込むので、
    // 外の枠 (描く枠も見えない枠も) は必ず前に、メンバーが同じ描く枠よりは後 (内側) に来る
    let mut hidden: Vec<usize> = blocks
        .blocks
        .iter()
        .map(|block| block.frame)
        .filter(|&frame| !frames[frame].drawn())
        .collect();
    hidden.sort_by_key(|&frame| (std::cmp::Reverse(frames[frame].members.len()), frame));
    // 見えない枠の中に入る枠は、最初のメンバーも見えない枠の中にいる。メンバーのない枠 (None) は、どの枠の中にも入る
    let mut starting_at: HashMap<Option<u32>, Vec<usize>> = HashMap::new();
    for (position, &frame) in boxed.iter().enumerate() {
        let first = frames[frame].members.first().copied();
        starting_at.entry(first).or_default().push(position);
    }
    let place_before = |own: &[u32]| -> usize {
        let mut positions: Vec<usize> = own
            .iter()
            .copied()
            .map(Some)
            .chain([None])
            .filter_map(|first| starting_at.get(&first))
            .flatten()
            .copied()
            .collect();
        positions.sort_unstable();
        let members: HashSet<u32> = if positions.is_empty() {
            HashSet::new()
        } else {
            own.iter().copied().collect()
        };
        positions
            .into_iter()
            .find(|&position| {
                let inner = &frames[boxed[position]].members;
                inner.len() < own.len() && inner.iter().all(|id| members.contains(id))
            })
            .unwrap_or(boxed.len())
    };
    // 差し込む位置はメンバーだけで決まるので、メンバーが同じ枠は 1 回だけ調べる
    let mut place_of: HashMap<&[u32], usize> = HashMap::new();
    // 描く枠の位置 → その前に差し込む見えない枠 (どの描く枠も含まないものは末尾)
    let mut inserted: Vec<Vec<usize>> = vec![Vec::new(); boxed.len() + 1];
    for frame in hidden {
        let own = frames[frame].members.as_slice();
        let at = *place_of.entry(own).or_insert_with(|| place_before(own));
        inserted[at].push(frame);
    }
    let ordered = inserted
        .into_iter()
        .enumerate()
        .flat_map(|(at, hidden)| hidden.into_iter().chain(boxed.get(at).copied()));
    let mut ranges = vec![DirectionRange {
        frame: None,
        direction: direction.unwrap_or(Direction::Lr),
        parent: None,
    }];
    // メンバーから、いままでに作った範囲を引く表
    let mut holders = Holders::default();
    for frame in ordered {
        // 自分より前 (外か無関係) の範囲のうち、メンバーを全部包む最後のもの。箱の集合は入れ子か交わらないので、それが親
        let members = &frames[frame].members;
        let parent = holders.holding_all(members).next().unwrap_or(0);
        let outer = ranges[parent].direction;
        // 親を含まずに兄弟だけを囲む箱 (根が 2 つ以上) も、書いた direction で並べる
        let direction = frames[frame].group.direction.unwrap_or(outer);
        // 見えない枠は外の範囲と違う向きのときだけ範囲にする
        if !frames[frame].drawn() && direction == outer {
            continue;
        }
        holders.add(ranges.len(), members);
        ranges.push(DirectionRange {
            frame: Some(frame),
            direction,
            parent: Some(parent),
        });
    }
    let range_of = graph
        .nodes
        .iter()
        .map(|node| (node.id, holders.of(node.id).last().copied().unwrap_or(0)))
        .collect();
    RangeTree { ranges, range_of }
}

// ---- 範囲ごとの配置 ----

/// 枠を広げた量。right と bottom は集約点の場所、top と left は親を含まない箱へ入る線の帯。
/// 足さない側は 0 で、JSON では 0 の側の欄を省く
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct FrameRoom {
    #[serde(
        default,
        skip_serializing_if = "is_zero",
        with = "crate::model::util::js_f64"
    )]
    pub right: f64,
    #[serde(
        default,
        skip_serializing_if = "is_zero",
        with = "crate::model::util::js_f64"
    )]
    pub bottom: f64,
    /// 帯の幅。上から下の箱は上の辺を、左から右の箱は左の辺を、メンバーの矩形の端からこの幅まで広げる
    #[serde(
        default,
        skip_serializing_if = "is_zero",
        with = "crate::model::util::js_f64"
    )]
    pub top: f64,
    #[serde(
        default,
        skip_serializing_if = "is_zero",
        with = "crate::model::util::js_f64"
    )]
    pub left: f64,
}

fn is_zero(value: &f64) -> bool {
    *value == 0.0
}

/// 範囲ごとの配置の結果。境界には出さない
#[derive(Debug, Clone, PartialEq)]
pub struct RangeLayout {
    /// 向きつきの配置。nodes は配置上の親子を根から幅優先にたどった順。
    /// edges の端は向きに依らない式 (下線の右端と左端) で、向きつきの端は directed_edges が枠の outline を決めたあとで作る
    pub result: LayoutResult,
    /// frames の添字ごと。集約点を置く枠と、親を含まない箱へ入る線を並べる帯を広げた枠だけ Some
    pub rooms: Vec<Option<FrameRoom>>,
    /// 集約の組の添字ごとの集約点
    pub aggregate_points: Vec<[f64; 2]>,
    /// 深さの制約のうち、閉路になるので捨てた数 (後戻りの元の親からの制約と relations の制約)
    pub dropped: usize,
}

/// layout_ranges の入力 (directed_structure の結果と、それで組んだ配置の木)
pub struct RangeInput<'a> {
    pub graph: &'a VisibleGraph,
    pub options: &'a LayoutOptions,
    pub children_of: &'a IndexMap<u32, Vec<u32>>,
    pub frames: &'a [Frame],
    pub blocks: &'a FrameBlocks,
    pub placement: &'a PlacementTree,
    pub ranges: &'a RangeTree,
    pub aggregates: &'a [JoinAggregate],
}

/// 範囲の深さの方向の間隔 (LR は spacingHorizontal、TB はその半分)
pub fn spacing_depth(direction: Direction, options: &LayoutOptions) -> f64 {
    match direction {
        Direction::Lr => options.spacing_horizontal,
        Direction::Tb => options.spacing_horizontal / 2.0,
    }
}

// 入れ子の 1 段ごとの余白の差 (frames の NEST_STEP と同じ値)
fn nest_step() -> f64 {
    frame_padding(1).side - frame_padding(0).side
}

pub(super) fn right(rect: &Rect) -> f64 {
    rect.x + rect.width
}

pub(super) fn bottom(rect: &Rect) -> f64 {
    rect.y + rect.height
}

// 矩形の並びの 4 辺。並びが空なら左と上は無限大、右と下は負の無限大
fn left_of(rects: &[Rect]) -> f64 {
    rects
        .iter()
        .map(|rect| rect.x)
        .fold(f64::INFINITY, f64::min)
}

fn top_of(rects: &[Rect]) -> f64 {
    rects
        .iter()
        .map(|rect| rect.y)
        .fold(f64::INFINITY, f64::min)
}

fn right_of(rects: &[Rect]) -> f64 {
    rects.iter().map(right).fold(f64::NEG_INFINITY, f64::max)
}

fn bottom_of(rects: &[Rect]) -> f64 {
    rects.iter().map(bottom).fold(f64::NEG_INFINITY, f64::max)
}

// 枠のメンバーの矩形。矩形のないメンバーは飛ばす
fn member_rects(frame: &Frame, rects: &IndexMap<u32, Rect>) -> Vec<Rect> {
    frame
        .members
        .iter()
        .filter_map(|id| rects.get(id).copied())
        .collect()
}

// 親を含まない箱へ入る線の帯を足した、outline の左と上の辺。帯はメンバーの矩形の端から取る
fn entry_edges(outline: &Rect, members: &[Rect], room: FrameRoom) -> (f64, f64) {
    let mut left = outline.x;
    let mut top = outline.y;
    if room.left > 0.0 {
        left = left.min(left_of(members) - room.left);
    }
    if room.top > 0.0 {
        top = top.min(top_of(members) - room.top);
    }
    (left, top)
}

// 4 辺のどれかが変わったときだけ矩形を作り直す (変わらない辺の値を丸めで動かさない)
fn with_edges(rect: Rect, left: f64, top: f64, right_edge: f64, bottom_edge: f64) -> Rect {
    if left == rect.x && top == rect.y && right_edge == right(&rect) && bottom_edge == bottom(&rect)
    {
        rect
    } else {
        Rect {
            x: left,
            y: top,
            width: right_edge - left,
            height: bottom_edge - top,
        }
    }
}

/// 向きつきの経路の箱にした枠の outline。
/// frame_outline から始め、すぐ内側の箱の outline (room 込み) を四辺とも NEST_STEP 広げた矩形を含むまで広げ、
/// room があれば、その側の辺を「中身の端 (メンバーの矩形と内側の箱の outline) + room」まで広げる
/// (top と left は親を含まない箱へ入る線の帯で、メンバーの矩形の端から)。
/// 内側の箱から順に当てれば 1 回の走査で済む。room も内側の箱もなければ frame_outline と同じ値
pub fn directed_outline(
    frame: &Frame,
    rects: &IndexMap<u32, Rect>,
    nested: &[Rect],
    room: Option<FrameRoom>,
) -> Option<Rect> {
    let mut outline = frame_outline(frame, rects)?;
    let step = nest_step();
    for inner in nested {
        let left = outline.x.min(inner.x - step);
        let top = outline.y.min(inner.y - step);
        let right_edge = right(&outline).max(right(inner) + step);
        let bottom_edge = bottom(&outline).max(bottom(inner) + step);
        outline = with_edges(outline, left, top, right_edge, bottom_edge);
    }
    if let Some(room) = room {
        let mut content = member_rects(frame, rects);
        let (left, top) = entry_edges(&outline, &content, room);
        content.extend_from_slice(nested);
        let mut right_edge = right(&outline);
        let mut bottom_edge = bottom(&outline);
        if room.right > 0.0 {
            right_edge = right_edge.max(right_of(&content) + room.right);
        }
        if room.bottom > 0.0 {
            bottom_edge = bottom_edge.max(bottom_of(&content) + room.bottom);
        }
        outline = with_edges(outline, left, top, right_edge, bottom_edge);
    }
    Some(outline)
}

/// 枠の上の辺の上のラベルの行の高さ。見えない枠はラベルの行を持たない
pub fn label_row(frame: &Frame) -> f64 {
    if frame.drawn() { LABEL_HEIGHT } else { 0.0 }
}

/// 箱にした枠の outline。描く枠は directed_outline、見えない枠はメンバーの矩形と内側の箱 (描く枠ならラベルの行込み) の
/// 外接で、余白、ラベルの行、入れ子の広げを持たない。room は親を含まない箱へ入る線の帯 (top、left) だけを当てる。
/// nested は RangeTree::nested_frames の枠と、その outline
pub fn box_outline(
    frames: &[Frame],
    frame: usize,
    rects: &IndexMap<u32, Rect>,
    nested: &[(usize, Rect)],
    room: Option<FrameRoom>,
) -> Option<Rect> {
    let own = &frames[frame];
    if own.drawn() {
        let inner: Vec<Rect> = nested.iter().map(|&(_, outline)| outline).collect();
        return directed_outline(own, rects, &inner, room);
    }
    let members = member_rects(own, rects);
    let mut content = members.clone();
    content.extend(nested.iter().map(|&(inner, outline)| {
        let label = label_row(&frames[inner]);
        Rect {
            y: outline.y - label,
            height: outline.height + label,
            ..outline
        }
    }));
    if content.is_empty() {
        return None;
    }
    let outline = bounds_of(&content);
    let (left, top) = entry_edges(&outline, &members, room.unwrap_or_default());
    Some(with_edges(
        outline,
        left,
        top,
        right(&outline),
        bottom(&outline),
    ))
}

// 範囲の中身。座標はその範囲の座標 (箱なら箱の中の座標) で、外の範囲に置いたら平行移動して外の座標に合わせる
#[derive(Debug, Default)]
struct Items {
    rects: IndexMap<u32, Rect>,
    gaps: IndexMap<u32, f64>,
    // 深さの方向の始まり (LR は x、TB は y)
    planned: IndexMap<u32, f64>,
    // 錨つきの木に渡した大きさ (兄弟の方向、深さの方向)
    sizes: IndexMap<u32, [f64; 2]>,
    // 箱にした枠の outline (frames の添字)
    outlines: IndexMap<usize, Rect>,
    // 集約点 (組の添字)
    points: IndexMap<usize, [f64; 2]>,
}

impl Items {
    fn translate(&mut self, dx: f64, dy: f64) {
        for rect in self.rects.values_mut().chain(self.outlines.values_mut()) {
            rect.x += dx;
            rect.y += dy;
        }
        for point in self.points.values_mut() {
            point[0] += dx;
            point[1] += dy;
        }
    }

    fn merge(&mut self, other: Items) {
        // 箱を 1 つだけ持つ範囲が深く続いても、中身を段ごとに入れ直さない
        fn take_in<K: Hash + Eq, V>(into: &mut IndexMap<K, V>, from: IndexMap<K, V>) {
            if into.is_empty() {
                *into = from;
            } else {
                into.extend(from);
            }
        }
        take_in(&mut self.rects, other.rects);
        take_in(&mut self.gaps, other.gaps);
        take_in(&mut self.planned, other.planned);
        take_in(&mut self.sizes, other.sizes);
        take_in(&mut self.outlines, other.outlines);
        take_in(&mut self.points, other.points);
    }
}

// 解き終えた箱。outline と entry も箱の中の座標
struct SolvedBox {
    items: Items,
    outline: Rect,
    // 枠の上の辺の上のラベルの行の高さ (見えない枠は 0)
    label: f64,
    // 入る点 (中の木の根で決まる)。外の範囲の兄弟の方向の軸で読む
    entry: [f64; 2],
}

// 錨にそろえる集約の行き先の頂点。線の点は頂点の兄弟の方向の先頭の端からの距離
struct Aligned {
    vertex: usize,
    parent: usize,
    // 錨のいる頂点 (錨のノードか、錨を中に持つ箱)
    anchor_vertex: usize,
    target_line: f64,
    anchor_line: f64,
}

// 兄弟の方向の軸 (0 は x、1 は y)
pub(super) fn along_axis(direction: Direction) -> usize {
    match direction {
        Direction::Lr => 1,
        Direction::Tb => 0,
    }
}

// 箱を外の範囲の頂点として見た大きさ (兄弟の方向、深さの方向)。ラベルの行は枠の上の辺の上にある
fn box_extent(outline: &Rect, label: f64, direction: Direction) -> (f64, f64) {
    match direction {
        Direction::Lr => (outline.height + label, outline.width),
        Direction::Tb => (outline.width, outline.height + label),
    }
}

// 箱の兄弟の方向の先頭の端
fn box_lead(outline: &Rect, label: f64, direction: Direction) -> f64 {
    match direction {
        Direction::Lr => outline.y - label,
        Direction::Tb => outline.x,
    }
}

fn center(rect: &Rect) -> [f64; 2] {
    [rect.x + rect.width / 2.0, rect.y + rect.height / 2.0]
}

// id から見えているノードを引く関数 (visible_node_getter)。範囲ごとに表を作り直さず、解く間ずっと 1 つを使う
type NodeGetter<'a> = Rc<dyn Fn(u32) -> Result<&'a VisibleNode, LayoutError> + 'a>;

struct Solver<'a> {
    input: &'a RangeInput<'a>,
    tables: &'a RangeTables<'a>,
    node_of: NodeGetter<'a>,
    // ranges の添字 → blocks の添字 (0 番は None)
    block_of_range: Vec<Option<usize>>,
    // blocks の添字 → ranges の添字
    range_of_block: Vec<usize>,
    // (内側の範囲, 外の範囲) → 外の範囲のすぐ内側で、内側の範囲を含むもの。外の範囲の中になければ None
    entered: RefCell<HashMap<(usize, usize), Option<usize>>>,
    rooms: Vec<Option<FrameRoom>>,
    // ranges の添字 → 両端をどちらも含むいちばん内側の範囲がそれである relations の線 (graph.edges の添字、書いた順)。
    // その範囲より外では両端が同じ頂点になり、内では片方が範囲の外になるので、制約になるのはこの範囲だけ
    relations_of: Vec<Vec<usize>>,
    // 箱にできなかった枠のぶんの、兄弟の間隔
    loose_spacing: &'a FrameSpacing<'a>,
    // 開閉の丸を描くノード。集約点を見出しから離すときにだけ使う
    folds: OnceCell<HashSet<u32>>,
    // 後戻りの単位 → placement.fallbacks の添字
    fallbacks_of: HashMap<Slot, Vec<usize>>,
    // 集約の組 (input.aggregates の添字、昇順) を、集約点を置く枠 (frames の添字) と行き先で引く表
    aggregates_in: HashMap<usize, Vec<usize>>,
    aggregates_to: HashMap<u32, Vec<usize>>,
    // 集約の行き先 → 錨
    anchor_of: HashMap<u32, u32>,
    solved: Vec<Option<SolvedBox>>,
    dropped: usize,
    spacing_calls: Vec<SpacingCall>,
}

fn broken(message: &str) -> LayoutError {
    LayoutError {
        message: format!("範囲ごとの配置の入力が壊れている: {message}"),
    }
}

/// 原文なし。範囲ごとに深さと兄弟を解き、範囲の向きで x と y に読み替える。
/// 範囲は内側から解き、箱の中身を箱の座標で持ってから、外の範囲で箱を 1 つの頂点として置いて平行移動する。
/// 深さの制約は、局所の木の親子 (捨てない)、後戻りの単位の元の配置上の親から、relations の書いた順に足し、
/// 後の 2 つで閉路になるものは捨てて dropped に数える。兄弟は錨つきの木で解く。
/// 箱の入る点は中の木の根の中心 (根が 2 つ以上なら並びの真ん中)、出る点は子が 1 つのときのその子への線の出る所。
/// 外と向きの違う箱が一本道で続くときは、入る点と出る点を先頭の端にして端をそろえる
pub fn layout_ranges(input: &RangeInput) -> Result<RangeLayout, LayoutError> {
    let RangeInput {
        graph,
        options,
        frames,
        blocks,
        ranges,
        aggregates,
        ..
    } = *input;
    let tables = RangeTables::new(ranges);
    let mut block_of_frame: HashMap<usize, usize> = HashMap::new();
    for (index, block) in blocks.blocks.iter().enumerate() {
        block_of_frame.entry(block.frame).or_insert(index);
    }
    let block_of_range: Vec<Option<usize>> = ranges
        .ranges
        .iter()
        .map(|range| {
            range
                .frame
                .and_then(|frame| block_of_frame.get(&frame).copied())
        })
        .collect();
    let mut range_of_block: Vec<usize> = vec![0; blocks.blocks.len()];
    for (range, block) in block_of_range.iter().enumerate() {
        if let Some(block) = block {
            range_of_block[*block] = range;
        }
    }
    let room = options.spacing_horizontal / 2.0;
    let mut rooms: Vec<Option<FrameRoom>> = vec![None; frames.len()];
    for aggregate in aggregates {
        let Some(frame) = aggregate.frame else {
            continue;
        };
        let entry = rooms[frame].get_or_insert_with(FrameRoom::default);
        match ranges.ranges[aggregate.point_range].direction {
            Direction::Lr => entry.right = room,
            Direction::Tb => entry.bottom = room,
        }
    }
    entry_fan_rooms(frames, blocks, &tables, &mut rooms);
    let mut relations: Vec<usize> = graph
        .edges
        .iter()
        .enumerate()
        .filter(|(_, edge)| {
            edge.kind != VisibleEdgeKind::Tree
                && !edge.excluded_from_layout
                && !(options.ignore_proxied_depends == Some(true)
                    && edge.kind == VisibleEdgeKind::Depends
                    && edge.proxied)
        })
        .map(|(index, _)| index)
        .collect();
    relations.sort_by_key(|&index| {
        graph.edges[index]
            .member_relation_indexes
            .first()
            .copied()
            .unwrap_or(usize::MAX)
    });
    let mut relations_of: Vec<Vec<usize>> = vec![Vec::new(); ranges.ranges.len()];
    for index in relations {
        let edge = &graph.edges[index];
        if let (Some(&source), Some(&target)) = (
            ranges.range_of.get(&edge.source),
            ranges.range_of.get(&edge.target),
        ) {
            relations_of[tables.common(source, target)].push(index);
        }
    }
    let loose: Vec<Frame> = blocks
        .loose
        .iter()
        .filter_map(|&index| frames.get(index).cloned())
        .collect();
    let loose_spacing = frame_spacing(&loose, None);
    let mut aggregates_in: HashMap<usize, Vec<usize>> = HashMap::new();
    let mut aggregates_to: HashMap<u32, Vec<usize>> = HashMap::new();
    for (index, aggregate) in aggregates.iter().enumerate() {
        if let Some(frame) = aggregate.frame {
            aggregates_in.entry(frame).or_default().push(index);
        }
        aggregates_to
            .entry(aggregate.target)
            .or_default()
            .push(index);
    }
    let mut fallbacks_of: HashMap<Slot, Vec<usize>> = HashMap::new();
    for (place, &unit) in input.placement.fallbacks.iter().enumerate() {
        fallbacks_of.entry(unit).or_default().push(place);
    }
    let mut solver = Solver {
        input,
        tables: &tables,
        node_of: Rc::new(visible_node_getter(graph)),
        block_of_range,
        range_of_block,
        entered: RefCell::default(),
        rooms,
        relations_of,
        loose_spacing: &loose_spacing,
        folds: OnceCell::new(),
        fallbacks_of,
        aggregates_in,
        aggregates_to,
        anchor_of: aggregates
            .iter()
            .filter_map(|aggregate| aggregate.anchor.map(|anchor| (aggregate.target, anchor)))
            .collect(),
        solved: (0..blocks.blocks.len()).map(|_| None).collect(),
        dropped: 0,
        spacing_calls: Vec::new(),
    };
    // 範囲は外が先に並ぶので、後ろから解けば内側の箱が先に済む
    for range in (1..ranges.ranges.len()).rev() {
        solver.solve_box(range)?;
    }
    let (mut items, _) = solver.solve(0)?;
    solver.place_free_points(&mut items);
    solver.align_points(&mut items);
    solver.finish(items)
}

impl Solver<'_> {
    fn direction_of_block(&self, block: usize) -> Direction {
        self.input.ranges.ranges[self.range_of_block[block]].direction
    }

    // ノードを範囲 range の頂点に写す。range の外なら None
    fn vertex_in(&self, node: u32, range: usize) -> Option<Slot> {
        let ranges = &self.input.ranges;
        let at = *ranges.range_of.get(&node)?;
        if at == range {
            return Some(Slot::Node(node));
        }
        // 同じ範囲のノードは同じ箱にいるので、範囲の木を外へたどるのは 1 度だけ
        let mut entered = self.entered.borrow_mut();
        let child = *entered.entry((at, range)).or_insert_with(|| {
            let mut at = at;
            loop {
                let parent = ranges.ranges[at].parent?;
                if parent == range {
                    return Some(at);
                }
                at = parent;
            }
        });
        self.block_of_range[child?].map(Slot::Block)
    }

    fn solve_box(&mut self, range: usize) -> Result<(), LayoutError> {
        let block = self.block_of_range[range].ok_or_else(|| broken("範囲に箱がない"))?;
        let frame = self.input.blocks.blocks[block].frame;
        let (mut items, entry) = self.solve(range)?;
        let input = self.input;
        // 集約点 (frame がこの枠の組)。深さの方向は集約点のいる範囲の向き、兄弟の方向は元の項目の入る点の中点。
        // 中と外の向きが同じ組の兄弟の方向は、配置を終えたあとで align_points が共通の親の線の点に替える
        let room = input.options.spacing_horizontal / 2.0;
        let inside = self
            .aggregates_in
            .get(&frame)
            .map_or(&[][..], Vec::as_slice);
        let mut content = Vec::new();
        if !inside.is_empty() {
            content = member_rects(&input.frames[frame], &items.rects);
            content.extend(items.outlines.values().copied());
        }
        let content_end = [right_of(&content), bottom_of(&content)];
        for &index in inside {
            let aggregate = &input.aggregates[index];
            let direction = input.ranges.ranges[aggregate.point_range].direction;
            let lines: Vec<f64> = aggregate
                .sources
                .iter()
                .filter_map(|id| {
                    let rect = items.rects.get(id)?;
                    Some(self.line_point(rect, *id, direction))
                })
                .collect();
            let point = match direction {
                Direction::Lr => [content_end[0] + room / 2.0, middle(&lines)],
                Direction::Tb => [middle(&lines), content_end[1] + room / 2.0],
            };
            items.points.insert(index, point);
        }
        let nested: Vec<(usize, Rect)> = self
            .tables
            .nested_frames(input.frames, range)
            .into_iter()
            .filter_map(|child| items.outlines.get(&child).map(|outline| (child, *outline)))
            .collect();
        let outline = box_outline(
            input.frames,
            frame,
            &items.rects,
            &nested,
            self.rooms[frame],
        )
        .ok_or_else(|| broken("箱に矩形のあるメンバーがない"))?;
        items.outlines.insert(frame, outline);
        self.solved[block] = Some(SolvedBox {
            items,
            outline,
            label: label_row(&input.frames[frame]),
            entry,
        });
        Ok(())
    }

    // ノードの線の点: TB は矩形の中央の x、LR は下線の高さ
    fn line_point(&self, rect: &Rect, id: u32, direction: Direction) -> f64 {
        match direction {
            Direction::Tb => center(rect)[0],
            Direction::Lr => bottom(rect) + self.line_width_of(id) / 2.0,
        }
    }

    // 頂点 slot の兄弟の方向の先頭の端から、中のノード id の線の点までの距離。slot が id でも id を中に持つ箱でもなければ None
    fn line_offset(&self, slot: Slot, id: u32, direction: Direction) -> Option<f64> {
        match slot {
            Slot::Node(node) if node == id => {
                let node = (self.node_of)(id).ok()?;
                let width = node_body(node, self.input.options);
                Some(match direction {
                    Direction::Tb => width / 2.0,
                    Direction::Lr => node.height + self.line_width_of(id) / 2.0,
                })
            }
            Slot::Block(block) => {
                let solved = self.solved.get(block)?.as_ref()?;
                let rect = solved.items.rects.get(&id)?;
                Some(
                    self.line_point(rect, id, direction)
                        - box_lead(&solved.outline, solved.label, direction),
                )
            }
            _ => None,
        }
    }

    // 頂点の根のノード。箱は箱の根、仮の根は空
    fn roots_of(&self, slot: Slot) -> Vec<u32> {
        match slot {
            Slot::Node(id) => vec![id],
            Slot::Block(block) => self.input.blocks.blocks[block].roots.clone(),
            Slot::Joint(_) | Slot::Origin => Vec::new(),
        }
    }

    // 範囲の頂点のうち、錨にそろえる集約の行き先 (行き先のノードか、行き先をただ 1 つの根に持つ箱) で、
    // 錨がこの範囲の頂点 (か頂点の箱の中) にいて、錨の頂点が行き先の部分木の外にあるもの
    fn aligned_targets(
        &self,
        slots: &[Slot],
        parent: &[Option<usize>],
        index_of: &HashMap<Slot, usize>,
        range: usize,
        direction: Direction,
    ) -> Vec<Aligned> {
        if self.anchor_of.is_empty() {
            return Vec::new();
        }
        let mut list = Vec::new();
        for (index, slot) in slots.iter().enumerate() {
            let Some(p) = parent[index] else {
                continue;
            };
            let &[target] = self.roots_of(*slot).as_slice() else {
                continue;
            };
            let Some(&anchor) = self.anchor_of.get(&target) else {
                continue;
            };
            let Some(anchor_slot) = self.vertex_in(anchor, range) else {
                continue;
            };
            let Some(&a) = index_of.get(&anchor_slot) else {
                continue;
            };
            // 錨の頂点が行き先の部分木の中なら、そろえると閉路になる
            let mut at = Some(a);
            let mut inside = false;
            while let Some(vertex) = at {
                if vertex == index {
                    inside = true;
                    break;
                }
                at = parent[vertex];
            }
            if inside {
                continue;
            }
            let (Some(target_line), Some(anchor_line)) = (
                self.line_offset(*slot, target, direction),
                self.line_offset(anchor_slot, anchor, direction),
            ) else {
                continue;
            };
            list.push(Aligned {
                vertex: index,
                parent: p,
                anchor_vertex: a,
                target_line,
                anchor_line,
            });
        }
        list
    }

    fn line_width_of(&self, id: u32) -> f64 {
        let depth = (self.node_of)(id).map_or(0, |node| node.depth);
        self.input.options.line_width.at(depth)
    }

    // 範囲 1 つを解く。中身と、根で決まる入る点 (範囲の座標) を返す
    fn solve(&mut self, range: usize) -> Result<(Items, [f64; 2]), LayoutError> {
        let input = self.input;
        let RangeInput {
            graph,
            options,
            placement,
            blocks,
            ..
        } = *input;
        let direction = input.ranges.ranges[range].direction;
        let axis = along_axis(direction);
        let (root, map) = match self.block_of_range[range] {
            None => (placement.root, &placement.children),
            Some(block) => {
                let (root, map) = placement
                    .inner
                    .get(block)
                    .ok_or_else(|| broken("箱の中の木がない"))?;
                (*root, map)
            }
        };

        // 頂点 (幅優先)。同じ Slot は 1 度だけ
        let mut slots: Vec<Slot> = vec![root];
        let mut index_of: HashMap<Slot, usize> = HashMap::from([(root, 0)]);
        let mut children: Vec<Vec<usize>> = vec![Vec::new()];
        let mut parent: Vec<Option<usize>> = vec![None];
        let mut cursor = 0;
        while cursor < slots.len() {
            for &child in map.get(&slots[cursor]).map(Vec::as_slice).unwrap_or(&[]) {
                if index_of.contains_key(&child) {
                    continue;
                }
                let index = slots.len();
                index_of.insert(child, index);
                slots.push(child);
                children.push(Vec::new());
                parent.push(Some(cursor));
                children[cursor].push(index);
            }
            cursor += 1;
        }
        let count = slots.len();

        let get = Rc::clone(&self.node_of);
        let spacing = spacing_depth(direction, options);
        // 兄弟の方向の大きさと深さの方向の大きさ。仮の根は 0
        let mut along = vec![0.0; count];
        let mut body = vec![0.0; count];
        let mut point_like = vec![false; count];
        for (index, slot) in slots.iter().enumerate() {
            match *slot {
                Slot::Node(id) => {
                    let node = get(id)?;
                    let width = node_body(node, options);
                    (along[index], body[index]) = match direction {
                        Direction::Lr => (node.height, width),
                        Direction::Tb => (width, node.height),
                    };
                }
                Slot::Block(block) => {
                    let solved = self
                        .solved
                        .get(block)
                        .and_then(Option::as_ref)
                        .ok_or_else(|| broken("内側の箱が先に解かれていない"))?;
                    (along[index], body[index]) =
                        box_extent(&solved.outline, solved.label, direction);
                }
                Slot::Joint(_) | Slot::Origin => point_like[index] = true,
            }
        }
        let step = |index: usize| -> f64 {
            if point_like[index] {
                0.0
            } else {
                body[index] + spacing
            }
        };

        // 深さの制約
        let mut constraints: Vec<(usize, usize)> = Vec::new();
        let mut fallbacks: Vec<(usize, usize)> = Vec::new();
        if !self.fallbacks_of.is_empty() {
            for (index, slot) in slots.iter().enumerate() {
                let places = self.fallbacks_of.get(slot).into_iter().flatten();
                fallbacks.extend(places.map(|&place| (place, index)));
            }
            fallbacks.sort_unstable();
        }
        for (place, v) in fallbacks {
            let unit = &placement.fallbacks[place];
            for root in self.roots_of(*unit) {
                if let Some(&from) = graph.layout_parent.get(&root)
                    && let Some(slot) = self.vertex_in(from, range)
                    && let Some(&u) = index_of.get(&slot)
                {
                    constraints.push((u, v));
                }
            }
        }
        for &edge in &self.relations_of[range] {
            let edge = &graph.edges[edge];
            if let (Some(source), Some(target)) = (
                self.vertex_in(edge.source, range),
                self.vertex_in(edge.target, range),
            ) && let (Some(&u), Some(&v)) = (index_of.get(&source), index_of.get(&target))
            {
                constraints.push((u, v));
            }
        }
        // 頂点は幅優先に並ぶので、木の線はどれも番号の小さいほうから大きいほうへ向く
        let mut edges = AcyclicEdges::new(children.clone());
        for (u, v) in constraints {
            if u != v && !edges.add(u, v) {
                self.dropped += 1;
            }
        }
        let successors = edges.into_successors();

        // 最長経路 (取り出す順は添字の小さい順で、結果は順に依らない)
        let mut indegree = vec![0usize; count];
        for list in &successors {
            for &next in list {
                indegree[next] += 1;
            }
        }
        let mut depth = vec![0.0f64; count];
        let mut ready: VecDeque<usize> = (0..count).filter(|&i| indegree[i] == 0).collect();
        let mut done = 0;
        while let Some(at) = ready.pop_front() {
            done += 1;
            let reach = depth[at] + step(at);
            for &next in &successors[at] {
                depth[next] = depth[next].max(reach);
                indegree[next] -= 1;
                if indegree[next] == 0 {
                    ready.push_back(next);
                }
            }
        }
        if done != count {
            return Err(LayoutError {
                message: "横位置の制約に閉路がある".to_string(),
            });
        }
        let gap: Vec<f64> = (0..count)
            .map(|index| {
                let start = parent[index].map_or(0.0, |p| depth[p] + step(p));
                depth[index] - start
            })
            .collect();

        // 入る点と出る点 (兄弟の方向の先頭の端からの距離)
        let mut enter: Vec<f64> = along.iter().map(|size| size / 2.0).collect();
        let mut leave = enter.clone();
        for (index, slot) in slots.iter().enumerate() {
            if let Slot::Block(block) = *slot
                && let Some(solved) = self.solved[block].as_ref()
            {
                enter[index] =
                    solved.entry[axis] - box_lead(&solved.outline, solved.label, direction);
            }
        }
        // 親と子がどちらも描く枠の箱で、どちらの中の向きも範囲の向きと違う一本道。
        // 見えない枠の端は図に出ないので、片方でも見えない枠なら、端ではなく入る点と出る点でそろえる
        let drawn_block = |block: usize| input.frames[blocks.blocks[block].frame].drawn();
        let edge_aligned = |p: usize, c: usize| -> bool {
            matches!((slots[p], slots[c]), (Slot::Block(outer), Slot::Block(inner))
                if self.direction_of_block(outer) != direction
                    && self.direction_of_block(inner) != direction
                    && drawn_block(outer)
                    && drawn_block(inner))
        };
        for (index, slot) in slots.iter().enumerate() {
            let Slot::Block(block) = *slot else {
                continue;
            };
            let [child] = children[index].as_slice() else {
                continue;
            };
            let child = *child;
            if edge_aligned(index, child) {
                // 向きの違う箱が一本道で続くときは、兄弟の方向の先頭の端どうしをそろえる
                leave[index] = 0.0;
                enter[child] = 0.0;
                continue;
            }
            let Some(solved) = self.solved[block].as_ref() else {
                continue;
            };
            let roots = self.roots_of(slots[child]);
            // 行き先が根のどれかで、点がこの箱の中にある組のうち、最初の組の点
            let aggregate_point = roots
                .iter()
                .filter_map(|root| self.aggregates_to.get(root))
                .flatten()
                .filter_map(|&k| Some((k, *solved.items.points.get(&k)?)))
                .min_by_key(|&(k, _)| k)
                .map(|(_, point)| point);
            let from_point = placement
                .exits
                .get(&slots[child])
                .and_then(|exit| solved.items.rects.get(&exit.from))
                .map(center);
            if let Some(point) = aggregate_point.or(from_point) {
                leave[index] = point[axis] - box_lead(&solved.outline, solved.label, direction);
            }
        }
        // 集約の行き先を錨の線の点にそろえる。親の子が行き先だけで、錨が親 (か親の箱の中) にいれば
        // 親の出る点と行き先の入る点で表す。そうでなければ行き先の部分木を親の子の並びから外し (free)、別に解いてから
        // 錨の線の点へ平行移動する。外した部分木がほかの頂点と重なれば、この範囲は外さずに解き直す
        let mut free: Vec<Aligned> = Vec::new();
        for item in self.aligned_targets(&slots, &parent, &index_of, range, direction) {
            if children[item.parent].len() == 1 && item.anchor_vertex == item.parent {
                if !edge_aligned(item.parent, item.vertex) {
                    leave[item.parent] = item.anchor_line;
                    enter[item.vertex] = item.target_line;
                }
            } else {
                free.push(item);
            }
        }

        // 兄弟の方向
        let calls: RefCell<Vec<SpacingCall>> = RefCell::new(Vec::new());
        let loose_spacing = self.loose_spacing;
        let mut failure: Option<LayoutError> = None;
        let mut spacing_of = |a: u32, b: u32| -> f64 {
            let (a, b) = (slots[a as usize], slots[b as usize]);
            let ends = edge_node(placement, a, End::Last)
                .and_then(|upper| Ok((upper, edge_node(placement, b, End::First)?)))
                .and_then(|(upper, lower)| Ok((upper, lower, get(upper)?.depth)));
            let (upper, lower, upper_depth) = match ends {
                Ok(ends) => ends,
                Err(error) => {
                    failure.get_or_insert(error);
                    return 0.0;
                }
            };
            let same_parent = placement.parent_of.get(&a) == placement.parent_of.get(&b);
            let value = match direction {
                Direction::Lr => {
                    let base =
                        sibling_spacing(same_parent, options) + options.line_width.at(upper_depth);
                    base + loose_spacing.between(upper, lower)
                }
                Direction::Tb => sibling_spacing(same_parent, options),
            };
            calls.borrow_mut().push(SpacingCall {
                upper,
                lower,
                value,
            });
            value
        };
        let sizes_of = |enter: &[f64], leave: &[f64]| -> IndexMap<u32, AnchoredSize> {
            (0..count)
                .map(|index| {
                    (
                        index as u32,
                        AnchoredSize {
                            along: along[index],
                            depth: gap[index] + step(index),
                            enter: enter[index],
                            leave: leave[index],
                        },
                    )
                })
                .collect()
        };
        // skipped が真の頂点を、親の子の並びから外した木
        let tree_of = |skipped: &[bool]| -> IndexMap<u32, Vec<u32>> {
            children
                .iter()
                .enumerate()
                .map(|(index, list)| {
                    (
                        index as u32,
                        list.iter()
                            .filter(|&&c| !skipped[c])
                            .map(|&c| c as u32)
                            .collect(),
                    )
                })
                .collect()
        };
        let mut placed: Option<Vec<AnchoredPlaced>> = None;
        if !free.is_empty() {
            let mut skipped = vec![false; count];
            for item in &free {
                skipped[item.vertex] = true;
            }
            let tree_children = tree_of(&skipped);
            let sizes = sizes_of(&enter, &leave);
            let mut list = AnchoredTree::layout(0, &tree_children, &sizes, &mut spacing_of)?;
            // 頂点ごとの兄弟の方向の先頭の端と、属する部分木 (0 は外さなかった木、k は k 番目に置いた外した部分木)
            let mut lead_of: Vec<Option<f64>> = vec![None; count];
            let mut part: Vec<usize> = vec![0; count];
            for vertex in &list {
                lead_of[vertex.id as usize] = Some(vertex.lead);
            }
            let mut pending: Vec<&Aligned> = free.iter().collect();
            let mut parts = 0;
            loop {
                let mut rest: Vec<&Aligned> = Vec::new();
                for item in pending.iter().copied() {
                    let Some(anchor_lead) = lead_of[item.anchor_vertex] else {
                        rest.push(item);
                        continue;
                    };
                    let sub = AnchoredTree::layout(
                        item.vertex as u32,
                        &tree_children,
                        &sizes,
                        &mut spacing_of,
                    )?;
                    let Some(root) = sub.first() else {
                        continue;
                    };
                    let shift = anchor_lead + item.anchor_line - (root.lead + item.target_line);
                    let lift = depth[item.vertex] - gap[item.vertex] - root.depth;
                    parts += 1;
                    for mut vertex in sub {
                        vertex.lead += shift;
                        vertex.depth += lift;
                        lead_of[vertex.id as usize] = Some(vertex.lead);
                        part[vertex.id as usize] = parts;
                        list.push(vertex);
                    }
                }
                if rest.is_empty() || rest.len() == pending.len() {
                    pending = rest;
                    break;
                }
                pending = rest;
            }
            let overlaps = || -> bool {
                let spans: Vec<(usize, f64, f64, f64, f64)> = list
                    .iter()
                    .map(|vertex| vertex.id as usize)
                    .filter(|&index| !point_like[index])
                    .map(|index| {
                        let lead = lead_of[index].unwrap_or(0.0);
                        (
                            part[index],
                            lead,
                            lead + along[index],
                            depth[index],
                            depth[index] + body[index],
                        )
                    })
                    .collect();
                let extent = |&(_, lead, end, start, last): &(usize, f64, f64, f64, f64)| {
                    Extent::between([lead, end], [start, last])
                };
                let index = RectIndex::new(spans.iter().map(extent));
                // 外した部分木のどれかが相手になるので、その頂点のまわりだけを調べる
                let reach = options.spacing_vertical.abs() + 1.0;
                spans.iter().filter(|a| a.0 != 0).any(|a| {
                    let mut near = extent(a);
                    near.across = [near.across[0] - reach, near.across[1] + reach];
                    index
                        .matching(|extent| extent.meets(&near))
                        .into_iter()
                        .map(|at| &spans[at])
                        .any(|b| {
                            a.0 != b.0
                                && a.2.min(b.2) - a.1.max(b.1) > -options.spacing_vertical + 0.5
                                && a.4.min(b.4) - a.3.max(b.3) > 0.5
                        })
                })
            };
            if pending.is_empty() && !overlaps() {
                placed = Some(list);
            } else {
                calls.borrow_mut().clear();
            }
        }
        let placed = match placed {
            Some(placed) => placed,
            None => {
                let tree_children = tree_of(&vec![false; count]);
                let sizes = sizes_of(&enter, &leave);
                AnchoredTree::layout(0, &tree_children, &sizes, &mut spacing_of)?
            }
        };
        if let Some(error) = failure {
            return Err(error);
        }
        self.spacing_calls.extend(calls.into_inner());

        // 読み替えと、箱の中身の平行移動
        let mut items = Items::default();
        let mut extents: Vec<Option<Rect>> = vec![None; count];
        let mut entries: Vec<Option<[f64; 2]>> = vec![None; count];
        for vertex in placed {
            let index = vertex.id as usize;
            let start = vertex.depth + gap[index];
            let lead = vertex.lead;
            match slots[index] {
                Slot::Node(id) => {
                    let rect = match direction {
                        Direction::Lr => Rect {
                            x: start,
                            y: lead,
                            width: body[index],
                            height: along[index],
                        },
                        Direction::Tb => Rect {
                            x: lead,
                            y: start,
                            width: along[index],
                            height: body[index],
                        },
                    };
                    items.rects.insert(id, rect);
                    items.gaps.insert(id, gap[index]);
                    items.planned.insert(id, start);
                    items.sizes.insert(id, [along[index], vertex.depth_size]);
                    extents[index] = Some(rect);
                    entries[index] = Some(center(&rect));
                }
                Slot::Block(block) => {
                    let solved = self.solved[block]
                        .take()
                        .ok_or_else(|| broken("箱が 2 度置かれた"))?;
                    let (x, y) = match direction {
                        Direction::Lr => (start, lead + solved.label),
                        Direction::Tb => (lead, start + solved.label),
                    };
                    let (dx, dy) = (x - solved.outline.x, y - solved.outline.y);
                    let mut inner = solved.items;
                    inner.translate(dx, dy);
                    items.merge(inner);
                    let outline = Rect {
                        x,
                        y,
                        ..solved.outline
                    };
                    extents[index] = Some(Rect {
                        y: outline.y - solved.label,
                        height: outline.height + solved.label,
                        ..outline
                    });
                    entries[index] = Some([solved.entry[0] + dx, solved.entry[1] + dy]);
                }
                Slot::Joint(_) | Slot::Origin => {}
            }
        }
        // 根の入る点。仮の根なら根たちの並びの真ん中 (軸ごとに、根たちの外接の中点)
        let entry = match entries[0] {
            Some(entry) => entry,
            None => {
                let spans: Vec<Rect> = children[0].iter().filter_map(|&c| extents[c]).collect();
                if spans.is_empty() {
                    [0.0, 0.0]
                } else {
                    [
                        (left_of(&spans) + right_of(&spans)) / 2.0,
                        (top_of(&spans) + bottom_of(&spans)) / 2.0,
                    ]
                }
            }
        };
        Ok((items, entry))
    }

    // frame のない集約点。行き先の手前に、集約点から行き先への 1 本の向きで置く
    fn place_free_points(&self, items: &mut Items) {
        let input = self.input;
        if input
            .aggregates
            .iter()
            .all(|aggregate| aggregate.frame.is_some())
        {
            return;
        }
        let holders = Holders::of_blocks(input.frames, input.blocks);
        let joined: HashSet<u32> = input
            .graph
            .edges
            .iter()
            .filter(|edge| edge.kind == VisibleEdgeKind::Join && !edge.excluded_from_layout)
            .map(|edge| edge.target)
            .collect();
        // 行き先 → いままでに点を置いた組の数
        let mut before: HashMap<u32, usize> = HashMap::new();
        let furthest = LargestAbove::new(&input.graph.layout_parent);
        // 置いた点の表。点を離す見出しが初めて出たときに作る
        let mut points: Option<PointGrid> = None;
        for (index, aggregate) in input.aggregates.iter().enumerate() {
            if aggregate.frame.is_some() {
                continue;
            }
            let Some(target) = items.rects.get(&aggregate.target).copied() else {
                continue;
            };
            let outer = input.ranges.ranges[aggregate.point_range].direction;
            let half = spacing_depth(outer, input.options) / 2.0;
            // 行き先を含み元の項目を 1 つも含まない、箱にしたいちばん外の枠
            let base = holders
                .of(aggregate.target)
                .iter()
                .copied()
                .filter(|&frame| {
                    input.frames[frame].drawn()
                        && !aggregate.sources.iter().any(|&id| holders.holds(frame, id))
                })
                .min_by_key(|&frame| (std::cmp::Reverse(input.frames[frame].level), frame))
                .and_then(|frame| items.outlines.get(&frame).copied());
            let placed = before.entry(aggregate.target).or_insert(0);
            let shift = *placed as f64 * input.options.spacing_vertical;
            *placed += 1;
            let line = self.line_point(&target, aggregate.target, outer) + shift;
            let point = match outer {
                Direction::Tb => [line, base.map_or(target.y, |outline| outline.y) - half],
                Direction::Lr => {
                    let edge = base.map_or(target.x, |outline| outline.x);
                    let near = [edge - half, line];
                    match self
                        .joined_heading_left(items, &joined, &furthest, aggregate, near)
                        .filter(|left| *left < edge)
                    {
                        Some(left) => {
                            let points =
                                points.get_or_insert_with(|| PointGrid::new(&items.points));
                            self.apart_from_others(points, index, [left - half, line])
                        }
                        None => near,
                    }
                }
            };
            items.points.insert(index, point);
            if let Some(points) = &mut points {
                points.add(index, point);
            }
        }
    }

    // 見出しの手前に置く点が、元の項目の違う組の点と重なるなら、兄弟の方向へずらす。元の項目が同じ組とは 1 点を共有してよい
    fn apart_from_others(&self, points: &PointGrid, index: usize, point: [f64; 2]) -> [f64; 2] {
        let input = self.input;
        let sources = &input.aggregates[index].sources;
        let step = input.options.spacing_vertical.max(POINT_GAP);
        let mut line = point[1];
        while points.near([point[0], line]).any(|(other, at)| {
            (at[0] - point[0]).abs() < POINT_GAP
                && (at[1] - line).abs() < POINT_GAP
                && input.aggregates[other].sources != *sources
        }) {
            line += step;
        }
        [point[0], line]
    }

    // 行き先の上の見出しも同じように join の行き先で、元の項目の先に並んでいて、行き先のすぐ手前の点 near へ入る元の項目からの線が
    // その見出しにかかるとき、見出しの左の辺。いくつもあればいちばん左のもので、点はその手前に置く。
    // 線がかからなければ動かさない。上から下では線が見出しの横を回るので当てない
    fn joined_heading_left(
        &self,
        items: &Items,
        joined: &HashSet<u32>,
        furthest: &LargestAbove,
        aggregate: &JoinAggregate,
        near: [f64; 2],
    ) -> Option<f64> {
        let graph = self.input.graph;
        let sources: Vec<Rect> = aggregate
            .sources
            .iter()
            .filter_map(|id| items.rects.get(id).copied())
            .collect();
        let ahead = right_of(&sources);
        // 見出しの左の辺。点を置く間、矩形は動かない
        let left_of_joined = |id: u32| {
            let rect = joined.contains(&id).then(|| items.rects.get(&id));
            rect.flatten().map_or(f64::NEG_INFINITY, |rect| rect.x)
        };
        // 上に、元の項目より先に並ぶ見出しが残っているか。閉路に入るノードは分からないので、残っているとみなす
        let has_more = |id: u32| {
            furthest
                .of(id, left_of_joined)
                .is_none_or(|left| left > ahead)
        };
        let mut seen: HashSet<u32> = HashSet::from([aggregate.target]);
        let mut headings: Vec<(u32, Rect)> = Vec::new();
        let mut current = aggregate.target;
        while let Some(&parent) = graph.layout_parent.get(&current) {
            if !has_more(parent) || !seen.insert(parent) {
                break;
            }
            if joined.contains(&parent)
                && let Some(rect) = items.rects.get(&parent)
            {
                headings.push((parent, *rect));
            }
            current = parent;
        }
        if headings.is_empty() {
            return None;
        }
        let folds = self.folds.get_or_init(|| fold_owners(graph));
        let starts: Vec<[f64; 2]> = aggregate
            .sources
            .iter()
            .filter_map(|&id| {
                let rect = items.rects.get(&id)?;
                Some(match self.input.ranges.direction_of(id) {
                    Direction::Lr => [right(rect), self.line_point(rect, id, Direction::Lr)],
                    Direction::Tb => [center(rect)[0], bottom(rect)],
                })
            })
            .collect();
        headings
            .into_iter()
            .filter(|(id, rect)| {
                rect.x > ahead
                    && starts
                        .iter()
                        .any(|start| curve_touches(*start, near, rect, folds.contains(id)))
            })
            .map(|(_, rect)| rect.x)
            .reduce(f64::min)
    }

    // 枠に置く集約点の、配置を終えたあとの位置。同じ枠の同じ側に、元の項目の集まりが違う組が 2 つ以上あれば
    // 組ごとに点を離し (separate_points)、そうでなければ共通の親の線の点にそろえる (align_to_parent)。
    // 元の項目の集まりが同じ組 (行き先だけが違う) は 1 点を共有する
    fn align_points(&self, items: &mut Items) {
        let input = self.input;
        for ((frame, _), list) in points_by_side(input.ranges, input.aggregates) {
            let mut bundles: IndexMap<&[u32], Vec<usize>> = IndexMap::new();
            for index in list {
                let sources = input.aggregates[index].sources.as_slice();
                bundles.entry(sources).or_default().push(index);
            }
            let bundles: Vec<Vec<usize>> = bundles.into_values().collect();
            match bundles.as_slice() {
                [indexes] => {
                    for &index in indexes {
                        self.align_to_parent(items, frame, index);
                    }
                }
                _ => self.separate_points(items, frame, bundles),
            }
        }
    }

    // 枠の中と外の向きが同じ集約の集約点を、兄弟の方向で共通の親の線の点にそろえる。
    // 深さの方向は solve_box の値 (中身の端 + room / 2) のまま。共通の親が枠の外で点が枠の余白の内側の端を越えるときは、
    // その端に寄せる。中と外の向きが違う集約は変えない
    fn align_to_parent(&self, items: &mut Items, frame: usize, index: usize) {
        let input = self.input;
        let aggregate = &input.aggregates[index];
        let inner = input.ranges.ranges[aggregate.point_range].direction;
        if outer_direction(self.tables, aggregate) != inner {
            return;
        }
        let (Some(parent), Some([low, high]), Some(point)) = (
            items.rects.get(&aggregate.common_parent),
            self.point_span(items, frame, inner),
            items.points.get(&index).copied(),
        ) else {
            return;
        };
        let line = self.line_point(parent, aggregate.common_parent, inner);
        let mut aligned = point;
        aligned[along_axis(inner)] = if line < low {
            low
        } else if line > high {
            high
        } else {
            line
        };
        items.points.insert(index, aligned);
    }

    // 同じ枠の同じ側に並ぶ、元の項目の集まりが違う組 (bundles。集まりごとの組の添字で、join の行の順) の集約点を離す。
    // 兄弟の方向は組ごとの元の項目の線の点の中点で、近すぎる点は間を空ける。
    // 枠の中と外の向きが違う組があれば深さの方向もずらし、兄弟の方向で先の点ほど枠の辺の側に置く
    // (枠の外の通り道も同じ順で外へずれる。aggregate_route)。先の点から出る 1 本が、後の点とそこへ入る線を外から回る
    fn separate_points(&self, items: &mut Items, frame: usize, bundles: Vec<Vec<usize>>) {
        let input = self.input;
        let inner = input.ranges.ranges[input.aggregates[bundles[0][0]].point_range].direction;
        let axis = along_axis(inner);
        let Some(span) = self.point_span(items, frame, inner) else {
            return;
        };
        // solve_box が置いた点の兄弟の方向は中点。中点が同じ組は join の行の順のまま (丸めの差で入れ替わらないよう、
        // 1/1000 に丸めて比べる)
        let mut placed: Vec<([f64; 2], Vec<usize>)> = bundles
            .into_iter()
            .filter_map(|indexes| Some((items.points.get(&indexes[0]).copied()?, indexes)))
            .collect();
        placed.sort_by(|(a, _), (b, _)| {
            (a[axis] * 1000.0)
                .round()
                .total_cmp(&(b[axis] * 1000.0).round())
        });
        let gap = input.options.spacing_vertical.max(POINT_GAP);
        let wanted: Vec<f64> = placed.iter().map(|(point, _)| point[axis]).collect();
        let along = spread(&wanted, gap, span);
        let turning = placed
            .iter()
            .flat_map(|(_, indexes)| indexes)
            .any(|&index| outer_direction(self.tables, &input.aggregates[index]) != inner);
        let last = placed.len().saturating_sub(1) as f64;
        let step = if turning {
            POINT_GAP.min(POINT_DEPTH_SPAN / last)
        } else {
            0.0
        };
        for (rank, ((point, indexes), value)) in placed.into_iter().zip(along).enumerate() {
            let mut moved = point;
            moved[axis] = value;
            moved[1 - axis] += (last / 2.0 - rank as f64) * step;
            for index in indexes {
                items.points.insert(index, moved);
            }
        }
    }

    // 枠に置く集約点の、兄弟の方向の範囲 (枠の余白の内側)
    fn point_span(&self, items: &Items, frame: usize, inner: Direction) -> Option<[f64; 2]> {
        let outline = items.outlines.get(&frame)?;
        let padding = frame_padding(self.input.frames[frame].level);
        Some(match inner {
            Direction::Tb => [outline.x + padding.side, right(outline) - padding.side],
            Direction::Lr => [outline.y + padding.top, bottom(outline) - padding.bottom],
        })
    }

    fn finish(self, mut items: Items) -> Result<RangeLayout, LayoutError> {
        let input = self.input;
        let RangeInput {
            graph,
            options,
            children_of,
            ..
        } = *input;
        let get = self.node_of;
        // 木から外れたノード (壊れた入力) も落とさない
        for node in &graph.nodes {
            if !items.rects.contains_key(&node.id) {
                items.rects.insert(
                    node.id,
                    Rect {
                        x: 0.0,
                        y: 0.0,
                        width: node_body(node, options),
                        height: node.height,
                    },
                );
                items.gaps.insert(node.id, 0.0);
                items.planned.insert(node.id, 0.0);
            }
        }
        let mut order: Vec<u32> = Vec::with_capacity(graph.nodes.len());
        let mut seen: HashSet<u32> = HashSet::new();
        let mut queue: VecDeque<u32> = VecDeque::from([graph.root_id]);
        while let Some(id) = queue.pop_front() {
            if !seen.insert(id) {
                continue;
            }
            order.push(id);
            queue.extend(children_of.get(&id).map(Vec::as_slice).unwrap_or(&[]));
        }
        order.extend(
            graph
                .nodes
                .iter()
                .map(|node| node.id)
                .filter(|id| !seen.contains(id)),
        );
        let mut nodes: IndexMap<u32, PlacedNode> = IndexMap::new();
        for id in order {
            let Some(rect) = items.rects.get(&id).copied() else {
                continue;
            };
            nodes.insert(
                id,
                PlacedNode {
                    node: get(id)?.clone(),
                    rect,
                    gap: items.gaps.get(&id).copied().unwrap_or(0.0),
                    layout_parent: graph.layout_parent.get(&id).copied(),
                },
            );
        }
        let edges = placed_edges(graph, &nodes, options)?;
        let bounds = bounds_of(&nodes.values().map(|node| node.rect).collect::<Vec<_>>());
        let planned_x: IndexMap<u32, f64> = nodes
            .keys()
            .map(|id| (*id, items.planned.get(id).copied().unwrap_or(0.0)))
            .collect();
        let node_size: IndexMap<u32, [f64; 2]> = graph
            .nodes
            .iter()
            .filter_map(|node| items.sizes.get(&node.id).map(|size| (node.id, *size)))
            .collect();
        let aggregate_points: Vec<[f64; 2]> = (0..input.aggregates.len())
            .map(|index| {
                items
                    .points
                    .get(&index)
                    .copied()
                    .unwrap_or([f64::NAN, f64::NAN])
            })
            .collect();
        Ok(RangeLayout {
            result: LayoutResult {
                nodes,
                edges,
                bounds,
                planned_x,
                flextree_params: FlextreeParams {
                    node_size,
                    spacing: self.spacing_calls,
                },
            },
            rooms: self.rooms,
            aggregate_points,
            dropped: self.dropped,
        })
    }
}

// 同じ枠に並ぶ集約点の間隔 (丸の直径 6 より広く、丸が触れ合わない)
const POINT_GAP: f64 = 8.0;

// 集約点を、場所の升目で引く表。升の大きさは POINT_GAP の 2 倍なので、POINT_GAP より近い点は隣の升までにいる
struct PointGrid(HashMap<[i64; 2], Vec<(usize, [f64; 2])>>);

impl PointGrid {
    fn new(points: &IndexMap<usize, [f64; 2]>) -> Self {
        let mut grid = PointGrid(HashMap::new());
        for (&index, &point) in points {
            grid.add(index, point);
        }
        grid
    }

    fn add(&mut self, index: usize, point: [f64; 2]) {
        self.0
            .entry(Self::cell(point))
            .or_default()
            .push((index, point));
    }

    fn cell(point: [f64; 2]) -> [i64; 2] {
        point.map(|at| (at / (POINT_GAP * 2.0)).floor() as i64)
    }

    // point のまわりの升の点。POINT_GAP より近い点を全部含む
    fn near(&self, point: [f64; 2]) -> impl Iterator<Item = (usize, [f64; 2])> + '_ {
        let [column, row] = Self::cell(point);
        let around = |at: i64| at.saturating_sub(1)..=at.saturating_add(1);
        around(column)
            .flat_map(move |column| around(row).map(move |row| [column, row]))
            .filter_map(|cell| self.0.get(&cell))
            .flatten()
            .copied()
    }
}
// 集約点を深さの方向へずらす幅の上限。枠の外の通り道も同じ幅だけ枠の辺へ寄せるので、上から下の gutter 20 のうち、
// 枠の辺から 8 を残す
const POINT_DEPTH_SPAN: f64 = 12.0;

// 枠に置く集約の組を、枠と集約点を置く側 (集約点のいる範囲の兄弟の方向の軸) ごとに分けたもの。中は組の添字の順
fn points_by_side(
    ranges: &RangeTree,
    aggregates: &[JoinAggregate],
) -> IndexMap<(usize, usize), Vec<usize>> {
    let mut sides: IndexMap<(usize, usize), Vec<usize>> = IndexMap::new();
    for (index, aggregate) in aggregates.iter().enumerate() {
        if let Some(frame) = aggregate.frame {
            let axis = along_axis(ranges.ranges[aggregate.point_range].direction);
            sides.entry((frame, axis)).or_default().push(index);
        }
    }
    sides
}

// wanted (昇順) の近くで間を gap 以上あけ、low から high に収めた位置。近すぎる値は、まとまりの真ん中を保って両側へ開く。
// 収まらなければ low から high を等しく分ける
fn spread(wanted: &[f64], gap: f64, [low, high]: [f64; 2]) -> Vec<f64> {
    let last = wanted.len().saturating_sub(1) as f64;
    let gap = gap.min((high - low).max(0.0) / last);
    // 先頭からの間隔のぶんを引いて、昇順でない隣どうしを平均でまとめる (合計と数)
    let mut runs: Vec<(f64, usize)> = Vec::new();
    for (index, value) in wanted.iter().enumerate() {
        let mut run = (value - gap * index as f64, 1);
        while let Some(&(sum, count)) = runs.last()
            && sum / count as f64 > run.0 / run.1 as f64
        {
            run = (run.0 + sum, run.1 + count);
            runs.pop();
        }
        runs.push(run);
    }
    runs.iter()
        .flat_map(|&(sum, count)| std::iter::repeat_n(sum / count as f64, count))
        .enumerate()
        .map(|(index, value)| value.min(high - gap * last).max(low) + gap * index as f64)
        .collect()
}

// 値の最小と最大の中点。空なら 0
fn middle(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let low = values.iter().copied().fold(f64::INFINITY, f64::min);
    let high = values.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    (low + high) / 2.0
}

// ---- 線の端と集約の経路 ----

/// directed_edges の入力。outlines は finish_directed で直したあとの枠の outline (frames の添字ごと)
pub struct EdgeInput<'a> {
    pub graph: &'a VisibleGraph,
    /// graph の layout_children_of
    pub children_of: &'a IndexMap<u32, Vec<u32>>,
    pub options: &'a LayoutOptions,
    pub nodes: &'a IndexMap<u32, PlacedNode>,
    pub outlines: &'a [Option<Rect>],
    pub ranges: &'a RangeTree,
    /// ranges の frame が指す枠 (描く枠のあとに見えない枠) と、その箱
    pub frames: &'a [Frame],
    pub blocks: &'a FrameBlocks,
    pub aggregates: &'a [JoinAggregate],
    /// 集約の組の添字ごとの集約点 (RangeLayout.aggregate_points)
    pub points: &'a [[f64; 2]],
}

// 隣り合う兄弟の辺が接するとみなす許容
pub(super) const SIBLING_TOL: f64 = 0.5;
// 兄弟の外を回る集約の 1 本の途中の点と、兄弟の列の間
pub(super) const SIBLING_CLEARANCE: f64 = 8.0;

// ノードの矩形と下線の高さ (矩形の下の辺 + そのノードの深さの線の太さ / 2)
fn underline_of(input: &EdgeInput, id: u32) -> Result<(Rect, f64), LayoutError> {
    let PlacedNode { rect, node, .. } = input.nodes.get(&id).ok_or_else(|| LayoutError {
        message: format!("配置されていないノード: {id}"),
    })?;
    let y = rect.y + rect.height + input.options.line_width.at(node.depth) / 2.0;
    Ok((*rect, y))
}

// 描く側の開閉の丸の半径と、上から下の範囲で丸の中心を下線から下げる割合 (描く側と同じ値)
pub(super) const FOLD_RADIUS: f64 = 6.0;
pub(super) const FOLD_HANG: f64 = 0.7;

// 描く側が開閉の丸を描くノード (Markdown の子を持つ: 閉じているか、見えている子がいる)
pub(super) fn fold_owners(graph: &VisibleGraph) -> HashSet<u32> {
    graph
        .nodes
        .iter()
        .filter(|node| node.folded)
        .map(|node| node.id)
        .chain(graph.nodes.iter().filter_map(|node| node.tree_parent))
        .collect()
}

// 線が出る点: LR は下線の右端、TB は下線の中央。TB で始点が上から下の範囲にいて開閉の丸を持てば、
// 下線の中央の下に下げた開閉の丸の下の端
fn exit_point(
    input: &EdgeInput,
    folds: &HashSet<u32>,
    id: u32,
    direction: Direction,
) -> Result<[f64; 2], LayoutError> {
    let (rect, y) = underline_of(input, id)?;
    Ok(match direction {
        Direction::Lr => [rect.x + rect.width, y],
        Direction::Tb if folds.contains(&id) && input.ranges.direction_of(id) == Direction::Tb => [
            rect.x + rect.width / 2.0,
            y + FOLD_RADIUS * FOLD_HANG + FOLD_RADIUS,
        ],
        Direction::Tb => [rect.x + rect.width / 2.0, y],
    })
}

// 線が入る点: LR は下線の左端、TB は上の辺の中央
fn entry_point(input: &EdgeInput, id: u32, direction: Direction) -> Result<[f64; 2], LayoutError> {
    let (rect, y) = underline_of(input, id)?;
    Ok(match direction {
        Direction::Lr => [rect.x, y],
        Direction::Tb => [rect.x + rect.width / 2.0, rect.y],
    })
}

// 上へ戻る線: 上から下の線で、終点の矩形の下の辺が始点の矩形の上の辺より上にあるもの。
// 始点の上の辺の中央から出て、終点の下線の中央 (開閉の丸を持てば丸の下の端) へ下から入る
fn goes_up(
    input: &EdgeInput,
    source: u32,
    target: u32,
    direction: Direction,
) -> Result<bool, LayoutError> {
    if direction != Direction::Tb {
        return Ok(false);
    }
    let (from, _) = underline_of(input, source)?;
    let (to, _) = underline_of(input, target)?;
    Ok(bottom(&to) < from.y)
}

// 兄弟の右の外を回る線の相手になるノードなら、自分と上の兄弟の列の [いちばん上の辺の y, いちばん右の辺の x]。
// 左から右の範囲にいて、同じ配置上の親の兄弟が真上にいる (下の辺が自分の上の辺より上で、横の範囲が重なる) ノード
fn upper_siblings_column(lookup: &PlacedLookup, id: u32) -> Result<Option<[f64; 2]>, LayoutError> {
    let input = lookup.input;
    if input.ranges.direction_of(id) != Direction::Lr {
        return Ok(None);
    }
    let (rect, _) = underline_of(input, id)?;
    let above = Extent {
        across: Extent::of(&rect).across,
        down: [f64::NEG_INFINITY, rect.y + SIBLING_TOL],
    };
    Ok(lookup
        .siblings_near(id, &above)
        .into_iter()
        .filter(|upper| {
            bottom(upper) <= rect.y + SIBLING_TOL
                && right(upper).min(right(&rect)) - upper.x.max(rect.x) > 0.0
        })
        .map(|upper| [upper.y, right(&upper).max(right(&rect))])
        .reduce(|a, b| [a[0].min(b[0]), a[1].max(b[1])]))
}

// 兄弟の右の外を回る線と、後ろへ戻る線の終点の端: 下線の右の端
fn underline_right_end(input: &EdgeInput, id: u32) -> Result<[f64; 2], LayoutError> {
    let (rect, y) = underline_of(input, id)?;
    Ok([rect.x + rect.width, y])
}

// 後ろへ戻る線: 左から右の線で、終点の矩形の右の辺が始点の矩形の左の辺より左にあり、
// 両端のどちらかが上から下の範囲にいるもの。始点の下線の左の端から出て、終点の下線の右の端へ右から入る
fn goes_back(
    input: &EdgeInput,
    source: u32,
    target: u32,
    direction: Direction,
) -> Result<bool, LayoutError> {
    let top_down = |id: u32| input.ranges.direction_of(id) == Direction::Tb;
    if direction != Direction::Lr || !(top_down(source) || top_down(target)) {
        return Ok(false);
    }
    let (from, _) = underline_of(input, source)?;
    let (to, _) = underline_of(input, target)?;
    Ok(right(&to) < from.x)
}

/// 兄弟か、別の枠の見出しの下を回る線の、間のノード。描く側がこのノードの下線の下に通り道を置く。
/// 間のノードがいる線だけの一覧で、線の端 (PlacedEdge の source / target) は変えない。
/// 集約の 1 本が行き先の兄弟の下を回るときは、組の最初の線の添字で 1 件だけ並べ、source は空にする。
/// source と target には、兄弟と並ぶ内側の枠の見出しも、線が当たるものだけ入る
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeUnderSiblings {
    /// 結果の edges の添字
    pub edge: usize,
    /// 始点と終点の間にいる、始点の兄弟
    pub source: Vec<u32>,
    /// 始点と終点の間にいる、終点の兄弟
    pub target: Vec<u32>,
    /// 始点と終点の間で下を渡る、別の枠の見出し。始点から終点への順で、空なら JSON から省く
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub headings: Vec<UnderHeading>,
}

/// 横に並ぶ兄弟。same は同じ範囲にいるもの (下線が線の端の高さにあるので、線は必ず下を回る)。
/// inner は内側の範囲にいるもので、1 つずつ、一緒に横の並びをふさぐノードの組。枠の余白とラベルのぶん下がるので、線が当たるとは限らない
#[derive(Default)]
pub(super) struct Siblings {
    pub same: Vec<u32>,
    pub inner: Vec<Vec<u32>>,
}

// 上から下の範囲にいるノードの、横に並ぶ (同じ配置上の親で、縦の範囲が重なる) 兄弟のうち、x が low から high の間にいるもの。
// 配置上の親と向きだけで見ると、つないだ別の枠の兄弟も数えてしまうので、範囲が同じか、その内側であることも見る。
// 内側の範囲の兄弟は、枠ごと (ラベルの行を含む) で並びを見る
fn siblings_between(
    lookup: &PlacedLookup,
    id: u32,
    [low, high]: [f64; 2],
) -> Result<Siblings, LayoutError> {
    let input = lookup.input;
    let mut found = Siblings::default();
    if input.ranges.direction_of(id) != Direction::Tb {
        return Ok(found);
    }
    let (rect, _) = underline_of(input, id)?;
    let range = input.ranges.innermost_of(id);
    let within = |body: &Rect| {
        bottom(body).min(bottom(&rect)) - body.y.max(rect.y) > 0.0
            && body.x >= low - SIBLING_TOL
            && right(body) <= high + SIBLING_TOL
    };
    for (other, beside) in lookup.siblings_in(id, range) {
        let Some(path) = path_within(input.ranges, other, range) else {
            continue;
        };
        let Some(&inner) = path.last() else {
            if within(&beside) {
                found.same.push(other);
            }
            continue;
        };
        let members = blocking_with(lookup, other, range);
        let outline = input.ranges.ranges[inner]
            .frame
            .and_then(|frame| input.outlines.get(frame).copied().flatten());
        let body = match outline {
            Some(outline) => Rect {
                y: outline.y - LABEL_HEIGHT,
                height: outline.height + LABEL_HEIGHT,
                ..outline
            },
            None => members
                .iter()
                .filter_map(|id| Some(input.nodes.get(id)?.rect))
                .fold(beside, |all, rect| union(&all, &rect)),
        };
        if within(&body) {
            found.inner.push(members);
        }
    }
    Ok(found)
}

// ノードのいちばん内側の範囲から、range のすぐ内側の範囲まで (内側から順)。range の中にいなければ None
fn path_within(ranges: &RangeTree, id: u32, range: usize) -> Option<Vec<usize>> {
    let mut path = Vec::new();
    let mut at = ranges.innermost_of(id);
    while at != range {
        path.push(at);
        at = ranges.ranges[at].parent?;
    }
    Some(path)
}

/// range の中で、ノードと一緒に横の並びをふさぐノード: range より内側に左から右の範囲があれば、
/// いちばん外のその範囲のノード全部。なければそのノードだけ
pub(super) fn blocking_with(lookup: &PlacedLookup, id: u32, range: usize) -> Vec<u32> {
    let ranges = lookup.input.ranges;
    let sideways = path_within(ranges, id, range).and_then(|path| {
        path.into_iter()
            .rev()
            .find(|&inner| ranges.ranges[inner].direction == Direction::Lr)
    });
    match sideways {
        Some(inner) => lookup.nodes_in(inner).to_vec(),
        None => vec![id],
    }
}

fn union(a: &Rect, b: &Rect) -> Rect {
    let (x, y) = (a.x.min(b.x), a.y.min(b.y));
    Rect {
        x,
        y,
        width: right(a).max(right(b)) - x,
        height: bottom(a).max(bottom(b)) - y,
    }
}

/// directed_edges の線のうち、兄弟か別の枠の見出しの下を回る線と間のノード (edges の順)。中継点を持つ線と、集約点へ入る線は当てない
/// (集約点から行き先への 1 本は、左から右へ進んで行き先の兄弟の下を回るものだけ)。
/// 始点の側と終点の側の兄弟の列が線の進む順に並ばない線は、列と列の間を通れないので当てない (曲線 1 本で描く)
pub fn edges_under_siblings(
    input: &EdgeInput,
    edges: &[PlacedEdge],
) -> Result<Vec<EdgeUnderSiblings>, LayoutError> {
    let mut found = Vec::new();
    // 下を回る相手は上から下の範囲の見出しだけ
    if !input
        .ranges
        .ranges
        .iter()
        .any(|range| range.direction == Direction::Tb)
    {
        return Ok(found);
    }
    let folds = fold_owners(input.graph);
    let headings = Headings::new(input, &folds);
    for (index, placed) in edges.iter().enumerate() {
        if let Some(aggregate) = placed.aggregate.map(|index| &input.aggregates[index])
            && aggregate.edges.first() == Some(&index)
        {
            let target = siblings_under_trunk(input, &headings, aggregate, placed)?;
            let headings = headings_under_trunk(input, &headings, aggregate, placed, &target);
            if !target.is_empty() || !headings.is_empty() {
                found.push(EdgeUnderSiblings {
                    edge: index,
                    source: Vec::new(),
                    target,
                    headings,
                });
            }
        }
        if placed.direction != Some(Direction::Lr)
            || placed.aggregate.is_some()
            || placed.points.is_some()
        {
            continue;
        }
        let back = goes_back(input, placed.edge.source, placed.edge.target, Direction::Lr)?;
        let between = if back {
            [placed.target[0], placed.source[0]]
        } else {
            [placed.source[0], placed.target[0]]
        };
        let ahead = if back { -1.0 } else { 1.0 };
        let [source_id, target_id] = [placed.edge.source, placed.edge.target];
        let from = drawn_end(input, source_id, placed.source);
        let to = drawn_end(input, target_id, placed.target);
        let source = siblings_between(&headings.lookup, source_id, between)?;
        let source = headings.row_beside(source_id, source, [from, to], ahead);
        let start = headings.gate(source_id, &source, from, ahead, to[0]);
        let target = siblings_between(&headings.lookup, target_id, between)?;
        let target = headings.row_beside(target_id, target, [to, start], -ahead);
        let (before, after) = if back {
            (&target, &source)
        } else {
            (&source, &target)
        };
        if right_of(&rects_of(input, before)) > left_of(&rects_of(input, after)) {
            continue;
        }
        let end = headings.gate(target_id, &target, to, -ahead, start[0]);
        let headings = headings.under(&Course {
            start,
            end,
            ranges: [source_id, target_id].map(|id| input.ranges.innermost_of(id)),
            ahead,
            beside_texts: !source.is_empty() || !target.is_empty(),
        });
        if !(source.is_empty() && target.is_empty() && headings.is_empty()) {
            found.push(EdgeUnderSiblings {
                edge: index,
                source,
                target,
                headings,
            });
        }
    }
    Ok(found)
}

// 描く側での線の端: 高さが、下線の太さを足さない矩形の下の辺になる
fn drawn_end(input: &EdgeInput, id: u32, end: [f64; 2]) -> [f64; 2] {
    let y = input.nodes.get(&id).map(|placed| bottom(&placed.rect));
    [end[0], y.unwrap_or(end[1])]
}

// 集約点から行き先への 1 本が下を渡る、別の枠の見出し。外が左から右の組だけ。枠の外の通り道からの 1 本は
// もう行き先の高さ (行き先の兄弟の下を回るなら、その通り道の高さ) を進むので横の直線で、ほかは集約点からの曲線で見る
fn headings_under_trunk(
    input: &EdgeInput,
    headings: &Headings,
    aggregate: &JoinAggregate,
    placed: &PlacedEdge,
    siblings: &[u32],
) -> Vec<UnderHeading> {
    let across = outer_direction(&headings.lookup.ranges, aggregate) == Direction::Lr;
    let Some(points) = placed.points.as_ref().filter(|_| across) else {
        return Vec::new();
    };
    let turning = placed.direction == Some(Direction::Tb);
    let from = points[if turning { 2 } else { 1 }];
    let entry = drawn_end(input, aggregate.target, placed.target);
    let end = headings.gate(aggregate.target, siblings, entry, -1.0, from[0]);
    headings.under(&Course {
        start: if turning { [from[0], end[1]] } else { from },
        end,
        ranges: [
            aggregate.point_range,
            input.ranges.innermost_of(aggregate.target),
        ],
        ahead: 1.0,
        beside_texts: !siblings.is_empty(),
    })
}

// 集約点から行き先への 1 本が下を回る、行き先の兄弟。placed は組の線 (points は [始点の端, 集約点, 経路の 2 点目以降])。
// 外が左から右の組だけ。枠の中が上から下なら枠の外の通り道 (経路の 2 点目) の x から、同じ向きなら集約点の x から左から右へ進む
fn siblings_under_trunk(
    input: &EdgeInput,
    headings: &Headings,
    aggregate: &JoinAggregate,
    placed: &PlacedEdge,
) -> Result<Vec<u32>, LayoutError> {
    let across = outer_direction(&headings.lookup.ranges, aggregate) == Direction::Lr;
    let Some(points) = placed.points.as_ref().filter(|_| across) else {
        return Ok(Vec::new());
    };
    let turning = placed.direction == Some(Direction::Tb);
    let from = points[if turning { 2 } else { 1 }];
    let end = drawn_end(input, aggregate.target, placed.target);
    let start = if turning { [from[0], end[1]] } else { from };
    siblings_before(input, headings, aggregate.target, start)
}

// start から左から右へ進んで行き先へ入る線が下を回る、行き先の兄弟
fn siblings_before(
    input: &EdgeInput,
    headings: &Headings,
    target: u32,
    start: [f64; 2],
) -> Result<Vec<u32>, LayoutError> {
    let entry = entry_point(input, target, Direction::Lr)?;
    let end = drawn_end(input, target, entry);
    let siblings = siblings_between(&headings.lookup, target, [start[0], entry[0]])?;
    Ok(headings.row_beside(target, siblings, [end, start], -1.0))
}

// 親を含まない箱へ入る線を並べるときの線の間隔
const ENTRY_FAN_GAP: f64 = 2.4;

// 親を含まずに兄弟だけを囲む箱 (根が 2 つ以上) で、外と違う向きの範囲になったもの。blocks の添字と範囲の向き
fn sibling_blocks(blocks: &FrameBlocks, tables: &RangeTables) -> Vec<(usize, Direction)> {
    let ranges = &tables.tree.ranges;
    let mut found = Vec::new();
    for (index, block) in blocks.blocks.iter().enumerate() {
        if block.roots.len() < 2 || block.parent.is_none() {
            continue;
        }
        let Some(range) = tables.range_of_frame(block.frame) else {
            continue;
        };
        let range = &ranges[range];
        let outer = range
            .parent
            .map_or(range.direction, |parent| ranges[parent].direction);
        if range.direction != outer {
            found.push((index, range.direction));
        }
    }
    found
}

// 親を含まない箱へ入る線を並べる帯 (メンバーの矩形の端から入口の側の枠の辺まで) の幅。
// 帯は入口の側の余白 (上から下の箱は上、左から右の箱は左) で、「本数 x 間隔」が入らなければそこまで広げる
fn fan_band(frame: &Frame, inner: Direction, count: usize) -> f64 {
    fan_padding(frame, inner).max(count as f64 * ENTRY_FAN_GAP)
}

// 帯の下限になる入口の側の余白。見えない枠は level を持たないので、level 0 の描く枠と同じ
fn fan_padding(frame: &Frame, inner: Direction) -> f64 {
    let padding = frame_padding(if frame.drawn() { frame.level } else { 0 });
    match inner {
        Direction::Tb => padding.top,
        Direction::Lr => padding.side,
    }
}

/// 帯を本来の余白より広げる描く枠と、帯の場所を取る見えない枠の FrameRoom (上から下の箱は top、左から右の箱は left)。
/// 見えない枠は余白を持たないので、帯の幅をいつも入れる
fn entry_fan_rooms(
    frames: &[Frame],
    blocks: &FrameBlocks,
    tables: &RangeTables,
    rooms: &mut [Option<FrameRoom>],
) {
    for (index, inner) in sibling_blocks(blocks, tables) {
        let block = &blocks.blocks[index];
        let frame = &frames[block.frame];
        let band = fan_band(frame, inner, block.roots.len());
        if frame.drawn() && band <= fan_padding(frame, inner) {
            continue;
        }
        let Some(slot) = rooms.get_mut(block.frame) else {
            continue;
        };
        let entry = slot.get_or_insert_with(FrameRoom::default);
        match inner {
            Direction::Tb => entry.top = band,
            Direction::Lr => entry.left = band,
        }
    }
}

// 兄弟の親から親を含まない箱の根へ入る木の線の [入口, 角, 入る点] を根ごとに。
// 入口は箱のメンバーの外接の左上の角の外で、枠の向きの方向には、描く枠は余白の半分、見えない枠は兄弟の間隔の半分だけ外。
// 枠の向きと直角の方向には、入口からの道のり (入口から角を経て入る点まで) が短い根ほどメンバーの側に、帯の中央を挟んで間隔ずつずらす。
// 上から下の箱は入口から根の上を横に渡って根の上の辺の中央へ下りる。左から右の箱は入口から根の左を縦に下りて根の左の辺 (下の辺の高さ) へ入る。
// 出る点から入口までは外の向きの曲線で描く (描く側が決める)
fn sibling_entry_routes(
    input: &EdgeInput,
    tables: &RangeTables,
) -> Result<HashMap<u32, [[f64; 2]; 3]>, LayoutError> {
    let mut routes = HashMap::new();
    for (index, inner) in sibling_blocks(input.blocks, tables) {
        let block = &input.blocks.blocks[index];
        let frame = &input.frames[block.frame];
        let rects: Vec<Rect> = frame
            .members
            .iter()
            .filter_map(|id| input.nodes.get(id).map(|placed| placed.rect))
            .collect();
        let (left, top) = (left_of(&rects), top_of(&rects));
        let (side, above) = if frame.drawn() {
            let padding = frame_padding(frame.level);
            (padding.side / 2.0, padding.top / 2.0)
        } else {
            let half = input.options.spacing_vertical / 2.0;
            (half, half)
        };
        let count = block.roots.len();
        let band = fan_band(frame, inner, count);
        // 帯の中央の入口と、各根の入る点
        let center = match inner {
            Direction::Tb => [left - side, top - band / 2.0],
            Direction::Lr => [left - band / 2.0, top - above],
        };
        let mut ends: Vec<(usize, u32, [f64; 2], f64)> = Vec::with_capacity(count);
        for (order, &root) in block.roots.iter().enumerate() {
            let (rect, _) = underline_of(input, root)?;
            let end = match inner {
                Direction::Tb => [rect.x + rect.width / 2.0, rect.y],
                Direction::Lr => [rect.x, rect.y + rect.height],
            };
            let length = (end[0] - center[0]).abs() + (end[1] - center[1]).abs();
            ends.push((order, root, end, length));
        }
        ends.sort_by(|a, b| a.3.total_cmp(&b.3).then(a.0.cmp(&b.0)));
        let middle = (count as f64 - 1.0) / 2.0;
        for (rank, &(_, root, end, _)) in ends.iter().enumerate() {
            // メンバーの側へのずれ (近い根ほど大きい)
            let shift = (middle - rank as f64) * ENTRY_FAN_GAP;
            let route = match inner {
                Direction::Tb => {
                    let gate = [center[0], center[1] + shift];
                    [gate, [end[0], gate[1]], end]
                }
                Direction::Lr => {
                    let gate = [center[0] + shift, center[1]];
                    [gate, [gate[0], end[1]], end]
                }
            };
            routes.insert(root, route);
        }
    }
    Ok(routes)
}

/// 集約点から行き先への 1 本の向き (PlacedAggregate.outer)。frame があれば frame の範囲と行き先を含むいちばん内側の範囲の向き、
/// なければ集約点のいる範囲の向き
pub fn aggregate_outer(ranges: &RangeTree, aggregate: &JoinAggregate) -> Direction {
    outer_direction(&RangeTables::new(ranges), aggregate)
}

fn outer_direction(tables: &RangeTables, aggregate: &JoinAggregate) -> Direction {
    let ranges = &tables.tree.ranges;
    let inner = ranges[aggregate.point_range].direction;
    let Some(frame) = aggregate.frame else {
        return inner;
    };
    let frame_range = tables
        .range_of_frame(frame)
        .unwrap_or(aggregate.point_range);
    let target_range = tables.tree.innermost_of(aggregate.target);
    ranges[tables.common(frame_range, target_range)].direction
}

// 同じ枠の同じ側に並ぶ集約点のうち、いちばん枠の辺の側にある点から、この組の点までの深さの差 (点が 1 つなら 0)
fn point_depth_shift(lookup: &PlacedLookup, aggregate: &JoinAggregate, point: [f64; 2]) -> f64 {
    let direction = lookup.input.ranges.ranges[aggregate.point_range].direction;
    let axis = along_axis(direction);
    (lookup.deepest_point(aggregate.frame, axis) - point[1 - axis]).max(0.0)
}

// 向きが変わらない集約 (枠がないか、枠の中と外の向きが同じ) の経路。行き先の兄弟が間にいなければ直線の 2 点、
// いれば集約しない線と同じ決まりで、上から下なら列の右の外を下りて下線の右の端へ、左から右なら兄弟の下を渡って下線の左の端へ入る
fn straight_route(
    input: &EdgeInput,
    headings: &Headings,
    target: u32,
    point: [f64; 2],
    outer: Direction,
) -> Result<Vec<[f64; 2]>, LayoutError> {
    let entry = entry_point(input, target, outer)?;
    Ok(match outer {
        Direction::Tb => match upper_siblings_column(&headings.lookup, target)? {
            Some([top, edge]) if point[1] <= top => {
                let end = underline_right_end(input, target)?;
                let x = edge + SIBLING_CLEARANCE;
                vec![point, [x, top], [x, end[1]], end]
            }
            _ => vec![point, entry],
        },
        Direction::Lr => {
            let beside = rects_of(input, &siblings_before(input, headings, target, point)?);
            if beside.is_empty() {
                vec![point, entry]
            } else {
                let y = under_siblings_y(input, target, &beside)?;
                let near = (right_of(&beside) + entry[0]) / 2.0;
                vec![
                    point,
                    [left_of(&beside), y],
                    [near, y],
                    [near, entry[1]],
                    entry,
                ]
            }
        }
    })
}

fn rects_of(input: &EdgeInput, ids: &[u32]) -> Vec<Rect> {
    ids.iter()
        .filter_map(|id| input.nodes.get(id).map(|placed| placed.rect))
        .collect()
}

// 行き先と間の兄弟の下線の下を渡る高さの目安
fn under_siblings_y(input: &EdgeInput, target: u32, beside: &[Rect]) -> Result<f64, LayoutError> {
    let (target, _) = underline_of(input, target)?;
    Ok(bottom_of(beside).max(bottom(&target)) + SIBLING_CLEARANCE)
}

// 集約点から行き先の入る点までの経路。向きが同じか枠がなければ straight_route、
// 違えば枠の outline の外の gutter (spacing_depth(outer) / 2) を通る 4 点。同じ枠に並ぶ点を深さの方向へずらした組は、
// gutter も同じだけ枠の辺へ寄せる (違う組の 1 本どうしが同じ線の上に重ならず、行き先の矢じりにも近づかない)。
// gutter から行き先までの間に行き先の兄弟がいれば、集約しない線と同じ決まりで兄弟の外を回る:
// 左から右の列なら列の右の外を下りて下線の右の端へ、上から下の行なら兄弟の下を渡って下線の左の端へ入る。
// 途中の点は文字を通らない目安で、描く線の形は描く側が決める
fn aggregate_route(
    input: &EdgeInput,
    headings: &Headings,
    aggregate: &JoinAggregate,
    point: [f64; 2],
    inner: Direction,
    outer: Direction,
) -> Result<Vec<[f64; 2]>, LayoutError> {
    let entry = entry_point(input, aggregate.target, outer)?;
    let outline = aggregate
        .frame
        .and_then(|frame| input.outlines.get(frame).copied().flatten());
    let Some(outline) = outline.filter(|_| inner != outer) else {
        return straight_route(input, headings, aggregate.target, point, outer);
    };
    let gutter = spacing_depth(outer, input.options) / 2.0
        - point_depth_shift(&headings.lookup, aggregate, point);
    Ok(match outer {
        // 枠の中は左から右、外は上から下: 枠の下へ出て、行き先の中央の x まで横に渡り、上から入る
        Direction::Tb => {
            let y = bottom(&outline) + gutter;
            match upper_siblings_column(&headings.lookup, aggregate.target)? {
                Some([top, edge]) if y <= top => {
                    let end = underline_right_end(input, aggregate.target)?;
                    let x = edge + SIBLING_CLEARANCE;
                    vec![point, [point[0], y], [x, y], [x, end[1]], end]
                }
                _ => vec![point, [point[0], y], [entry[0], y], entry],
            }
        }
        // 枠の中は上から下、外は左から右: 枠の右へ出て、行き先の下線の高さまで縦に渡り、左から入る
        Direction::Lr => {
            let x = right(&outline) + gutter;
            let end = drawn_end(input, aggregate.target, entry);
            let beside = rects_of(
                input,
                &siblings_before(input, headings, aggregate.target, [x, end[1]])?,
            );
            if beside.is_empty() {
                vec![point, [x, point[1]], [x, entry[1]], entry]
            } else {
                let y = under_siblings_y(input, aggregate.target, &beside)?;
                let near = (right_of(&beside) + entry[0]) / 2.0;
                vec![
                    point,
                    [x, point[1]],
                    [x, y],
                    [near, y],
                    [near, entry[1]],
                    entry,
                ]
            }
        }
    })
}

/// 向きつきの経路の線と集約。graph.edges と同じ順の PlacedEdge と、集約の組と同じ順の PlacedAggregate。
/// 線の向きは両端を含むいちばん内側の範囲の向き。集約した線だけは集約点のいる範囲の向き (inner) で出て、
/// points は [始点の端, 集約点, route の 2 点目以降]、target は行き先の入る点
pub fn directed_edges(
    input: &EdgeInput,
) -> Result<(Vec<PlacedEdge>, Vec<PlacedAggregate>), LayoutError> {
    let ranges = input.ranges;
    let folds = fold_owners(input.graph);
    let headings = Headings::new(input, &folds);
    let tables = &headings.lookup.ranges;
    let sibling_routes = sibling_entry_routes(input, tables)?;
    let mut placed_aggregates: Vec<PlacedAggregate> = Vec::with_capacity(input.aggregates.len());
    let mut member_of: HashMap<usize, usize> = HashMap::new();
    for (index, aggregate) in input.aggregates.iter().enumerate() {
        let point = input
            .points
            .get(index)
            .copied()
            .unwrap_or([f64::NAN, f64::NAN]);
        let inner = ranges.ranges[aggregate.point_range].direction;
        let outer = outer_direction(tables, aggregate);
        let route = aggregate_route(input, &headings, aggregate, point, inner, outer)?;
        for &edge in &aggregate.edges {
            member_of.insert(edge, index);
        }
        placed_aggregates.push(PlacedAggregate {
            key: aggregate.key.clone(),
            target: aggregate.target,
            sources: aggregate.sources.clone(),
            edges: aggregate.edges.clone(),
            common_parent: aggregate.common_parent,
            frame: aggregate.frame,
            inner,
            outer,
            point,
            route,
        });
    }
    let edges = input
        .graph
        .edges
        .iter()
        .enumerate()
        .map(|(index, edge)| {
            let is_layout_link = input.graph.layout_parent.get(&edge.target) == Some(&edge.source);
            if let Some(&a) = member_of.get(&index) {
                let aggregate = &placed_aggregates[a];
                let source = exit_point(input, &folds, edge.source, aggregate.inner)?;
                let mut points = Vec::with_capacity(aggregate.route.len() + 1);
                points.push(source);
                points.extend(aggregate.route.iter().copied());
                return Ok(PlacedEdge {
                    edge: edge.clone(),
                    source,
                    target: *aggregate.route.last().unwrap_or(&aggregate.point),
                    is_layout_link,
                    points: Some(points),
                    direction: Some(aggregate.inner),
                    aggregate: Some(a),
                });
            }
            let common = tables.common(
                ranges.innermost_of(edge.source),
                ranges.innermost_of(edge.target),
            );
            let direction = ranges.ranges[common].direction;
            // 兄弟の親から親を含まない箱の根へ入る木の線は、外の向きで出て箱の向きで入る
            let entering = sibling_routes
                .get(&edge.target)
                .filter(|_| edge.kind == VisibleEdgeKind::Tree && is_layout_link);
            if let Some(&[gate, corner, end]) = entering {
                let source = exit_point(input, &folds, edge.source, direction)?;
                return Ok(PlacedEdge {
                    edge: edge.clone(),
                    source,
                    target: end,
                    is_layout_link,
                    points: Some(vec![source, gate, corner, end]),
                    direction: Some(direction),
                    aggregate: None,
                });
            }
            // 左から右の範囲で上に兄弟がいるノードへ入る線と、そこから上へ戻る線は、兄弟の右の外を回って下線の右の端で出入りする
            // (上の兄弟の列の上の辺より、もう一方の端が上にあるときだけ)。後ろへ戻る線は左右を入れ替えた端 (下線の左の端から右の端へ)
            let (source, target) = if goes_up(input, edge.source, edge.target, direction)? {
                let target_point = exit_point(input, &folds, edge.target, direction)?;
                let source_point = match upper_siblings_column(&headings.lookup, edge.source)? {
                    Some([top, _]) if target_point[1] <= top => {
                        underline_right_end(input, edge.source)?
                    }
                    _ => entry_point(input, edge.source, direction)?,
                };
                (source_point, target_point)
            } else if goes_back(input, edge.source, edge.target, direction)? {
                (
                    entry_point(input, edge.source, direction)?,
                    underline_right_end(input, edge.target)?,
                )
            } else {
                let source_point = exit_point(input, &folds, edge.source, direction)?;
                let upper = match direction {
                    Direction::Tb => upper_siblings_column(&headings.lookup, edge.target)?,
                    Direction::Lr => None,
                };
                let target_point = match upper {
                    Some([top, _]) if source_point[1] <= top => {
                        underline_right_end(input, edge.target)?
                    }
                    _ => entry_point(input, edge.target, direction)?,
                };
                (source_point, target_point)
            };
            Ok(PlacedEdge {
                edge: edge.clone(),
                source,
                target,
                is_layout_link,
                points: None,
                direction: Some(direction),
                aggregate: None,
            })
        })
        .collect::<Result<Vec<_>, LayoutError>>()?;
    Ok((edges, placed_aggregates))
}
