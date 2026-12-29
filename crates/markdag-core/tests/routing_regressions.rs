// 乱数で作ったドキュメントから見つけた、線の決まりを破る図。どれも、破ったまま残せる限り小さくしてある。
// 1 件ずつ、破っていた決まりだけを確かめる。
// まだ直していないものには ignore を付け、乱数の図のテストでも同じ形を除いてある。直したら両方を消す
mod common;

use common::figure::{Figure, bottom, right};
use common::routing::{DrawnLine, Stretch};
use markdag_core::types::Rect;

// 出口から枝分かれまでと、ツリーの線の分かれ目から行き先まで
const FORK: f64 = 12.0;
// 枠の辺と並んで走る線の、辺からの空き
const FRAME_GAP: f64 = 14.0;
// 別のまとまりの線どうしの間
const LINE_GAP: f64 = 10.0;

fn shared(a: &Stretch, b: &Stretch) -> f64 {
    a.high().min(b.high()) - a.low().max(b.low())
}

// 並んで走る 2 本の、いちばん近い間隔。length より短く並ぶ所は見ない
fn closest(one: &DrawnLine, other: &DrawnLine, length: f64) -> f64 {
    let others = other.stretches();
    let gaps = one.stretches().into_iter().flat_map(|a| {
        let beside = others
            .iter()
            .filter(|b| a.level == b.level && shared(&a, b) > length);
        beside.map(|b| (a.at() - b.at()).abs()).collect::<Vec<_>>()
    });
    gaps.fold(f64::MAX, f64::min)
}

// 矩形の辺と並んで走る線分の、辺からのいちばん近い間隔
fn closest_side(line: &DrawnLine, rect: &Rect) -> f64 {
    let gaps = line.stretches().into_iter().flat_map(|part| {
        let [xs, ys] = [[rect.x, right(rect)], [rect.y, bottom(rect)]];
        let [along, across] = if part.level { [xs, ys] } else { [ys, xs] };
        let is_beside = along[1].min(part.high()) - along[0].max(part.low()) > 12.0;
        let gaps = across.map(|side| (part.at() - side).abs());
        is_beside.then_some(gaps[0].min(gaps[1]))
    });
    gaps.fold(f64::MAX, f64::min)
}

// ---- 物の上を通る ----

// 右の列の間に縦の線を立てる場所がないときは、行き先を右へ送る
#[test]
fn join_target_moves_right_when_the_columns_leave_no_room() {
    let figure = Figure::new(
        "    relations:
        join:
            - $c & $b --> $e
",
        "- a
    - b $b
    - wide123 $d
- c $c
- e $e
",
    );
    figure.assert_dodges_everything();
}

#[test]
fn arrow_reaches_a_lower_node_of_a_vertical_group() {
    let figure = Figure::new(
        "    groups:
        t: { direction: TB }
    relations:
        depends:
            - $a --> $e
",
        "- a1 $a
- b1234567
- c12 %t
- d12 %t
    - e12 $e
",
    );
    figure.assert_dodges_everything();
}

#[test]
fn arrow_enters_a_sideways_group_beside_a_vertical_sibling() {
    let figure = Figure::new(
        "    groups:
        t: { direction: TB }
        u: { direction: LR }
    relations:
        depends:
            - $d --> $c
",
        "- a1 %t
    - b12
    - c12 %u $c
- d1 $d
",
    );
    figure.assert_dodges_everything();
}

#[test]
fn arrow_leaves_a_sideways_group_above_a_drawn_frame() {
    let figure = Figure::new(
        "    direction: TB
    groups:
        t: { direction: LR }
        u: { label: team1, boundary: true }
    relations:
        depends:
            - $b --> $d
",
        "- a1 %t
    - b1 $b
    - c1 %u
- d1 $d
",
    );
    figure.assert_dodges_everything();
}

