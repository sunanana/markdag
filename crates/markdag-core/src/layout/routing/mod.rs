// 線の道筋の計算の入口と、受け渡しの型。
// 描く側は、測った値 (Measured) と、道筋だけを求める線 (ExtraLine)、描かない根を RoutingInput で渡し、結果を Routing で受け取る。
// どちらも境界の JSON の形で、並びの番号 (線、合流、グループ) とノードの番号のどちらを入れているかは、欄の説明に書く。
// 枠は、見えない枠が結果の frames に出ず、同じグループでもメンバーが離れていれば枠が 2 つ以上になるので、
// groups の並びの番号と、その枠のメンバーのうちいちばん小さいノードの番号 (member) の 2 つで指す。
// 計算は、並べ終えたノードと枠の矩形 (Scene) だけから線を決める (route_lines)。ノードを並べる計算とは別で、矩形は動かさない。
pub(super) mod entry_rooms;
mod extra;
mod finish;
mod join_merge;
mod join_sites;
mod joins;
mod lane_chains;
mod lane_order;
mod lanes;
mod nests;
mod numbers;
mod overlaps;
mod ports;
pub(super) mod reach;
mod scene;
mod search;
mod sides;
mod sketch;
mod space;
mod steps;
mod taken;
mod tidy;
mod tree_lines;
mod weigh;
mod zones;

use std::cmp::Reverse;
use std::collections::HashMap;
use std::ops::Range;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

use self::extra::extra_lines;
use self::finish::{add_motion, bounds_with_lines, label_shifts};
use self::join_sites::Gather;
use self::joins::{Hub, anchor_turns, finish_joins, hubs_of};
pub use self::lane_chains::{LaneSpan, lane_positions};
pub use self::lanes::{Shortage, Wall};
use self::numbers::{ARROW_RUNS, CHILD_RUN, EXIT_RUN, PLAIN_RUN, SAME_HEIGHT};
use self::overlaps::Detours;
use self::ports::{Ports, has_arrow, is_drawn};
pub use self::scene::{Arranged, Scene};
use self::search::{Budget, Course, find_path, given_up};
use self::sides::{Sides, sides_of};
use self::sketch::{Sketch, sketched};
use self::space::{Axis, Ends, Slack, Space};
use self::steps::{Entry, level_steps};
use self::tidy::{is_drawable, simplify};
use crate::layout::frames::{Frame, FrameBlocks};
use crate::layout::project::{VisibleEdge, VisibleEdgeKind};
use crate::layout::quick_map::{self, QuickMap};
use crate::limits::check_layout_number;
use crate::types::{Direction, GroupDef, LayoutError, Rect};

// ---- 描く側から受け取るもの ----

/// 道筋の計算だけが使う入力。どの欄も省ける。線の通る所が変わると、行き先を先の列へ送る幅と、列の間を広げる幅も変わるので、
/// ノードの場所はこの値で変わることがある
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RoutingInput {
    pub measured: Measured,
    /// 位置に影響させず、道筋だけを求める線
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub extra_lines: Vec<ExtraLine>,
    /// 描かない根のノードの番号。ここから出る線は引かない
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_root: Option<u32>,
}

/// 描く側が測った値。ないノードとグループは、省いたときの既定で扱う
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Measured {
    /// ノードの番号 → 題の場所
    #[serde(with = "crate::model::util::pairs")]
    pub titles: IndexMap<u32, Title>,
    /// groups の並びの番号 → 枠のラベルの幅 (ロゴを含む)
    #[serde(with = "crate::model::util::pairs::f64_values")]
    pub labels: IndexMap<usize, f64>,
}

/// ノードの題の 1 行目の場所
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Title {
    /// 箱の上の辺から、題の 1 行目の真ん中まで
    #[serde(with = "crate::model::util::js_f64")]
    pub middle: f64,
    /// 箱の左の辺から、題の右端まで
    #[serde(with = "crate::model::util::js_f64")]
    pub right: f64,
    /// 詳細をノードの中に開いているか
    pub open: bool,
    /// 下線がなく、箱で囲むノードか (消えたノード)。どの向きの範囲でも、横から来る線は題の高さに入る
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub boxed: bool,
}

