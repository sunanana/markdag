// 道筋の計算の土台の確かめ: 線の端、ツリーの線の分かれ目、曲がり 2 回までの relations の線、点の列の形。
// ノードの矩形を直に渡すので、配置の間隔には頼らない。矩形は (x, y, 幅, 高さ)、期待の座標は線の決まりから計算して書く
use std::path::{Path, PathBuf};

use markdag_core::layout::project::VisibleEdgeKind;
use markdag_core::layout::routing::Title;
use markdag_core::types::{Direction, GroupDef, RelationKind};

mod common;
use common::routing::{
    Drawing, Plan, assert_near, assert_points, for_random_plans, points_by_line, rect,
};

// ---- ツリーの線 ----

// 親の右の端 60、子の左の端 112。分かれ目は、子の 12 手前
const FORK: f64 = 112.0 - 12.0;

#[test]
fn tree_children_share_one_fork_12_before_them() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let tops = [0.0, 26.75, 53.5];
    let children = tops.map(|top| plan.child(1, (112.0, top, 50.0, 20.0)));
    let drawing = plan.route();
    // 出る所も入る所も、箱の下の端の高さ
    let exit = 40.0 + 20.0;
    for (child, top) in children.into_iter().zip(tops) {
        let entry = top + 20.0;
        let line = drawing.line(1, child);
        assert_points(
            line,
            &[[60.0, exit], [FORK, exit], [FORK, entry], [112.0, entry]],
        );
        assert!(!line.arrow && !line.back && !line.forced);
    }
    drawing.assert_kept("子 3 つ");
}

#[test]
fn tree_child_at_the_exit_height_is_straight() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let above = plan.child(1, (112.0, 0.0, 50.0, 20.0));
    let level = plan.child(1, (112.0, 40.0, 50.0, 20.0));
    let below = plan.child(1, (112.0, 80.0, 50.0, 20.0));
    let drawing = plan.route();
    assert_points(drawing.line(1, level), &[[60.0, 60.0], [112.0, 60.0]]);
    for (child, entry) in [(above, 20.0), (below, 100.0)] {
        assert_points(
            drawing.line(1, child),
            &[[60.0, 60.0], [FORK, 60.0], [FORK, entry], [112.0, entry]],
        );
    }
}

#[test]
fn tree_only_child_turns_at_the_same_place() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let child = plan.child(1, (112.0, 0.0, 50.0, 20.0));
    assert_points(
        plan.route().line(1, child),
        &[[60.0, 60.0], [FORK, 60.0], [FORK, 20.0], [112.0, 20.0]],
    );
}

// 左の端がそろわない子でも、分かれ目は全員で 1 本。いちばん手前の子の 12 手前
#[test]
fn tree_fork_stands_before_the_nearest_child() {
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let near = plan.child(1, (112.0, 0.0, 50.0, 20.0));
    let far = plan.child(1, (180.0, 80.0, 50.0, 20.0));
    let drawing = plan.route();
    assert_points(
        drawing.line(1, near),
        &[[60.0, 60.0], [FORK, 60.0], [FORK, 20.0], [112.0, 20.0]],
    );
    assert_points(
        drawing.line(1, far),
        &[[60.0, 60.0], [FORK, 60.0], [FORK, 100.0], [180.0, 100.0]],
    );
}

// 高さは箱の下の端なので、箱の高さが違えば、つなぐ高さも違う
#[test]
fn tree_line_joins_the_bottoms_of_the_boxes() {
    let mut plan = Plan::with_root((0.0, 0.0, 60.0, 50.0));
    let tall = plan.child(1, (112.0, 0.0, 50.0, 36.5));
    let grandchild = plan.child(tall, (214.0, 0.0, 50.0, 20.0));
    let drawing = plan.route();
    assert_points(
        drawing.line(1, tall),
        &[[60.0, 50.0], [FORK, 50.0], [FORK, 36.5], [112.0, 36.5]],
    );
    assert_points(
        drawing.line(tall, grandchild),
        &[[162.0, 36.5], [202.0, 36.5], [202.0, 20.0], [214.0, 20.0]],
    );
}

// ---- relations の線 ----

