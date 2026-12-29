// 道が決まったあとの仕上げの確かめ: ツリーの線の色を変える点、線分と端が一緒に動く相手、枠のラベルのずれ、線を含めた図の範囲。
// 矩形は (x, y, 幅, 高さ)、期待は線の決まりから計算して書く
use std::cell::Cell;

use markdag_core::layout::project::VisibleEdgeKind;
use markdag_core::layout::routing::{
    Anchor, ExtraLine, LabelShift, On, RoutedLine, Routing, Side, Title,
};
use markdag_core::types::{Direction, GroupDef, Rect};

mod common;
use common::routing::{Plan, TOL, for_random_plans, rect};

const TREE: VisibleEdgeKind = VisibleEdgeKind::Tree;
const CHAIN: VisibleEdgeKind = VisibleEdgeKind::Chain;

fn on(id: u32, side: Side) -> Option<Anchor> {
    let on = On::Node(id);
    Some(Anchor { on, side })
}

fn line_of(
    plan: &Plan,
    routing: &Routing,
    kind: VisibleEdgeKind,
    source: u32,
    target: u32,
) -> RoutedLine {
    let edges = plan.edges();
    let wanted = (kind, source, target);
    let found = routing.lines.iter().find(|line| {
        let edge = line.edge.map(|index| &edges[index]);
        edge.is_some_and(|edge| (edge.kind, edge.source, edge.target) == wanted)
    });
    found.expect("描いた線").clone()
}

fn frame(id: &str, direction: Option<Direction>) -> GroupDef {
    GroupDef {
        id: id.to_string(),
        label: id.to_string(),
        color: None,
        boundary: true,
        defined: true,
        icon: None,
        direction,
    }
}

// 親 (右の端 60、下の端 60) と、左の端 112 の子 4 つ。3 つ目は親と同じ高さ
fn family() -> (Plan, [u32; 4]) {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let children = [0.0, 20.0, 40.0, 60.0].map(|top| plan.child(1, (112.0, top, 50.0, 20.0)));
    (plan, children)
}

// ---- 色を変える点 ----

#[test]
fn color_changes_where_the_last_corner_starts() {
    let (plan, children) = family();
    let routing = plan.try_route().expect("道筋を引ける");
    // 分かれ目の縦の線は 60 から 20 まで。最後の角は半径 6 で丸める
    let split = line_of(&plan, &routing, TREE, 1, children[0]).split;
    let split = split.expect("色を変える点");
    assert_eq!(split.segment, 1);
    assert!((split.length - (40.0 - 6.0)).abs() < TOL, "{split:?}");
}

#[test]
fn color_of_a_straight_line_changes_where_the_others_part() {
    let (plan, children) = family();
    let routing = plan.try_route().expect("道筋を引ける");
    let split = line_of(&plan, &routing, TREE, 1, children[2]).split;
    let split = split.expect("色を変える点");
    // 分かれ目は 100。親の右の端 60 から 40
    assert_eq!(split.segment, 0);
    assert!((split.length - 40.0).abs() < TOL, "{split:?}");
}

#[test]
fn straight_line_to_an_only_child_has_one_color() {
    let mut plan = Plan::with_root((0.0, 0.0, 60.0, 20.0));
    let child = plan.child(1, (112.0, 0.0, 50.0, 20.0));
    let routing = plan.try_route().expect("道筋を引ける");
    let split = line_of(&plan, &routing, TREE, 1, child).split;
    let split = split.expect("色を変える点");
    assert_eq!(split.segment, 0);
    assert!(split.length.abs() < TOL, "全部が子の色: {split:?}");
}

#[test]
fn bent_line_to_an_only_child_has_one_color() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let child = plan.child(1, (112.0, 0.0, 50.0, 20.0));
    let routing = plan.try_route().expect("道筋を引ける");
    let line = line_of(&plan, &routing, TREE, 1, child);
    assert_eq!(line.points.len(), 4);
    let split = line.split.expect("色を変える点");
    assert_eq!(split.segment, 0);
    assert!(split.length.abs() < TOL, "全部が子の色: {split:?}");
}

#[test]
fn line_to_an_only_child_changes_color_when_an_arrow_shares_its_exit() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let child = plan.child(1, (112.0, 0.0, 50.0, 20.0));
    let grandchild = plan.child(child, (214.0, 80.0, 50.0, 20.0));
    plan.relate(1, grandchild);
    let routing = plan.try_route().expect("道筋を引ける");
    let arrow = routing.lines.iter().find(|line| line.arrow).expect("矢印");
    let line = line_of(&plan, &routing, TREE, 1, child);
    assert_eq!(
        (line.points[0], line.bundle),
        (arrow.points[0], arrow.bundle)
    );
    let split = line.split.expect("色を変える点");
    assert_eq!(split.segment, line.points.len() - 3);
    assert!(split.length > 6.0, "{split:?}");
}