/// ノードの配置には入れず、道筋だけを求める線
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtraLine {
    pub source: u32,
    pub target: u32,
    pub kind: VisibleEdgeKind,
    /// 描く側が線を見分けるキー
    pub key: String,
}

/// 測った値の検査。大きさや間隔と同じ範囲の数だけを受ける
pub(super) fn check_routing_input(routing: &RoutingInput) -> Result<(), LayoutError> {
    for (id, title) in &routing.measured.titles {
        check_layout_number(title.middle, || {
            format!("measured.titles (ノード {id}) の middle")
        })?;
        check_layout_number(title.right, || {
            format!("measured.titles (ノード {id}) の right")
        })?;
    }
    for (group, &width) in &routing.measured.labels {
        check_layout_number(width, || format!("measured.labels (グループ {group}) の幅"))?;
    }
    Ok(())
}

// ---- 描く側へ返すもの ----

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Routing {
    /// 描く線だけ。edges の並びの順、そのあとに extraLines の並びの順
    pub lines: Vec<RoutedLine>,
    pub joins: Vec<RoutedJoin>,
    /// 向きを書いた、配置上の親を含まない枠。ドキュメントの順
    pub frame_entries: Vec<FrameEntry>,
    /// ふつうの場所から動かす枠のラベルだけ
    pub label_shifts: Vec<LabelShift>,
    /// 線を含めた図の範囲。枠のラベルの行は含まない
    pub bounds: Rect,
    pub stats: RoutingStats,
}

/// 線 1 本の道筋。edge と extra は、どちらか片方だけが入る
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutedLine {
    /// 結果の edges の並びの番号
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<usize>,
    /// 渡した extraLines の並びの番号
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra: Option<usize>,
    /// 始点から行き先まで、角を丸める前の点。隣り合う 2 点は x か y が同じ
    #[serde(with = "crate::model::util::js_f64::pair_list")]
    pub points: Vec<[f64; 2]>,
    /// 集約に入る線の、集約点が points の何番目か
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub join_at: Option<usize>,
    /// ツリーの線の、色を親から子へ変える所
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split: Option<Split>,
    /// 重ねてよい線のまとまり。同じかどうかだけを見る番号
    pub bundle: u32,
    /// 行き先に三角があるか
    pub arrow: bool,
    /// 進む向きと逆へ戻る線か
    pub back: bool,
    /// ノードや枠をよけるのをあきらめた線か
    pub forced: bool,
    /// 線分ごとの、動かないほうの座標が一緒に動く相手。決められなければ None
    pub anchors: Vec<Option<Anchor>>,
    /// 始点の [x, y] が一緒に動く相手
    pub start_anchors: [Option<Anchor>; 2],
    /// 行き先の [x, y] が一緒に動く相手
    pub end_anchors: [Option<Anchor>; 2],
}

/// points の線分の番号と、その線分の始まりからの長さ
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Split {
    pub segment: usize,
    #[serde(with = "crate::model::util::js_f64")]
    pub length: f64,
}

/// 線分や点が、どの物のどの辺と一緒に動くか
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Anchor {
    pub on: On,
    pub side: Side,
}

/// 一緒に動く物。JSON は `{ "node": 3 }`、`{ "frame": { "group": 0, "member": 4 } }`、`{ "join": 0 }`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum On {
    /// ノードの番号
    Node(u32),
    Frame {
        group: usize,
        member: u32,
    },
    /// Routing.joins の並びの番号
    Join(usize),
}

/// 一緒に動く辺。Middle は辺と辺の真ん中、Title は題の 1 行目の高さ
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Left,
    Right,
    Top,
    Bottom,
    Middle,
    Title,
}

