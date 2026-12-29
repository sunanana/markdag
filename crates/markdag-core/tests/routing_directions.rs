// 上から下の図と、向きを書いた枠の入口の線の確かめ。
// 向きを書いた枠が兄弟だけを囲むとき、親からの線は枠の辺を 1 か所で横切り、枠の中で分かれる。
// 矩形は (x, y, 幅, 高さ)、期待は線の決まりから計算して書く
use std::collections::BTreeSet;

use markdag_core::layout::project::VisibleEdgeKind;
use markdag_core::layout::routing::{RoutedLine, Routing, Title};
use markdag_core::types::{Direction, GroupDef, Rect};

mod common;
use common::routing::{Dice, Plan, TOL, assert_near, assert_points, rect};

const LR: Direction = Direction::Lr;
const TB: Direction = Direction::Tb;
// 上から下の範囲で、開閉の丸の下の端が下線から下がる量
const FOLD_END: f64 = 4.2 + 6.0;

type Place = (f64, f64, f64, f64);

fn enclose(
    plan: &mut Plan,
    id: &str,
    direction: Option<Direction>,
    members: &[u32],
    outline: Place,
) {
    plan.groups.push(GroupDef {
        id: id.to_string(),
        label: id.to_string(),
        color: None,
        boundary: true,
        defined: true,
        icon: None,
        direction,
    });
    for &member in members {
        let groups = plan.groups_of.entry(member).or_default();
        groups.push(id.to_string());
    }
    plan.outlines.push(Some(rect(outline)));
}

fn going(direction: Direction) -> Plan {
    let mut plan = Plan::new();
    plan.direction = Some(direction);
    plan
}

// 種類、始点、行き先で選んだ線
fn found(plan: &Plan, routing: &Routing, source: u32, target: u32) -> RoutedLine {
    let edges = plan.edges();
    let mut lines = routing.lines.iter();
    let line = lines.find(|line| {
        let edge = line.edge.map(|index| &edges[index]);
        edge.is_some_and(|edge| (edge.source, edge.target) == (source, target))
    });
    line.expect("描いた線").clone()
}

#[track_caller]
fn assert_road(plan: &Plan, source: u32, target: u32, expected: &[[f64; 2]]) {
    let routing = plan.try_route().expect("道筋を引ける");
    let line = found(plan, &routing, source, target);
    let near = line.points.len() == expected.len()
        && line
            .points
            .iter()
            .zip(expected)
            .all(|(a, b)| (a[0] - b[0]).abs() <= TOL && (a[1] - b[1]).abs() <= TOL);
    assert!(
        near,
        "{source} → {target}\n  期待 {expected:?}\n  結果 {:?}",
        line.points
    );
    assert!(!line.forced, "{line:?}");
}

// ---- 枠の入口 ----

// 左から右の親 (出口 (60, 60)) と、上から下の枠の中の 2 つ
fn across_to_down() -> (Plan, u32, [u32; 2]) {
    let mut plan = Plan::new();
    let parent = plan.alone(2, (0.0, 40.0, 60.0, 20.0));
    let screen = plan.child(parent, (152.0, 60.0, 50.0, 20.0));
    let api = plan.child(parent, (207.0, 60.0, 40.0, 20.0));
    let outline = (144.0, 20.0, 111.0, 74.0);
    enclose(&mut plan, "a", Some(TB), &[screen, api], outline);
    (plan, parent, [screen, api])
}

#[test]
fn line_into_a_frame_going_down_crosses_its_left_side() {
    let (plan, parent, [screen, api]) = across_to_down();
    // 枠の 20 手前で高さを変え、枠の上の辺から 20 の所で分かれて、それぞれの子の上へ下りる
    let to = |middle: f64| {
        [
            [60.0, 60.0],
            [124.0, 60.0],
            [124.0, 40.0],
            [middle, 40.0],
            [middle, 60.0],
        ]
    };
    assert_road(&plan, parent, screen, &to(177.0));
    assert_road(&plan, parent, api, &to(227.0));
}

