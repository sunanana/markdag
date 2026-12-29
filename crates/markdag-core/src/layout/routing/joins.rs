// 合流の線。元の項目の線を 1 本の線 (集める線) に集め、集まった所 (丸) から行き先まで 1 本で行く。
// 元の項目の集まりが同じ合流は、行き先が違っても丸を 1 つにまとめ、丸の先で行き先ごとに分かれる。
// 枠の中の項目だけの合流は、枠の中で集め、枠の中で行き先の高さへ寄せてから、枠の辺を 1 回だけ横切る。
// 枠のない合流は、行き先の手前に集める線を立てる。ほかの線と並ぶ所なので、最後の場所は並べる計算が決める。
// 下の説明の「高さ」は、左から右へ進む線の言い方で、上から下では横の場所になる。

use indexmap::IndexMap;

use super::join_merge::{merge_early, met_sooner};
use super::join_sites::{Goal, Origin, PlacedHub, Point, Site, sides};
use super::numbers::{
    ARROW_RUNS, EXIT_RUN, FRAME_GAPS, LINE_GAP, PLAIN_RUN, SAME_HEIGHT, TOLERANCE,
};
use super::overlaps::{Detours, Shunned, shunned_cost};
use super::ports::{Ports, has_arrow, is_drawn};
use super::quick_map::QuickMap;
use super::search::{Budget, Course, find_path};
use super::space::{Axis, Ends, Run, Space, runs_of};
use super::steps::{Entry, level_steps};
use super::tidy::simplify;
use super::weigh::Heading;
use super::{DrawnEdge, Route, RoutedJoin, RoutedLine, Shortage, course_of, relation_line};
use crate::types::Direction;

/// 1 つの丸に集まる線の全部
pub(super) struct Hub {
    /// 集約 (scene の aggregates の並びの番号)。行き先ごとに 1 つ
    pub aggregates: Vec<usize>,
    pub lines: Vec<Member>,
    /// 丸を置く枠 (frames の添字)
    pub frame: Option<usize>,
    /// 元の項目から丸までの向きと、丸から行き先までの向き
    pub inner: Direction,
    pub outer: Direction,
}

/// 合流の線 1 本
#[derive(Clone, Copy)]
pub(super) struct Member {
    /// 結果の edges の並びの番号
    pub edge: usize,
    pub source: u32,
    pub target: u32,
}

/// 合流の線の道と丸。heights は、合流の行き先へ矢印が入る高さ
#[derive(Default)]
pub(super) struct Joined {
    pub routes: Vec<(usize, Route)>,
    pub hubs: Vec<PlacedHub>,
    pub heights: QuickMap<Entry, f64>,
    /// 集める線を立てる幅のない列の間
    pub shortages: Vec<Shortage>,
}

/// 描く線のある集約を、元の項目の集まりごとに 1 つの丸にまとめる
pub(super) fn hubs_of(ports: &Ports) -> Vec<Hub> {
    let scene = ports.scene;
    let mut hubs: IndexMap<(&[u32], Option<usize>, usize), Hub> = IndexMap::new();
    for (index, aggregate) in scene.aggregates.iter().enumerate() {
        let lines = aggregate.edges.iter().filter_map(|&edge| {
            let drawn = scene.graph.edges.get(edge)?;
            is_drawn(scene, drawn).then_some(Member {
                edge,
                source: drawn.source,
                target: drawn.target,
            })
        });
        let lines: Vec<Member> = lines.collect();
        let [first, _, ..] = lines.as_slice() else {
            continue;
        };
        let outline = |frame: &usize| scene.outlines.get(*frame).is_some_and(Option::is_some);
        let frame = aggregate.frame.filter(outline);
        let inner = ports.direction_in(aggregate.point_range);
        let outer = match frame {
            Some(_) => ports.direction_in(ports.range_between(first.source, first.target)),
            None => inner,
        };
        let key = (aggregate.sources.as_slice(), frame, aggregate.point_range);
        let hub = hubs.entry(key).or_insert(Hub {
            aggregates: Vec::new(),
            lines: Vec::new(),
            frame,
            inner,
            outer,
        });
        hub.aggregates.push(index);
        hub.lines.extend(lines);
    }
    hubs.into_values().collect()
}

