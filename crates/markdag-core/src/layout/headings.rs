// 左から右の線が、両端の間にある別の枠 (上から下の範囲) の見出しに重なるとき、どの見出しの下を渡るかを選ぶ。
// 選ぶだけで、線の形は描く側がノードの矩形から作る。止まったあとの配置で決めるので、開閉の動きの途中で通る所が替わらない。
// 曲線と通り道の高さは描く側と同じ式で見積もる
use std::cell::OnceCell;
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::layout::frames::LABEL_HEIGHT;
use crate::layout::placed_lookup::PlacedLookup;
use crate::layout::ranges::{
    EdgeInput, FOLD_HANG, FOLD_RADIUS, SIBLING_CLEARANCE, SIBLING_TOL, Siblings, blocking_with,
    bottom, right,
};
use crate::layout::rect_index::{Extent, LARGEST_EXACT, RectIndex, Spot};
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
    // 内側の範囲のノードも含む全部の、左の端がいちばん左のノードと、右の端がいちばん右のノード
    ends: Option<[(u32, Rect); 2]>,
}

// 上から下の範囲の全部と、そこにいるノードの、線がかかりうる所の索引
struct Stacks {
    list: Vec<Stack>,
    // index の並びごとの、list の添字、own の添字、線がかかりうる所。添字の昇順
    headings: Vec<(usize, usize, Extent)>,
    index: RectIndex,
}

// 線がかかった見出し
struct Hit {
    // 線の始点から、最初にかかる所までの横の距離
    distance: f64,
    stack: usize,
    place: usize,
    text: bool,
    // 見出しの、線がかかりうる所
    reach: Extent,
}

// 見出しの索引の、線がかかりうるがまだ開いていない所
struct Unopened {
    // 中の見出しに線がかかるなら、始点からそこまでの横の距離はこれより短くない
    least: f64,
    // そのうち、線の通り道によらない分 (見出しのいる横の範囲だけで決まる)
    near: f64,
    spot: Spot,
}

// 近いものほど先に取り出す
impl Ord for Unopened {
    fn cmp(&self, other: &Self) -> Ordering {
        other.least.total_cmp(&self.least)
    }
}

impl PartialOrd for Unopened {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Unopened {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}

impl Eq for Unopened {}

// 線が変わったあとに調べる見出し。変わった所にいるものと、線が変わる前にまだ調べていなかったもの
struct Scope {
    start: f64,
    changed: Extent,
    // 横の範囲の近い端が始点からこれより近い見出しは、線が変わる前に調べてある
    opened: f64,
    // 新しくかかるなら、この横の範囲の中
    across: [f64; 2],
}

impl Scope {
    fn new(course: &Course, path: &Path, changed: Extent, opened: f64) -> Self {
        let start = course.start[0];
        let mut across = Extent::EVERYWHERE.across;
        // 進む向きにだけ並ぶ線では、横の距離がそのまま線の上の前後になる
        if path.runs == Some(course.ahead) {
            let forward = course.ahead > 0.0;
            let nearest = if forward {
                changed.across[0] - start
            } else {
                start - changed.across[1]
            };
            across[usize::from(!forward)] = start + course.ahead * (nearest.min(opened) - SLACK);
        }
        Scope {
            start,
            changed,
            opened,
            across,
        }
    }

    // 索引の 1 か所を、調べるものが中にいて、線がかかりうるときだけ返す
    fn open(&self, path: &Path, (spot, extent): (Spot, &Extent)) -> Option<Unopened> {
        if !path.is_exact {
            return Some(Unopened {
                least: f64::NEG_INFINITY,
                near: f64::NEG_INFINITY,
                spot,
            });
        }
        let ends = extent.across.map(|edge| (edge - self.start).abs());
        let holds_start = extent.across[0] <= self.start && self.start <= extent.across[1];
        let near = if holds_start {
            0.0
        } else {
            ends[0].min(ends[1])
        };
        let farthest = match spot {
            Spot::Item(_) => near,
            Spot::Bundle(..) => ends[0].max(ends[1]),
        };
        let across = [
            extent.across[0].max(self.across[0]),
            extent.across[1].min(self.across[1]),
        ];
        let is_inside = extent.meets(&self.changed) || farthest >= self.opened;
        let is_open =
            is_inside && across[0] <= across[1] && path_meets(path, &Extent { across, ..*extent });
        is_open.then_some(Unopened {
            least: near - ROUNDING,
            near,
            spot,
        })
    }
}

// 横に渡る区間 1 本。near と far は線の進む順の手前と奥の x
struct Lane {
    near: f64,
    far: f64,
    y: f64,
    heading: UnderHeading,
}

// 線の通り道。区間を足すと、折れ点はその前後だけが変わるので、線の全体を作り直さない
struct Route<'c> {
    course: &'c Course,
    // 始点に近い順の、互いに重ならない区間
    lanes: Vec<Lane>,
    // 始点、区間ごとの手前と奥、終点
    points: Vec<[f64; 2]>,
    runs: Option<f64>,
    is_exact: bool,
    // 区間が、進む向きに見た x の順に並び、どれも進む向きに幅を持つか。そうなら、前後の区間と重ならない区間は、
    // ほかのどれとも重ならない。並びは始点からの距離の順なので、始点より手前にいるか、始点が遠くて距離が同じ値に丸まると、x の順にならない
    is_in_line: bool,
}

impl<'c> Route<'c> {
    fn new(course: &'c Course) -> Self {
        let points = vec![course.start, course.end];
        let Path { runs, is_exact, .. } = Path::new(&points);
        Route {
            course,
            lanes: Vec::new(),
            points,
            runs,
            is_exact,
            is_in_line: true,
        }
    }