// 根 (左) → S (0, 0, 60, 20)。T へは根からの線を引かず、relations の線だけが入る
fn source_and_target(target: (f64, f64, f64, f64)) -> (Plan, u32, u32) {
    let mut plan = Plan::with_root((-112.0, 0.0, 60.0, 20.0));
    let source = plan.child(1, (0.0, 0.0, 60.0, 20.0));
    let end = plan.child(1, target);
    plan.relate(source, end);
    plan.input.suppress_root_line.push(end);
    (plan, source, end)
}

#[test]
fn relation_turns_twice_in_the_middle_of_the_gap() {
    // すき間は、出口から 12 (72) と、行き先の 24 手前の間。真ん中で曲がる
    for (left, turn) in [(200.0, 124.0), (400.0, 224.0)] {
        let (plan, source, target) = source_and_target((left, 100.0, 40.0, 20.0));
        let drawing = plan.route();
        assert_near((72.0 + (left - 24.0)) / 2.0, turn, "期待の計算");
        let line = drawing.line(source, target);
        // 出る所は箱の下の端、入る所は箱の上から 10 (題の真ん中)
        assert_points(
            line,
            &[[60.0, 20.0], [turn, 20.0], [turn, 110.0], [left, 110.0]],
        );
        assert!(line.arrow && !line.back && !line.forced);
        assert_points(drawing.line(1, source), &[[-52.0, 20.0], [0.0, 20.0]]);
        assert_eq!(drawing.lines.len(), 2, "根から T への線は引かない");
        drawing.assert_kept("曲がり 2 回");
    }
}

#[test]
fn relation_at_the_same_height_is_straight() {
    // 題の真ん中が、出口の高さと同じ 20
    let (plan, source, target) = source_and_target((200.0, 10.0, 40.0, 20.0));
    assert_points(
        plan.route().line(source, target),
        &[[60.0, 20.0], [200.0, 20.0]],
    );
}

#[test]
fn relation_goes_up_as_well_as_down() {
    let (plan, source, target) = source_and_target((200.0, -100.0, 40.0, 20.0));
    assert_points(
        plan.route().line(source, target),
        &[[60.0, 20.0], [124.0, 20.0], [124.0, -90.0], [200.0, -90.0]],
    );
}

// 三角の手前は 24。すき間が狭ければ 13 まで縮めて、あきらめずに引く
#[test]
fn relation_shortens_the_last_run_down_to_13() {
    // 出口から 12 と 24 の両方がちょうど入る幅から、12 と 13 がちょうど入る幅まで
    for (left, low, high) in [(96.0, 72.0, 72.0), (90.0, 72.0, 77.0), (85.0, 72.0, 72.0)] {
        let (plan, source, target) = source_and_target((left, 100.0, 40.0, 20.0));
        let drawing = plan.route();
        let line = drawing.line(source, target);
        assert!(!line.forced && !line.back, "左の端 {left}: {line:?}");
        assert_eq!(line.points.len(), 4, "左の端 {left}: {line:?}");
        let turn = line.points[1][0];
        assert!(
            (low - 0.01..=high + 0.01).contains(&turn),
            "左の端 {left}: 曲がる所 {turn}"
        );
        drawing.assert_kept("狭いすき間");
    }
}

// 12 と 13 が入らなければ、戻る線
#[test]
fn relation_without_room_ahead_is_a_line_back() {
    for (left, back) in [(85.0, false), (84.0, true), (0.0, true), (-300.0, true)] {
        let mut plan = Plan::new();
        let source = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
        let target = plan.alone(2, (left, 100.0, 40.0, 20.0));
        plan.relate(source, target);
        let drawing = plan.route();
        assert_eq!(drawing.line(source, target).back, back, "左の端 {left}");
        assert!(
            drawing.wrong_ends().is_empty(),
            "{:?}",
            drawing.wrong_ends()
        );
        assert!(drawing.slanted().is_empty(), "{:?}", drawing.slanted());
    }
}

// ---- 線の端 ----