/// 線を集める点
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutedJoin {
    #[serde(with = "crate::model::util::js_f64::pair")]
    pub point: [f64; 2],
    pub x_anchor: Option<Anchor>,
    pub y_anchor: Option<Anchor>,
    /// ここへ集まる線 (Routing.lines の並びの番号)
    pub lines_in: Vec<usize>,
    /// ここから行き先へ出る線 (Routing.lines の並びの番号)
    pub lines_out: Vec<usize>,
    /// 結果の aggregates の並びの番号。行き先が複数なら複数
    pub aggregates: Vec<usize>,
}

/// 向きを書いた、配置上の親を含まない枠 1 つ
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameEntry {
    pub group: usize,
    pub member: u32,
    /// 根の配置上の親
    pub parent: u32,
    /// 枠のいちばん上のノードたち (兄弟の並びの順)
    pub roots: Vec<u32>,
    /// 枠の中の向き
    pub direction: Direction,
    /// 枠のすぐ外の向き
    pub outer_direction: Direction,
    /// 枠の線が見えるか
    pub drawn: bool,
}

/// 枠のラベルの、枠の左の辺からの差
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabelShift {
    pub group: usize,
    pub member: u32,
    #[serde(with = "crate::model::util::js_f64")]
    pub dx: f64,
}

/// 計算の数え。描く側は読まない
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutingStats {
    /// よけるのをあきらめた線
    pub forced: usize,
    /// 探す量の上限に当たった線
    pub over_budget: usize,
    /// 線どうしの間を守れなかった所
    pub tight: usize,
    /// 行き先を送った回数
    pub pushed: usize,
    /// 列の間を広げた回数
    pub widened: usize,
    /// 繰り返しの上限に当たったか
    pub hit_limit: bool,
}

// ---- 枠の入口 ----

// 並べる順の決め手: 根のいちばん小さい番号、メンバーの多い順、frames の添字
type EntryOrder = (u32, Reverse<usize>, usize);

/// 向きを書いた枠の箱のうち、根の配置上の親を含まないもの (根が 1 つのものも、外と同じ向きのものも入る)。
/// written は書いたとおりの groups で、向きを書いたかと、group の番号をここから引く。
/// directions は枠 (frames の添字) の [中の向き, 外の向き]。範囲にしなかった枠は None。
/// 並びは根のいちばん小さい番号の順で、同じなら外側の枠が先
pub(super) fn frame_entries(
    written: &[GroupDef],
    frames: &[Frame],
    blocks: &FrameBlocks,
    directions: impl Fn(usize) -> Option<[Direction; 2]>,
) -> Vec<FrameEntry> {
    if written.iter().all(|group| group.direction.is_none()) {
        return Vec::new();
    }
    let mut group_at: HashMap<&str, usize> = HashMap::new();
    for (index, group) in written.iter().enumerate() {
        group_at.entry(group.id.as_str()).or_insert(index);
    }
    let mut found: Vec<(EntryOrder, FrameEntry)> = Vec::new();
    for block in &blocks.blocks {
        let Some(frame) = frames.get(block.frame) else {
            continue;
        };
        let Some(&group) = group_at.get(frame.group.id.as_str()) else {
            continue;
        };
        // 外と同じ向きの枠は、配置の前に frame.group の向きが外れていることがある
        if frame.group.direction.is_none() && written[group].direction.is_none() {
            continue;
        }
        let (Some(parent), Some([direction, outer_direction])) =
            (block.parent, directions(block.frame))
        else {
            continue;
        };
        let (Some(&member), Some(&first)) = (frame.members.iter().min(), block.roots.iter().min())
        else {
            continue;
        };
        found.push((
            (first, Reverse(frame.members.len()), block.frame),
            FrameEntry {
                group,
                member,
                parent,
                roots: block.roots.clone(),
                direction,
                outer_direction,
                drawn: frame.drawn(),
            },
        ));
    }
    found.sort_by_key(|(order, _)| *order);
    found.into_iter().map(|(_, entry)| entry).collect()
}

