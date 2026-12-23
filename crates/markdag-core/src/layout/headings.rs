// 左から右の線が、両端の間にある別の枠 (上から下の範囲) の見出しに重なるとき、どの見出しの下を渡るかを選ぶ。
// 選ぶだけで、線の形は描く側がノードの矩形から作る。止まったあとの配置で決めるので、開閉の動きの途中で通る所が替わらない。
// 曲線と通り道の高さは描く側と同じ式で見積もる
use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::layout::frames::LABEL_HEIGHT;
use crate::layout::ranges::{
    EdgeInput, FOLD_HANG, FOLD_RADIUS, SIBLING_CLEARANCE, SIBLING_TOL, Siblings, blocking_with,
    bottom, right,
};
use crate::types::{Direction, Rect};

/// 線が下を渡る、別の枠の見出しの列
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnderHeading {
    /// 下を通る列のノード (同じ範囲で横に並ぶもの)
    pub row: Vec<u32>,
    /// 横に渡る範囲の、左の端と右の端のノード
    pub across: Vec<u32>,
}

// 線が高さを替え終える所の、横に渡る範囲までの間 (描く側と同じ値)
const LEAD: f64 = 20.0;
// 下線に重なっているとみなす、下の辺からの幅
const UNDERLINE_REACH: f64 = 4.0;
// 辺に触れるだけの線を重なりとみなさない許容 (描く側と同じ値)
const INSET: f64 = 0.5;
// 開閉の丸の下の端の、下の辺からの距離 (上から下の範囲)
const FOLD_REACH: f64 = FOLD_RADIUS * (FOLD_HANG + 1.0);
// 列の下の辺と次の文字の間が、線を通せるとみなす最小 (上の下線から 2.5、下の文字から 1。描く側の通り道と同じ値)
const LANE_ROOM: f64 = 3.5;
// 曲線を点に分けて、最初に重なる所を探すときの数
const SAMPLES: usize = 32;

// 上から下の範囲 1 つと、そこにいるノード
struct Stack {
    range: usize,
    // いちばん内側の範囲がこの範囲のノード
    own: Vec<(u32, Rect)>,
    // 内側の範囲のノードも含む全部
    all: Vec<(u32, Rect)>,
}

// 横に渡る区間 1 本。near と far は線の進む順の手前と奥の x
struct Lane {
    near: f64,
    far: f64,
    y: f64,
    heading: UnderHeading,
}

pub(super) struct Headings<'a> {
    input: &'a EdgeInput<'a>,
    folds: &'a HashSet<u32>,
    stacks: Vec<Stack>,
}

/// 線の両端 (描く側と同じく、ノードの端の高さは下線の太さを足さない矩形の下の辺) と、端の側の範囲 (この範囲と、それを含む範囲は相手にしない)
pub(super) struct Course {
    pub start: [f64; 2],
    pub end: [f64; 2],
    pub ranges: [usize; 2],
    /// 線の進む向き (1 は右へ、-1 は左へ)。端がこの向きに並ばない線 (左から右の範囲どうしで後ろへ戻り、
    /// 右の端から出て左の端へ入る線) は、間を渡れないので選ばない
    pub ahead: f64,
    /// 文字にかかる見出しは描く側のほかの決まりが避けるので、下線と丸だけにかかる見出しを選ぶ
    pub beside_texts: bool,
}

impl<'a> Headings<'a> {
    /// folds は開閉の丸を持つノード (fold_owners)
    pub fn new(input: &'a EdgeInput<'a>, folds: &'a HashSet<u32>) -> Self {
        let ranges = input.ranges;
        let stacks = (0..ranges.ranges.len())
            .filter(|&range| ranges.ranges[range].direction == Direction::Tb)
            .map(|range| {
                let placed = |inside: &dyn Fn(usize) -> bool| {
                    input
                        .nodes
                        .iter()
                        .filter(|&(&id, _)| inside(ranges.innermost_of(id)))
                        .map(|(&id, node)| (id, node.rect))
                        .collect()
                };
                Stack {
                    range,
                    own: placed(&|at| at == range),
                    all: placed(&|at| ranges.common(at, range) == range),
                }
            })
            .collect();
        Self {
            input,
            folds,
            stacks,
        }
    }