/// 合流の線の道を決めて space に入れる。edges は描く線の全部で、まとまりの番号と、同じ行き先へ入るほかの矢印を見る
pub(super) fn join_lines(
    ports: &Ports,
    space: &mut Space,
    budget: &mut Budget,
    hubs: &[Hub],
    edges: &[DrawnEdge],
    detours: &Detours,
) -> Joined {
    let mut joined = Joined::default();
    if hubs.is_empty() {
        return joined;
    }
    let bundle_of: QuickMap<usize, u32> = edges
        .iter()
        .map(|drawn| (drawn.index, drawn.bundle))
        .collect();
    let mut sites: Vec<Site> = Vec::new();
    for hub in hubs {
        match Site::new(ports, space, hub) {
            Some(site) => sites.push(site),
            // 端の座標が数でないか、桁が大きすぎる線は、集めずに引く
            None => joined.routes.extend(apart(ports, hub)),
        }
    }
    joined.heights = level_entries(ports, space, &mut sites, edges);
    order_in_frames(&mut sites);
    for site in &mut sites {
        let mut shortage = site.stand(ports, space);
        let bundle = bundle_of.get(&site.hub.lines[0].edge).copied();
        let routes = site.routes(space, budget, bundle.unwrap_or(0), detours);
        if shortage.is_none() && routes.iter().any(|(_, route)| route.forced) {
            shortage = site.shortage_left(ports, space);
        }
        joined.shortages.extend(shortage);
        joined.routes.extend(routes);
        joined.hubs.push(site.placed(ports));
    }
    joined
}

/// 並べ終えた線に丸の番号を入れ、丸の一覧を作る。moved は、並べたあとの集める線の場所 (線の番号ごと)
pub(super) fn finish_joins(
    hubs: &[PlacedHub],
    moved: &QuickMap<usize, f64>,
    lines: &mut [RoutedLine],
) -> Vec<RoutedJoin> {
    let numbered = lines.iter().enumerate();
    let place_of: QuickMap<usize, usize> = numbered
        .filter_map(|(place, line)| Some((line.edge?, place)))
        .collect();
    let joins = hubs.iter().map(|hub| {
        let mut point = hub.point;
        if let Some(axis) = hub.moves_along {
            // 丸と同じ高さから来る線は集める線を持たないので、動いた線があれば、その場所
            let places = hub.lines.iter().filter_map(|line| moved.get(&line.edge));
            if let Some(&at) = places.copied().find(|&at| at != axis.get(point)).as_ref() {
                point = axis.point(at, axis.other().get(point));
            }
        }
        let gathered = on_all_lines(hub, &place_of, lines, point);
        let points_of = hub.lines.iter().filter_map(|line| {
            let &place = place_of.get(&line.edge)?;
            Some((line.source, lines[place].points.as_slice()))
        });
        point = met_sooner(points_of, gathered);
        let mut lines_in = Vec::new();
        let mut out_of: IndexMap<u32, usize> = IndexMap::new();
        for member in &hub.lines {
            let Some(&place) = place_of.get(&member.edge) else {
                continue;
            };
            let line = &mut lines[place];
            line.join_at = pass_through(line, point)
                .or_else(|| hub.moves_along.and_then(|axis| turn_at(line, axis, point)));
            lines_in.push(place);
            let first = out_of.entry(member.target).or_insert(place);
            *first = place.min(*first);
        }
        lines_in.sort_unstable();
        let mut lines_out: Vec<usize> = out_of.into_values().collect();
        lines_out.sort_unstable();
        let points_of = hub.lines.iter().filter_map(|line| {
            let line_in = &lines[*place_of.get(&line.edge)?];
            Some((line.source, line_in.points.get(..=line_in.join_at?)?))
        });
        let [x_anchor, y_anchor] = hub.anchors_at(gathered, point, points_of);
        RoutedJoin {
            point,
            x_anchor,
            y_anchor,
            lines_in,
            lines_out,
            aggregates: hub.aggregates.clone(),
        }
    });
    joins.collect()
}