#[test]
fn short_corners_change_color_at_the_middle_of_the_run() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    // 縦の線が 8 しかない子。丸めは半分の 4
    let child = plan.child(1, (112.0, 32.0, 50.0, 20.0));
    plan.child(1, (112.0, 72.0, 50.0, 20.0));
    let routing = plan.try_route().expect("道筋を引ける");
    let split = line_of(&plan, &routing, TREE, 1, child).split;
    let split = split.expect("色を変える点");
    assert_eq!(split.segment, 1);
    assert!((split.length - 4.0).abs() < TOL, "{split:?}");
}

#[test]
fn relations_keep_one_color() {
    let (mut plan, children) = family();
    plan.relate(children[0], children[3]);
    let routing = plan.try_route().expect("道筋を引ける");
    for line in &routing.lines {
        assert_eq!(line.split.is_some(), !line.arrow);
    }
}

// ---- 一緒に動く相手 ----

#[test]
fn tree_lines_move_with_the_parent_the_nearest_child_and_the_child() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let far = plan.child(1, (150.0, 0.0, 50.0, 20.0));
    let near = plan.child(1, (112.0, 80.0, 50.0, 20.0));
    let routing = plan.try_route().expect("道筋を引ける");
    for child in [far, near] {
        let line = line_of(&plan, &routing, TREE, 1, child);
        // 分かれ目は、どの子への線でも、いちばん手前の子と動く
        let expected = [
            on(1, Side::Bottom),
            on(near, Side::Left),
            on(child, Side::Bottom),
        ];
        assert_eq!(line.anchors, expected);
        assert_eq!(
            line.start_anchors,
            [on(1, Side::Right), on(1, Side::Bottom)]
        );
        let end = [on(child, Side::Left), on(child, Side::Bottom)];
        assert_eq!(line.end_anchors, end);
    }
}

#[test]
fn arrows_move_with_the_title_of_the_target() {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let target = plan.alone(2, (200.0, 100.0, 40.0, 20.0));
    plan.relate(source, target);
    let routing = plan.try_route().expect("道筋を引ける");
    let line = line_of(&plan, &routing, CHAIN, source, target);
    // 途中の縦の線 (124) に向かい合うのは、行き先の左の辺だけ (始点の箱は線の上の端より上)
    let expected = [
        on(source, Side::Bottom),
        on(target, Side::Left),
        on(target, Side::Title),
    ];
    assert_eq!(line.anchors, expected);
    assert_eq!(
        line.end_anchors,
        [on(target, Side::Left), on(target, Side::Title)]
    );
}

#[test]
fn a_line_halfway_between_two_nodes_moves_with_the_one_before_it() {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let target = plan.alone(2, (200.0, 100.0, 40.0, 20.0));
    // 縦の線 (124) の両側に、同じ 30 ずつ離れたノード
    let before = plan.alone(2, (54.0, 50.0, 40.0, 20.0));
    plan.alone(2, (154.0, 50.0, 40.0, 20.0));
    plan.relate(source, target);
    let routing = plan.try_route().expect("道筋を引ける");
    let line = line_of(&plan, &routing, CHAIN, source, target);
    assert_eq!(line.points[1][0], 124.0);
    assert_eq!(line.anchors[1], on(before, Side::Right));
}

#[test]
fn lines_of_open_details_move_with_the_title() {
    let mut plan = Plan::with_root((0.0, 0.0, 60.0, 80.0));
    let child = plan.child(1, (112.0, 100.0, 50.0, 60.0));
    for id in [1, child] {
        let title = Title {
            middle: 10.0,
            right: 40.0,
            open: true,
            boxed: false,
        };
        plan.routing.measured.titles.insert(id, title);
    }
    let routing = plan.try_route().expect("道筋を引ける");
    let line = line_of(&plan, &routing, TREE, 1, child);
    assert_eq!(line.start_anchors[1], on(1, Side::Title));
    assert_eq!(line.end_anchors[1], on(child, Side::Title));
    assert_eq!(line.anchors.first(), Some(&on(1, Side::Title)));
    assert_eq!(line.anchors.last(), Some(&on(child, Side::Title)));
}

