// 縦と横の向きが混ざる図で、出入りする辺を替える線の確かめ。
// 上から下の枠の中では兄弟が 5px の間で横に並び、左から右の枠の中では兄弟が縦に重なるので、
// ふつうの辺からは出入りできない線がある。横から入る線の通るすき間だけは、三角の入る 19px に広がる。期待は、並べたノードの矩形から線の決まりで計算して書く
use markdag_core::types::Rect;

mod common;
use common::routing::{Dice, Drawing, DrawnLine, Plan, assert_near};

// 根 (1 番) から見出しの順に 1 つずつ番号が付く
const REQUIREMENTS: u32 = 2;
const SCREEN: u32 = 4;
const API: u32 = 5;
const FRONT: u32 = 7;
const BACK: u32 = 8;
const RELEASE: u32 = 9;

fn document(outer: &str, inner: &str, relations: &[&str]) -> String {
    let relations: String = relations
        .iter()
        .map(|relation| format!("            - {relation}\n"))
        .collect();
    format!(
        "---
markdag:
    direction: {outer}
    relations:
        chain:
            - 要件 --> 設計 --> 実装 --> 公開
        depends:
{relations}    groups:
        design: {{ label: 設計チーム, boundary: true, direction: {inner} }}
        build: {{ label: 開発チーム, boundary: true, direction: {inner} }}
---
# 新機能
## 要件
## 設計 %design
### 画面
### API
## 実装 %build
### フロント
### バック
## 公開
"
    )
}

struct Shown {
    plan: Plan,
    drawing: Drawing,
}

fn show(outer: &str, inner: &str, relations: &[&str]) -> Shown {
    let source = document(outer, inner, relations);
    let (plan, _) = Plan::from_markdown(&source).expect("並べられる図");
    let drawing = plan.route();
    Shown { plan, drawing }
}

impl Shown {
    fn rect(&self, id: u32) -> Rect {
        self.plan.rects[&id]
    }

    // 詳細を開いていないノードの、題の 1 行目の真ん中の高さ
    fn title(&self, id: u32) -> f64 {
        self.rect(id).y + 10.0
    }

    // 線が、ふつうの辺に替えずに、よけられた線であること
    #[track_caller]
    fn line(&self, source: u32, target: u32) -> &DrawnLine {
        let line = self.drawing.line(source, target);
        assert!(!line.forced, "{line:?}");
        let on_others = self.drawing.on_others();
        assert!(on_others.is_empty(), "{on_others:?}");
        line
    }
}

fn right(rect: Rect) -> f64 {
    rect.x + rect.width
}

fn bottom(rect: Rect) -> f64 {
    rect.y + rect.height
}

#[track_caller]
fn assert_place(actual: Option<&[f64; 2]>, expected: [f64; 2], what: &str) {
    let actual = actual.expect("点がある");
    assert_near(actual[0], expected[0], &format!("{what}の横"));
    assert_near(actual[1], expected[1], &format!("{what}の高さ"));
}

// ---- 上から下の図の中の、左から右の枠 ----

#[test]
fn line_into_a_child_below_its_sibling_enters_from_the_right() {
    let shown = show("TB", "LR", &["要件 --> 実装/バック"]);
    let [front, back] = [FRONT, BACK].map(|id| shown.rect(id));
    assert!(bottom(front) <= back.y, "フロント は バック の真上");
    let points = &shown.line(REQUIREMENTS, BACK).points;
    assert_place(points.last(), [right(back), shown.title(BACK)], "着く所");
    // 兄弟の右を下りて、右から左へ入る
    let [.., above, corner, end] = points.as_slice() else {
        panic!("{points:?}");
    };
    assert!(corner[0] - end[0] >= 13.0, "{points:?}");
    assert!(above[1] < corner[1], "{points:?}");
    assert!(corner[0] >= right(front) + 5.0, "{points:?}");
}

#[test]
fn line_back_from_a_child_below_its_sibling_leaves_from_the_right() {
    let shown = show("TB", "LR", &["実装/バック --> 設計/API"]);
    let [back, api] = [BACK, API].map(|id| shown.rect(id));
    let line = shown.line(BACK, API);
    assert!(line.back, "{line:?}");
    let points = &line.points;
    assert_place(points.first(), [right(back), bottom(back)], "出る所");
    assert!(points[1][0] > points[0][0], "右へ出る: {points:?}");
    let [.., corner, end] = points.as_slice() else {
        panic!("{points:?}");
    };
    let middle = api.x + api.width / 2.0;
    assert_place(Some(end), [middle + 12.0, bottom(api) + 4.0], "着く所");
    assert!(corner[1] >= end[1] + 13.0, "下から入る: {points:?}");
}