    /// 下を渡る見出しの列を、始点から終点への順に
    pub fn under(&self, course: &Course) -> Vec<UnderHeading> {
        if (course.end[0] - course.start[0]) * course.ahead <= 0.0 {
            return Vec::new();
        }
        let ranges = self.input.ranges;
        let (low, high) = ordered(course.start[0], course.end[0]);
        let mut open: Vec<(&Stack, Vec<(u32, Rect)>)> = self
            .stacks
            .iter()
            .filter(|stack| {
                course
                    .ranges
                    .iter()
                    .all(|&end| ranges.common(end, stack.range) != stack.range)
            })
            .map(|stack| {
                let between = |(_, rect): &&(u32, Rect)| {
                    rect.x >= low - SIBLING_TOL && right(rect) <= high + SIBLING_TOL
                };
                (stack, stack.own.iter().filter(between).copied().collect())
            })
            .filter(|(_, nodes): &(_, Vec<_>)| !nodes.is_empty())
            .collect();
        let mut lanes: Vec<Lane> = Vec::new();
        // 1 回ごとに範囲を 1 つ外すので、範囲の数で終わる
        loop {
            let path = path_through(course, &lanes);
            let first = open
                .iter()
                .enumerate()
                .flat_map(|(at, (_, nodes))| nodes.iter().map(move |&(id, rect)| (at, id, rect)))
                .filter_map(|(at, id, rect)| {
                    let touched = self.touch(&path, id, &rect)?;
                    Some(((touched.at - course.start[0]).abs(), at, rect, touched.text))
                })
                .min_by(|a, b| a.0.total_cmp(&b.0));
            let Some((_, at, rect, text)) = first else {
                return lanes.into_iter().map(|lane| lane.heading).collect();
            };
            let (stack, nodes) = open.swap_remove(at);
            if course.beside_texts && text {
                continue;
            }
            let lane = self.lane_under(course, stack, &nodes, &rect, [low, high]);
            let clear = |other: &Lane| {
                let (left, right) = ordered(lane.near, lane.far);
                let (other_left, other_right) = ordered(other.near, other.far);
                right <= other_left || other_right <= left
            };
            if lanes.iter().all(clear) {
                let along = |lane: &Lane| (lane.near - course.start[0]).abs();
                let index = lanes.partition_point(|other| along(other) < along(&lane));
                lanes.insert(index, lane);
            }
        }
    }

    /// 線の端のノード id から、線が下を回る兄弟。同じ範囲の兄弟は必ず、内側の範囲の兄弟は、線がそのどれかのノードに当たるものだけ。
    /// 同じ範囲の兄弟がいなければ空 (内側の範囲の見出しは、ほかの枠の見出しと同じように under が選ぶ)。
    /// ends は id の側の端と向こうの端、side は id から見た向こうの側 (1 は右、-1 は左)
    pub fn row_beside(
        &self,
        id: u32,
        siblings: Siblings,
        [end, far]: [[f64; 2]; 2],
        side: f64,
    ) -> Vec<u32> {
        let Siblings { same, mut inner } = siblings;
        if same.is_empty() {
            return same;
        }
        let mut row = self.widen(id, same);
        // 1 回ごとに組を 1 つ外すので、組の数で終わる
        loop {
            let gate = self.gate(id, &row, end, side, far[0]);
            let path = [[end[0], gate[1]], gate, far];
            let hits = |members: &Vec<u32>| {
                self.placed(members.iter().copied())
                    .iter()
                    .any(|(other, rect)| {
                        !row.contains(other) && self.touch(&path, *other, rect).is_some()
                    })
            };
            let Some(at) = inner.iter().position(hits) else {
                return row;
            };
            row.extend(inner.remove(at));
            let mut nodes = self.placed(self.widen(id, row).into_iter());
            nodes.sort_by(|a, b| a.1.x.total_cmp(&b.1.x));
            row = nodes.into_iter().map(|(other, _)| other).collect();
        }
    }

    // 端のノード id と間の兄弟の列の下を通る線のために、列のすぐ下をふさぐ内側の枠のノードを兄弟に足す
    fn widen(&self, id: u32, siblings: Vec<u32>) -> Vec<u32> {
        let row = self.placed(siblings.iter().chain([&id]).copied());
        let [left, right_end] = ends_of(&row);
        let span = [left.1.x, right(&right_end.1)];
        let range = self.input.ranges.innermost_of(id);
        self.widen_row(row, range, span)
            .into_iter()
            .map(|(other, _)| other)
            .filter(|&other| other != id)
            .collect()
    }