    fn path(&self) -> Path<'_> {
        Path {
            points: &self.points,
            runs: self.runs,
            is_exact: self.is_exact,
        }
    }

    // 区間へ入る手前の、高さを替え終える所。at は前の区間の終わり
    fn lead_to(&self, lane: &Lane, at: f64) -> [f64; 2] {
        let ahead = self.course.ahead;
        let lead = ((lane.near - at) * ahead / 2.0).clamp(0.0, LEAD);
        [lane.near - lead * ahead, lane.y]
    }

    // ほかの区間と重ならなければ足し、線の変わった所を返す
    fn add(&mut self, lane: Lane) -> Option<Extent> {
        let (start, ahead) = (self.course.start[0], self.course.ahead);
        let along = |lane: &Lane| (lane.near - start).abs();
        let clear = |other: &Lane| {
            let (left, right) = ordered(lane.near, lane.far);
            let (other_left, other_right) = ordered(other.near, other.far);
            right <= other_left || other_right <= left
        };
        let index = self
            .lanes
            .partition_point(|other| along(other) < along(&lane));
        let (nearer, farther) = self.lanes.split_at(index);
        let is_in_line = self.is_in_line
            && lane.near * ahead < lane.far * ahead
            && nearer
                .last()
                .is_none_or(|other| other.near * ahead <= lane.near * ahead)
            && farther
                .first()
                .is_none_or(|other| lane.near * ahead <= other.near * ahead);
        let beside = if is_in_line {
            &self.lanes[index.saturating_sub(1)..(index + 1).min(self.lanes.len())]
        } else {
            &self.lanes[..]
        };
        if !beside.iter().all(clear) {
            return None;
        }
        self.is_in_line = is_in_line;
        let before = index
            .checked_sub(1)
            .map_or(start, |previous| self.lanes[previous].far);
        let after = self
            .lanes
            .get(index)
            .map_or(self.course.end[0], |next| next.near);
        let ends = [before, after, lane.near, lane.far];

        let at = index * 2 + 1;
        let entry = self.lead_to(&lane, before);
        self.points.splice(at..at, [entry, [lane.far, lane.y]]);
        if let Some(next) = self.lanes.get(index) {
            self.points[at + 2] = self.lead_to(next, lane.far);
        }
        self.lanes.insert(index, lane);
        let around = &self.points[at - 1..(at + 4).min(self.points.len())];
        self.runs = self
            .runs
            .filter(|&toward| runs_toward(around, toward))
            .or_else(|| direction_of(&self.points));
        self.is_exact = (self.is_exact && are_exact(around)) || are_exact(&self.points);
        Some(Extent {
            across: [
                ends.into_iter().fold(f64::INFINITY, f64::min) - SLACK,
                ends.into_iter().fold(f64::NEG_INFINITY, f64::max) + SLACK,
            ],
            ..Extent::EVERYWHERE
        })
    }
}