/// 枠の中で行き先の高さへ寄せる線を、枠の中身と一緒に動かす
pub(super) fn anchor_turns(hubs: &[PlacedHub], joins: &[RoutedJoin], lines: &mut [RoutedLine]) {
    for (hub, join) in hubs.iter().zip(joins) {
        let Some((axis, at, anchor)) = hub.turn else {
            continue;
        };
        for &place in &join.lines_in {
            let RoutedLine {
                points,
                anchors,
                join_at: Some(from),
                ..
            } = &mut lines[place]
            else {
                continue;
            };
            let runs = points.windows(2).zip(anchors).skip(*from);
            for (pair, own) in runs {
                let run = Run::between(pair[0], pair[1]);
                if run.axis == axis && run.at == at {
                    *own = Some(anchor);
                }
            }
        }
    }
}

// 並べる計算で丸のまわりの線が動いて、丸がどれかの線から外れたときは、全部の線が通る角のうち、いちばん近い所
fn on_all_lines(
    hub: &PlacedHub,
    place_of: &QuickMap<usize, usize>,
    lines: &[RoutedLine],
    point: Point,
) -> Point {
    let places = hub.lines.iter().filter_map(|line| place_of.get(&line.edge));
    let through: Vec<&[Point]> = places
        .map(|&place| lines[place].points.as_slice())
        .collect();
    let is_shared = |point: Point| through.iter().all(|points| is_on(points, point));
    if is_shared(point) {
        return point;
    }
    let distance = |corner: Point| (corner[0] - point[0]).abs() + (corner[1] - point[1]).abs();
    let corners = through.iter().flat_map(|points| points.iter().copied());
    corners
        .filter(|&corner| is_shared(corner))
        .min_by(|&a, &b| distance(a).total_cmp(&distance(b)))
        .unwrap_or(point)
}

fn is_on(points: &[Point], point: Point) -> bool {
    points.windows(2).any(|pair| {
        let run = Run::between(pair[0], pair[1]);
        let along = run.axis.get(point);
        run.axis.other().get(point) == run.at && run.span[0] <= along && along <= run.span[1]
    })
}

// 点の列に丸を入れて、その番号を返す。線の上に丸がなければ None
fn pass_through(line: &mut RoutedLine, point: Point) -> Option<usize> {
    if let Some(at) = line.points.iter().position(|&known| known == point) {
        return Some(at);
    }
    let segment = line.points.windows(2).position(|pair| {
        let run = Run::between(pair[0], pair[1]);
        let along = run.axis.get(point);
        run.axis.other().get(point) == run.at && run.span[0] < along && along < run.span[1]
    })?;
    line.points.insert(segment + 1, point);
    line.anchors.insert(segment, None);
    Some(segment + 1)
}

// 丸を通らない線に、集める線の上を丸まで行って戻る所を足す。行き先が両側に分かれる丸では、並べる計算で動いた線が、
// 丸に着く前に行き先のほうへ曲がることがある。そこはほかの線が通っているので、見た目は変わらない
fn turn_at(line: &mut RoutedLine, axis: Axis, point: Point) -> Option<usize> {
    let is_gathered = |corner: &&Point| axis.get(**corner) == axis.get(point);
    let mut corners = line.points.iter().enumerate();
    let (at, &corner) = corners.find(|(_, corner)| is_gathered(corner))?;
    let goes_on = corners.next().is_some_and(|(_, next)| is_gathered(&next));
    line.points.insert(at + 1, point);
    line.anchors.insert(at, None);
    if !goes_on {
        line.points.insert(at + 2, corner);
        line.anchors.insert(at + 1, None);
    }
    Some(at + 1)
}

fn apart(ports: &Ports, hub: &Hub) -> Vec<(usize, Route)> {
    let lines = hub.lines.iter().filter_map(|line| {
        let from = ports.exit_of(line.source, hub.outer)?;
        let to = ports.entry_of(line.target, hub.outer, true)?;
        let route = Route::given_up(from, to, Axis::of(hub.outer), false);
        Some((line.edge, route))
    });
    lines.collect()
}

