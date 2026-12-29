// もう決まった線の索引。軸と場所ごとに、どのまとまりの線がどこからどこまで通っているかを持つ。
// 同じまとまりの、同じ場所の続きは 1 本につなぐ。交わる線や並ぶ線は、通る範囲にある場所だけを見て数える。
use std::cell::Cell;

use super::numbers::{ARROW_ABOVE, TOLERANCE};
use super::space::{Axis, Bands, Run, runs_of};

// 同じ場所かを見る目盛り。計算の順による丸めの差を消す
const SCALE: f64 = 1024.0;

// 足し引きしてもあふれない、鍵の限り。桁の大きすぎる座標は、どれも同じ鍵になる
const FARTHEST_KEY: i64 = i64::MAX / 8;

/// 目盛りに丸めた座標や長さ
pub(super) fn key_of(value: f64) -> i64 {
    let key = (value * SCALE).round() as i64;
    key.clamp(-FARTHEST_KEY, FARTHEST_KEY)
}

// 線を分ける区画の幅
const CELL: f64 = 64.0;
// 線の並ぶ範囲を引くとき、これより多くの区画をまたぐなら、列の全部を見る
const MOST_LOOKED: i64 = 256;

#[derive(Clone, Copy)]
struct Piece {
    // 場所
    key: i64,
    bundle: u32,
    span: [f64; 2],
}

// 1 つの場所にある、1 つのまとまりの線
struct Place {
    key: i64,
    at: f64,
    // 重なりのない範囲。小さい順
    spans: Vec<[f64; 2]>,
    tails: Vec<Tail>,
}

/// 決まった線の、行き先のすぐ手前。ここで枝分かれすると、どちらの線の三角か分からなくなる
#[derive(Debug, Clone, Copy)]
pub(super) struct Tail {
    /// 始まり。できれば取りたい長さのものと、縮めてよい長さのもの
    pub starts: [f64; 2],
    /// 終わり。三角の先と行き先のノードの間も含む
    pub end: f64,
}

// 範囲 span のうち、もう線のある範囲 spans に入っていない所。spans に付く端は、継ぎ目で交わる線を落とさないよう、少し重ねる
fn uncovered(span: [f64; 2], spans: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let overlap = TOLERANCE * 2.0;
    let mut found = Vec::new();
    let [mut start, end] = span;
    let mut lead = 0.0;
    for &[from, to] in spans {
        if to < start || end < from {
            continue;
        }
        if start < from {
            found.push([start - lead, from + overlap]);
        }
        start = start.max(to);
        lead = overlap;
    }
    if start < end {
        found.push([start - lead, end]);
    }
    found
}

#[derive(Default)]
struct Own {
    // 軸ごとの、場所の順
    places: [Vec<Place>; 2],
    // 軸ごとの、線のある範囲
    bounds: Option<[[f64; 2]; 2]>,
}

pub(super) struct Taken {
    // 軸ごとの、線に沿う向きで区画に分けた、線の全部。列の中は場所の順。同じまとまりの線どうしは重ならない
    pieces: [Bands<Piece>; 2],
    // まとまりの番号の順
    own: Vec<Own>,
    // 問い合わせで見た線分の数。探す量の上限に使う
    looked: Cell<usize>,
}

impl Taken {
    /// count は、図にある物のおよその数
    pub fn new(count: usize) -> Self {
        Taken {
            pieces: [Bands::new(CELL, count), Bands::new(CELL, count)],
            own: Vec::new(),
            looked: Cell::new(0),
        }
    }

