// 曲がり 2 回で着けない線の道を探す計算の確かめ (左から右の図)。
// よけながら、短く、曲がりと交差の少ない道を通る。曲がり 1 つは 80、交差 1 つは 40 の長さと同じに数える。
// ノードの矩形を直に渡す。矩形は (x, y, 幅, 高さ)、線の出る高さは箱の下の端、矢印の入る高さは箱の上から 10。
// ほかのノードのまわりは、左右 5、上 1、下 6 を空ける
use std::cell::Cell;
use std::time::{Duration, Instant};

use markdag_core::types::{GroupDef, RelationKind};

mod common;
use common::routing::{
    Drawing, Plan, assert_near, assert_points, for_random_plans, points_by_line,
};

fn assert_kept(drawing: &Drawing, what: &str) {
    let mut broken = drawing.broken_rules();
    let early = drawing.early_branches().into_iter();
    broken.extend(early.map(|broken| broken.what));
    assert!(broken.is_empty(), "{what}:\n{}", broken.join("\n"));
}

fn assert_none_forced(drawing: &Drawing, what: &str) {
    let forced: Vec<_> = drawing.lines.iter().filter(|line| line.forced).collect();
    assert!(forced.is_empty(), "{what}: {forced:?}");
    let stats = drawing.routing.stats;
    assert_eq!((stats.forced, stats.over_budget), (0, 0), "{what}");
}

// 出口と入口の高さが、どちらも height になる始点と行き先 (始点の右の端 60、行き先の左の端 left)
fn level_pair(plan: &mut Plan, height: f64, left: f64) -> (u32, u32) {
    let source = plan.alone(2, (0.0, height - 20.0, 60.0, 20.0));
    let target = plan.alone(2, (left, height - 10.0, 40.0, 20.0));
    (source, target)
}

// 上の端から下の端までのノード
fn wall(plan: &mut Plan, [left, right]: [f64; 2], [top, bottom]: [f64; 2]) {
    plan.alone(2, (left, top, right - left, bottom - top));
}

// ---- よける ----

// 行き先の高さ 110 を、M の空き (95〜165、89〜116) がふさぐ。M を過ぎてから下りる。
// 動ける幅は、M の右の空きの端 165 から、行き先の 24 手前の 176 まで
#[test]
fn line_goes_down_after_the_node_that_blocks_the_row() {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let target = plan.alone(2, (200.0, 100.0, 40.0, 20.0));
    plan.alone(2, (100.0, 90.0, 60.0, 20.0));
    plan.relate(source, target);
    let drawing = plan.route();
    let line = drawing.line(source, target);
    assert_eq!(line.bends(), 2, "{line:?}");
    assert_points(
        line,
        &[[60.0, 20.0], [170.5, 20.0], [170.5, 110.0], [200.0, 110.0]],
    );
    assert_kept(&drawing, "行をよける");
    assert_none_forced(&drawing, "行をよける");
}

// 出口の高さをふさぐ物の手前で下り、行の間を通り、行き先の手前のすき間へ下りる
#[test]
fn line_goes_down_through_the_gaps_between_rows() {
    let mut plan = Plan::new();
    let source = plan.alone(3, (200.0, 0.0, 64.0, 20.0));
    let above = (200.0, 26.375, 176.0, 20.0);
    let beside = (428.0, 26.375, 416.0, 20.0);
    let below = (200.0, 57.5625, 272.0, 20.0);
    for place in [above, beside, below] {
        plan.alone(3, place);
    }
    let target = plan.alone(3, (524.0, 88.9375, 64.0, 20.0));
    plan.relate(source, target);
    let drawing = plan.route();
    // どの所も、両側の空きの真ん中
    let first = (200.0 + 176.0 + 5.0 + 428.0 - 5.0) / 2.0;
    let row = (26.375 + 20.0 + 6.0 + 57.5625 - 1.0) / 2.0;
    let second = (200.0 + 272.0 + 5.0 + 524.0 - 24.0) / 2.0;
    assert_near(first, 402.0, "期待の計算");
    assert_near(row, 54.46875, "期待の計算");
    assert_near(second, 488.5, "期待の計算");
    let line = drawing.line(source, target);
    assert_points(
        line,
        &[
            [264.0, 20.0],
            [first, 20.0],
            [first, row],
            [second, row],
            [second, 98.9375],
            [524.0, 98.9375],
        ],
    );
    assert_eq!(line.bends(), 4);
    assert_kept(&drawing, "すき間へ下りる");
    assert_none_forced(&drawing, "すき間へ下りる");
}

