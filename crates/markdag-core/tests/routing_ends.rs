// 線の端の細かい決まりの確かめ: 小さな段をなくす高さ、詳細を開いたノードの高さ、戻る線、閉じた枝、描けない線の扱い。
// 矩形は (x, y, 幅, 高さ)、期待は線の決まりから計算して書く
use markdag_core::layout::routing::Title;

mod common;
use common::routing::{DrawnLine, Plan, assert_near, assert_points, for_random_plans};

// 出口が (60, 20) の始点と、左の端 200、上の端 top の行き先
fn pair(top: f64) -> (Plan, u32, u32) {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let target = plan.alone(2, (200.0, top, 40.0, 20.0));
    plan.relate(source, target);
    (plan, source, target)
}

// 上の行き先に、ツリーの線も入る
fn pair_with_parent(top: f64) -> (Plan, u32, u32) {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let parent = plan.alone(2, (0.0, 200.0, 60.0, 20.0));
    let target = plan.child(parent, (200.0, top, 40.0, 20.0));
    plan.relate(source, target);
    (plan, source, target)
}

// ---- 小さな段 ----

#[test]
fn arrow_goes_straight_when_the_step_is_12_or_less() {
    // 題の高さは top + 10。出口の高さ 20 との差は 5、10 (同じ行)、12、12
    for top in [5.0, 15.0, 0.0, 20.0, -2.0, 22.0] {
        let (plan, source, target) = pair(top);
        let drawing = plan.route();
        assert_points(drawing.line(source, target), &[[60.0, 20.0], [200.0, 20.0]]);
    }
}

#[test]
fn arrow_keeps_a_step_of_more_than_12() {
    for top in [-3.0, 23.0, 24.0, 80.0] {
        let (plan, source, target) = pair(top);
        let drawing = plan.route();
        let line = drawing.line(source, target);
        assert_eq!(line.points.len(), 4, "上の端 {top}: {:?}", line.points);
        assert_near(line.points[3][1], top + 10.0, "題の高さ");
    }
}

#[test]
fn step_is_7_or_less_when_a_tree_line_enters_too() {
    for (top, points) in [
        (5.0, 2),
        (3.0, 2),
        (17.0, 2),
        (2.0, 4),
        (1.0, 4),
        (0.0, 4),
        (18.0, 4),
    ] {
        let (plan, source, target) = pair_with_parent(top);
        let drawing = plan.route();
        let line = drawing.line(source, target);
        assert_eq!(line.points.len(), points, "上の端 {top}: {:?}", line.points);
        // ツリーの線の高さは動かない
        let tree = drawing.line(target - 1, target);
        assert_near(
            tree.points[tree.points.len() - 1][1],
            top + 20.0,
            "下線の高さ",
        );
    }
}

#[test]
fn every_arrow_enters_at_the_height_of_the_straight_one() {
    let (mut plan, source, target) = pair(5.0);
    let below = plan.alone(2, (0.0, 80.0, 60.0, 20.0));
    plan.relate(below, target);
    let drawing = plan.route();
    assert_points(drawing.line(source, target), &[[60.0, 20.0], [200.0, 20.0]]);
    let line = drawing.line(below, target);
    assert_near(line.points[line.points.len() - 1][1], 20.0, "そろえた高さ");
}

#[test]
fn arrows_follow_the_smallest_step() {
    // 差は 8 と 3。3 のほうに合わせる
    let mut plan = Plan::new();
    let far = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let near = plan.alone(2, (0.0, 31.0, 60.0, 0.0));
    let target = plan.alone(2, (200.0, 18.0, 40.0, 20.0));
    plan.relate(far, target);
    plan.relate(near, target);
    let drawing = plan.route();
    assert_points(drawing.line(near, target), &[[60.0, 31.0], [200.0, 31.0]]);
    let line = drawing.line(far, target);
    assert_near(line.points[line.points.len() - 1][1], 31.0, "そろえた高さ");
}

#[test]
fn arrows_follow_the_first_line_when_the_steps_are_the_same() {
    // 出口の高さは 4 と 16 で、行き先の題 (10) との差はどちらも 6
    for is_upper_first in [true, false] {
        let mut plan = Plan::new();
        let upper = plan.alone(2, (200.0, -16.0, 60.0, 20.0));
        let lower = plan.alone(2, (0.0, 6.0, 60.0, 10.0));
        let target = plan.alone(2, (400.0, 0.0, 60.0, 20.0));
        let (sources, height) = if is_upper_first {
            ([upper, lower], 4.0)
        } else {
            ([lower, upper], 16.0)
        };
        for source in sources {
            plan.relate(source, target);
        }
        let drawing = plan.route();
        for source in sources {
            let line = drawing.line(source, target);
            assert_near(
                line.points[line.points.len() - 1][1],
                height,
                "そろえた高さ",
            );
        }
    }
}

