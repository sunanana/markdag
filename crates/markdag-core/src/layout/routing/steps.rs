// 行き先の手前に残る小さな段をなくす。出口の高さのまま、行き先までまっすぐ進める矢印があり、
// 入る高さとの差がわずかなら、その行き先へ入る矢印の全部を、まっすぐの線の高さへそろえる。ツリーの線は動かさない。
// 高さは左から右の線の言い方で、上から下の線では横の場所になる。

use indexmap::IndexMap;

use super::numbers::{STEP_ALONE, STEP_EDGE, STEP_WITH_TREE};
use super::ports::Ports;
use super::quick_map::QuickMap;
use super::search::Course;
use super::space::{Axis, Space};
use super::weigh::Heading;

/// 行き先のノードと、線の進む軸。進む向きのまま入る線は、軸ごとに 1 つの辺から入る
pub(super) type Entry = (u32, Axis);

/// 矢印の入る高さをそろえる。settled は、もう高さの決まった行き先
pub(super) fn level_steps(
    ports: &Ports,
    space: &Space,
    courses: &mut [Course],
    settled: &QuickMap<Entry, f64>,
) {
    let mut entering: IndexMap<Entry, Vec<usize>> = IndexMap::new();
    for (index, course) in courses.iter().enumerate() {
        if course.end == Heading::ahead(course.axis) {
            let entry = (course.ends.target, course.axis);
            entering.entry(entry).or_default().push(index);
        }
    }
    for (entry, members) in entering {
        let height = settled.get(&entry).copied().or_else(|| {
            let steps = members
                .iter()
                .filter_map(|&index| step_of(ports, space, &courses[index]));
            // 差が同じなら、先に書いた線
            let least = steps.reduce(|least, step| if step.0 < least.0 { step } else { least });
            least.map(|(_, height)| height)
        });
        for index in members {
            if let Some(height) = height {
                courses[index].enter_at(height);
            }
        }
    }
}

// まっすぐ進める線の、入る高さとの差と、出口の高さ。差が大きいか、まっすぐ進めなければ None
fn step_of(ports: &Ports, space: &Space, course: &Course) -> Option<(f64, f64)> {
    let Course { from, to, axis, .. } = *course;
    let cross = axis.other();
    let height = cross.get(from);
    let step = (height - cross.get(to)).abs();
    let limit = if ports.is_entered_by_tree(course.ends.target) {
        STEP_WITH_TREE
    } else {
        STEP_ALONE
    };
    // 左から出て戻る矢印は、下線の高さを通る。入る矢印を題の高さから下げると、それに重なる
    let is_shared = axis == Axis::X && ports.is_left_backward(course.ends.target);
    let is_near = course.is_plain() && !course.can_go_back && !is_shared && step <= limit;
    if !is_near || !stays_over(ports, course, height) {
        return None;
    }
    let mut straight = *course;
    straight.enter_at(height);
    let points = [from, straight.to];
    space
        .all_clear(&points, &straight.ends)
        .then_some((step, height))
}

// 上から入る三角が、ノードの幅の中にとどまるか
fn stays_over(ports: &Ports, course: &Course, at: f64) -> bool {
    let rect = ports.scene.rect_of(course.ends.target);
    course.axis == Axis::X
        || rect
            .is_some_and(|rect| rect.x + STEP_EDGE <= at && at <= rect.x + rect.width - STEP_EDGE)
}