#[test]
fn sibling_outside_the_frame_parts_at_the_same_place() {
    let (mut plan, parent, [screen, _]) = across_to_down();
    let store = plan.child(parent, (144.0, 110.0, 40.0, 20.0));
    let points = [[60.0, 60.0], [124.0, 60.0], [124.0, 130.0], [144.0, 130.0]];
    assert_road(&plan, parent, store, &points);
    let routing = plan.try_route().expect("道筋を引ける");
    let line = found(&plan, &routing, parent, screen);
    assert_near(line.points[1][0], 124.0, "分かれ目");
}

#[test]
fn line_into_a_frame_going_across_crosses_its_top_side() {
    let mut plan = going(TB);
    let parent = plan.alone(2, (100.0, 0.0, 60.0, 20.0));
    let first = plan.child(parent, (132.0, 82.0, 50.0, 20.0));
    let second = plan.child(parent, (132.0, 109.0, 50.0, 20.0));
    let outline = (100.0, 74.0, 90.0, 69.0);
    enclose(&mut plan, "a", Some(LR), &[first, second], outline);
    // 枠の上の辺の 20 手前で横へ動き、枠の左の辺から 20 の所を下りて分かれる
    let to = |height: f64| {
        [
            [130.0, 20.0 + FOLD_END],
            [130.0, 54.0],
            [120.0, 54.0],
            [120.0, height],
            [132.0, height],
        ]
    };
    assert_road(&plan, parent, first, &to(102.0));
    assert_road(&plan, parent, second, &to(129.0));
}

#[test]
fn line_into_a_frame_going_the_same_way_parts_inside_it() {
    let mut plan = Plan::new();
    let parent = plan.alone(2, (0.0, 40.0, 60.0, 20.0));
    let first = plan.child(parent, (144.0, 28.0, 50.0, 20.0));
    let second = plan.child(parent, (144.0, 64.0, 50.0, 20.0));
    let outline = (112.0, 20.0, 90.0, 78.0);
    enclose(&mut plan, "a", Some(LR), &[first, second], outline);
    let to = |height: f64| {
        [
            [60.0, 60.0],
            [132.0, 60.0],
            [132.0, height],
            [144.0, height],
        ]
    };
    assert_road(&plan, parent, first, &to(48.0));
    assert_road(&plan, parent, second, &to(84.0));
}

// 詳細を開いたノードは、上から下の範囲では下線のままなので、下線の高さに入る。下線のない箱だけが真ん中に入る
#[test]
fn line_into_a_box_without_an_underline_enters_at_its_middle() {
    for (boxed, height) in [(false, 80.0), (true, 70.0)] {
        let mut plan = Plan::new();
        let parent = plan.alone(2, (0.0, 40.0, 60.0, 20.0));
        let child = plan.child(parent, (152.0, 60.0, 50.0, 20.0));
        enclose(
            &mut plan,
            "a",
            Some(TB),
            &[child],
            (144.0, 20.0, 66.0, 74.0),
        );
        let title = Title {
            middle: 10.0,
            right: 50.0,
            open: true,
            boxed,
        };
        plan.routing.measured.titles.insert(child, title);
        let end = plan.route().line(parent, child).points.last().copied();
        assert_eq!(end, Some([152.0, height]), "箱 {boxed}");
    }
}

