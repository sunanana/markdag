// 合流の線の確かめ: 1 本に集める線、集約点の丸、枠の中で行き先の高さへ寄せる線。
// 矩形は (x, y, 幅, 高さ)、期待は線の決まりから計算して書く
use std::collections::BTreeSet;

use markdag_core::layout::routing::{RoutedJoin, RoutedLine, Routing};
use markdag_core::types::{Direction, GroupDef, LayoutInputRelation, Rect, RelationKind};

mod common;
use common::figure::{Figure, bottom, right};
use common::routing::{Dice, Drawing, Plan, TOL, assert_near, rect};

const LR: Direction = Direction::Lr;
const TB: Direction = Direction::Tb;

type Place = (f64, f64, f64, f64);

// 元の項目の全部から、1 つの行き先への合流
fn join(plan: &mut Plan, sources: &[u32], target: u32) {
    let origin = format!("{sources:?} --> {target}");
    for &source in sources {
        plan.input.relations.push(LayoutInputRelation {
            source,
            target,
            kind: RelationKind::Join,
            origin: origin.clone(),
        });
    }
}

fn enclose(plan: &mut Plan, direction: Direction, members: &[u32], outline: Place) {
    plan.groups.push(GroupDef {
        id: "a".to_string(),
        label: "a".to_string(),
        color: None,
        boundary: true,
        defined: true,
        icon: None,
        direction: Some(direction),
    });
    for &member in members {
        plan.groups_of.insert(member, vec!["a".to_string()]);
    }
    plan.outlines = vec![Some(rect(outline))];
}

struct Drawn {
    routing: Routing,
    ends: Vec<(u32, u32)>,
    outline: Option<Rect>,
}

impl Drawn {
    fn of(plan: &Plan) -> Drawn {
        let routing = plan.try_route().expect("道筋を引ける");
        let edges = plan.edges();
        let lines = routing.lines.iter();
        let ends = lines.map(|line| {
            let edge = &edges[line.edge.expect("図の線")];
            (edge.source, edge.target)
        });
        Drawn {
            ends: ends.collect(),
            outline: plan.outlines.first().copied().flatten(),
            routing,
        }
    }

    fn line(&self, source: u32, target: u32) -> &RoutedLine {
        let place = self.ends.iter().position(|ends| *ends == (source, target));
        &self.routing.lines[place.expect("描いた線")]
    }

    // 点の列と、丸の場所
    #[track_caller]
    fn assert_road(&self, source: u32, target: u32, expected: &[[f64; 2]], join: [f64; 2]) {
        let line = self.line(source, target);
        let near =
            |a: &[f64; 2], b: &[f64; 2]| (a[0] - b[0]).abs() <= TOL && (a[1] - b[1]).abs() <= TOL;
        let same = line.points.len() == expected.len()
            && line.points.iter().zip(expected).all(|(a, b)| near(a, b));
        assert!(
            same,
            "{source} → {target}\n  期待 {expected:?}\n  結果 {:?}",
            line.points
        );
        assert!(!line.forced && !line.back, "{line:?}");
        let at = line.join_at.map(|at| line.points[at]);
        assert!(at.is_some_and(|at| near(&at, &join)), "{at:?} と {join:?}");
        let point = self.join_of(source, target).point;
        assert!(near(&point, &join), "{point:?} と {join:?}");
    }

    fn join_of(&self, source: u32, target: u32) -> &RoutedJoin {
        let place = self.ends.iter().position(|ends| *ends == (source, target));
        let place = place.expect("描いた線");
        let mut joins = self.routing.joins.iter();
        let join = joins.find(|join| join.lines_in.contains(&place));
        join.expect("線が集まる丸")
    }