#[test]
fn join_reaches_a_vertical_sibling() {
    let figure = Figure::new(
        "    groups:
        t: { direction: TB }
    relations:
        join:
            - $d & $b --> $c
",
        "- a1 %t
    - b1 $b
    - c12 $c
- d1 $d
",
    );
    figure.assert_dodges_everything();
}

// 描かない枠は余白を持たないので、すぐ外の行との間は兄弟と同じ狭さになる。枠の中の兄弟の下を通る線があるときだけ、線 1 本ぶん空ける
#[test]
fn arrow_leaves_an_undrawn_vertical_group_above_a_long_row() {
    let figure = Figure::new(
        "    groups:
        t: { direction: TB }
    relations:
        chain:
            - $a --> $d
",
        "- a1 %t $a
- b1 %t $b
- c12345678901234567890 $c
    - d1 $d
",
    );
    figure.assert_dodges_everything();
    // 兄弟の下線の 6 下と、次の行の 1 上の間を通る
    let line = figure.line("a1", "d1");
    let [upper, lower] = ["b1", "c12345678901234567890"].map(|label| figure.rect(label));
    let is_between = line.stretches().iter().any(|part| {
        let is_below = part.at() >= bottom(&upper) + 6.0 - 0.01;
        part.level && is_below && part.at() <= lower.y - 1.0 + 0.01
    });
    assert!(is_between, "{:?}", line.points);
}

#[test]
fn row_below_an_undrawn_vertical_group_stays_close_without_the_arrow() {
    let gap_with = |relations: &str| {
        let figure = Figure::new(
            &format!("    groups:\n        t: {{ direction: TB }}\n{relations}"),
            "- a1 %t $a
- b1 %t $b
- c12345678901234567890 $c
    - d1 $d
",
        );
        figure.rect("c12345678901234567890").y - bottom(&figure.rect("b1"))
    };
    let last = gap_with("    relations:\n        chain:\n            - $b --> $d\n");
    assert_eq!(
        gap_with(""),
        last,
        "端の項目から出る線は、兄弟の下を通らない"
    );
}

#[test]
fn arrow_leaves_an_undrawn_sideways_group_beside_a_vertical_sibling() {
    let figure = Figure::new(
        "    groups:
        t: { direction: TB }
        u: { direction: LR }
    relations:
        depends:
            - $c --> $e
",
        "- a1 %t
    - b1 %u
        - c1 $c
    - d1
- e1 $e
",
    );
    figure.assert_dodges_everything();
}

#[test]
fn arrow_leaves_an_undrawn_sideways_group_beside_a_child_of_another_parent() {
    let figure = Figure::new(
        "    direction: TB
    groups:
        t: { direction: LR }
    relations:
        fork:
            - $b --> $d
",
        "- a1 %t
    - b1 $b
    - c1
- d1 $d
- e1
",
    );
    figure.assert_dodges_everything();
}

// 線の出るノードだけがいる上から下の枠も、左から右の枠の中では、下に兄弟が縦に並ぶ
#[test]
fn arrow_leaves_a_vertical_group_stacked_above_a_sibling() {
    let figure = Figure::new(
        "    direction: TB
    groups:
        t: { direction: LR }
        u: { direction: TB }
    relations:
        chain:
            - $c --> $e
",
        "- a1
    - b1 %t
        - c1 %u $c
        - d1
- e1 $e
",
    );
    figure.assert_dodges_everything();
}

#[test]
fn arrow_from_a_vertical_node_stays_off_its_own_underline() {
    let figure = Figure::new(
        "    groups:
        t: { boundary: true, direction: TB }
    relations:
        depends:
            - $b --> $a
",
        "- a12 $a
- b12 %t $b
- c1234567890123 %t
- d123456789012345
",
    );
    let rect = figure.rect("b12");
    let along: Vec<_> = figure
        .line("b12", "a12")
        .stretches()
        .into_iter()
        .filter(|part| part.level && part.low() < right(&rect) && part.high() > rect.x)
        .filter(|part| (part.at() - bottom(&rect)).abs() < 1.0)
        .map(|part| [part.from, part.to])
        .collect();
    assert_eq!(
        along,
        Vec::<[[f64; 2]; 2]>::new(),
        "下線 {rect:?} の上を通る"
    );
}