#[test]
fn first_child_is_entered_from_above_as_usual() {
    let shown = show("TB", "LR", &["設計/画面 --> 実装/フロント"]);
    let front = shown.rect(FRONT);
    let points = &shown.line(SCREEN, FRONT).points;
    let middle = front.x + front.width / 2.0;
    assert_place(points.last(), [middle, front.y - 4.0], "着く所");
}

// ---- 左から右の図の中の、上から下の枠 ----

// 兄弟のすき間の真ん中
fn gap_between(before: Rect, after: Rect) -> f64 {
    assert_near(after.x - right(before), 5.0, "兄弟の間");
    right(before) / 2.0 + after.x / 2.0
}

// 矢印の通るすき間を広げて、三角の手前のまっすぐ 13px と、隣のノードからの空き 5px を取る。
// 戻り値は、すき間へ曲がる所の高さ
#[track_caller]
fn passes_the_widened_gap(points: &[[f64; 2]], [before, after]: [Rect; 2], title: f64) -> f64 {
    assert_near(after.x - right(before), 19.0, "広げた兄弟の間");
    let [.., turn, corner, end] = points else {
        panic!("{points:?}");
    };
    assert_near(corner[1], title, "曲がる高さ");
    assert_near(turn[0], corner[0], "すき間を通る所");
    assert!((end[0] - corner[0]).abs() >= 13.0 - 0.01, "{points:?}");
    let inside = right(before) + 5.0 - 0.01..=after.x - 5.0 + 0.01;
    assert!(inside.contains(&corner[0]), "{points:?}");
    turn[1]
}

#[test]
fn line_into_a_child_beside_its_sibling_drops_into_the_gap() {
    let shown = show("LR", "TB", &["要件 --> 実装/バック"]);
    let [front, back] = [FRONT, BACK].map(|id| shown.rect(id));
    let title = shown.title(BACK);
    let points = &shown.line(REQUIREMENTS, BACK).points;
    assert_place(points.last(), [back.x, title], "着く所");
    // 始点は枠より上なので、隣のノードの字の上を通って、すき間へ下りる
    let turn = passes_the_widened_gap(points, [front, back], title);
    assert!(turn < front.y, "{points:?}");
}

#[test]
fn line_out_of_a_child_beside_its_sibling_falls_through_the_gap() {
    let relations = ["設計/画面 --> 実装/フロント", "設計/画面 --> 公開"];
    let shown = show("LR", "TB", &relations);
    let [screen, api] = [SCREEN, API].map(|id| shown.rect(id));
    let gap = gap_between(screen, api);
    for target in [FRONT, RELEASE] {
        let points = &shown.line(SCREEN, target).points;
        assert_place(points.first(), [right(screen), bottom(screen)], "出る所");
        assert_place(points.get(1), [gap, bottom(screen)], "曲がる所");
        assert_near(points[2][0], gap, "すき間を下りる所");
        assert!(points[2][1] >= bottom(api) + 6.0, "{points:?}");
        // 公開 へは、まっすぐの矢印と同じ高さで入る
        let end = points[points.len() - 1];
        assert_near(end[0], shown.rect(target).x, "着く所の横");
    }
}

#[test]
fn line_back_between_frames_leaves_from_the_left_and_enters_from_the_right() {
    // フロント の左にも、API の右にも兄弟はいない
    let shown = show("LR", "TB", &["実装/フロント --> 設計/API"]);
    let [front, api] = [FRONT, API].map(|id| shown.rect(id));
    let line = shown.line(FRONT, API);
    assert!(line.back, "{line:?}");
    let points = &line.points;
    assert_place(points.first(), [front.x, bottom(front)], "出る所");
    assert!(points[1][0] < points[0][0], "左へ出る: {points:?}");
    assert_place(points.last(), [right(api), shown.title(API)], "着く所");
    let corner = points[points.len() - 2];
    assert!(corner[0] >= right(api) + 13.0, "右から入る: {points:?}");
}

#[test]
fn line_back_past_a_sibling_falls_through_the_gap_on_the_left() {
    let shown = show("LR", "TB", &["実装/バック --> 設計/API"]);
    let [front, back, api] = [FRONT, BACK, API].map(|id| shown.rect(id));
    let gap = gap_between(front, back);
    let points = &shown.line(BACK, API).points;
    assert_place(points.first(), [back.x, bottom(back)], "出る所");
    assert_place(points.get(1), [gap, bottom(back)], "曲がる所");
    assert!(points[2][1] >= bottom(front) + 6.0, "{points:?}");
    assert_place(points.last(), [right(api), shown.title(API)], "着く所");
}

