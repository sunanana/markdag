// 並びの順が決まったレーンの場所を、左右からの鎖の式で決める。
// 左からの鎖は、左隣から間隔を空けて置ける所の下限、右からの鎖は、右隣から間隔を空けて置ける所の上限。
// 2 つの鎖の間に入らない所だけを、決まりをゆるめ、それでも入らなければ、間隔を詰めて置く。

use super::lanes::Lane;
use super::numbers::{CENTERED_WIDTH, END_GAP, LEAST_LINE_GAP, TOLERANCE};
use super::quick_map::QuickMap;

/// 1 本のレーンが動ける幅と、置きたい所
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LaneSpan {
    pub low: f64,
    pub high: f64,
    pub wanted: f64,
    /// 狭いすき間では、wanted ではなくすき間の真ん中に置くか
    pub centered: bool,
}

/// レーンの場所。apart は (左のレーン、右のレーン、空ける間隔) で、番号は lanes の添字。
/// 入らないレーンがあるか、左右の順が輪になっていれば None
pub fn lane_positions(lanes: &[LaneSpan], apart: &[(usize, usize, f64)]) -> Option<Vec<f64>> {
    let mut waits = vec![0usize; lanes.len()];
    let mut later: Vec<Vec<usize>> = vec![Vec::new(); lanes.len()];
    for &(left, right, _) in apart {
        *waits.get_mut(right)? += 1;
        later.get_mut(left)?.push(right);
    }
    let mut order: Vec<usize> = (0..lanes.len()).filter(|&lane| waits[lane] == 0).collect();
    let mut next = 0;
    while let Some(&lane) = order.get(next) {
        next += 1;
        for &right in &later[lane] {
            waits[right] -= 1;
            if waits[right] == 0 {
                order.push(right);
            }
        }
    }
    if order.len() < lanes.len() {
        return None;
    }
    let mut place = vec![0; lanes.len()];
    for (at, &lane) in order.iter().enumerate() {
        place[lane] = at;
    }
    let spans: Vec<LaneSpan> = order.iter().map(|&lane| lanes[lane]).collect();
    let mut links: Links = vec![Vec::new(); lanes.len()];
    for &(left, right, gap) in apart {
        links[place[right]].push((place[left], gap));
    }
    let at = positions_in_order(&spans, &links, &bounds(&spans, &links))?;
    Some(place.into_iter().map(|place| at[place]).collect())
}

// 並びの順のレーンごとの、左隣の添字と、空ける間隔
type Links = Vec<Vec<(usize, f64)>>;

// 左からの鎖 (下限) と右からの鎖 (上限)
fn bounds(spans: &[LaneSpan], links: &Links) -> [Vec<f64>; 2] {
    let mut low: Vec<f64> = spans.iter().map(|span| span.low).collect();
    let mut high: Vec<f64> = spans.iter().map(|span| span.high).collect();
    for lane in 0..spans.len() {
        for &(left, gap) in &links[lane] {
            low[lane] = low[lane].max(low[left] + gap);
        }
    }
    for lane in (0..spans.len()).rev() {
        for &(left, gap) in &links[lane] {
            high[left] = high[left].min(high[lane] - gap);
        }
    }
    [low, high]
}

fn fits(low: f64, high: f64) -> bool {
    low <= high + TOLERANCE
}

fn positions_in_order(
    spans: &[LaneSpan],
    links: &Links,
    [low, high]: &[Vec<f64>; 2],
) -> Option<Vec<f64>> {
    let mut at: Vec<f64> = Vec::with_capacity(spans.len());
    for (lane, span) in spans.iter().enumerate() {
        if !fits(low[lane], high[lane]) {
            return None;
        }
        let wanted = if span.centered && span.high - span.low <= CENTERED_WIDTH {
            low[lane] / 2.0 + high[lane] / 2.0
        } else {
            span.wanted
        };
        let beside = links[lane].iter().map(|&(left, gap)| at[left] + gap);
        let least = beside.fold(low[lane], f64::max);
        at.push(wanted.max(least).min(high[lane]));
    }
    Some(at)
}

/// 並べ終えたレーン
#[derive(Default)]
pub(super) struct Settled {
    /// 左から順の、レーンの番号と場所
    pub order: Vec<usize>,
    pub at: Vec<f64>,
    /// いちばん詰めても間隔を守れなかった所の数
    pub tight: usize,
    pub shortages: Vec<Shortfall>,
}

/// 決まった間隔では入らなかった並び。どこかを決められなければ空
#[derive(Debug, Clone, Default)]
pub(super) struct Shortfall {
    /// 左から順のレーンの番号
    pub lanes: Vec<usize>,
    /// 足りない幅
    pub missing: f64,
}