// ---- 端 ----

#[test]
fn arrow_into_a_vertical_sibling_ends_inside_its_height() {
    let figure = Figure::new(
        "    groups:
        t: { label: team1, boundary: true, direction: TB }
    relations:
        depends:
            - $a --> $c
",
        "- a1 $a
    - b1 %t
        - c1 $c
    - d1
",
    );
    let rect = figure.rect("c1");
    let end = figure.line("a1", "c1").points.last().copied();
    let [_, y] = end.expect("線の終わり");
    assert!(rect.y < y && y < bottom(&rect), "{y} は {rect:?} の外");
}

// ---- 進む向き ----

#[test]
fn join_does_not_run_back_over_itself() {
    let figure = Figure::new(
        "    groups:
        t: { boundary: true, direction: TB }
    relations:
        join:
            - $c & $b --> $a
",
        "- a1 %t $a
- b12 %t $b
- c12 $c
",
    );
    for line in &figure.drawing.lines {
        let stretches = line.stretches();
        for (index, a) in stretches.iter().enumerate() {
            let over = stretches[index + 1..].iter().any(|b| {
                a.level == b.level && (a.at() - b.at()).abs() < 0.01 && shared(a, b) > 1.0
            });
            assert!(!over, "同じ所を行って戻る {:?}", line.points);
        }
    }
}

// 上から下の図では、戻る線のほかに、上へ進む線分がない
#[test]
fn arrow_into_a_sideways_group_does_not_climb() {
    let figure = Figure::new(
        "    direction: TB
    groups:
        t: { direction: LR }
    relations:
        depends:
            - $b --> $a
",
        "- a12 $a
- b12 %t $b
- c123456789012345678901234 %t
",
    );
    let line = figure.line("b12", "a12");
    let mut stretches = line.stretches().into_iter();
    let climbs = stretches.any(|part| !part.level && part.step() < 0.0);
    assert!(line.back || !climbs, "{:?}", line.points);
}

// ほかのグループと一部だけ重なるグループでは、書いた向きが使われず、枠の中に分かれ目の線を立てる場所もない
#[test]
fn tree_lines_of_a_group_whose_direction_is_unused_do_not_turn_back() {
    for kind in ["depends", "fork"] {
        let figure = Figure::new(
            &format!(
                "    groups:
        t: {{ label: t, boundary: true, direction: LR }}
        u: {{ label: u, boundary: true }}
    relations:
        {kind}:
            - $e --> $a
"
            ),
            "- a1 %t $a
- b1 %t
- c1234 %t %u
    - e1 $e
- d1 %u
",
        );
        figure.assert_dodges_everything();
        for child in ["b1", "c1234"] {
            let line = figure.tree_line("図", child);
            let mut stretches = line.stretches().into_iter();
            let turns_back = stretches.any(|part| part.level && part.step() < 0.0);
            assert!(!turns_back, "{kind} {child} {:?}", line.points);
        }
    }
}

// ---- 枝分かれ ----

#[test]
fn fork_beside_an_undrawn_group_waits_12_after_the_exit() {
    let figure = Figure::new(
        "    direction: TB
    groups:
        t: { direction: LR }
",
        "- a1 $a
- b1 %t
- c12 %t
",
    );
    let line = figure.tree_line("図", "a1");
    let first = line.stretches()[0].length();
    assert!(
        first >= FORK,
        "出口から {first} で分かれる {:?}",
        line.points
    );
}

