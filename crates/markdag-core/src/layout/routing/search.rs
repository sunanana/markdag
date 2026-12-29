// 線 1 本の道を探す。まっすぐ、2 回曲がる形の順に試し、それで決まらなければ、曲がる所をたどって値のいちばん小さい道を探す。
// 曲がる所は、横を見て見える物が替わる所 (物の辺の延長) と、両端の高さ、行き先の手前、同じまとまりの線の上だけ。
// どの道もそこまでずらせるので、通れる道があれば必ず見つかる。すき間のどこを通るかは、あとで並べる計算が決め直す。
mod ahead;
mod walk;

use self::walk::{OverBudget, Scratch, Walk};
use super::numbers::{SAME_HEIGHT, TOLERANCE, TOTAL_STATES};
use super::space::{Axis, Ends, Run, Space};
use super::taken::key_of;
use super::weigh::{Heading, Value, Weigher};

/// 道を探す線の、両端と、進む向きに沿う軸
#[derive(Debug, Clone, Copy)]
pub(super) struct Course {
    pub bundle: u32,
    pub ends: Ends,
    pub from: [f64; 2],
    pub to: [f64; 2],
    pub axis: Axis,
    /// from を出るときと、to へ着くときに進む向き。ふつうは、どちらも axis の座標が増える向き
    pub start: Heading,
    pub end: Heading,
    /// from から、曲がるまでのまっすぐ
    pub exit_run: f64,
    /// 行き先の手前のまっすぐ。取りたい長さと、すき間が狭いときに縮めてよい長さ
    pub entry_runs: [f64; 2],
    /// 進む向きと逆へも進んでよいか
    pub can_go_back: bool,
    /// 横切る向きの、通ってよい幅
    pub within: [f64; 2],
    /// 行き先の手前の、線を横へずらせないほど狭いすき間。ここでは、ほかの線のすぐ横に並ばない
    pub gate: Option<[f64; 2]>,
}

impl Course {
    /// 行き先へ入る高さ (上から下の線では横の場所) を替える
    pub fn enter_at(&mut self, height: f64) {
        self.to = self.axis.point(self.axis.get(self.to), height);
        self.ends.at = self.to;
    }

    /// 両端で、進む向きのまま出入りするか
    pub fn is_plain(&self) -> bool {
        let ahead = Heading::ahead(self.axis);
        self.start == ahead && self.end == ahead
    }
}

/// 図の全体で探してよい残りの量
pub(super) struct Budget {
    left: usize,
    // 道をたどるときに使う入れ物。線ごとに確保し直さない
    scratch: Scratch,
}

impl Budget {
    pub fn new() -> Self {
        Budget {
            left: TOTAL_STATES,
            scratch: Scratch::default(),
        }
    }

    /// 探してよい残りの状態の数
    pub fn left(&self) -> usize {
        self.left
    }
}

pub(super) struct Found {
    /// 障害物にかからない道。なければ None
    pub points: Option<Vec<[f64; 2]>>,
    /// 通れる道が見つからないまま、探す量の上限に当たったか
    pub over_budget: bool,
}

/// 障害物にかからない道のうち、値のいちばん小さいもの
pub(super) fn find_path(space: &Space, course: &Course, budget: &mut Budget) -> Found {
    let weigher = Weigher::new(space, course);
    let found = |points| Found {
        points,
        over_budget: false,
    };
    let mut best: Option<(Value, Vec<[f64; 2]>)> = None;
    let simple = straight(space, course).into_iter();
    let simple = simple.filter_map(|points| Some((weigher.value_under(&points, None)?, points)));
    let runs = course.entry_runs.into_iter();
    let bent = runs.filter_map(|entry_run| bent(space, course, &weigher, entry_run));
    for (value, points) in simple.chain(bent) {
        if best
            .as_ref()
            .is_none_or(|(least, _)| key_of(value.total) < key_of(least.total))
        {
            best = Some((value, points));
        }
        // 長さと曲がりのほかに値がなければ、曲がりを増やしても良くならない
        if value.extra == 0.0 {
            break;
        }
    }
    if best.as_ref().is_some_and(|(value, _)| value.extra == 0.0) {
        return found(best.map(|(_, points)| points));
    }
    if best.is_none() && !can_leave_and_enter(space, course) {
        return found(None);
    }
    let bound = best.as_ref().map(|(value, _)| value.total);
    let mut walked = Walk::new(space, course, weigher, bound, budget).run();
    if walked.is_err() && best.is_none() {
        let weigher = Weigher::new(space, course);
        walked = Walk::new(space, course, weigher, None, budget)
            .greedy()
            .run();
    }
    match walked {
        Ok(Some(points)) => found(Some(points)),
        Ok(None) => found(best.map(|(_, points)| points)),
        // まっすぐか 2 回曲がる形で通れるなら、もっと良い道を探すのをやめただけ
        Err(OverBudget) => Found {
            over_budget: best.is_none(),
            points: best.map(|(_, points)| points),
        },
    }
}

