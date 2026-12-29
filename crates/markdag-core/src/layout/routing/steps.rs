// 行き先の手前に残る小さな段をなくす。出口の高さのまま、行き先までまっすぐ進める矢印があり、
// 入る高さとの差がわずかなら、その行き先へ入る矢印の全部を、まっすぐの線の高さへそろえる。ツリーの線は動かさない。
// 並べ終えたあとに残った、もっと短い段も、入る高さのほうを合わせて消す。
// 高さは左から右の線の言い方で、上から下の線では横の場所になる。

use indexmap::IndexMap;

use super::numbers::{LINE_GAP, STEP_ALONE, STEP_EDGE, STEP_LEFT, STEP_WITH_TREE};
use super::ports::{Ports, has_arrow};
use super::quick_map::QuickMap;
use super::search::Course;
use super::space::{Axis, Ends, Run, Space, place_key, runs_of};
use super::tidy::simplify;
use super::weigh::Heading;
use super::{DrawnEdge, Route};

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
    let target = course.ends.target;
    let is_near = course.is_plain() && !course.can_go_back && step <= farthest(ports, target, axis);
    if !is_near || !stays_over(ports, target, axis, height) {
        return None;
    }
    let mut straight = *course;
    straight.enter_at(height);
    let points = [from, straight.to];
    space
        .all_clear(&points, &straight.ends)
        .then_some((step, height))
}

// 矢印の入る高さを、決めた高さからずらしてよい幅
fn farthest(ports: &Ports, target: u32, axis: Axis) -> f64 {
    // 左から出て戻る矢印は、下線の高さを通る。入る矢印を題の高さから下げると、それに重なる
    if axis == Axis::X && ports.is_left_backward(target) {
        0.0
    } else if ports.is_entered_by_tree(target) {
        STEP_WITH_TREE
    } else {
        STEP_ALONE
    }
}

// 上から入る三角が、ノードの幅の中にとどまるか
fn stays_over(ports: &Ports, target: u32, axis: Axis, at: f64) -> bool {
    let rect = ports.scene.rect_of(target);
    axis == Axis::X
        || rect
            .is_some_and(|rect| rect.x + STEP_EDGE <= at && at <= rect.x + rect.width - STEP_EDGE)
}

/// 並べ終えた矢印の、行き先のすぐ手前に残る短い段を消す。同じ高さで入る矢印は、一緒に動かす。
/// 動かすと物に当たるか、ほかの線に近づきすぎるものは、残す
pub(super) fn level_last_steps(
    ports: &Ports,
    space: &Space,
    edges: &[DrawnEdge],
    route_of: &mut QuickMap<usize, Route>,
) {
    let mut entering: IndexMap<(Entry, u64), Vec<Arrival>> = IndexMap::new();
    for drawn in edges.iter().filter(|drawn| has_arrow(drawn.edge.kind)) {
        let arrival = route_of
            .get(&drawn.index)
            .and_then(|route| Arrival::new(drawn, route));
        if let Some(arrival) = arrival {
            let entry = (drawn.edge.target, arrival.axis);
            let group = entering
                .entry((entry, place_key(arrival.height())))
                .or_default();
            group.push(arrival);
        }
    }
    for ((entry, _), arrivals) in entering {
        let mut steps: Vec<f64> = arrivals.iter().filter_map(Arrival::level_before).collect();
        let height = arrivals[0].height();
        steps.sort_by(|a, b| (a - height).abs().total_cmp(&(b - height).abs()));
        let may_enter_at = |&level: &f64| {
            is_open_at(ports, entry, level)
                && arrivals
                    .iter()
                    .all(|arrival| arrival.can_enter_at(space, level))
                && !is_crowded(edges, route_of, &arrivals, level)
        };
        let Some(level) = steps.into_iter().find(may_enter_at) else {
            continue;
        };
        for arrival in arrivals {
            if let Some(route) = route_of.get_mut(&arrival.edge) {
                route.to = arrival.axis.point(arrival.axis.get(route.to), level);
                route.points = arrival.entering_at(level);
            }
        }
    }
}