    /// まとまり bundle の線を 1 本決める。tail は、行き先の手前の、枝分かれさせない長さ (取りたい長さ、縮めてよい長さ)
    pub fn commit(&mut self, bundle: u32, points: &[[f64; 2]], tail: Option<[f64; 2]>) {
        let index = bundle as usize;
        if self.own.len() <= index {
            self.own.resize_with(index + 1, Own::default);
        }
        let own = &mut self.own[index];
        for run in runs_of(points).filter(|run| run.length() > 0.0) {
            let key = key_of(run.at);
            let axis = run.axis as usize;
            let places = &mut own.places[axis];
            let index = places.partition_point(|place| place.key < key);
            if places.get(index).is_none_or(|place| place.key != key) {
                let place = Place {
                    key,
                    at: run.at,
                    spans: Vec::new(),
                    tails: Vec::new(),
                };
                places.insert(index, place);
            }
            let spans = &mut places[index].spans;
            for span in uncovered(run.span, spans) {
                self.pieces[axis].put(span, |pieces| {
                    let after = pieces.partition_point(|piece| piece.key <= key);
                    pieces.insert(after, Piece { key, bundle, span });
                });
            }
            let mut joined = run.span;
            spans.retain(|span| {
                let apart = span[1] < joined[0] || joined[1] < span[0];
                if !apart {
                    joined = [span[0].min(joined[0]), span[1].max(joined[1])];
                }
                apart
            });
            let after = spans.partition_point(|span| span[0] < joined[0]);
            spans.insert(after, joined);
        }
        for &point in points {
            let bounds = own.bounds.get_or_insert([[point[0]; 2], [point[1]; 2]]);
            for (bound, value) in bounds.iter_mut().zip(point) {
                *bound = [bound[0].min(value), bound[1].max(value)];
            }
        }
        if let ([.., before, end], Some(runs)) = (points, tail) {
            let run = Run::between(*before, *end);
            let [before, end] = [before, end].map(|point| run.axis.get(*point));
            let start = |run: f64| {
                if before <= end {
                    before.max(end - run)
                } else {
                    before.min(end + run)
                }
            };
            let key = key_of(run.at);
            let places = &mut own.places[run.axis as usize];
            if let Ok(index) = places.binary_search_by_key(&key, |place| place.key) {
                let place = &mut places[index];
                let gap = if before <= end {
                    ARROW_ABOVE
                } else {
                    -ARROW_ABOVE
                };
                place.tails.push(Tail {
                    starts: runs.map(start),
                    end: end + gap,
                });
            }
        }
    }

    /// 決まった線のあるまとまりの数
    pub fn bundles(&self) -> usize {
        self.own.len()
    }

    pub fn looked(&self) -> usize {
        self.looked.get()
    }

    fn look(&self, count: usize) {
        self.looked.set(self.looked.get() + count);
    }

    // ---- 同じまとまりの線 ----

    /// まとまり bundle の線のある範囲 (x、y)。まだなければ None
    pub fn bounds_of(&self, bundle: u32) -> Option<[[f64; 2]; 2]> {
        self.own.get(bundle as usize)?.bounds
    }

    /// まとまり bundle の、axis に沿う線分の、もう一方の軸の座標のうち、within の中のもの (小さい順)
    pub fn places_of(
        &self,
        bundle: u32,
        axis: Axis,
        within: [f64; 2],
    ) -> impl DoubleEndedIterator<Item = f64> {
        let own = self.own.get(bundle as usize);
        let places = own.map_or(&[][..], |own| &own.places[axis as usize]);
        let [low, high] = within.map(key_of);
        let first = places.partition_point(|place| place.key < low);
        let last = places.partition_point(|place| place.key <= high);
        places[first..last.max(first)].iter().map(|place| place.at)
    }

    /// 高さ at を axis に沿って通る、まとまり bundle の線の範囲
    pub fn spans_at(&self, bundle: u32, axis: Axis, at: f64) -> &[[f64; 2]] {
        self.place_at(bundle, axis, at)
            .map_or(&[], |place| &place.spans)
    }

    fn place_at(&self, bundle: u32, axis: Axis, at: f64) -> Option<&Place> {
        let places = &self.own.get(bundle as usize)?.places[axis as usize];
        let key = key_of(at);
        let index = places.partition_point(|place| place.key < key);
        places.get(index).filter(|place| place.key == key)
    }

    /// 高さ at を axis に沿って通る線の、行き先のすぐ手前
    pub fn tails_at(&self, bundle: u32, axis: Axis, at: f64) -> &[Tail] {
        self.place_at(bundle, axis, at)
            .map_or(&[], |place| &place.tails)
    }

    /// 線分の途中 (両端を除く) に、同じまとまりの線が直角に付くか
    pub fn is_joined(&self, bundle: u32, run: &Run) -> bool {
        let across = run.axis.other();
        let [low, high] = run.span;
        self.places_of(bundle, across, run.span).any(|at| {
            let spans = self.spans_at(bundle, across, at);
            low + TOLERANCE < at
                && at < high - TOLERANCE
                && spans
                    .iter()
                    .any(|&[from, to]| from - TOLERANCE <= run.at && run.at <= to + TOLERANCE)
        })
    }

