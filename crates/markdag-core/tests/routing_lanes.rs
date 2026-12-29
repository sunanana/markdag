// 並んで走る縦の線の、左右の順と間隔の確かめ (左から右の図)。
// 線どうしは 10、出口からは 12、三角の手前は 24。入らない所だけを、決まった順に詰める。
// ノードの矩形を直に渡す。矩形は (x, y, 幅, 高さ)、線の出る高さは箱の下の端、矢印の入る高さは箱の上から 10
use std::collections::HashSet;

mod common;
use common::routing::{
    Dice, Drawing, Plan, assert_near, assert_points, for_random_plans, points_by_line,
    random_family,
};
use markdag_core::layout::routing::{LaneSpan, lane_positions};

type Place = (f64, f64, f64, f64);

fn assert_kept(drawing: &Drawing, what: &str) {
    let broken = drawing.broken_rules();
    assert!(broken.is_empty(), "{what}:\n{}", broken.join("\n"));
    let forced: Vec<_> = drawing.lines.iter().filter(|line| line.forced).collect();
    assert!(forced.is_empty(), "{what}: {forced:?}");
}

// 始点と行き先の組を足して、relations を書いた順に引く
fn add_pairs(plan: &mut Plan, pairs: &[(Place, Place)]) -> Vec<(u32, u32)> {
    let mut ends = Vec::new();
    for &(source, target) in pairs {
        ends.push((plan.alone(2, source), plan.alone(2, target)));
    }
    for &(source, target) in &ends {
        plan.relate(source, target);
    }
    ends
}

// 線ごとの、ただ 1 本の縦の線分の x
fn turns(drawing: &Drawing, ends: &[(u32, u32)]) -> Vec<f64> {
    let each = ends.iter().map(|&(source, target)| {
        let at = drawing.line(source, target).upright_at();
        assert_eq!(at.len(), 1, "{source} → {target} の曲がりは 2 回: {at:?}");
        at[0]
    });
    each.collect()
}

#[track_caller]
fn assert_turns(actual: &[f64], expected: &[f64]) {
    assert_eq!(actual.len(), expected.len());
    let mut pairs = actual.iter().zip(expected);
    assert!(
        pairs.all(|(actual, expected)| (actual - expected).abs() <= 0.01),
        "期待 {expected:?}、結果 {actual:?}"
    );
}

// 縦に 40 ずつずれた count 本。始点は x = 0〜60、行き先は左の端が left で、始点より 100 下から始まる
fn stairs(count: usize, left: f64, top: f64) -> Vec<(Place, Place)> {
    (0..count)
        .map(|index| {
            let down = top + 40.0 * index as f64;
            ((0.0, down, 60.0, 20.0), (left, down + 100.0, 40.0, 20.0))
        })
        .collect()
}

// ---- 決まった数 ----

// 動ける幅は 72 から 176。下から出る線が左なら交わらない (右だと 2 か所で交わる)。
// 左の線は 72〜166、右の線は 82〜176 の真ん中
#[test]
fn two_lines_stand_10_apart_without_crossing() {
    let mut plan = Plan::new();
    let ends = add_pairs(&mut plan, &stairs(2, 200.0, 0.0));
    let drawing = plan.route();
    let [first, second] = [ends[0], ends[1]];
    assert_points(
        drawing.line(first.0, first.1),
        &[[60.0, 20.0], [129.0, 20.0], [129.0, 110.0], [200.0, 110.0]],
    );
    assert_points(
        drawing.line(second.0, second.1),
        &[[60.0, 60.0], [119.0, 60.0], [119.0, 150.0], [200.0, 150.0]],
    );
    assert_eq!(drawing.crossings(), 0);
    assert_kept(&drawing, "2 本");
}

// relations を書く順を替えても、左右は交差で決まる
#[test]
fn the_order_written_does_not_make_lines_cross() {
    let mut plan = Plan::new();
    let mut pairs = stairs(2, 200.0, 0.0);
    pairs.reverse();
    let ends = add_pairs(&mut plan, &pairs);
    let drawing = plan.route();
    assert_turns(&turns(&drawing, &ends), &[119.0, 129.0]);
    assert_eq!(drawing.crossings(), 0);
}

