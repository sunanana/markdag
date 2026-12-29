// 線から見た枠。通れはするが、値が高くつく所を持つ: 枠の辺に沿う所、関係のない枠の中、枠のラベルの上。
// 辺を直角に横切るのは自由。

use super::nests::Nests;
use super::numbers::{
    ALONG_FRAME, BESIDE_FRAME, LEAST_FRAME_GAP, LINE_GAP, NODE_SIDE, ON_FRAME, OVER_LABEL,
    STRANGE_FRAME, TOLERANCE,
};
use super::quick_map::QuickMap;
use super::space::{Axis, Bands, Ends, Run};
use crate::layout::rect_index::Extent;

// 枠の辺 1 本。at は辺に直角な軸の座標
struct Side {
    at: f64,
    span: [f64; 2],
    zone: usize,
}

impl Side {
    // 線分と並ぶ長さが、横切るだけとは言えないか
    fn is_beside(&self, run: &Run) -> bool {
        self.span[1].min(run.span[1]) - self.span[0].max(run.span[0]) > BESIDE_FRAME
    }
}

// 枠とラベルを分ける区画の幅
const CELL: f64 = 256.0;
// 線分の高さにある物がこれより多ければ、線分に沿う向きの区画で引く。枠が横に長く並ぶ図で、1 本の線が全部の枠を何度も見ないようにする
const MANY: usize = 32;
// 線分に沿う向きで引く、区画の数の上限
const FEW_CELLS: i64 = 2;

// 軸ごとの区画に分けた、矩形の索引。中身は矩形の番号
struct Plots([Bands<usize>; 2]);

impl Plots {
    fn new(extents: &[Extent]) -> Plots {
        Plots([Axis::X, Axis::Y].map(|axis| {
            let mut bands = Bands::new(CELL, extents.len());
            for (index, extent) in extents.iter().enumerate() {
                bands.put(axis.range(extent), |band| band.push(index));
            }
            bands
        }))
    }

    // 線分の近くの矩形の番号。かからない物も混ざる
    fn near(&self, run: &Run) -> impl Iterator<Item = usize> {
        let [band, everywhere] = self.0[run.axis.other() as usize].at(run.at);
        let is_many = band.len() + everywhere.len() > MANY;
        let along = self.0[run.axis as usize].near(run.span, FEW_CELLS);
        let (across, along) = match along.filter(|_| is_many) {
            Some(along) => ([&[][..]; 2], in_order(along)),
            None => ([everywhere, band], Vec::new()),
        };
        across.into_iter().flatten().copied().chain(along)
    }
}

// 列の中身を、重なりを除いて昇順に並べる
fn in_order<'a>(bands: impl Iterator<Item = &'a [usize]>) -> Vec<usize> {
    let mut found: Vec<usize> = bands.flatten().copied().collect();
    found.sort_unstable();
    found.dedup();
    found
}

pub(super) struct Zones {
    // 外側の枠が先
    zones: Vec<Extent>,
    // ノード → 入っている枠
    zones_of: QuickMap<u32, Vec<usize>>,
    labels: Vec<Extent>,
    zone_plots: Plots,
    label_plots: Plots,
    // 辺に沿う軸ごとの、at の昇順
    sides: [Vec<Side>; 2],
    // sides の番号を、辺の範囲の区画に分けたもの
    sides_along: [Bands<usize>; 2],
}

impl Zones {
    pub fn new(nests: &Nests, labels: impl Iterator<Item = Extent>) -> Zones {
        let mut zones: Vec<Extent> = Vec::new();
        let mut zones_of: QuickMap<u32, Vec<usize>> = QuickMap::default();
        for (outline, members) in nests.drawn() {
            for &member in members {
                zones_of.entry(member).or_default().push(zones.len());
            }
            zones.push(Extent::of(outline));
        }
        let sides = [Axis::X, Axis::Y].map(|along| {
            let zones = zones.iter().enumerate();
            let sides = zones.flat_map(|(zone, extent)| {
                let span = along.range(extent);
                let ends = along.other().range(extent);
                ends.map(|at| Side { at, span, zone })
            });
            let mut sides: Vec<Side> = sides.collect();
            sides.sort_by(|a, b| a.at.total_cmp(&b.at));
            sides
        });
        let sides_along = [0, 1].map(|axis| {
            let sides: &Vec<Side> = &sides[axis];
            let mut bands = Bands::new(CELL, sides.len());
            for (index, side) in sides.iter().enumerate() {
                bands.put(side.span, |band| band.push(index));
            }
            bands
        });
        let labels: Vec<Extent> = labels.collect();
        Zones {
            zone_plots: Plots::new(&zones),
            label_plots: Plots::new(&labels),
            zones,
            zones_of,
            labels,
            sides,
            sides_along,
        }
    }