#[test]
fn a_line_that_cannot_go_straight_does_not_move_the_arrow() {
    let (mut plan, source, target) = pair(5.0);
    plan.alone(2, (110.0, 5.0, 30.0, 20.0));
    let drawing = plan.route();
    let line = drawing.line(source, target);
    assert!(line.points.len() > 2, "{:?}", line.points);
    assert_near(line.points[line.points.len() - 1][1], 15.0, "題の高さ");
    drawing.assert_kept("間にノードがある図");
}

// 高さ 31 から 33 のすき間を抜けて、題の高さが title の行き先へ入る矢印
fn through_gap(title: f64) -> (Plan, u32, u32) {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 100.0, 60.0, 20.0));
    plan.alone(2, (120.0, 5.0, 200.0, 20.0));
    plan.alone(2, (120.0, 34.0, 200.0, 400.0));
    let target = plan.alone(2, (400.0, title - 10.0, 40.0, 20.0));
    plan.relate(source, target);
    (plan, source, target)
}

#[test]
fn arrow_out_of_a_gap_enters_at_the_height_it_came_at() {
    for title in [30.0, 26.5, 37.5] {
        let (mut plan, source, target) = through_gap(title);
        let above = plan.alone(2, (300.0, -100.0, 60.0, 20.0));
        plan.relate(above, target);
        let drawing = plan.route();
        for source in [source, above] {
            let line = drawing.line(source, target);
            assert_eq!(line.points.len(), 4, "題の高さ {title}: {:?}", line.points);
            assert_near(line.points[3][1], 32.0, "すき間を抜けた高さ");
        }
    }
}

#[test]
fn arrow_out_of_a_gap_keeps_a_step_of_6_or_more() {
    for title in [26.0, 38.0] {
        let (plan, source, target) = through_gap(title);
        let drawing = plan.route();
        let line = drawing.line(source, target);
        assert_eq!(line.points.len(), 6, "題の高さ {title}: {:?}", line.points);
        assert_near(line.points[5][1], title, "題の高さ");
    }
}

#[test]
fn arrow_out_of_a_gap_keeps_its_step_above_a_node() {
    // 行き先のすぐ手前に、上の端 32 のノードがある。高さ 30 の線は上を通れて、32 の線は当たる
    let (mut plan, source, target) = through_gap(30.0);
    plan.alone(2, (372.0, 32.0, 10.0, 20.0));
    let drawing = plan.route();
    let line = drawing.line(source, target);
    assert_eq!(line.points.len(), 6, "{:?}", line.points);
    assert_near(line.points[5][1], 30.0, "題の高さ");
}

#[test]
fn arrow_out_of_a_gap_keeps_its_step_beside_another_line() {
    // 行き先のすぐ手前から、高さ 23 をまっすぐ進む線がある。32 で入ると、間が 10 より狭くなる
    let (mut plan, source, target) = through_gap(34.0);
    let beside = plan.alone(2, (355.0, 10.0, 10.0, 13.0));
    let beyond = plan.alone(2, (500.0, 13.0, 40.0, 20.0));
    plan.relate(beside, beyond);
    let drawing = plan.route();
    assert_points(
        drawing.line(beside, beyond),
        &[[365.0, 23.0], [500.0, 23.0]],
    );
    let line = drawing.line(source, target);
    assert_eq!(line.points.len(), 6, "{:?}", line.points);
    assert_near(line.points[5][1], 34.0, "題の高さ");
}

#[test]
fn tree_line_goes_straight_to_a_child_at_almost_the_same_height() {
    for step in [0.5, 1.0, -1.0] {
        let mut plan = Plan::new();
        let parent = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
        let child = plan.child(parent, (140.0, step, 40.0, 20.0));
        let drawing = plan.route();
        let height = 20.0 + step;
        assert_points(
            drawing.line(parent, child),
            &[[60.0, height], [140.0, height]],
        );
    }
}

