// 道の途中から行き先までの、値の下限の見積もり。障害物は見ない。
// 先のほうにある同じまとまりの線は、使えるものとして短く、曲がりを少なく見積もる。
use super::Course;
use crate::layout::routing::numbers::{BEND, SHARED_WEIGHT, TOLERANCE};
use crate::layout::routing::space::{Axis, Space};
use crate::layout::routing::taken::key_of;
use crate::layout::routing::weigh::Heading;

const NOWHERE: [f64; 2] = [f64::INFINITY, f64::NEG_INFINITY];

pub(super) struct Ahead<'a> {
    course: &'a Course,
    // 着く向きの軸の座標が、行き先まで増えるだけの道か。先にある線だけを、使えるものとして見てよい
    is_onward: bool,
    // 行き先の手前で、曲がれる限り。着く向きの軸の座標
    last: f64,
    // 行き先の高さ
    level: i64,
    // 同じまとまりの線の、進む軸に沿う線のある範囲
    along: [f64; 2],
    // 同じまとまりの、横切る線の場所 (小さい順) と、それより先にある横切る線の全部の範囲
    across: Vec<(f64, [f64; 2])>,
    // 行き先の高さに、同じまとまりの線があるか
    has_entry: bool,
}

impl<'a> Ahead<'a> {
    pub fn new(space: &Space, course: &'a Course) -> Self {
        let Course {
            bundle,
            to,
            end: Heading { axis, sign },
            entry_runs: [_, least],
            ..
        } = *course;
        let taken = &space.taken;
        let mut across = Vec::new();
        let mut range = NOWHERE;
        for at in taken
            .places_of(bundle, axis.other(), Space::EVERYWHERE)
            .rev()
        {
            for [low, high] in taken.spans_at(bundle, axis.other(), at) {
                range = [range[0].min(*low), range[1].max(*high)];
            }
            across.push((at, range));
        }
        across.reverse();
        let along = taken.bounds_of(bundle).map(|bounds| bounds[axis as usize]);
        let level = axis.other().get(to);
        Ahead {
            course,
            is_onward: !course.can_go_back && course.end == Heading::ahead(course.axis),
            last: axis.get(to) - sign * least,
            level: key_of(level),
            along: along.unwrap_or(NOWHERE),
            across,
            has_entry: !taken.spans_at(bundle, axis, level).is_empty(),
        }
    }

    /// at から行き先までの値の下限。turns は、曲がりの数の下限
    pub fn rest(&self, at: [f64; 2], turns: u32) -> f64 {
        let Course {
            to,
            end: Heading { axis: along, .. },
            ..
        } = *self.course;
        let first = if self.is_onward {
            along.get(at)
        } else {
            f64::NEG_INFINITY
        };
        let across = self.across_from(first);
        let far = |axis: Axis, own: [f64; 2]| {
            let [a, b] = [axis.get(at), axis.get(to)];
            let shared = (own[1].min(a.max(b)) - own[0].max(a.min(b))).max(0.0);
            (a - b).abs() - shared * (1.0 - SHARED_WEIGHT)
        };
        far(along, self.along)
            + far(along.other(), across.unwrap_or(NOWHERE))
            + BEND * f64::from(turns)
    }

    /// これから要る曲がりの数の下限。at に heading の向きで着いて曲がるときと、at から先のどこかで曲がるとき (is_passing)。
    /// own は、いまの線の高さにある、同じまとまりの線の範囲。
    /// 値のない曲がりは、同じまとまりの線の角だけ。いまの線の上に同じまとまりの線がなければ、次の曲がりには必ず値が付く
    pub fn turns(&self, at: [f64; 2], heading: Heading, is_passing: bool, own: &[[f64; 2]]) -> u32 {
        let Heading { axis, sign } = heading;
        let end = self.course.end;
        let is_past = self.is_past(at);
        let is_leaving = is_past && (!is_passing || sign == end.sign);
        let last = u32::from(!self.has_entry);
        let between = match (axis == end.axis, self.is_level(at)) {
            (true, is_level) if is_level || is_leaving => 2,
            (true, _) => 0,
            (false, true) if !is_passing && !is_past => return last,
            (false, _) => 1,
        };
        if !self.is_onward {
            // 逆へ戻る道が、進む線と角を共有するのは、出口の先の 1 つだけ
            return between + 2 - u32::from(!self.across.is_empty());
        }
        let between = match self.across_from(end.axis.get(at)) {
            Some(_) => 0,
            None => between,
        };
        let place = axis.get(at) * sign;
        let is_free = own.iter().any(|&[low, high]| {
            let [start, end] = if sign > 0.0 {
                [low, high]
            } else {
                [-high, -low]
            };
            place <= end + TOLERANCE && (is_passing || start < place)
        });
        u32::from(!is_free) + between + last
    }

    // 進む軸の座標が at から先で使える、横切る線の範囲
    fn across_from(&self, at: f64) -> Option<[f64; 2]> {
        let next = self
            .across
            .partition_point(|&(place, _)| place < at - TOLERANCE);
        self.across.get(next).map(|&(_, range)| range)
    }

    /// 行き先へ入るには、逆へ戻らなければならない所か
    pub fn is_past(&self, at: [f64; 2]) -> bool {
        let Heading { axis, sign } = self.course.end;
        (axis.get(at) - self.last) * sign > TOLERANCE
    }

    /// 行き先の高さか
    pub fn is_level(&self, at: [f64; 2]) -> bool {
        key_of(self.course.end.axis.other().get(at)) == self.level
    }
}