    // 列に、すぐ下をふさぐノードを足す。内側の枠のノードは枠の余白とラベルのぶん下がるので、列の下の辺より少しだけ下から始まり、
    // その間には線を通せない。足したノードの下にも同じ形があれば続ける。相手は列のいる範囲とその内側のノードだけ
    fn widen_row(
        &self,
        mut row: Vec<(u32, Rect)>,
        range: usize,
        [left, end]: [f64; 2],
    ) -> Vec<(u32, Rect)> {
        let ranges = self.input.ranges;
        loop {
            let base = self.lane_base(&row, [left, end]);
            let blocking: Vec<(u32, Rect)> = self
                .input
                .nodes
                .iter()
                .map(|(&id, node)| (id, node.rect))
                .filter(|(id, rect)| {
                    rect.x < end
                        && right(rect) > left
                        && rect.y < base.y + LANE_ROOM
                        && bottom(rect) > base.y + SIBLING_TOL
                        && ranges.common(ranges.innermost_of(*id), range) == range
                        && row.iter().all(|(other, _)| other != id)
                })
                .collect();
            if blocking.is_empty() {
                return row;
            }
            for (id, _) in blocking {
                let members = blocking_with(self.input, id, range);
                let added = self.placed(members.into_iter());
                row.extend(added);
            }
            let mut seen = HashSet::new();
            row.retain(|(id, _)| seen.insert(*id));
        }
    }

    fn placed(&self, ids: impl Iterator<Item = u32>) -> Vec<(u32, Rect)> {
        ids.filter_map(|id| Some((id, self.input.nodes.get(&id)?.rect)))
            .collect()
    }

    /// 兄弟の下を回る線が、端のノード id と間の兄弟の列の外へ出る所。side は列から見た外の側 (1 は右、-1 は左)、
    /// limit は向こうの端の x。兄弟がいなければ端のまま
    pub fn gate(
        &self,
        id: u32,
        siblings: &[u32],
        end: [f64; 2],
        side: f64,
        limit: f64,
    ) -> [f64; 2] {
        let row = self.placed(siblings.iter().chain([&id]).copied());
        if siblings.is_empty() || row.is_empty() {
            return end;
        }
        let [left, right_end] = ends_of(&row);
        let span = [left.1.x, right(&right_end.1)];
        let far = if side > 0.0 { span[1] } else { span[0] };
        let lead = ((limit - far) * side / 2.0).clamp(0.0, LEAD);
        [far + lead * side, self.y_under(&row, span)]
    }

    // かかった見出し (hit) の列の下。線の始点が見出しの中央より上で、上にも列があれば、その列の下
    fn lane_under(
        &self,
        course: &Course,
        stack: &Stack,
        nodes: &[(u32, Rect)],
        hit: &Rect,
        [low, high]: [f64; 2],
    ) -> Lane {
        let upper = nodes
            .iter()
            .filter(|(_, rect)| bottom(rect) <= hit.y + SIBLING_TOL)
            .max_by(|a, b| bottom(&a.1).total_cmp(&bottom(&b.1)))
            .filter(|_| course.start[1] < hit.y + hit.height / 2.0)
            .map(|(_, rect)| *rect);
        let level = upper.unwrap_or(*hit);
        let row: Vec<(u32, Rect)> = nodes
            .iter()
            .filter(|(_, rect)| bottom(rect).min(bottom(&level)) - rect.y.max(level.y) > 0.0)
            .copied()
            .collect();
        let whole = ends_of(&stack.all);
        let fits = |[(_, left), (_, right_end)]: &[(u32, Rect); 2]| {
            left.x >= low - SIBLING_TOL && right(right_end) <= high + SIBLING_TOL
        };
        let [left, right_end] = if fits(&whole) { whole } else { ends_of(&row) };
        let span = [left.1.x, right(&right_end.1)];
        let row = self.widen_row(row, stack.range, span);
        let y = self.y_under(&row, span);
        let forward = course.ahead > 0.0;
        Lane {
            near: if forward { span[0] } else { span[1] },
            far: if forward { span[1] } else { span[0] },
            y,
            heading: UnderHeading {
                row: row.iter().map(|&(id, _)| id).collect(),
                across: vec![left.0, right_end.0],
            },
        }
    }