    // ---- ほかのまとまりの線 ----

    /// 線分と交わる、ほかのまとまりの線の数。端が触れるだけの線は数えない。
    /// passed は線分の端のうち、線がまっすぐ通り抜けてきた側で、そこにちょうどある線は数える。
    /// 同じまとまりの線の上 (own の範囲) で交わる線は数えない
    pub fn crossings(
        &self,
        bundle: u32,
        run: &Run,
        passed: Option<f64>,
        own: &[[f64; 2]],
    ) -> usize {
        let [low, high] = run.span.map(key_of);
        let passed = passed.map(key_of);
        let across = self.pieces[run.axis.other() as usize].at(run.at);
        // start から end の手前までの場所で交わる線の数
        let between = |start: i64, end: i64| -> usize {
            let mut found = 0;
            for pieces in across {
                let first = pieces.partition_point(|piece| piece.key < start);
                let mut looked = 1;
                for piece in &pieces[first..] {
                    if piece.key >= end {
                        break;
                    }
                    looked += 1;
                    let crosses = piece.bundle != bundle
                        && piece.span[0] + TOLERANCE < run.at
                        && run.at < piece.span[1] - TOLERANCE
                        && ((low < piece.key && piece.key < high) || passed == Some(piece.key));
                    found += usize::from(crosses);
                }
                self.look(looked);
            }
            found
        };
        let mut found = 0;
        let mut start = low;
        for [from, to] in own.iter().map(|span| span.map(key_of)) {
            if from > high {
                break;
            }
            if to < start {
                continue;
            }
            if start < from {
                found += between(start, from);
            }
            start = start.max(to + 1);
        }
        if start <= high {
            found += between(start, high + 1);
        }
        found
    }

    /// axis に沿って span の間を通り、もう一方の軸の座標が within の中にある、ほかのまとまりの数
    pub fn parallels(&self, bundle: u32, axis: Axis, within: [f64; 2], span: [f64; 2]) -> usize {
        let mut found: Vec<u32> = Vec::new();
        self.beside(bundle, axis, within, span, |other, _| {
            if !found.contains(&other) {
                found.push(other);
            }
        });
        found.len()
    }

    /// 線分の near より近くに並ぶ、ほかのまとまりの線の長さの合計
    pub fn length_beside(&self, bundle: u32, run: &Run, near: f64) -> f64 {
        let within = [run.at - near, run.at + near];
        let mut length = 0.0;
        self.beside(bundle, run.axis, within, run.span, |_, shared| {
            length += shared;
        });
        length
    }

    // axis に沿って span の間を通り、もう一方の軸の座標が within の中にある、ほかのまとまりの線分のまとまりと、重なる長さ
    fn beside(
        &self,
        bundle: u32,
        axis: Axis,
        within: [f64; 2],
        span: [f64; 2],
        mut each: impl FnMut(u32, f64),
    ) {
        let [low, high] = within.map(key_of);
        let pieces = &self.pieces[axis as usize];
        let mut look = |pieces: &[Piece]| {
            let first = pieces.partition_point(|piece| piece.key < low);
            let near = pieces[first..].iter().take_while(|piece| piece.key <= high);
            let mut looked = 1;
            for piece in near {
                looked += 1;
                if piece.bundle != bundle
                    && piece.span[0] < span[1] - TOLERANCE
                    && piece.span[1] > span[0] + TOLERANCE
                {
                    let shared = piece.span[1].min(span[1]) - piece.span[0].max(span[0]);
                    each(piece.bundle, shared);
                }
            }
            self.look(looked);
        };
        match pieces.near(span, MOST_LOOKED) {
            Some(near) => near.for_each(&mut look),
            None => pieces.all().for_each(&mut look),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // 継ぎ目のちょうど上を通る線も、足した範囲の線分と交わると数えるため
    #[test]
    fn uncovered_spans_reach_a_little_into_the_ones_already_there() {
        let lap = TOLERANCE * 2.0;
        assert_eq!(
            uncovered([0.0, 20.0], &[[5.0, 8.0], [12.0, 14.0]]),
            [
                [0.0, 5.0 + lap],
                [8.0 - lap, 12.0 + lap],
                [14.0 - lap, 20.0]
            ]
        );
        assert!(uncovered([6.0, 7.0], &[[5.0, 8.0]]).is_empty());
    }
}