// 上へ行く線では、上から出る線が左
#[test]
fn lines_going_up_keep_the_order_the_other_way() {
    let mut plan = Plan::new();
    let pairs = [
        ((0.0, 100.0, 60.0, 20.0), (200.0, 0.0, 40.0, 20.0)),
        ((0.0, 140.0, 60.0, 20.0), (200.0, 40.0, 40.0, 20.0)),
    ];
    let ends = add_pairs(&mut plan, &pairs);
    let drawing = plan.route();
    assert_turns(&turns(&drawing, &ends), &[119.0, 129.0]);
    assert_eq!(drawing.crossings(), 0);
}

// 幅が 150 を超えるすき間では、探した所 (72〜376 の真ん中の 224) から右へ 10 ずつ
#[test]
fn lines_in_a_wide_gap_stay_where_they_were_found() {
    for (count, expected) in [(2, vec![234.0, 224.0]), (3, vec![244.0, 234.0, 224.0])] {
        let mut plan = Plan::new();
        let ends = add_pairs(&mut plan, &stairs(count, 400.0, 0.0));
        let drawing = plan.route();
        assert_turns(&turns(&drawing, &ends), &expected);
        assert_eq!(drawing.crossings(), 0);
        assert_kept(&drawing, "広いすき間");
    }
}

// 1,000 下の同じ形のすき間を狭くしても、上の 2 本は動かない。狭いほうは 72〜86 の中で、72〜76 と 82〜86 の真ん中
#[test]
fn a_narrow_gap_does_not_move_lines_far_from_it() {
    let mut plan = Plan::new();
    let ends = add_pairs(&mut plan, &stairs(2, 200.0, 0.0));
    let narrow = add_pairs(&mut plan, &stairs(2, 110.0, 1000.0));
    let drawing = plan.route();
    assert_turns(&turns(&drawing, &ends), &[129.0, 119.0]);
    assert_turns(&turns(&drawing, &narrow), &[84.0, 74.0]);
    assert_kept(&drawing, "離れた狭いすき間");
}

// 始点の右 60、行き先の左 120 の間に、縦の範囲が全部重なる 5 本。10 ずつでは入らないので、
// 出口から 10 (70) と三角の手前 13 (107) まで広げてから、その 37 を 4 つに等しく分ける
#[test]
fn lines_that_do_not_fit_are_spaced_evenly() {
    let pairs: Vec<(Place, Place)> = (0..5)
        .map(|index| {
            let down = 40.0 * f64::from(index);
            ((0.0, down, 60.0, 20.0), (120.0, 300.0 + down, 40.0, 20.0))
        })
        .collect();
    let mut plan = Plan::new();
    let ends = add_pairs(&mut plan, &pairs);
    let drawing = plan.route();
    assert_near((107.0 - 70.0) / 4.0, 9.25, "期待の計算");
    assert_turns(&turns(&drawing, &ends), &[107.0, 97.75, 88.5, 79.25, 70.0]);
    assert_eq!(drawing.crossings(), 0);
    assert_kept(&drawing, "入らない 5 本");
}

// 入る幅がちょうどなら、詰めない: 4 本は 70、80、90、100 (三角の手前 13 の限りは 101)
#[test]
fn lines_that_just_fit_after_the_shorter_runs_keep_10() {
    let mut plan = Plan::new();
    let ends = add_pairs(&mut plan, &stairs(4, 114.0, 0.0));
    let drawing = plan.route();
    let mut at = turns(&drawing, &ends);
    at.reverse();
    assert!(
        at.windows(2).all(|pair| pair[1] - pair[0] >= 10.0 - 0.01),
        "{at:?}"
    );
    assert!(at[0] >= 70.0 - 0.01 && at[3] <= 101.0 + 0.01, "{at:?}");
    assert_kept(&drawing, "ちょうど入る 4 本");
}

// ---- 向かい合う角 ----

// 1 本目の行き先の高さと、2 本目の出口の高さが同じ 60。2 本目が左なら、同じ高さの横の線が、
// 左の線の角で終わり、右の線の角から始まる。10 では 1 本に見えるので 20 空ける
fn facing_corners() -> [(Place, Place); 2] {
    [
        ((0.0, 0.0, 60.0, 20.0), (200.0, 50.0, 40.0, 20.0)),
        ((0.0, 40.0, 60.0, 20.0), (200.0, 140.0, 40.0, 20.0)),
    ]
}