#[test]
fn tree_line_leaves_a_straight_arrow_12_before_its_target() {
    let figure = Figure::new(
        "    relations:
        depends:
            - $c --> $e
            - $c --> $b
        join:
            - $a & $b --> $d
",
        "- a1 $a
    - b1 $b
    - c1 $c
        - d1 $d
- e1 $e
",
    );
    let turn = right(&figure.rect("c1")) + figure.tree_line("c1", "d1").stretches()[0].length();
    let gap = figure.rect("e1").x - turn;
    assert!(gap >= FORK, "行き先の {gap} 手前で分かれる");
}

// ---- 枠の辺とラベル ----

#[track_caller]
fn assert_forks_off_the_frame(figure: &Figure, parent: &str, children: [&str; 2]) {
    let frame = figure.frame();
    for child in children {
        let line = figure.tree_line(parent, child);
        let gap = closest_side(line, &frame);
        assert!(
            gap >= FRAME_GAP,
            "枠 {frame:?} から {gap} {:?}",
            line.points
        );
    }
}

#[test]
fn fork_of_an_undrawn_group_around_a_drawn_frame_keeps_its_distance() {
    let figure = Figure::new(
        "    groups:
        t: { direction: TB }
        u: { label: team2, boundary: true }
",
        "- a1 %t %u
- b1 %t %u
",
    );
    assert_forks_off_the_frame(&figure, "図", ["a1", "b1"]);
}

#[test]
fn fork_of_an_undrawn_group_inside_a_drawn_frame_keeps_its_distance() {
    let figure = Figure::new(
        "    groups:
        t: { label: team0, boundary: true }
        u: { direction: TB }
",
        "- a1 %t
    - b1 %u
    - c1 %u
",
    );
    assert_forks_off_the_frame(&figure, "a1", ["b1", "c1"]);
}

#[test]
fn fork_of_an_undrawn_sideways_group_keeps_its_distance_from_a_drawn_frame() {
    let figure = Figure::new(
        "    direction: TB
    groups:
        t: { direction: LR }
        u: { label: team1, boundary: true }
",
        "- a12 %t %u
- b12 %t %u
",
    );
    assert_forks_off_the_frame(&figure, "図", ["a12", "b12"]);
}

#[test]
fn arrow_passing_a_frame_keeps_its_distance() {
    let figure = Figure::new(
        "    groups:
        t: { label: team0, boundary: true }
    relations:
        fork:
            - $a --> $g & $f
",
        "- a1234567 $a
    - b12345
        - c12
- d12
    - e12345
    - f12 $f
- g12 %t $g
",
    );
    let frame = figure.frame();
    let gap = closest_side(figure.line("a1234567", "f12"), &frame);
    assert!(gap >= FRAME_GAP, "枠 {frame:?} から {gap}");
}

// 枠の下の辺と、枠の中のノードの間が狭くても、線は辺の上に重ならない。間の広い側の真ん中なら 5 は空く
#[test]
fn arrow_does_not_run_on_the_edge_of_a_frame() {
    let figure = Figure::with_closed(
        "    direction: TB
    groups:
        t: { label: team0, boundary: true }
    relations:
        depends:
            - $d --> $b
",
        "- a1 $a
    - b1 $b
- c1 %t
- d12 $d
",
        &["a1"],
    );
    let frame = figure.frame();
    let gap = closest_side(figure.line("d12", "a1"), &frame);
    assert!(gap >= 5.0, "枠 {frame:?} から {gap}");
}

#[test]
fn arrow_beside_a_narrow_frame_stays_off_its_label() {
    let figure = Figure::new(
        "    groups:
        t: { direction: TB }
        u: { label: team2, boundary: true }
    relations:
        depends:
            - $d --> $c
",
        "- a1 %t
    - b1 %u
    - c12 $c
- d12 $d
",
    );
    let shifts = &figure.laid.routing.label_shifts;
    let frame = figure.frame();
    let label = Rect {
        x: frame.x + shifts.first().map_or(6.0, |shift| shift.dx),
        y: frame.y - 14.0,
        width: 40.0,
        height: 14.0,
    };
    let line = figure.line("d12", "c12");
    let is_over = line.stretches().iter().any(|part| {
        let is_beside = part.level && label.y < part.at() && part.at() < bottom(&label);
        is_beside && part.low() < right(&label) && label.x < part.high()
    });
    assert!(!is_over, "ラベル {label:?} の上を通る {:?}", line.points);
}

