// 曲がる所をたどって、値のいちばん小さい道を探す。
// 曲がれる点 (Corner) と、そこから伸びる線 (Ray) を、見込みの値の小さい順に 1 歩ずつ進める。
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::collections::hash_map::Entry;

use super::ahead::Ahead;
use super::{Budget, Course};
use crate::layout::routing::numbers::{
    BACK_HASTE, LINE_STATES, LOOKS_PER_STATE, TOLERANCE, TOTAL_STATES,
};
use crate::layout::routing::quick_map::QuickMap;
use crate::layout::routing::space::{Axis, Beside, Lane, Run, Space};
use crate::layout::routing::taken::key_of;
use crate::layout::routing::weigh::{Heading, Weigher};

// 線 1 本の探し方
struct Pace {
    // 調べた状態の数がこれを超えたら、残りの見積もりにこの重みを掛け、行き先に近い所から先に調べる。
    // 見つかる道の値は、いちばん小さい値の、この重みの倍まで
    hurries: [(usize, f64); 4],
    // 通れる道がもうあるときに、もっと良い道を探してよい状態の数
    polish: usize,
}

const CALM: Pace = Pace {
    hurries: [(1_500, 1.25), (3_000, 1.5), (4_500, 2.0), (6_000, 3.0)],
    polish: 3_000,
};
// 図の全体で BUSY_STATES だけ調べたら、あとの線はこの探し方にする。線の多い大きな図でだけ、少し遠回りでも早く決める。
// もっと良い道は、あるなら初めの 300 ほどで見つかる
const BUSY: Pace = Pace {
    hurries: [(0, 1.1), (200, 1.25), (800, 1.5), (2_400, 2.0)],
    polish: 500,
};
const BUSY_STATES: usize = 10_000;
// 図の全体で SWAMPED_STATES だけ調べたら、あとの線は、さらに早く決める。線が何百本もあって互いに交差する図でだけ
const SWAMPED: Pace = Pace {
    hurries: [(0, 1.5), (100, 2.0), (400, 4.0), (1_200, 8.0)],
    polish: 100,
};
const SWAMPED_STATES: usize = 300_000;
// 上限まで探しても着けなかった線は、遠回りになってもよいので、行き先へ近づくほうばかりを見て、もう 1 度だけ探す
const GREEDY: Pace = Pace {
    hurries: [(0, 4.0), (500, 8.0), (1_500, 16.0), (2_500, 32.0)],
    polish: 0,
};
// 図の全体で EASY_STATES だけ調べたら、あとの線は、通れる道がまだなくても EASY_LINE_STATES までにする。
// 着けない線の多い図で、時間が線の数に比例して延びないように
const EASY_STATES: usize = 100_000;
const EASY_LINE_STATES: usize = 3_000;

// 伸びる線から横を見る限り。離れた所に別の図があっても、見る所と選ぶ道が変わらないように
const SIGHT: f64 = 2_000.0;
// 枠の辺のそばで曲がれる所を、始めに探す長さ。なければ 4 倍ずつ先へ延ばす。辺がたくさん並ぶ図で、遠くの辺まで毎回見ないように
const FRAME_SIGHT: f64 = 128.0;

pub(super) struct OverBudget;

// 曲がれる点 1 つ。heading の向きに進んで着いた
struct Corner {
    at: [f64; 2],
    heading: Heading,
    // 1 つ前の点。出口なら None
    before: Option<u32>,
    value: f64,
    bends: u32,
    is_goal: bool,
}

// 曲がる点から伸びる線。両側に見える物が替わる所まで、1 歩ずつ進めて、次に曲がれる所を拾う
struct Ray {
    corner: u32,
    bends: u32,
    heading: Heading,
    // 線の先の端から、曲がる点のほうへ戻りながら拾うか。行き先に近い所から先に見るため
    is_returning: bool,
    // 出口からの線で、まだ曲がれない所にいるか
    is_exit: bool,
    lane: Lane,
    // 進む軸の座標の、いま見ている所と、始まり
    at: f64,
    start: f64,
    // at までの混み具合を除く値と、通ってきた所でいちばん大きい混み具合
    value: f64,
    crowd: f64,
    // この線のどこかで曲がる道の、値の下限
    least: f64,
    // まだ 1 歩も進めていなければ None
    beside: Option<Beside>,
}

// 待っている物の番号。いちばん下の桁が 1 なら伸びる線
type Open = u32;

// 取り出す順: 見込みの値、残りの見積もり、曲がりの数、x、y、入れた順
type Order = (i64, i64, u32, i64, i64, u32, Open);