/// 何もよけない折れ線。両端の真ん中で 2 回曲がる
pub(super) fn given_up(from: [f64; 2], to: [f64; 2], axis: Axis) -> Vec<[f64; 2]> {
    via(from, to, axis, axis.get(from) / 2.0 + axis.get(to) / 2.0)
}

// from から to まで、進む軸の座標が at の所で横切る折れ線
pub(super) fn via(from: [f64; 2], to: [f64; 2], axis: Axis, at: f64) -> Vec<[f64; 2]> {
    let cross = axis.other();
    vec![
        from,
        axis.point(at, cross.get(from)),
        axis.point(at, cross.get(to)),
        to,
    ]
}

// 出口の先と行き先の手前の、必ずまっすぐ通る所が空いているか。空いていなければ、どう曲がっても着けない
fn can_leave_and_enter(space: &Space, course: &Course) -> bool {
    let Course {
        from,
        to,
        start,
        end,
        exit_run,
        entry_runs: [_, least],
        ..
    } = *course;
    let along = |point: [f64; 2], Heading { axis, sign }: Heading, run: f64| {
        let end = axis.point(axis.get(point) + sign * run, axis.other().get(point));
        space.clear(&Run::between(point, end), &course.ends)
    };
    along(from, start, exit_run) && along(to, end, -least)
}

fn straight(space: &Space, course: &Course) -> Option<Vec<[f64; 2]>> {
    let Course { from, to, axis, .. } = *course;
    let height = axis.other().get(from);
    let is_level = (height - axis.other().get(to)).abs() <= SAME_HEIGHT;
    if !course.is_plain() || !is_level || axis.get(to) < axis.get(from) {
        return None;
    }
    let points = vec![from, axis.point(axis.get(to), height)];
    space.all_clear(&points, &course.ends).then_some(points)
}

// 2 回曲がる道。横切る所は、同じまとまりの線がもう横切っている所、通れるすき間の真ん中、行き先の手前、出口の先から、
// 値の小さいもの (同じなら先に書いたもの) を選ぶ
fn bent(
    space: &Space,
    course: &Course,
    weigher: &Weigher,
    entry_run: f64,
) -> Option<(Value, Vec<[f64; 2]>)> {
    let Course { from, to, axis, .. } = *course;
    let cross = axis.other();
    let first = axis.get(from) + course.exit_run;
    let last = axis.get(to) - entry_run;
    if !course.is_plain() || first > last + TOLERANCE {
        return None;
    }
    // 出口の高さのまま進める所と、行き先の高さのまま戻れる所の間
    let low = space.first_hit(axis, to, first.min(last), &course.ends);
    let high = space.first_hit(axis, from, last, &course.ends);
    if low > high {
        return None;
    }
    let crossing = |at: f64| {
        Run::between(
            axis.point(at, cross.get(from)),
            axis.point(at, cross.get(to)),
        )
    };
    let gap = nearest_gap(space, course, [low, high], &crossing);
    let candidates = space
        .taken
        .places_of(course.bundle, cross, [low, high])
        .chain(gap.map(|[low, high]| low / 2.0 + high / 2.0))
        .chain([last, first]);
    let mut best: Option<(Value, Vec<[f64; 2]>)> = None;
    for at in candidates.filter(|at| (low..=high).contains(at)) {
        if !space.clear(&crossing(at), &course.ends) {
            continue;
        }
        let points = via(from, to, axis, at);
        let least = best.as_ref().map(|(least, _)| least.total);
        if let Some(value) = weigher.value_under(&points, least) {
            best = Some((value, points));
        }
    }
    best
}

// low から high の中で、線分 crossing(at) がどの障害物にもかからずに動ける幅のうち、真ん中にいちばん近いもの (同じ近さなら手前)
fn nearest_gap(
    space: &Space,
    course: &Course,
    within: [f64; 2],
    crossing: &dyn Fn(f64) -> Run,
) -> Option<[f64; 2]> {
    let [low, high] = within;
    let middle = low / 2.0 + high / 2.0;
    let widest = |at: f64| Some(space.free_span(&crossing(at), within, &course.ends));
    let blocked = |at: f64| space.blocker(&crossing(at), &course.ends);
    let Some([mut before, mut after]) = blocked(middle) else {
        return widest(middle);
    };
    // 手前と奥の、まだふさがっているほうを、近い順に 1 つずつ外へ進める
    loop {
        let can_go_before = before >= low;
        let can_go_after = after <= high;
        if can_go_before && (middle - before <= after - middle || !can_go_after) {
            match blocked(before) {
                None => return widest(before),
                Some([next, _]) => before = next,
            }
        } else if can_go_after {
            match blocked(after) {
                None => return widest(after),
                Some([_, next]) => after = next,
            }
        } else {
            return None;
        }
    }
}
