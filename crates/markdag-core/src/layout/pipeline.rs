// 原文: src/view/view.ts (2026-09-24) の update の配置の流れ (944-978 行)。出力の形は scripts/judge/harness.ts の layoutFor
// view の配置の流れを 1 関数にしたもの (DESIGN (d)。やり直しの単位で、manifest の表の外。規則書 4 章のモジュールの木にある。A-171)。
// 射影 → 枠 → 配置を行う。枠のない文書は旧の 1 回の配置そのまま。
// 枠のある文書は、1 つの矩形のまとまりにできる枠を配置の木の箱にして (layout_graph_framed)、枠どうしとメンバーでないノードが
// 重ならない形で置く。まとまりにできない枠 (loose) があるときだけ、前回の結果の張り出しのぶん loose の枠の間隔を空けて配置を繰り返し、
// 入り込みが 0 の回で止め、0 にならなければ入り込み、面積、早さの順で一番よい回を採る (Q4-b)。
// 箱にした枠の余白は箱の大きさに入っているので、ExtraSpacing (between) に渡すのは loose の枠だけ (二重にしない)。
// layoutOverride (利用者の関数) の経路と、折りたたみの状態 (initialFold、visibleIds) は JS の view に残る (DESIGN (d))。
use std::cell::OnceCell;
use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, HashSet};

use indexmap::{IndexMap, IndexSet};
use serde::{Deserialize, Serialize};

use crate::layout::aggregate::{
    JoinAggregate, PlacedAggregate, assign_aggregate_frames, assign_anchors, assign_point_ranges,
    join_aggregates, place_after_common_parent_unless,
};
use crate::layout::frames::{
    Frame, FrameBlocks, LABEL_HEIGHT, compute_frames, compute_frames_directed, frame_blocks,
    frame_outline, frame_padding, frame_spacing, hidden_frames,
};
use crate::layout::layout::{
    ExtraSpacing, LAYOUT_DEFAULTS, LayoutOptions, LayoutResult, PlacedEdge, PlacedNode,
    SpacingCall, check_layout_options, layout_children_of, layout_graph_framed_from,
    layout_graph_from, layout_predecessors,
};
use crate::layout::layout_tree::SubtreeSpans;
use crate::layout::member_sets::{Holders, SetRelations};
use crate::layout::nearby_frames::NearbyFrames;
use crate::layout::placement::placement_tree;
use crate::layout::project::{VisibleEdge, VisibleEdgeKind, VisibleGraph, project};
use crate::layout::push::{
    Floors, Limits, Movable, Quality, RangeSlot, Settled, Steps, node_lifts, node_widenings,
    settle, slot_lifts, slot_widenings,
};
use crate::layout::range_tables::RangeTables;
use crate::layout::ranges::{
    DirectionRange, FrameRoom, RangeInput, RangeLayout, RangeTree, bottom, box_outline,
    direction_ranges, layout_ranges, outer_direction, outlines_around, right,
};
use crate::layout::rect_index::{Extent, LARGEST_EXACT, RectIndex};
use crate::layout::routing::entry_rooms::{EntryRooms, has_mixed_arrows};
use crate::layout::routing::reach::unreached_lines;
use crate::layout::routing::{
    Arranged, FrameEntry, Routing, RoutingInput, Scene, Shortage, check_routing_input,
    frame_entries, route_lines, route_with_shortages,
};
use crate::types::{Direction, GroupDef, LayoutError, LayoutInput, Rect};

/// 原文: view.ts の MAX_LAYOUT_PASSES (審判の harness も同じ値)。枠のある文書で配置を繰り返す上限
pub const MAX_LAYOUT_PASSES: usize = 4;

/// 枠と、採った回の矩形から作った枠の矩形 (harness の `{ ...frame, outline: frameOutline(frame, rects) }`)。
/// 箱にした枠とメンバーを一部共有する loose の枠の outline は、交差が見えるようずらした後の値 (E-1)
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutDocumentFrame {
    #[serde(flatten)]
    pub frame: Frame,
    /// 矩形のあるメンバーが 1 つもなければ null
    pub outline: Option<Rect>,
    /// 集約点の場所と、親を含まない箱へ入る線の帯のために広げた量。広げた枠だけ
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub room: Option<FrameRoom>,
}

/// layout_document の戻り値 (DESIGN (b) の mdag_layout_document の出力。審判の layout と同じ欄、folded は入力側なので持たない)。
/// 配置の木の親は、箱の出口へ移したノードと後戻りしたノードで graph.layoutParent と違う
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutDocumentResult {
    /// 射影の結果。向きつきの経路では、集約の行き先の配置上の親を付け替えた後
    pub graph: VisibleGraph,
    /// 外側の枠が先 (compute_frames の順)
    pub frames: Vec<LayoutDocumentFrame>,
    /// 採った回の配置。並びは配置上の親子 (L0) を根から幅優先にたどった順
    #[serde(with = "crate::model::util::pairs")]
    pub rects: IndexMap<u32, Rect>,
    #[serde(with = "crate::model::util::pairs::f64_values")]
    pub gaps: IndexMap<u32, f64>,
    pub edges: Vec<PlacedEdge>,
    pub bounds: Rect,
    #[serde(with = "crate::model::util::pairs::f64_values")]
    pub planned_x: IndexMap<u32, f64>,
    #[serde(with = "crate::model::util::pairs::f64_pair_values")]
    pub node_size: IndexMap<u32, [f64; 2]>,
    /// 採った回 (1 始まり)。枠のない文書と、まとまりにできない枠のない文書では 1
    pub passes: usize,
    /// 採った回に flextree が呼んだ spacing の組と値 (枠の余白を含む合計)。境界の JSON には出さない (A-169)
    #[serde(skip)]
    pub spacing: Vec<SpacingCall>,
    /// 見えているノードごとの、いちばん内側の範囲の向き。向きつきの経路だけ (ほかの図では空で、JSON から省く)
    #[serde(
        default,
        skip_serializing_if = "IndexMap::is_empty",
        with = "crate::model::util::pairs"
    )]
    pub node_directions: IndexMap<u32, Direction>,
    /// 集約 (集約の組と同じ順)。空なら JSON から省く
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aggregates: Vec<PlacedAggregate>,
    /// 線の道筋と、枠の入口
    pub routing: Routing,
}

/// 枠のうち、配置の木の箱にした数と、まとまりにできなかった (loose) 数。
/// 境界の JSON と公開 API には出さず、試験と棚卸しの道具が layout_document_with_counts から読む (設計 7 章の出口の案 1)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameBoxCounts {
    pub boxed: usize,
    pub loose: usize,
}

/// 原文: view.ts の update のうち layoutOverride が null の経路 (944-978 行)。layout_document_with_counts の前半を返す。
/// options が None なら LAYOUT_DEFAULTS、max_passes が None なら MAX_LAYOUT_PASSES (規則 2.6 の既定の引数)
pub fn layout_document(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    options: Option<LayoutOptions>,
    max_passes: Option<usize>,
) -> Result<LayoutDocumentResult, LayoutError> {
    let routing = RoutingInput::default();
    layout_document_with_routing(input, groups, groups_of, options, max_passes, &routing)
}

/// layout_document に、線の道筋のための入力を足したもの。extra_lines は矩形を変えない。測った題の高さと描かない根は、
/// 行き先へ線が着けるかの調べに使うので、着けない行き先を右へ送るかどうかだけが変わりうる
pub fn layout_document_with_routing(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    options: Option<LayoutOptions>,
    max_passes: Option<usize>,
    routing: &RoutingInput,
) -> Result<LayoutDocumentResult, LayoutError> {
    check_routing_input(routing)?;
    lay_out(input, groups, groups_of, options, max_passes, routing).map(|(result, _)| result)
}

/// 並べ終えたノードと枠の矩形をそのまま使い、線の道筋だけを求める (並べた場所を差し替えたとき)。
/// input、groups、groups_of、options は layout_document に渡すものと同じ。rects にないノードの線は引かない。
/// outlines は、layout_document の結果の frames と同じ並びの枠の矩形で、None の枠は場所がないものとして扱う。
/// 空なら省いたものとして、並べるときと同じ余白で rects のまわりに作る。根は動かさないので、作った枠がほかの物に重なることはある
pub fn route_document(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    rects: &IndexMap<u32, Rect>,
    outlines: &[Option<Rect>],
    options: Option<LayoutOptions>,
    routing: &RoutingInput,
) -> Result<Routing, LayoutError> {
    check_routing_input(routing)?;
    let mut options = options.unwrap_or(LAYOUT_DEFAULTS);
    options.extra_spacing = None;
    check_layout_options(&options)?;
    let way = way_of(input, groups, groups_of, &options)?;
    let graph = way.graph();
    let nodes: IndexMap<u32, PlacedNode> = graph
        .nodes
        .iter()
        .filter_map(|node| {
            let placed = PlacedNode {
                node: node.clone(),
                rect: *rects.get(&node.id)?,
                gap: 0.0,
                layout_parent: graph.layout_parent.get(&node.id).copied(),
            };
            Some((node.id, placed))
        })
        .collect();
    let arranged = |children_of, frames, outlines, blocks, frame_entries| Arranged {
        graph,
        children_of,
        nodes: &nodes,
        frames,
        outlines,
        blocks,
        groups,
        frame_entries,
        options: &options,
        routing,
    };
    let given = |index: usize| outlines.get(index).copied().flatten();
    let placed: IndexMap<u32, Rect> = nodes.iter().map(|(&id, node)| (id, node.rect)).collect();
    let no_gaps = IndexMap::new();
    Ok(match &way {
        Way::Plain(plain) => {
            let PlainStructure {
                children_of,
                frames,
                ..
            } = plain.as_ref();
            let blocks = frame_blocks(graph, frames, children_of);
            let entries = plain_entries(groups, frames, &blocks);
            let outlines: Vec<Option<Rect>> = if outlines.is_empty() {
                plain_outlines(frames, &blocks, &placed, &no_gaps)
            } else {
                (0..frames.len()).map(given).collect()
            };
            route_lines(&Scene::undirected(arranged(
                children_of,
                frames,
                &outlines,
                Some(&blocks),
                &entries,
            )))
        }
        Way::Directed(structure) => {
            let boxes = &structure.boxes;
            let drawn: Vec<Option<Rect>> = if outlines.is_empty() {
                Vec::new()
            } else {
                (0..structure.frames.len()).map(given).collect()
            };
            // 見えない枠の矩形は渡ってこないので、いつも作る
            let mut outlines = outlines_around(
                &boxes.frames,
                &boxes.blocks,
                &boxes.ranges,
                &structure.aggregates,
                &placed,
                &drawn,
                &options,
            );
            if drawn.is_empty() {
                for (outline, frame) in outlines.iter_mut().zip(&structure.frames) {
                    *outline = outline.or_else(|| frame_outline(frame, &placed));
                }
                shift_drawn_outlines(structure, &placed, &no_gaps, &mut outlines);
            }
            route_lines(&Scene::directed(
                arranged(
                    &structure.children_of,
                    &boxes.frames,
                    &outlines,
                    Some(&boxes.blocks),
                    &structure.frame_entries,
                ),
                &boxes.ranges,
                &structure.aggregates,
            ))
        }
    })
}

/// 原文なし (layout_document の本体)。配置の結果と、箱にした枠の数、loose の枠の数を返す。
/// options の extra_spacing は使わず、枠から作り直す (view の `{ ...LAYOUT_DEFAULTS, extraSpacing }` と同じく上書き)。
/// max_passes は繰り返しの上限で、0 は 1 と同じ (境界から 0 が来ても 1 回は配置する。A-170)
pub fn layout_document_with_counts(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    options: Option<LayoutOptions>,
    max_passes: Option<usize>,
) -> Result<(LayoutDocumentResult, FrameBoxCounts), LayoutError> {
    let routing = RoutingInput::default();
    lay_out(input, groups, groups_of, options, max_passes, &routing)
}

fn lay_out(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    options: Option<LayoutOptions>,
    max_passes: Option<usize>,
    routing: &RoutingInput,
) -> Result<(LayoutDocumentResult, FrameBoxCounts), LayoutError> {
    let mut options = options.unwrap_or(LAYOUT_DEFAULTS);
    options.extra_spacing = None;
    let max_passes = max_passes.unwrap_or(MAX_LAYOUT_PASSES).max(1);
    // 入口の検査 (A-156 の (b))。大きさは project が、指定の数はここで、枠の余白より前に弾く
    check_layout_options(&options)?;
    match way_of(input, groups, groups_of, &options)? {
        Way::Directed(structure) => layout_structure(*structure, &options, groups, routing),
        Way::Plain(plain) => layout_plain(*plain, &options, max_passes, groups, routing),
    }
}

// 範囲を持たない図を並べる。線が逆へ戻らずに着けない行き先があれば、右へ送って並べ直す
fn layout_plain(
    plain: PlainStructure,
    options: &LayoutOptions,
    max_passes: usize,
    groups: &[GroupDef],
    routing: &RoutingInput,
) -> Result<(LayoutDocumentResult, FrameBoxCounts), LayoutError> {
    let boxed =
        |plain: &PlainStructure| frame_blocks(&plain.graph, &plain.frames, &plain.children_of);
    let arranged = PlainArranged {
        blocks: (!plain.frames.is_empty()).then(|| boxed(&plain)),
        plain: &plain,
        options,
        groups,
        routing,
    };
    let movable = Movable {
        graph: &plain.graph,
        children_of: &plain.children_of,
        frames: &plain.frames,
        blocks: arranged.blocks.as_ref(),
        options,
    };
    let entries = arranged.entries();
    let settled = settle(
        Limits::of(plain.graph.nodes.len()),
        Steps {
            place: |floors: &Floors<u32>| arranged.place(max_passes, floors),
            pushes: |(result, _): &(LayoutResult, usize), waits| {
                let unreached = unreached_lines(&arranged.scene(result, &[], &[]), &[]);
                node_lifts(&unreached, &result.planned_x, &movable, waits)
            },
            route: |(result, _): &(LayoutResult, usize)| {
                let outlines = arranged.outlines(&rects_of(result), &gaps_of(result));
                let scene = arranged.scene(result, &outlines, &entries);
                let (routing, shortages) = route_with_shortages(&scene);
                let widenings = node_widenings(&shortages, &result.planned_x, &movable);
                (Routed::new(routing, &shortages), widenings)
            },
            rate: Routed::quality,
        },
    )?;
    let ((result, pass), routing) = adopted(settled);
    let (rects, gaps) = (rects_of(&result), gaps_of(&result));
    let outlines = arranged.outlines(&rects, &gaps);
    let count = |list: fn(&FrameBlocks) -> usize| arranged.blocks.as_ref().map_or(0, list);
    let counts = FrameBoxCounts {
        boxed: count(|blocks| blocks.blocks.len()),
        loose: count(|blocks| blocks.loose.len()),
    };
    let frames = plain
        .frames
        .into_iter()
        .zip(outlines)
        .map(|(frame, outline)| LayoutDocumentFrame {
            frame,
            outline,
            room: None,
        })
        .collect();
    let laid = LayoutDocumentResult {
        edges: placed_edges(&plain.graph, &rects, &routing),
        graph: plain.graph,
        frames,
        rects,
        gaps,
        bounds: result.bounds,
        planned_x: result.planned_x,
        node_size: result.flextree_params.node_size,
        passes: pass,
        spacing: result.flextree_params.spacing,
        node_directions: IndexMap::new(),
        aggregates: Vec::new(),
        routing,
    };
    Ok((laid, counts))
}

// 線の端と点を、決まった道筋から入れる。描かない線には道筋がないので、端だけを矩形の角にする。
// 線の両端は、並べる計算がどれも並べたノードだと確かめてある
fn placed_edges(
    graph: &VisibleGraph,
    rects: &IndexMap<u32, Rect>,
    routing: &Routing,
) -> Vec<PlacedEdge> {
    let mut roads: Vec<Option<&[[f64; 2]]>> = vec![None; graph.edges.len()];
    for line in &routing.lines {
        if let Some(edge) = line.edge {
            roads[edge] = Some(&line.points);
        }
    }
    let place = |(edge, road): (&VisibleEdge, Option<&[[f64; 2]]>)| {
        let (source, target) = match road {
            Some([first, .., last]) => (*first, *last),
            _ => {
                let (from, to) = (&rects[&edge.source], &rects[&edge.target]);
                ([right(from), bottom(from)], [to.x, bottom(to)])
            }
        };
        PlacedEdge {
            edge: edge.clone(),
            source,
            target,
            is_layout_link: graph.layout_parent.get(&edge.target) == Some(&edge.source),
            points: road.map(<[_]>::to_vec),
            direction: None,
            aggregate: None,
        }
    };
    graph.edges.iter().zip(roads).map(place).collect()
}

// 道筋と、線が入り切らなかった列の間の数
struct Routed {
    routing: Routing,
    crowded: usize,
}

impl Routed {
    fn new(routing: Routing, shortages: &[Shortage]) -> Self {
        Routed {
            routing,
            crowded: shortages.len(),
        }
    }

    fn quality(&self) -> Quality {
        Quality {
            forced: self.routing.stats.forced,
            tight: self.routing.stats.tight,
            crowded: self.crowded,
            width: self.routing.bounds.width,
        }
    }
}

// 採った回の配置と、やり直した回数を書いた道筋
fn adopted<P>(settled: Settled<P, Routed>) -> (P, Routing) {
    let mut routing = settled.routed.routing;
    routing.stats.pushed = settled.pushed;
    routing.stats.widened = settled.widened;
    routing.stats.hit_limit = settled.hit_limit;
    (settled.placed, routing)
}

// 枠と範囲の組み方。書いた記法で決まり、ノードの場所にはよらない
enum Way {
    // 全部が左から右で、範囲を持たない図
    Plain(Box<PlainStructure>),
    // 向きの範囲ごとに並べる図
    Directed(Box<DirectedStructure>),
}

// 範囲を持たない図の、配置の前に決める構造。枠はないこともある
struct PlainStructure {
    graph: VisibleGraph,
    children_of: IndexMap<u32, Vec<u32>>,
    frames: Vec<Frame>,
}

impl Way {
    fn graph(&self) -> &VisibleGraph {
        match self {
            Way::Plain(plain) => &plain.graph,
            Way::Directed(structure) => &structure.graph,
        }
    }
}

fn way_of(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    options: &LayoutOptions,
) -> Result<Way, LayoutError> {
    let graph = project(input)?;
    let joins = join_aggregates(input, &graph);
    let written = groups.iter().any(|group| group.direction.is_some());
    let settled = (written || !joins.is_empty())
        .then(|| settle_aggregates(&graph, joins, groups, groups_of, options.direction));
    // boundary のない、親を含まないまとまりだけのグループで外と同じ向きは、書いていないものとして扱う
    let regrouped = settled
        .as_ref()
        .and_then(|settled| layout_groups(settled, groups, groups_of));
    let written_groups = groups;
    let groups = regrouped.as_deref().unwrap_or(groups);
    // 向きつきの経路に入るかは書いた記法で決める。
    // (i) TB を書いた、(ii) 集約の組ができる、(iii) 向きを書いた枠が、親を含まずに兄弟だけを囲む、
    // (iv) chain でつないだ同じグループのメンバーの枠がまとまる、のどれか。
    // ほかの、LR だけを書いた図は書かない図と同じ
    let needs_room = settled.as_ref().is_some_and(|settled| {
        !settled.aggregates.is_empty() || has_directed_sibling_frame(&settled.boxes)
    });
    if writes_top_to_bottom(groups, groups_of, options) || needs_room {
        let settled = settled.unwrap_or_else(|| {
            settle_aggregates(&graph, Vec::new(), groups, groups_of, options.direction)
        });
        let structure = structure_from(
            settled,
            written_groups,
            regrouped.as_deref(),
            groups_of,
            options,
        );
        return Ok(Way::Directed(Box::new(structure)));
    }
    let children_of = layout_children_of(&graph);
    let frames = compute_frames(&graph, groups, groups_of, &children_of);
    if chain_splits_a_group(&graph, &frames)
        && compute_frames_directed(&graph, groups, groups_of, &children_of) != frames
    {
        let settled = settle_aggregates(&graph, Vec::new(), groups, groups_of, options.direction);
        let structure = structure_from(settled, written_groups, None, groups_of, options);
        return Ok(Way::Directed(Box::new(structure)));
    }
    Ok(Way::Plain(Box::new(PlainStructure {
        graph,
        children_of,
        frames,
    })))
}

// 上から下を書いた図には使わないので、どの枠も中と外が左から右。
// 兄弟だけを囲む枠に書いた向きが使われる図はここへ来ないので、根が 2 つ以上の枠は、書いた向きが使われていない。
// 分かれ目の線を立てる場所も取っていないので、入口に入れない
fn plain_entries(groups: &[GroupDef], frames: &[Frame], blocks: &FrameBlocks) -> Vec<FrameEntry> {
    let mut entries = frame_entries(groups, frames, blocks, |_| {
        Some([Direction::Lr, Direction::Lr])
    });
    entries.retain(|entry| entry.roots.len() == 1);
    entries
}

/// 書いた direction が配置で使われない理由
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UnusedDirection {
    /// b. まとまりが箱にできない (ほかのグループとメンバーの一部だけが重なる)
    Loose,
    /// c. すぐ内側に同じメンバーの範囲があり、その範囲が自分のグループに書いた向きで並ぶ。inner はそのグループのキー
    HiddenByInner { inner: String },
    /// d. 図全体の direction。ルートのいる範囲が図全体でなく、その向き (direction) が図全体と違う。group はその範囲のグループのキー
    DiagramHiddenBy { group: String, direction: Direction },
}

/// unused_directions の 1 件。group は markdag.groups のキーで、None は図全体の markdag.direction
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnusedDirectionEntry {
    pub group: Option<String>,
    pub reason: UnusedDirection,
}

/// 書いた direction の使われ方
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DirectionUse {
    /// 使われないまとまりのあるキー。キー 1 つに 1 件
    pub unused: Vec<UnusedDirectionEntry>,
    /// 1 つでも、書いた向きが効いているまとまり (direction の行を消すと並びが変わるもの) のあるグループのキー。
    /// unused のグループがここにもいれば、使われないのは一部のまとまりだけ
    pub effective: HashSet<String>,
}

// 書いた direction (LR / TB) のうち配置で使われないものと、効いているもの。
// direction は図全体の markdag.direction。使われないものは、グループは b、c の順に先の 1 つ、図全体は d だけ。
// モデルの診断が配置と同じ範囲の木で判定する (配置はどの理由でも direction を外さない)
fn unused_directions(
    settled: &SettledAggregates,
    groups: &[GroupDef],
    direction: Option<Direction>,
) -> DirectionUse {
    let DirectedBoxes { frames, ranges, .. } = &settled.boxes;

    let mut found: IndexMap<String, UnusedDirection> = IndexMap::new();
    // b. 箱にできないまとまり (根の数は問わない)
    for frame in &settled.first_loose {
        if frame.group.direction.is_some() {
            found
                .entry(frame.group.id.clone())
                .or_insert(UnusedDirection::Loose);
        }
    }
    // c. 範囲 S の親 R が同じメンバーの枠で、S の向きは S のグループに書いた向き
    let directed: HashSet<&str> = groups
        .iter()
        .filter(|group| group.direction.is_some())
        .map(|group| group.id.as_str())
        .collect();
    for range in ranges.ranges.iter().skip(1) {
        let (Some(inner), Some(parent)) = (range.frame, range.parent) else {
            continue;
        };
        let Some(outer) = ranges.ranges[parent].frame else {
            continue;
        };
        let (inner, outer) = (&frames[inner], &frames[outer]);
        let written = inner.group.direction == Some(range.direction);
        if written
            && directed.contains(outer.group.id.as_str())
            && same_members(&inner.members, &outer.members)
        {
            found
                .entry(outer.group.id.clone())
                .or_insert(UnusedDirection::HiddenByInner {
                    inner: inner.group.id.clone(),
                });
        }
    }
    // 同じキーのグループが 2 つあっても 1 件
    let mut listed: HashSet<&str> = HashSet::new();
    let mut entries: Vec<UnusedDirectionEntry> = groups
        .iter()
        .filter(|group| listed.insert(&group.id))
        .filter_map(|group| {
            found.get(&group.id).map(|reason| UnusedDirectionEntry {
                group: Some(group.id.clone()),
                reason: reason.clone(),
            })
        })
        .collect();
    // d. ルートのいる範囲が図全体でなく、図全体と違う向き
    if let Some(diagram) = direction {
        let range = &ranges.ranges[ranges.innermost_of(settled.graph.root_id)];
        if let (Some(frame), true) = (range.frame, range.direction != diagram) {
            entries.push(UnusedDirectionEntry {
                group: None,
                reason: UnusedDirection::DiagramHiddenBy {
                    group: frames[frame].group.id.clone(),
                    direction: range.direction,
                },
            });
        }
    }
    DirectionUse {
        unused: entries,
        effective: effective_directions(frames, ranges),
    }
}