// 残りの見積もりに掛ける重みを、more だけ増やした順に直す
fn hurried((total, rest, bends, x, y, index, open): Order, more: f64) -> Order {
    let more = (rest as f64 * more).round() as i64;
    // 桁の大きすぎる座標では、重みを掛けた値があふれる
    (total.saturating_add(more), rest, bends, x, y, index, open)
}

// 点と、着いたときに進んでいた向き
type Place = (i64, i64, u8);

fn place_of(at: [f64; 2], heading: Heading) -> Place {
    let side = u8::from(heading.sign > 0.0);
    (key_of(at[0]), key_of(at[1]), heading.axis as u8 * 2 + side)
}

/// 道をたどるときの入れ物。空にして使い回す
#[derive(Default)]
pub(super) struct Scratch {
    corners: Vec<Corner>,
    rays: Vec<Ray>,
    open: BinaryHeap<Reverse<Order>>,
    // 点と向きごとの、着いたときのいちばん小さい値
    least: QuickMap<Place, i64>,
}

impl Scratch {
    fn clear(&mut self) {
        self.corners.clear();
        self.rays.clear();
        self.open.clear();
        self.least.clear();
    }
}

pub(super) struct Walk<'a> {
    space: &'a Space,
    course: &'a Course,
    weigher: Weigher<'a>,
    ahead: Ahead<'a>,
    budget: &'a mut Budget,
    // これより値の小さい道だけを探す
    bound: Option<i64>,
    // 出口の先で、曲がれるようになる所。出る向きの軸の座標
    first: f64,
    // 軸ごとの、見える物が替わらなくても曲がれる所
    stops: [[f64; 3]; 2],
    // 残りの見積もりに掛ける重み
    hurry: f64,
    is_greedy: bool,
    pushed: u32,
    // いちばん先に取り出すかもしれない 1 つ。入れてすぐ取り出すことが多いので、並びに入れずに持つ
    held: Option<Order>,
}

impl<'a> Walk<'a> {
    pub fn new(
        space: &'a Space,
        course: &'a Course,
        weigher: Weigher<'a>,
        bound: Option<f64>,
        budget: &'a mut Budget,
    ) -> Self {
        let Course {
            from,
            to,
            start,
            end,
            exit_run,
            entry_runs,
            ..
        } = *course;
        let first = start.axis.get(from) + start.sign * exit_run;
        let stops = [Axis::X, Axis::Y].map(|axis| {
            let first = if axis == start.axis {
                first
            } else {
                axis.get(from)
            };
            let [wanted, least] = if axis == end.axis {
                entry_runs.map(|run| axis.get(to) - end.sign * run)
            } else {
                [axis.get(to); 2]
            };
            [first, wanted, least]
        });
        budget.scratch.clear();
        Walk {
            space,
            course,
            weigher,
            ahead: Ahead::new(space, course),
            budget,
            bound: bound.map(key_of),
            first,
            stops,
            // 4 方向へ進める線は見る所が多いので、始めから行き先に近い所を先に見る
            hurry: if course.can_go_back { BACK_HASTE } else { 1.0 },
            is_greedy: false,
            pushed: 0,
            held: None,
        }
    }

    /// 良い道でなくてよいので、早く着ける道を探す
    pub fn greedy(mut self) -> Self {
        self.is_greedy = true;
        self
    }

    pub fn run(mut self) -> Result<Option<Vec<[f64; 2]>>, OverBudget> {
        let looked = self.space.taken.looked();
        let has_used = |states: usize| self.budget.left + states < TOTAL_STATES;
        let pace = if self.is_greedy {
            GREEDY
        } else if has_used(SWAMPED_STATES) {
            SWAMPED
        } else if has_used(BUSY_STATES) {
            BUSY
        } else {
            CALM
        };
        let most = if self.bound.is_some() {
            pace.polish
        } else if has_used(EASY_STATES) {
            EASY_LINE_STATES
        } else {
            LINE_STATES
        };
        let allowed = most.min(self.budget.left);
        let mut states = 0;
        let taken = &self.space.taken;
        let used = |states: usize| states + (taken.looked() - looked) / LOOKS_PER_STATE;
        self.reach(self.course.from, self.course.start, None, 0.0, false);
        let mut reached = Ok(None);
        while let Some((.., open)) = self.next() {
            states += 1;
            if used(states) > allowed {
                reached = Err(OverBudget);
                break;
            }
            if let Some(&(_, hurry)) = pace.hurries.iter().find(|&&(after, _)| after + 1 == states)
            {
                self.hurry(hurry);
            }
            let index = (open >> 1) as usize;
            if open & 1 == 1 {
                self.advance(index);
            } else if self.budget.scratch.corners[index].is_goal {
                reached = Ok(Some(self.path_to(index)));
                break;
            } else {
                self.turn(index);
            }
        }
        self.budget.left = self.budget.left.saturating_sub(used(states));
        reached
    }