// 合流の行き先へ矢印が入る高さ。同じ行き先へ入るほかの矢印と一緒に、小さな段をなくす
fn level_entries(
    ports: &Ports,
    space: &Space,
    sites: &mut [Site],
    edges: &[DrawnEdge],
) -> QuickMap<Entry, f64> {
    let mut heights: QuickMap<Entry, f64> = QuickMap::default();
    let mut courses: Vec<(usize, Course)> = Vec::new();
    let mut arrows_into: QuickMap<u32, usize> = QuickMap::default();
    for drawn in edges.iter().filter(|drawn| has_arrow(drawn.edge.kind)) {
        *arrows_into.entry(drawn.edge.target).or_default() += 1;
    }
    for site in sites.iter() {
        for goal in site.goals.iter().filter(|goal| goal.end.is_usual(site.out)) {
            heights.insert((goal.target, site.out), site.out.other().get(goal.to));
            // ほかの矢印も入る行き先では、丸を元の項目の高さへ移すと、ほかの矢印がその項目の線の上に重なる
            let own = site.hub.lines.iter();
            let own = own.filter(|line| line.target == goal.target).count();
            let is_alone = arrows_into.get(&goal.target) == Some(&own);
            let course = site.straight_to(space, goal, is_alone);
            courses.extend(course.map(|course| (goal.edge, course)));
        }
    }
    for drawn in edges {
        if drawn.hub.is_none()
            && has_arrow(drawn.edge.kind)
            && let Some((sides, course)) = course_of(ports, drawn)
            && sides.enters_ahead()
            && heights.contains_key(&(course.ends.target, course.axis))
        {
            courses.push((drawn.index, course));
        }
    }
    courses.sort_by_key(|&(index, _)| index);
    let mut courses: Vec<Course> = courses.into_iter().map(|(_, course)| course).collect();
    level_steps(ports, space, &mut courses, &QuickMap::default());
    for course in &courses {
        let height = course.axis.other().get(course.to);
        heights.insert((course.ends.target, course.axis), height);
    }
    for site in sites {
        for goal in &mut site.goals {
            if goal.end.is_usual(site.out)
                && let Some(&height) = heights.get(&(goal.target, site.out))
            {
                goal.to = site.out.point(site.out.get(goal.to), height);
            }
        }
        site.settle_height();
    }
    heights
}

// 同じ枠の同じ側に集める丸の順を決める。内側ほど、行き先が集める線から遠い。枠を出てから高さを変えるものは、いちばん外側。
// この順なら、枠の中で寄せる線どうしは、枠の外で交わらない
fn order_in_frames(sites: &mut [Site]) {
    let mut groups: IndexMap<(usize, Axis), Vec<usize>> = IndexMap::new();
    for (index, site) in sites.iter().enumerate() {
        if let Some(frame) = site.hub.frame {
            groups.entry((frame, site.inn)).or_default().push(index);
        }
    }
    for mut group in groups.into_values() {
        let reach = |index: &usize| {
            let site = &sites[*index];
            let is_beyond = site
                .goals
                .iter()
                .any(|goal| !site.is_level_with_frame(goal));
            (is_beyond, site.farthest_goal())
        };
        let keys: QuickMap<usize, (bool, f64)> =
            group.iter().map(|index| (*index, reach(index))).collect();
        group.sort_by(|a, b| {
            let [one, other] = [keys[a], keys[b]];
            one.0
                .cmp(&other.0)
                .then(other.1.total_cmp(&one.1))
                .then(a.cmp(b))
        });
        let count = group.len();
        let inside = group.iter().filter(|index| !keys[index].0).count();
        for (order, index) in group.into_iter().enumerate() {
            sites[index].order = order;
            sites[index].order_outside = order.saturating_sub(inside);
            sites[index].is_alone = count == 1;
        }
    }
}

// 丸から行き先までの道
struct Way {
    points: Vec<Point>,
    // 並べる計算で動かさない所まで
    settled: Vec<Point>,
    back: bool,
    forced: bool,
    over_budget: bool,
}

impl<'h> Site<'h> {
    // ---- 道 ----