    // 枠の辺を横切る所。重なる線は 1 つに数える
    fn sides_crossed(&self, lines: &[&RoutedLine]) -> BTreeSet<(i64, i64)> {
        let outline = self.outline.expect("枠");
        let [left, right] = [outline.x, outline.x + outline.width];
        let [top, bottom] = [outline.y, outline.y + outline.height];
        let mut found = BTreeSet::new();
        let mut put = |x: f64, y: f64| {
            found.insert(((x * 8.0).round() as i64, (y * 8.0).round() as i64));
        };
        for pair in lines.iter().flat_map(|line| line.points.windows(2)) {
            let [[x1, y1], [x2, y2]] = [pair[0], pair[1]];
            let between = |at: f64, a: f64, b: f64| a.min(b) < at && at < a.max(b);
            if y1 == y2 && top < y1 && y1 < bottom {
                for side in [left, right] {
                    if between(side, x1, x2) {
                        put(side, y1);
                    }
                }
            } else if x1 == x2 && left < x1 && x1 < right {
                for side in [top, bottom] {
                    if between(side, y1, y2) {
                        put(x1, side);
                    }
                }
            }
        }
        found
    }
}

// 別の丸へ集まる線どうしが交わる所。[枠の中, 枠の外]
fn crossings(a: &[&RoutedLine], b: &[&RoutedLine], outline: &Rect) -> [usize; 2] {
    let parts = |lines: &[&RoutedLine]| -> Vec<[[f64; 2]; 2]> {
        let pairs = lines.iter().flat_map(|line| line.points.windows(2));
        pairs.map(|pair| [pair[0], pair[1]]).collect()
    };
    let mut found: [BTreeSet<(i64, i64)>; 2] = [BTreeSet::new(), BTreeSet::new()];
    let between = |at: f64, a: f64, b: f64| a.min(b) + 0.05 < at && at < a.max(b) - 0.05;
    let (a, b) = (parts(a), parts(b));
    for [first, second] in [[&a, &b], [&b, &a]] {
        for level in first.iter().filter(|part| part[0][1] == part[1][1]) {
            for upright in second.iter().filter(|part| part[0][0] == part[1][0]) {
                let (x, y) = (upright[0][0], level[0][1]);
                if between(x, level[0][0], level[1][0]) && between(y, upright[0][1], upright[1][1])
                {
                    let inside = between(x, outline.x, outline.x + outline.width)
                        && between(y, outline.y, outline.y + outline.height);
                    let key = ((x * 8.0) as i64, (y * 8.0) as i64);
                    found[usize::from(!inside)].insert(key);
                }
            }
        }
    }
    found.map(|places| places.len())
}

// ---- 枠の中で寄せる ----

// 左から右の図の、上から下の枠。中身は 3 つで、中央が 177、232、287、下の端が 80、右の端が 312。
// 枠は (144, 20) から、右の端 right、下の端 120
fn down_in_across(right: f64) -> (Plan, [u32; 3]) {
    let mut plan = Plan::new();
    let parent = plan.alone(2, (0.0, 60.0, 60.0, 20.0));
    let sources = [152.0, 207.0, 262.0].map(|x| plan.child(parent, (x, 60.0, 50.0, 20.0)));
    enclose(&mut plan, TB, &sources, (144.0, 20.0, right - 144.0, 100.0));
    (plan, sources)
}

#[test]
fn join_gathers_below_the_items_and_turns_inside_the_frame() {
    let (mut plan, sources) = down_in_across(342.0);
    let target = plan.alone(2, (400.0, 60.0, 40.0, 20.0));
    join(&mut plan, &sources, target);
    let drawn = Drawn::of(&plan);
    // 中身の 20 下に集め、中身の 10 右で行き先の高さ 70 へ上がる
    let hub = [287.0, 100.0];
    let rest = [hub, [322.0, 100.0], [322.0, 70.0], [400.0, 70.0]];
    for (source, middle) in sources.into_iter().zip([177.0, 232.0]) {
        let mut points = vec![[middle, 80.0], [middle, 100.0]];
        points.extend(rest);
        drawn.assert_road(source, target, &points, hub);
    }
    let mut points = vec![[287.0, 80.0]];
    points.extend(rest);
    drawn.assert_road(sources[2], target, &points, hub);
    let lines = sources.map(|source| drawn.line(source, target));
    assert_eq!(drawn.sides_crossed(&lines).len(), 1);
}

