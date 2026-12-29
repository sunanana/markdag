// ツリーの線の道を式で決める。1 つの親から出る線は、出口から分かれ目の線までを共有し、そこから子ごとに分かれる。
// 分かれ目の線は、いちばん手前の子か枠の少し手前に、子の全員で 1 本だけ立てる。
// 向きを書いた枠へは、1 本で辺を横切り、枠のすぐ内側に立てたもう 1 本の線から分かれる。枠が入れ子なら、同じことを繰り返す。
use indexmap::IndexMap;

use super::nests::{Nest, Nests};
use super::numbers::{
    BESIDE_FRAME, CHILD_RUN, EXIT_RUN, FORK_MOVES, FRAME_GAP, INNER_FORK, LEAST_FRAME_GAP,
    NARROW_EXIT_RUN, PLAIN_RUN, SAME_HEIGHT, TOLERANCE,
};
use super::ports::Ports;
use super::search::{Budget, Course, find_path};
use super::space::{Axis, Ends, Space};
use super::tidy::simplify;
use super::weigh::Heading;
use super::{DrawnEdge, Route, relation_line};
use crate::layout::project::VisibleEdgeKind;
use crate::types::{Direction, Rect};

/// ツリーの線の道。edges のうちツリーの線だけを決め、決めた線を space に入れる
pub(super) fn tree_lines(
    ports: &Ports,
    space: &mut Space,
    budget: &mut Budget,
    edges: &[DrawnEdge],
) -> Vec<(usize, Route)> {
    // 親と、親子を含む範囲ごと。1 つの親でも、子のいる範囲が違えば分かれ目の線は別になる
    let mut families: IndexMap<(u32, usize), Vec<&DrawnEdge>> = IndexMap::new();
    for drawn in edges {
        if drawn.edge.kind == VisibleEdgeKind::Tree {
            let range = ports.range_between(drawn.edge.source, drawn.edge.target);
            let family = families.entry((drawn.edge.source, range)).or_default();
            family.push(drawn);
        }
    }
    let mut routes = Vec::new();
    for ((parent, range), family) in families {
        let direction = ports.direction_in(range);
        let axis = Axis::of(direction);
        let Some(exit) = ports.exit_of(parent, direction) else {
            continue;
        };
        let children: Vec<Child> = family
            .into_iter()
            .filter_map(|drawn| child_of(ports, drawn, direction))
            .collect();
        let (ahead, behind): (Vec<Child>, Vec<Child>) = children.into_iter().partition(|child| {
            let is_ahead = child.near(axis) >= axis.get(exit) && !child.is_too_close(exit, axis);
            is_finite(exit) && is_finite(child.end) && is_ahead
        });
        let roads = roads_beside(&ports.nests, exit, direction, &ahead);
        let roads = roads
            .into_iter()
            .map(|road| (road.drawn, road.settle(space, budget, parent, axis)));
        let mut family: Vec<(&DrawnEdge, Route)> = roads.collect();
        // 合流の行き先になった子は、親より手前か、親のすぐ先に置かれることがある。そこへは、戻る矢印と同じように道を探す
        for child in behind {
            let route = child.road_back(space, budget, exit, axis);
            family.push((child.drawn, route));
        }
        for (drawn, route) in family {
            let tail = (!route.forced).then_some([CHILD_RUN; 2]);
            space.taken.commit(drawn.bundle, &route.points, tail);
            routes.push((drawn.index, route));
        }
    }
    routes
}

/// 分かれ目の線を立てる所。exit は親の出口、wanted は立てたい所、latest は立ててよいいちばん奥の、進む軸の座標。
/// 立てる幅がなければ、出口との真ん中に置く
pub(super) fn fork_before(exit: f64, wanted: f64, latest: f64) -> f64 {
    let first = exit + EXIT_RUN;
    if first <= latest + TOLERANCE {
        return wanted.max(first).min(latest);
    }
    (exit + NARROW_EXIT_RUN).max(exit / 2.0 + latest / 2.0)
}

// 線を引く子 1 つ
#[derive(Clone)]
struct Child<'e, 's> {
    drawn: &'e DrawnEdge<'e>,
    end: [f64; 2],
    // 子へ入るときに進む軸
    inn: Axis,
    // まだ入っていない枠。外側が先
    nests: Vec<Nest<'s>>,
}