// 行き先へまっすぐ入る矢印 1 本
struct Arrival {
    edge: usize,
    bundle: u32,
    ends: Ends,
    axis: Axis,
    points: Vec<[f64; 2]>,
}

impl Arrival {
    // 合流の線は丸の場所と一緒に決めてあり、よけるのをあきらめた線は形を変えないので、終わりの線分だけにして、動かせない形にする
    fn new(drawn: &DrawnEdge, route: &Route) -> Option<Arrival> {
        let points = simplify(&route.points);
        let &[from, to] = points.last_chunk::<2>()?;
        let enters = Heading::between(from, to);
        if enters != Heading::ahead(route.axis) {
            return None;
        }
        let is_settled = drawn.hub.is_some() || route.forced;
        Some(Arrival {
            edge: drawn.index,
            bundle: drawn.bundle,
            ends: Ends {
                source: drawn.edge.source,
                target: drawn.edge.target,
                at: to,
                leaves: Some(Heading::between(points[0], points[1])),
                enters: Some(enters),
            },
            axis: route.axis,
            points: if is_settled { vec![from, to] } else { points },
        })
    }

    fn height(&self) -> f64 {
        self.axis.other().get(self.ends.at)
    }

    // 短い段の手前を進む高さ
    fn level_before(&self) -> Option<f64> {
        let &[before, from, to, _] = self.points.last_chunk::<4>()?;
        let level = self.axis.other().get(from);
        let is_short = (level - self.axis.other().get(to)).abs() < STEP_LEFT;
        let goes_on = Heading::between(before, from) == Heading::ahead(self.axis);
        (is_short && goes_on).then_some(level)
    }

    // 最後の線分を level へ動かした点の列
    fn entering_at(&self, level: f64) -> Vec<[f64; 2]> {
        let mut points = self.points.clone();
        let last = points.len() - 2;
        for point in &mut points[last..] {
            *point = self.axis.point(self.axis.get(*point), level);
        }
        simplify(&points)
    }

    fn can_enter_at(&self, space: &Space, level: f64) -> bool {
        let ends = Ends {
            at: self.axis.point(self.axis.get(self.ends.at), level),
            ..self.ends
        };
        self.points.len() > 2 && space.all_clear(&self.entering_at(level), &ends)
    }

    // 最後の線分が、level で占める所
    fn last_run_at(&self, level: f64) -> Option<Run> {
        let run = runs_of(&self.points).last()?;
        Some(Run { at: level, ..run })
    }
}

// 行き先へ、level の高さで入ってよいか
fn is_open_at(ports: &Ports, (target, axis): Entry, level: f64) -> bool {
    let usual = ports.entry_of(target, axis.direction(), true);
    let step = usual.map(|usual| (axis.other().get(usual) - level).abs());
    step.is_some_and(|step| step <= farthest(ports, target, axis))
        && stays_over(ports, target, axis, level)
}

// 動かした先のすぐ横を、ほかの行き先へ行く、別のまとまりの線が並んで走るか
fn is_crowded(
    edges: &[DrawnEdge],
    route_of: &QuickMap<usize, Route>,
    arrivals: &[Arrival],
    level: f64,
) -> bool {
    let moved: Vec<(u32, Run)> = arrivals
        .iter()
        .filter_map(|arrival| Some((arrival.bundle, arrival.last_run_at(level)?)))
        .collect();
    let target = arrivals[0].ends.target;
    let others = edges.iter().filter(|drawn| drawn.edge.target != target);
    others
        .filter_map(|drawn| Some((drawn.bundle, route_of.get(&drawn.index)?)))
        .flat_map(|(bundle, route)| runs_of(&route.points).map(move |run| (bundle, run)))
        .any(|(bundle, run)| {
            moved.iter().any(|(own, last)| {
                *own != bundle
                    && run.axis == last.axis
                    && (run.at - last.at).abs() < LINE_GAP
                    && run.span[0] < last.span[1]
                    && last.span[0] < run.span[1]
            })
        })
}