    /// 枠ごとの、その線が出も入りもしないか。どの枠にも出入りするなら、空
    pub fn strangers(&self, ends: &Ends) -> Vec<bool> {
        let mut found = vec![true; self.zones.len()];
        for end in [ends.source, ends.target] {
            for &zone in self.zones_of.get(&end).into_iter().flatten() {
                found[zone] = false;
            }
        }
        if found.contains(&true) {
            found
        } else {
            Vec::new()
        }
    }

    // 線分の通る、出も入りもしない枠。入れ子なら、いちばん外のものだけ
    fn strangers_on(&self, strangers: &[bool], run: &Run) -> Vec<usize> {
        let mut found: Vec<usize> = Vec::new();
        if strangers.is_empty() {
            return found;
        }
        // 外側の枠が先に並んでいる。区画を多くまたぐ枠は、またがない枠の中には入らない
        for zone in self.zone_plots.near(run) {
            let [from, until] = run.axis.range(&self.zones[zone]);
            let is_met = from < run.span[1] && run.span[0] < until;
            let is_inside = |&outer: &usize| {
                [Axis::X, Axis::Y].iter().all(|axis| {
                    let [low, high] = axis.range(&self.zones[outer]);
                    let [from, until] = axis.range(&self.zones[zone]);
                    low <= from && until <= high
                })
            };
            let is_strange = strangers[zone] && is_met && is_across(&self.zones[zone], run);
            if is_strange && !found.iter().any(is_inside) {
                found.push(zone);
            }
        }
        found
    }

    /// 長さに足す値。strangers は、線が出も入りもしない枠。own は、同じまとまりの線がもう通っている所で、そこは半分に数える
    pub fn toll(&self, strangers: &[bool], run: &Run, own: &[[f64; 2]], shared: f64) -> f64 {
        if self.zones.is_empty() && self.labels.is_empty() {
            return 0.0;
        }
        let covered = |[low, high]: [f64; 2]| {
            let within = |[from, until]: [f64; 2]| (until.min(high) - from.max(low)).max(0.0);
            let span = [low.max(run.span[0]), high.min(run.span[1])];
            let length = (span[1] - span[0]).max(0.0);
            let own = own
                .iter()
                .map(|&[from, until]| within([from.max(run.span[0]), until.min(run.span[1])]));
            length - own.sum::<f64>() * (1.0 - shared)
        };
        let strangers = self.strangers_on(strangers, run);
        let inside = strangers
            .iter()
            .map(|&zone| (STRANGE_FRAME - 1.0) * covered(run.axis.range(&self.zones[zone])));
        let beside = self.beside(run, LEAST_FRAME_GAP).map(|side| {
            let weight = if strangers.contains(&side.zone) {
                STRANGE_FRAME
            } else {
                1.0
            };
            let [near, heavy] = ON_FRAME;
            let is_on = (side.at - run.at).abs() < near;
            let along = if is_on { heavy } else { ALONG_FRAME };
            weight * (along - 1.0) * covered(side.span)
        });
        let labels = self.label_plots.near(run).map(|label| &self.labels[label]);
        let labels = labels.filter(|label| is_across(label, run));
        let labels = labels.map(|label| (OVER_LABEL - 1.0) * covered(run.axis.range(label)));
        inside.sum::<f64>() + beside.sum::<f64>() + labels.sum::<f64>()
    }

    // 線分と並んでいて、gap より近い辺
    fn beside(&self, run: &Run, gap: f64) -> impl Iterator<Item = &Side> {
        let sides = &self.sides[run.axis as usize];
        let [low, high] = [run.at - gap + TOLERANCE, run.at + gap - TOLERANCE];
        let first = sides.partition_point(|side| side.at <= low);
        // 座標が大きくて gap が丸めで消えるときは、low と high が同じになる
        let last = sides.partition_point(|side| side.at < high).max(first);
        let [from, until] = run.span;
        let is_many = last - first > MANY;
        let along = self.sides_along[run.axis as usize].near(run.span, FEW_CELLS);
        let (level, along) = match along.filter(|_| is_many) {
            Some(along) => (&sides[..0], in_order(along)),
            None => (&sides[first..last], Vec::new()),
        };
        let is_level = move |index: &usize| (first..last).contains(index);
        let along = along.into_iter().filter(is_level);
        let near = level.iter().chain(along.map(|index| &sides[index]));
        near.filter(move |side| side.span[0] < until && from < side.span[1])
    }