pub(super) struct Headings<'a> {
    input: &'a EdgeInput<'a>,
    folds: &'a HashSet<u32>,
    pub(super) lookup: PlacedLookup<'a>,
    stacks: OnceCell<Stacks>,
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
        Self {
            input,
            folds,
            lookup: PlacedLookup::new(input),
            stacks: OnceCell::new(),
        }
    }

    fn stacks(&self) -> &Stacks {
        self.stacks
            .get_or_init(|| Stacks::new(self.input, self.folds))
    }

    /// 下を渡る見出しの列を、始点から終点への順に
    pub fn under(&self, course: &Course) -> Vec<UnderHeading> {
        if (course.end[0] - course.start[0]) * course.ahead <= 0.0 {
            return Vec::new();
        }
        let ranges = &self.lookup.ranges;
        let stacks = self.stacks();
        let (low, high) = ordered(course.start[0], course.end[0]);
        let between =
            |rect: &Rect| rect.x >= low - SIBLING_TOL && right(rect) <= high + SIBLING_TOL;
        // 相手にするのは、端のどちらも含まない範囲のうち、線の両端の間に自分のノードがあるもの
        let around_an_end = |stack: &Stack| {
            course
                .ranges
                .iter()
                .any(|&end| ranges.holds(stack.range, end))
        };
        let mut route = Route::new(course);
        // 調べ終えた範囲 (stacks の添字) と、その集合。1 回ごとに 1 つ増えるので、範囲の数で終わる
        let mut done: Vec<usize> = Vec::new();
        let mut closed: HashSet<usize> = HashSet::new();
        let mut order = StackOrder::new(stacks.list.len());
        // いまの線がかかる見出しのうち見つけたもの (hits) と、索引のまだ開いていない所 (unopened)。使うのはいちばん近い見出しだけなので、
        // 索引は始点に近い所から開き、見つけたものより遠い所しか残らなければ止める。
        // 区間を足したときは、線が変わった所 (changed) にかかりうるものだけを調べ直す
        let mut hits: Vec<Hit> = Vec::new();
        let mut unopened: BinaryHeap<Unopened> = BinaryHeap::new();
        let mut scope = Scope::new(course, &route.path(), Extent::EVERYWHERE, f64::NEG_INFINITY);
        let mut changed = Some(Extent::EVERYWHERE);
        loop {
            let path = route.path();
            // 1 つの見出しなら、相手にするものだけを、線の通り道から求めた距離で並べる
            let measured = |open: Unopened| {
                let Spot::Item(index) = open.spot else {
                    return Some(open);
                };
                let (stack, place, reach) = stacks.headings[index];
                let owner = &stacks.list[stack];
                let (id, rect) = owner.own[place];
                let is_candidate =
                    between(&rect) && !closed.contains(&stack) && !around_an_end(owner);
                is_candidate.then(|| Unopened {
                    least: open
                        .least
                        .max(self.least_distance(&path, id, &rect, &reach)),
                    ..open
                })
            };
            if let Some(changed) = changed.take() {
                let changed = if path.is_exact {
                    changed
                } else {
                    Extent::EVERYWHERE
                };
                let opened = unopened.iter().map(|open| open.near);
                let opened = opened.fold(f64::INFINITY, f64::min);
                scope = Scope::new(course, &path, changed, opened);
                hits.retain_mut(|hit| {
                    let (id, rect) = stacks.list[hit.stack].own[hit.place];
                    if !hit.reach.meets(&changed) {
                        return true;
                    }
                    let touched = self.touch(&path, id, &rect);
                    touched.is_some_and(|touched| {
                        hit.distance = (touched.at - course.start[0]).abs();
                        hit.text = touched.text;
                        true
                    })
                });
                let top = stacks.index.top();
                let top = top.and_then(|top| scope.open(&path, top));
                unopened.clear();
                unopened.extend(top.and_then(&measured));
            }
            // いちばん近い見出しと、それと同じ近さの見出しが決まる所まで開く
            let distances = hits.iter().map(|hit| hit.distance);
            let mut nearest = distances.min_by(f64::total_cmp);
            while let Some(open) = unopened.pop() {
                if nearest.is_some_and(|nearest| open.least.total_cmp(&nearest).is_gt()) {
                    unopened.push(open);
                    break;
                }
                let index = match open.spot {
                    Spot::Item(index) => index,
                    Spot::Bundle(level, at) => {
                        let inside = stacks.index.inside(level, at);
                        let inside = inside.filter_map(|spot| scope.open(&path, spot));
                        unopened.extend(inside.filter_map(&measured));
                        continue;
                    }
                };
                let (stack, place, reach) = stacks.headings[index];
                let (id, rect) = stacks.list[stack].own[place];
                let is_found = |hit: &Hit| hit.stack == stack && hit.place == place;
                if closed.contains(&stack) || hits.iter().any(is_found) {
                    continue;
                }
                if let Some(touched) = self.touch(&path, id, &rect) {
                    let distance = (touched.at - course.start[0]).abs();
                    let found = nearest.into_iter().chain([distance]);
                    nearest = found.min_by(f64::total_cmp);
                    hits.push(Hit {
                        distance,
                        stack,
                        place,
                        text: touched.text,
                        reach,
                    });
                }
            }
            let is_open = |stack: &Stack| {
                !around_an_end(stack) && stack.own.iter().any(|(_, rect)| between(rect))
            };
            let Some(hit) = stacks.first_of(&hits, &done, &mut order, is_open) else {
                let lanes = route.lanes.into_iter();
                return lanes.map(|lane| lane.heading).collect();
            };
            done.push(hit.stack);
            closed.insert(hit.stack);
            let (hit_stack, hit_place, text) = (hit.stack, hit.place, hit.text);
            hits.retain(|other| other.stack != hit_stack);
            if course.beside_texts && text {
                continue;
            }
            let stack = &stacks.list[hit_stack];
            let nodes: Vec<(u32, Rect)> = stack
                .own
                .iter()
                .filter(|(_, rect)| between(rect))
                .copied()
                .collect();
            let (_, rect) = stack.own[hit_place];
            changed = route.add(self.lane_under(course, stack, &nodes, &rect, [low, high]));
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
            let points = [[end[0], gate[1]], gate, far];
            let path = Path::new(&points);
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
        let ranges = &self.lookup.ranges;
        loop {
            let held = ids_of(&row);
            let base = self.lane_base(&row, &held, [left, end]);
            let band = Extent {
                across: [left, end],
                down: [base.y + SIBLING_TOL, base.y + LANE_ROOM],
            };
            let blocking: Vec<u32> = self
                .lookup
                .nodes_near(&band)
                .filter(|(id, rect)| {
                    rect.x < end
                        && right(rect) > left
                        && rect.y < base.y + LANE_ROOM
                        && bottom(rect) > base.y + SIBLING_TOL
                        && ranges.holds(range, ranges.tree.innermost_of(*id))
                        && !held.contains(id)
                })
                .map(|(id, _)| id)
                .collect();
            if blocking.is_empty() {
                return row;
            }
            for id in blocking {
                let members = blocking_with(&self.lookup, id, range);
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
        let fits = |[(_, left), (_, right_end)]: &[(u32, Rect); 2]| {
            left.x >= low - SIBLING_TOL && right(right_end) <= high + SIBLING_TOL
        };
        let [left, right_end] = stack.ends.filter(fits).unwrap_or_else(|| ends_of(&row));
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
        let held = ids_of(row);
        let LaneBase {
            underline,
            y: base,
            above_children,
        } = self.lane_base(row, &held, span);
        // これより下の辺とは、真ん中を取っても SIBLING_CLEARANCE 以上離れる
        let near = Extent {
            across: span,
            down: [base, base + SIBLING_CLEARANCE * 2.0 + 1.0],
        };
        let parent_in_row = |id: &u32| {
            let parent = self.input.graph.layout_parent.get(id);
            parent.is_some_and(|parent| held.contains(parent))
        };
        let others = self
            .lookup
            .nodes_near(&near)
            .filter(|(id, rect)| crosses(rect) && !held.contains(id) && !parent_in_row(id))
            .map(|(_, rect)| rect.y);
        let outlines = self
            .lookup
            .outlines_near(&near)
            .filter(crosses)
            .flat_map(|outline| {
                let label = (base > underline).then_some(outline.y - LABEL_HEIGHT);
                [Some(bottom(&outline)), label]
            })
            .flatten();
        let room = others
            .chain(outlines)
            .filter(|edge| *edge > base)
            .map(|edge| (edge - base) / 2.0)
            .fold(SIBLING_CLEARANCE, f64::min);
        base + above_children.map_or(room, |half| room.max(half))
    }

    // 列の下の通り道を測り始める高さ。held は列のノード
    fn lane_base(
        &self,
        row: &[(u32, Rect)],
        held: &HashSet<u32>,
        [left, end]: [f64; 2],
    ) -> LaneBase {
        let lowest = |reach: &dyn Fn(u32) -> f64| {
            row.iter()
                .map(|(id, rect)| bottom(rect) + reach(*id))
                .fold(f64::NEG_INFINITY, f64::max)
        };
        let underline = lowest(&|_| 0.0);
        let above_children = row
            .iter()
            .filter_map(|(id, _)| self.input.children_of.get(id))
            .flatten()
            .filter(|id| !held.contains(id))
            .filter_map(|id| Some(self.input.nodes.get(id)?.rect))
            .filter(|rect| rect.x < end && right(rect) > left)
            .map(|rect| (rect.y - underline) / 2.0)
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
        }
    }

    // 線がノードの文字、下線、開閉の丸のどれかに最初に重なる所
    fn touch(&self, path: &Path, id: u32, rect: &Rect) -> Option<Touch> {
        touch_of(path, rect, self.fold_of(id, rect))
    }

    fn fold_of(&self, id: u32, rect: &Rect) -> Option<([f64; 2], [f64; 2])> {
        let direction = self.input.ranges.direction_of(id);
        self.folds.contains(&id).then(|| fold_area(rect, direction))
    }

    // 線がノードにかかるなら、線の始点からそこまでの横の距離の下限。reach はノードの、線がかかりうる所
    fn least_distance(&self, path: &Path, id: u32, rect: &Rect, reach: &Extent) -> f64 {
        let fold = self.fold_of(id, rect).map(|(across, _)| across);
        let parts = [Some(text_across(rect)), fold];
        path_entry(path, reach, parts.into_iter().flatten()).unwrap_or(f64::NEG_INFINITY)
    }
}

impl Stacks {
    fn new(input: &EdgeInput, folds: &HashSet<u32>) -> Self {
        let ranges = input.ranges;
        let mut list: Vec<Stack> = Vec::new();
        // 範囲ごとの、list の添字 (上から下の範囲だけ)
        let stack_of: Vec<Option<usize>> = ranges
            .ranges
            .iter()
            .enumerate()
            .map(|(range, found)| {
                (found.direction == Direction::Tb).then(|| {
                    list.push(Stack {
                        range,
                        own: Vec::new(),
                        ends: None,
                    });
                    list.len() - 1
                })
            })
            .collect();
        for (&id, node) in input.nodes {
            let innermost = ranges.innermost_of(id);
            if let Some(stack) = stack_of[innermost] {
                list[stack].own.push((id, node.rect));
            }
            for stack in ranges.around(innermost).filter_map(|range| stack_of[range]) {
                let ends = &mut list[stack].ends;
                *ends = Some(widened(*ends, (id, node.rect)));
            }
        }
        // 文字と下線にかかる所と、開閉の丸
        let reach = |(id, rect): &(u32, Rect)| {
            let body = Extent::of(rect).union(&Extent::of(&Rect {
                y: bottom(rect),
                height: UNDERLINE_REACH,
                ..*rect
            }));
            if !folds.contains(id) {
                return body.or_everywhere();
            }
            let (across, down) = fold_area(rect, Direction::Tb);
            body.union(&Extent { across, down }).or_everywhere()
        };
        let headings: Vec<(usize, usize, Extent)> = list
            .iter()
            .enumerate()
            .flat_map(|(stack, found)| {
                let places = found.own.iter().enumerate();
                places.map(move |(place, node)| (stack, place, reach(node)))
            })
            .collect();
        let index = RectIndex::new(headings.iter().map(|&(_, _, reach)| reach));
        Stacks {
            list,
            headings,
            index,
        }
    }

    // 線の始点にいちばん近い見出し。同じ近さなら、相手にする範囲の並び (order) で先のもの
    fn first_of<'h>(
        &self,
        hits: &'h [Hit],
        done: &[usize],
        order: &mut StackOrder,
        is_open: impl Fn(&Stack) -> bool,
    ) -> Option<&'h Hit> {
        let first = hits.iter().min_by(|a, b| {
            let order = a.distance.total_cmp(&b.distance);
            order.then((a.stack, a.place).cmp(&(b.stack, b.place)))
        })?;
        let tied = hits
            .iter()
            .filter(|hit| hit.distance.total_cmp(&first.distance).is_eq());
        if done.is_empty() || tied.clone().all(|hit| hit.stack == first.stack) {
            return Some(first);
        }
        order.close(done, |stack| is_open(&self.list[stack]));
        tied.min_by_key(|hit| (order.place(hit.stack), hit.place))
    }
}