// 高さが同じ行き先との間に物があるときは、近いほうへ回って戻る
#[test]
fn line_goes_around_the_nearer_side() {
    for (top, is_above) in [(-5.0, true), (-25.0, false)] {
        let mut plan = Plan::new();
        let (source, target) = level_pair(&mut plan, 0.0, 400.0);
        // 高さ 40 の物: 上へは top - 1 まで、下へは top + 46 まで
        plan.alone(2, (200.0, top, 60.0, 40.0));
        plan.relate(source, target);
        let drawing = plan.route();
        let line = drawing.line(source, target);
        let height = line.height_at(230.0).expect("物の上か下を横に通る");
        assert_eq!(line.bends(), 4, "{line:?}");
        if is_above {
            assert!(height <= top - 1.0 + 0.01, "{line:?}");
        } else {
            assert!(height >= top + 46.0 - 0.01, "{line:?}");
        }
        assert_kept(&drawing, "近いほうへ回る");
        assert_none_forced(&drawing, "近いほうへ回る");
    }
}

// ---- 重み ----

// 上を回る道は曲がり 4 つで、縦に 2H。間のすき間 2 つを縫う道は曲がり 6 つで、縦に 120。
// 曲がり 2 つは 160 なので、2H が 280 より小さければ上を回り、大きければすき間を縫う
#[test]
fn two_more_bends_are_worth_160() {
    for (over, bends) in [(130.0, 4), (150.0, 6)] {
        let mut plan = Plan::new();
        let (source, target) = level_pair(&mut plan, 0.0, 300.0);
        // 1 枚目のすき間は 30 下から、2 枚目のすき間は 30 上まで通れる
        wall(&mut plan, [100.0, 140.0], [-over + 1.0, 24.0]);
        wall(&mut plan, [100.0, 140.0], [44.0, 1000.0]);
        wall(&mut plan, [200.0, 240.0], [-over + 1.0, -49.0]);
        wall(&mut plan, [200.0, 240.0], [-29.0, 1000.0]);
        plan.relate(source, target);
        let drawing = plan.route();
        let line = drawing.line(source, target);
        assert_eq!(line.bends(), bends, "上へ回ると {over}: {line:?}");
        assert_kept(&drawing, "曲がりの重み");
        assert_none_forced(&drawing, "曲がりの重み");
    }
}

// 先に決まった線が、上の始点から M へ入っている。M の上を回ると 1 回交わり、下を回ると交わらない。
// 交差 1 つは 40 なので、下が 30 長いだけなら下、50 長ければ上
#[test]
fn one_crossing_is_worth_40() {
    for (top, crossings) in [(-25.0, 0), (-20.0, 1)] {
        let mut plan = Plan::new();
        let (source, target) = level_pair(&mut plan, 0.0, 400.0);
        let high = plan.alone(2, (0.0, -120.0, 60.0, 20.0));
        let between = plan.alone(2, (200.0, top, 60.0, 60.0));
        let [above, below] = [-(top - 1.0), top + 66.0];
        assert_near(
            2.0 * (below - above),
            if crossings == 0 { 30.0 } else { 50.0 },
            "下を回るほうが長いぶん",
        );
        plan.relate(high, between);
        plan.relate(source, target);
        let drawing = plan.route();
        let line = drawing.line(source, target);
        let height = line.height_at(230.0).expect("M の上か下を横に通る");
        assert_eq!(height < 0.0, crossings == 1, "{line:?}");
        assert_eq!(drawing.crossings(), crossings);
        assert_kept(&drawing, "交差の重み");
        assert_none_forced(&drawing, "交差の重み");
    }
}