fn child_of<'e, 's>(
    ports: &Ports<'s>,
    drawn: &'e DrawnEdge<'e>,
    direction: Direction,
) -> Option<Child<'e, 's>> {
    let nests = ports.nests.entered(drawn.edge.source, drawn.edge.target);
    let mut entries = nests.iter().filter_map(|nest| nest.entry);
    let direction = entries
        .next_back()
        .map_or(direction, |entry| entry.direction);
    let end = ports.entry_of(drawn.edge.target, direction, false)?;
    let inn = Axis::of(direction);
    Some(Child {
        drawn,
        end,
        inn,
        nests,
    })
}

impl Child<'_, '_> {
    // 次に入る、向きを書いた枠の番号と、nests の何番目か
    fn next_entry(&self) -> Option<(usize, usize)> {
        let place = self.nests.iter().position(|nest| nest.entry.is_some())?;
        Some((self.nests[place].frame, place))
    }

    // 出口 exit との間に、分かれ目の線を立てる幅がないか。まっすぐ着く子では、立てなくてよい
    fn is_too_close(&self, exit: [f64; 2], axis: Axis) -> bool {
        let [ahead, aside] = [axis, axis.other()].map(|axis| axis.get(self.end) - axis.get(exit));
        self.inn == axis && ahead < 2.0 * NARROW_EXIT_RUN && aside.abs() > SAME_HEIGHT
    }

    // 親の出口より手前か、すぐ先にいる子への道
    fn road_back(
        &self,
        space: &mut Space,
        budget: &mut Budget,
        exit: [f64; 2],
        axis: Axis,
    ) -> Route {
        let course = Course {
            bundle: self.drawn.bundle,
            ends: Ends {
                source: self.drawn.edge.source,
                target: self.drawn.edge.target,
                at: self.end,
                leaves: Some(Heading::ahead(axis)),
                enters: Some(Heading::ahead(self.inn)),
            },
            from: exit,
            to: self.end,
            axis,
            start: Heading::ahead(axis),
            end: Heading::ahead(self.inn),
            exit_run: EXIT_RUN,
            entry_runs: [CHILD_RUN, PLAIN_RUN],
            can_go_back: axis.get(self.end) < axis.get(exit) || self.is_too_close(exit, axis),
            within: Space::EVERYWHERE,
            gate: None,
        };
        relation_line(space, &course, budget)
    }

    // 進む軸で、子かそれを囲む枠の、いちばん手前の辺
    fn near(&self, axis: Axis) -> f64 {
        let nests = self.nests.iter().map(|nest| near_side(axis, nest.outline));
        nests.fold(axis.get(self.end), f64::min)
    }

    // 分かれ目の線を立ててよい、いちばん奥。gaps は枠の辺から空ける幅で、描く枠と描かない枠の順
    fn latest(&self, axis: Axis, [drawn, undrawn]: [f64; 2]) -> f64 {
        let (crossed, own) = match self.next_entry() {
            Some((_, place)) => (&self.nests[..=place], f64::INFINITY),
            None => (self.nests.as_slice(), axis.get(self.end) - CHILD_RUN),
        };
        let crossed = crossed.iter().map(|nest| {
            let gap = if nest.is_drawn { drawn } else { undrawn };
            near_side(axis, nest.outline) - gap
        });
        crossed.fold(own, f64::min)
    }
}

fn near_side(axis: Axis, outline: &Rect) -> f64 {
    match axis {
        Axis::X => outline.x,
        Axis::Y => outline.y,
    }
}

fn sides(axis: Axis, outline: &Rect) -> [f64; 2] {
    match axis {
        Axis::X => [outline.x, outline.x + outline.width],
        Axis::Y => [outline.y, outline.y + outline.height],
    }
}

// 子 1 つへの道
struct Road<'e> {
    drawn: &'e DrawnEdge<'e>,
    points: Vec<[f64; 2]>,
    // ふさがれたときに探し直す、始まりの点と、そこから進む軸
    turn: [f64; 2],
    axis: Axis,
    // 枠の外の分かれ目の線が、進む軸のどこに立っているか
    fork: f64,
    enters: bool,
}

// 1 本の線を分けていく途中
struct Level<'e, 's> {
    // ここまでの点。最後の点から、分かれ目の線に沿って分かれる
    before: Vec<[f64; 2]>,
    direction: Direction,
    // 分かれ目の線の、進む軸の座標
    fork: f64,
    children: Vec<Child<'e, 's>>,
    enters: bool,
}

