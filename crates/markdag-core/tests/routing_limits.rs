// 配置をやり直す回数の上限と、線を置く場所の決まりのうち、図を 1 枚通さないと確かめられないもの。
//   - 着けない行き先を送る回数と、列の間を広げる回数は、上限の手前で収まる図と、1 つ超える図を並べて見る
//   - 期待の場所は、決まりの px から書く。ノードの大きさは、幅が 1 字 8 + 32、高さが 20
mod common;

use std::collections::HashSet;

use common::figure::{Figure, bottom, right};
use common::routing::{Dice, DrawnLine, Plan};

const TOL: f64 = 0.01;
// 親と子の列の間
const COLUMN_GAP: f64 = 52.0;
// 別のまとまりの線どうしの間。取りたい幅と、入らないときに詰めてよい幅
const LINE_GAP: f64 = 10.0;
const LEAST_LINE_GAP: f64 = 3.0;
// 枠の辺と並んで走る線の、辺からの空き
const FRAME_GAP: f64 = 14.0;

// 図のどこかに向きの違う枠があると、範囲ごとに並べる別の計算を通る。上限は、どちらの計算でも同じ
const NO_FRAME: [&str; 2] = ["", ""];
const TURNED_FRAME: [&str; 2] = [
    "    groups:\n        z: { boundary: true, direction: TB }\n",
    "- 枠の親 %z\n    - 枠の子\n",
];

#[track_caller]
fn assert_near(found: f64, expected: f64) {
    assert!(
        (found - expected).abs() <= TOL,
        "{found} は {expected} でない"
    );
}

// 1 回だけ曲がって下りる矢印の、縦の線の場所
#[track_caller]
fn turn(line: &DrawnLine) -> f64 {
    let places = line.upright_at();
    assert_eq!(places.len(), 1, "{:?}", line.points);
    places[0]
}

// 場所を昇順に並べたときの、隣どうしの間隔のうち、いちばん狭いもの
fn narrowest(mut places: Vec<f64>) -> f64 {
    places.sort_by(f64::total_cmp);
    let gaps = places.windows(2).map(|pair| pair[1] - pair[0]);
    gaps.fold(f64::MAX, f64::min)
}

// ---- 着けない行き先を送る回数 ----

// 初めの行き先の列まで届く長さの行
fn first_blocker() -> String {
    format!("{:ー<24}", "ふさぐ行")
}

// 送った行き先が、すぐ下の兄弟と一緒に、次の行き先の手前をふさぐ図。次の行き先は、前の行き先が動くまでは着けるので、
// 1 回に 1 つずつしか送れない。count 個の行き先には count 回かかる
fn stairs(count: usize, [groups, extra]: [&str; 2]) -> Figure {
    let mut settings = format!("{groups}    relations:\n        depends:\n");
    let mut body = format!("- 始 $s\n- {}\n", first_blocker());
    for at in 1..=count {
        settings += &format!("            - $s --> $t{at}\n");
        let indent = "    ".repeat(at - 1);
        body += &format!("{indent}- 段{at:02}\n");
        body += &format!("{indent}    - 組{at:02}\n");
        body += &format!("{indent}        - 先{at:02} $t{at}\n");
        body += &format!("{indent}        - 隣{at:02}\n");
    }
    Figure::new(&settings, &(body + extra))
}

#[test]
fn targets_that_block_the_next_one_are_pushed_more_than_six_times() {
    for frame in [NO_FRAME, TURNED_FRAME] {
        let figure = stairs(7, frame);
        assert_eq!(figure.rounds(), (7, 0, false));
        // どの行き先も、手前をふさぐ物の右の端から、列の間の幅だけ先にある
        let mut blocker = figure.rect(&first_blocker());
        for at in 1..=7 {
            let label = format!("先{at:02}");
            let target = figure.rect(&label);
            assert_near(target.x - right(&blocker), COLUMN_GAP);
            let line = figure.arrow("始", &label);
            assert!(!line.forced && !line.back, "{:?}", line.points);
            blocker = target;
        }
    }
}

#[test]
fn sixteen_pushes_settle_and_a_seventeenth_does_not() {
    for frame in [NO_FRAME, TURNED_FRAME] {
        assert_eq!(stairs(16, frame).rounds(), (16, 0, false));
        assert!(stairs(17, frame).laid.routing.stats.hit_limit);
    }
}