// ---- 線どうし ----

// 片方の線の出口の高さと、もう片方の行き先の高さがほとんど同じで、どちらもノードの場所で決まっている
#[test]
#[ignore = "ツリーの線は式で決めていて、ほかのツリーの線をよける計算がまだない"]
fn tree_lines_of_different_parents_do_not_overlap() {
    let figure = Figure::new(
        "    relations:
        depends:
            - $e --> $d
        join:
            - $e & $f --> $b
",
        "- a1
    - b1 $b
- c1
    - d1 $d
    - e1 $e
    - f1 $f
",
    );
    let gap = closest(
        figure.tree_line("a1", "b1"),
        figure.tree_line("c1", "d1"),
        60.0,
    );
    assert!(gap >= LINE_GAP, "間隔 {gap}");
}

#[test]
fn arrow_does_not_run_over_the_tree_line_of_its_target() {
    let figure = Figure::new(
        "    direction: TB
    relations:
        depends:
            - $b --> $d
        fork:
            - $e --> $a & $d
",
        "- a1 $a
    - b1 $b
- c1
    - d1 $d
- e1 $e
",
    );
    let gap = closest(figure.tree_line("c1", "d1"), figure.line("e1", "d1"), 60.0);
    assert!(gap >= LINE_GAP, "間隔 {gap}");
}

#[test]
fn join_keeps_its_distance_from_a_tree_line() {
    let figure = Figure::new(
        "    relations:
        join:
            - $c & $e --> $b
",
        "- a1
    - b1 $b
    - c1 $c
    - d12
- e1 $e
",
    );
    let gap = closest(figure.tree_line("a1", "b1"), figure.line("e1", "b1"), 60.0);
    assert!(gap >= LINE_GAP, "間隔 {gap}");
}

// ---- 親と子の間 ----

// 合流の行き先になった子は、元の項目の次の列に置かれ、ほかの線で先へ動いた親のすぐ右 (4px) に来ることがある。
// 分かれ目の線を立てる幅がないので、子の左の端に沿わせず、親の手前にいる子と同じように回り込む
#[test]
fn tree_line_into_a_child_right_beside_its_parent_enters_from_the_left() {
    let figure = Figure::new(
        "    relations:
        depends:
            - $d --> $a
        join:
            - $e & $g --> $b
",
        "- a1a1a1a1 $a
    - b1 $b
- c1
    - d1d1d1d1d $d
- e1e1e1e1e $e
    - f1
        - g1 $g
",
    );
    let gap = figure.rect("b1").x - right(&figure.rect("a1a1a1a1"));
    assert!(0.0 < gap && gap < 8.0, "親のすぐ右にいない: {gap}");
    figure.assert_dodges_everything();
    let line = figure.tree_line("a1a1a1a1", "b1");
    let stretches = line.stretches();
    let [first, last] = [stretches.first(), stretches.last()].map(|part| part.expect("線分"));
    assert!(first.level && first.step() >= 12.0, "{:?}", line.points);
    assert!(last.level && last.step() >= 8.0, "{:?}", line.points);
}