// 書いた向きが効いているまとまりのあるグループ: 自分の枠から作った範囲が、外の範囲と違う書いた向きで並び、
// 同じメンバーで向きを書いた範囲が内側にないもの (内側にあれば、メンバーはその向きで並ぶ)
fn effective_directions(frames: &[Frame], ranges: &RangeTree) -> HashSet<String> {
    let members_of = |range: usize| {
        ranges.ranges[range]
            .frame
            .map(|frame| frames[frame].members.as_slice())
    };
    let mut hidden: HashSet<usize> = HashSet::new();
    for (index, range) in ranges.ranges.iter().enumerate() {
        let Some(frame) = range.frame.map(|frame| &frames[frame]) else {
            continue;
        };
        if frame.group.direction.is_none() {
            continue;
        }
        let mut outer = ranges.ranges[index].parent;
        while let Some(parent) = outer
            && members_of(parent).is_some_and(|members| same_members(members, &frame.members))
        {
            // もう隠れていれば、その外の同じメンバーの範囲もたどり終えている
            if !hidden.insert(parent) {
                break;
            }
            outer = ranges.ranges[parent].parent;
        }
    }
    ranges
        .ranges
        .iter()
        .enumerate()
        .filter_map(|(index, range)| {
            let group = &frames[range.frame?].group;
            let outer = ranges.ranges[range.parent?].direction;
            (group.direction.is_some() && range.direction != outer && !hidden.contains(&index))
                .then(|| group.id.clone())
        })
        .collect()
}

// メンバーの集合が同じか (並びは問わない)
fn same_members(a: &[u32], b: &[u32]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let b: HashSet<u32> = b.iter().copied().collect();
    a.iter().all(|id| b.contains(id))
}

/// 原文なし。配置の入力から、書いた direction の使われ方を求める (モデルの段の診断の入口)。
/// direction は図全体の markdag.direction
pub fn unused_directions_of_input(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
) -> Result<DirectionUse, LayoutError> {
    let graph = project(input)?;
    let joins = join_aggregates(input, &graph);
    let settled = settle_aggregates(&graph, joins, groups, groups_of, direction);
    Ok(unused_directions(&settled, groups, direction))
}

// 集約する組を決め、行き先の配置上の親を付け替えたあとの形 (配置と、モデルの段の警告が同じものを見る)
struct SettledAggregates {
    // project の結果の、行き先の配置上の親を付け替えたもの
    graph: VisibleGraph,
    // graph の layout_children_of
    children_of: IndexMap<u32, Vec<u32>>,
    // 集約する組。錨まで埋めてある (枠と範囲は空のまま)
    aggregates: Vec<JoinAggregate>,
    boxes: DirectedBoxes,
    // 見えない枠を落とす前に loose になった枠
    first_loose: Vec<Frame>,
}

// 集約の候補から、行き先が元の項目より前に置かれる組を外し、残った組で行き先を付け替える。
// 外した組の付け替えも戻すので、外したら残りの組で付け替えからやり直す (組は減るだけなので終わる)
fn settle_aggregates(
    graph: &VisibleGraph,
    mut aggregates: Vec<JoinAggregate>,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
) -> SettledAggregates {
    loop {
        let mut placed = graph.clone();
        let stayed = place_aggregate_targets(&mut placed, &aggregates, groups, groups_of);
        let children_of = layout_children_of(&placed);
        let (boxes, first_loose) =
            directed_boxes(&placed, groups, groups_of, &children_of, direction);
        let candidates = aggregates.len();
        if candidates > 0 {
            let holders = Holders::of_blocks(&boxes.frames, &boxes.blocks);
            let behind = BehindBoxes {
                graph: &placed,
                children_of: &children_of,
                boxes: &boxes,
                holders: &holders,
                spans: OnceCell::new(),
            };
            aggregates.retain(|aggregate| !behind.holds_target_of(aggregate));
        }
        if aggregates.len() == candidates {
            assign_anchors(&placed, &mut aggregates, &stayed);
            return SettledAggregates {
                graph: placed,
                children_of,
                aggregates,
                boxes,
                first_loose,
            };
        }
    }
}

// 行き先が元の項目より前に置かれると決まっている組を見つける。行き先を含み元の項目を含まない箱のメンバーが、
// その元の項目の配置上の祖先にいるとき、元の項目は箱を出た先に並ぶ。集約点は元の項目の先に置くので、
// そこからの 1 本は箱と行き先を通り越して戻ることになる。こういう組は集約せず、線を 1 本ずつ描く
struct BehindBoxes<'a> {
    graph: &'a VisibleGraph,
    children_of: &'a IndexMap<u32, Vec<u32>>,
    boxes: &'a DirectedBoxes,
    // 箱にした枠を引く表
    holders: &'a Holders,
    // 初めて要るときに作る
    spans: OnceCell<Option<SpansOfBoxes>>,
}

struct SpansOfBoxes {
    of_nodes: SubtreeSpans,
    // 箱にした枠 (frames の添字) → メンバーの配下を合わせた範囲
    around: HashMap<usize, [usize; 2]>,
}

impl BehindBoxes<'_> {
    fn spans(&self) -> Option<&SpansOfBoxes> {
        let spans = self.spans.get_or_init(|| {
            let of_nodes = SubtreeSpans::new(self.graph, self.children_of)?;
            let blocks = self.boxes.blocks.blocks.iter();
            let around = blocks
                .map(|block| {
                    let members = &self.boxes.frames[block.frame].members;
                    (block.frame, of_nodes.around(members))
                })
                .collect();
            Some(SpansOfBoxes { of_nodes, around })
        });
        spans.as_ref()
    }

    fn holds_target_of(&self, aggregate: &JoinAggregate) -> bool {
        self.holders.of(aggregate.target).iter().any(|&frame| {
            let outside = |source: &&u32| !self.holders.holds(frame, **source);
            let mut sources = aggregate.sources.iter().filter(outside).peekable();
            if sources.peek().is_none() {
                return false;
            }
            match self.spans() {
                // 箱のメンバーはどれも箱の根の配下にいて、根は隣り合う。箱の外で根の配下にいるものだけが、メンバーを祖先に持つ
                Some(SpansOfBoxes { of_nodes, around }) => {
                    sources.any(|&source| of_nodes.is_inside(source, around[&frame]))
                }
                None => sources.any(|&source| {
                    layout_ancestors(self.graph, source).any(|id| self.holders.holds(frame, id))
                }),
            }
        })
    }
}

// 配置上の祖先 (自身を除く、親から順)。壊れた入力の閉路でも終わるよう、ノードの数までで止める
fn layout_ancestors(graph: &VisibleGraph, id: u32) -> impl Iterator<Item = u32> + '_ {
    std::iter::successors(graph.layout_parent.get(&id).copied(), |parent| {
        graph.layout_parent.get(parent).copied()
    })
    .take(graph.nodes.len())
}

// 集約の行き先の配置上の親を共通の親に替える。替えると行き先をメンバーに含む描く枠のどれかが箱でなくなる行き先は
// 替えずに残し、その集合を返す。枠はメンバーと配置上の親子だけで決まり direction に依らないので、
// groups は direction を外す前でも後でもよい
pub(super) fn place_aggregate_targets(
    graph: &mut VisibleGraph,
    aggregates: &[JoinAggregate],
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
) -> HashSet<u32> {
    if aggregates.is_empty() || !groups.iter().any(|group| group.boundary) {
        return place_after_common_parent_unless(graph, aggregates, |_, _, _| false);
    }
    let drawn: HashSet<&str> = groups
        .iter()
        .filter(|group| group.boundary)
        .map(|group| group.id.as_str())
        .collect();
    // 同じ描くグループのメンバーか
    let share = |a: u32, b: u32| {
        let of = |id: u32| groups_of.get(&id).map_or(&[][..], Vec::as_slice);
        of(a)
            .iter()
            .any(|group| drawn.contains(group.as_str()) && of(b).contains(group))
    };
    let mut order = ChildOrder::new(graph);
    // 替える先の親が図にいないと、替えたあとの行き先はルートから届かない
    let all_reached = aggregates
        .iter()
        .all(|aggregate| order.place(aggregate.common_parent).is_some());
    // 枠が変わりうる付け替えが初めて出たときに作る
    let mut near: Option<NearbyFrames> = None;
    place_after_common_parent_unless(graph, aggregates, |before, target, parent| {
        let Some(&from) = before.layout_parent.get(&target) else {
            return false;
        };
        // 枠の表を持っていれば、同じ決まりも含めて表で決める
        let has_tables = near.as_ref().is_some_and(NearbyFrames::has_tables);
        if !has_tables && order.keeps_frames(target, from, parent, share) {
            order.move_child(target, from, parent);
            return false;
        }
        near.get_or_insert_with(|| {
            NearbyFrames::new(before, groups, groups_of, &order, all_reached)
        })
        .move_unless_broken(before, &mut order, target, [from, parent])
    })
}

// 行き先を付け替えていく途中の、配置上の子の並び。付け替えのたびに全部のノードから作り直さない
pub(super) struct ChildOrder {
    // ノード → (graph.nodes の添字, Markdown の親)
    places: HashMap<u32, (usize, Option<u32>)>,
    // いまの付け替えまで入れた layout_children_of と同じ値
    pub(super) children_of: IndexMap<u32, Vec<u32>>,
}

impl ChildOrder {
    pub(super) fn new(graph: &VisibleGraph) -> Self {
        ChildOrder {
            places: graph
                .nodes
                .iter()
                .enumerate()
                .map(|(index, node)| (node.id, (index, node.tree_parent)))
                .collect(),
            children_of: layout_children_of(graph),
        }
    }

    // graph.nodes の添字
    pub(super) fn place(&self, id: u32) -> Option<usize> {
        self.places.get(&id).map(|&(index, _)| index)
    }

    pub(super) fn tree_parent(&self, id: u32) -> Option<u32> {
        self.places.get(&id).and_then(|&(_, parent)| parent)
    }

    pub(super) fn children(&self, parent: u32) -> &[u32] {
        self.children_of.get(&parent).map_or(&[], Vec::as_slice)
    }

    // parent の子の並びの中で id のいる (いなければ入る) 位置。Markdown の子が先、付け替えた子があとで、どちらも文書の順
    pub(super) fn position(&self, parent: u32, id: u32) -> usize {
        let key = |id: u32| {
            self.places
                .get(&id)
                .map(|&(index, tree_parent)| (tree_parent != Some(parent), index))
        };
        self.children(parent)
            .partition_point(|&child| key(child) < key(id))
    }

    // parent の子の並びで id の前と後ろに並ぶ子
    pub(super) fn neighbours(&self, parent: u32, id: u32) -> [Option<u32>; 2] {
        let list = self.children(parent);
        let position = self.position(parent, id);
        let next = position + usize::from(list.get(position) == Some(&id));
        [
            position.checked_sub(1).map(|previous| list[previous]),
            list.get(next).copied(),
        ]
    }

    pub(super) fn move_child(&mut self, id: u32, from: u32, to: u32) {
        if let Some(list) = self.children_of.get_mut(&from) {
            list.retain(|&child| child != id);
        }
        let position = self.position(to, id);
        if let Some(list) = self.children_of.get_mut(&to) {
            list.insert(position, id);
        }
    }

    // id の配置上の親を from から to に替えても、どの描く枠のまとまりと箱も変わらないと言えるか (変わりうるなら偽)。
    // 替えて切れたりつながったりする組 (id と親、id と両隣、id を抜いた跡と入れた所の両隣どうし) に同じグループの
    // メンバーの組がなければ、まとまりは変わらない。id のいる枠の根は前も後も id だけか、前も後も隣り合わず、
    // ほかの枠の根の隣り合い方も変わらない
    pub(super) fn keeps_frames(
        &self,
        id: u32,
        from: u32,
        to: u32,
        share: impl Fn(u32, u32) -> bool,
    ) -> bool {
        [from, to].into_iter().all(|parent| {
            let [previous, next] = self.neighbours(parent, id);
            !share(id, parent)
                && [previous, next]
                    .into_iter()
                    .flatten()
                    .all(|sibling| !share(id, sibling))
                && !previous
                    .zip(next)
                    .is_some_and(|(previous, next)| share(previous, next))
        })
    }
}

// 配置に渡すグループ。boundary のない、親を含まずに兄弟だけを囲むまとまり (根が 2 つ以上) だけのグループで、書いた向きが
// 外の範囲 (兄弟の親のいる範囲) の向きと同じものは direction を外す。書いた / 書かないで経路の分岐を変えないため
// (外と同じ向きの見えない枠を範囲にしないのと同じ考え方)。描く枠は、外と同じ向きでも入口の線を枠の中で分けるので外さない。
// 変えるものがなければ None
fn layout_groups(
    settled: &SettledAggregates,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
) -> Option<Vec<GroupDef>> {
    if !groups
        .iter()
        .any(|group| !group.boundary && group.direction.is_some())
    {
        return None;
    }
    let SettledAggregates {
        graph,
        children_of,
        boxes,
        ..
    } = settled;
    let frames = hidden_frames(graph, groups, groups_of, children_of);
    let mut frames_of: HashMap<&str, Vec<&Frame>> = HashMap::new();
    for frame in &frames {
        frames_of
            .entry(frame.group.id.as_str())
            .or_default()
            .push(frame);
    }
    let same: HashSet<&str> = groups
        .iter()
        .filter(|group| {
            let Some(written) = group.direction else {
                return false;
            };
            let parents: Option<Vec<u32>> = frames_of
                .get(group.id.as_str())
                .into_iter()
                .flatten()
                .map(|frame| siblings_parent(graph, &frame.members))
                .collect();
            parents.is_some_and(|parents| {
                !parents.is_empty()
                    && parents
                        .iter()
                        .all(|&parent| boxes.ranges.direction_of(parent) == written)
            })
        })
        .map(|group| group.id.as_str())
        .collect();
    if same.is_empty() {
        return None;
    }
    Some(
        groups
            .iter()
            .map(|group| GroupDef {
                direction: group
                    .direction
                    .filter(|_| group.boundary || !same.contains(group.id.as_str())),
                ..group.clone()
            })
            .collect(),
    )
}

// まとまりの根が 2 つ以上で、どれも同じ配置上の親の下にいるとき、その親 (親を含まずに兄弟だけを囲むまとまり)
fn siblings_parent(graph: &VisibleGraph, members: &[u32]) -> Option<u32> {
    let inside: HashSet<u32> = members.iter().copied().collect();
    let roots: Vec<Option<u32>> = members
        .iter()
        .map(|id| graph.layout_parent.get(id).copied())
        .filter(|parent| parent.is_none_or(|parent| !inside.contains(&parent)))
        .collect();
    let parent = (*roots.first()?)?;
    (roots.len() >= 2 && roots.iter().all(|root| *root == Some(parent))).then_some(parent)
}

/// 原文なし。向きのキーを書いたか。図全体の direction (options.direction) が Some か、
/// boundary: true のグループのどれかに direction がある。boundary のないグループの direction は数えない。
/// 経路の分岐には使わず、試験だけが呼ぶ (分岐は layout_document_with_counts の中で決める)
pub fn uses_directions(groups: &[GroupDef], options: &LayoutOptions) -> bool {
    options.direction.is_some()
        || groups
            .iter()
            .any(|group| group.boundary && group.direction.is_some())
}

// 分岐の (i)。図全体か、メンバーのいるどれかのグループに TB を書いた。枠のないグループも数える。
// メンバーは文書の全部のノードで見る (閉じた枝の中にいるだけのメンバーも数え、開閉で経路が変わらない)。
// どのノードにも付いていないグループの向きは数えない (効かない向きで図の形を変えない)
fn writes_top_to_bottom(
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    options: &LayoutOptions,
) -> bool {
    if options.direction == Some(Direction::Tb) {
        return true;
    }
    let top_to_bottom: HashSet<&str> = groups
        .iter()
        .filter(|group| group.direction == Some(Direction::Tb))
        .map(|group| group.id.as_str())
        .collect();
    !top_to_bottom.is_empty()
        && groups_of
            .values()
            .flatten()
            .any(|group| top_to_bottom.contains(group.as_str()))
}

// 分岐の (iii)。向きを書いた描く枠の箱が、親を含まずに兄弟だけを囲む。枠の中で分かれる線の場所は、
// 枠を箱として並べる向きつきの経路だけが取れるので、外と同じ向きでもこの経路に入れる
fn has_directed_sibling_frame(boxes: &DirectedBoxes) -> bool {
    boxes.blocks.blocks.iter().any(|block| {
        let frame = &boxes.frames[block.frame];
        frame.drawn()
            && frame.group.direction.is_some()
            && block.roots.len() >= 2
            && block.parent.is_some()
    })
}

// 分岐の (iv) の前の絞り込み。chain の線が配置上の親子にした 2 つのノードが同じグループのメンバーで、
// compute_frames では別々の枠にいる。depends などほかの relations で配置上の親子になった組は数えない
// (1 つのまとまりにするのは、chain でつないだ同じグループの見出しだけ)
fn chain_splits_a_group(graph: &VisibleGraph, frames: &[Frame]) -> bool {
    if frames.is_empty() {
        return false;
    }
    let mut links = graph
        .edges
        .iter()
        .filter(|edge| {
            edge.kind == VisibleEdgeKind::Chain
                && !edge.excluded_from_layout
                && graph.layout_parent.get(&edge.target) == Some(&edge.source)
        })
        .peekable();
    if links.peek().is_none() {
        return false;
    }
    let holders = Holders::of_frames(frames);
    links.any(|edge| {
        holders.of(edge.source).iter().any(|&frame| {
            !holders.holds(frame, edge.target)
                && holders
                    .of(edge.target)
                    .iter()
                    .any(|&other| frames[other].group.id == frames[frame].group.id)
        })
    })
}

/// 向きつきの経路で、配置の前に決める構造 (境界には出さない)
#[derive(Debug, Clone)]
pub struct DirectedStructure {
    /// project のあと、集約の行き先の配置上の親を共通の親に替えたもの
    pub graph: VisibleGraph,
    /// graph の layout_children_of
    pub children_of: IndexMap<u32, Vec<u32>>,
    /// compute_frames_directed の結果 (描く枠だけ。結果の frames と同じ並び)
    pub frames: Vec<Frame>,
    /// 描く枠の箱と loose (添字は frames)
    pub blocks: FrameBlocks,
    /// 集約の組 (origin の順)。frame と point_range は埋めたあと
    pub aggregates: Vec<JoinAggregate>,
    /// 範囲の木。見えない枠の範囲は frame が None (枠の添字は frames の添字だけ)。並びと range_of は boxes.ranges と同じ
    pub ranges: RangeTree,
    /// 配置に使う枠、箱、範囲の木。描く枠のあとに範囲にした見えない枠を並べる。
    /// 見えない枠がなければ frames、blocks、ranges と同じ
    pub boxes: DirectedBoxes,
    /// 向きを書いた、配置上の親を含まない枠
    pub frame_entries: Vec<FrameEntry>,
}

/// 向きつきの経路の配置に使う枠、箱、範囲の木。
/// frames は描く枠 (DirectedStructure.frames と同じ添字) のあとに範囲にした見えない枠を並べたもの。
/// blocks と ranges の枠の添字はこの frames の添字
#[derive(Debug, Clone)]
pub struct DirectedBoxes {
    pub frames: Vec<Frame>,
    pub blocks: FrameBlocks,
    pub ranges: RangeTree,
}

/// 原文なし。向きつきの経路の構造を組む (射影、集約の組、枠と箱と範囲、集約点を置く枠と範囲の順)
pub fn directed_structure(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    options: &LayoutOptions,
) -> Result<DirectedStructure, LayoutError> {
    let graph = project(input)?;
    let joins = join_aggregates(input, &graph);
    let settled = settle_aggregates(&graph, joins, groups, groups_of, options.direction);
    let regrouped = layout_groups(&settled, groups, groups_of);
    Ok(structure_from(
        settled,
        groups,
        regrouped.as_deref(),
        groups_of,
        options,
    ))
}

// directed_structure の、集約の組を決めたあと。written は書いたとおりのグループ、
// regrouped は layout_groups が direction を外したグループで、あるときだけ枠と箱と範囲を作り直す
fn structure_from(
    settled: SettledAggregates,
    written: &[GroupDef],
    regrouped: Option<&[GroupDef]>,
    groups_of: &IndexMap<u32, Vec<String>>,
    options: &LayoutOptions,
) -> DirectedStructure {
    let SettledAggregates {
        graph,
        children_of,
        mut aggregates,
        boxes,
        ..
    } = settled;
    let boxes = match regrouped {
        Some(groups) => {
            directed_boxes(&graph, groups, groups_of, &children_of, options.direction).0
        }
        None => boxes,
    };
    assign_aggregate_frames(&mut aggregates, &boxes.frames, &boxes.blocks);
    assign_point_ranges(&mut aggregates, &boxes.frames, &boxes.ranges);
    let tables = RangeTables::new(&boxes.ranges);
    let entries = frame_entries(written, &boxes.frames, &boxes.blocks, |frame| {
        let range = &boxes.ranges.ranges[tables.range_of_frame(frame)?];
        let outer = range.parent.map_or(range.direction, |parent| {
            boxes.ranges.ranges[parent].direction
        });
        Some([range.direction, outer])
    });
    let drawn = boxes
        .frames
        .iter()
        .take_while(|frame| frame.drawn())
        .count();
    DirectedStructure {
        graph,
        children_of,
        frames: boxes.frames[..drawn].to_vec(),
        blocks: FrameBlocks {
            blocks: boxes
                .blocks
                .blocks
                .iter()
                .filter(|block| block.frame < drawn)
                .cloned()
                .collect(),
            loose: boxes.blocks.loose.clone(),
        },
        aggregates,
        ranges: RangeTree {
            ranges: boxes
                .ranges
                .ranges
                .iter()
                .map(|range| DirectionRange {
                    frame: range.frame.filter(|&frame| frame < drawn),
                    ..range.clone()
                })
                .collect(),
            range_of: boxes.ranges.range_of.clone(),
        },
        boxes,
        frame_entries: entries,
    }
}