    /// 高さ height を at から end まで axis に沿って進むときに、枠の辺から離れて曲がれる、いちばん近い所。
    /// goal は行き先の高さ。height から goal までの間にある辺だけを見る
    pub fn next_turn(
        &self,
        axis: Axis,
        height: f64,
        goal: f64,
        [at, end]: [f64; 2],
    ) -> Option<f64> {
        let sides = &self.sides[axis.other() as usize];
        let sign = if end >= at { 1.0 } else { -1.0 };
        let is_ahead = |place: f64| (place - at) * sign > 0.0 && (end - place) * sign >= 0.0;
        let [low, high] = [at.min(end) - LEAST_FRAME_GAP, at.max(end) + LEAST_FRAME_GAP];
        let first = sides.partition_point(|side| side.at < low);
        let last = sides.partition_point(|side| side.at <= high);
        let within = [height.min(goal), height.max(goal)];
        let near = sides.get(first..last).into_iter().flatten();
        near.filter(|side| side.span[0] <= within[1] && within[0] <= side.span[1])
            .flat_map(|side| [side.at - LEAST_FRAME_GAP, side.at + LEAST_FRAME_GAP])
            .filter(|&place| is_ahead(place))
            .min_by(|a, b| (a * sign).total_cmp(&(b * sign)))
    }

    /// 点 from から axis に沿って limit まで線を伸ばすときに、枠の辺と並び始める所。並ばなければ limit。
    /// 始めから並んでいる辺は見ない
    pub fn first_beside(&self, axis: Axis, from: [f64; 2], limit: f64) -> f64 {
        let start = axis.get(from);
        let run = Run {
            axis,
            at: axis.other().get(from),
            span: [start.min(limit), start.max(limit)],
        };
        let near = self.beside(&run, LEAST_FRAME_GAP);
        if limit >= start {
            let starts = near.map(|side| side.span[0]).filter(|&at| at >= start);
            starts.fold(limit, f64::min)
        } else {
            let ends = near.map(|side| side.span[1]).filter(|&at| at <= start);
            ends.fold(limit, f64::max)
        }
    }

    /// 線分が枠の辺から gap 離れたまま動ける幅。両側の辺が近すぎれば、その真ん中だけ
    pub fn room(&self, run: &Run, gap: f64) -> [f64; 2] {
        let sides = &self.sides[run.axis as usize];
        let middle = sides.partition_point(|side| side.at < run.at);
        let is_beside = |side: &&Side| side.is_beside(run);
        let before = sides[..middle].iter().rev().find(is_beside);
        let after = sides[middle..].iter().find(is_beside);
        let before = before.map_or(f64::NEG_INFINITY, |side| side.at);
        let after = after.map_or(f64::INFINITY, |side| side.at);
        if after - before < gap * 2.0 {
            return [before / 2.0 + after / 2.0; 2];
        }
        [before + gap, after - gap]
    }

    /// 枠の辺から離れて置く幅が線分のまわりにないときに、置く所。幅 [low, high] を枠の辺で区切った、線分のいる所の真ん中。
    /// 線どうしの間隔より狭ければ、辺から離れて置ける所へ移し、それもなければ、いちばん広い所の真ん中。
    /// 物からの空きは幅に入っているが、枠の辺からの空きは入っていないので、辺からは NODE_SIDE だけ空ける
    pub fn between_sides(&self, run: &Run, [low, high]: [f64; 2]) -> f64 {
        let sides = self.sides[run.axis as usize].iter();
        let within = sides.filter(|side| low < side.at && side.at < high && side.is_beside(run));
        let mut rooms = Vec::new();
        let mut from = low;
        for at in within.map(|side| side.at).chain([high]) {
            rooms.push([from, at]);
            from = at;
        }
        let width = |room: &&[f64; 2]| room[1] - room[0];
        let middle = |&[from, until]: &[f64; 2]| from / 2.0 + until / 2.0;
        let is_open = |room: &&[f64; 2]| {
            let at = middle(room);
            let [from, until] = self.room(&Run { at, ..*run }, LEAST_FRAME_GAP);
            from < until && from.max(low) <= until.min(high) + TOLERANCE
        };
        let own = rooms.iter().find(|room| run.at <= room[1]);
        let far = |room: &&[f64; 2]| (middle(room) - run.at).abs();
        let open = rooms.iter().filter(is_open);
        let nearest = open.min_by(|a, b| far(a).total_cmp(&far(b)));
        let widest = rooms.iter().max_by(|a, b| width(a).total_cmp(&width(b)));
        let chosen = own.filter(|room| width(room) >= LINE_GAP);
        let Some(room @ &[from, until]) = chosen.or(nearest).or(widest) else {
            return run.at;
        };
        match (from > low, until < high) {
            (true, false) => middle(room).max((from + NODE_SIDE).min(until)),
            (false, true) => middle(room).min((until - NODE_SIDE).max(from)),
            _ => middle(room),
        }
    }
}

// 線分の高さが、範囲の中にあるか
fn is_across(extent: &Extent, run: &Run) -> bool {
    let [low, high] = run.axis.other().range(extent);
    low + TOLERANCE < run.at && run.at < high - TOLERANCE
}
