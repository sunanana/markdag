// 道の値。長さに、曲がり、交差、行の間の混み具合、行き先のすぐ手前の具合を足す。
// 同じまとまりの線がもう通っている所は、長さが半分で、曲がりと交差は数えない。同じ始点の線が、同じ所を通るようになる。
use super::numbers::{
    ABREAST, BEND, CROSSING, CROWDED, LINE_GAP, NODE_ABOVE, NODE_BELOW, NODE_SIDE, ROW_GAP,
    SHARED_WEIGHT, SHORT_ENTRY, SPLIT_AT_END, TOLERANCE,
};
use super::overlaps::shunned_cost;
use super::search::Course;
use super::space::{Axis, Beside, Lane, Run, Slack, Space, runs_of};
use super::taken::key_of;

// 角に、同じまとまりの線が付いているかを見る長さ
const TOUCH: f64 = 0.1;

/// 線が進む向き
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Heading {
    pub axis: Axis,
    /// 座標が増えるほうなら 1、減るほうなら -1
    pub sign: f64,
}

impl Heading {
    /// axis の座標が増える向き
    pub fn ahead(axis: Axis) -> Heading {
        Heading { axis, sign: 1.0 }
    }

    pub fn between(from: [f64; 2], to: [f64; 2]) -> Heading {
        let axis = Run::between(from, to).axis;
        let sign = if axis.get(to) >= axis.get(from) {
            1.0
        } else {
            -1.0
        };
        Heading { axis, sign }
    }
}

/// 道の値
#[derive(Debug, Clone, Copy, Default)]
pub(super) struct Value {
    pub total: f64,
    /// 長さ、曲がり、短い終わりのほかの値。0 なら、曲がりのもっと多い道を探しても、これより良くならない
    pub extra: f64,
}

/// 1 本の線の、道の値を求めるもの
pub(super) struct Weigher<'a> {
    space: &'a Space,
    course: &'a Course,
    // 枠ごとの、線が出も入りもしないか
    strangers: Vec<bool>,
    // 行の間の両側に空ける幅の合計
    spacing: f64,
}

impl<'a> Weigher<'a> {
    pub fn new(space: &'a Space, course: &'a Course) -> Self {
        let spacing = match course.axis {
            _ if space.slack == Slack::NoRoom => 0.0,
            Axis::X => NODE_ABOVE + NODE_BELOW,
            Axis::Y => NODE_SIDE * 2.0,
        };
        Weigher {
            space,
            course,
            strangers: space.zones.strangers(&course.ends),
            spacing,
        }
    }

    /// 道の値。limit より小さくならないと分かれば、残りを調べずに None
    pub fn value_under(&self, points: &[[f64; 2]], limit: Option<f64>) -> Option<Value> {
        let is_over = |total: f64| limit.is_some_and(|limit| key_of(total) >= key_of(limit));
        let mut value = Value::default();
        let mut before: Option<Heading> = None;
        for pair in points.windows(2) {
            let heading = Heading::between(pair[0], pair[1]);
            let run = Run::between(pair[0], pair[1]);
            if let Some(before) = before {
                let corner = self.corner(pair[0], before, heading);
                value.total += corner;
                value.extra += (corner - BEND).max(0.0);
            }
            let own = self.own_spans(run.axis, run.at);
            let [length, toll, crossings] = self.walked(&run, own, None);
            value.total += length + toll + crossings;
            value.extra += toll + crossings;
            before = Some(heading);
        }
        if let [.., corner, _] = points {
            let ending = self.ending(*corner, points.len() == 2);
            value.total += ending;
            value.extra += if ending > SHORT_ENTRY { ending } else { 0.0 };
        }
        // 混み具合は調べるのに時間がかかるので、ほかの値だけで決まるなら調べない
        for run in runs_of(points) {
            if is_over(value.total) {
                return None;
            }
            let crowd = self.crowd_along(&run);
            value.total += crowd;
            value.extra += crowd;
        }
        (!is_over(value.total)).then_some(value)
    }

    /// 線分の長さと、枠のために長さに足す値と、交差の値。own は、線分の高さにある、同じまとまりの線の範囲。
    /// passed は線分の端のうち、線がまっすぐ通り抜けてきた側
    pub fn walked(&self, run: &Run, own: &[[f64; 2]], passed: Option<f64>) -> [f64; 3] {
        let shared: f64 = own
            .iter()
            .map(|span| (span[1].min(run.span[1]) - span[0].max(run.span[0])).max(0.0))
            .sum();
        let Space { zones, taken, .. } = self.space;
        [
            run.length() - shared * (1.0 - SHARED_WEIGHT),
            zones.toll(&self.strangers, run, own, SHARED_WEIGHT),
            CROSSING * taken.crossings(self.course.bundle, run, passed, own) as f64
                + self.abreast(run)
                + shunned_cost(&self.space.shunned, run),
        ]
    }

