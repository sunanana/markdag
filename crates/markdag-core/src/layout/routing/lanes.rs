// 並んで走る線分の、並びの順と場所を決める。
// 道を探す計算が選んだ「どこを通るか」は変えず、線分を、その線分に直角な向きへだけ動かす。
// 同じまとまりの、同じ所でつながる線分は 1 本のレーンにまとめて動かす。レーンごとに動ける幅を測り、
// 交差の少ない順に並べて、左からの鎖と右からの鎖の間に収める。
// 近くを並んで走らないレーンどうしは互いの場所に効かないので、1 か所が狭くても、離れた線は動かない。
// 下の説明は、縦の線分 (動くのは x) で書く。横の線分は x と y を読み替える。
mod groups;
mod reach;
mod shortage;

use std::borrow::Cow;
use std::collections::BTreeSet;
use std::ops::Range;

use groups::Group;
pub use shortage::{Shortage, Wall};

use super::lane_chains::{Settled, Shortfall, settle};
use super::lane_order::{Wish, fewest_crossings, near_pairs, wished_orders};
use super::numbers::{
    CENTERED_WIDTH, CHILD_RUN, END_GAP, EXIT_RUN, FACING_GAP, LEAST_LINE_GAP, LINE_GAP,
    LONE_EXIT_RUN, ORDER_TRIES, TOLERANCE,
};
use super::ports::Ports;
use super::quick_map::QuickMap;
use super::space::{Axis, Ends, Run, Space};
use super::tidy::simplify;
use super::weigh::Heading;
use super::{DrawnEdge, Gather, Route, entry_runs_of};
use crate::layout::project::VisibleEdgeKind;
use crate::layout::rect_index::LARGEST_EXACT;

/// 並べた結果のうち、線の点のほかのもの
#[derive(Debug, Default)]
pub(super) struct Placed {
    /// 線どうしの間を、いちばん詰めても守れなかった所の数
    pub tight: usize,
    pub shortages: Vec<Shortage>,
    /// 横の線どうしが重なる所のうち、手前と奥のレーンを替えれば離せるのに、替える幅がないもの
    pub to_swap: Vec<Shortage>,
}

/// 決まった道の線分を並べ直して、route_of の点の列に書き戻す
pub(super) fn place_lanes(
    ports: &Ports,
    space: &Space,
    edges: &[DrawnEdge],
    route_of: &mut QuickMap<usize, Route>,
) -> Placed {
    let mut lines = lines_of(edges, route_of);
    // 進む向きに直角な線分、沿う線分の順。沿う線分が動くと直角な線分の長さが変わるので、もう 1 度だけ直角なほうを並べる
    let upright = Axis::of(ports.direction_in(0)).other();
    let mut placed = [Placed::default(), Placed::default()];
    for (round, axis) in [upright, upright.other(), upright].into_iter().enumerate() {
        let pass = Pass::new(ports, space, &lines, axis);
        let (moves, result) = pass.place();
        placed[axis as usize] = result;
        let mut has_moved = false;
        for (lane, at) in moves {
            has_moved |= at != lane.at;
            for (line, segment) in lane.members {
                if lane.is_gathering
                    && let Some(gather) = &mut lines[line].gather
                {
                    gather.at = at;
                }
                for point in &mut lines[line].points[segment..=segment + 1] {
                    point[axis.other() as usize] = at;
                }
            }
        }
        if round == 1 && !has_moved {
            break;
        }
    }
    for line in lines {
        if let Some(route) = route_of.get_mut(&line.edge) {
            route.points = line.points;
            route.gather = line.gather;
        }
    }
    let [one, other] = placed;
    Placed {
        tight: one.tight + other.tight,
        shortages: one.shortages.into_iter().chain(other.shortages).collect(),
        to_swap: one.to_swap.into_iter().chain(other.to_swap).collect(),
    }
}