    fn routes(
        &mut self,
        space: &mut Space,
        budget: &mut Budget,
        bundle: u32,
        detours: &Detours,
    ) -> Vec<(usize, Route)> {
        let mut ways_in = self.ways_in(space, budget, bundle, detours);
        let mut ways_out: QuickMap<u32, Way> = QuickMap::default();
        for goal in &self.goals {
            space.shunned = self.shunned(detours, |line| line.target == goal.target);
            let way = self.way_to(space, budget, goal, bundle);
            space.shunned.clear();
            let tail = (!way.forced).then_some(ARROW_RUNS);
            space.taken.commit(bundle, &way.points, tail);
            ways_out.insert(goal.target, way);
        }
        let is_settled = self.enclosure.is_none()
            && ways_in.iter().all(|(_, is_clear)| *is_clear)
            && ways_out.values().all(|way| !way.forced);
        if is_settled {
            let mut gathered: Vec<_> = ways_in.iter_mut().map(|(points, _)| points).collect();
            let mut onward: Vec<_> = ways_out.values_mut().map(|way| &mut way.points).collect();
            if let Some(point) = merge_early(&mut gathered, &mut onward) {
                self.point = point;
            }
        }
        self.lines_through(&ways_in, &ways_out)
    }

    // 元の項目ごとの、集める線までの点の列と、物をよけられたか。まっすぐ行けない項目が集める線へ入る高さで、集約点も動かす
    fn ways_in(
        &mut self,
        space: &mut Space,
        budget: &mut Budget,
        bundle: u32,
        detours: &Detours,
    ) -> Vec<(Vec<Point>, bool)> {
        let mut ways_in: Vec<(Vec<Point>, bool)> = Vec::new();
        for origin in &self.origins {
            let points = self.gathered(origin).to_vec();
            let ends = self.ends_from(origin);
            let shunned = self.shunned(detours, |line| line.source == origin.source);
            let is_clear = !origin.is_beyond
                && space.all_clear(&points, &ends)
                && runs_of(&points).all(|run| shunned_cost(&shunned, &run) == 0.0);
            if is_clear {
                space.taken.commit(bundle, &points, None);
            }
            ways_in.push((points, is_clear));
        }
        let mut tracks: Vec<f64> = Vec::new();
        for (origin, (points, is_clear)) in self.origins.iter().zip(&mut ways_in) {
            if *is_clear {
                continue;
            }
            space.shunned = self.shunned(detours, |line| line.source == origin.source);
            let around = self.around(space, budget, origin, bundle, &tracks);
            space.shunned.clear();
            if let Some((height, found)) = around {
                space.taken.commit(bundle, &found, None);
                tracks.push(height);
                (*points, *is_clear) = (found, true);
            }
        }
        if !tracks.is_empty() {
            let across = self.inn.other();
            let known = self.point;
            let entries = ways_in.iter().filter(|(_, is_clear)| *is_clear);
            let entries = entries.filter_map(|(points, _)| points.iter().nth_back(1));
            self.meet_at(entries.map(|&point| across.get(point)));
            if known != self.point {
                space.taken.commit(bundle, &[known, self.point], None);
            }
            for (points, _) in &mut ways_in {
                points.pop();
                points.push(self.point);
            }
        }
        ways_in
    }

    // この丸の線のうち、is_through の線が、なるべく通らない所
    fn shunned(&self, detours: &Detours, is_through: impl Fn(&Member) -> bool) -> Vec<Shunned> {
        let lines = self.hub.lines.iter().filter(|line| is_through(line));
        detours.of(lines.map(|line| line.edge))
    }

    // 元の項目と行き先の組ごとに、集める線までの道と、その先の道をつないだ線
    fn lines_through(
        &self,
        ways_in: &[(Vec<Point>, bool)],
        ways_out: &QuickMap<u32, Way>,
    ) -> Vec<(usize, Route)> {
        let place_of = self.origins.iter().enumerate();
        let place_of: QuickMap<u32, usize> = place_of
            .map(|(place, origin)| (origin.source, place))
            .collect();
        let lines = self.hub.lines.iter().filter_map(|line| {
            let way = ways_out.get(&line.target)?;
            let &place = place_of.get(&line.source)?;
            let (gathered, is_clear) = &ways_in[place];
            let origin = &self.origins[place];
            let lead = origin.lead.as_slice();
            let goal = self.goals.iter().find(|goal| goal.target == line.target)?;
            let link = &goal.end.link;
            let joined = |rest: &[Point]| [lead, gathered.as_slice(), rest].concat();
            let mut points = joined(&way.points);
            points.extend(link.iter().rev());
            let settled_runs = match self.enclosure {
                Some(_) => simplify(&joined(&way.settled)).len().saturating_sub(1),
                None => lead.len(),
            };
            let last = if link.is_empty() {
                usize::MAX
            } else {
                simplify(&points).len().saturating_sub(1 + link.len())
            };
            let route = Route {
                back: way.back || origin.is_beyond,
                forced: way.forced || !is_clear,
                over_budget: way.over_budget,
                movable: settled_runs..last,
                squeezed: usize::from(!link.is_empty()),
                is_gated: goal.end.gate().is_some(),
                gather: self.gather.map(|(gather, _)| gather),
                ..Route::open([*points.first()?, *points.last()?], points, self.out)
            };
            Some((line.edge, route))
        });
        lines.collect()
    }