#[test]
fn tree_line_keeps_a_step_of_more_than_1() {
    for step in [1.5, -1.5, 8.0] {
        let mut plan = Plan::new();
        let parent = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
        let child = plan.child(parent, (140.0, step, 40.0, 20.0));
        let line = plan.route().line(parent, child).clone();
        assert_eq!(line.points.len(), 4, "差 {step}: {:?}", line.points);
        assert_near(line.points[0][1], 20.0, "下線の高さ");
    }
}

#[test]
fn every_line_leaves_at_the_height_of_the_nearest_child() {
    // 子の下線は、親の下線から -30、0.75、30.5 の所。親から出る矢印も、同じ所から出る
    let mut plan = Plan::new();
    let parent = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let children = [-30.0, 0.75, 30.5].map(|top| plan.child(parent, (140.0, top, 40.0, 20.0)));
    let other = plan.alone(2, (140.0, 100.0, 40.0, 20.0));
    plan.relate(parent, other);
    let drawing = plan.route();
    for target in children.into_iter().chain([other]) {
        let start = drawing.line(parent, target).points[0];
        assert_near(start[1], 20.75, "いちばん近い子の高さ");
    }
    assert_eq!(drawing.line(parent, children[1]).bends(), 0);
}

#[test]
fn tree_line_going_down_goes_straight_to_a_child_almost_below() {
    let mut plan = Plan::new();
    plan.direction = Some(markdag_core::types::Direction::Tb);
    let parent = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let child = plan.child(parent, (0.5, 100.0, 60.0, 20.0));
    let drawing = plan.route();
    let line = drawing.line(parent, child);
    assert_eq!(line.bends(), 0, "{:?}", line.points);
    assert_near(line.points[0][0], 30.5, "子の真ん中");
}

// ---- 詳細を開いたノード ----

fn open(plan: &mut Plan, id: u32) {
    let title = Title {
        middle: 10.0,
        right: 40.0,
        open: true,
        boxed: false,
    };
    plan.routing.measured.titles.insert(id, title);
}

#[test]
fn open_details_are_joined_at_the_title() {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 0.0, 60.0, 80.0));
    let child = plan.child(source, (112.0, 100.0, 50.0, 60.0));
    let target = plan.alone(2, (300.0, 200.0, 50.0, 60.0));
    plan.relate(source, target);
    for id in [source, child, target] {
        open(&mut plan, id);
    }
    let drawing = plan.route();
    let tree = drawing.line(source, child);
    let points = [[60.0, 10.0], [100.0, 10.0], [100.0, 110.0], [112.0, 110.0]];
    assert_points(tree, &points);
    let arrow = drawing.line(source, target);
    assert_eq!(arrow.points[0], [60.0, 10.0]);
    assert_near(arrow.points[arrow.points.len() - 1][1], 210.0, "題の高さ");
}

#[test]
fn both_lines_into_open_details_stand_apart() {
    let mut plan = Plan::new();
    let parent = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let target = plan.child(parent, (112.0, 100.0, 50.0, 60.0));
    let source = plan.alone(2, (0.0, 300.0, 60.0, 20.0));
    plan.relate(source, target);
    open(&mut plan, target);
    let drawing = plan.route();
    let end_of = |from: u32| drawing.line(from, target).points.last().copied();
    // 題の高さは 110。ツリーの線は 6 下、矢印は 4 上
    assert_eq!(end_of(parent), Some([112.0, 116.0]));
    assert_eq!(end_of(source), Some([112.0, 106.0]));
}

#[test]
fn closed_details_are_joined_at_the_underline() {
    let mut plan = Plan::with_root((0.0, 0.0, 60.0, 20.0));
    let child = plan.child(1, (112.0, 100.0, 50.0, 40.0));
    let title = Title {
        middle: 10.0,
        right: 40.0,
        open: false,
        boxed: false,
    };
    plan.routing.measured.titles.insert(child, title);
    let drawing = plan.route();
    let line = drawing.line(1, child);
    assert_eq!(line.points.last(), Some(&[112.0, 140.0]));
}

// ---- 戻る線 ----