// 並べる線 1 本
struct Line {
    // 結果の edges の並びの番号
    edge: usize,
    bundle: u32,
    ends: Ends,
    points: Vec<[f64; 2]>,
    // 進む向きに沿う軸
    axis: Axis,
    back: bool,
    forced: bool,
    is_tree: bool,
    // 並べるときに動かしてよい線分
    movable: Range<usize>,
    // 狭いすき間へ曲がる手前の線分 (points の線分の番号)
    before_gate: Option<usize>,
    gather: Option<Gather>,
    // 出口から曲がるまでと、最後に曲がってから行き先までの、まっすぐの長さ。ゆるめる段ごと
    exit_runs: [f64; LEVELS],
    entry_runs: [f64; LEVELS],
}

impl Line {
    // heights のどれかの高さを、axis に沿ってまっすぐ行き先へ入るか
    fn is_straight_from(&self, axis: Axis, heights: &[f64]) -> bool {
        let last = self.points.last_chunk::<2>();
        last.is_some_and(|&[from, to]| {
            let run = Run::between(from, to);
            run.axis == axis && heights.contains(&run.at)
        })
    }
}

// 入らない所をゆるめる段: 決まりのまま、三角の手前を縮める、出口の先も縮める
const LEVELS: usize = 3;
pub(super) const LOOSEST: usize = LEVELS - 1;
// 桁の大きすぎる点のある線は、足し引きが正しくできないので並べない
fn lines_of(edges: &[DrawnEdge], route_of: &QuickMap<usize, Route>) -> Vec<Line> {
    let mut drawn_from: QuickMap<u32, usize> = QuickMap::default();
    for drawn in edges {
        *drawn_from.entry(drawn.bundle).or_default() += 1;
    }
    let lines = edges.iter().filter_map(|drawn| {
        let route = route_of.get(&drawn.index)?;
        let is_exact = |value: &f64| value.abs() < LARGEST_EXACT;
        if !route.points.iter().flatten().all(is_exact) {
            return None;
        }
        let is_tree = drawn.edge.kind == VisibleEdgeKind::Tree;
        let is_lone = !is_tree && drawn_from.get(&drawn.bundle) == Some(&1);
        let [wide, narrow] = entry_runs_of(drawn.edge.kind);
        let points = simplify(&route.points);
        let [leaves, enters] = match points.as_slice() {
            &[first, second, ..] => {
                let [before, last] = [points[points.len() - 2], points[points.len() - 1]];
                [
                    Heading::between(first, second),
                    Heading::between(before, last),
                ]
            }
            _ => [Heading::ahead(route.axis); 2],
        };
        Some(Line {
            edge: drawn.index,
            bundle: drawn.bundle,
            ends: Ends {
                source: drawn.edge.source,
                target: drawn.edge.target,
                at: route.to,
                leaves: Some(leaves),
                enters: Some(enters),
            },
            before_gate: points.len().checked_sub(4).filter(|_| route.is_gated),
            points,
            axis: route.axis,
            back: route.back,
            forced: route.forced,
            is_tree,
            movable: if route.is_settled {
                0..0
            } else {
                route.movable.clone()
            },
            gather: route.gather,
            // 出口の先を縮めてよいのは、そこで枝分かれしない線だけ
            exit_runs: [
                EXIT_RUN,
                EXIT_RUN,
                if is_lone { LONE_EXIT_RUN } else { EXIT_RUN },
            ],
            entry_runs: [wide, narrow, narrow],
        })
    });
    lines.collect()
}