    // 列の下の通り道の高さ: 列の下の辺と、下にいる子 (いなければ次のノードか枠の下の辺) の真ん中。
    // 閉じた列は、枠の下の辺より下まで届く丸の下の端から測り、下にあるほかの枠のラベルの行とも真ん中を取る
    fn y_under(&self, row: &[(u32, Rect)], span: [f64; 2]) -> f64 {
        let [left, end] = span;
        let crosses = |rect: &Rect| rect.x < end && right(rect) > left;
        let LaneBase {
            underline,
            y: base,
            above_children,
            others,
        } = self.lane_base(row, span);
        let outlines = self
            .input
            .frames
            .iter()
            .zip(self.input.outlines)
            .filter(|(frame, _)| frame.drawn())
            .filter_map(|(_, outline)| outline.filter(crosses))
            .flat_map(|outline| {
                let label = (base > underline).then_some(outline.y - LABEL_HEIGHT);
                [Some(bottom(&outline)), label]
            })
            .flatten();
        let room = others
            .into_iter()
            .chain(outlines)
            .filter(|edge| *edge > base)
            .map(|edge| (edge - base) / 2.0)
            .fold(SIBLING_CLEARANCE, f64::min);
        base + above_children.map_or(room, |half| room.max(half))
    }

    // 列の下の通り道を測り始める高さ
    fn lane_base(&self, row: &[(u32, Rect)], [left, end]: [f64; 2]) -> LaneBase {
        let lowest = |reach: &dyn Fn(u32) -> f64| {
            row.iter()
                .map(|(id, rect)| bottom(rect) + reach(*id))
                .fold(f64::NEG_INFINITY, f64::max)
        };
        let in_row = |id: &u32| row.iter().any(|(other, _)| other == id);
        let (children, others): (Vec<_>, Vec<_>) = self
            .input
            .nodes
            .iter()
            .filter(|(id, node)| !in_row(id) && node.rect.x < end && right(&node.rect) > left)
            .map(|(id, node)| {
                let child = self.input.graph.layout_parent.get(id).is_some_and(in_row);
                (child, node.rect.y)
            })
            .partition(|(child, _)| *child);
        let underline = lowest(&|_| 0.0);
        let above_children = children
            .into_iter()
            .map(|(_, top)| (top - underline) / 2.0)
            .reduce(f64::min);
        let y = match above_children {
            Some(_) => underline,
            None => lowest(&|id| {
                if self.folds.contains(&id) {
                    FOLD_REACH
                } else {
                    0.0
                }
            }),
        };
        LaneBase {
            underline,
            y,
            above_children,
            others: others.into_iter().map(|(_, top)| top).collect(),
        }
    }

    // 線がノードの文字、下線、開閉の丸のどれかに最初に重なる所
    fn touch(&self, path: &[[f64; 2]], id: u32, rect: &Rect) -> Option<Touch> {
        let direction = self.input.ranges.direction_of(id);
        let fold = self.folds.contains(&id).then(|| fold_area(rect, direction));
        touch_of(path, rect, fold)
    }
}

// 開閉の丸の横の範囲と縦の範囲: 上から下は下線の中央の下、左から右は下線の右の端
fn fold_area(rect: &Rect, direction: Direction) -> ([f64; 2], [f64; 2]) {
    let below = bottom(rect);
    match direction {
        Direction::Tb => {
            let center = rect.x + rect.width / 2.0;
            (
                [center - FOLD_RADIUS, center + FOLD_RADIUS],
                [below, below + FOLD_REACH],
            )
        }
        Direction::Lr => (
            [right(rect), right(rect) + FOLD_RADIUS * 2.0],
            [below - FOLD_RADIUS, below + FOLD_RADIUS],
        ),
    }
}

/// 左から右の曲線 1 本が、左から右の見出しの文字、下線、右の端の開閉の丸のどれかにかかるか
pub(super) fn curve_touches(from: [f64; 2], to: [f64; 2], rect: &Rect, folds: bool) -> bool {
    let fold = folds.then(|| fold_area(rect, Direction::Lr));
    touch_of(&[from, to], rect, fold).is_some()
}