    fn path_to(&self, index: usize) -> Vec<[f64; 2]> {
        let mut points = Vec::new();
        let mut next = Some(index as u32);
        while let Some(index) = next {
            let corner = &self.budget.scratch.corners[index as usize];
            points.push(corner.at);
            next = corner.before;
        }
        points.reverse();
        points
    }

    // ---- 待っている物の並び ----

    fn next(&mut self) -> Option<Order> {
        let open = &mut self.budget.scratch.open;
        let Some(held) = self.held.take() else {
            return open.pop().map(|Reverse(order)| order);
        };
        match open.peek_mut() {
            Some(mut top) if top.0 < held => Some(std::mem::replace(&mut top.0, held)),
            _ => Some(held),
        }
    }

    fn push(&mut self, at: [f64; 2], value: f64, rest: f64, bends: u32, open: Open) {
        if self
            .bound
            .is_some_and(|bound| key_of(value + rest) >= bound)
        {
            return;
        }
        self.pushed += 1;
        let order = (
            key_of(value + rest * self.hurry),
            key_of(rest),
            bends,
            key_of(at[0]),
            key_of(at[1]),
            self.pushed,
            open,
        );
        let later = match self.held {
            Some(held) if held < order => order,
            _ => match self.held.replace(order) {
                Some(held) => held,
                None => return,
            },
        };
        self.budget.scratch.open.push(Reverse(later));
    }

    // 残りの見積もりに掛ける重みを増やし、待っている物を並べ直す
    fn hurry(&mut self, hurry: f64) {
        let more = hurry - self.hurry;
        if more > 0.0 {
            self.hurry = hurry;
            let open = &mut self.budget.scratch.open;
            let mut waiting = std::mem::take(open).into_vec();
            for Reverse(order) in &mut waiting {
                *order = hurried(*order, more);
            }
            *open = waiting.into();
        }
    }

    // ---- 進める ----

    // at に heading の向きで着いた。もっと小さい値で着いていれば、何もしない
    fn reach(
        &mut self,
        at: [f64; 2],
        heading: Heading,
        before: Option<u32>,
        value: f64,
        is_goal: bool,
    ) {
        let Scratch { corners, least, .. } = &mut self.budget.scratch;
        let key = key_of(value);
        match least.entry(place_of(at, heading)) {
            Entry::Occupied(known) if *known.get() <= key && !is_goal => return,
            Entry::Occupied(mut known) => *known.get_mut() = key,
            Entry::Vacant(place) => {
                place.insert(key);
            }
        }
        let bends = before.map_or(0, |before| {
            let before = &corners[before as usize];
            before.bends + u32::from(before.before.is_some())
        });
        let turns = if is_goal || (before.is_none() && self.ahead.is_level(at)) {
            0
        } else {
            let height = heading.axis.other().get(at);
            let own = self.own_at(heading.axis, height);
            self.ahead.turns(at, heading, before.is_none(), own)
        };
        let corners = &mut self.budget.scratch.corners;
        let index = corners.len() as u32;
        corners.push(Corner {
            at,
            heading,
            before,
            value,
            bends,
            is_goal,
        });
        self.push(at, value, self.ahead.rest(at, turns), bends, index << 1);
    }