// まとめて動かす線分
pub(super) struct Lane {
    pub bundle: u32,
    // 探した場所と、線分に沿う範囲
    pub at: f64,
    pub span: [f64; 2],
    // 線の添字と、その点の列の何番目の線分か
    members: Vec<(usize, usize)>,
    // 端に付いていて動けない
    pub is_fixed: bool,
    // 式で決めた所にとどまる (ツリーの分かれ目の線)
    pub is_kept: bool,
    // 枠のない合流の集める線。隣に線がなければ動かない
    pub is_gathering: bool,
    // 狭いすき間へ曲がる手前の線。探した側から反対へ移すと、すき間でほかの線のすぐ横に並ぶ
    keeps_side: bool,
    // 全部の線が、ここで曲がって同じ行き先へ入るなら、その行き先と高さ
    pub goal: Option<(u32, f64)>,
    // 手前へ出る線と奥へ出る線の、付いている高さ (昇順)
    pub before: Vec<f64>,
    pub after: Vec<f64>,
    // 動ける幅。ゆるめる段ごと。後の段ほど広く、最後の段は探した場所を必ず含む
    pub reach: [[f64; 2]; LEVELS],
    // 探した場所でも真ん中でもない、置く所。枠の辺から決まった幅を空けられない線は、辺から離れた所。
    // 出口の高さで別のまとまりの線と重なる分かれ目の線は、いちばん手前
    set_at: Option<f64>,
    // 同じ線の、すぐ奥のレーンと、あけておく間隔
    pub followers: Vec<(usize, f64)>,
}

impl Lane {
    // 並びをこれ以上詰めても、必ず other より手前にいるか
    fn is_always_before(&self, other: &Lane, gap: f64) -> bool {
        self.reach[LOOSEST][1] + gap <= other.reach[LOOSEST][0]
    }

    /// 狭いすき間では真ん中へ寄せるか
    pub fn is_centered(&self) -> bool {
        !self.is_kept && !self.is_gathering && !self.is_fixed && self.set_at.is_none()
    }

    /// 真ん中へ寄せないときに、隣に線がなければ置く所
    pub fn resting(&self) -> f64 {
        self.set_at.unwrap_or(self.at)
    }

    /// 隣に線がなければ置く所。狭いすき間では真ん中、広ければ探した場所
    pub fn wanted(&self) -> f64 {
        let [low, high] = self.reach[LOOSEST];
        if !self.is_centered() || high - low > CENTERED_WIDTH {
            self.resting()
        } else {
            low / 2.0 + high / 2.0
        }
    }

    // 行きたい所の順に並べるときの場所
    fn rank(&self) -> f64 {
        if self.keeps_side {
            self.at
        } else {
            self.wanted()
        }
    }

    // 線分に沿う範囲が重なるか、線どうしの間隔より近いか
    fn runs_beside(&self, other: &Lane) -> bool {
        self.span[0] < other.span[1] + END_GAP && other.span[0] < self.span[1] + END_GAP
    }

    /// other のすぐ手前に並ぶことがあるか。gap_before が間隔を返すかと同じで、間隔の広さが効かなければ、広さは調べない
    fn can_be_beside(&self, other: &Lane) -> bool {
        !self.is_always_before(other, 0.0)
            || (!self.is_always_before(other, FACING_GAP) && self.gap_before(other).is_some())
    }

    /// other のすぐ手前に並ぶときの間隔。必ず離れているなら None
    pub fn gap_before(&self, other: &Lane) -> Option<f64> {
        let gap = if self.bundle == other.bundle {
            0.0
        } else if self.meets_at_goal(other) {
            FACING_GAP
        } else if near_pairs(
            &self.corners(&self.before),
            &other.corners(&other.after),
            LEAST_LINE_GAP,
        ) > 0
        {
            // 同じ高さの横の線が、手前の線の角で終わり、奥の線の角から始まる。近いと 1 本に見える
            FACING_GAP
        } else {
            LINE_GAP
        };
        (!self.is_always_before(other, gap)).then_some(gap)
    }
}

// 1 つの向きの線分を並べる
struct Pass<'p> {
    ports: &'p Ports<'p>,
    space: &'p Space,
    lines: &'p [Line],
    // 並べる線分に沿う軸と、線分が動く軸
    run_axis: Axis,
    along: Axis,
    lanes: Vec<Lane>,
}

impl<'p> Pass<'p> {
    fn new(ports: &'p Ports<'p>, space: &'p Space, lines: &'p [Line], run_axis: Axis) -> Self {
        let mut pass = Pass {
            ports,
            space,
            lines,
            run_axis,
            along: run_axis.other(),
            lanes: Vec::new(),
        };
        pass.gather();
        if pass.lanes.iter().any(|lane| !lane.is_fixed) {
            pass.measure();
        } else {
            pass.lanes.clear();
        }
        pass
    }