// ---- 行の間 ----

// 同じ親の兄弟の間 (5 + 下線の太さ) は、下 6 と上 1 が取れないので通れない。違う親の間はその 5 広い
const SAME_PARENT: f64 = 5.0 + 1.375;
const OTHER_PARENT: f64 = 5.0 + SAME_PARENT;

#[test]
fn line_does_not_pass_between_siblings() {
    let mut plan = Plan::new();
    let parent = plan.alone(2, (-200.0, 300.0, 60.0, 20.0));
    for index in 0..2 {
        let top = 40.0 + (20.0 + SAME_PARENT) * f64::from(index);
        plan.child(parent, (100.0, top, 200.0, 20.0));
    }
    // 兄弟の間の真ん中の高さから出て、同じ高さへ入る
    let (source, target) = level_pair(&mut plan, 60.0 + SAME_PARENT / 2.0, 400.0);
    plan.relate(source, target);
    let drawing = plan.route();
    let line = drawing.line(source, target);
    let height = line.height_at(200.0).expect("兄弟の上か下を横に通る");
    // 近いのは上 (39 まで)
    assert!(height <= 39.0 + 0.01, "{line:?}");
    assert_eq!(line.bends(), 4);
    let found = [drawing.near_nodes(), drawing.on_nodes()].concat();
    let own = |line: usize| drawing.lines[line].source == source;
    assert!(!found.iter().any(|broken| own(broken.line)), "{found:?}");
    assert_none_forced(&drawing, "兄弟の間");
}

// 違う親の行の間が 1 つか 2 つある、上と下にふさがった壁。1 つ目の行の間は y = 0 から
struct Rows {
    plan: Plan,
    ends: Vec<(u32, u32)>,
}

const NEAR_ROW: [f64; 2] = [6.0, OTHER_PARENT - 1.0];
const FAR_ROW: [f64; 2] = [
    NEAR_ROW[0] + 20.0 + OTHER_PARENT,
    NEAR_ROW[1] + 20.0 + OTHER_PARENT,
];

// 壁の外を回ると、重なりをよける道としても長すぎる高さ
const WALL: f64 = 10_000.0;

// heights は、線ごとの、出口と入口の高さ
fn rows(heights: &[f64], has_far_row: bool) -> Rows {
    let mut plan = Plan::new();
    let sides = [150.0, 350.0];
    let next = OTHER_PARENT;
    wall(&mut plan, sides, [-WALL, 0.0]);
    if has_far_row {
        wall(&mut plan, sides, [next, next + 20.0]);
        wall(&mut plan, sides, [next + 20.0 + OTHER_PARENT, WALL]);
    } else {
        wall(&mut plan, sides, [next, WALL]);
    }
    let ends: Vec<(u32, u32)> = heights
        .iter()
        .map(|&height| level_pair(&mut plan, height, 450.0))
        .collect();
    for &(source, target) in &ends {
        plan.relate(source, target);
    }
    Rows { plan, ends }
}

fn heights_in_the_wall(drawing: &Drawing, ends: &[(u32, u32)]) -> Vec<f64> {
    let heights = ends.iter().map(|&(source, target)| {
        let line = drawing.line(source, target);
        let height = line.height_at(250.0);
        height.unwrap_or_else(|| panic!("壁の中を横に通る: {line:?}"))
    });
    heights.collect()
}

fn is_in(height: f64, row: [f64; 2]) -> bool {
    row[0] - 0.01 <= height && height <= row[1] + 0.01
}