    // 行き先の手前の狭いすき間を通る線分が、ほかの線のすぐ横に並ぶ値。そこでは、あとで並べるときに離せない
    fn abreast(&self, run: &Run) -> f64 {
        let Course {
            axis, bundle, gate, ..
        } = *self.course;
        let is_inside = |[low, high]: &[f64; 2]| (*low..=*high).contains(&run.at);
        if run.axis == axis || !gate.as_ref().is_some_and(is_inside) {
            return 0.0;
        }
        let near = LINE_GAP - TOLERANCE;
        ABREAST * self.space.taken.length_beside(bundle, run, near)
    }

    /// at で before から after へ曲がる値
    pub fn corner(&self, at: [f64; 2], before: Heading, after: Heading) -> f64 {
        let is_own = |heading: Heading, sign: f64| {
            let place = heading.axis.get(at);
            let ends = [place, place + sign * TOUCH];
            let own = self.own_spans(heading.axis, heading.axis.other().get(at));
            own.iter().any(|&[low, high]| {
                ends.iter()
                    .all(|&end| low - TOLERANCE <= end && end <= high + TOLERANCE)
            })
        };
        if is_own(before, -before.sign) && is_own(after, after.sign) {
            return 0.0;
        }
        // 同じまとまりの線が行き先へ入る所の、すぐ手前から分かれるか
        let place = before.axis.get(at);
        let height = before.axis.other().get(at);
        let tails = self
            .space
            .taken
            .tails_at(self.course.bundle, before.axis, height);
        let is_after = |start: f64, end: f64| {
            let sign = if start <= end { 1.0 } else { -1.0 };
            (place - start) * sign > TOLERANCE && (end - place) * sign > TOLERANCE
        };
        let worst = tails.iter().map(|tail| match tail.starts {
            [_, least] if is_after(least, tail.end) => SPLIT_AT_END,
            [wanted, _] if is_after(wanted, tail.end) => SHORT_ENTRY,
            _ => 0.0,
        });
        BEND + worst.fold(0.0, f64::max)
    }

    /// 最後の線分の、行き先のすぐ手前の具合。corner は最後の角。まっすぐな道なら is_straight
    pub fn ending(&self, corner: [f64; 2], is_straight: bool) -> f64 {
        let Course {
            to,
            bundle,
            entry_runs: [wanted, least],
            ..
        } = *self.course;
        let axis = self.course.end.axis;
        let end = axis.get(to);
        let start = axis.get(corner);
        let is_joined = |length: f64| {
            let from = if start <= end {
                start.max(end - length)
            } else {
                start.min(end + length)
            };
            let run = Run {
                axis,
                at: axis.other().get(to),
                span: [from.min(end), from.max(end)],
            };
            self.space.taken.is_joined(bundle, &run)
        };
        if is_joined(least) {
            SPLIT_AT_END
        } else if (!is_straight && (end - start).abs() < wanted - TOLERANCE) || is_joined(wanted) {
            SHORT_ENTRY
        } else {
            0.0
        }
    }

    /// 進む軸に沿う線分の、行の間の混み具合。横切る線分では 0
    pub fn crowd_along(&self, run: &Run) -> f64 {
        let Course { axis, ends, .. } = &self.course;
        if run.axis != *axis || self.space.taken.bundles() == 0 {
            return 0.0;
        }
        let [low, high] = run.span;
        let lane = Lane {
            axis: *axis,
            height: run.at,
            limit: high,
            sides: Space::EVERYWHERE,
        };
        let mut beside = Beside::new(self.space, &lane, low, ends);
        let mut at = low;
        let mut worst: f64 = 0.0;
        while at < high {
            let end = beside.changes().fold(high, f64::min);
            worst = worst.max(self.crowd(run.at, [at, end], &beside));
            beside.pass(self.space, &lane, end, ends);
            at = end;
        }
        worst
    }

    /// 両側に beside が見えるまま span の間を通るときの、混み具合。入る本数を超えた数に比例する
    pub fn crowd(&self, height: f64, span: [f64; 2], beside: &Beside) -> f64 {
        let Some(within) = beside.edges().filter(|_| span[1] - span[0] > TOLERANCE) else {
            return 0.0;
        };
        let Course { axis, bundle, .. } = *self.course;
        let taken = &self.space.taken;
        let gap = within[1] - within[0] + self.spacing;
        let spare = (gap - NODE_ABOVE - NODE_BELOW) / ROW_GAP + TOLERANCE;
        let capacity = (spare.floor() + 1.0).max(0.0);
        if capacity > taken.bundles() as f64 {
            return 0.0;
        }
        let own = self.own_spans(axis, height).iter();
        if own
            .copied()
            .any(|[low, high]| low <= span[0] + TOLERANCE && span[1] - TOLERANCE <= high)
        {
            return 0.0;
        }
        let beside = taken.parallels(bundle, axis, within, span) as f64;
        CROWDED * (beside + 1.0 - capacity).max(0.0)
    }

    fn own_spans(&self, axis: Axis, at: f64) -> &'a [[f64; 2]] {
        self.space.taken.spans_at(self.course.bundle, axis, at)
    }
}
