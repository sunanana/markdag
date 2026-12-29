// 向きを書いていない枠のある、左から右の図の線の確かめ: 分かれ目の線の場所、枠の辺からの空き、関係のない枠とラベルのよけ方。
// 矩形は (x, y, 幅, 高さ)、期待は線の決まりから計算して書く
use markdag_core::types::GroupDef;

mod common;
use common::routing::{Dice, Drawing, Plan, assert_near, assert_points, rect};

// 枠を足す。書いた順に、外側の枠を先にする
fn enclose(plan: &mut Plan, id: &str, members: &[u32], outline: (f64, f64, f64, f64)) {
    plan.groups.push(GroupDef {
        id: id.to_string(),
        label: id.to_string(),
        color: None,
        boundary: true,
        defined: true,
        icon: None,
        direction: None,
    });
    for &member in members {
        let groups = plan.groups_of.entry(member).or_default();
        groups.push(id.to_string());
    }
    plan.outlines.push(Some(rect(outline)));
}

// ---- 分かれ目の線 ----

#[test]
fn fork_stands_20_before_the_frame_for_every_child() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let [first, second, outside] =
        [0.0, 40.0, 100.0].map(|top| plan.child(1, (112.0, top, 50.0, 20.0)));
    enclose(&mut plan, "a", &[first, second], (104.0, -8.0, 66.0, 82.0));
    let drawing = plan.route();
    let fork = 104.0 - 20.0;
    let points = [[60.0, 60.0], [fork, 60.0], [fork, 20.0], [112.0, 20.0]];
    assert_points(drawing.line(1, first), &points);
    assert_points(drawing.line(1, second), &[[60.0, 60.0], [112.0, 60.0]]);
    // 枠の外の兄弟も、同じ所で分かれる
    let points = [[60.0, 60.0], [fork, 60.0], [fork, 120.0], [112.0, 120.0]];
    assert_points(drawing.line(1, outside), &points);
}

#[test]
fn fork_stands_outside_the_outer_of_two_frames() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let children = [0.0, 80.0].map(|top| plan.child(1, (118.0, top, 50.0, 20.0)));
    enclose(&mut plan, "a", &children, (88.0, -30.0, 110.0, 166.0));
    enclose(&mut plan, "b", &children, (110.0, -8.0, 66.0, 122.0));
    let drawing = plan.route();
    // 外側の枠から 20 は 68 だが、出口から 12 が要るので 72 (枠から 16)
    for child in children {
        assert_near(drawing.line(1, child).points[1][0], 72.0, "分かれ目");
    }
}

#[test]
fn fork_without_room_still_stands_after_the_exit() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let children = [0.0, 80.0].map(|top| plan.child(1, (112.0, top, 50.0, 20.0)));
    // 箱にできない枠は、親の右の端まで広がることがある
    enclose(&mut plan, "a", &children, (60.0, -8.0, 110.0, 122.0));
    let drawing = plan.route();
    for child in children {
        assert_near(drawing.line(1, child).points[1][0], 64.0, "分かれ目");
    }
}

#[test]
fn fork_inside_the_frame_of_the_parent_is_12_before_the_children() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let children = [0.0, 80.0].map(|top| plan.child(1, (112.0, top, 50.0, 20.0)));
    let members = [1, children[0], children[1]];
    enclose(&mut plan, "a", &members, (-8.0, -8.0, 178.0, 122.0));
    let drawing = plan.route();
    for child in children {
        assert_near(drawing.line(1, child).points[1][0], 100.0, "分かれ目");
    }
}

// ---- 関係のない枠 ----

// 出口が (60, 20) の始点と、左の端 400 の行き先。間に、上の端 top、下の端 end の枠を置く。
// 枠の中のノードは、線の通る高さに来ない
fn over_a_frame(target_top: f64, top: f64, end: f64) -> (Drawing, [u32; 2]) {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let target = plan.alone(2, (400.0, target_top, 40.0, 20.0));
    let inside = [top + 8.0, end - 34.0].map(|top| plan.alone(2, (158.0, top, 134.0, 20.0)));
    enclose(&mut plan, "a", &inside, (150.0, top, 150.0, end - top));
    plan.relate(source, target);
    (plan.route(), [source, target])
}