// ---- 線 ----

// 描く線 1 本
#[derive(Clone, Copy)]
struct DrawnEdge<'a> {
    // 結果の edges の並びの番号
    index: usize,
    edge: &'a VisibleEdge,
    bundle: u32,
    // 合流の丸に集まる線なら、その丸の番号
    hub: Option<usize>,
}

impl DrawnEdge<'_> {
    fn is_tree(&self) -> bool {
        self.edge.kind == VisibleEdgeKind::Tree
    }

    // 引く順: ツリーの線、合流の線、ほかの矢印
    fn rank(&self) -> (usize, usize) {
        let kind = match self.hub {
            _ if self.is_tree() => 0,
            Some(_) => 1,
            None => 2,
        };
        (kind, self.index)
    }
}

// 決まった道
struct Route {
    // 始点と行き先の端
    from: [f64; 2],
    to: [f64; 2],
    // 進む向きに沿う軸
    axis: Axis,
    points: Vec<[f64; 2]>,
    back: bool,
    forced: bool,
    // 探す量の上限に当たったか
    over_budget: bool,
    // 場所が決まっていて、並べるときに動かさない
    is_settled: bool,
    // 並べるときに動かしてよい線分 (points の線分の番号)。枠の中の分かれ目の線や、式で決めた合流の線は入らない
    movable: Range<usize>,
    // 狭いすき間を通って、決まった空きを取れない端の数
    squeezed: usize,
    // 線を横へずらせない狭いすき間を通って、行き先へ入るか
    is_gated: bool,
    // 枠のない合流の、集める線の場所
    gather: Option<Gather>,
}

impl Route {
    // 逆へ戻らず、障害物をよけた道
    fn open([from, to]: [[f64; 2]; 2], points: Vec<[f64; 2]>, axis: Axis) -> Self {
        Route {
            from,
            to,
            axis,
            points,
            back: false,
            forced: false,
            over_budget: false,
            is_settled: false,
            movable: 0..usize::MAX,
            squeezed: 0,
            is_gated: false,
            gather: None,
        }
    }

    // よけるのをあきらめた道。端の座標が数でなければ 0 として引く
    fn given_up(from: [f64; 2], to: [f64; 2], axis: Axis, back: bool) -> Self {
        let [from, to] = [from, to].map(|point| point.map(finite_or_zero));
        Route {
            back,
            forced: true,
            ..Route::open([from, to], given_up(from, to, axis), axis)
        }
    }
}

fn finite_or_zero(value: f64) -> f64 {
    if value.is_finite() { value } else { 0.0 }
}

/// 並べ終えたノードの間に、線の道筋を引く。ノードと枠の矩形は変えない
pub fn route_lines(scene: &Scene) -> Routing {
    route_with_shortages(scene).0
}

/// route_lines の結果と、列の間に線が入り切らなかった所
pub fn route_with_shortages(scene: &Scene) -> (Routing, Vec<Shortage>) {
    let ports = Ports::new(scene);
    let hubs = hubs_of(&ports);
    let edges = drawn_edges(scene, &hubs);
    let mut budget = Budget::new();
    let Sketch {
        hubs,
        mut lines,
        gathered,
        tight,
        over_budget,
        shortages,
        ..
    } = sketched(&ports, &hubs, &edges, &mut budget);
    let joins = finish_joins(&hubs, &gathered, &mut lines);
    // 道筋だけを求める線は、図の線の値を決め終えてから足す
    add_motion(&ports, &joins, &mut lines);
    anchor_turns(&hubs, &joins, &mut lines);
    let label_shifts = label_shifts(&ports, &lines);
    let extras = extra_lines(&ports, &edges, &lines);
    if !extras.is_empty() {
        let own = lines.len();
        let mut all = lines.clone();
        all.extend(extras);
        add_motion(&ports, &joins, &mut all);
        lines.extend(all.drain(own..));
    }
    let routing = Routing {
        joins,
        frame_entries: scene.frame_entries.to_vec(),
        label_shifts,
        bounds: bounds_with_lines(scene, &lines),
        stats: RoutingStats {
            forced: lines.iter().filter(|line| line.forced).count(),
            over_budget,
            tight,
            ..RoutingStats::default()
        },
        lines,
    };
    (routing, shortages)
}

