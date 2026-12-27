// 矩形の索引。配置したノードや枠の並びから、ある場所にかかりうるものだけを取り出す。
// 近い矩形を束ねた外接の箱を段に積み、場所にかからない箱の中は見ない。箱は広めに答えるので、
// 本当にかかるかは呼ぶ側が元の式で確かめる。答えは並びの順なので、端から順に調べたのと同じ順で確かめられる
use crate::types::Rect;

// 1 つの箱に束ねる数
const BUNDLE: usize = 8;

/// 足し引きの丸めが、重なりの許容 (0.5) より十分に小さい座標の上限
pub(super) const LARGEST_EXACT: f64 = 1e9;

/// 横と縦の範囲
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Extent {
    pub across: [f64; 2],
    pub down: [f64; 2],
}

impl Extent {
    pub const EVERYWHERE: Extent = Extent {
        across: [f64::NEG_INFINITY, f64::INFINITY],
        down: [f64::NEG_INFINITY, f64::INFINITY],
    };

    /// 矩形の 4 辺を含む範囲
    pub fn of(rect: &Rect) -> Extent {
        Extent::between(
            [rect.x, rect.x + rect.width],
            [rect.y, rect.y + rect.height],
        )
    }

    /// 左右の辺と上下の辺を含む範囲。大きさが負なら右と左、上と下が入れ替わるので、小さいほうから取る。
    /// min と max は数でない辺を捨てるので、そういう辺があれば、どこにでもかかるものとする
    pub fn between(across: [f64; 2], down: [f64; 2]) -> Extent {
        if across.iter().chain(&down).any(|edge| edge.is_nan()) {
            return Extent::EVERYWHERE;
        }
        let ascending = |[a, b]: [f64; 2]| [a.min(b), a.max(b)];
        Extent {
            across: ascending(across),
            down: ascending(down),
        }
    }

    /// 辺が触れるだけでも真。数でない辺があれば、調べる側に倒して真
    pub fn meets(&self, other: &Extent) -> bool {
        let apart = |a: [f64; 2], b: [f64; 2]| a[1] < b[0] || b[1] < a[0];
        !(apart(self.across, other.across) || apart(self.down, other.down))
    }

    pub fn union(&self, other: &Extent) -> Extent {
        let both = |a: [f64; 2], b: [f64; 2]| [a[0].min(b[0]), a[1].max(b[1])];
        Extent {
            across: both(self.across, other.across),
            down: both(self.down, other.down),
        }
    }

    // 座標の桁が大きいものと数でないものは、どこを調べるときにも確かめる
    pub fn or_everywhere(self) -> Extent {
        let exact = [self.across, self.down]
            .iter()
            .flatten()
            .all(|edge| edge.abs() < LARGEST_EXACT);
        if exact { self } else { Extent::EVERYWHERE }
    }

    fn center(&self) -> [f64; 2] {
        [
            (self.across[0] + self.across[1]) / 2.0,
            (self.down[0] + self.down[1]) / 2.0,
        ]
    }
}

/// 索引を上から開いていくときの 1 か所
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Spot {
    /// 束ねた箱 (段と、段の中の位置)
    Bundle(usize, usize),
    /// 元の並びの添字
    Item(usize),
}

pub(super) struct RectIndex {
    // 近いものが続くように並べた、元の並びの添字
    order: Vec<usize>,
    // 0 段目は order と同じ並びの範囲、その上の段は、下の段の BUNDLE 個ごとの外接
    levels: Vec<Vec<Extent>>,
}

impl RectIndex {
    pub fn new(extents: impl Iterator<Item = Extent>) -> RectIndex {
        let mut items: Vec<(usize, Extent, [f64; 2])> = extents
            .map(Extent::or_everywhere)
            .enumerate()
            .map(|(index, extent)| (index, extent, extent.center()))
            .collect();
        // 横の位置で縦長の帯に分け、帯の中を縦の位置で並べる。帯の幅は、束が正方形に近くなる数にする
        items.sort_by(|a, b| a.2[0].total_cmp(&b.2[0]));
        let bundles = items.len().div_ceil(BUNDLE);
        let strips = (bundles as f64).sqrt().ceil() as usize;
        let strip = bundles.div_ceil(strips.max(1)).max(1) * BUNDLE;
        for part in items.chunks_mut(strip) {
            part.sort_by(|a, b| a.2[1].total_cmp(&b.2[1]));
        }
        let order = items.iter().map(|(index, _, _)| *index).collect();
        let mut levels: Vec<Vec<Extent>> =
            vec![items.into_iter().map(|(_, extent, _)| extent).collect()];
        while let Some(last) = levels.last().filter(|last| last.len() > 1) {
            let above = last
                .chunks(BUNDLE)
                .filter_map(|part| part.iter().copied().reduce(|a, b| a.union(&b)))
                .collect();
            levels.push(above);
        }
        RectIndex { order, levels }
    }