// 描く枠と範囲にする見えない枠、その箱と範囲の木。見えない枠は描く枠のあとに並べるので、
// 描く枠の添字は compute_frames_directed と同じ。箱にできない見えない枠と外と同じ向きの見えない枠は落とし、
// 残したものだけで箱と範囲を作り直す (落とした枠は配置に何も足さない)。
// 2 つ目は、見えない枠を落とす前の frame_blocks で loose になった枠 (UnusedDirection::Loose の判定に使う)
fn directed_boxes(
    graph: &VisibleGraph,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    children_of: &IndexMap<u32, Vec<u32>>,
    direction: Option<Direction>,
) -> (DirectedBoxes, Vec<Frame>) {
    let mut frames = compute_frames_directed(graph, groups, groups_of, children_of);
    let drawn = frames.len();
    frames.extend(hidden_frames(graph, groups, groups_of, children_of));
    let blocks = frame_blocks(graph, &frames, children_of);
    let first_loose: Vec<Frame> = blocks
        .loose
        .iter()
        .filter_map(|&index| frames.get(index).cloned())
        .collect();
    let ranges = direction_ranges(graph, &frames, &blocks, direction);
    let in_range: HashSet<usize> = ranges
        .ranges
        .iter()
        .filter_map(|range| range.frame)
        .collect();
    let kept = |frame: usize| frame < drawn || in_range.contains(&frame);
    if (drawn..frames.len()).all(kept) {
        let boxes = DirectedBoxes {
            frames,
            blocks,
            ranges,
        };
        return (boxes, first_loose);
    }
    let frames: Vec<Frame> = frames
        .into_iter()
        .enumerate()
        .filter(|&(index, _)| kept(index))
        .map(|(_, frame)| frame)
        .collect();
    let blocks = frame_blocks(graph, &frames, children_of);
    let ranges = direction_ranges(graph, &frames, &blocks, direction);
    let boxes = DirectedBoxes {
        frames,
        blocks,
        ranges,
    };
    (boxes, first_loose)
}

/// 向きつきの経路の配置の全部。structure は配置の前の構造、ranges は範囲ごとの配置、
/// result は finish_directed の結果 (枠の outline は room と入れ子の広げを含み、passes は 1)、counts は箱と loose の数
#[derive(Debug, Clone)]
pub struct DirectedLayout {
    pub structure: DirectedStructure,
    pub ranges: RangeLayout,
    pub result: LayoutDocumentResult,
    pub counts: FrameBoxCounts,
}

/// 原文なし。向きつきの経路で配置する。構造を組み、範囲ごとに配置し、枠の outline を直す。
/// 配置は 1 回だけ (loose の枠があっても繰り返さない)
pub fn layout_directed(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    options: &LayoutOptions,
) -> Result<DirectedLayout, LayoutError> {
    let structure = directed_structure(input, groups, groups_of, options)?;
    layout_structure_full(structure, options, groups, &RoutingInput::default())
}

// layout_directed の構造のあと (範囲ごとの配置と finish_directed)
fn layout_structure_full(
    structure: DirectedStructure,
    options: &LayoutOptions,
    groups: &[GroupDef],
    routing: &RoutingInput,
) -> Result<DirectedLayout, LayoutError> {
    let predecessors = layout_predecessors(&structure.graph, options);
    let boxes = &structure.boxes;
    let placement = placement_tree(
        &structure.graph,
        &structure.children_of,
        &boxes.frames,
        &boxes.blocks,
        &predecessors,
    );
    let arranged = DirectedArranged {
        structure: &structure,
        options,
        groups,
        routing,
    };
    let movable = Movable {
        graph: &structure.graph,
        children_of: &structure.children_of,
        frames: &boxes.frames,
        blocks: Some(&boxes.blocks),
        options,
    };
    let place = |floors: &Floors<RangeSlot>, rooms: &EntryRooms| {
        layout_ranges(&RangeInput {
            graph: &structure.graph,
            options,
            children_of: &structure.children_of,
            frames: &boxes.frames,
            blocks: &boxes.blocks,
            placement: &placement,
            ranges: &boxes.ranges,
            aggregates: &structure.aggregates,
            floors,
            rooms,
        })
    };
    let mut rooms = EntryRooms::default();
    if has_mixed_arrows(&structure.graph, &boxes.ranges) {
        let layout = place(&Floors::default(), &rooms)?;
        rooms = EntryRooms::new(&arranged.scene(&layout, &[]));
    }
    let steps = Steps {
        place: |floors: &Floors<RangeSlot>| place(floors, &rooms),
        pushes: |layout: &RangeLayout, waits| {
            // 枠の矩形は、枠の辺から始まる合流の線を調べるときだけ使う
            let gathers = !structure.aggregates.is_empty();
            let outlines = if gathers {
                arranged.outlines(layout)
            } else {
                Vec::new()
            };
            let scene = arranged.scene(layout, &outlines);
            let unreached = unreached_lines(&scene, &layout.aggregate_points);
            slot_lifts(&unreached, &boxes.ranges, &layout.depths, &movable, waits)
        },
        route: |layout: &RangeLayout| {
            let outlines = arranged.outlines(layout);
            let (routing, shortages) = route_with_shortages(&arranged.scene(layout, &outlines));
            let widenings = slot_widenings(&shortages, &boxes.ranges, &layout.depths, &movable);
            (Routed::new(routing, &shortages), widenings)
        },
        rate: Routed::quality,
    };
    let settled = settle(Limits::of(structure.graph.nodes.len()), steps)?;
    let (mut ranges, routing) = adopted(settled);
    let result = finish_directed(&arranged, &ranges, routing);
    // 見えない枠の room (親を含まない箱へ入る線の帯) は outline を作るのにだけ使い、
    // 返す rooms は描く枠ごとにする
    ranges.rooms.truncate(structure.frames.len());
    // 見えない枠は数えない
    let counts = FrameBoxCounts {
        boxed: structure.blocks.blocks.len(),
        loose: structure.blocks.loose.len(),
    };
    Ok(DirectedLayout {
        structure,
        ranges,
        result,
        counts,
    })
}

// 分岐で作った構造から向きつきの経路で配置する。layout_document_with_counts と同じ形で返す
fn layout_structure(
    structure: DirectedStructure,
    options: &LayoutOptions,
    groups: &[GroupDef],
    routing: &RoutingInput,
) -> Result<(LayoutDocumentResult, FrameBoxCounts), LayoutError> {
    let layout = layout_structure_full(structure, options, groups, routing)?;
    Ok((layout.result, layout.counts))
}

// 範囲ごとに並べる図の、並べる計算の前から決まっているもの
struct DirectedArranged<'a> {
    structure: &'a DirectedStructure,
    options: &'a LayoutOptions,
    groups: &'a [GroupDef],
    routing: &'a RoutingInput,
}

impl DirectedArranged<'_> {
    // 枠の矩形。箱にした枠は内側から順に room と入れ子の広げを足し、loose の枠は一部共有のずらしをする
    fn outlines(&self, layout: &RangeLayout) -> Vec<Option<Rect>> {
        let structure = self.structure;
        let (rects, gaps) = (rects_of(&layout.result), gaps_of(&layout.result));
        let mut outlines: Vec<Option<Rect>> = structure
            .boxes
            .frames
            .iter()
            .map(|frame| frame_outline(frame, &rects))
            .collect();
        outline_boxes(&structure.boxes, &rects, &layout.rooms, &mut outlines);
        shift_drawn_outlines(structure, &rects, &gaps, &mut outlines);
        outlines
    }

    fn scene<'s>(&'s self, layout: &'s RangeLayout, outlines: &'s [Option<Rect>]) -> Scene<'s> {
        let boxes = &self.structure.boxes;
        Scene::directed(
            Arranged {
                graph: &self.structure.graph,
                children_of: &self.structure.children_of,
                nodes: &layout.result.nodes,
                frames: &boxes.frames,
                outlines,
                blocks: Some(&boxes.blocks),
                groups: self.groups,
                frame_entries: &self.structure.frame_entries,
                options: self.options,
                routing: self.routing,
            },
            &boxes.ranges,
            &self.structure.aggregates,
        )
    }
}

// 見えない枠は描く枠のあとに並ぶ。一部共有のずらしは描く枠だけで行う (見えない枠は障害にも入れない)
fn shift_drawn_outlines(
    structure: &DirectedStructure,
    rects: &IndexMap<u32, Rect>,
    gaps: &IndexMap<u32, f64>,
    outlines: &mut [Option<Rect>],
) {
    let drawn = structure.frames.len();
    shift_shared_outlines(
        &structure.boxes.frames[..drawn],
        &structure.blocks,
        rects,
        gaps,
        &mut outlines[..drawn],
    );
}

// 向きつきの経路の finish。finish と同じ形を作り、箱にした枠の outline は内側の箱から順に
// directed_outline (room と入れ子の広げ) で作る。loose の枠は finish と同じく frame_outline と一部共有のずらし。
// 線の向きは、両端を含むいちばん内側の範囲の向き。集約した線だけは、集約点のいる範囲の向き
fn finish_directed(
    arranged: &DirectedArranged,
    layout: &RangeLayout,
    routing: Routing,
) -> LayoutDocumentResult {
    let structure = arranged.structure;
    let result = &layout.result;
    let rooms = &layout.rooms;
    let frames = &structure.boxes.frames;
    let ranges = &structure.boxes.ranges;
    let tables = RangeTables::new(ranges);
    let outlines = arranged.outlines(layout);
    let rects = rects_of(result);
    let aggregates = placed_aggregates(structure, &tables, &layout.aggregate_points);
    let mut edges = placed_edges(&structure.graph, &rects, &routing);
    for placed in &mut edges {
        let [source, target] =
            [placed.edge.source, placed.edge.target].map(|id| ranges.innermost_of(id));
        placed.direction = Some(ranges.ranges[tables.common(source, target)].direction);
    }
    for (index, aggregate) in aggregates.iter().enumerate() {
        for &edge in &aggregate.edges {
            edges[edge].direction = Some(aggregate.inner);
            edges[edge].aggregate = Some(index);
        }
    }
    let node_directions: IndexMap<u32, Direction> = structure
        .graph
        .nodes
        .iter()
        .map(|node| (node.id, structure.ranges.direction_of(node.id)))
        .collect();
    LayoutDocumentResult {
        graph: structure.graph.clone(),
        frames: frames
            .iter()
            .cloned()
            .zip(outlines)
            .enumerate()
            .filter(|(_, (frame, _))| frame.drawn())
            .map(|(index, (frame, outline))| LayoutDocumentFrame {
                frame,
                outline,
                room: rooms.get(index).copied().flatten(),
            })
            .collect(),
        rects,
        gaps: gaps_of(result),
        edges,
        bounds: result.bounds,
        planned_x: result.planned_x.clone(),
        node_size: result.flextree_params.node_size.clone(),
        passes: 1,
        spacing: result.flextree_params.spacing.clone(),
        node_directions,
        aggregates,
        routing,
    }
}

// 境界に出す形の集約。集約の組と同じ順
fn placed_aggregates(
    structure: &DirectedStructure,
    tables: &RangeTables,
    points: &[[f64; 2]],
) -> Vec<PlacedAggregate> {
    let place = |(aggregate, &point): (&JoinAggregate, &[f64; 2])| PlacedAggregate {
        key: aggregate.key.clone(),
        target: aggregate.target,
        sources: aggregate.sources.clone(),
        edges: aggregate.edges.clone(),
        common_parent: aggregate.common_parent,
        frame: aggregate.frame,
        inner: tables.tree.ranges[aggregate.point_range].direction,
        outer: outer_direction(tables, aggregate),
        point,
    };
    structure.aggregates.iter().zip(points).map(place).collect()
}

// 箱にした枠の矩形を、内側の箱から順に作って outlines に入れる
fn outline_boxes(
    boxes: &DirectedBoxes,
    rects: &IndexMap<u32, Rect>,
    rooms: &[Option<FrameRoom>],
    outlines: &mut [Option<Rect>],
) {
    let tables = RangeTables::new(&boxes.ranges);
    for block in &boxes.blocks.blocks {
        let Some(range) = tables.range_of_frame(block.frame) else {
            continue;
        };
        let nested: Vec<(usize, Rect)> = tables
            .nested_frames(&boxes.frames, range)
            .into_iter()
            .filter_map(|frame| outlines[frame].map(|outline| (frame, outline)))
            .collect();
        outlines[block.frame] = box_outline(
            &boxes.frames,
            block.frame,
            rects,
            &nested,
            rooms.get(block.frame).copied().flatten(),
        );
    }
}

// Q4-b の採る回 (1 始まり)。scores は回ごとの (入り込みの数, bounds の面積) で、入り込みが 0 の回があればそこで終わる。
// 入り込みが最も少ない回、同じなら面積が小さい回、さらに同じなら早い回。面積が NaN の回は面積で選ばれない
fn adopted_pass(scores: &[(usize, f64)]) -> usize {
    let mut best = 0;
    for (index, &(intruders, area)) in scores.iter().enumerate().skip(1) {
        let (kept_intruders, kept_area) = scores[best];
        if intruders < kept_intruders || (intruders == kept_intruders && area < kept_area) {
            best = index;
        }
    }
    best + 1
}

// Q4-b の止め方と採る回の比べ方で使う入り込みの数 (設計 3 章の I1 の定義。G-009)。
// 全部の枠 (箱と loose) について、ずらす前の outline (frame_outline) をラベルの行ぶん上へ広げた矩形に、
// メンバーでないノードの矩形 (gap を左に足した矩形でも見る) が許容を超えて重なる組の数。幅か高さが 0 のノードは除く。
// 旧の count_intruders はラベルの行を見ないので、入り込みがラベルの行にだけある回で止まってしまう
fn label_row_intruders(
    shared: &SharedMembers,
    rects: &IndexMap<u32, Rect>,
    result: &LayoutResult,
) -> usize {
    // 上の辺の順に並べ、枠と縦に重なりうるノードだけを調べる。
    // 座標の桁が大きすぎて丸めが許容を越えうるとき (有限でないときも) と、枠の下の辺が上の辺より上にあるとき
    // (高さが負のノードも入力できる) は、範囲で絞れないので全部を調べる
    let mut sized: Vec<(u32, &PlacedNode)> = result
        .nodes
        .iter()
        .filter(|(_, placed)| placed.rect.width > 0.0 && placed.rect.height > 0.0)
        .map(|(&id, placed)| (id, placed))
        .collect();
    sized.sort_by(|a, b| a.1.rect.y.total_cmp(&b.1.rect.y));
    let tallest = sized
        .iter()
        .map(|(_, placed)| placed.rect.height)
        .fold(0.0, f64::max);
    let narrow = tallest < LARGEST_EXACT
        && sized
            .iter()
            .all(|(_, placed)| placed.rect.y.abs() < LARGEST_EXACT);
    let mut count = 0;
    for (index, frame) in shared.frames.iter().enumerate() {
        let Some(outline) = frame_outline(frame, rects) else {
            continue;
        };
        let area = with_label(&outline);
        let above = |edge: f64| sized.partition_point(|(_, placed)| placed.rect.y < edge);
        // 高さが 0 以上なら、範囲の始まりは終わりより後ろにならない
        let bounded = area.y.abs() < LARGEST_EXACT && (0.0..LARGEST_EXACT).contains(&area.height);
        let near = if narrow && bounded {
            above(area.y - tallest)..above(area.y + area.height)
        } else {
            0..sized.len()
        };
        count += sized[near]
            .iter()
            .filter(|(id, placed)| {
                let rect = &placed.rect;
                (rects_overlap(rect, &area) || rects_overlap(&with_gap(rect, placed.gap), &area))
                    && !shared.holders.holds(index, *id)
            })
            .count();
    }
    count
}

fn with_gap(rect: &Rect, gap: f64) -> Rect {
    Rect {
        x: rect.x - gap,
        width: rect.width + gap,
        ..*rect
    }
}

fn rects_of(result: &LayoutResult) -> IndexMap<u32, Rect> {
    result
        .nodes
        .iter()
        .map(|(id, placed)| (*id, placed.rect))
        .collect()
}

// 範囲を持たない図の、並べる計算の前から決まっているもの。blocks は枠があるときだけ
struct PlainArranged<'a> {
    plain: &'a PlainStructure,
    blocks: Option<FrameBlocks>,
    options: &'a LayoutOptions,
    groups: &'a [GroupDef],
    routing: &'a RoutingInput,
}

impl PlainArranged<'_> {
    // ノードの x の下限を floors にして並べる。返すのは結果と、採ったのが何回目か
    fn place(
        &self,
        max_passes: usize,
        floors: &Floors<u32>,
    ) -> Result<(LayoutResult, usize), LayoutError> {
        let PlainStructure {
            graph,
            children_of,
            frames,
        } = self.plain;
        let Some(blocks) = &self.blocks else {
            // 枠のない文書は旧の流れの 1 回目そのもの (I3。枠が空の ExtraSpacing も旧と同じに渡す)
            let options = LayoutOptions {
                extra_spacing: Some(ExtraSpacing {
                    frames: Vec::new(),
                    rects: None,
                }),
                ..self.options.clone()
            };
            return Ok((layout_graph_from(graph, Some(options), floors)?, 1));
        };
        let loose: Vec<Frame> = blocks
            .loose
            .iter()
            .filter_map(|&index| frames.get(index).cloned())
            .collect();

        // PERF(spec): 回ごとの結果を全部持つので、境界の maxPasses が大きいとメモリが回数に比例する。最良の回だけを持てば足りる (G-011)
        let mut results: Vec<LayoutResult> = Vec::new();
        let mut scores: Vec<(usize, f64)> = Vec::new();
        let mut previous: Option<IndexMap<u32, Rect>> = None;
        // 入り込みの数は、次の回へ進むかと、どの回を採るかを決めるためだけに使う。1 回で終わると決まっていれば数えない
        let shared = (!loose.is_empty() && max_passes > 1).then(|| SharedMembers::new(frames));
        for _ in 0..max_passes {
            // 1 回目は前回の矩形がないので、loose の枠の余白は frame_clearance のぶんだけ見込む (旧の流れの 1 回目と同じ)
            let spacing = frame_spacing(&loose, previous.as_ref());
            let mut between = |upper: u32, lower: u32| spacing.between(upper, lower);
            let result = layout_graph_framed_from(
                graph,
                Some(self.options.clone()),
                Some(&mut between),
                (children_of, frames, blocks),
                floors,
            )?;
            let rects = rects_of(&result);
            // 箱の枠には入り込まない見込みだが、数えるときは外さない
            let intruders = shared
                .as_ref()
                .map_or(0, |shared| label_row_intruders(shared, &rects, &result));
            scores.push((intruders, result.bounds.width * result.bounds.height));
            results.push(result);
            if intruders == 0 {
                break;
            }
            previous = Some(rects);
        }
        let pass = adopted_pass(&scores);
        Ok((results.swap_remove(pass - 1), pass))
    }

    fn outlines(
        &self,
        rects: &IndexMap<u32, Rect>,
        gaps: &IndexMap<u32, f64>,
    ) -> Vec<Option<Rect>> {
        let blocks = self.blocks.as_ref();
        blocks.map_or_else(Vec::new, |blocks| {
            plain_outlines(&self.plain.frames, blocks, rects, gaps)
        })
    }

    fn entries(&self) -> Vec<FrameEntry> {
        let blocks = self.blocks.as_ref();
        blocks.map_or_else(Vec::new, |blocks| {
            plain_entries(self.groups, &self.plain.frames, blocks)
        })
    }

    fn scene<'s>(
        &'s self,
        result: &'s LayoutResult,
        outlines: &'s [Option<Rect>],
        frame_entries: &'s [FrameEntry],
    ) -> Scene<'s> {
        Scene::undirected(Arranged {
            graph: &self.plain.graph,
            children_of: &self.plain.children_of,
            nodes: &result.nodes,
            frames: &self.plain.frames,
            outlines,
            blocks: self.blocks.as_ref(),
            groups: self.groups,
            frame_entries,
            options: self.options,
            routing: self.routing,
        })
    }
}

// 範囲を持たない図の枠の矩形。箱と一部共有する loose の枠だけ交差と分かる形へずらす (E-1)
fn plain_outlines(
    frames: &[Frame],
    blocks: &FrameBlocks,
    rects: &IndexMap<u32, Rect>,
    gaps: &IndexMap<u32, f64>,
) -> Vec<Option<Rect>> {
    let mut outlines: Vec<Option<Rect>> = frames
        .iter()
        .map(|frame| frame_outline(frame, rects))
        .collect();
    shift_shared_outlines(frames, blocks, rects, gaps, &mut outlines);
    outlines
}

fn gaps_of(result: &LayoutResult) -> IndexMap<u32, f64> {
    result
        .nodes
        .iter()
        .map(|(id, placed)| (*id, placed.gap))
        .collect()
}

// 3 章の「重なる」の許容 (接するだけは数えない)
const OVERLAP_TOLERANCE: f64 = 0.5;
// OVERLAP_TOLERANCE に、計算の丸めのぶんを足したもの
const SAFE_TOLERANCE: f64 = 1.0;

fn right_of(rect: &Rect) -> f64 {
    rect.x + rect.width
}

fn y_overlaps(a: &Rect, b: &Rect) -> bool {
    (a.y + a.height).min(b.y + b.height) - a.y.max(b.y) > OVERLAP_TOLERANCE
}

fn rects_overlap(a: &Rect, b: &Rect) -> bool {
    right_of(a).min(right_of(b)) - a.x.max(b.x) > OVERLAP_TOLERANCE && y_overlaps(a, b)
}

fn with_label(outline: &Rect) -> Rect {
    Rect {
        y: outline.y - LABEL_HEIGHT,
        height: outline.height + LABEL_HEIGHT,
        ..*outline
    }
}

// 枠と、メンバーからそれを持つ枠を引く表
struct SharedMembers<'a> {
    frames: &'a [Frame],
    holders: Holders,
}

impl<'a> SharedMembers<'a> {
    fn new(frames: &'a [Frame]) -> Self {
        SharedMembers {
            frames,
            holders: Holders::of_frames(frames),
        }
    }
}

// ずらす対象: loose の枠のうち、箱にした枠とメンバーを一部共有するもの。
// (frames の添字, 一部共有する箱の枠のいちばん右の辺) を frames の順に並べる。
// frames より後ろの添字の枠 (向きつきの経路の見えない枠) は数えない
fn partly_shared_loose(
    frames: &[Frame],
    blocks: &FrameBlocks,
    outlines: &[Option<Rect>],
) -> Vec<(usize, f64)> {
    if blocks.loose.is_empty() || blocks.blocks.is_empty() {
        return Vec::new();
    }
    let holders = Holders::of_blocks(frames, blocks);
    // 両方に属するノードがあり、どちらも他方の部分集合でない箱の枠を選ぶ。なければ None
    let box_right = |members: &[u32]| -> Option<f64> {
        let mut counts: HashMap<usize, usize> = HashMap::new();
        for &boxed in members.iter().flat_map(|&id| holders.of(id)) {
            *counts.entry(boxed).or_insert(0) += 1;
        }
        counts
            .into_iter()
            .filter(|&(boxed, common)| {
                common < members.len() && common < frames[boxed].members.len()
            })
            .map(|(boxed, _)| outlines[boxed].map_or(f64::NEG_INFINITY, |rect| right_of(&rect)))
            // 数でない辺は、いちばん左にあるとみなす
            .map(|right| right.max(f64::NEG_INFINITY))
            .reduce(f64::max)
    };
    // 同じメンバーの枠は、相手も同じ
    let mut settled: HashMap<&[u32], Option<f64>> = HashMap::new();
    blocks
        .loose
        .iter()
        .filter(|&&loose| loose < frames.len())
        .filter_map(|&loose| {
            let members = frames[loose].members.as_slice();
            let right = *settled.entry(members).or_insert_with(|| box_right(members));
            right.map(|right| (loose, right))
        })
        .collect()
}

// 辺の位置。小さい順に並べる
#[derive(Clone, Copy)]
struct Edge(f64);

impl Ord for Edge {
    fn cmp(&self, other: &Self) -> Ordering {
        self.0.total_cmp(&other.0)
    }
}

impl PartialOrd for Edge {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Edge {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}

impl Eq for Edge {}

// 同じメンバーの枠の、左右の辺。(辺の位置, frames の添字)
#[derive(Default)]
struct SetEdges {
    left: BTreeSet<(Edge, usize)>,
    right: BTreeSet<(Edge, usize)>,
}

impl SetEdges {
    fn insert(&mut self, index: usize, outline: &Rect) {
        self.left.insert((Edge(outline.x), index));
        self.right.insert((Edge(right_of(outline)), index));
    }