#[test]
fn line_back_to_a_child_with_a_sibling_after_it_rises_through_the_gap() {
    let shown = show("LR", "TB", &["実装/フロント --> 設計/画面"]);
    let [screen, api] = [SCREEN, API].map(|id| shown.rect(id));
    let title = shown.title(SCREEN);
    let points = &shown.line(FRONT, SCREEN).points;
    assert_place(points.last(), [right(screen), title], "着く所");
    // 始点は行き先より下なので、下からすき間へ上る
    let turn = passes_the_widened_gap(points, [screen, api], title);
    assert_near(turn, bottom(shown.rect(FRONT)), "始点の高さ");
}

// ---- 変わらない線 ----

#[test]
fn lines_within_one_frame_keep_their_usual_sides() {
    let shown = show("LR", "TB", &["実装/フロント --> 実装/バック"]);
    // 枠の中の向きは上から下なので、下から出て上へ入る形のまま (横に並ぶ 2 つなので戻る線)
    let front = shown.rect(FRONT);
    let points = &shown.line(FRONT, BACK).points;
    let middle = front.x + front.width / 2.0;
    assert_place(points.first(), [middle, bottom(front)], "出る所");
}

#[test]
fn neither_direction_nor_frame_changes_a_line_across_a_plain_drawing() {
    // 1 つの向きだけの図では、戻る線もふつうの辺のまま
    let mut plan = Plan::with_root((0.0, 40.0, 60.0, 20.0));
    let upper = plan.child(1, (112.0, 0.0, 60.0, 20.0));
    let lower = plan.child(1, (112.0, 80.0, 60.0, 20.0));
    let last = plan.child(lower, (224.0, 80.0, 60.0, 20.0));
    plan.relate(last, upper);
    let drawing = plan.route();
    let line = drawing.line(last, upper);
    assert!(line.back && !line.forced, "{line:?}");
    assert_place(line.points.first(), [284.0, 100.0], "出る所");
    assert_place(line.points.last(), [112.0, 10.0], "着く所");
}

// ---- 乱数の図 ----

const TEAMS: [&str; 3] = ["設計", "実装", "検証"];

// joins は、合流の数
fn random_document(seed: u64, joins: usize) -> String {
    let dice = &mut Dice::new(seed);
    let turn = |dice: &mut Dice| ["LR", "TB"][dice.below(2)];
    let mut head = vec![
        "---".to_string(),
        "markdag:".to_string(),
        format!("    direction: {}", turn(dice)),
        "    groups:".to_string(),
    ];
    let mut body = vec!["# 根".to_string(), "## 要件".to_string()];
    let mut names = vec!["要件".to_string()];
    for (index, team) in TEAMS.iter().enumerate() {
        head.push(format!(
            "        g{index}: {{ boundary: true, direction: {} }}",
            turn(dice)
        ));
        body.push(format!("## {team} %g{index}"));
        for item in 0..2 + dice.below(3) {
            body.push(format!("### {team}の{item}"));
            names.push(format!("{team}の{item}"));
        }
    }
    head.push("    relations:".to_string());
    head.push("        chain:".to_string());
    head.push("            - 要件 --> 設計 --> 実装 --> 検証".to_string());
    head.push("        depends:".to_string());
    for _ in 0..1 + dice.below(5) {
        let [from, to] = [0, 1].map(|_| dice.below(names.len()));
        if from != to {
            head.push(format!("            - {} --> {}", names[from], names[to]));
        }
    }
    for _ in 0..joins {
        let [one, other, to] = [0, 1, 2].map(|_| dice.below(names.len()));
        if one != other && one != to && other != to {
            let [one, other, to] = [one, other, to].map(|at| &names[at]);
            head.push(format!("            - {one} & {other} --> {to}"));
        }
    }
    head.push("---".to_string());
    head.extend(body);
    head.join("\n") + "\n"
}

// 線を 1 本もあきらめず、ノードの上を通らず、斜めにしない。戻り値は線の数
fn keeps_every_line(source: &str, what: &str) -> usize {
    let (plan, _) = Plan::from_markdown(source).expect("並べられる図");
    let drawing = plan.route();
    let given_up: Vec<_> = drawing.lines.iter().filter(|line| line.forced).collect();
    assert!(given_up.is_empty(), "{what}: {given_up:?}\n{source}");
    let broken = drawing.on_others();
    assert!(broken.is_empty(), "{what}: {broken:?}\n{source}");
    assert!(drawing.slanted().is_empty(), "{what}\n{source}");
    drawing.lines.len()
}

#[test]
fn random_lines_between_mixed_frames_are_never_given_up() {
    let count = |seed| keeps_every_line(&random_document(seed, 0), &format!("種 {seed}"));
    let lines: usize = (0..300).map(count).sum();
    assert!(lines > 3000, "線が {lines} 本しかない");
}

#[test]
fn random_joins_between_mixed_frames_are_never_given_up() {
    let count = |seed| keeps_every_line(&random_document(seed, 2), &format!("種 {seed}"));
    let lines: usize = (0..300).map(count).sum();
    assert!(lines > 3000, "線が {lines} 本しかない");
}