// 行き先を囲む枠の手前が、列いっぱいの長いノードでふさがっていて、その列を送っても空かない図。集める線は枠の中に立てる
#[test]
fn join_gathers_inside_the_frame_when_a_long_node_fills_the_way() {
    let figure = Figure::new(
        "    groups:
        a: { label: 甲, boundary: true }
        b: { label: 乙, boundary: true }
    relations:
        chain:
            - $n5 --> $n15
        join:
            - $n6 & $n3 --> $n12
",
        "- 設計 $n1
    - 画面 $n3
- 実装 $n5
- 試験 $n6
    - 準備 %a $n7
        - 公開 $n12
- とても長い名前の項目がここに 1 つだけある %b $n15
",
    );
    figure.assert_dodges_everything();
    let long = figure.rect("とても長い名前の項目がここに 1 つだけある");
    let [join] = figure.laid.routing.joins.as_slice() else {
        panic!("丸は 1 つ: {:?}", figure.laid.routing.joins);
    };
    assert!(right(&long) < join.point[0], "{:?} {long:?}", join.point);
    assert!(join.point[0] < figure.rect("公開").x, "{:?}", join.point);
}

// 始点も行き先も違う線は、同じ高さで続けて並ぶと 1 本の線に見える
#[track_caller]
fn assert_nothing_merges(figure: &Figure) {
    let merged = figure.drawing.merged();
    assert!(merged.is_empty(), "{merged:?}\n{:?}", figure.drawing.lines);
    let stats = &figure.laid.routing.stats;
    assert_eq!(stats.forced, 0, "{stats:?}");
}

#[test]
fn join_and_chain_do_not_share_the_way_around_a_column() {
    assert_nothing_merges(&Figure::new(
        "    relations:
        chain:
            - $i6 --> $i5
            - $i9 --> $i6
            - $i12 --> $i9
        join:
            - $i6 --> $i2
            - $i1 & $i0 & $i6 --> $i10
            - $i12 & $i2 --> $i1
",
        "- 要件 $i0
- 設計 $i1
- 見積 $i2
- 連絡の準備 $i5
- 実装 $i6
    - 画面 $i7
- 試験 $i9
- 公開 $i10
- 調査 $i11
    - 聞き取り $i12
",
    ));
}

#[test]
fn joins_into_two_levels_do_not_share_a_row() {
    assert_nothing_merges(&Figure::new(
        "    groups:
        web: { label: 画面, boundary: true }
    relations:
        join:
            - $i1 & $i5 --> $i7
            - $i0 & $i6 --> $i4
",
        "- 要件 $i0
    - 設計 $i1
        - 見積 $i2
        - 調査 $i4
            - 記録 $i5
    - 実装 %web $i6
        - 試験 $i7
",
    ));
}

#[test]
fn arrows_through_a_narrow_row_of_frames_do_not_merge() {
    assert_nothing_merges(&Figure::new(
        "    direction: TB
    groups:
        a: { label: 開発, boundary: true }
        b: { label: 運用, boundary: true }
    relations:
        chain:
            - $i11 --> $i13
            - $i9 & $i12 --> $i8
",
        "- 要件 %b $i5
    - 公開 %a $i8
    - 準備 %a $i9
    - 設計 $i11
        - 画面 $i12
- 連絡 $i13
",
    ));
}

// 線が互いの場所を入れ替える 2 本。どちらを先に曲げても、曲がった先でもう片方に重なる
#[test]
fn arrows_that_trade_places_do_not_merge() {
    assert_nothing_merges(&Figure::new(
        "    direction: TB
    relations:
        chain:
            - $i3 --> $i12
            - $i5 --> $i9
            - $i12 --> $i8
            - $i11 --> $i4
        depends:
            - $i5 --> $i6
            - $i1 --> $i5
        join:
            - $i9 & $i11 & $i6 --> $i3
            - $i1 & $i10 --> $i6
",
        "- n0xx
- n1xxxxxx $i1
- n2xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
    - n3xxx $i3
        - n4xx $i4
    - n5x $i5
    - n6xxxxx $i6
- n7xx
- n8xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx $i8
- n9xxxxxx $i9
- n10xxxxxxxxxxxxxxxxx $i10
- n11xx $i11
    - n12x $i12
",
    ));
}