// 出口 exit から出る線。分かれ目の線が、出も入りもしない枠の辺と並ぶなら、親の側へずらす
fn roads_beside<'e>(
    nests: &Nests,
    exit: [f64; 2],
    direction: Direction,
    children: &[Child<'e, '_>],
) -> Vec<Road<'e>> {
    let axis = Axis::of(direction);
    let first = axis.get(exit) + EXIT_RUN;
    let mut fork = first_fork(exit, direction, children);
    let mut roads = roads_from(exit, direction, children, fork);
    // ずらした先にも辺があることがある
    for _ in 0..FORK_MOVES {
        let points = roads.iter().flat_map(|road| &road.points);
        let on_fork = points.filter(|&&point| axis.get(point) == fork);
        let on_fork = on_fork.map(|&point| axis.other().get(point));
        let [low, high] = on_fork.fold([f64::INFINITY, f64::NEG_INFINITY], |[low, high], at| {
            [low.min(at), high.max(at)]
        });
        let drawn = nests.drawn().map(|(outline, _)| outline);
        let beside = drawn.filter(|outline| {
            let [near, far] = sides(axis.other(), outline);
            far.min(high) - near.max(low) > BESIDE_FRAME
        });
        let near = beside
            .flat_map(|outline| sides(axis, outline))
            .filter(|side| (side - fork).abs() < LEAST_FRAME_GAP - TOLERANCE)
            .reduce(f64::min);
        let Some(moved) = near.map(|side| side - LEAST_FRAME_GAP) else {
            break;
        };
        if moved < first {
            break;
        }
        fork = moved;
        roads = roads_from(exit, direction, children, fork);
    }
    roads
}

// 枠の外の分かれ目の線の、進む軸の座標
fn first_fork(exit: [f64; 2], direction: Direction, children: &[Child]) -> f64 {
    let axis = Axis::of(direction);
    // 上から下では、枠の上の辺のすぐ外に、枠のラベルの行がある
    let least_gap = match direction {
        Direction::Lr => LEAST_FRAME_GAP,
        Direction::Tb => FRAME_GAP,
    };
    let latest = |gaps: [f64; 2]| {
        let places = children.iter().map(|child| child.latest(axis, gaps));
        places.fold(f64::INFINITY, f64::min)
    };
    let wanted = latest([FRAME_GAP; 2]);
    // 描かない枠には見える辺がないので、幅が足りなければ、子の手前と同じ所まで近づける
    let latest = latest([least_gap, CHILD_RUN]);
    let nearest = children.iter().map(|child| axis.get(child.end));
    let nearest = nearest.fold(f64::INFINITY, f64::min);
    fork_before(axis.get(exit), wanted, latest).min(nearest)
}

// 出口 exit から出る線を、枠の外側から順に分ける。outer は、枠の外の分かれ目の線の場所
fn roads_from<'e>(
    exit: [f64; 2],
    direction: Direction,
    children: &[Child<'e, '_>],
    outer: f64,
) -> Vec<Road<'e>> {
    let mut levels = vec![Level {
        before: vec![exit],
        direction,
        fork: outer,
        children: children.to_vec(),
        enters: false,
    }];
    let mut roads = Vec::new();
    while let Some(level) = levels.pop() {
        let Level {
            before,
            direction,
            fork,
            children,
            enters,
        } = level;
        let axis = Axis::of(direction);
        let cross = axis.other();
        let Some(&at) = before.last() else { continue };
        let trunk = axis.point(fork, cross.get(at));
        let mut entered: IndexMap<usize, Vec<(usize, Child)>> = IndexMap::new();
        for child in children {
            if let Some((frame, place)) = child.next_entry() {
                entered.entry(frame).or_default().push((place, child));
                continue;
            }
            let mut points = before.clone();
            if (cross.get(child.end) - cross.get(at)).abs() <= SAME_HEIGHT {
                points.push(axis.point(axis.get(child.end), cross.get(at)));
            } else {
                points.extend([trunk, axis.point(fork, cross.get(child.end)), child.end]);
            }
            roads.push(Road {
                drawn: child.drawn,
                points,
                turn: trunk,
                axis,
                fork: outer,
                enters,
            });
        }
        for members in entered.into_values() {
            let Some((nest, entry)) = members.first().and_then(|(place, child)| {
                let nest = child.nests[*place];
                Some((nest, nest.entry?))
            }) else {
                continue;
            };
            let ends = members.iter().map(|(_, child)| child.end);
            let (points, start) = into_frame(&nest, entry.direction, axis, trunk, at, ends);
            let before = [before.as_slice(), &points].concat();
            let children: Vec<Child> = members
                .into_iter()
                .map(|(place, mut child)| {
                    child.nests.drain(..=place);
                    child
                })
                .collect();
            levels.push(Level {
                before,
                direction: entry.direction,
                fork: start,
                children,
                enters: true,
            });
        }
    }
    roads.sort_by_key(|road| road.drawn.index);
    roads
}