    // ---- レーンを作る ----

    // 並べる向きの線分。まとまり、場所、手前の端の順
    fn pieces(&self) -> Vec<Piece> {
        let mut pieces = Vec::new();
        for (index, line) in self.lines.iter().enumerate() {
            for (segment, pair) in line.points.windows(2).enumerate() {
                let run = Run::between(pair[0], pair[1]);
                if run.axis == self.run_axis && run.length() > 0.0 {
                    pieces.push(Piece {
                        run,
                        line: index,
                        segment,
                    });
                }
            }
        }
        let bundle_of = |piece: &Piece| self.lines[piece.line].bundle;
        pieces.sort_by(|a, b| {
            bundle_of(a)
                .cmp(&bundle_of(b))
                .then(a.run.at.total_cmp(&b.run.at))
                .then(a.run.span[0].total_cmp(&b.run.span[0]))
                .then((a.line, a.segment).cmp(&(b.line, b.segment)))
        });
        pieces
    }

    // 同じまとまりの、同じ場所でつながる線分を 1 本のレーンにまとめる
    fn gather(&mut self) {
        let pieces = self.pieces();
        let forks = self.latest_forks();
        let mut lanes: Vec<Lane> = Vec::new();
        for piece in &pieces {
            let bundle = self.lines[piece.line].bundle;
            let Run { at, span, .. } = piece.run;
            let continues = lanes.last().is_some_and(|last| {
                last.bundle == bundle && last.at == at && span[0] <= last.span[1]
            });
            if !continues {
                lanes.push(Lane {
                    bundle,
                    at,
                    span,
                    members: Vec::new(),
                    is_fixed: false,
                    is_kept: false,
                    is_gathering: false,
                    keeps_side: false,
                    goal: self.goal_of(piece.line, piece.segment),
                    before: Vec::new(),
                    after: Vec::new(),
                    reach: [[at, at]; LEVELS],
                    set_at: None,
                    followers: Vec::new(),
                });
            }
            let Some(lane) = lanes.last_mut() else {
                continue;
            };
            lane.span[1] = lane.span[1].max(span[1]);
            lane.members.push((piece.line, piece.segment));
            if lane.goal != self.goal_of(piece.line, piece.segment) {
                lane.goal = None;
            }
            let line = &self.lines[piece.line];
            lane.is_fixed |= !line.movable.contains(&piece.segment);
            lane.is_gathering |=
                line.axis == self.along && line.gather.is_some_and(|gather| gather.at == at);
            lane.keeps_side |= line.before_gate == Some(piece.segment);
            let turns = self.turns_of(piece.line, piece.segment);
            lane.is_fixed |= turns.iter().any(Option::is_none);
            lane.is_kept |= line.is_tree
                && piece.segment == 1
                && forks.get(&bundle).is_some_and(|&latest| at <= latest);
            for turn in turns.into_iter().flatten() {
                let side = if turn.far < at {
                    &mut lane.before
                } else {
                    &mut lane.after
                };
                side.push(turn.height);
            }
        }
        // よけるのをあきらめた線は、同じまとまりの線と重なる所だけを一緒に動かす。ほかの線は避けない
        lanes.retain(|lane| {
            let mut members = lane.members.iter();
            members.any(|&(line, _)| !self.lines[line].forced)
        });
        follow(&mut lanes, &pieces);
        for lane in &mut lanes {
            for heights in [&mut lane.before, &mut lane.after] {
                heights.sort_by(f64::total_cmp);
                heights.dedup();
            }
        }
        self.lanes = lanes;
    }

    // 線分の先で曲がって、進む向きのまま行き先へ入る矢印なら、その行き先と高さ
    fn goal_of(&self, line: usize, segment: usize) -> Option<(u32, f64)> {
        let line = &self.lines[line];
        let is_last = segment + 3 == line.points.len();
        let is_arrow = is_last && !line.is_tree && !line.back && line.axis == self.along;
        let end = line.points.last().filter(|_| is_arrow)?;
        Some((line.ends.target, self.run_axis.get(*end)))
    }