// 1 本の線が相手にする範囲の並び。範囲の順から始まり、範囲を 1 つ調べ終えるたびに、末尾の範囲がその場所へ移る。
// 場所は、そこに初めにいた範囲の番号で表す。どの範囲が並びにいるかは、末尾を探すときに見た所だけを確かめる
struct StackOrder {
    // 調べ終えた範囲のうち、並びから外したものの数
    closed: usize,
    // 並びの末尾は、この番号より前の場所にいる
    tail: usize,
    // 初めの場所から移った範囲 → 場所と、その逆
    place_of: HashMap<usize, usize>,
    moved_to: HashMap<usize, usize>,
}

impl StackOrder {
    fn new(stacks: usize) -> Self {
        StackOrder {
            closed: 0,
            tail: stacks,
            place_of: HashMap::new(),
            moved_to: HashMap::new(),
        }
    }

    fn place(&self, stack: usize) -> usize {
        self.place_of.get(&stack).copied().unwrap_or(stack)
    }

    // done のうち、まだ外していないものを外す。done は前に渡したものの後ろに続くこと
    fn close(&mut self, done: &[usize], is_open: impl Fn(usize) -> bool) {
        for &stack in &done[self.closed..] {
            let place = self.place(stack);
            let last = (0..self.tail)
                .rev()
                .find(|at| self.moved_to.contains_key(at) || is_open(*at));
            let Some(last) = last else {
                break;
            };
            self.tail = last;
            if last != place {
                let moved = self.moved_to.remove(&last).unwrap_or(last);
                self.place_of.insert(moved, place);
                self.moved_to.insert(place, moved);
            }
        }
        self.closed = done.len();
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
    touch_of(&Path::new(&[from, to]), rect, fold).is_some()
}

// 文字と下線の、線が重なるとみなす横の範囲
fn text_across(rect: &Rect) -> [f64; 2] {
    [rect.x + INSET, right(rect) - INSET]
}

fn touch_of(path: &Path, rect: &Rect, fold: Option<([f64; 2], [f64; 2])>) -> Option<Touch> {
    let across = text_across(rect);
    let below = bottom(rect);
    let text = first_inside(path, across, [rect.y + INSET, below - INSET]);
    let line = first_inside(path, across, [below - INSET, below + UNDERLINE_REACH]);
    let circle = fold.and_then(|(across, down)| first_inside(path, across, down));
    let from = path.points[0][0];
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
}

struct Touch {
    at: f64,
    text: bool,
}

fn ordered(a: f64, b: f64) -> (f64, f64) {
    if a <= b { (a, b) } else { (b, a) }
}

fn ids_of(row: &[(u32, Rect)]) -> HashSet<u32> {
    row.iter().map(|&(id, _)| id).collect()
}

// 左の端がいちばん左のノードと、右の端がいちばん右のノード
fn ends_of(nodes: &[(u32, Rect)]) -> [(u32, Rect); 2] {
    nodes.iter().fold([nodes[0], nodes[0]], |ends, &node| {
        widened(Some(ends), node)
    })
}

// ends_of に、ノードを 1 つ足したもの。同じ端なら先のノードのまま
fn widened(ends: Option<[(u32, Rect); 2]>, node: (u32, Rect)) -> [(u32, Rect); 2] {
    let [left, right_end] = ends.unwrap_or([node, node]);
    [
        if node.1.x < left.1.x { node } else { left },
        if right(&node.1) > right(&right_end.1) {
            node
        } else {
            right_end
        },
    ]
}

// 線の折れ点の並び。隣どうしは、同じ高さなら直線、違えば左から右の曲線でつなぐ
struct Path<'p> {
    points: &'p [[f64; 2]],
    // 折れ点が横に 1 方向へ並ぶときの向き (1 は右へ、-1 は左へ)。戻る所があれば None
    runs: Option<f64>,
    // 索引で絞っても外さないと言える大きさの座標だけか
    is_exact: bool,
}

