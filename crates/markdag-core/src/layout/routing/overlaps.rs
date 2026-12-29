// 並べ終えた線のうち、関係のない線どうしが重なって 1 本に見える所を見つけ、引き直すときによける所を決める。
// 道を探す計算は、あとで並べる計算が線どうしを離すものとして、同じ所を通る線を許す。両方の線がノードや狭いすき間で
// 決まった高さを通るときは離せないので、重なった図だけを、そこを通る値を上げて引き直す。

use super::numbers::{LEAST_LINE_GAP, LINE_GAP, SAME_LEVEL, SHUNNED, SHUNNED_MARGIN};
use super::quick_map::{QuickMap, QuickSet};
use super::space::{Axis, Run, Space, runs_of};
use super::{DrawnEdge, RoutedLine};

/// 重なった 2 本の線
pub(super) struct Overlap {
    // 線の番号
    edges: [usize; 2],
    axis: Axis,
    // 重なった所と、前後を替えると重なる所。もう一方の軸の座標と、範囲
    places: Vec<(f64, [f64; 2])>,
}

/// 引き直す線が、なるべく通らない所。axis に沿って within の中を通る線分の、span の中の長さに値が付く
#[derive(Debug, Clone, Copy)]
pub(super) struct Shunned {
    axis: Axis,
    within: [f64; 2],
    span: [f64; 2],
}

impl Shunned {
    fn cost(&self, run: &Run) -> f64 {
        let is_inside =
            run.axis == self.axis && (self.within[0]..=self.within[1]).contains(&run.at);
        if !is_inside {
            return 0.0;
        }
        SHUNNED * (run.span[1].min(self.span[1]) - run.span[0].max(self.span[0])).max(0.0)
    }
}

/// 線分が、なるべく通らない所を通る値
pub(super) fn shunned_cost(shunned: &[Shunned], run: &Run) -> f64 {
    shunned.iter().map(|place| place.cost(run)).sum()
}

/// 線ごとの、引き直すときになるべく通らない所
#[derive(Default)]
pub(super) struct Detours {
    places: QuickMap<usize, Vec<Shunned>>,
    // 重なった組ごとの、引き直した回数
    tried: QuickMap<[usize; 2], usize>,
}

impl Detours {
    /// 線 edges のどれかが、なるべく通らない所
    pub fn of(&self, edges: impl Iterator<Item = usize>) -> Vec<Shunned> {
        let places = edges.filter_map(|edge| self.places.get(&edge));
        places.flatten().copied().collect()
    }

    /// 重なった組の片方に、重なった所をよけさせる。あとから引いた線から始め、同じ組がまた重なれば、交互に替える
    pub fn add(&mut self, overlaps: &[Overlap], edges: &[DrawnEdge], space: &Space) {
        let place_of: QuickMap<usize, &DrawnEdge> =
            edges.iter().map(|drawn| (drawn.index, drawn)).collect();
        for overlap in overlaps {
            let mut pair = overlap.edges;
            pair.sort_by_key(|edge| place_of.get(edge).map(|drawn| drawn.rank()));
            let [Some(first), Some(last)] = pair.map(|edge| place_of.get(&edge)) else {
                continue;
            };
            let tried = self.tried.entry(pair).or_default();
            *tried += 1;
            let chosen = if *tried % 2 == 1 || first.is_tree() {
                last
            } else {
                first
            };
            let shunned = overlap.places.iter().map(|&(at, span)| {
                let axis = overlap.axis;
                Shunned {
                    axis,
                    within: space.crowded_around(&Run { axis, at, span }, chosen),
                    span: [span[0] - SHUNNED_MARGIN, span[1] + SHUNNED_MARGIN],
                }
            });
            let shunned: Vec<Shunned> = shunned.collect();
            self.places.entry(chosen.index).or_default().extend(shunned);
        }
    }
}