#[test]
fn join_turns_outside_when_the_target_is_beyond_the_frame() {
    let (mut plan, sources) = down_in_across(342.0);
    // 題の高さ 150 は、枠の下の端 120 より下
    let target = plan.alone(2, (440.0, 140.0, 40.0, 20.0));
    join(&mut plan, &sources, target);
    let drawn = Drawn::of(&plan);
    let line = drawn.line(sources[2], target);
    let [_, hub, turn, _, end] = line.points.as_slice() else {
        panic!("枠を出てから 1 回だけ高さを変える: {:?}", line.points);
    };
    assert_eq!((*hub, *end), ([287.0, 100.0], [440.0, 150.0]));
    // 枠の辺から 14 以上離れ、三角の手前に 13 残す
    assert!(356.0 <= turn[0] && turn[0] <= 427.0, "{:?}", line.points);
}

#[test]
fn different_joins_stand_10_apart_and_do_not_cross_outside() {
    let (mut plan, [first, second, third]) = down_in_across(352.0);
    let upper = plan.alone(2, (420.0, 30.0, 40.0, 20.0));
    let lower = plan.alone(2, (420.0, 60.0, 40.0, 20.0));
    join(&mut plan, &[first, second], upper);
    join(&mut plan, &[second, third], lower);
    let drawn = Drawn::of(&plan);
    // 集める線から遠い行き先 (高さ 40) のほうが内側
    let far = [232.0, 90.0];
    let points = [
        [177.0, 80.0],
        [177.0, 90.0],
        far,
        [322.0, 90.0],
        [322.0, 40.0],
        [420.0, 40.0],
    ];
    drawn.assert_road(first, upper, &points, far);
    let near = [287.0, 100.0];
    let points = [
        [232.0, 80.0],
        [232.0, 100.0],
        near,
        [332.0, 100.0],
        [332.0, 70.0],
        [420.0, 70.0],
    ];
    drawn.assert_road(second, lower, &points, near);
    let a = [first, second].map(|source| drawn.line(source, upper));
    let b = [second, third].map(|source| drawn.line(source, lower));
    let outline = drawn.outline.expect("枠");
    // 同じ項目を共有しているので、中では 1 か所だけ交わる
    assert_eq!(crossings(&a, &b, &outline), [1, 0]);
}

#[test]
fn join_that_turns_outside_is_the_outer_one() {
    let (mut plan, [first, second, third]) = down_in_across(352.0);
    // 題の高さ 0 は、枠の上の端 20 より上
    let upper = plan.alone(2, (440.0, -10.0, 40.0, 20.0));
    let lower = plan.alone(2, (440.0, 60.0, 40.0, 20.0));
    join(&mut plan, &[first, second], upper);
    join(&mut plan, &[second, third], lower);
    let drawn = Drawn::of(&plan);
    assert_eq!(drawn.join_of(third, lower).point, [287.0, 90.0]);
    assert_eq!(drawn.join_of(first, upper).point, [232.0, 100.0]);
    let points = &drawn.line(third, lower).points;
    assert!(points.contains(&[322.0, 90.0]), "{points:?}");
    let points = &drawn.line(first, upper).points;
    assert!(points.contains(&[372.0, 100.0]), "{points:?}");
}