// 描く線を並びの順に。同じノードから出る線は 1 つのまとまりになる。同じ丸に集まる線は、それとは別の 1 つのまとまり
fn drawn_edges<'a>(scene: &Scene<'a>, hubs: &[Hub]) -> Vec<DrawnEdge<'a>> {
    let numbered = hubs.iter().enumerate();
    let hub_of: QuickMap<usize, usize> = numbered
        .flat_map(|(hub, lines)| lines.lines.iter().map(move |line| (line.edge, hub)))
        .collect();
    let mut bundles: IndexMap<Result<usize, u32>, u32> = IndexMap::new();
    let edges = scene.graph.edges.iter().enumerate();
    edges
        .filter(|(_, edge)| is_drawn(scene, edge))
        .map(|(index, edge)| {
            let next = bundles.len() as u32;
            let hub = hub_of.get(&index).copied();
            DrawnEdge {
                index,
                edge,
                bundle: *bundles.entry(hub.ok_or(edge.source)).or_insert(next),
                hub,
            }
        })
        .collect()
}

// 最後に曲がってから行き先までの、まっすぐの長さ。望む長さと、縮めてよい長さ
fn entry_runs_of(kind: VisibleEdgeKind) -> [f64; 2] {
    if has_arrow(kind) {
        ARROW_RUNS
    } else {
        [CHILD_RUN, PLAIN_RUN]
    }
}

// 矢印 1 本の、出入りする辺と、道を探す計算の入力
fn course_of(ports: &Ports, drawn: &DrawnEdge) -> Option<(Sides, Course)> {
    let VisibleEdge {
        kind,
        source,
        target,
        ..
    } = *drawn.edge;
    let direction = ports.direction_in(ports.range_between(source, target));
    let sides = sides_of(ports, [source, target], direction)?;
    let Sides {
        from,
        to,
        axis,
        back,
    } = &sides;
    let course = Course {
        bundle: drawn.bundle,
        ends: Ends {
            source,
            target,
            at: to.at,
            leaves: from.at_node(),
            enters: to.at_node(),
        },
        from: from.at,
        to: to.at,
        axis: *axis,
        start: from.heading,
        end: to.heading,
        // 決まった道の先では、すぐに曲がってよい
        exit_run: if from.link.is_empty() { EXIT_RUN } else { 0.0 },
        entry_runs: if to.link.is_empty() {
            entry_runs_of(kind)
        } else {
            [0.0; 2]
        },
        can_go_back: *back,
        within: to.within(from.at),
        gate: to.gate(),
    };
    Some((sides, course))
}

// 1 本ずつ探して決める道。逆へ戻る線は、ほかの線が決まったあとに引く。settled は、もう高さの決まった行き先
fn relation_lines<'e>(
    ports: &Ports,
    space: &mut Space,
    budget: &mut Budget,
    edges: impl Iterator<Item = &'e DrawnEdge<'e>>,
    settled: &QuickMap<Entry, f64>,
    detours: &Detours,
) -> Vec<(usize, Route)> {
    let ended = edges.filter_map(|drawn| {
        let (sides, course) = course_of(ports, drawn)?;
        Some(((drawn.index, sides), course))
    });
    let (sides, mut courses): (Vec<(usize, Sides)>, Vec<Course>) = ended.unzip();
    level_steps(ports, space, &mut courses, settled);
    let (back, ahead): (Vec<_>, Vec<_>) = sides
        .into_iter()
        .zip(courses)
        .partition(|(_, course)| course.can_go_back);
    let mut routes = Vec::new();
    for ((index, sides), course) in ahead.into_iter().chain(back) {
        space.shunned = detours.of([index].into_iter());
        let route = sides.joined(relation_line(space, &course, budget));
        space.shunned.clear();
        let tail = (!route.forced).then_some(course.entry_runs);
        space.taken.commit(course.bundle, &route.points, tail);
        routes.push((index, route));
    }
    routes
}