// 幹 at から来た線が、枠 nest の中の分かれ目に着くまでの点と、中の分かれ目の線の場所。
// axis は枠の外で進む軸、trunk は枠の外の分かれ目、ends は枠の中の子の端
fn into_frame(
    nest: &Nest,
    direction: Direction,
    axis: Axis,
    trunk: [f64; 2],
    at: [f64; 2],
    ends: impl Iterator<Item = [f64; 2]>,
) -> (Vec<[f64; 2]>, f64) {
    let inner = Axis::of(direction);
    let cross = axis.other();
    let start = near_side(inner, nest.outline) + INNER_FORK;
    if inner != axis {
        return (vec![trunk, inner.point(start, axis.get(trunk))], start);
    }
    // 枠の辺の範囲にいれば、そのまま入る。外にいれば、いちばん近い子の高さまで寄せてから入る
    let [low, high] = sides(cross, nest.outline);
    let height = cross.get(at);
    if low + LEAST_FRAME_GAP <= height && height <= high - LEAST_FRAME_GAP {
        return (vec![axis.point(start, height)], start);
    }
    let nearer = |a: f64, b: f64| {
        if (b - height).abs() < (a - height).abs() {
            b
        } else {
            a
        }
    };
    let near = ends
        .map(|end| cross.get(end))
        .reduce(nearer)
        .unwrap_or(height);
    let points = vec![
        trunk,
        axis.point(axis.get(trunk), near),
        axis.point(start, near),
    ];
    (points, start)
}

impl Road<'_> {
    // ふさがれていれば、分かれ目から先だけをよけた道にする
    fn settle(self, space: &Space, budget: &mut Budget, parent: u32, outer: Axis) -> Route {
        let points = simplify(&self.points);
        let [Some(&exit), Some(&end)] = [points.first(), points.last()] else {
            return Route::given_up(self.turn, self.turn, outer, false);
        };
        let ends = Ends {
            source: parent,
            target: self.drawn.edge.target,
            at: end,
            leaves: Some(Heading::ahead(outer)),
            enters: Some(match points.as_slice() {
                [.., before, last] => Heading::between(*before, *last),
                _ => Heading::ahead(outer),
            }),
        };
        let route = Route {
            movable: 0..self.fixed_from(&points, outer),
            ..Route::open([exit, end], points, outer)
        };
        if space.all_clear(&route.points, &ends) {
            return route;
        }
        // できれば、分かれ目までは兄弟と同じ所を通り、その先だけをよける。分かれ目までもふさがれていれば、出口から探す。
        // 進む先を大きな枠がふさいでいれば、逆へも進んで、親の手前を回る
        let turn = self.points.iter().position(|&point| point == self.turn);
        let before = &self.points[..turn.map_or(1, |place| place + 1)];
        let beginnings = [
            (before, self.axis, 0.0, false),
            (&self.points[..1], outer, EXIT_RUN, false),
            (&self.points[..1], outer, EXIT_RUN, true),
        ];
        let mut over_budget = false;
        for (before, axis, exit_run, goes_back) in beginnings {
            let Some(&from) = before.last() else { continue };
            if !space.all_clear(before, &ends) {
                continue;
            }
            let course = Course {
                bundle: self.drawn.bundle,
                ends,
                from,
                to: end,
                axis,
                start: Heading::ahead(axis),
                end: Heading::ahead(self.axis),
                exit_run,
                entry_runs: [CHILD_RUN, PLAIN_RUN],
                can_go_back: goes_back || axis != self.axis,
                within: Space::EVERYWHERE,
                gate: None,
            };
            let found = find_path(space, &course, budget);
            over_budget |= found.over_budget;
            if let Some(path) = found.points {
                let points = before.iter().copied().chain(path);
                return Route {
                    back: goes_back,
                    over_budget,
                    ..Route::open([exit, end], points.collect(), outer)
                };
            }
        }
        // よけられなければ、兄弟と同じ形のまま残す
        Route {
            forced: true,
            over_budget,
            ..route
        }
    }

    // 枠の中の、式で決めた線分の始まり。枠の外の分かれ目の線は、隣の線とぶつかれば動いてよい
    fn fixed_from(&self, points: &[[f64; 2]], outer: Axis) -> usize {
        if !self.enters {
            return usize::MAX;
        }
        let is_fork =
            |pair: &[[f64; 2]]| outer.get(pair[0]) == self.fork && outer.get(pair[1]) == self.fork;
        points
            .windows(2)
            .position(is_fork)
            .map_or(1, |place| place + 1)
    }
}

fn is_finite(point: [f64; 2]) -> bool {
    point.iter().all(|value| value.is_finite())
}