#[test]
fn two_lines_fit_between_rows_of_different_parents() {
    let Rows { plan, ends } = rows(&[-52.0, -22.0], false);
    let drawing = plan.route();
    let heights = heights_in_the_wall(&drawing, &ends);
    assert!(heights.iter().all(|&at| is_in(at, NEAR_ROW)), "{heights:?}");
    assert!((heights[0] - heights[1]).abs() >= 3.0 - 0.01, "{heights:?}");
    assert_eq!(drawing.routing.stats.tight, 0);
    assert_kept(&drawing, "行の間に 2 本");
    assert_none_forced(&drawing, "行の間に 2 本");
}

// ほかに道がなければ、3 本目も同じ行の間を通る。ノードの空きは守り、詰めきれなかった所として数える
#[test]
fn third_line_shares_the_only_row() {
    let Rows { plan, ends } = rows(&[-52.0, -22.0, 22.0], false);
    let drawing = plan.route();
    let heights = heights_in_the_wall(&drawing, &ends);
    assert!(heights.iter().all(|&at| is_in(at, NEAR_ROW)), "{heights:?}");
    assert!(drawing.routing.stats.tight > 0, "{heights:?}");
    assert_kept(&drawing, "行の間に 3 本");
    assert_none_forced(&drawing, "行の間に 3 本");
}

// 3 本とも、1 本だけなら近いほうの行の間を通る。3 本では、3 本目が 1 つ下の行の間へ回る
#[test]
fn third_line_takes_the_next_row() {
    let all = [-52.0, -22.0, 22.0];
    for height in all {
        let Rows { plan, ends } = rows(&[height], true);
        let heights = heights_in_the_wall(&plan.route(), &ends);
        assert!(is_in(heights[0], NEAR_ROW), "{height}: {heights:?}");
    }
    let Rows { plan, ends } = rows(&all, true);
    let drawing = plan.route();
    let heights = heights_in_the_wall(&drawing, &ends);
    assert!(is_in(heights[0], NEAR_ROW), "{heights:?}");
    assert!(is_in(heights[1], NEAR_ROW), "{heights:?}");
    assert!((heights[0] - heights[1]).abs() >= 3.0 - 0.01, "{heights:?}");
    assert!(is_in(heights[2], FAR_ROW), "{heights:?}");
    assert_eq!(drawing.routing.stats.tight, 0);
    assert_kept(&drawing, "行の間が 2 つ");
    assert_none_forced(&drawing, "行の間が 2 つ");
}

// ---- 決まった結果 ----

// 枠も向きもないグループは、道筋に関係しない
#[test]
fn random_lines_are_the_same_with_and_without_groups() {
    for_random_plans(0..60, 6, |seed, plan| {
        assert_eq!(plan.try_route(), plan.try_route(), "種 {seed}");
        let mut grouped = plan.clone();
        for name in ["one", "two"] {
            grouped.groups.push(GroupDef {
                id: name.to_string(),
                label: name.to_string(),
                color: Some("#3B7DD8".to_string()),
                boundary: false,
                defined: true,
                icon: None,
                direction: None,
            });
        }
        let ids: Vec<u32> = plan.rects.keys().copied().collect();
        for (index, id) in ids.into_iter().enumerate() {
            let name = if index % 2 == 0 { "one" } else { "two" };
            grouped.groups_of.insert(id, vec![name.to_string()]);
        }
        assert_eq!(
            points_by_line(&plan.route()),
            points_by_line(&grouped.route()),
            "種 {seed}"
        );
    });
}

// ---- 乱数の図 ----

#[test]
fn random_lines_keep_the_rules() {
    let bent = Cell::new(0);
    for_random_plans(0..200, 5, |seed, plan| {
        let drawing = plan.route();
        assert_kept(&drawing, &format!("種 {seed}"));
        let searched = drawing
            .lines
            .iter()
            .filter(|line| !line.is_tree() && !line.forced && !line.back && line.bends() > 2);
        bent.set(bent.get() + searched.count());
        if drawing.routing.stats.tight > 0 {
            return;
        }
        // 詰めても入らなかった所がないなら、別のまとまりの線は 3 より近づかない (端の高さで場所の決まる線分どうしは別)
        for beside in drawing.beside(3.0 - 0.01, 0.1) {
            let is_open = |line: usize| !drawing.lines[line].forced && !drawing.lines[line].back;
            assert!(
                beside.fixed || !beside.lines.into_iter().all(is_open),
                "種 {seed}: {beside:?} {:?}",
                beside.lines.map(|line| &drawing.lines[line])
            );
        }
    });
    assert!(bent.get() > 30, "曲がりが 3 つ以上の線 {bent:?}");
}

