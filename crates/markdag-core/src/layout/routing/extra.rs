// 道筋だけを求める線 (差分で消えた線など)。決まった線のあとに引き、決まった線は 1 本も動かさない。

use super::lanes::place_lanes;
use super::overlaps::Detours;
use super::ports::{Ports, is_drawn};
use super::quick_map::QuickMap;
use super::search::Budget;
use super::space::{Axis, Space};
use super::steps::Entry;
use super::weigh::Heading;
use super::{DrawnEdge, Route, RoutedLine, entry_runs_of, finished_line, relation_lines};
use crate::layout::project::VisibleEdge;

/// scene の extra_lines の道。始点が同じ線 (edges) があれば、そのまとまりに入る。lines は edges の決まった線
pub(super) fn extra_lines(
    ports: &Ports,
    edges: &[DrawnEdge],
    lines: &[RoutedLine],
) -> Vec<RoutedLine> {
    let scene = ports.scene;
    if scene.extra_lines.is_empty() {
        return Vec::new();
    }
    let wanted: Vec<VisibleEdge> = scene
        .extra_lines
        .iter()
        .map(|line| VisibleEdge {
            kind: line.kind,
            source: line.source,
            target: line.target,
            member_relation_indexes: Vec::new(),
            proxied: false,
            excluded_from_layout: false,
        })
        .collect();
    // 線を引く間は、図の線のあとに番号を続ける
    let first = scene.graph.edges.len();
    let mut bundle_of: QuickMap<u32, u32> = edges
        .iter()
        .filter(|drawn| drawn.hub.is_none())
        .map(|drawn| (drawn.edge.source, drawn.bundle))
        .collect();
    let mut next = lines.iter().map(|line| line.bundle + 1).max().unwrap_or(0);
    let mut all: Vec<DrawnEdge> = edges.to_vec();
    for (index, edge) in wanted.iter().enumerate() {
        if is_drawn(scene, edge) {
            let bundle = *bundle_of.entry(edge.source).or_insert_with(|| {
                next += 1;
                next - 1
            });
            all.push(DrawnEdge {
                index: first + index,
                edge,
                bundle,
                hub: None,
            });
        }
    }
    let mut space = Space::new(ports);
    let mut route_of: QuickMap<usize, Route> = QuickMap::default();
    for line in lines {
        let Some((index, edge)) = line
            .edge
            .and_then(|index| Some((index, scene.graph.edges.get(index)?)))
        else {
            continue;
        };
        let tail = (!line.forced).then_some(entry_runs_of(edge.kind));
        space.taken.commit(line.bundle, &line.points, tail);
        if let [from, .., to] = line.points.as_slice() {
            let range = ports.range_between(edge.source, edge.target);
            let route = Route {
                back: line.back,
                forced: line.forced,
                is_settled: true,
                ..Route::open(
                    [*from, *to],
                    line.points.clone(),
                    Axis::of(ports.direction_in(range)),
                )
            };
            route_of.insert(index, route);
        }
    }
    let extras = &all[edges.len()..];
    let mut budget = Budget::new();
    let entries = entries_of(ports, lines);
    let routes = relation_lines(
        ports,
        &mut space,
        &mut budget,
        extras.iter(),
        &entries,
        &Detours::default(),
    );
    route_of.extend(routes);
    place_lanes(ports, &space, &all, &mut route_of);
    let finished = extras.iter().filter_map(|drawn| {
        let route = route_of.remove(&drawn.index)?;
        Some(RoutedLine {
            edge: None,
            extra: Some(drawn.index - first),
            ..finished_line(drawn, route)
        })
    });
    finished.collect()
}

// 決まった矢印が、行き先へ入る高さ
fn entries_of(ports: &Ports, lines: &[RoutedLine]) -> QuickMap<Entry, f64> {
    let edges = &ports.scene.graph.edges;
    let arrows = lines.iter().filter(|line| line.arrow);
    let entries = arrows.filter_map(|line| {
        let edge = edges.get(line.edge?)?;
        let direction = ports.direction_in(ports.range_between(edge.source, edge.target));
        let axis = Axis::of(direction);
        let [.., before, end] = line.points.as_slice() else {
            return None;
        };
        let is_ahead = Heading::between(*before, *end) == Heading::ahead(axis);
        is_ahead.then(|| ((edge.target, axis), axis.other().get(*end)))
    });
    entries.collect()
}