    fn own_at(&self, axis: Axis, height: f64) -> &'a [[f64; 2]] {
        let taken = &self.space.taken;
        taken.spans_at(self.course.bundle, axis, height)
    }

    // 点 index から、進める向きの全部へ線を出す
    fn turn(&mut self, index: usize) {
        let Scratch { corners, least, .. } = &self.budget.scratch;
        let Corner {
            at,
            heading,
            before,
            value,
            ..
        } = corners[index];
        let is_beaten = |&least: &i64| least < key_of(value);
        if least.get(&place_of(at, heading)).is_some_and(is_beaten) {
            return;
        }
        if before.is_none() {
            self.leave(index, self.course.start, value);
            if self.course.exit_run > 0.0 {
                return;
            }
        }
        let signs: &[f64] = if heading.axis == self.course.axis || self.course.can_go_back {
            &[-1.0, 1.0]
        } else {
            &[1.0]
        };
        for &sign in signs {
            let after = Heading {
                axis: heading.axis.other(),
                sign,
            };
            let corner = self.weigher.corner(at, heading, after);
            self.leave(index, after, value + corner);
        }
    }

    // 点 index から heading の向きへ進み始める。value は、曲がったあとの値
    fn leave(&mut self, index: usize, heading: Heading, value: f64) {
        let Course {
            axis: along,
            can_go_back,
            within,
            ref ends,
            to,
            ..
        } = *self.course;
        let Corner {
            at: from,
            before,
            bends,
            ..
        } = self.budget.scratch.corners[index];
        let Heading { axis, sign } = heading;
        let start = axis.get(from);
        let is_along = axis == along;
        if heading == self.course.end {
            self.arrive(index, value);
        }
        let last = self.stops[along as usize][2];
        let [low, high] = Space::EVERYWHERE;
        let far = match (is_along, sign > 0.0) {
            (true, true) if !can_go_back => last.max(start),
            (true, true) => high,
            (true, false) => low,
            (false, true) => within[1],
            (false, false) => within[0],
        };
        let limit = self.space.first_hit(axis, from, far, ends);
        if limit == start {
            return;
        }
        // 進む向きの線は、両側の混み具合も見る。横切る線は、曲がって進むほうだけを見る
        let sides = if is_along || can_go_back {
            [low, high]
        } else {
            [along.get(from), last.max(along.get(from))]
        };
        let height = axis.other().get(from);
        let own = self.own_at(axis, height);
        let turns = self.ahead.turns(from, heading, true, own);
        let least = value + self.ahead.rest(from, turns);
        let ray = |is_returning: bool, [at, limit]: [f64; 2], value: f64| Ray {
            corner: index as u32,
            bends: bends + u32::from(before.is_some()),
            heading,
            is_returning,
            is_exit: before.is_none() && heading == self.course.start,
            lane: Lane {
                axis,
                height,
                limit,
                sides: [sides[0].max(height - SIGHT), sides[1].min(height + SIGHT)],
            },
            at,
            start,
            value,
            crowd: 0.0,
            least,
            beside: None,
        };
        let goal = axis.get(to);
        if is_along || (goal - start) * sign <= 0.0 {
            let ray = ray(false, [start, limit], value);
            self.start(ray, own);
            return;
        }
        // 横切る線は、行き先の高さか、その手前で当たる所までをひとまたぎにして、そこから戻りながら拾う
        let end = if (limit - goal) * sign < 0.0 {
            limit
        } else {
            goal
        };
        let point = axis.point(end, height);
        let run = Run::between(from, point);
        let [length, toll, crossings] = self.weigher.walked(&run, own, None);
        let value = value + length + toll + crossings;
        let returning = ray(true, [end, start], value);
        let beyond = (end != limit).then(|| ray(false, [end, limit], value));
        self.start(returning, own);
        if let Some(beyond) = beyond {
            self.start(beyond, own);
        }
        self.reach(point, heading, Some(index as u32), value, false);
    }

    // 点 index が行き先の高さにあり、まっすぐ着けるなら着く
    fn arrive(&mut self, index: usize, value: f64) {
        let Course { to, end, .. } = *self.course;
        let Heading { axis, sign } = end;
        let corner = &self.budget.scratch.corners[index];
        let from = corner.at;
        let is_exit = corner.before.is_none();
        let height = axis.other().get(from);
        if !self.ahead.is_level(from) || (!is_exit && self.ahead.is_past(from)) {
            return;
        }
        let entry = axis.point(axis.get(to), height);
        let run = Run::between(from, entry);
        let is_beyond = (axis.get(from) - axis.get(to)) * sign > 0.0;
        if is_beyond || !self.space.clear(&run, &self.course.ends) {
            return;
        }
        let own = self.own_at(axis, height);
        let [length, toll, crossings] = self.weigher.walked(&run, own, None);
        let value = value
            + length
            + toll
            + crossings
            + self.weigher.crowd_along(&run)
            + self.weigher.ending(from, is_exit);
        self.reach(entry, end, Some(index as u32), value, true);
    }

    fn start(&mut self, ray: Ray, own: &[[f64; 2]]) {
        let rays = &mut self.budget.scratch.rays;
        rays.push(ray);
        let index = rays.len() - 1;
        self.put_back(index, own);
    }

    // 伸びる線を、続きの見込みの値で並びに入れる
    fn put_back(&mut self, index: usize, own: &[[f64; 2]]) {
        let Ray {
            bends,
            heading,
            is_returning,
            lane,
            at,
            value,
            crowd,
            least,
            ..
        } = self.budget.scratch.rays[index];
        let point = lane.axis.point(at, lane.height);
        let turns = self.ahead.turns(point, heading, true, own);
        let rest = self.ahead.rest(point, turns);
        let value = if is_returning {
            // 戻るほど、交差と、同じまとまりの線の上で済む長さが変わるので、曲がった所から見た下限を使う
            least - rest
        } else {
            value + crowd
        };
        self.push(point, value, rest, bends, (index as u32) << 1 | 1);
    }

    // 伸びる線を、次に曲がれる所か、横に見える物が替わる所まで見る
    fn advance(&mut self, index: usize) {
        let ends = &self.course.ends;
        let bundle = self.course.bundle;
        let Self { space, weigher, .. } = self;
        let ray = &mut self.budget.scratch.rays[index];
        let Ray {
            corner,
            heading,
            is_returning,
            lane,
            at,
            start,
            ..
        } = *ray;
        let Lane {
            axis,
            height,
            limit,
            ..
        } = lane;
        let looking = if is_returning {
            -heading.sign
        } else {
            heading.sign
        };
        let beside = ray
            .beside
            .get_or_insert_with(|| Beside::new(space, &lane, at, ends));
        let nearer = |a: f64, b: f64| if (a - b) * looking <= 0.0 { a } else { b };
        let mut end = beside.changes().fold(limit, nearer);
        let own = space.taken.spans_at(bundle, axis, height);
        let stops = &self.stops[axis as usize];
        let stop = stop_after(space, self.course, &lane, stops, looking, [at, end]);
        if let Some(stop) = stop {
            end = nearer(end, stop);
        }
        let run = Run {
            axis,
            at: height,
            span: [at.min(end), at.max(end)],
        };
        let passed = if is_returning {
            Some(end)
        } else {
            (at != start).then_some(at)
        };
        let [length, toll, crossings] = weigher.walked(&run, own, passed);
        let walked = length + toll + crossings;
        ray.value += if is_returning { -walked } else { walked };
        if axis == self.course.axis {
            ray.crowd = ray.crowd.max(weigher.crowd(height, run.span, beside));
        }
        ray.at = end;
        if end != limit {
            beside.pass(space, &lane, end, ends);
        }
        let value = ray.value + ray.crowd;
        let is_before_first = ray.is_exit && (self.first - end) * heading.sign > TOLERANCE;
        let is_corner = is_returning && end == limit;
        if end != limit {
            self.put_back(index, own);
        }
        if end != at && !is_corner && end.abs() < Space::EVERYWHERE[1] && !is_before_first {
            let point = axis.point(end, height);
            self.reach(point, heading, Some(corner), value, false);
        }
    }
}