#[test]
fn joins_of_the_same_items_share_one_circle() {
    let (mut plan, sources) = down_in_across(342.0);
    let targets = [30.0, 50.0, 70.0].map(|top| plan.alone(2, (420.0, top, 40.0, 20.0)));
    for target in targets {
        join(&mut plan, &sources, target);
    }
    let drawn = Drawn::of(&plan);
    let [hub] = drawn.routing.joins.as_slice() else {
        panic!("丸は 1 つ: {:?}", drawn.routing.joins);
    };
    assert_eq!(hub.point, [287.0, 100.0]);
    assert_eq!(hub.aggregates.len(), 3);
    assert_eq!(hub.lines_in.len(), 9);
    assert_eq!(hub.lines_out.len(), 3);
    let mut lines = Vec::new();
    for target in targets {
        lines.extend(sources.map(|source| drawn.line(source, target)));
    }
    // 行き先ごとに 1 回、枠の右の辺を横切る
    let expected = [40.0, 60.0, 80.0].map(|y: f64| ((342.0 * 8.0) as i64, (y * 8.0) as i64));
    assert_eq!(drawn.sides_crossed(&lines), BTreeSet::from(expected));
}

#[test]
fn join_of_a_frame_going_across_leaves_from_its_bottom() {
    let mut plan = Plan::new();
    plan.direction = Some(TB);
    let parent = plan.alone(2, (100.0, 0.0, 60.0, 20.0));
    let sources = [82.0, 109.0].map(|top| plan.child(parent, (112.0, top, 60.0, 20.0)));
    enclose(&mut plan, LR, &sources, (80.0, 74.0, 132.0, 85.0));
    let target = plan.alone(2, (120.0, 220.0, 60.0, 20.0));
    join(&mut plan, &sources, target);
    let drawn = Drawn::of(&plan);
    // 中身の 20 右に集め、中身の 10 下で行き先の真上 150 へ寄せる
    let hub = [192.0, 129.0];
    let rest = [hub, [192.0, 139.0], [150.0, 139.0], [150.0, 216.0]];
    let mut points = vec![[172.0, 102.0], [192.0, 102.0]];
    points.extend(rest);
    drawn.assert_road(sources[0], target, &points, hub);
    let mut points = vec![[172.0, 129.0]];
    points.extend(rest);
    drawn.assert_road(sources[1], target, &points, hub);
}

// ---- 枠のない合流 ----

#[test]
fn join_without_a_frame_stands_40_before_the_target() {
    let mut plan = Plan::new();
    let sources = [0.0, 60.0].map(|top| plan.alone(2, (0.0, top, 60.0, 20.0)));
    let target = plan.alone(2, (200.0, 30.0, 40.0, 20.0));
    join(&mut plan, &sources, target);
    let drawn = Drawn::of(&plan);
    let hub = [160.0, 40.0];
    for (source, height) in sources.into_iter().zip([20.0, 80.0]) {
        let points = [[60.0, height], [160.0, height], hub, [200.0, 40.0]];
        drawn.assert_road(source, target, &points, hub);
    }
}

#[test]
fn join_goes_straight_on_from_an_item_at_almost_the_same_height() {
    // 題の高さと、上の項目の出口 20 との差は 4 と 6。6 からは、集める線の上で折れたまま
    for (top, entry) in [(14.0, 20.0), (16.0, 26.0)] {
        let mut plan = Plan::new();
        let sources = [0.0, 60.0].map(|top| plan.alone(2, (0.0, top, 60.0, 20.0)));
        let target = plan.alone(2, (200.0, top, 40.0, 20.0));
        join(&mut plan, &sources, target);
        let drawn = Drawn::of(&plan);
        let hub = [160.0, entry];
        let end = [200.0, entry];
        let mut straight = vec![[60.0, 20.0], [160.0, 20.0], hub, end];
        straight.dedup();
        drawn.assert_road(sources[0], target, &straight, hub);
        let bent = [[60.0, 80.0], [160.0, 80.0], hub, end];
        drawn.assert_road(sources[1], target, &bent, hub);
    }
}