    // まっすぐ集める線へ行けない元の項目の道と、集める線へ入る高さ。両側のいちばん近い空きから入るもののうち、短いほう。
    // 行き先より先にある項目は、項目か行き先のすぐ隣を、逆へ戻って入る。
    // 同じ丸のほかの項目がもう通っている高さ (tracks) があれば、すぐ隣に並べずに重ねる
    fn around(
        &self,
        space: &Space,
        budget: &mut Budget,
        origin: &Origin,
        bundle: u32,
        tracks: &[f64],
    ) -> Option<(f64, Vec<Point>)> {
        let across = self.inn.other();
        let [exit, point] = [origin.exit, self.point].map(|point| across.get(point));
        let near_goal = origin.is_beyond.then(|| across.get(self.goals[0].to));
        let nearby = [Some(exit), near_goal].into_iter().flatten();
        let sides = nearby.flat_map(|from| self.free_heights(space, origin, from));
        let mut entered = |height: f64| {
            let points = self.entered_at(space, budget, origin, bundle, height)?;
            let runs = runs_of(&points);
            let length = runs.map(|run| run.length() + shunned_cost(&space.shunned, &run));
            Some((length.sum::<f64>(), height, points))
        };
        // 道の長さ (重ねるものは割り引く)、高さ、道
        let mut found: Vec<(f64, f64, Vec<Point>)> = Vec::new();
        for height in sides {
            let level = self.level_past_crowd(space, origin, bundle, height);
            let past_crowd = level.and_then(&mut entered).map(|(length, level, points)| {
                // 丸まで戻る分は、どちらから入っても丸の先で通る所なので、長さに数えない
                let back = (level - point).abs() + (level - height).abs() - (height - point).abs();
                (length - back, level, points)
            });
            found.extend(past_crowd.or_else(|| entered(height)));
        }
        for &height in tracks {
            if self.free_heights(space, origin, height)[0] == height {
                let shared = entered(height);
                found.extend(
                    shared.map(|(length, at, points)| (length - 2.0 * LINE_GAP, at, points)),
                );
            }
        }
        if found.is_empty() {
            // 集める線に物が乗っていて、両側のどちらからも丸へ着けないときは、丸へ直に入る
            found.extend(entered(point));
        }
        let best = found
            .into_iter()
            .reduce(|best, other| if other.0 < best.0 { other } else { best });
        best.map(|(_, height, points)| (height, points))
    }

    // 高さ height から集める線へ入って丸まで行く道。丸まで空いていないか、道がなければ None
    fn entered_at(
        &self,
        space: &Space,
        budget: &mut Budget,
        origin: &Origin,
        bundle: u32,
        height: f64,
    ) -> Option<Vec<Point>> {
        let ends = self.ends_from(origin);
        let to = self.inn.point(self.inn.get(self.point), height);
        if !space.all_clear(&[to, self.point], &ends) {
            return None;
        }
        let course = Course {
            bundle,
            ends: Ends { at: to, ..ends },
            from: origin.exit,
            to,
            axis: self.inn,
            start: Heading::ahead(self.inn),
            end: Heading {
                axis: self.inn,
                sign: if origin.is_beyond { -1.0 } else { 1.0 },
            },
            exit_run: EXIT_RUN,
            entry_runs: [PLAIN_RUN; 2],
            can_go_back: origin.is_beyond,
            within: Space::EVERYWHERE,
            gate: None,
        };
        let mut points = find_path(space, &course, budget).points?;
        points.push(self.point);
        Some(points)
    }