#[test]
fn lines_going_down_move_with_the_middle() {
    let mut plan = Plan::with_root((100.0, 0.0, 60.0, 20.0));
    plan.direction = Some(Direction::Tb);
    let left = plan.child(1, (0.0, 80.0, 60.0, 20.0));
    let right = plan.child(1, (200.0, 80.0, 60.0, 20.0));
    let routing = plan.try_route().expect("道筋を引ける");
    for child in [left, right] {
        let line = line_of(&plan, &routing, TREE, 1, child);
        let [first, .., last] = line.anchors.as_slice() else {
            panic!("曲がる線: {line:?}");
        };
        assert_eq!(*first, on(1, Side::Middle));
        assert_eq!(*last, on(child, Side::Middle));
        assert_eq!(
            line.start_anchors,
            [on(1, Side::Middle), on(1, Side::Bottom)]
        );
        assert_eq!(
            line.end_anchors,
            [on(child, Side::Middle), on(child, Side::Top)]
        );
        let fork = line.anchors[1].expect("分かれ目の相手");
        assert_eq!(fork.side, Side::Top);
    }
}

#[test]
fn random_lines_have_an_anchor_for_every_run() {
    for_random_plans(0..200, 6, |seed, plan| {
        let routing = plan.try_route().expect("道筋を引ける");
        let mut lanes = Vec::new();
        for line in &routing.lines {
            let what = format!("種 {seed}: {line:?}");
            assert_eq!(line.anchors.len() + 1, line.points.len(), "{what}");
            assert!(line.anchors.iter().all(Option::is_some), "{what}");
            let ends = line.start_anchors.iter().chain(&line.end_anchors);
            assert!(ends.into_iter().all(Option::is_some), "{what}");
            assert_eq!(line.split.is_some(), !line.arrow, "{what}");
            if let Some(split) = line.split {
                let [from, to] = [line.points[split.segment], line.points[split.segment + 1]];
                let length = (to[0] - from[0]).abs() + (to[1] - from[1]).abs();
                assert!((0.0..=length + TOL).contains(&split.length), "{what}");
            }
            for (place, pair) in line.points.windows(2).enumerate() {
                let is_middle = 0 < place && place + 2 < line.points.len();
                if is_middle && pair[0][0] == pair[1][0] {
                    let [a, b] = [pair[0][1], pair[1][1]];
                    let span = [a.min(b), a.max(b)];
                    lanes.push((line.bundle, pair[0][0], span, line.anchors[place]));
                }
            }
        }
        // 同じまとまりの線が重なって通る縦の線は、同じ相手と動く (別々に動くと、重なりが割れる)
        for (index, a) in lanes.iter().enumerate() {
            for b in &lanes[index + 1..] {
                if a.0 == b.0 && a.1 == b.1 && a.2[0] < b.2[1] && b.2[0] < a.2[1] {
                    assert_eq!(a.3, b.3, "種 {seed}: {a:?} と {b:?}");
                }
            }
        }
    });
}

// ---- 枠のラベル ----

// 上から下の図。枠の左の辺は 100、上の辺は 80。子の真ん中 middle へ、枠の外の親から線が下りる
fn entered_frame(middle: f64, label: Option<f64>) -> Vec<LabelShift> {
    let mut plan = Plan::with_root((300.0, 0.0, 60.0, 20.0));
    plan.direction = Some(Direction::Tb);
    let child = plan.child(1, (middle - 10.0, 88.0, 20.0, 20.0));
    let other = plan.child(1, (380.0, 88.0, 20.0, 20.0));
    plan.groups.push(frame("a", None));
    for member in [child, other] {
        plan.groups_of.insert(member, vec!["a".to_string()]);
    }
    plan.outlines = vec![Some(rect((100.0, 80.0, 308.0, 42.0)))];
    if let Some(width) = label {
        plan.routing.measured.labels.insert(0, width);
    }
    plan.try_route().expect("道筋を引ける").label_shifts
}

#[test]
fn label_moves_5_to_the_right_of_a_line_that_crosses_it() {
    // ラベルは 106 から 146。線は 120 を通る
    let shifts = entered_frame(120.0, Some(40.0));
    let [shift] = shifts.as_slice() else {
        panic!("ずらす枠は 1 つ: {shifts:?}");
    };
    assert_eq!((shift.group, shift.dx), (0, 25.0));
}

#[test]
fn label_stays_when_no_line_is_near_it() {
    // 線は 152。ラベルの右の端 146 から 5 より離れている
    assert_eq!(entered_frame(152.0, Some(40.0)), []);
}