#[test]
fn arrow_enters_at_the_measured_middle_of_the_title() {
    // 測った値 (箱の上から) と、入る高さ。題は箱の中 (上の端 + 1 から下の端) に収める
    for (measured, entry) in [(14.5, 114.5), (100.0, 120.0), (-5.0, 101.0)] {
        let (mut plan, source, target) = source_and_target((200.0, 100.0, 40.0, 20.0));
        plan.routing.measured.titles.insert(
            target,
            Title {
                middle: measured,
                right: 30.0,
                open: false,
                boxed: false,
            },
        );
        assert_points(
            plan.route().line(source, target),
            &[[60.0, 20.0], [124.0, 20.0], [124.0, entry], [200.0, entry]],
        );
    }
}

// ツリーの線は下の端、矢印は題の真ん中。両方が入っても、どちらの高さも変わらない
#[test]
fn tree_line_and_arrow_enter_at_their_own_heights() {
    let mut plan = Plan::with_root((0.0, 0.0, 60.0, 20.0));
    let source = plan.child(1, (112.0, 0.0, 60.0, 20.0));
    let target = plan.child(1, (300.0, 100.0, 60.0, 20.0));
    plan.relate(source, target);
    let drawing = plan.route();
    assert_eq!(drawing.line(1, target).points.last(), Some(&[300.0, 120.0]));
    assert_eq!(
        drawing.line(source, target).points.last(),
        Some(&[300.0, 110.0])
    );
}

#[test]
fn only_relations_have_an_arrow() {
    for kind in [
        RelationKind::Fork,
        RelationKind::Chain,
        RelationKind::Depends,
    ] {
        let mut plan = Plan::with_root((0.0, 0.0, 60.0, 20.0));
        let source = plan.child(1, (112.0, 0.0, 60.0, 20.0));
        let target = plan.child(1, (300.0, 100.0, 60.0, 20.0));
        plan.relate_as(kind, source, target);
        let drawing = plan.route();
        assert!(drawing.line(source, target).arrow, "{kind:?}");
        assert!(!drawing.line(1, source).arrow, "{kind:?}");
    }
}

// ---- どの線を、どの並びで返すか ----

#[test]
fn lines_leave_out_what_is_not_drawn() {
    let mut plan = Plan::with_root((0.0, 0.0, 60.0, 20.0));
    let first = plan.child(1, (112.0, 0.0, 60.0, 20.0));
    let second = plan.child(1, (112.0, 100.0, 60.0, 20.0));
    let third = plan.child(second, (300.0, 100.0, 60.0, 20.0));
    // 矩形のないノードへの線と、同じノードどうしの線
    let unplaced = plan.child(second, (300.0, 200.0, 60.0, 20.0));
    plan.rects.shift_remove(&unplaced);
    plan.relate(first, unplaced);
    plan.relate(second, second);
    plan.relate(first, third);
    let kinds = |drawing: &Drawing| -> Vec<(VisibleEdgeKind, u32, u32)> {
        let lines = drawing.lines.iter();
        lines
            .map(|line| (line.kind, line.source, line.target))
            .collect()
    };
    let tree = VisibleEdgeKind::Tree;
    let chain = VisibleEdgeKind::Chain;
    let all = plan.route();
    assert_eq!(
        kinds(&all),
        [
            (tree, 1, first),
            (tree, 1, second),
            (tree, second, third),
            (chain, first, third)
        ]
    );
    let edges: Vec<usize> = all
        .routing
        .lines
        .iter()
        .filter_map(|line| line.edge)
        .collect();
    let mut sorted = edges.clone();
    sorted.sort_unstable();
    assert_eq!(edges, sorted, "線は edges の並びの順");
    // 描かない根から出る線は引かない。ほかの線は同じ
    plan.routing.hidden_root = Some(1);
    let hidden = plan.route();
    assert_eq!(
        kinds(&hidden),
        [(tree, second, third), (chain, first, third)]
    );
    for line in &hidden.lines {
        assert_eq!(line.points, all.line(line.source, line.target).points);
    }
}