    // 行き先の高さへ寄る途中の height から行き先の高さまでが、ほかの線のすぐ隣ばかりのときに、代わりに入る行き先の高さ。
    // そこも空いていなければ None
    fn level_past_crowd(
        &self,
        space: &Space,
        origin: &Origin,
        bundle: u32,
        height: f64,
    ) -> Option<f64> {
        let across = self.inn.other();
        let goal = self.goals.first().filter(|_| self.inn == self.out)?;
        let [from, level] = [origin.exit, goal.to].map(|point| across.get(point));
        let is_crowded = |height: f64| {
            let ends = [origin.exit, self.point].map(|point| self.inn.get(point));
            let [start, end] = ends.map(|at| self.inn.point(at, height));
            let near = LINE_GAP - TOLERANCE;
            let beside = space
                .taken
                .length_beside(bundle, &Run::between(start, end), near);
            beside > 0.0
        };
        let is_between = from.min(level) <= height && height <= from.max(level);
        let is_free = self.free_heights(space, origin, level)[0] == level;
        if !is_between || !is_free || is_crowded(level) {
            return None;
        }
        // 並べる計算が、行き先の高さの線とほかの線の両方から離せる所が途中にあれば、任せる
        let step = LINE_GAP / 4.0;
        let steps = ((level - height).abs() - LINE_GAP) / step;
        let toward = step * (level - height).signum();
        let mut places = (0..=steps.max(0.0) as usize).map(|step| height + toward * step as f64);
        places.all(is_crowded).then_some(level)
    }

    // 丸から行き先まで。決まった形で行けなければ、枠を出た所か丸から探す
    fn way_to(&self, space: &mut Space, budget: &mut Budget, goal: &Goal, bundle: u32) -> Way {
        let across = self.out.other();
        let [own, height] = [self.point, goal.to].map(|point| across.get(point));
        let [_, least] = ARROW_RUNS;
        let last = self.out.get(goal.to) - least + TOLERANCE;
        let is_level = (own - height).abs() <= SAME_HEIGHT;
        let is_inside = is_level || self.is_level_with_frame(goal);
        // 枠を出て、ほかの線が辺に沿って通れるだけ離れた所
        let outside = self.enclosure.as_ref().map(|enclosure| {
            let [_, edge] = sides(self.out, &enclosure.outline);
            let [wide, _] = FRAME_GAPS;
            edge + wide + LINE_GAP * self.order_outside as f64
        });
        let turning = match outside {
            Some(outside) if !is_inside => outside,
            _ => self.turning_at(),
        };
        let turned = if is_level {
            vec![self.point]
        } else {
            vec![
                self.point,
                self.out.point(turning, own),
                self.out.point(turning, height),
            ]
        };
        let mut points = turned.clone();
        points.push(goal.to);
        let ends = self.ends_to(goal);
        // ふつうと違う辺から入る行き先には、寄せても着けない
        let is_usual = goal.end.is_usual(self.out);
        let is_inside = is_inside && is_usual;
        let is_shunned = runs_of(&points).any(|run| shunned_cost(&space.shunned, &run) > 0.0);
        if is_usual && turning <= last && !is_shunned && space.all_clear(&points, &ends) {
            return Way {
                settled: points.clone(),
                points,
                back: false,
                forced: false,
                over_budget: false,
            };
        }
        // 枠の中の形は変えずに、枠を出た所から探す。枠がないか、そこまでに物があれば、丸から
        let left = outside.map(|outside| {
            let mut settled = if is_inside { turned } else { vec![self.point] };
            let level = if is_inside { height } else { own };
            settled.push(self.out.point(outside, level));
            settled
        });
        let settled = left
            .filter(|settled| space.all_clear(settled, &ends))
            .unwrap_or_else(|| vec![self.point]);
        let from = settled.last().copied().unwrap_or(self.point);
        let found = relation_line(space, &self.course(goal, from, bundle), budget);
        Way {
            points: [settled.as_slice(), &found.points].concat(),
            settled,
            back: found.back,
            forced: found.forced,
            over_budget: found.over_budget,
        }
    }
}
