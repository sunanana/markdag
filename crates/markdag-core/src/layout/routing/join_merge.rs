// 合流の線が、丸の手前の道と先の道の触れる所で、早めに 1 本になる計算。
// 丸は、先の道を決める前に置く。先の道が物をよけると、元の項目の線が来た所を戻ったり、横切ったりすることがある。
// そういう線は、丸まで行かずに、触れた所から先の道に入る。
use super::join_sites::Point;
use super::numbers::{ARROW_RUNS, EXIT_RUN};
use super::space::Run;
use super::tidy::simplify;

/// 元の項目から丸までの道と、丸から行き先までの道を、早めに 1 本にする。全部の線がそろう所が変わったら、その所を返す。
/// 出口の先のまっすぐと、行き先の手前のまっすぐは、触れても残す
pub(super) fn merge_early(
    ways_in: &mut [&mut Vec<Point>],
    ways_out: &mut [&mut Vec<Point>],
) -> Option<Point> {
    let [_, arrow] = ARROW_RUNS;
    let trunks = ways_out.iter().map(|way| shortened(&simplify(way), arrow));
    let trunk = trunks.reduce(|one, other| shared_start(&one, &other))?;
    let touches: Vec<(f64, Point)> = ways_in
        .iter()
        .map(|way| {
            let backwards: Vec<Point> = way.iter().rev().copied().collect();
            last_touch(&shortened(&backwards, EXIT_RUN), &trunk)
        })
        .collect::<Option<_>>()?;
    let all = touches.iter().copied();
    let (met, point) = all.reduce(|far, other| if other.0 > far.0 { other } else { far })?;
    if met <= 0.0 {
        return None;
    }
    for (way, (from, touch)) in ways_in.iter_mut().zip(touches) {
        let passed = way.windows(2).position(|pair| is_on(pair, touch))?;
        way.truncate(passed + 1);
        way.push(touch);
        let between = lengths(&trunk).filter(|(length, _)| from < *length && *length < met);
        way.extend(between.map(|(_, corner)| corner));
        way.push(point);
    }
    for way in ways_out {
        let rest = lengths(way).filter(|(length, _)| *length > met);
        let rest: Vec<Point> = rest.map(|(_, corner)| corner).collect();
        **way = [vec![point], rest].concat();
    }
    Some(point)
}

/// 並べ終えた線が、丸 point より手前でもう 1 本になっていれば、その所。lines は、元の項目と、その線の点の列。
/// 並べる計算は線分の場所を変えるので、道を決めるときではなく、並べ終えてから見る
pub(super) fn met_sooner<'l>(
    lines: impl Iterator<Item = (u32, &'l [Point])> + Clone,
    point: Point,
) -> Point {
    let mut sources = lines.clone().map(|(source, _)| source);
    let first = sources.next();
    if !sources.any(|source| Some(source) != first) {
        return point;
    }
    let ways = lines.map(|(_, points)| {
        let reached = points.windows(2).position(|pair| is_on(pair, point))?;
        let back = points[..=reached].iter().rev().copied();
        Some(simplify(
            &[point].into_iter().chain(back).collect::<Vec<_>>(),
        ))
    });
    let ways: Option<Vec<Vec<Point>>> = ways.collect();
    let shared = ways.into_iter().flatten();
    let shared = shared.reduce(|one, other| shared_start(&one, &other));
    shared.and_then(|way| way.last().copied()).unwrap_or(point)
}

// 点と、そこまでの道のり
fn lengths(points: &[Point]) -> impl Iterator<Item = (f64, Point)> {
    let mut length = 0.0;
    let mut last = points.first().copied();
    points.iter().map(move |&point| {
        length += last.map_or(0.0, |last| Run::between(last, point).length());
        last = Some(point);
        (length, point)
    })
}

// 終わりを、曲がらずに length だけ縮めた道。最後のまっすぐがそれより短ければ、その手前の角まで
fn shortened(points: &[Point], length: f64) -> Vec<Point> {
    let mut kept = points.to_vec();
    if let [.., before, last] = kept.as_mut_slice() {
        let run = Run::between(*before, *last);
        let whole = run.axis.get(*last) - run.axis.get(*before);
        let rest = (whole.abs() - length).max(0.0) * whole.signum();
        *last = run.axis.point(run.axis.get(*before) + rest, run.at);
    }
    kept
}

// 同じ点から出る 2 つの道が、一緒に進む所まで
fn shared_start(one: &[Point], other: &[Point]) -> Vec<Point> {
    let mut shared: Vec<Point> = one.first().copied().into_iter().collect();
    for (a, b) in one.windows(2).zip(other.windows(2)) {
        if a == b {
            shared.push(a[1]);
            continue;
        }
        let nearer = [(a[1], b), (b[1], a)];
        let nearer = nearer.into_iter().find(|(end, pair)| is_on(pair, *end));
        shared.extend(nearer.map(|(end, _)| end));
        break;
    }
    shared
}

