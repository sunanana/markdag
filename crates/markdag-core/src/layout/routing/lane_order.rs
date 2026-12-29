// 並んで走るレーンの左右の順を、線の交差が少なくなるように決める。
use std::borrow::Cow;
use std::collections::BTreeSet;

use super::lanes::{LOOSEST, Lane};
use super::numbers::{LEAST_LINE_GAP, LINE_GAP, SAME_HEIGHT, SAME_LEVEL, TOLERANCE};
use super::quick_map::QuickMap;

impl Lane {
    /// 付いている高さのうち、角に見えるもの。集める線の途中に付く線は、丸か枝分かれなので角に見えない
    pub fn corners<'l>(&self, heights: &'l [f64]) -> Cow<'l, [f64]> {
        if !self.is_gathering {
            return Cow::Borrowed(heights);
        }
        let is_end = |height: &&f64| self.span.contains(height);
        Cow::Owned(heights.iter().filter(is_end).copied().collect())
    }

    fn can_be_before(&self, other: &Lane) -> bool {
        self.reach[LOOSEST][0] + LEAST_LINE_GAP <= other.reach[LOOSEST][1] + TOLERANCE
    }

    /// other の奥にあると横の線どうしが重なり、手前にあれば重ならないときの、手前へ替えるのに足りない幅
    pub fn missing_before(&self, other: &Lane) -> Option<f64> {
        let is_apart = near_pairs(&self.after, &other.before, SAME_LEVEL) == 0;
        let is_needed = !self.can_be_before(other) && is_apart;
        is_needed.then(|| self.reach[LOOSEST][0] + LINE_GAP - other.reach[LOOSEST][1])
    }

    // other の手前に並べたときの、見た目の悪さ。重い順に、同じ高さの横の線が重なる所、交差、
    // 横の線どうしが線の間隔より近い所、同じ行き先へ集まる線で、下から来るものを上から来るものの手前に置く所
    fn cost_before(&self, other: &Lane) -> i64 {
        if self.bundle == other.bundle {
            return 0;
        }
        let merged = near_pairs(&self.after, &other.before, LEAST_LINE_GAP);
        let level = near_pairs(&self.after, &other.before, SAME_LEVEL);
        let close = near_pairs(&self.after, &other.before, LINE_GAP);
        let crossed = inside(&self.after, other.span) + inside(&other.before, self.span);
        let is_swapped = self.meets_at_goal(other) && self.comes_from_after();
        (merged + level) as i64 * 10_000_000_000
            + crossed as i64 * 100_000
            + close as i64 * 10
            + i64::from(is_swapped)
    }

    /// 同じ行き先へ、行き先の高さの上と下から集まるか。角が同じ高さで続くので、近いと 1 本の線に見える
    pub fn meets_at_goal(&self, other: &Lane) -> bool {
        self.goal.is_some()
            && self.goal == other.goal
            && self.comes_from_after() != other.comes_from_after()
    }

    // 行き先より下 (上から下では右) から来るか
    fn comes_from_after(&self) -> bool {
        self.goal
            .is_some_and(|(_, height)| self.span[0] >= height - SAME_HEIGHT)
    }
}

// どちらか一方の並びでしか動ける幅に入らないときの、入らない並びの悪さ
const IMPOSSIBLE: i64 = 1_000_000_000_000_000;

// 昇順の heights のうち、範囲の内側にあるものの数
fn inside(heights: &[f64], [low, high]: [f64; 2]) -> usize {
    let start = heights.partition_point(|&height| height <= low + SAME_HEIGHT);
    let end = heights.partition_point(|&height| height < high - SAME_HEIGHT);
    end.saturating_sub(start)
}

// 昇順の 2 つの並びから 1 つずつ取った組のうち、差が distance より小さいものの数
pub(super) fn near_pairs(a: &[f64], b: &[f64], distance: f64) -> usize {
    let (few, many) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    few.iter()
        .map(|&height| {
            let start = many.partition_point(|&other| other <= height - distance);
            let end = many.partition_point(|&other| other < height + distance);
            end - start
        })
        .sum()
}

/// 2 本のレーンの、悪さの小さいほうの前後
pub(super) struct Wish {
    first: usize,
    next: usize,
    /// 逆にしたときに増える悪さ。どちらでも同じなら 0
    worse: i64,
}

/// 近くを並んで走る 2 本ずつの、悪さの小さいほうの前後。並べ方を何度試しても変わらない
pub(super) fn wished_orders(lanes: &[Lane], pairs: &[(usize, usize)]) -> Vec<Wish> {
    let wish = |&(a, b): &(usize, usize)| {
        let [one, other] = [&lanes[a], &lanes[b]];
        let mut costs = [one.cost_before(other), other.cost_before(one)];
        match [one.can_be_before(other), other.can_be_before(one)] {
            [true, false] => costs[1] += IMPOSSIBLE,
            [false, true] => costs[0] += IMPOSSIBLE,
            _ => {}
        }
        let worse = costs[1] - costs[0];
        let [first, next] = if worse >= 0 { [a, b] } else { [b, a] };
        Wish {
            first,
            next,
            worse: worse.abs(),
        }
    };
    pairs.iter().map(wish).collect()
}

/// 並べる順。2 本ずつ、wishes の前後にする。どちらでも同じ組は順を決めず、by_place の順に任せる。
/// fixed_pairs は、悪さによらず守る前後。決めた順が輪になる所では、残りのうち、破る順の悪さの合計がいちばん小さいものを先に置く
pub(super) fn fewest_crossings(
    lanes: &[Lane],
    by_place: &[usize],
    wishes: &[Wish],
    fixed_pairs: &[(usize, usize)],
) -> Vec<usize> {
    let place: QuickMap<usize, usize> = by_place
        .iter()
        .enumerate()
        .map(|(place, &lane)| (lane, place))
        .collect();
    let mut later: Vec<Vec<(usize, i64)>> = vec![Vec::new(); by_place.len()];
    let mut waits = vec![0i64; by_place.len()];
    let mut require = |first: usize, next: usize, weight: i64| {
        later[place[&first]].push((place[&next], weight));
        waits[place[&next]] += weight;
    };
    for wish in wishes.iter().filter(|wish| wish.worse > 0) {
        require(wish.first, wish.next, wish.worse);
    }
    for &lane in by_place {
        for &(next, _) in &lanes[lane].followers {
            require(lane, next, IMPOSSIBLE);
        }
    }
    for &(first, next) in fixed_pairs {
        require(first, next, IMPOSSIBLE);
    }
    let mut ready: BTreeSet<(i64, usize)> = waits
        .iter()
        .enumerate()
        .map(|(place, &wait)| (wait, place))
        .collect();
    let mut order = Vec::with_capacity(by_place.len());
    while let Some((_, first)) = ready.pop_first() {
        order.push(by_place[first]);
        for &(next, weight) in &later[first] {
            if ready.remove(&(waits[next], next)) {
                waits[next] -= weight;
                ready.insert((waits[next], next));
            }
        }
    }
    order
}