    // まとまりごとの、分かれ目の線がありうるいちばん奥。いちばん手前の子の、決まった長さだけ手前になる。
    // ツリーの線でも、これより奥で初めて曲がるものは、分かれ目の先で物をよけている
    fn latest_forks(&self) -> QuickMap<u32, f64> {
        let mut latest: QuickMap<u32, f64> = QuickMap::default();
        for line in self.lines {
            if let Some(&end) = line.points.last()
                && line.is_tree
                && line.axis == self.along
            {
                let place = self.along.get(end) - CHILD_RUN + TOLERANCE;
                let known = latest.entry(line.bundle).or_insert(place);
                *known = known.min(place);
            }
        }
        latest
    }

    // 線分の両端で、線がどちらへ曲がるか。線の端か、曲がらずに折り返す所は None
    fn turns_of(&self, line: usize, segment: usize) -> [Option<Turn>; 2] {
        let points = &self.lines[line].points;
        let turn = |corner: usize, next: Option<usize>| {
            let (&corner, &next) = (points.get(corner)?, points.get(next?)?);
            let run = Run::between(corner, next);
            (run.axis == self.along && run.length() > 0.0).then(|| Turn {
                corner,
                height: self.run_axis.get(corner),
                far: self.along.get(next),
            })
        };
        [
            turn(segment, segment.checked_sub(1)),
            turn(segment + 1, Some(segment + 2)),
        ]
    }

    fn run_of(&self, lane: &Lane) -> Run {
        Run {
            axis: self.run_axis,
            at: lane.at,
            span: lane.span,
        }
    }

    // ---- 順と場所 ----

    // 動いたレーンと新しい場所
    fn place(mut self) -> (Vec<(Lane, f64)>, Placed) {
        let groups = self.groups();
        let mut at_of: Vec<f64> = self.lanes.iter().map(|lane| lane.at).collect();
        let mut placed = Placed::default();
        for group in &groups {
            let (settled, shortages) = self.settle_group(group);
            placed.tight += settled.tight;
            for (&lane, &at) in settled.order.iter().zip(&settled.at) {
                at_of[lane] = at;
            }
            let shortages = shortages.iter().filter_map(|short| self.shortage(short));
            placed.shortages.extend(shortages);
            let merged = self.merged(group, &settled).into_iter();
            let to_swap = merged.filter_map(|pair| self.shortage_to_swap(pair));
            placed.to_swap.extend(to_swap);
        }
        let moves = self.lanes.into_iter().zip(at_of);
        (moves.filter(|(lane, _)| !lane.is_fixed).collect(), placed)
    }