#[test]
fn lines_from_one_node_are_one_bundle() {
    let mut plan = Plan::with_root((0.0, 0.0, 60.0, 20.0));
    let first = plan.child(1, (112.0, 0.0, 60.0, 20.0));
    let second = plan.child(1, (112.0, 100.0, 60.0, 20.0));
    let below = plan.child(first, (300.0, 0.0, 60.0, 20.0));
    let target = plan.child(second, (300.0, 100.0, 60.0, 20.0));
    plan.relate(first, target);
    plan.relate_as(RelationKind::Depends, first, second);
    let drawing = plan.route();
    let bundle = |source, target| drawing.line(source, target).bundle;
    assert_eq!(bundle(1, first), bundle(1, second));
    assert_eq!(bundle(first, below), bundle(first, target));
    assert_eq!(bundle(first, below), bundle(first, second));
    let different = [
        bundle(1, first),
        bundle(first, below),
        bundle(second, target),
    ];
    assert!(
        different[0] != different[1]
            && different[1] != different[2]
            && different[0] != different[2],
        "{different:?}"
    );
}

// ---- 描けない大きさ ----

// 親、子、relations の線の間にある物、行き先のどれかの矩形を、ふつうでない数に替える
#[test]
fn odd_sizes_keep_every_line_and_its_shape() {
    let base = {
        let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
        let upper = plan.child(1, (112.0, 0.0, 60.0, 20.0));
        let lower = plan.child(1, (112.0, 80.0, 60.0, 20.0));
        let between = plan.child(lower, (224.0, 40.0, 60.0, 20.0));
        let target = plan.child(between, (400.0, 80.0, 60.0, 20.0));
        plan.relate(upper, target);
        plan.relate(target, 1);
        plan.relate(upper, between);
        plan
    };
    let count = base.route().lines.len();
    assert_eq!(count, 7, "ツリー 4 本と relations 3 本");
    let ids: Vec<u32> = base.rects.keys().copied().collect();
    let odd = [0.0, -20.0, 1e15, -1e15, f64::MAX, f64::NAN, f64::INFINITY];
    for id in ids {
        for field in 0..4 {
            for value in odd {
                let mut plan = base.clone();
                let place = plan.rects.get_mut(&id).expect("置いたノード");
                *[
                    &mut place.x,
                    &mut place.y,
                    &mut place.width,
                    &mut place.height,
                ][field] = value;
                let what = format!("ノード {id} の {field} 番目が {value}");
                let routing = plan.try_route().expect(&what);
                assert_eq!(routing.lines.len(), count, "{what}");
                for line in &routing.lines {
                    let points = &line.points;
                    assert!(points.len() >= 2, "{what}: {points:?}");
                    assert!(
                        points.iter().flatten().all(|value| value.is_finite()),
                        "{what}: {points:?}"
                    );
                    assert!(
                        points
                            .windows(2)
                            .all(|pair| pair[0][0] == pair[1][0] || pair[0][1] == pair[1][1]),
                        "{what}: {points:?}"
                    );
                }
            }
        }
    }
}

// 描けない大きさのノードは、離れた所の線に影響しない
#[test]
fn odd_sizes_do_not_move_the_other_lines() {
    let (base, source, target) = source_and_target((200.0, 100.0, 40.0, 20.0));
    let expected = base.route().line(source, target).points.clone();
    for (width, height) in [(0.0, 0.0), (-30.0, 20.0), (30.0, -20.0), (f64::NAN, 20.0)] {
        let mut plan = base.clone();
        let odd = plan.child(1, (110.0, 60.0, 30.0, 20.0));
        plan.rects.insert(odd, rect((110.0, 60.0, width, height)));
        plan.input.suppress_root_line.push(odd);
        assert_eq!(
            plan.route().line(source, target).points,
            expected,
            "{width} x {height}"
        );
    }
}