// ---- 広げる計算 ----

// 枠の中に 1 つだけある行き先は、枠ごと送らないと動かない
#[test]
fn target_alone_in_its_frame_moves_with_the_frame() {
    let figure = Figure::new(
        "    groups:
        g: { label: g, boundary: true, direction: LR }
    relations:
        chain:
            - $b --> $c
        join:
            - $d & $b --> $e
",
        "- a1a1a1a1a
    - a2a
        - b1b1b1 $b
- c1c1c $c
    - d1 $d
    - c2c2c2c2c
- e1e1e1e1 %g $e
",
    );
    let stats = &figure.laid.routing.stats;
    assert!(stats.forced == 0 && !stats.hit_limit, "{stats:?}");
}

#[test]
fn small_diagram_does_not_reach_the_widening_limit() {
    let figure = Figure::new(
        "    direction: TB
    relations:
        depends:
            - $a --> $d
",
        "- a1 $a
    - b1
- c1
    - d1 $d
",
    );
    let stats = &figure.laid.routing.stats;
    assert!(!stats.hit_limit, "{stats:?}");
}

// ---- どの決まりも名指しで見ていなかった所 ----

// 広げても間隔を守れるようにならない図は、広げる前に戻す
#[test]
fn widening_that_crams_the_lines_is_undone() {
    let figure = Figure::new(
        "    direction: TB
    relations:
        join:
            - $i0 & $i1 --> $i3
            - $i2 & $i1 & $i5 --> $i4
",
        "- n0xxxxx $i0
- n1 $i1
- n2 $i2
    - n3xx $i3
- n4xxxxxx $i4
    - n5xxx $i5
",
    );
    assert_eq!(figure.laid.routing.stats.tight, 0);
}

// 枠の辺が並ぶ所では、分かれ目の線を 1 回ずらした先にも、別の枠の辺がある
#[test]
fn fork_keeps_away_from_every_frame_nested_around_the_child() {
    let figure = Figure::new(
        "    groups:
        t0: { label: 0, boundary: true, direction: LR }
        t1: { label: 1ttttttttttttttttt, boundary: true }
        t2: { label: 2tttttttttt, boundary: true }
    relations:
        depends:
            - $i5 --> $i1
        fork:
            - $i10 --> $i8 & $i11
            - $i1 --> $i12 & $i9
",
        "- n0 %t1 $i0
    - n5xxxxx $i5
        - n8xxxxx $i8
            - n11xxxxx $i11
- n1xxxxxxx %t0 %t1 %t2 $i1
    - n2xxxxxxx $i2
    - n3 $i3
        - n6xxxxxxxxxxxxx $i6
            - n10 $i10
    - n4 $i4
        - n9xxx $i9
- n7xxxx $i7
- n12xxxxxx $i12
",
    );
    let lines = || figure.drawing.lines.iter().filter(|line| line.is_tree());
    for (line, frame) in
        lines().flat_map(|line| figure.frames().into_iter().map(move |frame| (line, frame)))
    {
        let gap = closest_side(line, &frame);
        assert!(
            gap >= FRAME_GAP - 0.01,
            "{} → {}: {gap}",
            line.source,
            line.target
        );
    }
}

// 探しの 1 歩の境目にちょうどある線も、またげば交差に数える
#[test]
fn line_does_not_cross_another_where_two_steps_meet() {
    let figure = Figure::new(
        "    groups:
        t0: { label: 0ttttttt, boundary: true, direction: LR }
    relations:
        join:
            - $i1 & $i4 --> $i9
",
        "- n0xx %t0 $i0
    - n4xxxxx $i4
- n1 $i1
    - n8xxxxxxxxxxx $i8
- n2xxx $i2
- n3 $i3
    - n7xxxx $i7
- n5 $i5
- n6xxx $i6
- n9x $i9
",
    );
    assert_eq!(figure.drawing.crossings(), 0);
}