/// 左からの順 order のとおりに並べる。入らない所は、そこを通る鎖だけをゆるめる。
/// is_strict なら、順のとおりに並べるだけの幅がないときに、入らない並びを Err で返す。
/// そうでなければ、順を守れない所の間隔をあきらめる
pub(super) fn settle(
    lanes: &[Lane],
    order: &[usize],
    is_strict: bool,
) -> Result<Settled, Shortfall> {
    let mut links = links_between(lanes, order, is_strict).ok_or_else(Shortfall::default)?;
    let mut levels = vec![0usize; order.len()];
    let span_at = |lane: usize, level: usize| {
        let lane = &lanes[order[lane]];
        let [low, high] = lane.reach[level];
        LaneSpan {
            low,
            high,
            wanted: lane.resting(),
            centered: lane.is_centered(),
        }
    };
    let mut spans: Vec<LaneSpan> = (0..order.len()).map(|lane| span_at(lane, 0)).collect();
    let mut is_pinned = vec![false; order.len()];
    let mut settled = Settled {
        order: order.to_vec(),
        ..Settled::default()
    };
    loop {
        let chains = bounds(&spans, &links);
        if let Some(at) = positions_in_order(&spans, &links, &chains) {
            settled.at = at;
            return Ok(settled);
        }
        let [low, high] = chains;
        let mut has_loosened = false;
        for lane in 0..order.len() {
            let last_level = lanes[order[lane]].reach.len() - 1;
            if !fits(low[lane], high[lane]) && !is_pinned[lane] && levels[lane] < last_level {
                levels[lane] += 1;
                spans[lane] = span_at(lane, levels[lane]);
                has_loosened = true;
            }
        }
        if has_loosened {
            continue;
        }
        let Chain { path, gap } = tightest(&spans, &links).ok_or_else(Shortfall::default)?;
        let [Some(&first), Some(&last)] = [path.first(), path.last()] else {
            return Err(Shortfall::default());
        };
        let width = spans[last].high - spans[first].low;
        let gaps = gaps_on(&path, &links);
        let short = Shortfall {
            lanes: path.iter().map(|&lane| order[lane]).collect(),
            missing: gaps.iter().sum::<f64>() - width,
        };
        if gap < 0.0 {
            if is_strict || path.len() < 2 {
                return Err(short);
            }
            // 順を守る幅がない。鎖の終わりの 1 か所だけ、間隔を見ないことにする
            let left = path[path.len().saturating_sub(2)];
            links[last].retain(|&(lane, _)| lane != left);
            settled.tight += 1;
            continue;
        }
        settled.shortages.push(short);
        let start = spans[first].low;
        for (&lane, place) in path.iter().zip(squeezed(&gaps, gap, width)) {
            let span = &mut spans[lane];
            let at = (start + place).max(span.low).min(span.high);
            [span.low, span.high] = [at, at];
            is_pinned[lane] = true;
        }
        let is_too_near = |(pair, gap): &(&[usize], &f64)| {
            **gap > 0.0 && spans[pair[1]].low - spans[pair[0]].low < LEAST_LINE_GAP - TOLERANCE
        };
        settled.tight += path.windows(2).zip(&gaps).filter(is_too_near).count();
        for lane in 0..order.len() {
            if is_pinned[lane] {
                links[lane].retain(|&(left, _)| !is_pinned[left]);
            }
        }
    }
}

// 隣どうしの間隔。線分に沿う範囲を順に塗り重ね、塗る前に見えていたレーンとだけ結ぶ (その奥のレーンとは、間のレーンを通して離れる)。
// 動かないレーンの場所か、同じ線の前後が、順と合わなければ None
fn links_between(lanes: &[Lane], order: &[usize], is_strict: bool) -> Option<Links> {
    let mut links: Links = vec![Vec::new(); order.len()];
    // 塗った範囲 (始まり、終わり、並びの中の番号)。始まりの順で、重ならない
    let mut painted: Vec<(f64, f64, usize)> = Vec::new();
    let mut seen: Vec<usize> = Vec::new();
    let mut parts: Vec<(f64, f64, usize)> = Vec::new();
    for (place, &index) in order.iter().enumerate() {
        let lane = &lanes[index];
        let [start, end] = [lane.span[0] - END_GAP / 2.0, lane.span[1] + END_GAP / 2.0];
        let first = painted.partition_point(|part| part.1 <= start);
        let last = painted.partition_point(|part| part.0 < end).max(first);
        seen.clear();
        seen.extend(painted[first..last].iter().map(|part| part.2));
        seen.sort_unstable();
        seen.dedup();
        for &left in &seen {
            let beside = &lanes[order[left]];
            if beside.is_fixed && lane.is_fixed {
                if is_strict && beside.at > lane.at {
                    return None;
                }
            } else if let Some(gap) = beside.gap_before(lane) {
                links[place].push((left, gap));
            }
        }
        if let Some(&(before, _, who)) = painted[first..last].first()
            && before < start
        {
            parts.push((before, start, who));
        }
        parts.push((start, end, place));
        if let Some(&(_, after, who)) = painted[first..last].last()
            && after > end
        {
            parts.push((end, after, who));
        }
        painted.splice(first..last, parts.drain(..));
    }
    let place_of: QuickMap<usize, usize> = order
        .iter()
        .enumerate()
        .map(|(place, &index)| (index, place))
        .collect();
    for (place, &index) in order.iter().enumerate() {
        for &(next, gap) in &lanes[index].followers {
            match place_of.get(&next) {
                Some(&next) if next > place => links[next].push((place, gap)),
                _ if is_strict => return None,
                _ => {}
            }
        }
    }
    Some(links)
}

