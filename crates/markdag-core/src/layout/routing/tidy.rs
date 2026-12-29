// 決まった道の点の列の、後始末と検査。

/// 同じ点の続きと、まっすぐ進む途中の点を除く。逆へ戻る点は残す。
/// 長さのない線でも、始点と終点の 2 点は残す
pub(super) fn simplify(points: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let mut kept: Vec<[f64; 2]> = Vec::with_capacity(points.len());
    for &point in points {
        if kept.last() == Some(&point) {
            continue;
        }
        if let [.., before, last] = kept.as_slice()
            && passes(*before, *last, point)
        {
            kept.pop();
        }
        kept.push(point);
    }
    if let ([only], Some(&end)) = (kept.as_slice(), points.last()) {
        return vec![*only, end];
    }
    kept
}

// from から to までまっすぐ進む途中に、at があるか
fn passes(from: [f64; 2], at: [f64; 2], to: [f64; 2]) -> bool {
    let along = |axis: usize| {
        let cross = 1 - axis;
        from[cross] == at[cross]
            && at[cross] == to[cross]
            && (from[axis] <= at[axis]) == (at[axis] <= to[axis])
    };
    along(0) || along(1)
}

/// 描ける点の列か: どの点も有限で、隣り合う 2 点の横か縦がそろい、始点と終点が決めた端から離れていない
pub(super) fn is_drawable(points: &[[f64; 2]], from: [f64; 2], to: [f64; 2], slack: f64) -> bool {
    let near = |point: Option<&[f64; 2]>, end: [f64; 2]| {
        point.is_some_and(|point| {
            let apart = |axis: usize| (point[axis] - end[axis]).abs();
            apart(0) <= slack && apart(1) <= slack
        })
    };
    points.iter().flatten().all(|value| value.is_finite())
        && points
            .windows(2)
            .all(|pair| pair[0][0] == pair[1][0] || pair[0][1] == pair[1][1])
        && near(points.first(), from)
        && near(points.last(), to)
}