/// 重なった線の組。同じノードから出る線どうしと、同じ行き先へ入る線どうしは、重なってよい。親の幹は子の全部へ行くので、
/// 子のどれかへ入る矢印も、その幹に重なってよい。合流の丸から先は、
/// 元の項目のどれかから出るほかの線が乗ると、集まった全部がそこへ行くように見えるので、重なりに数える
pub(super) fn overlaps_of(edges: &[DrawnEdge], lines: &[RoutedLine]) -> Vec<Overlap> {
    let edge_of: QuickMap<usize, &DrawnEdge> =
        edges.iter().map(|drawn| (drawn.index, drawn)).collect();
    let trees = edges.iter().filter(|drawn| drawn.is_tree());
    let children: QuickSet<[u32; 2]> = trees
        .map(|drawn| [drawn.edge.source, drawn.edge.target])
        .collect();
    let mut runs: [Vec<Segment>; 2] = Default::default();
    for line in lines.iter().filter(|line| !line.forced) {
        let Some(&drawn) = line.edge.and_then(|edge| edge_of.get(&edge)) else {
            continue;
        };
        for (index, run) in runs_of(&line.points).enumerate() {
            if run.length() > LINE_GAP {
                runs[run.axis as usize].push(Segment {
                    run,
                    drawn,
                    points: &line.points,
                    index,
                });
            }
        }
    }
    let mut found = Vec::new();
    for runs in &mut runs {
        runs.sort_by(|a, b| a.run.at.total_cmp(&b.run.at));
        // ツリーの線どうしは重なってよい。同じ列にたくさん並ぶので、組にしない
        let arrows: Vec<usize> = (0..runs.len())
            .filter(|&index| !runs[index].drawn.is_tree())
            .collect();
        for (index, one) in runs.iter().enumerate() {
            let is_near = |other: &&Segment| other.run.at - one.run.at < SAME_LEVEL;
            let overlap = |other: &Segment| one.overlap(other, &children);
            if one.drawn.is_tree() {
                let after = arrows.partition_point(|&arrow| arrow <= index);
                let near = arrows[after..].iter().map(|&arrow| &runs[arrow]);
                found.extend(near.take_while(is_near).filter_map(overlap));
            } else {
                let near = runs[index + 1..].iter();
                found.extend(near.take_while(is_near).filter_map(overlap));
            }
        }
    }
    found
}

// 線の、横か縦の線分 1 本
struct Segment<'l> {
    run: Run,
    drawn: &'l DrawnEdge<'l>,
    points: &'l [[f64; 2]],
    // points の線分の番号
    index: usize,
}

impl Segment<'_> {
    // children は、図のツリーの線の、親と子の組
    fn overlap(&self, other: &Segment, children: &QuickSet<[u32; 2]>) -> Option<Overlap> {
        let [one, two] = [self.drawn, other.drawn];
        let leads_to = |trunk: &DrawnEdge, arrow: &DrawnEdge| {
            trunk.is_tree() && children.contains(&[trunk.edge.source, arrow.edge.target])
        };
        let Run { axis, at, span } = self.run;
        let span = [
            span[0].max(other.run.span[0]),
            span[1].min(other.run.span[1]),
        ];
        let is_related = || {
            one.bundle == two.bundle
                || one.edge.source == two.edge.source
                || one.edge.target == two.edge.target
                || leads_to(one, two)
                || leads_to(two, one)
        };
        if span[1] - span[0] <= LINE_GAP || is_related() {
            return None;
        }
        let at = at / 2.0 + other.run.at / 2.0;
        let mut places = vec![(at, span)];
        // 重なりの両端で 2 本が同じ側へ曲がり、曲がった先でまた同じ高さになるなら、順を替えても、曲がった先で重なる
        let is_swapped = |far: &f64, beside: &f64| (far - beside).abs() < LEAST_LINE_GAP;
        for [low, high] in [[self, other], [other, self]] {
            if let (Some(far), Some(beside)) = (low.turned_at(span[0]), high.turned_at(span[1]))
                && is_swapped(&far, &beside)
            {
                places.push((far / 2.0 + beside / 2.0, span));
            }
        }
        Some(Overlap {
            edges: [one.index, two.index],
            axis,
            places,
        })
    }

    // 線分の端 end で曲がった先の、次に曲がる所
    fn turned_at(&self, end: f64) -> Option<f64> {
        let Run { axis, .. } = self.run;
        let is_end = |point: &[f64; 2]| axis.get(*point) == end;
        let next = if is_end(&self.points[self.index]) {
            self.index.checked_sub(1)?
        } else if is_end(&self.points[self.index + 1]) {
            self.index + 2
        } else {
            return None;
        };
        self.points.get(next).map(|&point| axis.other().get(point))
    }
}

impl Space {
    // 線分のある所のうち、drawn の線がよける幅。線の全部が入る広さがあれば線分のすぐ近くだけで、なければすき間の全部
    fn crowded_around(&self, run: &Run, drawn: &DrawnEdge) -> [f64; 2] {
        let near = [run.at - LINE_GAP, run.at + LINE_GAP];
        let ends = super::Ends {
            source: drawn.edge.source,
            target: drawn.edge.target,
            at: [f64::NAN; 2],
            leaves: None,
            enters: None,
        };
        let free = self.free_span(run, Space::EVERYWHERE, &ends);
        let count = self.taken.parallels(drawn.bundle, run.axis, free, run.span);
        if free[1] - free[0] >= LEAST_LINE_GAP * count as f64 {
            near
        } else {
            [free[0].min(near[0]), free[1].max(near[1])]
        }
    }
}