#[test]
fn facing_corners_stand_20_apart() {
    let [upper, lower] = facing_corners();
    let mut plan = Plan::new();
    let ends = add_pairs(&mut plan, &[lower, upper]);
    let drawing = plan.route();
    // 左は 72〜156、右は 92〜176 の真ん中
    assert_turns(&turns(&drawing, &ends), &[114.0, 134.0]);
}

// 左右が逆だと、別のまとまりの横の線が同じ高さで重なる。書いた順によらず起きない
#[test]
fn lines_of_two_bundles_never_lie_on_each_other() {
    let [upper, lower] = facing_corners();
    for pairs in [[upper, lower], [lower, upper]] {
        let mut plan = Plan::new();
        add_pairs(&mut plan, &pairs);
        let drawing = plan.route();
        let beside = drawing.beside(1.0, 1.0);
        assert!(beside.is_empty(), "{beside:?} {:?}", drawing.lines);
    }
}

// ---- ツリーの分かれ目と、矢印の線 ----

// 親 P (右の端 60) の子 4 つ (左の端 112) と、P の下の兄弟 3 つ (右の端 60)。
// 兄弟から子への矢印は、分かれ目の左を通るほうが交差が少ない
struct Family {
    plan: Plan,
    parent: u32,
    children: Vec<u32>,
    aunts: Vec<u32>,
}

fn family() -> Family {
    let mut plan = Plan::new();
    let parent = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let children = (0..4)
        .map(|index| plan.child(parent, (112.0, 26.375 * f64::from(index), 50.0, 20.0)))
        .collect();
    let aunts = (0..3)
        .map(|index| plan.alone(2, (0.0, 200.0 + 40.0 * f64::from(index), 60.0, 20.0)))
        .collect();
    Family {
        plan,
        parent,
        children,
        aunts,
    }
}

// 矢印 0 本から 3 本まで。1 本は 72〜88 の真ん中、2 本は 72〜78 と 82〜88 の真ん中。
// 3 本は 10 ずつでは入らないので、出口から 10 まで縮める (70、80、90)。分かれ目は、どれも子の 12 手前の 100
#[test]
fn arrows_beside_the_fork_leave_it_12_before_the_children() {
    let expected: [&[f64]; 4] = [&[], &[80.0], &[75.0, 85.0], &[70.0, 80.0, 90.0]];
    for (count, expected) in expected.into_iter().enumerate() {
        let Family {
            mut plan,
            parent,
            children,
            aunts,
        } = family();
        let ends: Vec<(u32, u32)> = (0..count).map(|at| (aunts[at], children[at])).collect();
        for &(source, target) in &ends {
            plan.relate(source, target);
        }
        let drawing = plan.route();
        assert_turns(&turns(&drawing, &ends), expected);
        for &child in &children[1..] {
            let fork = drawing.line(parent, child).upright_at();
            assert_turns(&fork, &[100.0]);
        }
        // 子の 1 つ目は、親の出口と同じ高さ
        assert_eq!(drawing.line(parent, children[0]).bends(), 0);
        assert_kept(&drawing, &format!("矢印 {count} 本"));
    }
}

// 矢印が分かれ目の右を通るほうが交差が少ない形。矢印は 24 手前の 88 まで、分かれ目はその 10 左の 78 へ、親の側に寄る
#[test]
fn fork_moves_toward_the_parent_to_keep_10_from_an_arrow() {
    let mut plan = Plan::new();
    let parent = plan.alone(2, (0.0, -120.0, 60.0, 20.0));
    let child = plan.child(parent, (112.0, 0.0, 50.0, 20.0));
    let aunt = plan.alone(2, (0.0, -220.0, 60.0, 20.0));
    plan.relate(aunt, child);
    let drawing = plan.route();
    assert_turns(&drawing.line(parent, child).upright_at(), &[78.0]);
    assert_turns(&drawing.line(aunt, child).upright_at(), &[88.0]);
    assert_eq!(drawing.crossings(), 0);
    assert_kept(&drawing, "分かれ目が寄る");
}

// ---- 同じ始点の線 ----