    /// いちばん上の箱と、その範囲。空の索引にはない
    pub fn top(&self) -> Option<(Spot, &Extent)> {
        let level = self.levels.len() - 1;
        let extent = self.levels[level].first()?;
        Some((self.spot(level, 0), extent))
    }

    /// 箱の中の、1 つ下の段の箱か矩形と、その範囲
    pub fn inside(&self, level: usize, at: usize) -> impl Iterator<Item = (Spot, &Extent)> {
        let below = level - 1;
        let bundle = self.levels[below].iter().enumerate();
        bundle
            .skip(at * BUNDLE)
            .take(BUNDLE)
            .map(move |(at, extent)| (self.spot(below, at), extent))
    }

    fn spot(&self, level: usize, at: usize) -> Spot {
        if level == 0 {
            Spot::Item(self.order[at])
        } else {
            Spot::Bundle(level, at)
        }
    }

    /// 範囲が test に合うものの添字 (昇順)。test は、合う範囲を含む広い範囲にも必ず合うこと
    pub fn matching(&self, test: impl Fn(&Extent) -> bool) -> Vec<usize> {
        let mut found = Vec::new();
        let top = self.levels.len() - 1;
        let mut pending: Vec<(usize, usize)> =
            (0..self.levels[top].len()).map(|at| (top, at)).collect();
        while let Some((level, at)) = pending.pop() {
            if !test(&self.levels[level][at]) {
                continue;
            }
            match level.checked_sub(1) {
                None => found.push(self.order[at]),
                Some(below) => {
                    let end = ((at + 1) * BUNDLE).min(self.levels[below].len());
                    pending.extend((at * BUNDLE..end).map(|inner| (below, inner)));
                }
            }
        }
        found.sort_unstable();
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Random(u64);

    impl Random {
        fn below(&mut self, limit: u32) -> u32 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((self.0 >> 33) as u32) % limit
        }

        fn edge(&mut self) -> f64 {
            match self.below(200) {
                0 => f64::NAN,
                1 => f64::INFINITY,
                2 => -4e12,
                _ => f64::from(self.below(400)) - 100.0,
            }
        }

        fn size(&mut self) -> f64 {
            match self.below(400) {
                0 => f64::NAN,
                1 => f64::INFINITY,
                2 => f64::NEG_INFINITY,
                _ => f64::from(self.below(60)) - 10.0,
            }
        }

        fn rect(&mut self) -> Rect {
            Rect {
                x: self.edge(),
                y: self.edge(),
                width: self.size(),
                height: self.size(),
            }
        }
    }

    // 端から順に調べて重なるものと、数でない辺を持つものが、答えに全部入っている。
    // 離れているものは、桁の大きいものを除いて入らない
    #[test]
    fn rect_index_finds_every_overlapping_rect_in_order() {
        let mut random = Random(20_261_227);
        let (mut overlapping, mut skipped) = (0, 0);
        for round in 0..600 {
            let rects: Vec<Rect> = (0..random.below(if round % 3 == 0 { 300 } else { 12 }))
                .map(|_| random.rect())
                .collect();
            let index = RectIndex::new(rects.iter().map(Extent::of));
            for _ in 0..20 {
                let area = Extent::of(&random.rect());
                let found = index.matching(|extent| extent.meets(&area));
                assert!(found.windows(2).all(|pair| pair[0] < pair[1]));
                for (at, rect) in rects.iter().enumerate() {
                    let (right, bottom) = (rect.x + rect.width, rect.y + rect.height);
                    let inside = rect.x < area.across[1]
                        && right > area.across[0]
                        && rect.y < area.down[1]
                        && bottom > area.down[0];
                    let unknown = [rect.x, right, rect.y, bottom]
                        .iter()
                        .any(|edge| edge.is_nan());
                    if inside || unknown {
                        overlapping += 1;
                        assert!(found.binary_search(&at).is_ok(), "{rect:?} と {area:?}");
                    }
                }
                skipped += rects.len() - found.len();
            }
        }
        assert!(
            overlapping > 5_000 && skipped > 500_000,
            "{overlapping} と {skipped}"
        );
    }
}