    fn remove(&mut self, index: usize, outline: &Rect) {
        self.left.remove(&(Edge(outline.x), index));
        self.right.remove(&(Edge(right_of(outline)), index));
    }
}

// いちばん左の辺。except の枠は数えない。なければ正の無限大
fn first_edge(edges: &BTreeSet<(Edge, usize)>, except: usize) -> f64 {
    edges
        .iter()
        .find(|(edge, index)| *index != except && !edge.0.is_nan())
        .map_or(f64::INFINITY, |(edge, _)| edge.0)
}

// 縦の範囲 down で、左の辺が from から limit までにある障害のうち、いちばん左の辺。なければ正の無限大。
// left_edges は障害の左の辺がありうる所の索引、edge_of は障害でなければ None。近い所から広げながら探し、見つかった所で終える
fn nearest_obstacle(
    left_edges: &RectIndex,
    down: [f64; 2],
    [from, limit]: [f64; 2],
    edge_of: impl Fn(usize) -> Option<f64>,
) -> f64 {
    let mut width = 64.0;
    loop {
        let end = from + width;
        let is_last = !(end.is_finite() && end < limit);
        let reach = if is_last { limit } else { end };
        let near = Extent {
            across: [from, reach],
            down,
        };
        let found = left_edges
            .matching(|extent| extent.meets(&near))
            .into_iter()
            .filter_map(&edge_of)
            .fold(f64::INFINITY, f64::min);
        if is_last || found <= reach {
            return found;
        }
        width *= 4.0;
    }
}

// 左の辺だけの範囲。reach は、右へ動きうる幅
fn left_edge(rect: &Rect, reach: f64) -> Extent {
    Extent::of(&Rect {
        width: reach,
        ..*rect
    })
}

// E-1 (設計 3 章の「メンバーを一部共有する枠の組の見た目」)。
// 対象の枠の outline の左の辺を side/2 右へ (含まれる枠の左の辺を越えない所まで) 動かし、右の辺を max(自分の右の辺, 共有する箱の枠の右の辺) + side × 2 まで広げる。
// 右の辺は、メンバーでないノード (gap 込み)、メンバーの交わらない枠 (ラベルの行込み) の左の端と、その枠を含む枠の右の辺で止め、
// 自分の右の辺より内側には戻さない。止めた右の辺が箱の枠の右の辺を越えなければ、右で交差が見えないのでずらさない。
// 先に決めた対象のずれは後の対象の障害に入る。ノードの矩形は動かさない
fn shift_shared_outlines(
    frames: &[Frame],
    blocks: &FrameBlocks,
    rects: &IndexMap<u32, Rect>,
    gaps: &IndexMap<u32, f64>,
    outlines: &mut [Option<Rect>],
) {
    // 箱の枠はずらさないので、その右の辺は先に決まる
    let targets = partly_shared_loose(frames, blocks, outlines);
    if targets.is_empty() {
        return;
    }
    // 同じメンバーの枠は、ほかの枠との包含も共有も同じなので、集合ごとにまとめて調べる
    let mut sets: IndexSet<Vec<u32>> = IndexSet::new();
    let set_of: Vec<usize> = frames
        .iter()
        .map(|frame| {
            let mut members = frame.members.clone();
            members.sort_unstable();
            members.dedup();
            sets.insert_full(members).0
        })
        .collect();
    let relations = SetRelations::new(sets.iter().map(Vec::as_slice).collect());
    let mut edges: Vec<SetEdges> = sets.iter().map(|_| SetEdges::default()).collect();
    for (index, outline) in outlines.iter().enumerate() {
        if let Some(outline) = outline {
            edges[set_of[index]].insert(index, outline);
        }
    }
    // 集合ごとの、全部のメンバーを含むほかの集合と、含まれるほかの集合
    let mut nested: HashMap<usize, [Vec<usize>; 2]> = HashMap::new();
    let side_of = |index: usize| frame_padding(frames[index].level).side;

    let nodes: Vec<(u32, Rect)> = rects
        .iter()
        .filter(|(_, rect)| rect.width > 0.0 && rect.height > 0.0)
        .map(|(&id, rect)| (id, with_gap(rect, gaps.get(&id).copied().unwrap_or(0.0))))
        .collect();
    let nodes_at = RectIndex::new(nodes.iter().map(|(_, rect)| left_edge(rect, 0.0)));
    // 対象の枠は、ずらしたあとにありうる所の全部で引く
    let mut reaches: Vec<f64> = vec![0.0; frames.len()];
    for &(index, _) in &targets {
        reaches[index] = side_of(index) / 2.0;
    }
    let nowhere = Rect {
        x: 0.0,
        y: 0.0,
        width: 0.0,
        height: 0.0,
    };
    let outlines_at = RectIndex::new(
        outlines
            .iter()
            .zip(reaches)
            .map(|(outline, reach)| left_edge(&with_label(&outline.unwrap_or(nowhere)), reach)),
    );
    for (index, box_right) in targets {
        let Some(base) = outlines[index] else {
            continue;
        };
        let set = set_of[index];
        let side = side_of(index);
        let [outer, inner] = nested.entry(set).or_insert_with(|| {
            [
                relations.around(set).collect(),
                relations.inside(set).collect(),
            ]
        });
        let limit = right_of(&base).max(box_right) + side * 2.0;
        let members = sets.get_index(set).map_or(&[][..], Vec::as_slice);
        let area = with_label(&base);
        let blocks = |obstacle: &Rect| {
            !rects_overlap(obstacle, &area)
                && right_of(obstacle) > right_of(&base)
                && y_overlaps(obstacle, &area)
        };
        // 縦に重なり、横には重ならず、右の辺が自分より右にある障害は、左の辺が自分の右の辺より (許容のぶんを除いて) 右にある。
        // 左右の辺の間が許容より狭ければ、どこにあっても横に重ならない。座標の桁が大きいと、足した幅が丸めで消えるので、
        // 幅の値ではなく辺どうしの差で見る
        let from = if right_of(&base) - base.x > OVERLAP_TOLERANCE {
            right_of(&base) - SAFE_TOLERANCE
        } else {
            f64::NEG_INFINITY
        };
        let down = Extent::of(&area).down;
        let beside_node = nearest_obstacle(&nodes_at, down, [from, limit], |at| {
            let (id, rect) = &nodes[at];
            let is_obstacle = blocks(rect) && members.binary_search(id).is_err();
            is_obstacle.then_some(rect.x)
        });
        let beside_frame = nearest_obstacle(&outlines_at, down, [from, limit], |other| {
            let outline = with_label(&outlines[other]?);
            let is_obstacle = blocks(&outline) && !relations.share(set, set_of[other]);
            is_obstacle.then_some(outline.x)
        });
        let enclosing = outer
            .iter()
            .chain([&set])
            .map(|&outer| first_edge(&edges[outer].right, index))
            .fold(f64::INFINITY, f64::min);
        let edge = limit
            .min(beside_node)
            .min(beside_frame)
            .min(enclosing)
            .max(right_of(&base));
        if edge > box_right + OVERLAP_TOLERANCE {
            // 左の辺は、L に含まれる枠 F (F のメンバーがすべて L のメンバー、F ≠ L) の左の辺
            // (F が先に決めた対象ならずらした後の値) を越えない所まで。含む枠を含まれる枠からはみ出させない (レビュー B-2)。
            // base の左の辺より左には戻さない
            let x = inner
                .iter()
                .chain([&set])
                .map(|&inner| first_edge(&edges[inner].left, index))
                .fold(base.x + side / 2.0, f64::min)
                .max(base.x);
            let shifted = Rect {
                x,
                width: edge - x,
                ..base
            };
            edges[set].remove(index, &base);
            edges[set].insert(index, &shifted);
            outlines[index] = Some(shifted);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::layout::layout_graph;
    use crate::types::{LayoutInputEdge, LayoutInputNode};

    fn group(id: &str) -> GroupDef {
        GroupDef {
            id: id.to_string(),
            label: id.to_string(),
            color: None,
            boundary: true,
            defined: true,
            icon: None,
            direction: None,
        }
    }

    // 1 ─ 2 (g) ─ 3 (g) の枝と、2 の兄弟の葉 4 を持つ木。枠 g は 2 と 3 を囲む
    fn input() -> LayoutInput {
        let node = |id: u32, groups: &[&str]| LayoutInputNode {
            id,
            label: format!("n{id}"),
            width: 40.0,
            height: 20.0,
            groups: groups.iter().map(|name| (*name).to_string()).collect(),
        };
        let edge = |source, target| LayoutInputEdge { source, target };
        LayoutInput {
            name: "pipeline".to_string(),
            nodes: vec![node(1, &[]), node(2, &["g"]), node(3, &["g"]), node(4, &[])],
            tree_edges: vec![edge(1, 2), edge(2, 3), edge(1, 4)],
            relations: Vec::new(),
            suppress_root_line: Vec::new(),
            folded: Vec::new(),
        }
    }

    fn groups_of() -> IndexMap<u32, Vec<String>> {
        IndexMap::from([(2, vec!["g".to_string()]), (3, vec!["g".to_string()])])
    }

    #[test]
    fn pipeline_without_frames_is_one_pass_of_layout_graph() {
        let result = layout_document(&input(), &[], &IndexMap::new(), None, None).unwrap();
        assert_eq!(result.passes, 1);
        assert!(result.frames.is_empty());
        let graph = project(&input()).unwrap();
        let plain = layout_graph(&graph, None).unwrap();
        let rects: IndexMap<u32, Rect> = plain.nodes.iter().map(|(id, p)| (*id, p.rect)).collect();
        assert_eq!(result.rects, rects);
        assert_eq!(result.graph, graph);
    }

    #[test]
    fn pipeline_frames_carry_outline_of_last_pass() {
        let result = layout_document(&input(), &[group("g")], &groups_of(), None, None).unwrap();
        assert_eq!(result.frames.len(), 1);
        assert_eq!(result.frames[0].frame.members, vec![2, 3]);
        assert_eq!(
            result.frames[0].outline,
            frame_outline(&result.frames[0].frame, &result.rects)
        );
        assert!(result.passes >= 1 && result.passes <= MAX_LAYOUT_PASSES);
    }

    #[test]
    fn pipeline_max_passes_zero_stops_after_first_pass() {
        let one = layout_document(&input(), &[group("g")], &groups_of(), None, Some(1)).unwrap();
        let zero = layout_document(&input(), &[group("g")], &groups_of(), None, Some(0)).unwrap();
        assert_eq!((one.passes, zero.passes), (1, 1));
        assert_eq!(one, zero);
    }

    #[test]
    fn pipeline_ignores_extra_spacing_given_in_options() {
        let given = LayoutOptions {
            extra_spacing: Some(ExtraSpacing {
                frames: Vec::new(),
                rects: Some(IndexMap::from([(
                    2,
                    Rect {
                        x: 0.0,
                        y: -500.0,
                        width: 1.0,
                        height: 1000.0,
                    },
                )])),
            }),
            ..LAYOUT_DEFAULTS
        };
        let with =
            layout_document(&input(), &[group("g")], &groups_of(), Some(given), None).unwrap();
        let without = layout_document(&input(), &[group("g")], &groups_of(), None, None).unwrap();
        assert_eq!(with, without);
    }

    #[test]
    fn pipeline_boundary_json_has_contract_fields_only() {
        let result = layout_document(&input(), &[group("g")], &groups_of(), None, None).unwrap();
        let value = serde_json::to_value(&result).unwrap();
        let keys: Vec<&str> = value
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            vec![
                "graph", "frames", "rects", "gaps", "edges", "bounds", "plannedX", "nodeSize",
                "passes", "routing"
            ]
        );
        let frame_keys: Vec<&str> = value["frames"][0]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(frame_keys, vec!["group", "members", "level", "outline"]);
        let back: LayoutDocumentResult = serde_json::from_value(value).unwrap();
        assert_eq!(back.spacing, Vec::new());
        assert_eq!(
            LayoutDocumentResult {
                spacing: Vec::new(),
                ..result
            },
            back
        );
    }

    // ノードの矩形だけから作る枠の矩形は、並べたときの矩形と同じ。根が 2 つの枠は、枠の辺から分かれ目の線まで 20、
    // そこから根まで 20。元の項目を集める枠は、中身の下から枠の下まで 40
    #[test]
    fn pipeline_outlines_from_places_are_the_same_as_laid_out() {
        let doc = share::document(
            "\
---
markdag:
    relations:
        join:
            - 受付 & 審査 --> 片付け
    groups:
        flow:
            boundary: true
            direction: TB
        day:
            boundary: true
---
# 計画
## 当日 %day
### 受付 %day %flow
### 審査 %day %flow
### 食事 %day
## 片付け
",
        );
        let options = LAYOUT_DEFAULTS;
        let laid = layout_directed(&doc.input, &doc.groups, &doc.groups_of, &options).unwrap();
        let boxes = &laid.structure.boxes;
        let around = |given: &[Option<Rect>]| {
            outlines_around(
                &boxes.frames,
                &boxes.blocks,
                &boxes.ranges,
                &laid.structure.aggregates,
                &laid.result.rects,
                given,
                &options,
            )
        };
        let outlines: Vec<Option<Rect>> =
            laid.result.frames.iter().map(|item| item.outline).collect();
        assert_eq!(outlines.len(), 2);
        assert_eq!(around(&[]), outlines);

        let index_of = |key: &str| {
            let mut frames = boxes.frames.iter();
            frames.position(|item| item.group.id == key).unwrap()
        };
        let edges_of = |index: usize| {
            let rects = boxes.frames[index]
                .members
                .iter()
                .map(|id| laid.result.rects[id]);
            let content: Vec<Rect> = rects.collect();
            let top = content
                .iter()
                .map(|rect| rect.y)
                .fold(f64::INFINITY, f64::min);
            let bottoms = content.iter().map(|rect| rect.y + rect.height);
            let bottom = bottoms.fold(f64::NEG_INFINITY, f64::max);
            let frame = outlines[index].unwrap();
            [top - frame.y, frame.y + frame.height - bottom]
        };
        let flow = index_of("flow");
        assert_eq!(edges_of(flow)[0], 40.0);
        assert_eq!(edges_of(index_of("day"))[1], 40.0);

        // 決まっている矩形は作り直さない
        let moved = Rect {
            x: -500.0,
            ..outlines[flow].unwrap()
        };
        let mut given = outlines.clone();
        given[flow] = Some(moved);
        assert_eq!(around(&given), given);
    }

    // 1 つずつ動かした子の並びが、付け替えた graph から作り直した並びと同じ (Markdown の子が先、付け替えた子があと、
    // どちらも文書の順)。Markdown の親へ戻しても、付け替えた子のある親へ足しても同じ
    #[test]
    fn pipeline_child_order_follows_every_move() {
        let source = "# 根\n## a\n- a1\n- a2\n## b\n- b1\n## c\n- c1\n## d\n";
        let nodes: Vec<LayoutInputNode> = crate::parse::parse_document(source)
            .nodes
            .iter()
            .map(|node| LayoutInputNode {
                id: node.id,
                label: node.ref_text.clone(),
                width: 40.0,
                height: 20.0,
                groups: Vec::new(),
            })
            .collect();
        let tree_edges = crate::parse::parse_document(source)
            .nodes
            .iter()
            .filter_map(|node| {
                node.parent.map(|parent| LayoutInputEdge {
                    source: parent,
                    target: node.id,
                })
            })
            .collect();
        let id = |label: &str| {
            nodes
                .iter()
                .find(|node| node.label == label)
                .expect("ノードがある")
                .id
        };
        let moves = [
            ("d", "a"),
            ("c", "a"),
            ("b", "a"),
            ("a2", "c"),
            ("c", "根"),
            ("a2", "a"),
            ("d", "b1"),
            ("b", "根"),
        ]
        .map(|(child, parent)| (id(child), id(parent)));
        let mut graph = project(&LayoutInput {
            nodes,
            tree_edges,
            relations: Vec::new(),
            ..input()
        })
        .expect("射影できる");
        let mut order = ChildOrder::new(&graph);
        for (child, parent) in moves {
            let from = graph.layout_parent[&child];
            order.move_child(child, from, parent);
            graph.layout_parent.insert(child, parent);
            assert_eq!(order.children_of, layout_children_of(&graph));
        }
    }

    #[test]
    fn pipeline_propagates_project_error() {
        let mut empty = input();
        empty.nodes.clear();
        let direct = project(&empty).err();
        assert!(direct.is_some());
        let piped = layout_document(&empty, &[], &IndexMap::new(), None, None).err();
        assert_eq!(direct, piped);
    }

    // 段 5 (配置の流れ) の単体テスト。期待は設計 (段 5 の「確かめること」、3 章の不変条件と重なりの規定、Q4-b、7 章の出口と passes) から導く。
    // 実装より先に書いたので、次のシグネチャを仮定する (実装役が変えたら、ここと記録を合わせる):
    //     pub struct FrameBoxCounts { pub boxed: usize, pub loose: usize }   (Debug, Clone, Copy, PartialEq, Eq)
    //     pub fn layout_document_with_counts(input: &LayoutInput, groups: &[GroupDef], groups_of: &IndexMap<u32, Vec<String>>,
    //         options: Option<LayoutOptions>, max_passes: Option<usize>) -> Result<(LayoutDocumentResult, FrameBoxCounts), LayoutError>
    //     fn adopted_pass(scores: &[(usize, f64)]) -> usize
    //         回ごとの (入り込みの数, bounds の面積) の並びから、採る回 (1 始まり) を返す。並びは入り込みが 0 の回で終わる
    mod flow {
        use std::collections::HashSet;

        use indexmap::IndexMap;

        use super::super::{
            FrameBoxCounts, LayoutDocumentResult, MAX_LAYOUT_PASSES, adopted_pass,
            directed_structure, layout_document, layout_document_with_counts,
        };
        use super::{group, groups_of as small_groups_of, input as small_input};
        use crate::layout::frames::{
            Frame, LABEL_HEIGHT, compute_frames, count_intruders, frame_blocks, frame_outline,
            frame_spacing,
        };
        use crate::layout::layout::{
            ExtraSpacing, LAYOUT_DEFAULTS, LayoutOptions, layout_children_of, layout_graph,
            layout_graph_framed,
        };
        use crate::layout::project::{VisibleEdgeKind, project};
        use crate::model::model::{ModelOptions, build_model};
        use crate::parse::parse_document;
        use crate::types::{
            Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode,
            LayoutInputRelation, Rect, RelationKind, Severity,
        };

        // 3 章の許容 (接するだけは数えない)
        const TOLERANCE: f64 = 0.5;

        // loose-frames.md の例 1 の文書の写し (元の置き場所は git に入らないので、ここに写す)
        const EXAMPLE1: &str = concat!(
            "---\n",
            "title: 画面の改修\n",
            "markdag:\n",
            "    relations:\n",
            "        chain:\n",
            "            - 設計 --> エラー文言と案内文の見直し\n",
            "            - 入力画面の改修 --> 告知\n",
            "    groups:\n",
            "        copy:\n",
            "            label: 文言チーム\n",
            "            color: \"#E0A100\"\n",
            "            boundary: true\n",
            "            members:\n",
            "                - 入力画面の改修\n",
            "                - エラー文言と案内文の見直し\n",
            "---\n",
            "\n",
            "# 画面の改修\n",
            "\n",
            "## 設計\n",
            "- 入力画面の改修\n",
            "\n",
            "## エラー文言と案内文の見直し\n",
            "\n",
            "## 告知\n",
        );

        // loose-frames.md の例 2 の文書の写し
        const EXAMPLE2: &str = concat!(
            "---\n",
            "title: 決済の導入\n",
            "markdag:\n",
            "    relations:\n",
            "        chain:\n",
            "            - 開発 --> 脆弱性診断 --> 本番反映\n",
            "    groups:\n",
            "        security:\n",
            "            label: セキュリティ確認\n",
            "            color: \"#D64545\"\n",
            "            boundary: true\n",
            "            members:\n",
            "                - 決済APIとWebhookの実装\n",
            "                - 脆弱性診断\n",
            "---\n",
            "\n",
            "# 決済の導入\n",
            "\n",
            "## 開発\n",
            "- 画面\n",
            "- 決済APIとWebhookの実装\n",
            "\n",
            "## 脆弱性診断\n",
            "\n",
            "## 本番反映\n",
        );

        // design.md の Q4 の例 4 (一部だけ重なる枠)。groups の順は p、q
        const EXAMPLE4: &str = concat!(
            "---\n",
            "title: 一部だけ重なる枠\n",
            "markdag:\n",
            "    groups:\n",
            "        p:\n",
            "            label: 企画\n",
            "            boundary: true\n",
            "        q:\n",
            "            label: 開発\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# 一部だけ重なる枠\n",
            "\n",
            "## 要件 %p\n",
            "\n",
            "## 試作 %p %q\n",
            "- 画面\n",
            "- API\n",
            "- 計測\n",
            "\n",
            "## 実装 %q\n",
        );

        // レビュー B-1 の入力: 例 4 (partial-share-heading) の「試作」の子を 2 つにしたもの。
        // 1 回目は loose の q の上の張り出しを frame_clearance でしか見込めず、要件が q のラベルの行にだけ入る
        const EXAMPLE4_TWO_CHILDREN: &str = concat!(
            "---\n",
            "title: 一部共有と出口\n",
            "markdag:\n",
            "    groups:\n",
            "        p:\n",
            "            label: 企画\n",
            "            boundary: true\n",
            "        q:\n",
            "            label: 開発\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# 一部共有と出口\n",
            "\n",
            "## 要件 %p\n",
            "\n",
            "## 試作 %p %q\n",
            "- 画面\n",
            "- API\n",
            "\n",
            "## 実装 %q\n",
        );

        const NOTATION: &str = include_str!("../../../../docs/examples/notation.md");

        // 枠のない文書の I3 の入力 (名前、入力、groups、groups_of)
        type FramelessCase<'a> = (
            &'a str,
            &'a LayoutInput,
            Vec<GroupDef>,
            IndexMap<u32, Vec<String>>,
        );

        struct Document {
            input: LayoutInput,
            groups: Vec<GroupDef>,
            groups_of: IndexMap<u32, Vec<String>>,
        }

        // 審判の harness と同じ疑似の大きさ (参照用のテキストのコードポイントの数 x 8 + 16、高さは 20 + 改行の数 x 14) で入力を組む
        fn document(source: &str) -> Document {
            let parsed = parse_document(source);
            let model = build_model(
                &parsed.nodes,
                &parsed.frontmatter,
                Some(source),
                &ModelOptions::default(),
            );
            let errors: Vec<&str> = model
                .diagnostics
                .iter()
                .filter(|item| item.severity == Severity::Error)
                .map(|item| item.code.as_str())
                .collect();
            assert!(errors.is_empty(), "文書に error がある: {errors:?}");
            let nodes = parsed
                .nodes
                .iter()
                .map(|node| LayoutInputNode {
                    id: node.id,
                    label: node.ref_text.clone(),
                    width: if node.ref_text.is_empty() {
                        0.0
                    } else {
                        node.ref_text.chars().count() as f64 * 8.0 + 16.0
                    },
                    height: 20.0 + node.html.matches('\n').count() as f64 * 14.0,
                    groups: node.groups.clone(),
                })
                .collect();
            let tree_edges = parsed
                .nodes
                .iter()
                .filter_map(|node| {
                    node.parent.map(|parent| LayoutInputEdge {
                        source: parent,
                        target: node.id,
                    })
                })
                .collect();
            Document {
                input: LayoutInput {
                    name: "flow".to_string(),
                    nodes,
                    tree_edges,
                    relations: model.relations.clone(),
                    suppress_root_line: model.suppress_root_line.clone(),
                    folded: Vec::new(),
                },
                groups: model.groups.clone(),
                groups_of: model.groups_of.clone(),
            }
        }

        // 例 4 の groups の順を入れ替えたもの (q が先)
        fn example4_q_first() -> Document {
            let swapped = EXAMPLE4.replace(
                    "        p:\n            label: 企画\n            boundary: true\n        q:\n            label: 開発\n            boundary: true\n",
                    "        q:\n            label: 開発\n            boundary: true\n        p:\n            label: 企画\n            boundary: true\n",
                );
            assert_ne!(swapped, EXAMPLE4);
            document(&swapped)
        }

        // docs/examples/notation.md を縮めたもの (試作の単体テストの入力)。1 root / 2 要件 / 3 設計 %d (4 画面、5 API) /
        // 6 実装 %b (7 FE (8、9、10)、11 BE (12、13)) / 14 検証 (15、16)。要件 --> 設計/*、設計 --> 実装 --> 検証、10 & 13 --> 検証、12 --> 9
        fn notation_like() -> Document {
            let parents: [(u32, u32); 15] = [
                (1, 2),
                (1, 3),
                (3, 4),
                (3, 5),
                (1, 6),
                (6, 7),
                (7, 8),
                (7, 9),
                (7, 10),
                (6, 11),
                (11, 12),
                (11, 13),
                (1, 14),
                (14, 15),
                (14, 16),
            ];
            let relation = |kind, source, target| LayoutInputRelation {
                source,
                target,
                kind,
                origin: format!("{source} --> {target}"),
            };
            let input = LayoutInput {
                name: "notation-like".to_string(),
                nodes: (1..=16)
                    .map(|id| LayoutInputNode {
                        id,
                        label: format!("n{id}"),
                        width: 60.0,
                        height: 20.0,
                        groups: Vec::new(),
                    })
                    .collect(),
                tree_edges: parents
                    .iter()
                    .map(|&(source, target)| LayoutInputEdge { source, target })
                    .collect(),
                relations: vec![
                    relation(RelationKind::Fork, 2, 4),
                    relation(RelationKind::Fork, 2, 5),
                    relation(RelationKind::Chain, 3, 6),
                    relation(RelationKind::Chain, 6, 14),
                    relation(RelationKind::Join, 10, 14),
                    relation(RelationKind::Join, 13, 14),
                    relation(RelationKind::Depends, 12, 9),
                ],
                suppress_root_line: vec![6, 14],
                folded: Vec::new(),
            };
            let groups_of = (1..=16)
                .map(|id| {
                    let list = match id {
                        3..=5 => vec!["d".to_string()],
                        6..=13 => vec!["b".to_string()],
                        _ => Vec::new(),
                    };
                    (id, list)
                })
                .collect();
            Document {
                input,
                groups: vec![group("d"), group("b")],
                groups_of,
            }
        }

        fn run(doc: &Document) -> (LayoutDocumentResult, FrameBoxCounts) {
            layout_document_with_counts(&doc.input, &doc.groups, &doc.groups_of, None, None)
                .unwrap()
        }

        fn id_of(doc: &Document, label: &str) -> u32 {
            doc.input
                .nodes
                .iter()
                .find(|node| node.label == label)
                .map(|node| node.id)
                .unwrap_or_else(|| panic!("ノード {label} がない"))
        }

        fn frames_of(result: &LayoutDocumentResult) -> Vec<Frame> {
            result
                .frames
                .iter()
                .map(|entry| entry.frame.clone())
                .collect()
        }

        fn group_ids(result: &LayoutDocumentResult) -> Vec<&str> {
            result
                .frames
                .iter()
                .map(|entry| entry.frame.group.id.as_str())
                .collect()
        }

        // 3 章の「重なる」: x の重なりの幅と y の重なりの幅が、どちらも許容を超える
        fn overlaps(a: &Rect, b: &Rect) -> bool {
            let x = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
            let y = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
            x > TOLERANCE && y > TOLERANCE
        }

        fn contains(outer: &Rect, inner: &Rect) -> bool {
            inner.x >= outer.x - TOLERANCE
                && inner.y >= outer.y - TOLERANCE
                && inner.x + inner.width <= outer.x + outer.width + TOLERANCE
                && inner.y + inner.height <= outer.y + outer.height + TOLERANCE
        }

        // 3 章の「枠の矩形」: outline を上へ LABEL_HEIGHT 広げたもの
        fn with_label(outline: &Rect) -> Rect {
            Rect {
                y: outline.y - LABEL_HEIGHT,
                height: outline.height + LABEL_HEIGHT,
                ..*outline
            }
        }

        // view の withGap: 本体の左に確保した余白を足した矩形
        fn with_gap(rect: &Rect, gap: f64) -> Rect {
            Rect {
                x: rect.x - gap,
                width: rect.width + gap,
                ..*rect
            }
        }

        // I1: 枠の矩形に入る、メンバーでないノード (本体の矩形か、gap を足した矩形のどちらかが重なる)。幅か高さが 0 のノードは除く
        fn intruders(result: &LayoutDocumentResult, index: usize) -> Vec<u32> {
            let entry = &result.frames[index];
            let Some(outline) = entry.outline else {
                return Vec::new();
            };
            let area = with_label(&outline);
            result
                .rects
                .iter()
                .filter(|(id, rect)| {
                    let gap = result.gaps.get(*id).copied().unwrap_or(0.0);
                    rect.width > 0.0
                        && rect.height > 0.0
                        && !entry.frame.members.contains(id)
                        && (overlaps(rect, &area) || overlaps(&with_gap(rect, gap), &area))
                })
                .map(|(id, _)| *id)
                .collect()
        }

        fn shares_members(a: &Frame, b: &Frame) -> bool {
            a.members.iter().any(|id| b.members.contains(id))
        }

        fn is_subset(inner: &Frame, outer: &Frame) -> bool {
            inner.members.iter().all(|id| outer.members.contains(id))
        }

        pub(super) struct Report {
            pub(super) boxed: Vec<usize>,
            pub(super) loose: Vec<usize>,
            pub(super) loose_intruders: usize,
            pub(super) loose_overlaps: usize,
        }

        // 3 章の不変条件 I1、I2、I10、I5 を結果だけから確かめる。箱にした枠は 0 を assert し、loose の枠が関わるものは数えて返す。
        // 箱かどうかは、結果の graph と frames に frame_blocks (段 1) を当てて決める
        pub(super) fn check_invariants(
            name: &str,
            result: &LayoutDocumentResult,
            options: &LayoutOptions,
        ) -> Report {
            let frames = frames_of(result);
            let blocks = frame_blocks(&result.graph, &frames, &layout_children_of(&result.graph));
            let boxed: HashSet<usize> = blocks.blocks.iter().map(|block| block.frame).collect();
            let mut report = Report {
                boxed: {
                    let mut list: Vec<usize> = boxed.iter().copied().collect();
                    list.sort_unstable();
                    list
                },
                loose: blocks.loose.clone(),
                loose_intruders: 0,
                loose_overlaps: 0,
            };
            for (index, frame) in frames.iter().enumerate() {
                let found = intruders(result, index);
                if boxed.contains(&index) {
                    assert!(
                        found.is_empty(),
                        "{name}: 箱にした枠 {} {:?} にメンバーでないノード {found:?} が入る (I1)",
                        frame.group.id,
                        frame.members
                    );
                } else {
                    report.loose_intruders += found.len();
                }
            }
            for a in 0..frames.len() {
                for b in a + 1..frames.len() {
                    let (Some(outline_a), Some(outline_b)) =
                        (result.frames[a].outline, result.frames[b].outline)
                    else {
                        continue;
                    };
                    let (frame_a, frame_b) = (&frames[a], &frames[b]);
                    let path = format!("{name}: 枠 {} と {}", frame_a.group.id, frame_b.group.id);
                    if !shares_members(frame_a, frame_b) {
                        // I2: メンバーが交わらない枠どうし
                        let hit = overlaps(&with_label(&outline_a), &with_label(&outline_b));
                        if boxed.contains(&a) && boxed.contains(&b) {
                            assert!(!hit, "{path}: メンバーが交わらない箱の枠が重なる (I2)");
                        } else if hit {
                            report.loose_overlaps += 1;
                        }
                        continue;
                    }
                    // メンバーを共有する組は規定で重なってよい。入れ子の箱の形 (I10) だけを見る
                    if !(boxed.contains(&a) && boxed.contains(&b)) {
                        continue;
                    }
                    let (inner, outer) =
                        if is_subset(frame_a, frame_b) && frame_a.level < frame_b.level {
                            (a, b)
                        } else if is_subset(frame_b, frame_a) && frame_b.level < frame_a.level {
                            (b, a)
                        } else if is_subset(frame_a, frame_b) && is_subset(frame_b, frame_a) {
                            // TODO(spec): メンバーも level も同じ 2 つの枠 (同じ id のグループが 2 つ) は、設計に内と外の決め方がない。
                            // 同じメンバーから作る矩形なので、同じ outline になることだけを見る
                            assert_eq!(outline_a, outline_b, "{path}: メンバーも level も同じ枠");
                            continue;
                        } else {
                            panic!("{path}: メンバーが一部だけ重なる枠を、両方とも箱にした");
                        };
                    let inner_area = with_label(&result.frames[inner].outline.unwrap());
                    let outer_outline = result.frames[outer].outline.unwrap();
                    assert!(
                        contains(&outer_outline, &inner_area),
                        "{path}: 内側の枠がラベルの行ごと外側の枠に収まらない (I10)"
                    );
                }
            }
            check_left_to_right(name, result, options);
            report
        }

        // I5: rect.x と plannedX の差が 0.5 以下。配置上の親子と、配置の計算から外されていない relations で、
        // 終点の rect.x ≥ 始点の右の端 + spacing_horizontal − 0.5
        // plannedX は今の経路 (最長路の x) の値なので、向きつきの経路の結果 (nodeDirections がある。direction を書かない図でも
        // 集約の組ができる文書。作った図を見る 18/18) では比べない。向きつきの経路の不変条件は tests/layout_ranges.rs が見る
        fn check_left_to_right(name: &str, result: &LayoutDocumentResult, options: &LayoutOptions) {
            for (id, rect) in &result.rects {
                if !result.node_directions.is_empty() {
                    break;
                }
                let planned = result.planned_x[id];
                assert!(
                    (rect.x - planned).abs() <= TOLERANCE,
                    "{name}: ノード {id} の x {} が plannedX {planned} と違う (I5)",
                    rect.x
                );
            }
            let mut pairs: Vec<(u32, u32)> = result
                .graph
                .layout_parent
                .iter()
                .map(|(child, parent)| (*parent, *child))
                .collect();
            for edge in &result.graph.edges {
                if edge.kind == VisibleEdgeKind::Tree || edge.excluded_from_layout {
                    continue;
                }
                if options.ignore_proxied_depends == Some(true)
                    && edge.kind == VisibleEdgeKind::Depends
                    && edge.proxied
                {
                    continue;
                }
                pairs.push((edge.source, edge.target));
            }
            for (source, target) in pairs {
                let (Some(from), Some(to)) = (result.rects.get(&source), result.rects.get(&target))
                else {
                    continue;
                };
                assert!(
                    to.x >= from.x + from.width + options.spacing_horizontal - TOLERANCE,
                    "{name}: {source} → {target} で終点が始点の右に来ない (I5)"
                );
            }
        }

        // Q4-b の止め方と採る回の比べ方で使う入り込みの数 (G-009): 全部の枠 (箱と loose) について、ずらす前の outline
        // (frame_outline) をラベルの行ごと見た枠の矩形に、メンバーでないノードの矩形 (gap を左に足した矩形でも見る) が
        // 許容 0.5 を超えて重なる組の数。3 章の I1 の定義と同じ。幅か高さが 0 のノードは除く
        fn label_row_intruders(
            frames: &[Frame],
            rects: &IndexMap<u32, Rect>,
            gaps: &IndexMap<u32, f64>,
        ) -> usize {
            let mut count = 0;
            for frame in frames {
                let Some(outline) = frame_outline(frame, rects) else {
                    continue;
                };
                let area = with_label(&outline);
                for (id, rect) in rects {
                    let gap = gaps.get(id).copied().unwrap_or(0.0);
                    if rect.width > 0.0
                        && rect.height > 0.0
                        && !frame.members.contains(id)
                        && (overlaps(rect, &area) || overlaps(&with_gap(rect, gap), &area))
                    {
                        count += 1;
                    }
                }
            }
            count
        }

        // Q4-b を設計の文から組んだ参照。loose の枠だけを前回の矩形の余白 (between) に渡して layout_graph_framed を回し、
        // 入り込みの数 (label_row_intruders。G-009) が 0 の回か上限で止める
        struct ReferencePass {
            intruders: usize,
            area: f64,
            rects: IndexMap<u32, Rect>,
        }

        fn reference_passes(
            doc: &Document,
            options: &LayoutOptions,
            max_passes: usize,
        ) -> Vec<ReferencePass> {
            let graph = project(&doc.input).unwrap();
            let children_of = layout_children_of(&graph);
            let frames = compute_frames(&graph, &doc.groups, &doc.groups_of, &children_of);
            let blocks = frame_blocks(&graph, &frames, &children_of);
            let loose: Vec<Frame> = blocks
                .loose
                .iter()
                .map(|&index| frames[index].clone())
                .collect();
            let mut passes: Vec<ReferencePass> = Vec::new();
            let mut previous: Option<IndexMap<u32, Rect>> = None;
            for _ in 0..max_passes.max(1) {
                // 1 回目も loose の枠を前回の矩形なし (frame_clearance のぶん) で渡す (旧と試作の流れと同じ。段 5 の実装がこの読みで実装した)
                let spacing = frame_spacing(&loose, previous.as_ref());
                let mut between = |upper: u32, lower: u32| spacing.between(upper, lower);
                let layout = layout_graph_framed(
                    &graph,
                    Some(LayoutOptions {
                        extra_spacing: None,
                        ..options.clone()
                    }),
                    Some(&mut between),
                    &children_of,
                    &frames,
                    &blocks,
                )
                .unwrap();
                let rects: IndexMap<u32, Rect> = layout
                    .nodes
                    .iter()
                    .map(|(id, placed)| (*id, placed.rect))
                    .collect();
                let gaps: IndexMap<u32, f64> = layout
                    .nodes
                    .iter()
                    .map(|(id, placed)| (*id, placed.gap))
                    .collect();
                let intruders = label_row_intruders(&frames, &rects, &gaps);
                passes.push(ReferencePass {
                    intruders,
                    area: layout.bounds.width * layout.bounds.height,
                    rects: rects.clone(),
                });
                if intruders == 0 {
                    break;
                }
                previous = Some(rects);
            }
            passes
        }

        // Q4-b の採る回 (1 始まり): 入り込みが最も少ない回、同じなら面積が小さい回、さらに同じなら早い回
        fn reference_adopted(passes: &[ReferencePass]) -> usize {
            let mut best = 0;
            for (index, pass) in passes.iter().enumerate().skip(1) {
                let kept = &passes[best];
                if pass.intruders < kept.intruders
                    || (pass.intruders == kept.intruders && pass.area < kept.area)
                {
                    best = index;
                }
            }
            best + 1
        }

        fn same_bits<T: std::fmt::Debug>(a: &T, b: &T) -> bool {
            // f64 の Debug は -0 と 0 を分けて出すので、to_bits の比較の代わりにする
            format!("{a:?}") == format!("{b:?}")
        }

        #[test]
        fn pipeline_without_frames_matches_one_old_layout_graph_bit_for_bit() {
            // I3: 枠のない文書 (groups がない、boundary: true のグループがない) は、旧の 1 回の layout_graph と同じ。
            // boundary: true のグループは見えているメンバーが 1 つでも枠になるので、枠のない文書に入らない
            let narrow = LayoutOptions {
                spacing_horizontal: 10.0,
                spacing_vertical: 3.0,
                padding_x: 0.0,
                ..LAYOUT_DEFAULTS
            };
            let notation = document(NOTATION);
            let no_boundary: Vec<GroupDef> = notation
                .groups
                .iter()
                .map(|group| GroupDef {
                    boundary: false,
                    ..group.clone()
                })
                .collect();
            let like = notation_like();
            let small = small_input();
            let cases: Vec<FramelessCase> = vec![
                (
                    "notation の groups なし",
                    &notation.input,
                    Vec::new(),
                    IndexMap::new(),
                ),
                (
                    "notation の boundary なし",
                    &notation.input,
                    no_boundary,
                    notation.groups_of.clone(),
                ),
                (
                    "notation_like の groups なし",
                    &like.input,
                    Vec::new(),
                    IndexMap::new(),
                ),
                ("小さな木", &small, Vec::new(), IndexMap::new()),
            ];
            for (name, input, groups, groups_of) in cases {
                for options in [LAYOUT_DEFAULTS, narrow.clone()] {
                    let (result, counts) = layout_document_with_counts(
                        input,
                        &groups,
                        &groups_of,
                        Some(options.clone()),
                        None,
                    )
                    .unwrap();
                    assert!(result.frames.is_empty(), "{name}: 枠がない");
                    assert_eq!(result.passes, 1, "{name}: passes");
                    assert_eq!(counts, FrameBoxCounts { boxed: 0, loose: 0 }, "{name}");
                    // 集約の組ができる文書 (notation の join) は、枠がなくても direction: LR を書いた同じ文書と同じ結果
                    // (作った図を見る 18/18。0.14.0 では旧の layout_graph と同じだった)
                    let structure =
                        directed_structure(input, &groups, &groups_of, &options).unwrap();
                    if !structure.aggregates.is_empty() {
                        let written = layout_document_with_counts(
                            input,
                            &groups,
                            &groups_of,
                            Some(LayoutOptions {
                                direction: Some(Direction::Lr),
                                ..options.clone()
                            }),
                            None,
                        )
                        .unwrap();
                        assert_eq!((result, counts), written, "{name}: LR を書いた図と同じ");
                        continue;
                    }
                    let graph = project(input).unwrap();
                    assert_eq!(result.graph, graph, "{name}: graph");
                    // 旧の流れの 1 回目 (枠の余白は、枠が空の ExtraSpacing)
                    let old = layout_graph(
                        &graph,
                        Some(LayoutOptions {
                            extra_spacing: Some(ExtraSpacing {
                                frames: Vec::new(),
                                rects: None,
                            }),
                            ..options.clone()
                        }),
                    )
                    .unwrap();
                    let rects: IndexMap<u32, Rect> =
                        old.nodes.iter().map(|(id, p)| (*id, p.rect)).collect();
                    let gaps: IndexMap<u32, f64> =
                        old.nodes.iter().map(|(id, p)| (*id, p.gap)).collect();
                    assert!(same_bits(&result.rects, &rects), "{name}: rects");
                    assert!(same_bits(&result.gaps, &gaps), "{name}: gaps");
                    assert!(same_bits(&result.bounds, &old.bounds), "{name}: bounds");
                    assert!(
                        same_bits(&result.planned_x, &old.planned_x),
                        "{name}: plannedX"
                    );
                    assert!(
                        same_bits(&result.node_size, &old.flextree_params.node_size),
                        "{name}: nodeSize"
                    );
                    assert!(
                        same_bits(&result.spacing, &old.flextree_params.spacing),
                        "{name}: spacing"
                    );
                }
            }
        }

        #[test]
        fn pipeline_example1_boxes_copy_and_keeps_the_notice_out_in_one_pass() {
            let doc = document(EXAMPLE1);
            let (result, counts) = run(&doc);
            assert_eq!(group_ids(&result), ["copy"]);
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 0 });
            assert_eq!(result.passes, 1);
            assert_eq!(count_intruders(&frames_of(&result), &result.rects), 0);
            let report = check_invariants("例 1", &result, &LAYOUT_DEFAULTS);
            assert_eq!(report.boxed, vec![0]);
            // 告知 (出口の子) は copy の枠の右の外 (I6 の形。Q2-c)
            let notice = result.rects[&id_of(&doc, "告知")];
            let outline = result.frames[0].outline.unwrap();
            assert!(
                notice.x
                    >= outline.x + outline.width + LAYOUT_DEFAULTS.spacing_horizontal - TOLERANCE
            );
        }