// 枠 (x は 150 から 300) の中を通る長さ
fn length_inside(points: &[[f64; 2]], top: f64, end: f64) -> f64 {
    let within =
        |a: f64, b: f64, low: f64, high: f64| (a.max(b).min(high) - a.min(b).max(low)).max(0.0);
    let pairs = points.windows(2);
    pairs
        .map(|pair| {
            let [[x1, y1], [x2, y2]] = [pair[0], pair[1]];
            if y1 == y2 {
                let is_in = top < y1 && y1 < end;
                if is_in {
                    within(x1, x2, 150.0, 300.0)
                } else {
                    0.0
                }
            } else {
                let is_in = 150.0 < x1 && x1 < 300.0;
                if is_in { within(y1, y2, top, end) } else { 0.0 }
            }
        })
        .sum()
}

#[test]
fn line_stays_out_of_a_frame_when_another_way_is_as_short() {
    // 枠の右まで進んでから下りれば、枠に入らず、長さも曲がりも同じ
    let (drawing, [source, target]) = over_a_frame(200.0, 60.0, 260.0);
    let line = drawing.line(source, target);
    assert!(!line.forced, "{line:?}");
    assert_near(
        length_inside(&line.points, 60.0, 260.0),
        0.0,
        "枠の中の長さ",
    );
    drawing.assert_kept("枠の外を通る線");
}

#[test]
fn line_goes_through_a_frame_when_the_way_around_is_far() {
    let (drawing, [source, target]) = over_a_frame(200.0, -4000.0, 4000.0);
    let line = drawing.line(source, target);
    assert!(!line.forced, "{line:?}");
    assert_near(
        length_inside(&line.points, -4000.0, 4000.0),
        150.0,
        "枠の中の長さ",
    );
    drawing.assert_kept("枠の中を通る線");
}

#[test]
fn line_does_not_run_along_a_side_of_a_frame() {
    // 出口の高さ 20 は、枠の上の辺 25 から 5 しか離れていない
    let (drawing, [source, target]) = over_a_frame(10.0, 25.0, 260.0);
    let line = drawing.line(source, target);
    assert!(!line.forced, "{line:?}");
    drawing.assert_kept("枠の辺の近くの線");
}

#[test]
fn line_avoids_the_label_of_a_frame_it_does_not_enter() {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 80.0, 60.0, 20.0));
    let target = plan.alone(2, (400.0, 90.0, 40.0, 20.0));
    let inside = plan.alone(2, (158.0, 118.0, 134.0, 20.0));
    enclose(&mut plan, "a", &[inside], (150.0, 110.0, 150.0, 42.0));
    // ラベルは (156, 96) から (216, 110)。まっすぐな線は 100 で、ラベルの上を通る
    plan.routing.measured.labels.insert(0, 60.0);
    plan.relate(source, target);
    let drawing = plan.route();
    assert!(!drawing.line(source, target).forced);
    drawing.assert_kept("枠のラベルの近くの線");
}

// ---- 乱数の図 ----

// 見出しの木に、枠を 1 つから 3 つ付けたドキュメント
fn random_document(seed: u64) -> String {
    let dice = &mut Dice::new(seed);
    let mut lines = vec!["---".to_string(), "markdag:".to_string()];
    let frames = 1 + dice.below(3);
    lines.push("    groups:".to_string());
    for frame in 0..frames {
        lines.push(format!("        g{frame}:"));
        lines.push("            boundary: true".to_string());
    }
    let mut body = vec!["# 根".to_string()];
    let mut names: Vec<String> = Vec::new();
    for branch in 0..3 + dice.below(3) {
        let of = |dice: &mut Dice| match dice.below(3) {
            0 => format!(" %g{}", dice.below(frames)),
            _ => String::new(),
        };
        let mark = of(dice);
        body.push(format!("## 枝{branch}{mark}"));
        names.push(format!("枝{branch}"));
        for leaf in 0..dice.below(4) {
            let mark = if mark.is_empty() {
                of(dice)
            } else {
                String::new()
            };
            body.push(format!("### 葉{branch}の{leaf}{mark}"));
            names.push(format!("葉{branch}の{leaf}"));
        }
    }
    lines.push("    relations:".to_string());
    lines.push("        depends:".to_string());
    for _ in 0..1 + dice.below(4) {
        let [from, to] = [dice.below(names.len()), dice.below(names.len())];
        if from != to {
            lines.push(format!("            - {} --> {}", names[from], names[to]));
        }
    }
    lines.push("---".to_string());
    lines.extend(body);
    lines.join("\n") + "\n"
}

