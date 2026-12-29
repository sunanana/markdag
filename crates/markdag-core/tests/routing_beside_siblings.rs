// 左から右の図の、上から下に並べる枠の中へ、外から横に入る矢印。隣のノードの先にいるノードへは、
// 隣のノードの上を通り、間のすき間へ下りて入る。すき間は、この形の矢印があるときだけ広げる。
mod common;

use common::routing::{Drawing, DrawnLine, Plan};
use markdag_core::types::Rect;

// 三角の手前のまっすぐ 13px と、隣のノードからの空き 5px に、線を動かせる幅 1px を足したもの
const WIDE_GAP: f64 = 19.0;
const PLAIN_GAP: f64 = 5.0;
const LINE_GAP: f64 = 10.0;

struct Figure {
    plan: Plan,
    drawing: Drawing,
}

impl Figure {
    fn new(relations: &[&str], body: &str) -> Self {
        let relations: String = relations
            .iter()
            .map(|relation| format!("            - {relation}\n"))
            .collect();
        let source = format!(
            "---
markdag:
    direction: LR
    relations:
        depends:
{relations}    groups:
        design: {{ label: 設計チーム, boundary: true, direction: TB }}
        build: {{ label: 開発チーム, boundary: true, direction: TB }}
        flat: {{ label: 横の枠, boundary: true, direction: LR }}
---
# 新機能
{body}"
        );
        let (plan, _) = Plan::from_markdown(&source).expect("並べられる図");
        let drawing = plan.route();
        assert_eq!(drawing.missing(), Vec::<String>::new());
        assert!(drawing.lines.iter().all(|line| !line.forced), "{source}");
        Figure { plan, drawing }
    }

    fn id(&self, label: &str) -> u32 {
        let mut nodes = self.plan.input.nodes.iter();
        let node = nodes.find(|node| node.label == label);
        node.expect("図にあるノード").id
    }

    fn rect(&self, label: &str) -> Rect {
        self.plan.rects[&self.id(label)]
    }

    fn line(&self, source: &str, target: &str) -> &DrawnLine {
        self.drawing.line(self.id(source), self.id(target))
    }

    fn gap(&self, left: &str, right: &str) -> f64 {
        let [left, right] = [left, right].map(|label| self.rect(label));
        right.x - left.x - left.width
    }

    // 行き先の左右のすき間 (between) を通って入る線の、行き先の高さより手前で通るいちばん低い所
    #[track_caller]
    fn assert_enters_between(&self, source: &str, target: &str, between: [&str; 2]) {
        let line = self.line(source, target);
        let stretches = line.stretches();
        let [.., drop, entry] = stretches.as_slice() else {
            panic!("曲がらずに着く線 {:?}", line.points);
        };
        let [left, right] = between.map(|label| self.rect(label));
        let inside = left.x + left.width + PLAIN_GAP..=right.x - PLAIN_GAP;
        assert!(
            !drop.level && entry.level && inside.contains(&drop.at()),
            "{between:?} の間を通らない {:?}",
            line.points
        );
        let own = self.rect(target);
        let run = entry.length();
        assert!(run >= 13.0 - 0.01, "三角の手前が短い {run}");
        assert!((own.y..=own.y + own.height).contains(&entry.at()));
    }

    #[track_caller]
    fn assert_stays_above(&self, source: &str, target: &str) {
        let line = self.line(source, target);
        let own = self.rect(target);
        let lowest = line.points.iter().map(|point| point[1]);
        let lowest = lowest.fold(f64::MIN, f64::max);
        assert!(
            lowest <= own.y + own.height,
            "行き先の下を回る {:?}",
            line.points
        );
    }
}

const BUILD: &str = "## 要件
## 実装 %build
### フロント
### バック
### 監視
";

#[test]
fn line_from_above_goes_over_the_sibling_into_a_widened_gap() {
    let figure = Figure::new(&["要件 --> 実装/バック"], BUILD);
    assert_eq!(figure.gap("フロント", "バック"), WIDE_GAP);
    figure.assert_enters_between("要件", "バック", ["フロント", "バック"]);
    figure.assert_stays_above("要件", "バック");
    // 隣のノードの字の上を、決まった空きを取って通る
    let front = figure.rect("フロント");
    let over = figure
        .line("要件", "バック")
        .height_at(front.x + front.width / 2.0);
    assert!(
        over.is_some_and(|height| height < front.y),
        "{over:?} {front:?}"
    );
    assert_eq!(figure.drawing.near_nodes().len(), 0);
}