// 左から右の線が、上から下の枠の中の、高さ 0 の見出しの下を渡る図。前の計算は、行の両端を取る所で落ちた
#[test]
fn zero_height_heading_in_a_frame_does_not_stop_the_routing() {
    for heading_height in [0.0, 20.0] {
        let mut plan = Plan::with_root((0.0, 0.0, 60.0, 20.0));
        let heading = plan.child(1, (140.0, 40.0, 200.0, heading_height));
        let inside = plan.child(heading, (140.0, 100.0, 60.0, 20.0));
        let beside = plan.child(1, (360.0, 40.0, 60.0, 20.0));
        let outside = plan.child(1, (520.0, 80.0, 60.0, 20.0));
        plan.relate(inside, outside);
        plan.relate(1, outside);
        plan.groups.push(GroupDef {
            id: "frame".to_string(),
            label: "frame".to_string(),
            color: None,
            boundary: true,
            defined: true,
            icon: None,
            direction: Some(Direction::Tb),
        });
        for member in [heading, inside, beside] {
            plan.groups_of.insert(member, vec!["frame".to_string()]);
        }
        plan.outlines = vec![Some(rect((132.0, 0.0, 296.0, 134.0)))];
        let routing = plan.try_route().expect("道筋を引ける");
        assert_eq!(routing.lines.len(), 6, "見出しの高さ {heading_height}");
        for line in &routing.lines {
            let points = &line.points;
            assert!(
                points
                    .windows(2)
                    .all(|pair| pair[0][0] == pair[1][0] || pair[0][1] == pair[1][1]),
                "{points:?}"
            );
        }
    }
}

// ---- 乱数の図 ----

#[test]
fn random_lines_keep_the_rules() {
    use std::cell::Cell;
    let [open, back, forced] = [Cell::new(0), Cell::new(0), Cell::new(0)];
    for_random_plans(0..200, 4, |seed, plan| {
        let drawing = plan.route();
        drawing.assert_kept(&format!("種 {seed}"));
        // 逆へ戻る印のない線は、よけられなかった線も、逆へは戻らない
        let backward = drawing.backward();
        assert!(backward.is_empty(), "種 {seed}: {backward:?}");
        for line in &drawing.lines {
            let [exit, entry] = [drawing.exit_of(line), drawing.entry_of(line)];
            if line.is_tree() {
                assert!(!line.forced && !line.back, "種 {seed}: {line:?}");
                continue;
            }
            // 進んで着ける幅がなければ必ず戻る。幅があって戻るのは、ほかに道のない線だけ
            let has_no_room = entry[0] - 13.0 < exit[0] + 12.0;
            assert!(
                line.back == has_no_room || (line.back && !drawing.has_bent_path(line)),
                "種 {seed}: {line:?}"
            );
            let count = match (line.back, line.forced) {
                (true, _) => &back,
                (_, true) => &forced,
                _ => &open,
            };
            count.set(count.get() + 1);
        }
    });
    // 見る線がない図ばかりになっていないこと
    println!("着けた線 {open:?}、戻る線 {back:?}、よけられなかった線 {forced:?}");
    assert!(open.get() > 200, "着けた線 {open:?}");
}

// まっすぐか、曲がり 2 回で通れる道があるのに、あきらめない
#[test]
fn random_lines_are_not_given_up_when_two_bends_are_enough() {
    for_random_plans(0..200, 4, |seed, plan| {
        let drawing = plan.route();
        for line in &drawing.lines {
            if !line.is_tree() && !line.back && drawing.has_bent_path(line) {
                assert!(!line.forced, "種 {seed}: {line:?}");
            }
        }
    });
}

#[test]
fn random_lines_are_the_same_every_time() {
    for_random_plans(0..50, 4, |seed, plan| {
        assert_eq!(plan.try_route(), plan.try_route(), "種 {seed}");
        assert_eq!(
            points_by_line(&plan.route()),
            points_by_line(&plan.clone().route()),
            "種 {seed}"
        );
    });
}

// ---- 手元の例 ----

fn markdown_under(folder: &Path, found: &mut Vec<PathBuf>) {
    let entries = std::fs::read_dir(folder).expect("例のフォルダ");
    let mut paths: Vec<PathBuf> = entries.map(|entry| entry.expect("例").path()).collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            markdown_under(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "md") {
            found.push(path);
        }
    }
}