// way が trunk に触れる所のうち、trunk のいちばん先。trunk の始まりからの道のりと、その点
fn last_touch(way: &[Point], trunk: &[Point]) -> Option<(f64, Point)> {
    let corners: Vec<(f64, Point)> = lengths(trunk).collect();
    let touches = corners.windows(2).rev().find_map(|pair| {
        let [(length, from), (_, to)] = [pair[0], pair[1]];
        let along = way.windows(2).filter_map(|run| touch(run, from, to));
        let along = along.map(|point| (length + Run::between(from, point).length(), point));
        along.reduce(|far, other| if other.0 > far.0 { other } else { far })
    });
    touches.or(corners.first().copied())
}

// 線分 run が、from から to への線分に触れる所のうち、いちばん to に近い点
fn touch(run: &[Point], from: Point, to: Point) -> Option<Point> {
    if is_on(run, to) {
        return Some(to);
    }
    let own = Run::between(run[0], run[1]);
    let line = Run::between(from, to);
    if own.axis == line.axis {
        let distance = |point: &Point| Run::between(*point, to).length();
        let ends = run.iter().copied().filter(|&end| is_on(&[from, to], end));
        return ends.min_by(|a, b| distance(a).total_cmp(&distance(b)));
    }
    let crossing = line.axis.point(own.at, line.at);
    (is_on(run, crossing) && is_on(&[from, to], crossing)).then_some(crossing)
}

fn is_on(pair: &[Point], point: Point) -> bool {
    let run = Run::between(pair[0], pair[1]);
    let along = run.axis.get(point);
    run.axis.other().get(point) == run.at && run.span[0] <= along && along <= run.span[1]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn merged(
        ways_in: &[&[Point]],
        ways_out: &[&[Point]],
    ) -> (Option<Point>, [Vec<Vec<Point>>; 2]) {
        let mut ways = [ways_in, ways_out].map(|ways| {
            let ways = ways.iter().map(|way| way.to_vec());
            ways.collect::<Vec<Vec<Point>>>()
        });
        let [one, other] = &mut ways;
        let mut one: Vec<&mut Vec<Point>> = one.iter_mut().collect();
        let mut other: Vec<&mut Vec<Point>> = other.iter_mut().collect();
        let point = merge_early(&mut one, &mut other);
        (point, ways)
    }

    #[test]
    fn a_way_that_goes_straight_on_stays() {
        let way_in: &[Point] = &[[0.0, 0.0], [20.0, 0.0]];
        let way_out: &[Point] = &[[20.0, 0.0], [20.0, 30.0], [40.0, 30.0]];
        let (point, ways) = merged(&[way_in], &[way_out]);
        assert_eq!(point, None);
        assert_eq!(ways, [vec![way_in.to_vec()], vec![way_out.to_vec()]]);
    }

    #[test]
    fn lines_meet_where_the_way_out_stops_retracing() {
        let above: &[Point] = &[[0.0, 0.0], [20.0, 0.0], [20.0, 10.0]];
        let below: &[Point] = &[[0.0, 40.0], [20.0, 40.0], [20.0, 10.0]];
        let way_out: &[Point] = &[[20.0, 10.0], [20.0, 25.0], [60.0, 25.0]];
        let (point, [ways_in, ways_out]) = merged(&[above, below], &[way_out]);
        assert_eq!(point, Some([20.0, 25.0]));
        assert_eq!(
            ways_in[0],
            [[0.0, 0.0], [20.0, 0.0], [20.0, 10.0], [20.0, 25.0]]
        );
        assert_eq!(
            ways_in[1],
            [[0.0, 40.0], [20.0, 40.0], [20.0, 25.0], [20.0, 25.0]]
        );
        assert_eq!(ways_out[0], [[20.0, 25.0], [60.0, 25.0]]);
    }

    #[test]
    fn lines_meet_before_the_ways_out_part() {
        let way_in: &[Point] = &[[80.0, 0.0], [0.0, 0.0]];
        let near: &[Point] = &[[0.0, 0.0], [30.0, 0.0], [30.0, 10.0]];
        let far: &[Point] = &[[0.0, 0.0], [50.0, 0.0], [50.0, 10.0]];
        let (point, [ways_in, ways_out]) = merged(&[way_in], &[near, far]);
        assert_eq!(point, Some([30.0, 0.0]));
        assert_eq!(simplify(&ways_in[0]), [[80.0, 0.0], [30.0, 0.0]]);
        assert_eq!(ways_out[0], [[30.0, 0.0], [30.0, 10.0]]);
        assert_eq!(ways_out[1], [[30.0, 0.0], [50.0, 0.0], [50.0, 10.0]]);
    }
}