#[test]
fn line_back_leaves_from_the_right_and_enters_from_the_left() {
    let mut plan = Plan::new();
    let source = plan.alone(2, (300.0, 0.0, 60.0, 20.0));
    let target = plan.alone(2, (100.0, 100.0, 60.0, 20.0));
    plan.relate(source, target);
    let drawing = plan.route();
    let line = drawing.line(source, target);
    assert!(line.back && !line.forced, "{line:?}");
    // 右、縦、左、縦、右。これより少ない曲がりでは着けない
    assert_eq!(line.bends(), 4, "{:?}", line.points);
    assert_eq!(line.points[0], [360.0, 20.0]);
    assert_eq!(line.points.last(), Some(&[100.0, 110.0]));
    let stretches = line.stretches();
    let [first, .., last] = stretches.as_slice() else {
        panic!("{:?}", line.points);
    };
    assert!(first.level && first.step() >= 12.0, "{:?}", line.points);
    assert!(last.level && last.step() >= 13.0, "{:?}", line.points);
    drawing.assert_kept("戻る線");
}

#[test]
fn line_back_goes_around_the_nodes_between() {
    let mut plan = Plan::new();
    let source = plan.alone(2, (400.0, 0.0, 60.0, 20.0));
    let target = plan.alone(2, (100.0, 0.0, 60.0, 20.0));
    plan.alone(2, (230.0, -60.0, 80.0, 140.0));
    plan.relate(source, target);
    let drawing = plan.route();
    let line = drawing.line(source, target);
    assert!(line.back && !line.forced, "{line:?}");
    drawing.assert_kept("間にノードがある戻る線");
}

#[test]
fn random_lines_back_are_never_given_up() {
    for_random_plans(0..200, 4, |seed, plan| {
        let drawing = plan.route();
        // 右へ進んで着ける幅があるのに、ほかのノードにふさがれて戻った線は、行き先を送る計算で直すので見ない
        let has_no_room = |line: &&DrawnLine| {
            let [Some(from), Some(to)] = [line.points.first(), line.points.last()] else {
                return false;
            };
            !line.is_tree() && to[0] - from[0] < 25.0
        };
        for line in drawing.lines.iter().filter(has_no_room) {
            assert!(!line.forced, "種 {seed}: {line:?}");
            let stretches = line.stretches();
            let [first, .., last] = stretches.as_slice() else {
                panic!("種 {seed}: {line:?}");
            };
            // 線どうしが入らない所では、出口の先を 10 まで縮める
            assert!(first.level && first.step() >= 10.0, "種 {seed}: {line:?}");
            assert!(last.level && last.step() >= 13.0, "種 {seed}: {line:?}");
        }
        drawing.assert_kept(&format!("種 {seed}"));
    });
}

// ---- 閉じた枝 ----

#[test]
fn lines_of_a_folded_branch_keep_the_rules() {
    let source = "---
markdag:
    relations:
        chain:
            - 設計/画面 --> 公開
            - 設計/API --> 公開
            - 公開 --> 要件/聞き取り
---
# 新機能
## 要件
### 聞き取り
## 設計
### 画面
### API
## 公開
";
    let (mut plan, _) = Plan::from_markdown(source).expect("並べられる図");
    let folded = plan.input.nodes.iter().find(|node| node.label == "設計");
    let folded = folded.expect("設計").id;
    plan.input.folded = vec![folded];
    let hidden: Vec<u32> = plan
        .input
        .tree_edges
        .iter()
        .filter(|edge| edge.source == folded)
        .map(|edge| edge.target)
        .collect();
    plan.rects.retain(|id, _| !hidden.contains(id));
    let drawing = plan.route();
    let from_folded = drawing.lines.iter().filter(|line| line.source == folded);
    assert_eq!(
        from_folded.count(),
        1,
        "閉じた枝の線は 1 本: {:?}",
        drawing.lines
    );
    drawing.assert_kept("閉じた枝");
    assert!(drawing.missing().is_empty(), "{:?}", drawing.missing());
}

// ---- 描けない線 ----

#[test]
fn tree_line_that_cannot_avoid_a_node_is_kept_and_counted() {
    let mut plan = Plan::new();
    let parent = plan.alone(2, (0.0, 40.0, 60.0, 20.0));
    let child = plan.child(parent, (112.0, 0.0, 50.0, 20.0));
    // 子を丸ごと覆うノード。どこを通っても、この上に乗る
    plan.alone(2, (90.0, -30.0, 100.0, 70.0));
    let drawing = plan.route();
    let line = drawing.line(parent, child);
    assert!(line.forced, "{line:?}");
    assert_eq!(drawing.routing.stats.forced, 1);
    let points = [[60.0, 60.0], [100.0, 60.0], [100.0, 20.0], [112.0, 20.0]];
    assert_points(line, &points);
}