// 点の列の形は全部の例で、端の場所は、枠、向き、合流のない例で見る
#[test]
fn examples_have_square_lines_with_the_right_ends() {
    let top = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut paths = Vec::new();
    for folder in ["docs/examples", "testdata", "test/fixtures"] {
        markdown_under(&top.join(folder), &mut paths);
    }
    let (mut seen, mut plain) = (0, 0);
    for path in &paths {
        let Ok(source) = std::fs::read_to_string(path) else {
            continue;
        };
        let Some((plan, result)) = Plan::from_markdown(&source) else {
            continue;
        };
        let drawing = plan.route();
        let mut broken = [drawing.slanted(), drawing.repeated()].concat();
        seen += 1;
        if result.frames.is_empty()
            && result.aggregates.is_empty()
            && result.node_directions.is_empty()
        {
            plain += 1;
            broken.extend(drawing.wrong_ends());
            assert_eq!(
                drawing.missing(),
                Vec::<String>::new(),
                "{}",
                path.display()
            );
            assert_eq!(
                drawing.routing.lines,
                result.routing.lines,
                "並べたときの線と、並べた矩形から引いた線が同じ: {}",
                path.display()
            );
        }
        assert!(broken.is_empty(), "{}: {broken:#?}", path.display());
    }
    println!("例 {seen} 枚、うち枠と向きと合流のないもの {plain} 枚");
    assert!(seen > 500 && plain > 200, "{seen} 枚、{plain} 枚");
}

// ---- 数える部品 ----

// 決まりを破った点の列を渡して、数える関数が見つけることを見る。見つけない関数では、乱数の図の確かめが意味を持たない
#[test]
fn counters_find_broken_lines() {
    let (mut plan, source, target) = source_and_target((400.0, 100.0, 40.0, 20.0));
    let wall = plan.child(1, (200.0, 60.0, 60.0, 20.0));
    plan.input.suppress_root_line.push(wall);
    plan.child(wall, (500.0, 300.0, 40.0, 20.0));
    plan.relate(target, wall);
    let good = plan.route();
    let with = |points: &[[f64; 2]]| {
        let mut drawing = good.clone();
        let mut lines = drawing.lines.iter_mut();
        let line = lines
            .find(|line| (line.source, line.target) == (source, target))
            .expect("線");
        line.points = points.to_vec();
        line.forced = false;
        drawing
    };
    let straight = |x: f64| [[60.0, 20.0], [x, 20.0], [x, 110.0], [400.0, 110.0]];
    let fine = with(&straight(130.0));
    for (name, found) in [
        ("斜め", fine.slanted()),
        ("同じ点", fine.repeated()),
        ("端", fine.wrong_ends()),
        ("空き", fine.near_nodes()),
        ("丸", fine.on_folds()),
        ("三角の手前", fine.short_arrows()),
    ] {
        let own = found
            .iter()
            .filter(|broken| fine.lines[broken.line].source == source);
        assert_eq!(own.count(), 0, "{name}: {found:?}");
    }
    assert_eq!(with(&[[60.0, 20.0], [400.0, 110.0]]).slanted().len(), 1);
    assert_eq!(with(&[[60.0, 20.0]]).repeated().len(), 1);
    let twice = [[60.0, 20.0], [60.0, 20.0], [400.0, 20.0], [400.0, 110.0]];
    assert_eq!(with(&twice).repeated().len(), 1);
    let from_the_title = [[60.0, 10.0], [130.0, 10.0], [130.0, 110.0], [400.0, 110.0]];
    assert!(!with(&from_the_title).wrong_ends().is_empty());
    let to_the_bottom = [[60.0, 20.0], [130.0, 20.0], [130.0, 120.0], [400.0, 120.0]];
    assert!(!with(&to_the_bottom).wrong_ends().is_empty());
    // 間のノード (200〜260、60〜80) の真ん中を下りる。196 は左の空き 5 を破るだけで、上には乗らない
    assert!(!with(&straight(230.0)).on_nodes().is_empty());
    assert!(with(&straight(196.0)).on_nodes().iter().all(|broken| {
        let line = &good.lines[broken.line];
        line.source != source
    }));
    assert!(!with(&straight(196.0)).near_nodes().is_empty());
    // 間のノードの開閉の丸 (260, 80)
    assert!(!with(&straight(263.0)).on_folds().is_empty());
    let returning = [
        [60.0, 20.0],
        [390.0, 20.0],
        [390.0, 90.0],
        [370.0, 90.0],
        [370.0, 110.0],
        [400.0, 110.0],
    ];
    assert_eq!(with(&returning).backward().len(), 1);
    assert_eq!(with(&straight(390.0)).short_arrows().len(), 1);
}