// ---- 列の間を広げる回数 ----

// 列の間を広げると、次の列の間が狭くなる図。t へ入る 6 本が入り切らないので t の列を右へ送ると、その右を下りて
// u へ入る 3 本の幅が足りなくなり、もう 1 回広げる。ノードの数は、下に足す行で nodes にそろえる
fn two_gaps(nodes: usize, [groups, extra]: [&str; 2]) -> Figure {
    let rows = |count: usize, indent: &str, name: &str| -> String {
        let rows = (1..=count).map(|at| format!("{indent}- {name}{at} ${name}{at}\n"));
        rows.collect()
    };
    let arrows = |count: usize, from: &str, to: &str| -> String {
        let arrows = (1..=count).map(|at| format!("            - ${from}{at} --> ${to}{at}\n"));
        arrows.collect()
    };
    let [first, second] = [arrows(6, "s", "t"), arrows(3, "r", "u")];
    let settings = format!("{groups}    relations:\n        depends:\n{first}{second}");
    let mut body = rows(3, "", "r") + &rows(6, "", "s");
    body += &format!("- aa\n{}", rows(6, "    ", "t"));
    body += &format!("- cc\n    - pp\n{}", rows(3, "        ", "u"));
    body += extra;
    let known = body.lines().count() + 1;
    body += &(known..nodes)
        .map(|at| format!("- 行{at}\n"))
        .collect::<String>();
    let figure = Figure::new(&settings, &body);
    assert_eq!(figure.laid.graph.nodes.len(), nodes.max(known));
    figure
}

#[test]
fn a_diagram_over_500_nodes_widens_its_gaps_only_once() {
    for frame in [NO_FRAME, TURNED_FRAME] {
        let into = |figure: &Figure, count: usize, [from, to]: [&str; 2]| {
            let lines = (1..=count).map(|at| {
                let line = figure.arrow(&format!("{from}{at}"), &format!("{to}{at}"));
                turn(line)
            });
            narrowest(lines.collect())
        };
        for nodes in [0, 500] {
            let figure = two_gaps(nodes, frame);
            let (_, widened, hit_limit) = figure.rounds();
            assert!(widened >= 2 && !hit_limit, "{nodes}: {widened}");
            for (count, way) in [(6, ["s", "t"]), (3, ["r", "u"])] {
                assert!(into(&figure, count, way) >= LINE_GAP - TOL, "{nodes}");
            }
        }
        let figure = two_gaps(501, frame);
        let (_, widened, hit_limit) = figure.rounds();
        assert_eq!((widened, hit_limit), (1, true));
        // 広げ切れなかった 2 つ目の間では、線の間隔を詰める
        assert!(into(&figure, 6, ["s", "t"]) >= LINE_GAP - TOL);
        let gap = into(&figure, 3, ["r", "u"]);
        assert!((LEAST_LINE_GAP - TOL..LINE_GAP).contains(&gap), "{gap}");
    }
}

// ---- 端どうしが近い線 ----

// 上から来て行き先の題の高さで終わる矢印と、行き先の下線の高さで終わる、親からの縦の線。題と下線は 10 しか離れていないので、
// 同じ場所に立つと 1 本に続いて見える
#[test]
fn an_arrow_and_a_tree_line_that_end_close_together_stand_apart() {
    let figure = Figure::new(
        "    relations:
        depends:
            - $a --> $c
            - $b --> $d
",
        "- 上の長い始点の行 $a
- 親になる長い行 $b
    - 子 $c
- 下 $d
",
    );
    let arrow = figure.arrow("上の長い始点の行", "子");
    let tree = figure.tree_line("親になる長い行", "子");
    let distance = (turn(arrow) - turn(tree)).abs();
    assert!(distance >= LINE_GAP - TOL, "{distance}");
}