// 線 1 本の道。通れなければ、通ってよい幅の限りを外し、ノードのまわりの空きをなくす。次に、空きを戻して逆へも進み、
// 逆へ進んでも空きがなければなくす。それでもだめなら、よけるのをあきらめる
fn relation_line(space: &mut Space, course: &Course, budget: &mut Budget) -> Route {
    let Course { from, to, axis, .. } = *course;
    let back = course.can_go_back;
    // ふつうと違う辺を使う線は、行き先を回り込むことがあるので、進む向きだけで着けなければ、すぐ 4 方向へ進む
    let is_plain = course.is_plain();
    let mut over_budget = false;
    if [from, to].iter().flatten().all(|value| value.is_finite()) {
        let anywhere = Space::EVERYWHERE;
        let is_ahead = is_plain && !back;
        // よける物、逆へも進むか、通ってよい幅
        let kept = |within: [f64; 2]| {
            let onward = (!is_plain && !back).then_some((Slack::Kept, false, within));
            onward.into_iter().chain([(Slack::Kept, !is_ahead, within)])
        };
        let narrowed = (course.within != anywhere).then_some(course.within);
        // 始めから逆へも進める線では、同じ探し方の繰り返しになる
        let reversed = [Slack::Kept, Slack::NoRoom]
            .into_iter()
            .filter(|_| is_ahead);
        let attempts = narrowed
            .into_iter()
            .chain([anywhere])
            .flat_map(kept)
            .chain([Slack::OverLabels, Slack::NoRoom].map(|slack| (slack, !is_ahead, anywhere)))
            .chain(reversed.map(|slack| (slack, true, anywhere)));
        for (slack, can_go_back, within) in attempts {
            if slack == Slack::OverLabels && !space.has_labels() {
                continue;
            }
            space.slack = slack;
            let course = Course {
                can_go_back,
                within,
                ..*course
            };
            let found = find_path(space, &course, budget);
            space.slack = Slack::Kept;
            over_budget |= found.over_budget;
            if let Some(points) = found.points {
                return Route {
                    back: back || (is_plain && can_go_back),
                    forced: slack != Slack::Kept,
                    over_budget,
                    is_gated: course.gate.is_some(),
                    ..Route::open([from, to], points, axis)
                };
            }
            // 上限まで探しても着けなければ、よける物を減らしても、たいてい同じだけかかる
            if over_budget {
                break;
            }
        }
    }
    Route {
        over_budget,
        ..Route::given_up(from, to, axis, back)
    }
}

// 点の列を整えて検査し、結果の形にする。描けない点の列は、あきらめた折れ線に替える
fn finished_line(drawn: &DrawnEdge, route: Route) -> RoutedLine {
    let Route {
        from,
        to,
        axis,
        points,
        back,
        forced,
        ..
    } = route;
    let points = simplify(&points);
    let drawable = is_drawable(&points, from, to, SAME_HEIGHT);
    let points = if drawable {
        points
    } else {
        simplify(&given_up(from, to, axis))
    };
    RoutedLine {
        edge: Some(drawn.index),
        extra: None,
        anchors: vec![None; points.len().saturating_sub(1)],
        points,
        join_at: None,
        split: None,
        bundle: drawn.bundle,
        arrow: has_arrow(drawn.edge.kind),
        back,
        forced: forced || !drawable,
        start_anchors: [None; 2],
        end_anchors: [None; 2],
    }
}