// 折れ点がこの数までなら、区間を絞らずに全部を調べる
const FEW_POINTS: usize = 6;

fn runs_toward(points: &[[f64; 2]], toward: f64) -> bool {
    let mut pairs = points.windows(2);
    pairs.all(|pair| pair[0][0] * toward <= pair[1][0] * toward)
}

fn direction_of(points: &[[f64; 2]]) -> Option<f64> {
    [1.0, -1.0]
        .into_iter()
        .find(|&toward| runs_toward(points, toward))
}

fn are_exact(points: &[[f64; 2]]) -> bool {
    points
        .iter()
        .flatten()
        .all(|edge| edge.abs() < LARGEST_EXACT)
}

impl<'p> Path<'p> {
    fn new(points: &'p [[f64; 2]]) -> Self {
        Path {
            points,
            runs: direction_of(points),
            is_exact: are_exact(points),
        }
    }

    // 横の範囲 across にかかる区間をどれも含む、続いた折れ点。ほかの区間が入ることもある
    fn over(&self, across: [f64; 2]) -> &'p [[f64; 2]] {
        let is_long = self.points.len() > FEW_POINTS;
        let (Some(toward), true) = (self.runs, is_long && across[0] <= across[1]) else {
            return self.points;
        };
        let (near, far) = ordered(across[0] * toward, across[1] * toward);
        let first = self.points.partition_point(|at| at[0] * toward < near);
        let last = self.points.partition_point(|at| at[0] * toward <= far);
        let end = (last + 1).min(self.points.len());
        &self.points[first.saturating_sub(1).min(end)..end]
    }
}

// 左から右の曲線 (制御点の x は両端の真ん中) の、x での高さ。x と y はどちらも曲線の上で単調
fn curve_y([from, to]: [[f64; 2]; 2], x: f64) -> f64 {
    if from[1] == to[1] || from[0] == to[0] {
        return to[1];
    }
    let (low, high) = finest_place([from, to], x);
    curve_height([from, to], (low + high) / 2.0)
}

// 曲線の、媒介変数 t での横の位置 (始点が 0、終点が 1)
fn curve_ratio(t: f64) -> f64 {
    1.5 * t * (1.0 - t) + t * t * t
}

// 二分で狭めきる回数と、そのときの幅の逆数
const FINEST: usize = 40;
const FINEST_PLACES: f64 = (1_u64 << FINEST) as f64;