#[test]
fn lines_from_one_source_share_the_road_until_they_part() {
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 100.0, 60.0, 20.0));
    let targets = [0.0, 160.0, 250.0].map(|top| plan.alone(2, (200.0, top, 40.0, 20.0)));
    for target in targets {
        plan.relate(source, target);
    }
    let drawing = plan.route();
    for (target, entry) in targets.into_iter().zip([10.0, 170.0, 260.0]) {
        assert_points(
            drawing.line(source, target),
            &[
                [60.0, 120.0],
                [124.0, 120.0],
                [124.0, entry],
                [200.0, entry],
            ],
        );
        assert_eq!(
            drawing.line(source, target).bundle,
            drawing.line(source, targets[0]).bundle
        );
    }
    let early = drawing.early_branches();
    assert!(early.is_empty(), "{early:?}");
    assert_kept(&drawing, "同じ始点から 3 本");
}

// ---- 位置の式だけ ----

// 動ける幅 [low, high] と、望む x、真ん中へ寄せる線か
type Lane = ([f64; 2], f64, bool);

fn positions(lanes: &[Lane], apart: &[(usize, usize, f64)]) -> Option<Vec<f64>> {
    let lanes: Vec<LaneSpan> = lanes
        .iter()
        .map(|&([low, high], wanted, centered)| LaneSpan {
            low,
            high,
            wanted,
            centered,
        })
        .collect();
    lane_positions(&lanes, apart)
}

// 150 をまたぐ組: 左は幅 140 の真ん中へ、右は幅 400 なので望む所に残ろうとするが、左から 10 空く
#[test]
fn positions_keep_10_between_a_centered_lane_and_a_free_one() {
    let lanes = [([0.0, 140.0], 70.0, true), ([0.0, 400.0], 20.0, true)];
    let at = positions(&lanes, &[(0, 1, 10.0)]).expect("入る");
    assert_turns(&at, &[70.0, 80.0]);
}

#[test]
fn positions_center_only_gaps_up_to_150() {
    let lanes = [
        ([0.0, 150.0], 20.0, true),
        ([0.0, 151.0], 20.0, true),
        ([0.0, 151.0], 400.0, true),
    ];
    let at = positions(&lanes, &[]).expect("入る");
    assert_turns(&at, &[75.0, 20.0, 151.0]);
}

// 決まった所のある線 (分かれ目) は、幅が狭くても真ん中へは寄らない
#[test]
fn positions_keep_the_place_of_a_fork() {
    let lanes = [([72.0, 88.0], 80.0, true), ([72.0, 100.0], 100.0, false)];
    let at = positions(&lanes, &[(0, 1, 10.0)]).expect("入る");
    assert_turns(&at, &[80.0, 100.0]);
}

#[test]
fn positions_are_none_when_the_lanes_do_not_fit() {
    let lanes = [([0.0, 5.0], 0.0, true), ([0.0, 5.0], 0.0, true)];
    assert!(positions(&lanes, &[(0, 1, 10.0)]).is_none());
    assert!(positions(&lanes, &[(0, 1, 5.0)]).is_some());
}

// ---- 乱数の図 ----

// 左の列の始点から右の列の行き先へ、並びを混ぜた 2〜4 本。すき間は、10 ずつ並べて入る幅から広い幅まで。
// どの出口と入口の高さも 10.5 より離す (同じ高さの線の扱いは、上の例で見る)
fn two_columns(dice: &mut Dice) -> (Plan, Vec<(u32, u32)>, f64) {
    loop {
        let count = 2 + dice.below(3);
        let left = 60.0 + 36.0 + 10.0 * (count - 1) as f64 + dice.between(0.0, 180.0);
        let mut column = |mut top: f64| -> Vec<f64> {
            (0..count)
                .map(|_| {
                    let own = top;
                    top += 20.0 + dice.between(6.75, 60.0);
                    own
                })
                .collect()
        };
        let sources = column(0.0);
        let mut targets = column(0.0);
        let shift = dice.between(-200.0, 200.0);
        for top in &mut targets {
            *top += shift;
        }
        dice.shuffle(&mut targets);
        let mut heights = sources.iter().flat_map(|source| {
            targets
                .iter()
                .map(move |target| (source + 20.0, target + 10.0))
        });
        if heights.any(|(exit, entry)| (exit - entry).abs() < 13.0) {
            continue;
        }
        let pairs: Vec<(Place, Place)> = sources
            .iter()
            .zip(&targets)
            .map(|(&source, &target)| ((0.0, source, 60.0, 20.0), (left, target, 40.0, 20.0)))
            .collect();
        let mut plan = Plan::new();
        let ends = add_pairs(&mut plan, &pairs);
        return (plan, ends, left);
    }
}