#[test]
fn join_keeps_its_step_when_another_arrow_enters_the_target() {
    // 上の項目の高さで入れると、ほかの矢印が、上の項目の線の上に重なる
    let mut plan = Plan::new();
    let sources = [0.0, 60.0].map(|top| plan.alone(2, (0.0, top, 60.0, 20.0)));
    let other = plan.alone(2, (0.0, -80.0, 60.0, 20.0));
    let target = plan.alone(2, (200.0, 14.0, 40.0, 20.0));
    join(&mut plan, &sources, target);
    plan.relate(other, target);
    let drawn = Drawn::of(&plan);
    for source in sources.into_iter().chain([other]) {
        let end = drawn.line(source, target).points.last().copied();
        assert_near(end.expect("線の終わり")[1], 24.0, "題の高さ");
    }
}

#[test]
fn join_without_a_frame_going_down_stands_20_above_the_target() {
    let mut plan = Plan::new();
    plan.direction = Some(TB);
    let sources = [0.0, 100.0].map(|x| plan.alone(2, (x, 0.0, 60.0, 20.0)));
    let target = plan.alone(2, (50.0, 100.0, 60.0, 20.0));
    join(&mut plan, &sources, target);
    let drawn = Drawn::of(&plan);
    let hub = [80.0, 80.0];
    for (source, middle) in sources.into_iter().zip([30.0, 130.0]) {
        let points = [[middle, 20.0], [middle, 80.0], hub, [80.0, 96.0]];
        drawn.assert_road(source, target, &points, hub);
    }
}

#[test]
fn join_moves_toward_the_target_past_a_node_between_the_items() {
    let mut plan = Plan::new();
    let first = plan.alone(2, (200.0, 0.0, 64.0, 20.0));
    // 右の端 472 まであるノードが、2 つの元の項目の間にいる
    plan.alone(2, (200.0, 26.375, 272.0, 20.0));
    let second = plan.alone(2, (200.0, 52.75, 80.0, 20.0));
    let target = plan.alone(2, (510.0, 26.0, 40.0, 20.0));
    join(&mut plan, &[first, second], target);
    let drawn = Drawn::of(&plan);
    let hub = [477.0, 36.0];
    let points = [[264.0, 20.0], [477.0, 20.0], hub, [510.0, 36.0]];
    drawn.assert_road(first, target, &points, hub);
}

#[test]
fn two_joins_without_frames_stand_10_apart() {
    let mut plan = Plan::new();
    let sources = [0.0, 40.0, 80.0, 120.0].map(|top| plan.alone(2, (0.0, top, 60.0, 20.0)));
    let upper = plan.alone(2, (200.0, 30.0, 40.0, 20.0));
    let lower = plan.alone(2, (200.0, 90.0, 40.0, 20.0));
    join(&mut plan, &[sources[0], sources[2]], upper);
    join(&mut plan, &[sources[1], sources[3]], lower);
    let drawn = Drawn::of(&plan);
    let places = drawn.routing.joins.iter().map(|join| join.point[0]);
    let mut places: Vec<f64> = places.collect();
    places.sort_by(f64::total_cmp);
    assert_eq!(places, [160.0, 170.0]);
}

// ---- 集約点の丸の場所 ----

// 縦に積んだ見出しの右を一緒に下りる線は、下の見出しの出口の高さで、もう 1 本になっている。
// 枝を閉じて見出しの幅が変わっても、丸はそこにある
#[test]
fn circle_stands_where_the_lines_beside_a_stack_meet() {
    let settings = "    direction: LR
    relations:
        chain:
            - 要件 --> 実装
        join:
            - 実装/フロント & 実装/バック --> 検証
    groups:
        build: { label: 開発チーム, boundary: true, direction: TB }
";
    let body = "## 要件
## 実装 %build
### フロント
- 一覧画面
- 登録画面
### バック
- 検索API
- 登録API
## 検証
";
    let closed: [&[&str]; 4] = [&[], &["フロント"], &["バック"], &["フロント", "バック"]];
    for closed in closed {
        let figure = Figure::with_closed(settings, body, closed);
        assert_circles_where_lines_meet(&figure, &format!("{closed:?} を閉じた図"));
    }
}