#[test]
fn label_stays_when_its_width_is_unknown() {
    assert_eq!(entered_frame(120.0, None), []);
}

// 右の端が right の枠へ、middle を通って線が下りる図の、ラベルの場所
fn dx_in_a_narrow_frame(right: f64, middle: f64, width: f64) -> Option<f64> {
    let mut plan = Plan::with_root((300.0, 0.0, 60.0, 20.0));
    plan.direction = Some(Direction::Tb);
    let child = plan.child(1, (middle - 10.0, 88.0, 20.0, 20.0));
    plan.groups.push(frame("a", None));
    plan.groups_of.insert(child, vec!["a".to_string()]);
    plan.outlines = vec![Some(rect((100.0, 80.0, right - 100.0, 42.0)))];
    plan.routing.measured.labels.insert(0, width);
    let shifts = plan.try_route().expect("道筋を引ける").label_shifts;
    shifts.first().map(|shift| shift.dx)
}

#[test]
fn label_moves_to_the_left_when_the_right_leaves_less_than_half_on_the_frame() {
    // 右なら 185 から 265 で、枠 (100 から 200) に残るのは 15。左なら 95 から 175
    assert_eq!(dx_in_a_narrow_frame(200.0, 180.0, 80.0), Some(-5.0));
}

#[test]
fn label_longer_than_its_frame_starts_over_the_frame() {
    // どちらへずらしても半分は残らない。右なら 135 から始まり、枠 (100 から 160) の上に始まりが残る
    assert_eq!(dx_in_a_narrow_frame(160.0, 130.0, 120.0), Some(35.0));
}

// 枠から出る線は、ラベルのほうをよける。よける場所がなくても、ラベルは動かない
#[test]
fn label_stays_when_a_line_leaves_the_frame() {
    let mut plan = Plan::with_root((0.0, 100.0, 40.0, 20.0));
    let upper = plan.child(1, (92.0, 60.0, 50.0, 20.0));
    let target = plan.child(upper, (194.0, 60.0, 50.0, 20.0));
    let source = plan.child(1, (92.0, 120.0, 50.0, 20.0));
    plan.relate(source, target);
    plan.groups.push(frame("a", None));
    plan.groups_of.insert(source, vec!["a".to_string()]);
    plan.outlines = vec![Some(rect((84.0, 112.0, 66.0, 42.0)))];
    // ラベルは 90 から 240 まで。線の曲がれる所 (142 から 181) を全部ふさぐ
    plan.routing.measured.labels.insert(0, 150.0);
    let shifts = plan.try_route().expect("道筋を引ける").label_shifts;
    assert_eq!(shifts, []);
}

// ---- 図の範囲 ----

#[test]
fn bounds_hold_the_nodes_and_the_lines() {
    for_random_plans(0..100, 6, |seed, plan| {
        let routing = plan.try_route().expect("道筋を引ける");
        let mut edges = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        let mut hold = |x: f64, y: f64| {
            edges = [
                edges[0].min(x),
                edges[1].min(y),
                edges[2].max(x),
                edges[3].max(y),
            ];
        };
        for rect in plan.rects.values() {
            hold(rect.x, rect.y);
            hold(rect.x + rect.width, rect.y + rect.height);
        }
        for &[x, y] in routing.lines.iter().flat_map(|line| &line.points) {
            hold(x, y);
        }
        let Rect {
            x,
            y,
            width,
            height,
        } = routing.bounds;
        let found = [x, y, x + width, y + height];
        let near = found.iter().zip(edges).all(|(a, b)| (a - b).abs() < TOL);
        assert!(near, "種 {seed}: {found:?} と {edges:?}");
    });
}

#[test]
fn bounds_leave_out_the_root_that_is_not_drawn() {
    let mut plan = Plan::with_root((-500.0, 0.0, 60.0, 20.0));
    let child = plan.child(1, (112.0, 0.0, 50.0, 20.0));
    plan.child(child, (214.0, 0.0, 50.0, 20.0));
    plan.routing.hidden_root = Some(1);
    let bounds = plan.try_route().expect("道筋を引ける").bounds;
    assert_eq!((bounds.x, bounds.width), (112.0, 152.0));
}

// ---- 道筋だけを求める線 ----

fn extra(kind: VisibleEdgeKind, source: u32, target: u32) -> ExtraLine {
    ExtraLine {
        source,
        target,
        kind,
        key: format!("{source}>{target}"),
    }
}