#[test]
fn only_the_gap_that_a_line_enters_is_widened() {
    let figure = Figure::new(&["要件 --> 実装/バック"], BUILD);
    assert_eq!(figure.gap("バック", "監視"), PLAIN_GAP);
    // いちばん手前のノードへは、隣を越えずに枠の左から入る
    let figure = Figure::new(&["要件 --> 実装/フロント"], BUILD);
    assert_eq!(figure.gap("フロント", "バック"), PLAIN_GAP);
    assert_eq!(figure.gap("バック", "監視"), PLAIN_GAP);
    // 枠の中どうしの線は、上から下へ進むので、横から入らない
    let figure = Figure::new(&["実装/フロント --> 実装/監視"], BUILD);
    assert_eq!(figure.gap("フロント", "バック"), PLAIN_GAP);
    assert_eq!(figure.gap("バック", "監視"), PLAIN_GAP);
}

#[test]
fn line_that_does_not_enter_a_vertical_frame_keeps_the_layout() {
    let body = "## 要件
## 実装 %flat
### フロント
### バック
## 公開
";
    // 図全体の上下の位置は線の相手で変わるので、枠の中の並びだけを比べる
    let offsets = |relation: &str| {
        let figure = Figure::new(&[relation], body);
        let [parent, front, back] = ["実装", "フロント", "バック"].map(|label| figure.rect(label));
        [front, back].map(|child| [child.x - parent.x, child.y - parent.y])
    };
    assert_eq!(offsets("要件 --> 公開"), offsets("要件 --> 実装/バック"));
}

#[test]
fn line_from_below_comes_up_into_the_same_gap() {
    let body = format!("{BUILD}### 運用\n## 設計\n## 調査\n");
    let figure = Figure::new(&["要件 --> 実装/バック", "調査 --> 実装/バック"], &body);
    figure.assert_enters_between("調査", "バック", ["フロント", "バック"]);
    figure.assert_enters_between("要件", "バック", ["フロント", "バック"]);
    figure.assert_stays_above("要件", "バック");
    let start = figure.rect("調査");
    let line = figure.line("調査", "バック");
    let lowest = line.points.iter().map(|point| point[1]);
    assert!(lowest.fold(f64::MIN, f64::max) <= start.y + start.height);
}

#[test]
fn line_going_back_enters_from_the_right_through_a_widened_gap() {
    let body = format!("{BUILD}## 公開\n");
    let figure = Figure::new(&["実装 --> 公開", "公開 --> 実装/バック"], &body);
    assert_eq!(figure.gap("バック", "監視"), WIDE_GAP);
    assert_eq!(figure.gap("フロント", "バック"), PLAIN_GAP);
    figure.assert_enters_between("公開", "バック", ["バック", "監視"]);
}

#[test]
fn lines_from_above_stay_above_a_long_row_of_siblings() {
    let body = "## 要件
## 設計
## 実装 %build
### フロント
### バック
### 検索
### 監視
### 運用
### 公開
";
    let relations = [
        "要件 --> 実装/運用",
        "要件 --> 実装/監視",
        "設計 --> 実装/監視",
    ];
    let figure = Figure::new(&relations, body);
    figure.assert_enters_between("要件", "運用", ["監視", "運用"]);
    figure.assert_enters_between("要件", "監視", ["検索", "監視"]);
    figure.assert_enters_between("設計", "監視", ["検索", "監視"]);
    for (source, target) in [("要件", "運用"), ("要件", "監視"), ("設計", "監視")] {
        figure.assert_stays_above(source, target);
    }
}

#[test]
fn line_does_not_run_beside_the_trunk_of_the_parent() {
    // すき間が、親から下りる幹のすぐ横にくる
    let body = "## 要件
## 設計 %design
### 画面
### API
## 実装 %build
### フロント
### バック
## 公開
";
    let relations = [
        "要件 --> 設計",
        "設計 --> 実装",
        "実装 --> 公開",
        "設計/画面 --> 実装/フロント",
        "要件 --> 実装/バック",
    ];
    let figure = Figure::new(&relations, body);
    figure.assert_enters_between("要件", "バック", ["フロント", "バック"]);
    let beside = figure.drawing.beside(LINE_GAP - 0.01, 1.0);
    assert!(beside.is_empty(), "すぐ横に並ぶ線 {beside:?}");
}