        #[test]
        fn pipeline_example2_boxes_security_and_keeps_the_release_out_in_one_pass() {
            let doc = document(EXAMPLE2);
            let (result, counts) = run(&doc);
            assert_eq!(group_ids(&result), ["security"]);
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 0 });
            assert_eq!(result.passes, 1);
            assert_eq!(count_intruders(&frames_of(&result), &result.rects), 0);
            let report = check_invariants("例 2", &result, &LAYOUT_DEFAULTS);
            assert_eq!(report.boxed, vec![0]);
            let release = result.rects[&id_of(&doc, "本番反映")];
            let outline = result.frames[0].outline.unwrap();
            assert!(
                release.x
                    >= outline.x + outline.width + LAYOUT_DEFAULTS.spacing_horizontal - TOLERANCE
            );
        }

        #[test]
        fn pipeline_notation_has_no_intruders_and_no_frame_overlap_in_one_pass() {
            let doc = document(NOTATION);
            let (result, counts) = run(&doc);
            // qa は boundary がないので枠にならない
            assert_eq!(group_ids(&result), ["design", "build"]);
            assert_eq!(counts, FrameBoxCounts { boxed: 2, loose: 0 });
            assert_eq!(result.passes, 1);
            assert_eq!(count_intruders(&frames_of(&result), &result.rects), 0);
            let report = check_invariants("notation", &result, &LAYOUT_DEFAULTS);
            assert_eq!((report.loose_intruders, report.loose_overlaps), (0, 0));
            // design と build はメンバーが交わらないので、枠 (ラベルの行を含む) どうしも重ならない
            let (a, b) = (
                with_label(&result.frames[0].outline.unwrap()),
                with_label(&result.frames[1].outline.unwrap()),
            );
            assert!(!overlaps(&a, &b));
            // Q3-b: 実装と検証は、始点を含む枠の右の外に置く
            for (label, frame) in [("実装", 0), ("検証", 1)] {
                let rect = result.rects[&id_of(&doc, label)];
                let outline = result.frames[frame].outline.unwrap();
                assert!(
                    rect.x
                        >= outline.x + outline.width + LAYOUT_DEFAULTS.spacing_horizontal
                            - TOLERANCE,
                    "{label}"
                );
            }
            // I8: 同じ入力なら同じ結果
            let (again, _) = run(&doc);
            assert!(same_bits(&result, &again));
        }

        #[test]
        fn pipeline_notation_like_keeps_invariants_in_one_pass() {
            let doc = notation_like();
            let (result, counts) = run(&doc);
            assert_eq!(counts, FrameBoxCounts { boxed: 2, loose: 0 });
            assert_eq!(result.passes, 1);
            assert_eq!(count_intruders(&frames_of(&result), &result.rects), 0);
            let report = check_invariants("notation_like", &result, &LAYOUT_DEFAULTS);
            assert_eq!(report.boxed, vec![0, 1]);
        }

        #[test]
        fn pipeline_frames_keep_invariants_with_narrow_horizontal_spacing() {
            // 小さな木の枠 g を、spacing_horizontal を枠の横の余白より狭くして回す (枠の左の辺が親に食い込まない。I1)
            let narrow = LayoutOptions {
                spacing_horizontal: 10.0,
                ..LAYOUT_DEFAULTS
            };
            for doc in [notation_like(), document(NOTATION), document(EXAMPLE1)] {
                let (result, counts) = layout_document_with_counts(
                    &doc.input,
                    &doc.groups,
                    &doc.groups_of,
                    Some(narrow.clone()),
                    None,
                )
                .unwrap();
                assert_eq!(counts.loose, 0);
                assert_eq!(result.passes, 1);
                check_invariants("狭い spacing", &result, &narrow);
            }
            let (result, _) = layout_document_with_counts(
                &small_input(),
                &[group("g")],
                &small_groups_of(),
                Some(narrow.clone()),
                None,
            )
            .unwrap();
            check_invariants("小さな木", &result, &narrow);
        }

        #[test]
        fn pipeline_graph_and_frames_are_those_of_project_and_compute_frames() {
            // I4: graph と枠の group、members、level は、project と compute_frames を直に呼んだ結果と同じ
            for (name, doc) in [
                ("例 1", document(EXAMPLE1)),
                ("例 2", document(EXAMPLE2)),
                ("例 4", document(EXAMPLE4)),
                ("例 4 (q が先)", example4_q_first()),
                ("notation", document(NOTATION)),
                ("notation_like", notation_like()),
            ] {
                let (result, _) = run(&doc);
                let graph = project(&doc.input).unwrap();
                let frames = compute_frames(
                    &graph,
                    &doc.groups,
                    &doc.groups_of,
                    &layout_children_of(&graph),
                );
                // 集約の組ができる文書 (notation の join) は向きつきの経路の構造 (行き先の配置上の親を共通の親に替えた graph と
                // compute_frames_directed の枠)。作った図を見る 18/18。0.14.0 では project と compute_frames のまま
                let structure =
                    directed_structure(&doc.input, &doc.groups, &doc.groups_of, &LAYOUT_DEFAULTS)
                        .unwrap();
                if !structure.aggregates.is_empty() {
                    assert_eq!(result.graph, structure.graph, "{name}: graph");
                    assert_eq!(frames_of(&result), structure.frames, "{name}: frames");
                    continue;
                }
                assert_eq!(result.graph, graph, "{name}: graph");
                assert_eq!(frames_of(&result), frames, "{name}: frames");
            }
        }

        #[test]
        fn pipeline_partly_overlapping_frames_adopt_the_pass_by_the_q4_rule() {
            // 例 4。p と q はメンバーの数 (5) も level (0) も同じなので、安定な sort で frames の順 (groups に書いた順) が残り、
            // 先の p が箱、q が loose になる。この期待は frames の順に依る (A-6。q を先に書いた場合は次のテスト)
            let doc = document(EXAMPLE4);
            let (result, counts) = run(&doc);
            assert_eq!(group_ids(&result), ["p", "q"]);
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 1 });
            let report = check_invariants("例 4", &result, &LAYOUT_DEFAULTS);
            assert_eq!(
                (report.boxed.clone(), report.loose.clone()),
                (vec![0], vec![1])
            );

            let passes = reference_passes(&doc, &LAYOUT_DEFAULTS, MAX_LAYOUT_PASSES);
            let adopted = reference_adopted(&passes);
            assert!(result.passes >= 1 && result.passes <= MAX_LAYOUT_PASSES);
            assert_eq!(result.passes, adopted, "Q4-b の規則で採る回");
            assert!(
                same_bits(&result.rects, &passes[adopted - 1].rects),
                "採った回の矩形"
            );
            // 入り込みが 0 の回があれば、そこで止めてその回を採る
            if let Some(first_zero) = passes.iter().position(|pass| pass.intruders == 0) {
                assert_eq!(result.passes, first_zero + 1);
            }
            // outline は採った回の矩形から作る。箱の枠 p は frame_outline のまま、loose の q は E-1 の規則どおりにずれる
            // (右へ広げられないときは frame_outline のまま)。依頼者の E-1 の指摘 (2026-09-29) による期待の変更
            assert_eq!(
                result.frames[0].outline,
                frame_outline(&result.frames[0].frame, &result.rects)
            );
            assert_eq!(
                result
                    .frames
                    .iter()
                    .map(|entry| entry.outline)
                    .collect::<Vec<_>>(),
                super::share::expected_outlines(&result)
            );
            // p と q はメンバーを共有するので重なってよい (規定)。q の入り込みは件数を出すだけ
            eprintln!(
                "例 4: passes {}、loose の入り込み {}、loose の枠が関わる重なり {}、回ごとの入り込み {:?}",
                result.passes,
                report.loose_intruders,
                report.loose_overlaps,
                passes.iter().map(|pass| pass.intruders).collect::<Vec<_>>()
            );
        }

        #[test]
        fn pipeline_partly_overlapping_frames_box_the_frame_written_first() {
            // A-6: groups で q を先に書くと、q が箱、p が loose になる (入り込みを受ける枠が入れ替わる)
            let doc = example4_q_first();
            let (result, counts) = run(&doc);
            assert_eq!(group_ids(&result), ["q", "p"]);
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 1 });
            let report = check_invariants("例 4 (q が先)", &result, &LAYOUT_DEFAULTS);
            assert_eq!(
                (report.boxed.clone(), report.loose.clone()),
                (vec![0], vec![1])
            );
            let passes = reference_passes(&doc, &LAYOUT_DEFAULTS, MAX_LAYOUT_PASSES);
            assert_eq!(result.passes, reference_adopted(&passes));
            eprintln!(
                "例 4 (q が先): passes {}、loose の入り込み {}",
                result.passes, report.loose_intruders
            );
        }

        #[test]
        fn pipeline_partly_overlapping_frames_repeat_until_the_label_row_is_clear() {
            // レビュー B-1 (G-009)。Q4-b の止め方と採る回の比べ方の入り込みの数は、3 章の I1 の定義 (ラベルの行を含む枠の矩形、
            // 許容 0.5、gap を足した矩形でも見る) で数える。要件がラベルの行にだけ入る 1 回目で止めず、入り込みが 0 の回まで回す。
            // p が箱、q が loose (groups の順。A-6)
            let doc = document(EXAMPLE4_TWO_CHILDREN);
            let (result, counts) = run(&doc);
            assert_eq!(group_ids(&result), ["p", "q"]);
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 1 });
            let passes = reference_passes(&doc, &LAYOUT_DEFAULTS, MAX_LAYOUT_PASSES);
            let counted: Vec<usize> = passes.iter().map(|pass| pass.intruders).collect();
            // 1 回目は要件が q のラベルの行に入る。この入力で「減らせる入り込み」が残ることの前提
            assert!(counted[0] > 0, "1 回目の入り込み {counted:?}");
            let first_zero = counted
                .iter()
                .position(|&count| count == 0)
                .unwrap_or_else(|| panic!("上限までに入り込みが 0 の回がない {counted:?}"));
            assert_eq!(
                result.passes,
                first_zero + 1,
                "回ごとの入り込み {counted:?}"
            );
            assert!(result.passes >= 2);
            assert!(
                same_bits(&result.rects, &passes[first_zero].rects),
                "採った回の矩形"
            );
            let report = check_invariants("B-1", &result, &LAYOUT_DEFAULTS);
            assert_eq!(
                (report.loose_intruders, report.loose_overlaps),
                (0, 0),
                "loose の枠 q の入り込みと重なり"
            );
            let requirement = id_of(&doc, "要件");
            assert!(!intruders(&result, 1).contains(&requirement));
        }

        #[test]
        fn pipeline_passes_is_the_adopted_pass_within_max_passes() {
            // 7 章の passes の意味: 「採った回 (1 始まり)」。max_passes は上限で、0 は 1 と同じ
            let doc = document(EXAMPLE4);
            for max_passes in [0, 1, 2, 3, 4, 6] {
                let result = layout_document(
                    &doc.input,
                    &doc.groups,
                    &doc.groups_of,
                    None,
                    Some(max_passes),
                )
                .unwrap();
                let passes = reference_passes(&doc, &LAYOUT_DEFAULTS, max_passes);
                let adopted = reference_adopted(&passes);
                assert!(
                    result.passes >= 1 && result.passes <= max_passes.max(1),
                    "上限 {max_passes}"
                );
                assert_eq!(result.passes, adopted, "上限 {max_passes}");
                assert!(
                    same_bits(&result.rects, &passes[adopted - 1].rects),
                    "上限 {max_passes}: 採った回の矩形"
                );
            }
            let zero =
                layout_document(&doc.input, &doc.groups, &doc.groups_of, None, Some(0)).unwrap();
            let one =
                layout_document(&doc.input, &doc.groups, &doc.groups_of, None, Some(1)).unwrap();
            assert_eq!(zero, one);
            // loose がなければ 1 (I7)
            for doc in [document(EXAMPLE1), document(NOTATION)] {
                for max_passes in [None, Some(0), Some(4), Some(6)] {
                    let result =
                        layout_document(&doc.input, &doc.groups, &doc.groups_of, None, max_passes)
                            .unwrap();
                    assert_eq!(result.passes, 1);
                }
            }
        }

        #[test]
        fn pipeline_counts_report_boxes_loose_frames_and_the_adopted_pass() {
            // 7 章の出口の案 1: (LayoutDocumentResult, FrameBoxCounts) を返し、前半は layout_document の結果そのもの。
            // 採った回は result.passes で取る
            let cases: Vec<(&str, Document, FrameBoxCounts)> = vec![
                (
                    "枠なし",
                    Document {
                        input: small_input(),
                        groups: Vec::new(),
                        groups_of: IndexMap::new(),
                    },
                    FrameBoxCounts { boxed: 0, loose: 0 },
                ),
                (
                    "小さな木の枠 g",
                    Document {
                        input: small_input(),
                        groups: vec![group("g")],
                        groups_of: small_groups_of(),
                    },
                    FrameBoxCounts { boxed: 1, loose: 0 },
                ),
                (
                    "例 1",
                    document(EXAMPLE1),
                    FrameBoxCounts { boxed: 1, loose: 0 },
                ),
                (
                    "例 2",
                    document(EXAMPLE2),
                    FrameBoxCounts { boxed: 1, loose: 0 },
                ),
                (
                    "notation",
                    document(NOTATION),
                    FrameBoxCounts { boxed: 2, loose: 0 },
                ),
                (
                    "notation_like",
                    notation_like(),
                    FrameBoxCounts { boxed: 2, loose: 0 },
                ),
                (
                    "例 4",
                    document(EXAMPLE4),
                    FrameBoxCounts { boxed: 1, loose: 1 },
                ),
                (
                    "例 4 (q が先)",
                    example4_q_first(),
                    FrameBoxCounts { boxed: 1, loose: 1 },
                ),
            ];
            for (name, doc, expected) in cases {
                for max_passes in [None, Some(1), Some(2)] {
                    let (result, counts) = layout_document_with_counts(
                        &doc.input,
                        &doc.groups,
                        &doc.groups_of,
                        None,
                        max_passes,
                    )
                    .unwrap();
                    assert_eq!(counts, expected, "{name}");
                    assert_eq!(
                        result,
                        layout_document(&doc.input, &doc.groups, &doc.groups_of, None, max_passes)
                            .unwrap(),
                        "{name}: 前半は layout_document の結果"
                    );
                    // 箱の数と箱にできない枠の数は、結果の graph と frames に frame_blocks を当てた数
                    let frames = frames_of(&result);
                    let blocks =
                        frame_blocks(&result.graph, &frames, &layout_children_of(&result.graph));
                    assert_eq!(
                        (counts.boxed, counts.loose),
                        (blocks.blocks.len(), blocks.loose.len()),
                        "{name}"
                    );
                    assert_eq!(counts.boxed + counts.loose, result.frames.len(), "{name}");
                    if counts.loose == 0 {
                        assert_eq!(result.passes, 1, "{name}: loose がなければ 1 回 (I7)");
                    }
                }
            }
            // 誤りは layout_document と同じ
            let mut empty = small_input();
            empty.nodes.clear();
            assert_eq!(
                layout_document_with_counts(&empty, &[], &IndexMap::new(), None, None).err(),
                layout_document(&empty, &[], &IndexMap::new(), None, None).err()
            );
        }

        #[test]
        fn pipeline_adopted_pass_prefers_the_fewest_intruders() {
            assert_eq!(
                adopted_pass(&[(3, 10.0), (1, 900.0), (2, 5.0), (1, 950.0)]),
                2
            );
            assert_eq!(adopted_pass(&[(4, 1.0), (3, 2.0), (2, 3.0), (1, 4.0)]), 4);
        }

        #[test]
        fn pipeline_adopted_pass_breaks_intruder_ties_by_the_smaller_area() {
            assert_eq!(
                adopted_pass(&[(2, 100.0), (1, 400.0), (1, 300.0), (1, 350.0)]),
                3
            );
            // 発散した回 (notation の旧の 340 → 682 → 1406 → 2842 のような伸び方) は面積で外れる
            assert_eq!(
                adopted_pass(&[
                    (6, 340.0 * 500.0),
                    (6, 682.0 * 500.0),
                    (6, 1406.0 * 500.0),
                    (6, 2842.0 * 500.0)
                ]),
                1
            );
        }

        #[test]
        fn pipeline_adopted_pass_breaks_full_ties_by_the_earlier_pass() {
            // 入り込みも面積も同じ回が並ぶ (わざと同点にした入力)
            assert_eq!(
                adopted_pass(&[(1, 300.0), (2, 100.0), (1, 300.0), (1, 300.0)]),
                1
            );
            assert_eq!(
                adopted_pass(&[(2, 50.0), (2, 50.0), (2, 50.0), (2, 50.0)]),
                1
            );
            assert_eq!(adopted_pass(&[(4, 0.0), (1, 200.0), (1, 200.0)]), 2);
        }

        #[test]
        fn pipeline_adopted_pass_takes_the_pass_without_intruders() {
            // 入り込みが 0 の回で止めるので、並びはその回で終わる。面積が大きくても 0 の回を採る
            assert_eq!(adopted_pass(&[(1, 100.0), (0, 900.0)]), 2);
            assert_eq!(adopted_pass(&[(0, 900.0)]), 1);
            assert_eq!(adopted_pass(&[(5, 1.0)]), 1);
        }
    }

    // E-1 (2026-09-29 依頼者。量はメインの決定): メンバーを一部共有する枠の組の見た目。design.md 3 章の
    // 「メンバーを一部共有する枠の組の見た目」と段 5 の 6。loose の枠 L で、箱にした枠とメンバーを一部共有するものは、
    // outline の左の辺を side/2 右へ動かし、右の辺を max(L の frame_outline の右の辺, 共有する箱の枠の右の辺) + side × 2 まで広げる
    // (side = frame_padding(level).side。上下の辺は変えない。右の辺の目標は 2026-09-29、branches の食い違いによる)。
    // 右へ広げた所にメンバーでないノード、メンバーの交わらない枠があればその手前まで、含む枠の右の辺まで。
    // それで右の辺が箱の枠の右の辺を越えなければずらさない。ほかの枠の outline は frame_outline のまま。
    // 入力は testdata/acceptance/frames/ の例をそのまま読む (折りたたみは Markdown のコメントの指定から作る)
    pub(super) mod share {
        use std::collections::HashSet;

        use indexmap::IndexMap;

        use super::super::{FrameBoxCounts, LayoutDocumentResult, layout_document_with_counts};
        use super::group;
        use crate::layout::frames::{
            Frame, LABEL_HEIGHT, frame_blocks, frame_outline, frame_padding,
        };
        use crate::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions, layout_children_of};
        use crate::model::model::{ModelOptions, build_model};
        use crate::parse::parse_document;
        use crate::types::{
            GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect, Severity,
        };

        // 3 章の許容 (接するだけは数えない)
        const TOLERANCE: f64 = 0.5;

        const HEADING: &str = include_str!(
            "../../../../testdata/acceptance/frames/library/partial-share-heading/input.md"
        );
        const BRANCHES: &str = include_str!(
            "../../../../testdata/acceptance/frames/library/partial-share-branches/input.md"
        );
        const FOLD_INSIDE: &str = include_str!(
            "../../../../testdata/acceptance/frames/library/partial-share-fold-inside/input.md"
        );
        const FOLD_ROOT: &str = include_str!(
            "../../../../testdata/acceptance/frames/library/partial-share-fold-root/input.md"
        );
        // レビュー B-2 の入力: b (企画) が箱、l (開発) が loose で一部共有。f (試作班) は l と b の両方に含まれる箱で、
        // g (画面班) は f に含まれる箱。l と b は level 2、f は level 1
        const NESTED_IN_LOOSE: &str = concat!(
            "---\n",
            "title: 入れ子を持つ一部共有\n",
            "markdag:\n",
            "    groups:\n",
            "        b:\n",
            "            label: 企画\n",
            "            boundary: true\n",
            "        l:\n",
            "            label: 開発\n",
            "            boundary: true\n",
            "        f:\n",
            "            label: 試作班\n",
            "            boundary: true\n",
            "        g:\n",
            "            label: 画面班\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# 入れ子を持つ一部共有\n",
            "\n",
            "## 要件 %b\n",
            "\n",
            "## 試作 %b %l %f\n",
            "### 画面 %g\n",
            "#### 部品\n",
            "### API\n",
            "\n",
            "## 実装 %l\n",
        );

        const UNSHARED: [(&str, &str); 6] = [
            (
                "nested-heading",
                include_str!(
                    "../../../../testdata/acceptance/frames/library/nested-heading/input.md"
                ),
            ),
            (
                "apart-heading",
                include_str!(
                    "../../../../testdata/acceptance/frames/library/apart-heading/input.md"
                ),
            ),
            (
                "same-members",
                include_str!(
                    "../../../../testdata/acceptance/frames/library/same-members/input.md"
                ),
            ),
            (
                "deep-nesting",
                include_str!(
                    "../../../../testdata/acceptance/frames/library/deep-nesting/input.md"
                ),
            ),
            (
                "frame-to-frame",
                include_str!(
                    "../../../../testdata/acceptance/frames/library/frame-to-frame/input.md"
                ),
            ),
            (
                "single-branches",
                include_str!(
                    "../../../../testdata/acceptance/frames/library/single-branches/input.md"
                ),
            ),
        ];

        pub(super) struct Document {
            pub(super) input: LayoutInput,
            pub(super) groups: Vec<GroupDef>,
            pub(super) groups_of: IndexMap<u32, Vec<String>>,
            pub(super) labels: IndexMap<u32, String>,
        }

        // 審判の harness と同じ疑似の大きさで入力を組む。折りたたみは、指定 (fold_hint) があり子を持つノード
        pub(super) fn document(source: &str) -> Document {
            let parsed = parse_document(source);
            let model = build_model(
                &parsed.nodes,
                &parsed.frontmatter,
                Some(source),
                &ModelOptions::default(),
            );
            let errors: Vec<&str> = model
                .diagnostics
                .iter()
                .filter(|item| item.severity == Severity::Error)
                .map(|item| item.code.as_str())
                .collect();
            assert!(errors.is_empty(), "文書に error がある: {errors:?}");
            let has_children: HashSet<u32> =
                parsed.nodes.iter().filter_map(|node| node.parent).collect();
            let folded = parsed
                .nodes
                .iter()
                .filter(|node| node.fold_hint > 0.0 && has_children.contains(&node.id))
                .map(|node| node.id)
                .collect();
            let nodes = parsed
                .nodes
                .iter()
                .map(|node| LayoutInputNode {
                    id: node.id,
                    label: node.ref_text.clone(),
                    width: if node.ref_text.is_empty() {
                        0.0
                    } else {
                        node.ref_text.chars().count() as f64 * 8.0 + 16.0
                    },
                    height: 20.0 + node.html.matches('\n').count() as f64 * 14.0,
                    groups: node.groups.clone(),
                })
                .collect();
            let tree_edges = parsed
                .nodes
                .iter()
                .filter_map(|node| {
                    node.parent.map(|parent| LayoutInputEdge {
                        source: parent,
                        target: node.id,
                    })
                })
                .collect();
            Document {
                input: LayoutInput {
                    name: "share".to_string(),
                    nodes,
                    tree_edges,
                    relations: model.relations.clone(),
                    suppress_root_line: model.suppress_root_line.clone(),
                    folded,
                },
                groups: model.groups.clone(),
                groups_of: model.groups_of.clone(),
                labels: parsed
                    .nodes
                    .iter()
                    .map(|node| (node.id, node.ref_text.clone()))
                    .collect(),
            }
        }

        // groups の p と q の定義の順を入れ替えた文書
        fn swap_p_and_q(source: &str) -> String {
            let p = "        p:\n            label: 企画\n            boundary: true\n";
            let q = "        q:\n            label: 開発\n            boundary: true\n";
            let swapped = source.replace(&format!("{p}{q}"), &format!("{q}{p}"));
            assert_ne!(swapped, source);
            swapped
        }

        fn run(
            doc: &Document,
            options: Option<LayoutOptions>,
        ) -> (LayoutDocumentResult, FrameBoxCounts) {
            layout_document_with_counts(&doc.input, &doc.groups, &doc.groups_of, options, None)
                .unwrap()
        }

        fn id_of(doc: &Document, label: &str) -> u32 {
            doc.labels
                .iter()
                .find(|(_, text)| text.as_str() == label)
                .map(|(id, _)| *id)
                .unwrap_or_else(|| panic!("ノード {label} がない"))
        }

        // group の枠のうち、label のノードをメンバーに持つもの (同じグループの枠が 2 つある文書のため)
        fn frame_index(
            doc: &Document,
            result: &LayoutDocumentResult,
            group: &str,
            label: &str,
        ) -> usize {
            let id = id_of(doc, label);
            result
                .frames
                .iter()
                .position(|entry| {
                    entry.frame.group.id == group && entry.frame.members.contains(&id)
                })
                .unwrap_or_else(|| panic!("{label} を含む {group} の枠がない"))
        }

        fn frames_of(result: &LayoutDocumentResult) -> Vec<Frame> {
            result
                .frames
                .iter()
                .map(|entry| entry.frame.clone())
                .collect()
        }

        fn right(rect: &Rect) -> f64 {
            rect.x + rect.width
        }

        fn overlaps(a: &Rect, b: &Rect) -> bool {
            let x = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
            let y = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
            x > TOLERANCE && y > TOLERANCE
        }

        fn contains(outer: &Rect, inner: &Rect) -> bool {
            inner.x >= outer.x - TOLERANCE
                && inner.y >= outer.y - TOLERANCE
                && right(inner) <= right(outer) + TOLERANCE
                && inner.y + inner.height <= outer.y + outer.height + TOLERANCE
        }

        fn with_label(outline: &Rect) -> Rect {
            Rect {
                y: outline.y - LABEL_HEIGHT,
                height: outline.height + LABEL_HEIGHT,
                ..*outline
            }
        }

        fn with_gap(rect: &Rect, gap: f64) -> Rect {
            Rect {
                x: rect.x - gap,
                width: rect.width + gap,
                ..*rect
            }
        }

        // I1: outline (ラベルの行を含む) に入る、メンバーでないノード。gap を左に足した矩形でも見る。幅か高さが 0 のノードは除く
        fn intruders_of(result: &LayoutDocumentResult, frame: &Frame, outline: &Rect) -> Vec<u32> {
            let area = with_label(outline);
            result
                .rects
                .iter()
                .filter(|(id, rect)| {
                    let gap = result.gaps.get(*id).copied().unwrap_or(0.0);
                    rect.width > 0.0
                        && rect.height > 0.0
                        && !frame.members.contains(id)
                        && (overlaps(rect, &area) || overlaps(&with_gap(rect, gap), &area))
                })
                .map(|(id, _)| *id)
                .collect()
        }

        // 左の辺を右へ動かす幅 (side/2) と、右の辺を右へ広げる幅の上限 (side × 2)
        fn left_shift_of(frame: &Frame) -> f64 {
            frame_padding(frame.level).side / 2.0
        }

        fn right_limit_of(frame: &Frame) -> f64 {
            frame_padding(frame.level).side * 2.0
        }

        // 左の辺を side/2 右へ動かし、右の辺を right_edge にした outline
        fn moved_outline(frame: &Frame, base: &Rect, right_edge: f64) -> Rect {
            let x = base.x + left_shift_of(frame);
            Rect {
                x,
                width: right_edge - x,
                ..*base
            }
        }

        // L とメンバーを一部共有する箱の枠の右の辺の最大
        fn box_right_of(
            result: &LayoutDocumentResult,
            index: usize,
            outlines: &[Option<Rect>],
        ) -> f64 {
            let frames = frames_of(result);
            let blocks = frame_blocks(&result.graph, &frames, &layout_children_of(&result.graph));
            blocks
                .blocks
                .iter()
                .map(|block| block.frame)
                .filter(|&b| partly_shares(&frames[index], &frames[b]))
                .filter_map(|b| outlines[b].map(|outline| right(&outline)))
                .fold(f64::NEG_INFINITY, f64::max)
        }

        fn y_overlaps(a: &Rect, b: &Rect) -> bool {
            (a.y + a.height).min(b.y + b.height) - a.y.max(b.y) > TOLERANCE
        }

        // 設計の規則から組んだ参照: 枠ごとの outline (frames の順に決める)。対象外の枠は frame_outline のまま
        pub(in super::super) fn expected_outlines(
            result: &LayoutDocumentResult,
        ) -> Vec<Option<Rect>> {
            let frames = frames_of(result);
            let targets = shifted_targets(result);
            let mut outlines: Vec<Option<Rect>> = frames
                .iter()
                .map(|frame| frame_outline(frame, &result.rects))
                .collect();
            for &index in &targets {
                let frame = &frames[index];
                let Some(base) = outlines[index] else {
                    continue;
                };
                let area = with_label(&base);
                let box_right = box_right_of(result, index, &outlines);
                let mut edge = right(&base).max(box_right) + right_limit_of(frame);
                // 右へ広げた所にある障害 (base と重ならず、右の端が base より右で、y の範囲が重なる矩形) の左の端まで
                let mut clip = |obstacle: &Rect| {
                    if !overlaps(obstacle, &area)
                        && right(obstacle) > right(&base)
                        && y_overlaps(obstacle, &area)
                    {
                        edge = edge.min(obstacle.x);
                    }
                };
                for (id, rect) in &result.rects {
                    if rect.width > 0.0 && rect.height > 0.0 && !frame.members.contains(id) {
                        let gap = result.gaps.get(id).copied().unwrap_or(0.0);
                        clip(&with_gap(rect, gap));
                    }
                }
                let mut enclosing = f64::INFINITY;
                for (other, entry) in frames.iter().enumerate() {
                    let Some(outline) = outlines[other] else {
                        continue;
                    };
                    if other == index {
                        continue;
                    }
                    if !entry.members.iter().any(|id| frame.members.contains(id)) {
                        clip(&with_label(&outline));
                    } else if frame.members.iter().all(|id| entry.members.contains(id)) {
                        enclosing = enclosing.min(right(&outline));
                    }
                }
                let edge = edge.min(enclosing).max(right(&base));
                // 右の辺が箱の枠の右の辺を越えなければ、右で交差が見えないのでずらさない
                if edge > box_right + TOLERANCE {
                    // 左の辺は、L に含まれる枠 F (F ⊆ L、F ≠ L) の左の辺 (F が先に決めた対象ならずらした後の値) を越えない所まで
                    // (含む枠を含まれる枠からはみ出させない。レビュー B-2)。base の左の辺より左には戻さない
                    let x = frames
                        .iter()
                        .enumerate()
                        .filter(|&(other, entry)| {
                            other != index
                                && entry.members.iter().all(|id| frame.members.contains(id))
                        })
                        .filter_map(|(other, _)| outlines[other].map(|outline| outline.x))
                        .fold(base.x + left_shift_of(frame), f64::min)
                        .max(base.x);
                    outlines[index] = Some(Rect {
                        x,
                        width: edge - x,
                        ..base
                    });
                }
            }
            outlines
        }

        fn partly_shares(a: &Frame, b: &Frame) -> bool {
            let common = a.members.iter().filter(|id| b.members.contains(id)).count();
            common > 0 && common < a.members.len() && common < b.members.len()
        }

        // 設計の対象: loose の枠で、箱にした枠とメンバーを一部共有するもの
        fn shifted_targets(result: &LayoutDocumentResult) -> Vec<usize> {
            let frames = frames_of(result);
            let blocks = frame_blocks(&result.graph, &frames, &layout_children_of(&result.graph));
            let boxed: Vec<usize> = blocks.blocks.iter().map(|block| block.frame).collect();
            blocks
                .loose
                .iter()
                .copied()
                .filter(|&loose| {
                    boxed
                        .iter()
                        .any(|&b| partly_shares(&frames[loose], &frames[b]))
                })
                .collect()
        }

        // 一部共有する組 (shifted が loose、boxed が箱) の見た目を確かめる。ほかの枠の outline は frame_outline のまま
        fn check_shared_pair(
            name: &str,
            result: &LayoutDocumentResult,
            shifted: usize,
            boxed: usize,
        ) {
            let frames = frames_of(result);
            assert_eq!(
                shifted_targets(result),
                vec![shifted],
                "{name}: ずらす対象の枠"
            );
            let moved = result.frames[shifted].outline.expect("ずらす枠の outline");
            let fixed = result.frames[boxed].outline.expect("箱の枠の outline");
            let left = left_shift_of(&frames[shifted]);
            let limit = right_limit_of(&frames[shifted]);
            // 後の枠の左の辺は先の枠の左の辺より side/2 以上右、右の辺は先の枠の右の辺より side × 2 以上右 (交差と分かる形)
            assert!(
                moved.x - fixed.x >= left - TOLERANCE,
                "{name}: 後の枠 {} の左の辺 {} が先の枠 {} の左の辺 {} より {left} 以上右にない",
                frames[shifted].group.id,
                moved.x,
                frames[boxed].group.id,
                fixed.x
            );
            assert!(
                right(&moved) - right(&fixed) >= limit - TOLERANCE,
                "{name}: 後の枠の右の辺 {} が先の枠の右の辺 {} より {limit} 以上右にない",
                right(&moved),
                right(&fixed)
            );
            // 設計の値: 左の辺 +side/2、右の辺 = max(frame_outline の右の辺, 箱の枠の右の辺) + side × 2 (右に障害がない例)。
            // 上下の辺は frame_outline のまま
            let base = frame_outline(&frames[shifted], &result.rects).unwrap();
            assert_eq!(
                moved,
                moved_outline(
                    &frames[shifted],
                    &base,
                    right(&base).max(right(&fixed)) + limit
                ),
                "{name}: 後の枠の outline は左の辺を {left} 右へ、右の辺を外側の右の辺から {limit} 右へ動かしたもの"
            );
            assert_eq!(
                result
                    .frames
                    .iter()
                    .map(|entry| entry.outline)
                    .collect::<Vec<_>>(),
                expected_outlines(result),
                "{name}: 設計の規則から組んだ参照と同じ"
            );
            // 上下は今のまま交差する
            assert!(
                overlaps(&with_label(&moved), &with_label(&fixed)),
                "{name}: 2 つの枠が交差しない"
            );
            // ずらした枠がメンバーを外に出さない
            for id in &frames[shifted].members {
                if let Some(rect) = result.rects.get(id) {
                    assert!(
                        contains(&moved, rect),
                        "{name}: メンバー {id} が後の枠からはみ出る"
                    );
                }
            }
            // ほかの枠は frame_outline のまま、入り込みはどの枠も 0
            for (index, entry) in result.frames.iter().enumerate() {
                if index != shifted {
                    assert_eq!(
                        entry.outline,
                        frame_outline(&entry.frame, &result.rects),
                        "{name}: ずらさない枠 {} の outline",
                        entry.frame.group.id
                    );
                }
                if let Some(outline) = entry.outline {
                    let found = intruders_of(result, &entry.frame, &outline);
                    assert!(
                        found.is_empty(),
                        "{name}: 枠 {} にメンバーでないノード {found:?} が入る",
                        entry.frame.group.id
                    );
                }
            }
        }

        #[test]
        fn pipeline_share_heading_shifts_the_later_frame_right() {
            // partial-share-heading: p (企画) が箱、q (開発) が loose。q の左右の辺を p の左右の辺より右へ
            let doc = document(HEADING);
            let (result, counts) = run(&doc, None);
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 1 });
            let p = frame_index(&doc, &result, "p", "要件");
            let q = frame_index(&doc, &result, "q", "実装");
            check_shared_pair("partial-share-heading", &result, q, p);
        }

        #[test]
        fn pipeline_share_keeps_frames_inside_the_loose_frame_on_the_left() {
            // レビュー B-2。E-1 の左のずらし (side/2) は、ずらす枠 L に含まれる枠 F の左の辺を越えない所まで。
            // L = l (level 2、side 52) の side/2 は 26、F = f (level 1、side 30) は L と同じ列の試作が左の端なので
            // L の base より 22 右。ずらしを 26 のままにすると f が l の左へ 4 はみ出す (I10 と同じ向きの崩れ)。
            // 間隔が狭いと、試作は f を親から離すぶん実装より右へ寄り、この重なりが起きない。広い間隔を渡して列をそろえる
            let doc = document(NESTED_IN_LOOSE);
            let options = LayoutOptions {
                spacing_horizontal: 80.0,
                ..LAYOUT_DEFAULTS
            };
            let (result, counts) = run(&doc, Some(options));
            assert_eq!(counts, FrameBoxCounts { boxed: 3, loose: 1 });
            let b = frame_index(&doc, &result, "b", "要件");
            let l = frame_index(&doc, &result, "l", "実装");
            let f = frame_index(&doc, &result, "f", "試作");
            let g = frame_index(&doc, &result, "g", "画面");
            let frames = frames_of(&result);
            assert_eq!(
                (
                    frames[b].level,
                    frames[l].level,
                    frames[f].level,
                    frames[g].level
                ),
                (2, 2, 1, 0)
            );
            assert_eq!(shifted_targets(&result), vec![l]);
            let moved = result.frames[l].outline.unwrap();
            let base = frame_outline(&frames[l], &result.rects).unwrap();
            // l は右へずれる (交差と分かる形は保つ)
            assert!(moved.x > base.x + TOLERANCE, "l の左の辺がずれていない");
            assert!(right(&moved) > right(&result.frames[b].outline.unwrap()) + TOLERANCE);
            // l に含まれる枠 (f、g) はラベルの行ごと l の中に収まる
            for inner in [f, g] {
                let area = with_label(&result.frames[inner].outline.unwrap());
                assert!(
                    area.x >= moved.x - TOLERANCE,
                    "枠 {} の左の辺 {} が l の左の辺 {} より左にはみ出す",
                    frames[inner].group.id,
                    area.x,
                    moved.x
                );
                assert!(
                    contains(&moved, &area),
                    "枠 {} が l に収まらない",
                    frames[inner].group.id
                );
            }
            // 左のずらしは f の左の辺まで (side/2 より小さい)
            let f_left = result.frames[f].outline.unwrap().x;
            assert!(f_left < base.x + left_shift_of(&frames[l]));
            assert!(
                (moved.x - f_left).abs() <= TOLERANCE,
                "l の左の辺 {} が f の左の辺 {f_left} と揃わない",
                moved.x
            );
            assert_eq!(
                result
                    .frames
                    .iter()
                    .map(|entry| entry.outline)
                    .collect::<Vec<_>>(),
                expected_outlines(&result),
                "設計の規則から組んだ参照と同じ"
            );
            for entry in &result.frames {
                let found = intruders_of(&result, &entry.frame, &entry.outline.unwrap());
                assert!(
                    found.is_empty(),
                    "枠 {} に {found:?} が入る",
                    entry.frame.group.id
                );
            }
        }

        #[test]
        fn pipeline_share_heading_swapped_groups_shift_the_other_frame() {
            // groups で q を先に書くと q が箱、p が loose になり、ずれる枠が p に入れ替わる
            let doc = document(&swap_p_and_q(HEADING));
            let (result, counts) = run(&doc, None);
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 1 });
            let p = frame_index(&doc, &result, "p", "要件");
            let q = frame_index(&doc, &result, "q", "実装");
            check_shared_pair("partial-share-heading (q が先)", &result, p, q);
        }

        #[test]
        fn pipeline_share_branches_shift_the_frame_crossing_the_implementation_branch() {
            // partial-share-branches: p は枝ごとに 2 つの枠 (画面と API、フロントとバック)。実装の枝の p とバックを共有する q がずれる。
            // 設計の枝の p はメンバーを共有しないので frame_outline のまま、q と重ならない
            let doc = document(BRANCHES);
            let (result, _) = run(&doc, None);
            let design = frame_index(&doc, &result, "p", "画面");
            let implementation = frame_index(&doc, &result, "p", "フロント");
            let q = frame_index(&doc, &result, "q", "基盤");
            check_shared_pair("partial-share-branches", &result, q, implementation);
            assert!(
                !overlaps(
                    &with_label(&result.frames[q].outline.unwrap()),
                    &with_label(&result.frames[design].outline.unwrap())
                ),
                "ずらした q が、メンバーの交わらない設計の枝の p と重なる (I2)"
            );
        }

        #[test]
        fn pipeline_share_fold_inside_shifts_the_later_frame() {
            // partial-share-fold-inside: 共有する試作を閉じても、q が p より右へずれる
            let doc = document(FOLD_INSIDE);
            assert_eq!(doc.input.folded, vec![id_of(&doc, "試作")]);
            let (result, _) = run(&doc, None);
            let p = frame_index(&doc, &result, "p", "要件");
            let q = frame_index(&doc, &result, "q", "実装");
            check_shared_pair("partial-share-fold-inside", &result, q, p);
        }

        #[test]
        fn pipeline_share_fold_root_shifts_the_later_frame() {
            // partial-share-fold-root: p だけの根 (要件) を閉じても、q が p より右へずれる
            let doc = document(FOLD_ROOT);
            assert_eq!(doc.input.folded, vec![id_of(&doc, "要件")]);
            let (result, _) = run(&doc, None);
            let p = frame_index(&doc, &result, "p", "要件");
            let q = frame_index(&doc, &result, "q", "実装");
            check_shared_pair("partial-share-fold-root", &result, q, p);
        }

        #[test]
        fn pipeline_share_fold_swapped_groups_shift_the_other_frame() {
            // 折りたたみの 2 つの形でも、groups の順を入れ替えるとずれる枠が p に入れ替わる
            for (name, source) in [
                ("partial-share-fold-inside", FOLD_INSIDE),
                ("partial-share-fold-root", FOLD_ROOT),
            ] {
                let doc = document(&swap_p_and_q(source));
                let (result, _) = run(&doc, None);
                let p = frame_index(&doc, &result, "p", "要件");
                let q = frame_index(&doc, &result, "q", "実装");
                check_shared_pair(&format!("{name} (q が先)"), &result, p, q);
            }
        }

        #[test]
        fn pipeline_share_frames_without_partial_share_keep_frame_outline() {
            // メンバーを一部共有しない枠 (入れ子、離れた枠、同じ集合、深い入れ子、枠から枠、枝をまたぐ 1 つの枠) は、
            // loose がなく、どの枠の outline も frame_outline のまま
            for (name, source) in UNSHARED {
                let doc = document(source);
                let (result, counts) = run(&doc, None);
                assert_eq!(counts.loose, 0, "{name}: loose の枠");
                assert!(!result.frames.is_empty(), "{name}: 枠がない");
                for entry in &result.frames {
                    assert_eq!(
                        entry.outline,
                        frame_outline(&entry.frame, &result.rects),
                        "{name}: 枠 {} の outline",
                        entry.frame.group.id
                    );
                }
            }
        }

        // 1 root / 2 要件 %p / 3 試作 %p %q (4、5、6) / 7 実装 %q (8 は q のメンバーでない、実装の子)。
        // 箱の枠 p の左の辺は親から 28 離れるので、p の根の 3 は、間隔だけを空ける 7 より 8 + 28 − spacing_horizontal 右に来る。
        // 実装の右の端を試作の子の列の右の端にそろえる
        // (配置の幅は入力 + 16。実装の入力の幅 = 60 + 16 + spacing_horizontal + 60 + 3 が右へ寄るぶん)。
        // 8 の左の端は q の frame_outline の右の辺の (spacing_horizontal − 8) 右に来る
        fn narrow_document(spacing_horizontal: f64) -> (LayoutDocumentResult, FrameBoxCounts) {
            let parents: [(u32, u32); 7] = [(1, 2), (1, 3), (3, 4), (3, 5), (3, 6), (1, 7), (7, 8)];
            let width = |id: u32| {
                if id == 7 {
                    60.0 + 16.0 + spacing_horizontal + 60.0 + (8.0 + 28.0 - spacing_horizontal)
                } else {
                    60.0
                }
            };
            let input = LayoutInput {
                name: "share-narrow".to_string(),
                nodes: (1..=8)
                    .map(|id| LayoutInputNode {
                        id,
                        label: format!("n{id}"),
                        width: width(id),
                        height: 20.0,
                        groups: Vec::new(),
                    })
                    .collect(),
                tree_edges: parents
                    .iter()
                    .map(|&(source, target)| LayoutInputEdge { source, target })
                    .collect(),
                relations: Vec::new(),
                suppress_root_line: Vec::new(),
                folded: Vec::new(),
            };
            let groups_of: IndexMap<u32, Vec<String>> = (1..=8)
                .map(|id| {
                    let list = match id {
                        2 => vec!["p".to_string()],
                        3..=6 => vec!["p".to_string(), "q".to_string()],
                        7 => vec!["q".to_string()],
                        _ => Vec::new(),
                    };
                    (id, list)
                })
                .collect();
            let options = LayoutOptions {
                spacing_horizontal,
                ..LAYOUT_DEFAULTS
            };
            layout_document_with_counts(
                &input,
                &[group("p"), group("q")],
                &groups_of,
                Some(options),
                None,
            )
            .unwrap()
        }

        #[test]
        fn pipeline_share_clips_the_right_edge_at_a_non_member_node() {
            // 右の辺の決め方の 1: 右へ広げた所にメンバーでないノードがあれば、右の辺はその左の端で止まる。
            // spacing_horizontal 10 では 8 が q の frame_outline の右の辺 (= 箱の枠 p の右の辺) の 2px 右にあるので、
            // 右の辺は 2px だけ広がり、p の右の辺を越えるのでずらす (左の辺は side/2 動く)
            let (result, counts) = narrow_document(10.0);
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 1 });
            let q = result
                .frames
                .iter()
                .position(|entry| entry.frame.group.id == "q")
                .unwrap();
            let frame = &result.frames[q].frame;
            assert!(!frame.members.contains(&8));
            let base = frame_outline(frame, &result.rects).unwrap();
            let gap = result.rects[&8].x - right(&base);
            // 前提: 8 は q の右の辺の 2px 右で、y の範囲が重なり、ずらす前は入らない
            assert!(
                (gap - 2.0).abs() < 1e-9,
                "前提: 8 と q の右の辺の間が {gap}"
            );
            assert!(
                y_overlaps(&result.rects[&8], &with_label(&base)),
                "前提: 8 の y の範囲が q と重ならない"
            );
            assert!(
                !intruders_of(&result, frame, &base).contains(&8),
                "前提: ずらす前に 8 が入る"
            );
            let outline = result.frames[q].outline.unwrap();
            assert_eq!(
                outline,
                moved_outline(frame, &base, result.rects[&8].x),
                "q の右の辺は 8 の左の端まで"
            );
            let p = result
                .frames
                .iter()
                .position(|entry| entry.frame.group.id == "p")
                .unwrap();
            assert!(
                (right(&outline) - right(&result.frames[p].outline.unwrap()) - 2.0).abs() < 1e-9,
                "q の右の辺は箱の枠 p の右の辺の 2px 右"
            );
            assert!(
                intruders_of(&result, frame, &outline).is_empty(),
                "ずらした q に入り込みがある"
            );
            assert_eq!(
                result
                    .frames
                    .iter()
                    .map(|entry| entry.outline)
                    .collect::<Vec<_>>(),
                expected_outlines(&result)
            );
        }

        #[test]
        fn pipeline_share_does_not_shift_when_the_right_edge_cannot_widen() {
            // spacing_horizontal 8 では 8 の左の端が q の右の辺 (= 箱の枠 p の右の辺) に接し、右の辺を広げられない。
            // 右の辺が p の右の辺を越えないので、左の辺もずらさず frame_outline のまま
            let (result, counts) = narrow_document(8.0);
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 1 });
            let q = result
                .frames
                .iter()
                .position(|entry| entry.frame.group.id == "q")
                .unwrap();
            let frame = &result.frames[q].frame;
            let base = frame_outline(frame, &result.rects).unwrap();
            let gap = result.rects[&8].x - right(&base);
            assert!(gap.abs() < 1e-9, "前提: 8 と q の右の辺の間が {gap}");
            assert!(
                y_overlaps(&result.rects[&8], &with_label(&base)),
                "前提: 8 の y の範囲が q と重ならない"
            );
            assert_eq!(
                result.frames[q].outline,
                Some(base),
                "右へ広げられないのに q をずらした"
            );
        }
    }

    // 組み合わせの表 (枠どうし × メンバーの形 × 折りたたみ × relations を測った表) のうち、受け入れの例のないマスを
    // 配置の流れの入口で確かめる。入力は表の Markdown の写し (表の置き場所は git に入らないので、ここに写す)。
    // 大きさは審判の harness と同じ疑似の大きさなので、座標は表の測った値と違う。確かめるのは、枠の数 (グループごと)、
    // 箱と loose の数、採った回、入り込み 0 と不変条件 (I1、I2、I10、I5)、表の「挙動」の列の位置の関係 (右、左、下)
    mod combos {
        use indexmap::IndexMap;

        use super::super::{FrameBoxCounts, LayoutDocumentResult, layout_document_with_counts};
        use super::flow::check_invariants;
        use super::share::{Document, document};
        use crate::layout::frames::{LABEL_HEIGHT, count_intruders, frame_rect};
        use crate::layout::layout::LAYOUT_DEFAULTS;
        use crate::types::Rect;

        // 3 章の許容 (接するだけは数えない)
        const TOLERANCE: f64 = 0.5;

        // マス 1-3
        const SINGLE_ROOT: &str = concat!(
            "---\n",
            "title: 単独、ルートを含む\n",
            "markdag:\n",
            "    groups:\n",
            "        a:\n",
            "            label: 全体\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# 単独、ルートを含む %a\n",
            "\n",
            "## 設計\n",
            "- 画面\n",
            "- API\n",
            "\n",
            "## 実装\n",
            "- フロント\n",
            "- バック\n",
        );

        // マス 1-5
        const APART_BRANCHES: &str = concat!(
            "---\n",
            "title: 離れている、枝をまたぐ\n",
            "markdag:\n",
            "    groups:\n",
            "        a:\n",
            "            label: 画面担当\n",
            "            boundary: true\n",
            "            members:\n",
            "                - 設計/一覧\n",
            "                - 設計/詳細\n",
            "                - 実装/一覧\n",
            "                - 実装/詳細\n",
            "        b:\n",
            "            label: サーバ担当\n",
            "            boundary: true\n",
            "            members:\n",
            "                - 設計/認証\n",
            "                - 設計/検索\n",
            "                - 実装/認証\n",
            "                - 実装/検索\n",
            "---\n",
            "\n",
            "# 離れている、枝をまたぐ\n",
            "\n",
            "## 設計\n",
            "- 一覧\n",
            "- 詳細\n",
            "- 認証\n",
            "- 検索\n",
            "\n",
            "## 実装\n",
            "- 一覧\n",
            "- 詳細\n",
            "- 認証\n",
            "- 検索\n",
        );

        // マス 1-14
        const SAME_BRANCHES: &str = concat!(
            "---\n",
            "title: 同じ集合、枝をまたぐ\n",
            "markdag:\n",
            "    groups:\n",
            "        a:\n",
            "            label: 画面担当\n",
            "            boundary: true\n",
            "            members:\n",
            "                - 設計/*\n",
            "                - 実装/*\n",
            "        b:\n",
            "            label: 第 1 期\n",
            "            boundary: true\n",
            "            members:\n",
            "                - 設計/*\n",
            "                - 実装/*\n",
            "---\n",
            "\n",
            "# 同じ集合、枝をまたぐ\n",
            "\n",
            "## 設計\n",
            "- 画面\n",
            "- API\n",
            "\n",
            "## 実装\n",
            "- フロント\n",
            "- バック\n",
        );

        // マス 2-1
        const APART_FOLD_INSIDE: &str = concat!(
            "---\n",
            "title: 離れている、枠の中を閉じる\n",
            "markdag:\n",
            "    groups:\n",
            "        a:\n",
            "            label: 設計チーム\n",
            "            boundary: true\n",
            "        b:\n",
            "            label: 開発チーム\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# 離れている、枠の中を閉じる\n",
            "\n",
            "## 設計 %a\n",
            "- 画面 <!-- markdag: fold -->\n",
            "    - 一覧\n",
            "    - 詳細\n",
            "- API\n",
            "\n",
            "## 実装 %b\n",
            "- フロント\n",
            "- バック\n",
        );

        // マス 3-6
        const ALT_IN: &str = concat!(
            "---\n",
            "title: 1 つおき、外から中\n",
            "markdag:\n",
            "    relations:\n",
            "        depends:\n",
            "            - 調整 --> 実装\n",
            "    groups:\n",
            "        a:\n",
            "            label: 設計チーム\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# 1 つおき、外から中\n",
            "\n",
            "## 設計 %a\n",
            "- 画面\n",
            "- API\n",
            "\n",
            "## 調整\n",
            "\n",
            "## 実装 %a\n",
            "- フロント\n",
            "- バック\n",
            "\n",
            "## 告知\n",
        );

        // マス 3-7
        const ALT_F2F: &str = concat!(
            "---\n",
            "title: 1 つおき、枠から枠\n",
            "markdag:\n",
            "    relations:\n",
            "        depends:\n",
            "            - 設計/API --> 実装\n",
            "    groups:\n",
            "        a:\n",
            "            label: 設計チーム\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# 1 つおき、枠から枠\n",
            "\n",
            "## 設計 %a\n",
            "- 画面\n",
            "- API\n",
            "\n",
            "## 調整\n",
            "\n",
            "## 実装 %a\n",
            "- フロント\n",
            "- バック\n",
            "\n",
            "## 告知\n",
        );

        // マス 3-8
        const ALT_CYCLE: &str = concat!(
            "---\n",
            "title: 1 つおき、閉路になる出口\n",
            "markdag:\n",
            "    relations:\n",
            "        chain:\n",
            "            - 設計/画面 --> 告知 --> 設計/API\n",
            "    groups:\n",
            "        a:\n",
            "            label: 設計チーム\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# 1 つおき、閉路になる出口\n",
            "\n",
            "## 設計 %a\n",
            "- 画面\n",
            "- API\n",
            "\n",
            "## 調整\n",
            "\n",
            "## 実装 %a\n",
            "- フロント\n",
            "- バック\n",
            "\n",
            "## 告知\n",
        );

        // マス 3-9
        const BRANCHES_OUT: &str = concat!(
            "---\n",
            "title: 枝をまたぐ、中から外\n",
            "markdag:\n",
            "    relations:\n",
            "        depends:\n",
            "            - 設計/画面 --> 告知\n",
            "    groups:\n",
            "        a:\n",
            "            label: 画面担当\n",
            "            boundary: true\n",
            "            members:\n",
            "                - 設計/*\n",
            "                - 実装/*\n",
            "---\n",
            "\n",
            "# 枝をまたぐ、中から外\n",
            "\n",
            "## 設計\n",
            "- 画面\n",
            "- API\n",
            "\n",
            "## 実装\n",
            "- 画面\n",
            "- サーバ\n",
            "\n",
            "## 告知\n",
        );

        // マス 3-10
        const BRANCHES_IN: &str = concat!(
            "---\n",
            "title: 枝をまたぐ、外から中\n",
            "markdag:\n",
            "    relations:\n",
            "        depends:\n",
            "            - 告知 --> 実装/画面\n",
            "    groups:\n",
            "        a:\n",
            "            label: 画面担当\n",
            "            boundary: true\n",
            "            members:\n",
            "                - 設計/*\n",
            "                - 実装/*\n",
            "---\n",
            "\n",
            "# 枝をまたぐ、外から中\n",
            "\n",
            "## 告知\n",
            "\n",
            "## 設計\n",
            "- 画面\n",
            "- API\n",
            "\n",
            "## 実装\n",
            "- 画面\n",
            "- サーバ\n",
        );

        // マス 3-14
        const SINGLE_IN: &str = concat!(
            "---\n",
            "title: メンバー 1 つ、外から中\n",
            "markdag:\n",
            "    relations:\n",
            "        depends:\n",
            "            - 告知 --> 設計\n",
            "    groups:\n",
            "        a:\n",
            "            label: 設計チーム\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# メンバー 1 つ、外から中\n",
            "\n",
            "## 告知\n",
            "\n",
            "## 設計 %a\n",
            "\n",
            "## 実装\n",
            "- フロント\n",
            "- バック\n",
        );

        // マス 3-15
        const SINGLE_F2F: &str = concat!(
            "---\n",
            "title: メンバー 1 つ、枠から枠\n",
            "markdag:\n",
            "    relations:\n",
            "        depends:\n",
            "            - 設計 --> 実装\n",
            "    groups:\n",
            "        a:\n",
            "            label: 設計チーム\n",
            "            boundary: true\n",
            "        b:\n",
            "            label: 開発チーム\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# メンバー 1 つ、枠から枠\n",
            "\n",
            "## 設計 %a\n",
            "\n",
            "## 実装 %b\n",
            "\n",
            "## 告知\n",
        );

        // マス 4-1
        const FOLD_INSIDE_OUT: &str = concat!(
            "---\n",
            "title: 枠の中を閉じる、中から外\n",
            "markdag:\n",
            "    relations:\n",
            "        depends:\n",
            "            - 設計/画面/一覧 --> 告知\n",
            "    groups:\n",
            "        a:\n",
            "            label: 設計チーム\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# 枠の中を閉じる、中から外\n",
            "\n",
            "## 設計 %a\n",
            "- 画面 <!-- markdag: fold -->\n",
            "    - 一覧\n",
            "    - 詳細\n",
            "- API\n",
            "\n",
            "## 告知\n",
        );

        // マス 4-2
        const FOLD_ROOT_OUT: &str = concat!(
            "---\n",
            "title: 枠の根を閉じる、中から外\n",
            "markdag:\n",
            "    relations:\n",
            "        depends:\n",
            "            - 設計/画面 --> 告知\n",
            "    groups:\n",
            "        a:\n",
            "            label: 設計チーム\n",
            "            boundary: true\n",
            "---\n",
            "\n",
            "# 枠の根を閉じる、中から外\n",
            "\n",
            "## 設計 <!-- markdag: fold --> %a\n",
            "- 画面\n",
            "- API\n",
            "\n",
            "## 告知\n",
        );

        fn run(name: &str, doc: &Document) -> (LayoutDocumentResult, FrameBoxCounts) {
            let (result, counts) =
                layout_document_with_counts(&doc.input, &doc.groups, &doc.groups_of, None, None)
                    .unwrap();
            let frames: Vec<_> = result
                .frames
                .iter()
                .map(|entry| entry.frame.clone())
                .collect();
            assert_eq!(
                count_intruders(&frames, &result.rects),
                0,
                "{name}: 入り込み"
            );
            let report = check_invariants(name, &result, &LAYOUT_DEFAULTS);
            assert_eq!(
                (report.loose_intruders, report.loose_overlaps),
                (0, 0),
                "{name}: loose の枠"
            );
            (result, counts)
        }

        // グループごとの枠の数 (frames に最初に出た順)
        fn frames_per_group(result: &LayoutDocumentResult) -> Vec<(String, usize)> {
            let mut counts: IndexMap<String, usize> = IndexMap::new();
            for entry in &result.frames {
                *counts.entry(entry.frame.group.id.clone()).or_default() += 1;
            }
            counts.into_iter().collect()
        }

        fn per_group(entries: &[(&str, usize)]) -> Vec<(String, usize)> {
            entries
                .iter()
                .map(|(group, count)| (group.to_string(), *count))
                .collect()
        }

        // ルートから見出しと項目の名前をたどってノードを引く (ルートは含めない)。同じ名前のノードが枝ごとにある文書のため
        fn id_at(doc: &Document, path: &[&str]) -> u32 {
            let edges = &doc.input.tree_edges;
            let root = doc
                .input
                .nodes
                .iter()
                .map(|node| node.id)
                .find(|id| !edges.iter().any(|edge| edge.target == *id))
                .expect("ルート");
            path.iter().fold(root, |parent, label| {
                edges
                    .iter()
                    .filter(|edge| edge.source == parent)
                    .map(|edge| edge.target)
                    .find(|id| doc.labels[id] == *label)
                    .unwrap_or_else(|| panic!("{path:?} の {label} がない"))
            })
        }

        // group の枠のうち id をメンバーに持つもの
        fn frame_of(result: &LayoutDocumentResult, group: &str, id: u32) -> usize {
            result
                .frames
                .iter()
                .position(|entry| {
                    entry.frame.group.id == group && entry.frame.members.contains(&id)
                })
                .unwrap_or_else(|| panic!("{id} を含む {group} の枠がない"))
        }

        // 3 章の「枠の矩形」: outline を上へ LABEL_HEIGHT 広げたもの
        fn area(result: &LayoutDocumentResult, group: &str, id: u32) -> Rect {
            let outline = result.frames[frame_of(result, group, id)]
                .outline
                .expect("outline");
            Rect {
                y: outline.y - LABEL_HEIGHT,
                height: outline.height + LABEL_HEIGHT,
                ..outline
            }
        }

        fn right(rect: &Rect) -> f64 {
            rect.x + rect.width
        }

        fn bottom(rect: &Rect) -> f64 {
            rect.y + rect.height
        }

        fn contains(outer: &Rect, inner: &Rect) -> bool {
            inner.x >= outer.x - TOLERANCE
                && inner.y >= outer.y - TOLERANCE
                && right(inner) <= right(outer) + TOLERANCE
                && bottom(inner) <= bottom(outer) + TOLERANCE
        }

        fn is_right_of(rect: &Rect, other: &Rect) -> bool {
            rect.x >= right(other) - TOLERANCE
        }

        fn is_below(rect: &Rect, other: &Rect) -> bool {
            rect.y >= bottom(other) - TOLERANCE
        }

        #[test]
        fn pipeline_combos_single_frame_containing_the_root_holds_every_node() {
            // 1-3: 全部のノードがメンバーの枠 1 つ (箱)。メンバーでないノードはなく、枠が全部の矩形を囲む
            let doc = document(SINGLE_ROOT);
            let (result, counts) = run("1-3", &doc);
            assert_eq!(frames_per_group(&result), per_group(&[("a", 1)]));
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 0 });
            assert_eq!(result.passes, 1);
            assert_eq!(result.rects.len(), 7);
            assert_eq!(result.frames[0].frame.members.len(), 7);
            let root = id_at(&doc, &[]);
            let all = area(&result, "a", root);
            for (id, rect) in &result.rects {
                assert!(contains(&all, rect), "{id} が枠の外");
            }
        }

        #[test]
        fn pipeline_combos_apart_frames_across_branches_stack_per_branch() {
            // 1-5: a と b がどちらも 2 つの枝に分かれて枠 4 つ (全部箱)。各枝で a の枠の下に b の枠、設計の枝の b の下に実装の枝の a
            let doc = document(APART_BRANCHES);
            let (result, counts) = run("1-5", &doc);
            assert_eq!(frames_per_group(&result), per_group(&[("a", 2), ("b", 2)]));
            assert_eq!(counts, FrameBoxCounts { boxed: 4, loose: 0 });
            assert_eq!(result.passes, 1);
            assert_eq!(result.rects.len(), 11);
            let mut previous: Option<Rect> = None;
            for branch in ["設計", "実装"] {
                let a = area(&result, "a", id_at(&doc, &[branch, "一覧"]));
                let b = area(&result, "b", id_at(&doc, &[branch, "認証"]));
                assert_eq!(
                    frame_of(&result, "a", id_at(&doc, &[branch, "一覧"])),
                    frame_of(&result, "a", id_at(&doc, &[branch, "詳細"])),
                    "{branch}: 一覧と詳細は同じ枠"
                );
                assert!(is_below(&b, &a), "{branch}: b の枠が a の枠の下にない");
                if let Some(upper) = previous {
                    assert!(
                        is_below(&a, &upper),
                        "{branch}: a の枠が前の枝の b の枠の下にない"
                    );
                }
                previous = Some(b);
            }
        }

        #[test]
        fn pipeline_combos_same_members_across_branches_nest_per_branch() {
            // 1-14: a と b はメンバーが同じで、枝ごとに枠 2 つずつ (全部箱)。groups の先の a が外 (level 1)、b が内 (level 0) で、
            // 枝ごとに b の枠がラベルの行ごと a の outline に収まる
            let doc = document(SAME_BRANCHES);
            let (result, counts) = run("1-14", &doc);
            assert_eq!(frames_per_group(&result), per_group(&[("a", 2), ("b", 2)]));
            assert_eq!(counts, FrameBoxCounts { boxed: 4, loose: 0 });
            assert_eq!(result.passes, 1);
            for (branch, first) in [("設計", "画面"), ("実装", "フロント")] {
                let id = id_at(&doc, &[branch, first]);
                let (a, b) = (frame_of(&result, "a", id), frame_of(&result, "b", id));
                assert_eq!(
                    result.frames[a].frame.members, result.frames[b].frame.members,
                    "{branch}"
                );
                assert_eq!(
                    (result.frames[a].frame.level, result.frames[b].frame.level),
                    (1, 0),
                    "{branch}"
                );
                let outer = result.frames[a].outline.unwrap();
                assert!(
                    contains(&outer, &area(&result, "b", id)),
                    "{branch}: b が a の外"
                );
            }
        }

        #[test]
        fn pipeline_combos_apart_frames_keep_their_order_when_a_member_is_folded() {
            // 2-1: a の中の画面を閉じる (一覧と詳細が隠れる)。枠は a、b の 2 つのまま (箱) で、a の枠の下に b の枠
            let doc = document(APART_FOLD_INSIDE);
            let (result, counts) = run("2-1", &doc);
            assert_eq!(frames_per_group(&result), per_group(&[("a", 1), ("b", 1)]));
            assert_eq!(counts, FrameBoxCounts { boxed: 2, loose: 0 });
            assert_eq!(result.passes, 1);
            assert_eq!(result.rects.len(), 7);
            assert!(
                !result
                    .rects
                    .contains_key(&id_at(&doc, &["設計", "画面", "一覧"]))
            );
            let a = area(&result, "a", id_at(&doc, &["設計", "画面"]));
            let b = area(&result, "b", id_at(&doc, &["実装"]));
            assert!(is_below(&b, &a));
        }

        #[test]
        fn pipeline_combos_alternate_siblings_entry_puts_the_later_frame_right_of_the_source() {
            // 3-6: 調整 --> 実装 で、実装 (a の 2 つ目の枠の根) は調整の配置上の子になる。枠は 2 つ (箱)。
            // 実装の枠は調整の右で、設計の枠の下の行
            let doc = document(ALT_IN);
            let (result, counts) = run("3-6", &doc);
            assert_eq!(frames_per_group(&result), per_group(&[("a", 2)]));
            assert_eq!(counts, FrameBoxCounts { boxed: 2, loose: 0 });
            assert_eq!(result.passes, 1);
            let (adjust, build) = (id_at(&doc, &["調整"]), id_at(&doc, &["実装"]));
            assert_eq!(result.graph.layout_parent.get(&build), Some(&adjust));
            let design = area(&result, "a", id_at(&doc, &["設計"]));
            let later = area(&result, "a", build);
            assert!(is_right_of(&later, &result.rects[&adjust]));
            assert!(is_below(&later, &design));
        }

        #[test]
        fn pipeline_combos_alternate_siblings_frame_to_frame_puts_the_later_frame_right() {
            // 3-7: 設計/API --> 実装。実装の枠 (a の 2 つ目) は設計の枠の右 (Q3-b)。調整と告知は設計の枠の下
            let doc = document(ALT_F2F);
            let (result, counts) = run("3-7", &doc);
            assert_eq!(frames_per_group(&result), per_group(&[("a", 2)]));
            assert_eq!(counts, FrameBoxCounts { boxed: 2, loose: 0 });
            assert_eq!(result.passes, 1);
            let design = area(&result, "a", id_at(&doc, &["設計"]));
            let later = area(&result, "a", id_at(&doc, &["実装"]));
            assert!(is_right_of(&later, &design));
            for label in ["調整", "告知"] {
                let rect = result.rects[&id_at(&doc, &[label])];
                assert!(is_below(&rect, &design), "{label} が設計の枠の下にない");
            }
        }

        #[test]
        fn pipeline_combos_alternate_siblings_cycle_puts_the_notice_below_the_source_frame() {
            // 3-8: 設計/画面 --> 告知 --> 設計/API は閉路になる出口なので、告知は後戻りして設計の枠の下の行 (Q3-b の閉路)。
            // API は告知より右なので、設計の枠が告知の右の端より右へ伸びる
            let doc = document(ALT_CYCLE);
            let (result, counts) = run("3-8", &doc);
            assert_eq!(frames_per_group(&result), per_group(&[("a", 2)]));
            assert_eq!(counts, FrameBoxCounts { boxed: 2, loose: 0 });
            assert_eq!(result.passes, 1);
            let design = area(&result, "a", id_at(&doc, &["設計"]));
            let notice = result.rects[&id_at(&doc, &["告知"])];
            assert!(is_below(&notice, &design));
            assert!(right(&design) > right(&notice));
        }

        #[test]
        fn pipeline_combos_frames_across_branches_exit_to_the_right_of_both() {
            // 3-9: 枝をまたぐ a (枝ごとに枠 2 つ、箱)。設計/画面 --> 告知 で、告知は設計の枝の枠の出口の子 (I6) で、両方の枠の右
            let doc = document(BRANCHES_OUT);
            let (result, counts) = run("3-9", &doc);
            assert_eq!(frames_per_group(&result), per_group(&[("a", 2)]));
            assert_eq!(counts, FrameBoxCounts { boxed: 2, loose: 0 });
            assert_eq!(result.passes, 1);
            let notice = result.rects[&id_at(&doc, &["告知"])];
            let source = area(&result, "a", id_at(&doc, &["設計", "画面"]));
            let other = area(&result, "a", id_at(&doc, &["実装", "画面"]));
            assert!(
                notice.x >= right(&source) + LAYOUT_DEFAULTS.spacing_horizontal - TOLERANCE,
                "告知が出口の枠の右に spacing_horizontal 以上離れない"
            );
            assert!(is_right_of(&notice, &other));
        }

        #[test]
        fn pipeline_combos_frames_across_branches_entry_stays_left_of_both() {
            // 3-10: 告知 --> 実装/画面。終点は最上位でないので付け替わらず、告知は両方の枠の左
            let doc = document(BRANCHES_IN);
            let (result, counts) = run("3-10", &doc);
            assert_eq!(frames_per_group(&result), per_group(&[("a", 2)]));
            assert_eq!(counts, FrameBoxCounts { boxed: 2, loose: 0 });
            assert_eq!(result.passes, 1);
            let notice = result.rects[&id_at(&doc, &["告知"])];
            let target = id_at(&doc, &["実装", "画面"]);
            assert_eq!(
                result.graph.layout_parent.get(&target),
                Some(&id_at(&doc, &["実装"]))
            );
            for branch in ["設計", "実装"] {
                let frame = area(&result, "a", id_at(&doc, &[branch, "画面"]));
                assert!(
                    is_right_of(&frame, &notice),
                    "{branch} の枠が告知の右にない"
                );
            }
        }

        #[test]
        fn pipeline_combos_single_member_groups_make_single_member_frames() {
            // 期待を変えた: メンバーが 1 つのグループも枠にするようにした (前は枠にならなかった)。
            // 3-14 と 3-15: メンバー 1 つのグループも枠 (箱) になり、1 回で終わる。枠の矩形はメンバーの矩形に余白 (level 0) を足したもの
            for (name, source, groups) in [
                ("3-14", SINGLE_IN, &["a"][..]),
                ("3-15", SINGLE_F2F, &["a", "b"][..]),
            ] {
                let doc = document(source);
                let (result, counts) = run(name, &doc);
                let expected: Vec<(&str, usize)> = groups.iter().map(|group| (*group, 1)).collect();
                assert_eq!(frames_per_group(&result), per_group(&expected), "{name}");
                assert_eq!(
                    counts,
                    FrameBoxCounts {
                        boxed: groups.len(),
                        loose: 0
                    },
                    "{name}"
                );
                assert_eq!(result.passes, 1, "{name}");
                for entry in &result.frames {
                    assert_eq!(entry.frame.members.len(), 1, "{name}");
                    let id = entry.frame.members[0];
                    assert_eq!(
                        entry.outline,
                        Some(frame_rect(&result.rects[&id], 0)),
                        "{name}"
                    );
                }
            }
            // 3-14 (外から中): 告知 --> 設計 で設計は告知の配置上の子になり、枠は告知の右 (マス 3-2 と同じ並べ直し)
            let doc = document(SINGLE_IN);
            let (result, _) = run("3-14", &doc);
            let (notice, design) = (id_at(&doc, &["告知"]), id_at(&doc, &["設計"]));
            assert_eq!(result.graph.layout_parent.get(&design), Some(&notice));
            assert!(is_right_of(
                &area(&result, "a", design),
                &result.rects[&notice]
            ));
            // 3-15 (枠から枠): 設計 --> 実装 で実装は設計の配置上の子になり、b の枠は a の枠の右 (マス 3-3、Q3-b)
            let doc = document(SINGLE_F2F);
            let (result, _) = run("3-15", &doc);
            let (design, build) = (id_at(&doc, &["設計"]), id_at(&doc, &["実装"]));
            assert_eq!(result.graph.layout_parent.get(&build), Some(&design));
            assert!(is_right_of(
                &area(&result, "b", build),
                &area(&result, "a", design)
            ));
        }

        #[test]
        fn pipeline_combos_folded_member_inside_the_frame_keeps_the_exit_right_of_the_frame() {
            // 4-1: 画面を閉じるので始点の一覧は見えない (見えるノード 5)。枠は a の 1 つ (箱) で、告知は枠の右 (I6)
            let doc = document(FOLD_INSIDE_OUT);
            let (result, counts) = run("4-1", &doc);
            assert_eq!(frames_per_group(&result), per_group(&[("a", 1)]));
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 0 });
            assert_eq!(result.passes, 1);
            assert_eq!(result.rects.len(), 5);
            assert!(
                !result
                    .rects
                    .contains_key(&id_at(&doc, &["設計", "画面", "一覧"]))
            );
            let frame = area(&result, "a", id_at(&doc, &["設計"]));
            let notice = result.rects[&id_at(&doc, &["告知"])];
            assert!(notice.x >= right(&frame) + LAYOUT_DEFAULTS.spacing_horizontal - TOLERANCE);
        }

        #[test]
        fn pipeline_combos_folded_frame_root_makes_a_single_member_frame() {
            // 期待を変えた: 見えているメンバーが 1 つになった所も枠にするようにした (前は枠にならなかった)。
            // 4-2: 設計 (a の根) を閉じると見えるメンバーは設計 1 つで、その枠 (箱) になる (見えるノード 3)。
            // 告知は設計の配置上の子のままで、枠の右 (出口。I6)
            let doc = document(FOLD_ROOT_OUT);
            let (result, counts) = run("4-2", &doc);
            assert_eq!(frames_per_group(&result), per_group(&[("a", 1)]));
            assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 0 });
            assert_eq!(result.passes, 1);
            assert_eq!(result.rects.len(), 3);
            let (design, notice) = (id_at(&doc, &["設計"]), id_at(&doc, &["告知"]));
            assert_eq!(result.frames[0].frame.members, vec![design]);
            assert_eq!(
                result.frames[0].outline,
                Some(frame_rect(&result.rects[&design], 0))
            );
            assert_eq!(result.graph.layout_parent.get(&notice), Some(&design));
            let frame = area(&result, "a", design);
            assert!(
                result.rects[&notice].x
                    >= right(&frame) + LAYOUT_DEFAULTS.spacing_horizontal - TOLERANCE
            );
        }
    }
}

// PORT STATUS: confidence=high todos=0
