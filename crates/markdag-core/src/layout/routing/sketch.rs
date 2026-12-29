// 図の線の全部を引いて並べる計算。関係のない線どうしが重なった図は、重なった所をよけて引き直す。

use super::join_sites::PlacedHub;
use super::joins::{Hub, Joined, join_lines};
use super::lanes::{Placed, Shortage, place_lanes};
use super::numbers::{RETRIES, RETRY_LINES, RETRY_OVERLAPS, RETRY_STATES};
use super::overlaps::{Detours, Overlap, overlaps_of};
use super::ports::{Ports, has_arrow};
use super::quick_map::QuickMap;
use super::search::Budget;
use super::space::Space;
use super::steps::level_last_steps;
use super::tree_lines::tree_lines;
use super::{DrawnEdge, Route, RoutedLine, finished_line, relation_lines};

/// 並べ終えた線の全部
pub(super) struct Sketch {
    pub hubs: Vec<PlacedHub>,
    pub lines: Vec<RoutedLine>,
    /// 並べたあとの、集める線の場所。線の番号ごと
    pub gathered: QuickMap<usize, f64>,
    /// 守れなかった所の数。線どうしの間と、関係のない線どうしの重なり
    pub tight: usize,
    pub over_budget: usize,
    pub shortages: Vec<Shortage>,
    overlaps: Vec<Overlap>,
    // 重なった所のうち、列の間を広げれば離せるものがあるか
    can_swap: bool,
}

impl Sketch {
    // 小さいほどよい。重なりが残るなら、数が多くても、列の間を広げて直せるほうを採る
    fn faults(&self) -> [usize; 4] {
        let forced = self.lines.iter().filter(|line| line.forced).count();
        let is_stuck = !self.overlaps.is_empty() && !self.can_swap;
        let overlaps = self.overlaps.len();
        [forced, usize::from(is_stuck), overlaps, self.tight]
    }
}

/// 線の全部を引く。関係のない線どうしが重なれば、重なった所をよけて引き直し、いちばんよいものを採る
pub(super) fn sketched(
    ports: &Ports,
    hubs: &[Hub],
    edges: &[DrawnEdge],
    budget: &mut Budget,
) -> Sketch {
    let mut detours = Detours::default();
    let start = budget.left();
    let (mut best, space) = drawn_once(ports, hubs, edges, budget, &detours);
    // 線の多い図ほど、1 回引くのに長くかかるので、引き直す回数を減らす。重なりの多すぎる図は、引き直してもなくならない
    let retries = if best.overlaps.len() <= RETRY_OVERLAPS {
        RETRIES.min(RETRY_LINES / edges.len().max(1))
    } else {
        0
    };
    if retries > 0 {
        detours.add(&best.overlaps, edges, &space);
    }
    for _ in 0..retries {
        // 探すのに長くかかった図は、線が混み合っていて、引き直しても重なりがなくならない
        let has_room = start - budget.left() <= RETRY_STATES;
        if best.overlaps.is_empty() || !has_room {
            break;
        }
        let (sketch, space) = drawn_once(ports, hubs, edges, budget, &detours);
        detours.add(&sketch.overlaps, edges, &space);
        if sketch.faults() < best.faults() {
            best = sketch;
        }
    }
    best
}

fn drawn_once(
    ports: &Ports,
    hubs: &[Hub],
    edges: &[DrawnEdge],
    budget: &mut Budget,
    detours: &Detours,
) -> (Sketch, Space) {
    let mut space = Space::new(ports);
    let mut routes = tree_lines(ports, &mut space, budget, edges);
    let joined = join_lines(ports, &mut space, budget, hubs, edges, detours);
    let Joined {
        routes: join_routes,
        hubs,
        heights,
        shortages: narrow,
    } = joined;
    routes.extend(join_routes);
    let relations = edges
        .iter()
        .filter(|drawn| drawn.hub.is_none() && has_arrow(drawn.edge.kind));
    routes.extend(relation_lines(
        ports, &mut space, budget, relations, &heights, detours,
    ));
    let over_budget = routes.iter().filter(|(_, route)| route.over_budget).count();
    let squeezed: usize = routes.iter().map(|(_, route)| route.squeezed).sum();
    let mut route_of: QuickMap<usize, Route> = routes.into_iter().collect();
    let Placed {
        tight,
        mut shortages,
        to_swap,
    } = place_lanes(ports, &space, edges, &mut route_of);
    level_last_steps(ports, &space, edges, &mut route_of);
    shortages.extend(narrow);
    let can_swap = !to_swap.is_empty();
    let gathered = route_of
        .iter()
        .filter_map(|(&index, route)| Some((index, route.gather?.at)))
        .collect();
    let lines: Vec<RoutedLine> = edges
        .iter()
        .filter_map(|drawn| Some(finished_line(drawn, route_of.remove(&drawn.index)?)))
        .collect();
    let overlaps = overlaps_of(edges, &lines);
    if edges.len() <= RETRY_LINES && overlaps.len() <= RETRY_OVERLAPS {
        shortages.extend(to_swap);
    }
    let sketch = Sketch {
        hubs,
        lines,
        gathered,
        tight: tight + squeezed + overlaps.len(),
        over_budget,
        shortages,
        overlaps,
        can_swap,
    };
    (sketch, space)
}