#[test]
fn extra_line_shares_the_road_of_its_source() {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let upper = plan.alone(2, (200.0, 40.0, 60.0, 20.0));
    let lower = plan.alone(2, (200.0, 100.0, 60.0, 20.0));
    plan.relate(source, upper);
    plan.routing.extra_lines = vec![extra(VisibleEdgeKind::Depends, source, lower)];
    let routing = plan.try_route().expect("道筋を引ける");
    let [line, removed] = routing.lines.as_slice() else {
        panic!("線は 2 本: {:?}", routing.lines);
    };
    assert_eq!((removed.edge, removed.extra), (None, Some(0)));
    assert_eq!(removed.bundle, line.bundle);
    // 出口から同じ所で曲がり、上の線の上を通ってから分かれる
    assert_eq!(removed.points[..2], line.points[..2]);
    assert_eq!(removed.points.last(), Some(&[200.0, 110.0]));
    assert!(removed.arrow && !removed.forced, "{removed:?}");
    assert_eq!(removed.anchors.len(), removed.points.len() - 1);
    assert_eq!(
        removed.end_anchors,
        [on(lower, Side::Left), on(lower, Side::Title)]
    );
}

#[test]
fn extra_line_of_another_node_starts_a_new_bundle_beside_the_lines() {
    let mut plan = Plan::new();
    let first = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let second = plan.alone(2, (0.0, 30.0, 60.0, 20.0));
    let upper = plan.alone(2, (200.0, 100.0, 60.0, 20.0));
    let lower = plan.alone(2, (200.0, 130.0, 60.0, 20.0));
    plan.relate(first, upper);
    let before = plan.try_route().expect("道筋を引ける").lines;
    plan.routing.extra_lines = vec![extra(VisibleEdgeKind::Depends, second, lower)];
    let lines = plan.try_route().expect("道筋を引ける").lines;
    assert_eq!(lines[..1], before[..]);
    assert_ne!(lines[1].bundle, lines[0].bundle);
    let [kept, removed] = [&lines[0], &lines[1]].map(|line| line.points[1][0]);
    assert!((kept - removed).abs() >= 10.0 - TOL, "{lines:?}");
}

#[test]
fn extra_lines_without_a_place_are_left_out() {
    let mut plan = Plan::with_root((0.0, 0.0, 60.0, 20.0));
    let child = plan.child(1, (112.0, 0.0, 50.0, 20.0));
    let kind = VisibleEdgeKind::Depends;
    plan.routing.hidden_root = Some(1);
    plan.routing.extra_lines = vec![
        extra(kind, child, child),
        extra(kind, child, 999),
        extra(VisibleEdgeKind::Tree, 1, child),
    ];
    assert_eq!(plan.try_route().expect("道筋を引ける").lines, []);
}

#[test]
fn extra_lines_change_nothing_of_the_other_lines() {
    let kinds = [
        VisibleEdgeKind::Depends,
        VisibleEdgeKind::Tree,
        VisibleEdgeKind::Chain,
    ];
    let [drawn, forced] = [Cell::new(0), Cell::new(0)];
    for_random_plans(0..200, 6, |seed, plan| {
        let before = plan.try_route().expect("道筋を引ける");
        let mut ids: Vec<u32> = plan.rects.keys().copied().collect();
        ids.sort_unstable();
        let mut more = plan.clone();
        for step in 0..3 {
            let pick = |by: u64| {
                ids[(seed.wrapping_mul(by).wrapping_add(step) % ids.len() as u64) as usize]
            };
            let kind = kinds[(seed + step) as usize % kinds.len()];
            more.routing
                .extra_lines
                .push(extra(kind, pick(7), pick(31)));
        }
        let after = more.try_route().expect("道筋を引ける");
        let own = before.lines.len();
        assert_eq!(after.lines[..own], before.lines[..], "種 {seed}");
        assert_eq!(after.label_shifts, before.label_shifts, "種 {seed}");
        assert_eq!(after.joins, before.joins, "種 {seed}");
        for line in &after.lines[own..] {
            let slant = line
                .points
                .windows(2)
                .any(|pair| pair[0][0] != pair[1][0] && pair[0][1] != pair[1][1]);
            assert!(!slant && line.extra.is_some(), "種 {seed}: {line:?}");
            drawn.set(drawn.get() + 1);
            forced.set(forced.get() + usize::from(line.forced));
        }
    });
    println!(
        "足した線 {} 本、よけるのをあきらめた線 {} 本",
        drawn.get(),
        forced.get()
    );
    assert!(drawn.get() > 300);
}