fn touch_of(path: &[[f64; 2]], rect: &Rect, fold: Option<([f64; 2], [f64; 2])>) -> Option<Touch> {
    let across = [rect.x + INSET, right(rect) - INSET];
    let below = bottom(rect);
    let text = first_inside(path, across, [rect.y + INSET, below - INSET]);
    let line = first_inside(path, across, [below - INSET, below + UNDERLINE_REACH]);
    let circle = fold.and_then(|(across, down)| first_inside(path, across, down));
    let from = path[0][0];
    [text, line, circle]
        .into_iter()
        .flatten()
        .min_by(|a, b| (a - from).abs().total_cmp(&(b - from).abs()))
        .map(|at| Touch {
            at,
            text: text.is_some(),
        })
}

struct LaneBase {
    // 列の下の辺
    underline: f64,
    // 測り始める高さ: 列の子が下にいれば下の辺、いなければ開閉の丸の下の端
    y: f64,
    // 下の辺から、列の子との真ん中まで
    above_children: Option<f64>,
    // 列の子でないノードの上の辺
    others: Vec<f64>,
}

struct Touch {
    at: f64,
    text: bool,
}

fn ordered(a: f64, b: f64) -> (f64, f64) {
    if a <= b { (a, b) } else { (b, a) }
}

// 左の端がいちばん左のノードと、右の端がいちばん右のノード
fn ends_of(nodes: &[(u32, Rect)]) -> [(u32, Rect); 2] {
    let mut ends = [nodes[0], nodes[0]];
    for &(id, rect) in nodes {
        if rect.x < ends[0].1.x {
            ends[0] = (id, rect);
        }
        if right(&rect) > right(&ends[1].1) {
            ends[1] = (id, rect);
        }
    }
    ends
}

// 通り道を順に渡る線の折れ点。隣どうしは、同じ高さなら直線、違えば左から右の曲線でつなぐ
fn path_through(course: &Course, lanes: &[Lane]) -> Vec<[f64; 2]> {
    let ahead = course.ahead;
    let mut path = vec![course.start];
    let mut at = course.start[0];
    for lane in lanes {
        let lead = ((lane.near - at) * ahead / 2.0).clamp(0.0, LEAD);
        path.push([lane.near - lead * ahead, lane.y]);
        path.push([lane.far, lane.y]);
        at = lane.far;
    }
    path.push(course.end);
    path
}

// 左から右の曲線 (制御点の x は両端の真ん中) の、x での高さ。x と y はどちらも曲線の上で単調
fn curve_y([from, to]: [[f64; 2]; 2], x: f64) -> f64 {
    if from[1] == to[1] || from[0] == to[0] {
        return to[1];
    }
    let ratio = (x - from[0]) / (to[0] - from[0]);
    let (mut low, mut high) = (0.0_f64, 1.0_f64);
    for _ in 0..40 {
        let t = (low + high) / 2.0;
        if 1.5 * t * (1.0 - t) + t * t * t < ratio {
            low = t;
        } else {
            high = t;
        }
    }
    let t = (low + high) / 2.0;
    from[1] + (to[1] - from[1]) * t * t * (3.0 - 2.0 * t)
}

// 線が、横の範囲 across と縦の範囲 down の中へ最初に入る x
fn first_inside(path: &[[f64; 2]], across: [f64; 2], down: [f64; 2]) -> Option<f64> {
    path.windows(2).find_map(|pair| {
        let segment = [pair[0], pair[1]];
        let (left, end) = ordered(segment[0][0], segment[1][0]);
        let (left, end) = (left.max(across[0]), end.min(across[1]));
        if left >= end {
            return None;
        }
        let (top, base) = ordered(curve_y(segment, left), curve_y(segment, end));
        if base <= down[0] || top >= down[1] {
            return None;
        }
        let (from, to) = if segment[1][0] >= segment[0][0] {
            (left, end)
        } else {
            (end, left)
        };
        (0..=SAMPLES)
            .map(|step| from + (to - from) * step as f64 / SAMPLES as f64)
            .find(|&x| (down[0]..=down[1]).contains(&curve_y(segment, x)))
            .or(Some((left + end) / 2.0))
    })
}