// 線 lane の at から end までに、横に見える物が替わらなくても曲がれる、いちばん近い所。fixed は、いつも曲がれる所
fn stop_after(
    space: &Space,
    course: &Course,
    lane: &Lane,
    fixed: &[f64; 3],
    sign: f64,
    [at, end]: [f64; 2],
) -> Option<f64> {
    let Lane { axis, height, .. } = *lane;
    let taken = &space.taken;
    let is_ahead = |stop: &f64| (stop - at) * sign > 0.0 && (end - stop) * sign >= 0.0;
    let within = [at.min(end), at.max(end)];
    let mut own = taken.places_of(course.bundle, axis.other(), within);
    let own = if sign > 0.0 {
        own.find(is_ahead)
    } else {
        own.rfind(is_ahead)
    };
    let goal = axis.other().get(course.to);
    let mut seen = at;
    let mut length = FRAME_SIGHT;
    let frame = loop {
        let next = seen + sign * length;
        let is_short = (next - end) * sign < 0.0;
        let until = if is_short { next } else { end };
        let turn = space.zones.next_turn(axis, height, goal, [seen, until]);
        if turn.is_some() || !is_short {
            break turn;
        }
        seen = until;
        length *= 4.0;
    };
    let tails = taken.tails_at(course.bundle, axis, height).iter();
    let stops = tails.flat_map(|tail| tail.starts);
    let stops = stops.chain(fixed.iter().copied()).chain(own).chain(frame);
    stops
        .filter(is_ahead)
        .min_by(|a, b| (a * sign).total_cmp(&(b * sign)))
}