// 逆へ戻らずに着ける道があるなら、あきらめない。道があるかは、テストの側で格子を総当たりして調べる
#[test]
fn random_lines_are_not_given_up_when_there_is_a_way() {
    let [open, closed] = [Cell::new(0), Cell::new(0)];
    for_random_plans(0..200, 5, |seed, plan| {
        let drawing = plan.route();
        for line in &drawing.lines {
            if line.is_tree() || line.back {
                continue;
            }
            if drawing.has_path(line) {
                assert!(!line.forced, "種 {seed}: {line:?}");
                open.set(open.get() + 1);
            } else {
                closed.set(closed.get() + 1);
            }
        }
    });
    println!("道のある線 {open:?}、ない線 {closed:?}");
    assert!(open.get() > 300, "道のある線 {open:?}");
}

// ---- 計算の量 ----

// 大きさを 4 倍にしたときに許す時間の比 (2 乗なら 16 倍前後、比例なら 4 倍前後)
const LARGEST_RATIO: f64 = 9.0;

fn timed(plan: &Plan) -> Duration {
    let begun = Instant::now();
    plan.try_route().expect("道筋を引ける");
    begun.elapsed()
}

// 交互に測り、それぞれのいちばん速かった時間の比を見る。混み具合で延びた回があるので、届いたら測り直す
fn assert_not_quadratic(size: usize, make: impl Fn(usize) -> Plan) {
    let [small, large] = [make(size), make(size * 4)];
    let (mut short, mut long) = (Duration::MAX, Duration::MAX);
    let mut ratio = f64::MAX;
    for round in 1..=15 {
        short = short.min(timed(&small));
        long = long.min(timed(&large));
        ratio = long.as_secs_f64() / short.as_secs_f64();
        if round >= 3 && ratio < LARGEST_RATIO {
            break;
        }
    }
    println!("{size}: {short:?}、{}: {long:?}、比 {ratio:.1}", size * 4);
    assert!(
        ratio < LARGEST_RATIO,
        "大きさを 4 倍にすると {ratio:.1} 倍かかる ({short:?} → {long:?})"
    );
}

// 3 つの列。左から右へ、間の列の行をよけながら、少しずつずれた行き先へ行く。relations は count 本
fn many_relations(count: usize) -> Plan {
    let mut plan = Plan::new();
    let row = |index: usize| 31.375 * index as f64;
    let column = |plan: &mut Plan, left: f64, width: f64| -> Vec<u32> {
        (0..count)
            .map(|index| plan.alone(2, (left, row(index), width, 20.0)))
            .collect()
    };
    let sources = column(&mut plan, 0.0, 60.0);
    column(&mut plan, 250.0, 100.0);
    let targets = column(&mut plan, 600.0, 60.0);
    for (index, &source) in sources.iter().enumerate() {
        plan.relate(source, targets[(index + index % 5) % count]);
    }
    plan
}

// 1 つの始点から count 個の行き先へ
fn one_fork(count: usize) -> Plan {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    for index in 0..count {
        let target = plan.alone(2, (200.0, 31.375 * index as f64, 60.0, 20.0));
        plan.relate_as(RelationKind::Fork, source, target);
    }
    plan
}

// 並んで計ると互いの時間を延ばすので、1 つのテストの中で順に計る
#[test]
fn speed_does_not_grow_with_the_square_of_the_lines() {
    assert_not_quadratic(100, many_relations);
    assert_not_quadratic(250, one_fork);
}