    // 交差の少ない順に並べる。間隔が足りないだけなら、列の間を広げれば済むので、順は替えない。
    // 詰めても重なる所があれば、そこの線だけを行きたい所の順に替えて、交差が増えても入るかを試す。
    // 最後まで重なる所が残るときは、全部を行きたい所の順に並べたものとも比べる。
    // 一緒に返すのは、交差の少ない順のままで入らなかった並び
    fn settle_group(&self, group: &Group) -> (Settled, Vec<Shortfall>) {
        let wishes = wished_orders(&self.lanes, &group.pairs);
        let mut by_place = group.lanes.clone();
        by_place.sort_by(|&a, &b| {
            let [one, other] = [&self.lanes[a], &self.lanes[b]];
            let wanted = one.rank().total_cmp(&other.rank());
            wanted.then(one.at.total_cmp(&other.at)).then(a.cmp(&b))
        });
        // 並びの悪さ。小さいほうを採る
        let badness = |settled: &Settled| {
            let merged = self.merged(group, settled).len();
            (settled.tight + merged, settled.shortages.len())
        };
        // いちばんよい並びと、その悪さ
        let mut best: Option<(Settled, (usize, usize))> = None;
        let mut shortages: Option<Vec<Shortfall>> = None;
        let mut fixed_pairs: Vec<(usize, usize)> = Vec::new();
        let tries = if group.pairs.is_empty() {
            0
        } else {
            ORDER_TRIES
        };
        let (ties, mut first) = self.tie_order(&wishes, &by_place);
        for _ in 0..tries {
            let attempt = first
                .take()
                .unwrap_or_else(|| self.fewest_crossed(&wishes, &ties, &fixed_pairs));
            let crowded = match attempt {
                Ok(settled) => {
                    let crowded = settled.shortages.clone();
                    if settled.tight == 0 {
                        return (settled, shortages.unwrap_or(crowded));
                    }
                    let bad = badness(&settled);
                    if best.as_ref().is_none_or(|&(_, least)| bad < least) {
                        best = Some((settled, bad));
                    }
                    crowded
                }
                Err(stuck) => vec![stuck],
            };
            let known = fixed_pairs.len();
            for short in &crowded {
                fixed_pairs.extend(self.other_order(&short.lanes, &by_place));
            }
            shortages.get_or_insert(crowded);
            if fixed_pairs.len() == known {
                break;
            }
        }
        let plain = settle(&self.lanes, &by_place, false).unwrap_or_default();
        let bad = badness(&plain);
        let best = best.filter(|&(_, least)| least <= bad);
        let (mut settled, mut least) = best.unwrap_or((plain, bad));
        // 横の線どうしが重なる組が残れば、その組だけ前後を替えてみる
        for [first, last] in self.merged(group, &settled).into_iter().take(ORDER_TRIES) {
            let mut order = settled.order.clone();
            order.retain(|&lane| lane != last);
            let place = order.iter().position(|&lane| lane == first);
            order.insert(place.unwrap_or(0), last);
            let Ok(swapped) = settle(&self.lanes, &order, false) else {
                continue;
            };
            let bad = badness(&swapped);
            if bad < least {
                (settled, least) = (swapped, bad);
            }
        }
        let shortages = shortages.unwrap_or_else(|| settled.shortages.clone());
        (settled, shortages)
    }

    // 並べた結果で、関係のない横の線どうしが同じ高さで重なる、手前と奥のレーンの組
    fn merged(&self, group: &Group, settled: &Settled) -> Vec<[usize; 2]> {
        if group.pairs.is_empty() {
            return Vec::new();
        }
        let placed = settled
            .order
            .iter()
            .copied()
            .zip(settled.at.iter().copied());
        let at_of: QuickMap<usize, f64> = placed.collect();
        // レーンから、手前か奥へ出る線の、高さと両端
        let leaving = |lane: usize, is_after: bool| {
            let lane = &self.lanes[lane];
            lane.members.iter().flat_map(move |&(line, segment)| {
                let turns = self.turns_of(line, segment).into_iter().flatten();
                let turns = turns.filter(move |turn| (turn.far > lane.at) == is_after);
                turns.map(move |turn| (turn.height, self.lines[line].ends))
            })
        };
        let is_merged = |[first, last]: [usize; 2]| {
            let [after, before] = [&self.lanes[first].after, &self.lanes[last].before];
            let is_level = near_pairs(after, before, LEAST_LINE_GAP) > 0;
            is_level
                && leaving(first, true).any(|(height, one)| {
                    leaving(last, false).any(|(beside, other)| {
                        (height - beside).abs() < LEAST_LINE_GAP
                            && one.source != other.source
                            && one.target != other.target
                    })
                })
        };
        let pairs = group.pairs.iter().filter_map(|&(a, b)| {
            let distance = at_of.get(&b)? - at_of.get(&a)?;
            let pair = if distance > 0.0 { [a, b] } else { [b, a] };
            (distance.abs() > LINE_GAP && is_merged(pair)).then_some(pair)
        });
        pairs.collect()
    }

    // 交差の少ない順に並べる。交差の数が同じ組の前後は ties の順にし、fixed_pairs の前後は必ず守る
    fn fewest_crossed(
        &self,
        wishes: &[Wish],
        ties: &[usize],
        fixed_pairs: &[(usize, usize)],
    ) -> Result<Settled, Shortfall> {
        let order = fewest_crossings(&self.lanes, ties, wishes, fixed_pairs);
        settle(&self.lanes, &order, true)
    }