#[test]
fn line_from_below_the_frame_turns_before_it() {
    let mut plan = Plan::new();
    // 出口の高さ 200 は、枠の下の端 98 より下
    let parent = plan.alone(2, (0.0, 180.0, 60.0, 20.0));
    let first = plan.child(parent, (144.0, 28.0, 50.0, 20.0));
    let second = plan.child(parent, (144.0, 64.0, 50.0, 20.0));
    let outline = (112.0, 20.0, 90.0, 78.0);
    enclose(&mut plan, "a", Some(LR), &[first, second], outline);
    // 枠の 20 手前で、近いほうの子の高さまで上がってから入る
    let points = [[60.0, 200.0], [92.0, 200.0], [92.0, 84.0], [144.0, 84.0]];
    assert_road(&plan, parent, second, &points);
    let points = [
        [60.0, 200.0],
        [92.0, 200.0],
        [92.0, 84.0],
        [132.0, 84.0],
        [132.0, 48.0],
        [144.0, 48.0],
    ];
    assert_road(&plan, parent, first, &points);
}

#[test]
fn line_going_down_into_a_frame_going_down_parts_20_inside_it() {
    let mut plan = going(TB);
    let parent = plan.alone(2, (100.0, 0.0, 60.0, 20.0));
    let first = plan.child(parent, (88.0, 110.0, 50.0, 20.0));
    let second = plan.child(parent, (150.0, 110.0, 60.0, 20.0));
    let outline = (80.0, 70.0, 138.0, 74.0);
    enclose(&mut plan, "a", Some(TB), &[first, second], outline);
    let to = |middle: f64| {
        [
            [130.0, 20.0 + FOLD_END],
            [130.0, 90.0],
            [middle, 90.0],
            [middle, 110.0],
        ]
    };
    assert_road(&plan, parent, first, &to(113.0));
    assert_road(&plan, parent, second, &to(180.0));
}

#[test]
fn fork_does_not_stand_between_an_outer_frame_and_the_frames_in_it() {
    let mut plan = Plan::new();
    let parent = plan.alone(2, (0.0, 100.0, 60.0, 20.0));
    let upper = [142.0, 207.0].map(|x| plan.child(parent, (x, 60.0, 50.0, 20.0)));
    let lower = [142.0, 207.0].map(|x| plan.child(parent, (x, 180.0, 50.0, 20.0)));
    let all = [upper[0], upper[1], lower[0], lower[1]];
    enclose(&mut plan, "o", None, &all, (112.0, -10.0, 175.0, 246.0));
    enclose(&mut plan, "a", Some(TB), &upper, (134.0, 20.0, 131.0, 74.0));
    enclose(
        &mut plan,
        "b",
        Some(TB),
        &lower,
        (134.0, 140.0, 131.0, 74.0),
    );
    let routing = plan.try_route().expect("道筋を引ける");
    for child in all {
        let line = found(&plan, &routing, parent, child);
        assert_near(line.points[1][0], 92.0, "分かれ目 (外側の枠から 20)");
        let mut uprights = line
            .points
            .windows(2)
            .filter(|pair| pair[0][0] == pair[1][0]);
        let is_between = uprights.any(|pair| 112.0 < pair[0][0] && pair[0][0] < 134.0);
        assert!(!is_between, "2 つの枠の間に立つ: {:?}", line.points);
    }
}

// ---- 上から下の図 ----

#[test]
fn fork_going_down_stands_20_above_a_plain_frame() {
    let mut plan = going(TB);
    let parent = plan.alone(2, (100.0, 0.0, 60.0, 20.0));
    let first = plan.child(parent, (40.0, 100.0, 50.0, 20.0));
    let second = plan.child(parent, (170.0, 100.0, 60.0, 20.0));
    enclose(&mut plan, "a", None, &[first], (32.0, 92.0, 66.0, 42.0));
    for (child, middle) in [(first, 65.0), (second, 200.0)] {
        let points = [
            [130.0, 20.0 + FOLD_END],
            [130.0, 72.0],
            [middle, 72.0],
            [middle, 100.0],
        ];
        assert_road(&plan, parent, child, &points);
    }
}