// 行き先の高さを変えて、矢印の終わる題の高さと、ツリーの線の終わる下線の高さの差を変える
#[test]
fn lines_are_kept_apart_only_when_their_ends_are_closer_than_12() {
    let places = |height: f64| {
        let mut plan = Plan::new();
        let source = plan.alone(2, (100.0, 0.0, 65.0, 20.0));
        let parent = plan.alone(2, (60.0, 100.0, 60.0, 20.0));
        let target = plan.child(parent, (200.0, 60.0, 48.0, height));
        plan.relate(source, target);
        let drawing = plan.route();
        let [tree, arrow] = [true, false].map(|is_tree| {
            let mut lines = drawing.lines.iter();
            turn(lines.find(|line| line.is_tree() == is_tree).expect("線"))
        });
        [tree, arrow]
    };
    for height in [20.0, 21.5] {
        let [tree, arrow] = places(height);
        assert!((tree - arrow).abs() >= LINE_GAP - TOL, "{tree} {arrow}");
    }
    // 12 より離れていれば、ツリーの線は子の 12 手前、矢印は動ける幅 (出口から 12、三角の手前 13) の真ん中に立つ
    let [tree, arrow] = places(22.5);
    assert_near(tree, 188.0);
    assert_near(arrow, 182.0);
}

// ---- 枠の辺と物の間が狭い所 ----

// 枠の右の辺と、枠の中のいちばん右の子の間は 8 しかない。始点から下りる線は、その間ではなく、枠の外の広いほうを通る
#[test]
fn a_line_leaves_the_narrow_room_inside_a_frame_for_the_wide_side() {
    let figure = Figure::new(
        "    direction: TB
    groups:
        f: { boundary: true, direction: LR }
    relations:
        join:
            - $a & $b --> $c
",
        "- 親 %f
    - 始点 $a
    - 長い兄弟
- 外 $b
- 行き先 $c
",
    );
    let edge = right(&figure.frames()[0]);
    let room = edge - right(&figure.rect("長い兄弟"));
    assert!(room < LINE_GAP, "{room}");
    let line = figure.arrow("始点", "行き先");
    let mut downs = line.stretches().into_iter().filter(|run| !run.level);
    let beside = downs.next().expect("枠の横を下りる線");
    assert!(beside.at() - edge >= FRAME_GAP - TOL, "{:?}", line.points);
}

// 枠の上の辺と、枠の中の子の間は 8 しかない。反対側は上の枠との間で、辺から 14 は空けられないが、そちらのほうが広い
#[test]
fn a_line_leaves_the_narrow_room_inside_a_frame_for_the_middle_of_two_frames() {
    let figure = Figure::new(
        "    groups:
        f: { boundary: true }
        g: { boundary: true }
    relations:
        join:
            - $b & $a --> $c
",
        "- 行き先 $c
- 上の枠の長い行 %f
- 始点 %g $a
    - 子
- 外 $b
",
    );
    let [upper, lower] = figure.frames()[..] else {
        panic!("枠が 2 つ");
    };
    let room = figure.rect("始点").y - lower.y;
    let between = lower.y - bottom(&upper);
    assert!(room < LINE_GAP && LINE_GAP < between && between < FRAME_GAP * 2.0);
    let line = figure.arrow("始点", "行き先");
    let mut levels = line.stretches().into_iter();
    let over = levels
        .find(|run| run.level && run.low() < right(&lower) && run.high() > right(&lower))
        .expect("子の上を越える線");
    assert_near(over.at() - bottom(&upper), lower.y - over.at());
}

// ---- 近い 2 つの枠の辺の間 ----

// 2 本の矢印が、入れ子の枠の左の辺どうしの間 (22) を下りる。辺から 14 は空けられず、行き先を送っても 2 つの辺が一緒に動く。
// 線の間が決まりより狭くても、広げる対象にしない
#[test]
fn lines_between_the_edges_of_nested_frames_do_not_widen_the_gap() {
    let figure = Figure::new(
        "    groups:
        f: { boundary: true }
        g: { boundary: true }
    relations:
        depends:
            - $a --> $c
            - $b --> $d
",
        "- 始1 $a
- 始2 $b
- 長いふさぐ行
    - その子
- 親子
    - 先1 %f %g $c
    - 先2 %f %g $d
",
    );
    let [outer, inner] = figure.frames()[..] else {
        panic!("枠が 2 つ");
    };
    assert!(inner.x - outer.x < FRAME_GAP * 2.0);
    let places = [("始1", "先1"), ("始2", "先2")].map(|(from, to)| turn(figure.arrow(from, to)));
    let is_between = |at: &f64| outer.x < *at && *at < inner.x;
    assert!(places.iter().all(is_between), "{places:?}");
    let gap = narrowest(places.to_vec());
    assert!((LEAST_LINE_GAP - TOL..LINE_GAP).contains(&gap), "{gap}");
    assert_eq!(figure.rounds(), (0, 0, false));
}