#[test]
fn circle_without_a_frame_stands_where_the_lines_meet() {
    let figure = Figure::new(
        "    direction: TB
    groups:
        build: { label: 開発チーム, boundary: true, direction: LR }
    relations:
        join:
            - 設計/* --> 実装/統合
",
        "## 設計
### 画面
### 帳票
## 実装 %build
### 表の処理をつくる
### 裏の処理をつくる
### 統合
",
    );
    assert_circles_where_lines_meet(&figure, "図");
}

#[track_caller]
fn assert_circles_where_lines_meet(figure: &Figure, what: &str) {
    let lengths = figure.drawing.met_before_joins();
    assert!(!lengths.is_empty(), "{what} に丸がない");
    let points: Vec<[f64; 2]> = figure
        .laid
        .routing
        .joins
        .iter()
        .map(|join| join.point)
        .collect();
    assert!(
        lengths.iter().all(|&length| length <= TOL),
        "{what} の丸 {points:?} より {lengths:?} 手前で 1 本になっている"
    );
}

// ---- 隣の兄弟の右を下りる線 ----

// 左から右の枠の中から右へ出て下りる線は、その枠の右の辺と並んで走る
const NESTED: &str = "    direction: TB
    relations:
        join:
            - 設計/* --> 実装
    groups:
        dept: { label: 設計部, boundary: true }
        team: { label: 画面チーム, boundary: true, direction: LR, members: [設計/画面設計, 設計/画面遷移] }
";

// 線が、内側の枠の右の辺の外を下りる所
fn beside_the_inner_frame(figure: &Figure) -> f64 {
    let team = figure.frames()[1];
    let stretches = figure.line("画面設計", "実装").stretches();
    let mut upright = stretches.iter().filter(|part| {
        let shared = part.high().min(bottom(&team)) - part.low().max(team.y);
        !part.level && part.at() > right(&team) && shared > 12.0
    });
    upright.next().expect("枠の右を下りる線").at()
}

#[test]
fn line_out_of_an_inner_frame_keeps_away_from_its_side() {
    let body = "## 設計 %dept
### 画面設計
### 画面遷移
### API設計
## 実装
";
    let figure = Figure::new(NESTED, body);
    figure.assert_dodges_everything();
    // 右の API設計 は、線が下り始める高さより上で終わるので、広さは足りている
    let side = right(&figure.frames()[1]);
    let at = beside_the_inner_frame(&figure);
    assert!(at - side >= 14.0 - TOL, "枠の辺 {side}、線 {at}");
}

#[test]
fn line_out_of_an_inner_frame_runs_between_its_side_and_the_next_node() {
    let body = "## 設計 %dept
### 画面設計
### 画面遷移
### API設計
#### 一覧
## 実装
";
    let figure = Figure::new(NESTED, body);
    figure.assert_dodges_everything();
    // ノードのまわりには 5 空ける
    let side = right(&figure.frames()[1]);
    let next = figure.rect("一覧").x - 5.0;
    assert!(10.0 < next - side && next - side < 14.0, "{side} と {next}");
    let at = beside_the_inner_frame(&figure);
    assert_near(at, (side + next) / 2.0, "枠の辺と隣のノードの真ん中");
}

#[test]
fn line_out_of_an_inner_frame_runs_between_the_two_frame_sides() {
    let body = "## 設計 %dept
### API設計
### 画面設計
### 画面遷移
## 実装
";
    let figure = Figure::new(NESTED, body);
    figure.assert_dodges_everything();
    let [outer, inner] = [0, 1].map(|frame| right(&figure.frames()[frame]));
    assert!(
        outer - inner < 28.0,
        "両側に 14 ずつ空けられる: {inner} と {outer}"
    );
    let at = beside_the_inner_frame(&figure);
    assert_near(at, (inner + outer) / 2.0, "2 つの枠の辺の真ん中");
}

// ---- 乱数の図 ----

// 項目を 2 つか 3 つ持つ見出しと、そこからの合流。枠と向きは種で決まる
fn random_document(seed: u64) -> String {
    let dice = &mut Dice::new(seed);
    let direction = |dice: &mut Dice| ["LR", "TB"][dice.below(2)];
    let mut head = vec!["---".to_string(), "markdag:".to_string()];
    head.push(format!("    direction: {}", direction(dice)));
    head.push("    groups:".to_string());
    head.push("        build:".to_string());
    head.push("            boundary: true".to_string());
    if dice.below(3) > 0 {
        head.push(format!("            direction: {}", direction(dice)));
    }
    let mark = ["", " %build"][dice.below(4).min(1)];
    let items = 2 + dice.below(3);
    let targets = 1 + dice.below(3);
    let mut body = vec!["# 根".to_string(), "## 手前".to_string()];
    body.push(format!("## 実装{mark}"));
    body.extend((0..items).map(|item| format!("### 項目{item}")));
    body.extend((0..targets).map(|target| format!("## 先{target}")));
    head.push("    relations:".to_string());
    head.push("        join:".to_string());
    for target in 0..targets {
        let first = dice.below(items - 1);
        let count = 2 + dice.below(items - first - 1);
        let sources: Vec<String> = (first..first + count)
            .map(|item| format!("実装/項目{item}"))
            .collect();
        head.push(format!(
            "            - {} --> 先{target}",
            sources.join(" & ")
        ));
    }
    head.push("---".to_string());
    head.extend(body);
    head.join("\n") + "\n"
}

#[test]
fn random_joins_gather_at_one_point() {
    for seed in 0..300 {
        let source = random_document(seed);
        let (plan, result) = Plan::from_markdown(&source).expect("並べられる図");
        let edges = plan.edges();
        let routing = &result.routing;
        // 元の項目の集まりが同じ合流は、1 つの丸にまとまる
        let sets: BTreeSet<Vec<u32>> = result
            .aggregates
            .iter()
            .map(|aggregate| aggregate.sources.clone())
            .collect();
        assert_eq!(routing.joins.len(), sets.len(), "種 {seed}\n{source}");
        for (index, join) in routing.joins.iter().enumerate() {
            let targets: BTreeSet<u32> = join
                .lines_in
                .iter()
                .map(|&line| edges[routing.lines[line].edge.expect("図の線")].target)
                .collect();
            assert_eq!(join.lines_out.len(), targets.len(), "種 {seed}\n{source}");
            for &place in &join.lines_in {
                let line = &routing.lines[place];
                let what = format!("種 {seed}、丸 {index}: {line:?}\n{source}");
                let at = line.join_at.expect(&what);
                assert_eq!(line.points[at], join.point, "{what}");
                assert!(!line.forced, "{what}");
                // 丸から先は、同じ行き先の線の全部で同じ
                let target = edges[line.edge.expect("図の線")].target;
                let out = join.lines_out.iter().map(|&line| &routing.lines[line]);
                let out = out
                    .into_iter()
                    .find(|out| edges[out.edge.expect("図の線")].target == target);
                let out = out.expect(&what);
                let from = out.join_at.expect(&what);
                assert_eq!(line.points[at..], out.points[from..], "{what}");
            }
        }
        let lengths = Drawing::of(&plan, routing.clone()).met_before_joins();
        assert!(
            lengths.iter().all(|&length| length <= TOL),
            "種 {seed}、丸より {lengths:?} 手前で 1 本になっている\n{source}"
        );
        let joined: usize = routing.joins.iter().map(|join| join.lines_in.len()).sum();
        let at_point = routing.lines.iter().filter(|line| line.join_at.is_some());
        assert_eq!(at_point.count(), joined, "種 {seed}\n{source}");
        for line in &routing.lines {
            let mut pairs = line.points.windows(2);
            let slant = pairs.any(|pair| pair[0][0] != pair[1][0] && pair[0][1] != pair[1][1]);
            assert!(!slant, "種 {seed}: {line:?}\n{source}");
        }
    }
}