// curve_place を FINEST 回まで狭めた幅。横の位置は媒介変数の狭義の増加関数で、幅 1 つぶんの増え方が計算の丸めより
// ずっと大きいので、両端で x を挟む幅は 1 つしかない。接線で近づけてから両端を確かめる
fn finest_place(ends: [[f64; 2]; 2], x: f64) -> (f64, f64) {
    let [from, to] = ends;
    let ratio = (x - from[0]) / (to[0] - from[0]);
    if ratio > 0.0 && ratio < 1.0 {
        let mut t = ratio;
        for _ in 0..4 {
            t -= (curve_ratio(t) - ratio) / (1.5 - 3.0 * t * (1.0 - t));
        }
        let guess = (t * FINEST_PLACES).floor();
        for place in [guess, guess - 1.0, guess + 1.0] {
            let (low, high) = (place / FINEST_PLACES, (place + 1.0) / FINEST_PLACES);
            let holds_low = low == 0.0 || (low > 0.0 && curve_ratio(low) < ratio);
            let holds_high = high == 1.0 || (high < 1.0 && curve_ratio(high) >= ratio);
            if holds_low && holds_high {
                return (low, high);
            }
        }
    }
    curve_place(ends, x, FINEST)
}

// 曲線が x を通る所の媒介変数を挟む幅。steps 回だけ半分に狭める
fn curve_place([from, to]: [[f64; 2]; 2], x: f64, steps: usize) -> (f64, f64) {
    let ratio = (x - from[0]) / (to[0] - from[0]);
    let (mut low, mut high) = (0.0_f64, 1.0_f64);
    for _ in 0..steps {
        let t = (low + high) / 2.0;
        if curve_ratio(t) < ratio {
            low = t;
        } else {
            high = t;
        }
    }
    (low, high)
}

// 曲線の、媒介変数 t での高さ
fn curve_height([from, to]: [[f64; 2]; 2], t: f64) -> f64 {
    from[1] + (to[1] - from[1]) * t * t * (3.0 - 2.0 * t)
}

// 線の計算の丸めより十分に大きい余裕
const SLACK: f64 = 1.0;

// 線のどこかが、余裕を足した範囲にかかりうるか。かからない範囲を真にすることはあるが、かかる範囲を偽にはしない。
// 曲線は横にも縦にも単調なので、範囲の左右の端での高さの間だけを通る。その高さは粗い幅で見る
fn path_meets(path: &Path, extent: &Extent) -> bool {
    let across = [extent.across[0] - SLACK, extent.across[1] + SLACK];
    path.over(across)
        .windows(2)
        .any(|pair| place_over([pair[0], pair[1]], across, extent.down).is_some())
}

// 1 つの区間が、横の範囲 across と、余裕を足した縦の範囲 down にかかりうるなら、区間と across の重なり
fn place_over(segment: [[f64; 2]; 2], across: [f64; 2], down: [f64; 2]) -> Option<[f64; 2]> {
    let (left, end) = ordered(segment[0][0], segment[1][0]);
    let (left, end) = (left.max(across[0]), end.min(across[1]));
    let apart = |(top, base): (f64, f64)| base < down[0] - SLACK || top > down[1] + SLACK;
    if left > end || apart(ordered(segment[0][1], segment[1][1])) {
        return None;
    }
    if segment[0][0] != segment[1][0] {
        let (a, b) = (curve_place(segment, left, 6), curve_place(segment, end, 6));
        let (first, last) = (a.0.min(b.0), a.1.max(b.1));
        if apart(ordered(
            curve_height(segment, first),
            curve_height(segment, last),
        )) {
            return None;
        }
    }
    Some([left, end])
}

// 曲線が高さ y に届く所の媒介変数の下限
fn height_place([from, to]: [[f64; 2]; 2], y: f64) -> f64 {
    let ratio = (y - from[1]) / (to[1] - from[1]);
    let (mut low, mut high) = (0.0_f64, 1.0_f64);
    for _ in 0..10 {
        let t = (low + high) / 2.0;
        if t * t * (3.0 - 2.0 * t) < ratio {
            low = t;
        } else {
            high = t;
        }
    }
    low
}

// 横の距離の下限を比べるときの、計算の丸めのぶん
const ROUNDING: f64 = 1e-3;

// 線が extent の中の範囲 (横は parts のどれか) へ最初に入る所 (first_inside) の、線の始点からの横の距離の下限。
// 入る所は、線が extent に入る所より手前にはないが、点に分けた曲線のどの点も範囲に入らないときは、区間と範囲の重なりの
// 真ん中になる。どちらよりも遠くは答えない。決められなければ None
fn path_entry(path: &Path, extent: &Extent, parts: impl Iterator<Item = [f64; 2]>) -> Option<f64> {
    let across = [extent.across[0] - SLACK, extent.across[1] + SLACK];
    let is_finite = extent
        .across
        .iter()
        .chain(&extent.down)
        .all(|edge| edge.is_finite());
    // 戻る所のある線では、先にかかる所が始点に近いとは限らない
    if !is_finite || !path.is_exact || path.runs.is_none() {
        return None;
    }
    let (segment, left, end) = path.over(across).windows(2).find_map(|pair| {
        let segment = [pair[0], pair[1]];
        place_over(segment, across, extent.down).map(|[left, end]| (segment, left, end))
    })?;
    let [from, to] = segment;
    let mut place = curve_place(segment, left, 6)
        .0
        .min(curve_place(segment, end, 6).0);
    if from[1] != to[1] {
        let near = if from[1] < to[1] {
            extent.down[0] - SLACK
        } else {
            extent.down[1] + SLACK
        };
        place = place.max(height_place(segment, near));
    }
    let entry = if from[0] == to[0] {
        from[0]
    } else {
        from[0] + (to[0] - from[0]) * curve_ratio(place)
    };
    let (low, high) = ordered(from[0], to[0]);
    let middles = parts
        .map(|part| [low.max(part[0]), high.min(part[1])])
        .filter(|[left, end]| left < end)
        .map(|[left, end]| (left + end) / 2.0);
    let start = path.points[0][0];
    middles
        .chain([entry])
        .map(|at| (at - start).abs() - ROUNDING)
        .reduce(f64::min)
}