// ---- 向きの違う枠の中の行き先 ----

const TURNED: &str = "    groups:\n        f: { boundary: true, direction: TB }\n";
const BRANCH: &str = "- 親
    - 枠の頭 %f $h
        - 左の子 $l
        - 右の子
";

// 枠と中の 3 つが、before から after までに右へ動いた量。全部が同じだけ動いている
#[track_caller]
fn moved_together(before: &Figure, after: &Figure) -> f64 {
    let moved = after.frames()[0].x - before.frames()[0].x;
    for label in ["枠の頭", "左の子", "右の子"] {
        assert_near(after.rect(label).x - before.rect(label).x, moved);
    }
    moved
}

#[test]
fn a_target_in_a_frame_of_the_other_direction_is_pushed_with_its_frame() {
    let draw = |blocker: &str| {
        let relations = "    relations:\n        depends:\n            - $s --> $l\n";
        let body = format!("- 始 $s\n- {blocker}\n{BRANCH}");
        Figure::new(&format!("{TURNED}{relations}"), &body)
    };
    let short = draw("短い行");
    assert_eq!(short.rounds(), (0, 0, false));
    let blocker = "枠の頭の上まで届いて手前をふさぐ行";
    let long = draw(blocker);
    assert_eq!(long.rounds(), (1, 0, false));
    assert!(moved_together(&short, &long) > 0.0);
    // 行き先は、ふさぐ行の右の端から、列の間の幅だけ先にある。線は戻らずに着く
    let gap = long.rect("左の子").x - right(&long.rect(blocker));
    assert_near(gap, COLUMN_GAP);
    let line = long.arrow("始", "左の子");
    assert!(!line.back && !line.forced, "{:?}", line.points);
}

#[test]
fn a_frame_of_the_other_direction_moves_when_lines_do_not_fit_before_its_node() {
    let draw = |count: usize| {
        let arrows = (1..=count).map(|at| format!("            - $s{at} --> $h\n"));
        let relations = format!(
            "    relations:\n        depends:\n{}",
            arrows.collect::<String>()
        );
        let sources = (1..=count).map(|at| format!("- 始{at} $s{at}\n"));
        let body = sources.collect::<String>() + BRANCH;
        Figure::new(&format!("{TURNED}{relations}"), &body)
    };
    let one = draw(1);
    assert_eq!(one.rounds(), (0, 0, false));
    let five = draw(5);
    let (pushed, widened, hit_limit) = five.rounds();
    assert!(pushed == 0 && widened > 0 && !hit_limit);
    assert!(moved_together(&one, &five) > 0.0);
    let places = (1..=5).map(|at| turn(five.arrow(&format!("始{at}"), "枠の頭")));
    let places: Vec<f64> = places.collect();
    let gap = narrowest(places.clone());
    assert!(gap >= LINE_GAP - TOL, "{places:?}");
}

// ---- 線が多すぎて、どこを広げても収まらない図 ----

// 線を引き直すたびに時間が延びるので、1 回引いた図をそのまま採る
#[test]
fn crammed_diagram_is_drawn_only_once() {
    let dice = &mut Dice::new(7);
    let mut settings = String::from("    relations:\n        depends:\n");
    let mut body = String::new();
    let mut used = HashSet::new();
    for parent in 0..40 {
        body += &format!("- 親{parent}\n");
        for child in 0..4 {
            body += &format!("    - 子{parent}の{child} $n{}\n", parent * 4 + child);
        }
    }
    for _ in 0..1_000 {
        let [from, to] = [dice.below(160), dice.below(160)];
        if from < to && used.insert((from, to)) {
            settings += &format!("            - $n{from} --> $n{to}\n");
        }
    }
    let figure = Figure::new(&settings, &body);
    let stats = &figure.laid.routing.stats;
    assert!(stats.tight > 0 && stats.hit_limit, "{stats:?}");
    assert_eq!(stats.widened, 0, "{stats:?}");
    assert!(figure.drawing.missing().is_empty());
}