    // 交差の数が同じ組の前後を決める順。行きたい所の順 (by_place) では入り切らず、分かれ目の線を先に (親の側に) 置くと
    // 足りない幅が減るなら、分かれ目の線を先にする。その順で並べてみた結果があれば、一緒に返す
    fn tie_order<'o>(
        &self,
        wishes: &[Wish],
        by_place: &'o [usize],
    ) -> (Cow<'o, [usize]>, Option<Result<Settled, Shortfall>>) {
        let missing = |attempt: &Result<Settled, Shortfall>| -> f64 {
            match attempt {
                Ok(settled) => settled.shortages.iter().map(|short| short.missing).sum(),
                Err(stuck) => stuck.missing,
            }
        };
        let has_fork = by_place.iter().any(|&lane| self.lanes[lane].is_kept);
        if wishes.is_empty() || !has_fork {
            return (Cow::Borrowed(by_place), None);
        }
        let plain = self.fewest_crossed(wishes, by_place, &[]);
        let needed = missing(&plain);
        if needed > TOLERANCE {
            let mut forks_first = by_place.to_vec();
            forks_first.sort_by_key(|&lane| !self.lanes[lane].is_kept);
            let attempt = self.fewest_crossed(wishes, &forks_first, &[]);
            if missing(&attempt) < needed - TOLERANCE {
                return (Cow::Owned(forks_first), Some(attempt));
            }
        }
        (Cow::Borrowed(by_place), Some(plain))
    }

    // 入り切らなかった並びを、行きたい所の順 (by_place) に替えるための、隣どうしの前後。替えても入らないか、もうその順なら空
    fn other_order(&self, crowded: &[usize], by_place: &[usize]) -> Vec<(usize, usize)> {
        let reaches = crowded.iter().map(|&lane| self.lanes[lane].reach[LOOSEST]);
        let widest = reaches.reduce(|one, other| [one[0].min(other[0]), one[1].max(other[1])]);
        let needed = LINE_GAP * crowded.len().saturating_sub(1) as f64;
        if widest.is_none_or(|[low, high]| high - low + TOLERANCE < needed) {
            return Vec::new();
        }
        let members: BTreeSet<usize> = crowded.iter().copied().collect();
        let sorted: Vec<usize> = by_place
            .iter()
            .copied()
            .filter(|lane| members.contains(lane))
            .collect();
        if sorted == crowded {
            return Vec::new();
        }
        sorted.windows(2).map(|pair| (pair[0], pair[1])).collect()
    }
}

// 線 line の点の列の、segment 番目の線分
struct Piece {
    run: Run,
    line: usize,
    segment: usize,
}

// 1 本の線が続けて通るレーンの、手前と奥を決める。間隔は、探した場所での間隔より広げない
fn follow(lanes: &mut [Lane], pieces: &[Piece]) {
    let members = lanes
        .iter()
        .enumerate()
        .flat_map(|(index, lane)| lane.members.iter().map(move |&member| (member, index)));
    let lane_of: QuickMap<(usize, usize), usize> = members.collect();
    for piece in pieces {
        let lane_at = |segment: usize| lane_of.get(&(piece.line, segment)).copied();
        let (Some(from), Some(to)) = (lane_at(piece.segment), lane_at(piece.segment + 2)) else {
            continue;
        };
        let distance = lanes[to].at - lanes[from].at;
        let gap = distance.abs().min(LINE_GAP);
        let [first, next] = if distance > 0.0 {
            [from, to]
        } else {
            [to, from]
        };
        lanes[first].followers.push((next, gap));
    }
    for Lane { followers, .. } in lanes {
        followers.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));
        followers.dedup();
    }
}

// 線分の端の曲がり角
struct Turn {
    corner: [f64; 2],
    // 曲がった先の線の高さと、その先の端
    height: f64,
    far: f64,
}