// 幅の足りない鎖。path は左から順のレーン、gap は、間隔をこれより広くしなければ入る値 (負なら、間隔なしでも入らない)
struct Chain {
    path: Vec<usize>,
    gap: f64,
}

// いちばん苦しい鎖。間隔の上限を、足りない鎖がなくなるまで下げていき、最後まで足りなかった鎖を返す
fn tightest(spans: &[LaneSpan], links: &Links) -> Option<Chain> {
    let mut found: Option<Chain> = None;
    loop {
        let limit = found.as_ref().map_or(f64::INFINITY, |chain| chain.gap);
        let Some(path) = overrun(spans, links, limit) else {
            return found;
        };
        let [first, last] = [*path.first()?, *path.last()?];
        let gap = shared_gap(&gaps_on(&path, links), spans[last].high - spans[first].low);
        // 丸めの差で下がらなくなったら、そこで終える
        if gap >= limit {
            return found;
        }
        let is_hopeless = gap < 0.0;
        found = Some(Chain { path, gap });
        if is_hopeless {
            return found;
        }
    }
}

// 間隔を limit までに縮めても、いちばん大きくはみ出すレーンへの鎖。はみ出さなければ None
fn overrun(spans: &[LaneSpan], links: &Links, limit: f64) -> Option<Vec<usize>> {
    let mut low: Vec<f64> = Vec::with_capacity(spans.len());
    let mut from: Vec<Option<usize>> = Vec::with_capacity(spans.len());
    let mut worst: Option<(f64, usize)> = None;
    for (lane, span) in spans.iter().enumerate() {
        let mut least = (span.low, None);
        for &(left, gap) in &links[lane] {
            let pushed = low[left] + gap.min(limit);
            if pushed > least.0 {
                least = (pushed, Some(left));
            }
        }
        let over = least.0 - span.high;
        if over > TOLERANCE && worst.is_none_or(|(most, _)| over > most) {
            worst = Some((over, lane));
        }
        low.push(least.0);
        from.push(least.1);
    }
    let mut path = vec![worst?.1];
    while let Some(left) = path.last().and_then(|&lane| from[lane]) {
        path.push(left);
    }
    path.reverse();
    Some(path)
}

// 鎖の隣どうしの、決まった間隔
fn gaps_on(path: &[usize], links: &Links) -> Vec<f64> {
    path.windows(2)
        .map(|pair| {
            let into = links[pair[1]].iter();
            into.filter(|&&(left, _)| left == pair[0])
                .map(|&(_, gap)| gap)
                .fold(0.0, f64::max)
        })
        .collect()
}

// 間隔 gaps の並びを幅 width に入れるための、間隔の上限。広い間隔から先に縮める
fn shared_gap(gaps: &[f64], width: f64) -> f64 {
    let mut ascending = gaps.to_vec();
    ascending.sort_by(f64::total_cmp);
    let (mut rest, mut count) = (width, ascending.len() as f64);
    for gap in ascending {
        if gap * count >= rest {
            return rest / count;
        }
        rest -= gap;
        count -= 1.0;
    }
    rest.min(-TOLERANCE)
}

// 鎖のレーンの、左の端からの場所。間隔が下限を割るときは、下限で並ぶ数だけの所へ重ねる
fn squeezed(gaps: &[f64], limit: f64, width: f64) -> Vec<f64> {
    let steps = gaps.iter().filter(|gap| **gap > 0.0).count();
    let slots = (width / LEAST_LINE_GAP + TOLERANCE).floor() as usize + 1;
    let is_stacked = limit < LEAST_LINE_GAP - TOLERANCE && slots <= steps;
    let mut places = vec![0.0];
    let (mut at, mut step) = (0.0, 0);
    for &gap in gaps {
        at += gap.min(limit);
        step += usize::from(gap > 0.0);
        places.push(match (is_stacked, slots) {
            (false, _) => at.min(width),
            (true, 1) => width / 2.0,
            (true, _) => (step * slots / (steps + 1)) as f64 * width / (slots - 1) as f64,
        });
    }
    if is_stacked && slots == 1 {
        places[0] = width / 2.0;
    }
    places
}

#[cfg(test)]
mod tests {
    use super::*;

    // 幅 6 には、いちばん詰めて 3 本並ぶ。丸めで 6 にわずかに足りなくても、本数は減らない
    #[test]
    fn squeezed_lanes_fill_a_width_that_is_short_only_by_rounding() {
        for width in [6.0, 6.0 - 1e-12] {
            let places = squeezed(&[10.0; 4], 2.0, width);
            for (place, expected) in places.iter().zip([0.0, 0.0, 3.0, 3.0, 6.0]) {
                assert!((place - expected).abs() < 1e-9, "{width}: {places:?}");
            }
        }
    }
}