// 始点の並びと行き先の並びが逆の組は 1 回だけ交わり、ほかの組は交わらない
#[test]
fn random_columns_have_the_fewest_crossings_and_keep_10() {
    let mut dice = Dice::new(1);
    let mut crossed = 0;
    for round in 0..300 {
        let (plan, ends, left) = two_columns(&mut dice);
        let drawing = plan.route();
        let what = format!("{round} 回目");
        assert_kept(&drawing, &what);
        let at = turns(&drawing, &ends);
        let ranges: Vec<[f64; 2]> = ends
            .iter()
            .map(|&(source, target)| {
                let line = drawing.line(source, target);
                let [exit, entry] = [drawing.exit_of(line)[1], drawing.entry_of(line)[1]];
                [exit.min(entry), exit.max(entry)]
            })
            .collect();
        let [low, high] = [72.0, left - 24.0];
        let mut least = 0;
        for one in 0..ends.len() {
            assert!(
                at[one] >= low - 0.01 && at[one] <= high + 0.01,
                "{what}: {at:?} は {low} から {high} の中"
            );
            let meets = |other: usize| {
                ranges[one][0] < ranges[other][1] + 10.0 && ranges[other][0] < ranges[one][1] + 10.0
            };
            for other in 0..ends.len() {
                let entries = [one, other].map(|index| {
                    let (source, target) = ends[index];
                    drawing.entry_of(drawing.line(source, target))[1]
                });
                least += usize::from(one < other && entries[0] > entries[1]);
                assert!(
                    one == other || !meets(other) || (at[one] - at[other]).abs() >= 10.0 - 0.01,
                    "{what}: {at:?} が 10 より近い"
                );
            }
            // 隣に並ぶ線がなければ、150 までのすき間の真ん中
            let is_alone = (0..ends.len()).all(|other| other == one || !meets(other));
            if is_alone && high - low <= 150.0 {
                assert_near(at[one], (low + high) / 2.0, &what);
            }
        }
        assert_eq!(drawing.crossings(), least, "{what}: {:?}", drawing.lines);
        crossed += least;
    }
    assert!(crossed > 100, "交わる組のある図 {crossed}");
}

// ツリーと relations の混ざった図でも、線を並べたあとで決まりを破らない
#[test]
fn random_lines_keep_the_rules_after_they_are_placed() {
    for_random_plans(0..200, 4, |seed, plan| {
        let drawing = plan.route();
        let broken = drawing.broken_rules();
        assert!(broken.is_empty(), "種 {seed}:\n{}", broken.join("\n"));
        if drawing.routing.stats.tight > 0 {
            return;
        }
        // 詰めても入らなかった所がないなら、縦の線どうしは 3 より近づかない
        for beside in drawing.beside(3.0 - 0.01, 0.1) {
            let is_open = |line: usize| !drawing.lines[line].forced && !drawing.lines[line].back;
            assert!(
                beside.rows || !beside.lines.into_iter().all(is_open),
                "種 {seed}: {beside:?} {:?}",
                beside.lines.map(|line| &drawing.lines[line])
            );
        }
    });
}

fn open_lines(mut drawing: Drawing) -> Drawing {
    drawing.lines.retain(|line| !(line.forced && line.back));
    drawing
}

// 離れた所に別の図を足しても、元の線は 1 本も動かない。
// ふさがれて逆へ戻った線だけは、曲がれる所の候補が増えると、少し違う道を選ぶことがある
#[test]
fn random_lines_do_not_move_when_another_drawing_is_added_far_away() {
    for seed in 0..60 {
        let mut dice = Dice::new(seed);
        let mut plan = Plan::new();
        let own: HashSet<u32> = random_family(&mut plan, &mut dice, 0.0, 4)
            .into_iter()
            .collect();
        let alone = points_by_line(&open_lines(plan.route()));
        random_family(&mut plan, &mut dice, 5000.0, 6);
        let mut both = points_by_line(&open_lines(plan.route()));
        both.retain(|(_, source, _), _| own.contains(source));
        assert_eq!(alone, both, "種 {seed}");
    }
}