#[test]
fn tree_line_going_down_makes_room_for_an_arrow() {
    // 幅 60 では 12 左、幅 20 では端から 2 を残して 8 左
    for (width, shift) in [(60.0, 12.0), (20.0, 8.0)] {
        let mut plan = going(TB);
        let parent = plan.alone(2, (100.0, 0.0, 60.0, 20.0));
        let target = plan.child(parent, (100.0, 100.0, width, 20.0));
        let source = plan.alone(2, (300.0, 0.0, 60.0, 20.0));
        plan.relate(source, target);
        let drawing = plan.route();
        let end_of = |from: u32| *drawing.line(from, target).points.last().expect("終わり");
        let middle = 100.0 + width / 2.0;
        assert_eq!(end_of(parent), [middle - shift, 100.0]);
        assert_eq!(end_of(source), [middle, 96.0]);
        drawing.assert_kept("上から下で両方の線が入る図");
    }
}

#[test]
fn arrow_going_down_leaves_and_enters_at_the_middle() {
    let mut plan = going(TB);
    let source = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let target = plan.alone(2, (200.0, 100.0, 40.0, 20.0));
    plan.relate(source, target);
    let drawing = plan.route();
    let line = drawing.line(source, target);
    let [start, turn, _, end] = line.points.as_slice() else {
        panic!("曲がりは 2 つ: {:?}", line.points);
    };
    assert_eq!((*start, *end), ([30.0, 20.0], [220.0, 96.0]));
    // 横の線は、始点の下 (空き 6) と行き先の上 (空き 1) の間
    assert!(32.0 <= turn[1] && turn[1] <= 83.0, "{:?}", line.points);
    drawing.assert_kept("上から下の矢印");
}

#[test]
fn arrow_going_down_goes_straight_when_the_step_is_12_or_less() {
    for shift in [-12.0, -4.0, 4.0, 12.0] {
        let mut plan = going(TB);
        let source = plan.alone(2, (100.0, 0.0, 60.0, 20.0));
        let target = plan.alone(2, (100.0 + shift, 100.0, 60.0, 20.0));
        plan.relate(source, target);
        let drawing = plan.route();
        assert_points(
            drawing.line(source, target),
            &[[130.0, 20.0], [130.0, 96.0]],
        );
    }
}

// 三角の先とノードの間は 4 空いている。そこで曲がると、別の行き先の三角を通り越してから分かれる線になる
#[test]
fn line_past_the_heading_parts_before_its_arrow() {
    let mut plan = going(TB);
    let source = plan.alone(2, (-22.0, 60.0, 44.0, 20.0));
    let heading = plan.alone(2, (-22.0, 120.0, 44.0, 20.0));
    let child = plan.child(heading, (-22.0, 180.0, 44.0, 20.0));
    plan.relate(source, heading);
    plan.relate(source, child);
    let drawing = plan.route();
    assert_points(drawing.line(source, heading), &[[0.0, 80.0], [0.0, 116.0]]);
    let parting = drawing.line(source, child).points[1];
    // 出口から 12 と、三角の先から 13 の間
    assert!((92.0..=103.0).contains(&parting[1]), "{parting:?}");
    drawing.assert_kept("見出しを通り過ぎて子へ入る矢印");
}

#[test]
fn line_back_going_down_enters_from_below() {
    let mut plan = going(TB);
    let source = plan.alone(2, (0.0, 200.0, 60.0, 20.0));
    let target = plan.alone(2, (200.0, 0.0, 60.0, 20.0));
    plan.relate(source, target);
    let drawing = plan.route();
    let line = drawing.line(source, target);
    assert!(line.back && !line.forced, "{line:?}");
    assert_eq!(line.points[0], [30.0, 220.0]);
    // 行き先の下の端 20 から三角の 4、真ん中から右へ 12
    assert_eq!(line.points.last(), Some(&[242.0, 24.0]));
    let stretches = line.stretches();
    let [first, .., last] = stretches.as_slice() else {
        panic!("{:?}", line.points);
    };
    assert!(!first.level && first.step() >= 12.0, "{:?}", line.points);
    assert!(!last.level && last.step() <= -13.0, "{:?}", line.points);
}

// ---- 乱数の図 ----