// 線が、横の範囲 across と縦の範囲 down の中へ最初に入る x
fn first_inside(path: &Path, across: [f64; 2], down: [f64; 2]) -> Option<f64> {
    path.over(across).windows(2).find_map(|pair| {
        let segment = [pair[0], pair[1]];
        let (left, end) = ordered(segment[0][0], segment[1][0]);
        let (left, end) = (left.max(across[0]), end.min(across[1]));
        if left >= end {
            return None;
        }
        let heights = [curve_y(segment, left), curve_y(segment, end)];
        let (top, base) = ordered(heights[0], heights[1]);
        if base <= down[0] || top >= down[1] {
            return None;
        }
        let (from, to, falls) = if segment[1][0] >= segment[0][0] {
            (left, end, heights[0] <= heights[1])
        } else {
            (end, left, heights[1] <= heights[0])
        };
        let sample = |step: usize| from + (to - from) * step as f64 / SAMPLES as f64;
        // 高さは 1 方向に変わるので、範囲より手前の点は二分で飛ばし、通り過ぎたら終える。
        // 計算の丸めで前後しうる近さの点は、手前にも先にも数えずに確かめる
        let rounding = (segment[0][1].abs() + segment[1][1].abs()) * 1e-9;
        let above = |y: f64| y < down[0] - rounding;
        let below = |y: f64| y > down[1] + rounding;
        let is_before = |y: f64| if falls { above(y) } else { below(y) };
        let is_past = |y: f64| if falls { below(y) } else { above(y) };
        let (mut first, mut end_of_before) = (0, SAMPLES + 1);
        while first < end_of_before {
            let step = (first + end_of_before) / 2;
            if is_before(curve_y(segment, sample(step))) {
                first = step + 1;
            } else {
                end_of_before = step;
            }
        }
        (first..=SAMPLES)
            .map(|step| (sample(step), curve_y(segment, sample(step))))
            .take_while(|&(_, y)| !is_past(y))
            .find(|(_, y)| (down[0]..=down[1]).contains(y))
            .map(|(x, _)| x)
            .or(Some((left + end) / 2.0))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Random(u64);

    impl Random {
        fn below(&mut self, limit: u32) -> f64 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            f64::from(((self.0 >> 33) as u32) % limit)
        }
    }

    #[test]
    fn headings_finest_place_is_the_same_as_halving() {
        let mut random = Random(7);
        for round in 0..200_000 {
            let from = [random.below(3000) / 7.0, 0.0];
            let to = [from[0] + random.below(60_000) / 13.0 - 1500.0, 1.0];
            let x = match round % 8 {
                0 => from[0],
                1 => to[0],
                2 => from[0] + (to[0] - from[0]) * random.below(4097) / 4096.0,
                3 => to[0] + random.below(100) - 50.0,
                4 => from[0] + (to[0] - from[0]) * 1e-13 * random.below(100),
                5 => to[0] - (to[0] - from[0]) * 1e-13 * random.below(100),
                _ => from[0] + (to[0] - from[0]) * random.below(1_000_000) / 999_983.0,
            };
            for ends in [[from, to], [to, from], [from, from]] {
                let expected = curve_place(ends, x, FINEST);
                assert_eq!(finest_place(ends, x), expected, "{ends:?} {x}");
            }
        }
        for x in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -1.0, 2.0] {
            let ends = [[0.0, 0.0], [1.0, 1.0]];
            assert_eq!(finest_place(ends, x), curve_place(ends, x, FINEST));
        }
    }

    // 線が範囲へ最初に入る所を、区間ごとに点を端から全部調べて求める。答えの基準にする
    fn first_inside_by_every_sample(
        points: &[[f64; 2]],
        across: [f64; 2],
        down: [f64; 2],
    ) -> Option<f64> {
        points.windows(2).find_map(|pair| {
            let segment = [pair[0], pair[1]];
            let (left, end) = ordered(segment[0][0], segment[1][0]);
            let (left, end) = (left.max(across[0]), end.min(across[1]));
            let height = |x: f64| curve_y(segment, x);
            let (top, base) = ordered(height(left), height(end));
            if left >= end || base <= down[0] || top >= down[1] {
                return None;
            }
            let (from, to) = if segment[1][0] >= segment[0][0] {
                (left, end)
            } else {
                (end, left)
            };
            (0..=SAMPLES)
                .map(|step| from + (to - from) * step as f64 / SAMPLES as f64)
                .find(|&x| (down[0]..=down[1]).contains(&height(x)))
                .or(Some((left + end) / 2.0))
        })
    }

    // 並びを作って末尾を移していく元の決め方と、残った範囲の前後が同じになる
    #[test]
    fn headings_stack_order_is_the_same_as_swapping_the_last_one() {
        let mut random = Random(20_261_227);
        for _ in 0..5_000 {
            let total = 1 + random.below(12) as usize;
            let opened: Vec<bool> = (0..total).map(|_| random.below(4) > 0.0).collect();
            let mut open: Vec<usize> = (0..total).filter(|&stack| opened[stack]).collect();
            let mut order = StackOrder::new(total);
            let mut done: Vec<usize> = Vec::new();
            while !open.is_empty() {
                let at = random.below(open.len() as u32) as usize;
                done.push(open.swap_remove(at));
                // 何回分かをまとめて外すこともある
                if random.below(3) > 0.0 {
                    order.close(&done, |stack| opened[stack]);
                    let places: Vec<usize> = open.iter().map(|&stack| order.place(stack)).collect();
                    assert!(
                        places.is_sorted_by(|a, b| a < b),
                        "{opened:?} {done:?} {open:?} {places:?}"
                    );
                }
            }
        }
    }

    // 区間を足すたびに前後だけを直した通り道を、全部の区間から作り直したものと比べる。重なるかどうかも、全部の区間と比べた答えと同じになる。
    // 右へ進む線と左へ進む線、始点の手前や幅のない区間、数でない区間、桁の大きい区間を混ぜる。
    // 始点がとても遠い線も混ぜる (始点からの距離が、違う区間で同じ値に丸まる)
    #[test]
    fn headings_route_is_the_same_as_rebuilding_it() {
        let mut random = Random(20_261_228);
        let (mut added, mut refused, mut odd) = (0, 0, 0);
        for round in 0..4_000 {
            let ahead = if round % 2 == 0 { 1.0 } else { -1.0 };
            let far_away = match round % 7 {
                0 => [1e17, 3e18, 1e20][round / 7 % 3],
                _ => 0.0,
            };
            let course = Course {
                start: [10.0 - ahead * far_away, 0.0],
                end: [10.0 + ahead * 600.0, random.below(9) * 5.0],
                ranges: [0, 0],
                ahead,
                beside_texts: false,
            };
            let mut route = Route::new(&course);
            let mut lanes: Vec<[f64; 3]> = Vec::new();
            for _ in 0..20 {
                let near = 10.0 + ahead * (random.below(120) * 5.0 - 5.0);
                let far = near + ahead * random.below(12) * 5.0;
                let mut lane = [near, far, random.below(9) * 5.0];
                if round % 5 == 0 {
                    match random.below(40) as u32 {
                        0 => lane[0] = f64::NAN,
                        1 => lane[2] = 3e9,
                        2 => lane.swap(0, 1),
                        _ => {}
                    }
                }
                let clear = |other: &[f64; 3]| {
                    let (left, right) = ordered(lane[0], lane[1]);
                    let (other_left, other_right) = ordered(other[0], other[1]);
                    right <= other_left || other_right <= left
                };
                let is_clear = lanes.iter().all(clear);
                let changed = route.add(Lane {
                    near: lane[0],
                    far: lane[1],
                    y: lane[2],
                    heading: UnderHeading {
                        row: Vec::new(),
                        across: Vec::new(),
                    },
                });
                assert_eq!(changed.is_some(), is_clear, "{lanes:?} に {lane:?}");
                if is_clear {
                    let along = |lane: &[f64; 3]| (lane[0] - course.start[0]).abs();
                    let index = lanes.partition_point(|other| along(other) < along(&lane));
                    lanes.insert(index, lane);
                    added += 1;
                } else {
                    refused += 1;
                }
                let mut points = vec![course.start];
                let mut at = course.start[0];
                for [near, far, y] in &lanes {
                    let lead = ((near - at) * ahead / 2.0).clamp(0.0, LEAD);
                    points.extend([[near - lead * ahead, *y], [*far, *y]]);
                    at = *far;
                }
                points.push(course.end);
                let (path, expected) = (route.path(), Path::new(&points));
                // 数でない値どうしも同じとみなす
                assert_eq!(format!("{:?}", path.points), format!("{points:?}"));
                assert_eq!(path.runs, expected.runs, "{points:?}");
                assert_eq!(path.is_exact, expected.is_exact, "{points:?}");
                odd += usize::from(!route.is_in_line);
            }
        }
        assert!(
            added > 20_000 && refused > 10_000 && odd > 3_000,
            "{added} と {refused} と {odd}"
        );
    }

    // 絞った区間だけを調べた答えを、全部の区間を調べた答えと比べる。右へ進む線、左へ進む線、途中で戻る線、
    // 幅のない範囲と左右が逆の範囲、数でない端を混ぜる
    #[test]
    fn headings_narrowing_a_path_keeps_the_first_touch() {
        let mut random = Random(20_261_227);
        let (mut narrowed, mut inside, mut bounded) = (0, 0, 0);
        for round in 0..20_000 {
            let count = 7 + random.below(12) as usize;
            let toward = if round % 2 == 0 { 1.0 } else { -1.0 };
            let mut x = random.below(20);
            let mut points: Vec<[f64; 2]> = Vec::new();
            for _ in 0..count {
                points.push([x, random.below(6) * 5.0]);
                let back = round % 10 == 0 && random.below(6) == 0.0;
                x += random.below(9) * if back { -toward } else { toward };
            }
            let left = points[0][0] + toward * random.below(60) - 5.0;
            let across = match random.below(30) as u32 {
                0 => [f64::NAN, left],
                1 => [left, left],
                2 => [left, left - 3.0],
                _ => [left, left + random.below(12)],
            };
            let top = random.below(30);
            let down = [top, top + random.below(8)];
            let path = Path::new(&points);
            let whole = Path {
                runs: None,
                ..Path::new(&points)
            };
            let found = first_inside(&whole, across, down);
            assert_eq!(found, first_inside_by_every_sample(&points, across, down));
            assert_eq!(
                first_inside(&path, across, down),
                found,
                "{points:?} {across:?} {down:?}"
            );
            let extent = Extent { across, down };
            assert_eq!(path_meets(&path, &extent), path_meets(&whole, &extent));
            assert!(
                found.is_none() || path_meets(&path, &extent),
                "{points:?} {across:?} {down:?}"
            );
            let entry = path_entry(&path, &extent, [across].into_iter());
            if let (Some(at), Some(entry)) = (found, entry) {
                let distance = (at - points[0][0]).abs();
                assert!(
                    entry <= distance,
                    "{points:?} {across:?} {down:?} {entry} {distance}"
                );
                bounded += usize::from(entry > distance - 3.0);
            }
            narrowed += usize::from(path.over(across).len() < points.len());
            inside += usize::from(found.is_some());
        }
        assert!(
            narrowed > 10_000 && inside > 2_000 && bounded > 1_000,
            "{narrowed} と {inside} と {bounded}"
        );
    }
}