#[test]
fn random_forks_never_stand_in_a_frame_without_the_parent() {
    let mut framed = 0;
    for seed in 0..200 {
        let source = random_document(seed);
        let Some((plan, _)) = Plan::from_markdown(&source) else {
            panic!("種 {seed} の図を並べられない:\n{source}");
        };
        let drawing = plan.route();
        framed += usize::from(!drawing.frames.is_empty());
        for line in drawing.lines.iter().filter(|line| line.is_tree()) {
            let [_, turn, _, _] = line.points.as_slice() else {
                continue;
            };
            let parent = &plan.rects[&line.source];
            for frame in &drawing.frames {
                let holds = |x: f64, y: f64| {
                    let rect = &frame.rect;
                    let across = rect.x < x && x < rect.x + rect.width;
                    across && rect.y < y && y < rect.y + rect.height
                };
                let is_strange = !holds(parent.x + 1.0, parent.y + 1.0)
                    && (holds(turn[0], turn[1]) || holds(turn[0], line.points[2][1]));
                assert!(
                    !is_strange,
                    "種 {seed}: {line:?} と {:?}\n{source}",
                    frame.rect
                );
            }
        }
    }
    assert!(framed > 150, "枠のある図が {framed} 枚しかない");
}

#[test]
fn random_tree_lines_keep_away_from_the_sides_of_frames() {
    for seed in 0..200 {
        let source = random_document(seed);
        let (plan, _) = Plan::from_markdown(&source).expect("並べられる図");
        let drawing = plan.route();
        assert!(drawing.split_forks().is_empty(), "種 {seed}\n{source}");
        let near = drawing.near_frames().into_iter();
        let near: Vec<_> = near
            .filter(|broken| drawing.lines[broken.line].is_tree())
            .collect();
        assert!(near.is_empty(), "種 {seed}: {near:?}\n{source}");
    }
}

#[test]
fn random_lines_with_frames_are_square_and_complete() {
    for seed in 0..200 {
        let source = random_document(seed);
        let (plan, _) = Plan::from_markdown(&source).expect("並べられる図");
        let drawing = plan.route();
        assert!(drawing.slanted().is_empty(), "種 {seed}\n{source}");
        assert!(drawing.missing().is_empty(), "種 {seed}\n{source}");
        let usable = |broken: &common::routing::Broken| !drawing.lines[broken.line].forced;
        let on = drawing.on_nodes().into_iter().filter(usable);
        assert_eq!(on.count(), 0, "種 {seed}\n{source}");
    }
}

// ---- 大きな座標 ----

// 座標が大きいと、辺からの空きを足しても引いても、同じ数に丸められる
#[test]
fn lines_beside_frames_at_huge_places_are_drawn() {
    for far in [3e16, 1e17, 1e18, 1e25] {
        let mut plan = Plan::new();
        let source = plan.alone(2, (0.0, 0.0, far, 20.0));
        let target = plan.alone(2, (far * 2.0, 200.0, 60.0, 20.0));
        let wall = plan.alone(2, (far * 1.4, 100.0, far * 0.2, 200.0));
        plan.relate(source, target);
        // 線の始点と終点の、すぐそばに辺のある枠
        for (id, left, width) in [("a", far, far * 0.5), ("b", far * 1.5, far * 0.5)] {
            enclose(&mut plan, id, &[wall], (left, 50.0, width, 300.0));
        }
        assert_eq!(plan.route().missing(), Vec::<String>::new(), "{far}");
    }
}