const NAMES: [&str; 5] = ["甲", "乙", "丙", "丁", "戊"];

// 枝ごとに、子の全部を囲む枠を付けたドキュメント。枠の向きも、図の向きも種で決まる
fn random_document(seed: u64) -> String {
    let dice = &mut Dice::new(seed);
    let mut head = vec!["---".to_string(), "markdag:".to_string()];
    let direction = |dice: &mut Dice| ["LR", "TB"][dice.below(2)];
    head.push(format!("    direction: {}", direction(dice)));
    head.push("    groups:".to_string());
    let mut body = vec!["# 根".to_string()];
    for name in &NAMES[..2 + dice.below(4)] {
        head.push(format!("        {name}:"));
        head.push("            boundary: true".to_string());
        if dice.below(4) > 0 {
            head.push(format!("            direction: {}", direction(dice)));
        }
        body.push(format!("## 枝{name}"));
        for leaf in 0..1 + dice.below(4) {
            let mark = if leaf < 3 {
                format!(" %{name}")
            } else {
                String::new()
            };
            body.push(format!("### {name}の{leaf}{mark}"));
            for twig in 0..dice.below(3) {
                body.push(format!("#### {name}の{leaf}の{twig}"));
            }
        }
    }
    head.push("---".to_string());
    head.extend(body);
    head.join("\n") + "\n"
}

// 線が矩形の辺を横切る所
fn crossings(line: &RoutedLine, outline: &Rect) -> Vec<[f64; 2]> {
    let [left, right] = [outline.x, outline.x + outline.width];
    let [top, bottom] = [outline.y, outline.y + outline.height];
    let mut found = Vec::new();
    for pair in line.points.windows(2) {
        let [[x1, y1], [x2, y2]] = [pair[0], pair[1]];
        let between = |at: f64, a: f64, b: f64| a.min(b) < at && at < a.max(b);
        if y1 == y2 && top < y1 && y1 < bottom {
            let sides = [left, right].into_iter();
            found.extend(
                sides
                    .filter(|&side| between(side, x1, x2))
                    .map(|side| [side, y1]),
            );
        } else if x1 == x2 && left < x1 && x1 < right {
            let sides = [top, bottom].into_iter();
            found.extend(
                sides
                    .filter(|&side| between(side, y1, y2))
                    .map(|side| [x1, side]),
            );
        }
    }
    found
}

#[test]
fn random_lines_enter_a_frame_at_one_place() {
    let mut entries = 0;
    for seed in 0..300 {
        let source = random_document(seed);
        let (plan, result) = Plan::from_markdown(&source).expect("並べられる図");
        let edges = plan.edges();
        for entry in &result.routing.frame_entries {
            let group = &plan.groups[entry.group].id;
            let mut frames = result.frames.iter();
            let frame = frames.find(|frame| {
                frame.frame.group.id == *group
                    && frame.frame.members.iter().min() == Some(&entry.member)
            });
            let Some(outline) = frame.and_then(|frame| frame.outline) else {
                continue;
            };
            entries += 1;
            let mut places = BTreeSet::new();
            for line in &result.routing.lines {
                let edge = &edges[line.edge.expect("図の線")];
                let is_entering = edge.kind == VisibleEdgeKind::Tree
                    && edge.source == entry.parent
                    && entry.roots.contains(&edge.target);
                if !is_entering {
                    continue;
                }
                assert!(!line.forced, "種 {seed}: {line:?}\n{source}");
                let crossed = crossings(line, &outline);
                assert_eq!(
                    crossed.len(),
                    1,
                    "種 {seed}: {line:?} {outline:?}\n{source}"
                );
                places.extend(crossed.iter().map(|point| point.map(f64::to_bits)));
            }
            assert_eq!(places.len(), 1, "種 {seed}: {entry:?}\n{source}");
        }
    }
    assert!(entries > 300, "枠の入口が {entries} しかない");
}
