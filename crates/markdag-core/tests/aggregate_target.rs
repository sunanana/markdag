// 集約の行き先と集約点を全体の流れの行や列に揃える (作った図を見る 2/18、12/18、13/18。関門の直す 2、7、8。design.md 8.6)。
// 決まり:
//   行き先 T の線の点 (TB は中央の x、LR は下線の高さ) を、錨 A の線の点にそろえる。A は T へ入る集約の共通の親たちの
//   Markdown の木での最も近い共通の祖先 (組が 1 つなら共通の親そのもの)。T は A の子の並びの真ん中の決まりに数えない。
//   枠の中と外の向きが同じ集約の集約点は、兄弟の方向を共通の親の線の点にそろえる (元の項目の中点ではない)。
//   枠の中と外の向きが違う集約 (C-7、C-8) の集約点は今のまま (元の項目の中点、枠の room)。route の式も今のまま。
//   入れ子の行き先 (公開/告知) も配置上の親を共通の親に替える (D-001 の決定 b)。
// 期待は座標どうしの関係で書き、px は断定しない。そろう所は 1e-6、上下左右と route の形は 0.5。
// 入力の Markdown は見本 (design/samples/release-*-c.md) と計画の確認用の見本 (tools/samples/build/ の u7-*、d001) を写したもの。
// ノードの大きさは審判の harness と同じ疑似の値 (文字数 x 8 + 16、高さ 20 + 改行 x 14)。
// 関数名は `cargo test -p markdag-core --test aggregate_target` で走り、aggregate_target_ で始める。
use indexmap::IndexMap;
use markdag_core::layout::frames::{Frame, compute_frames, frame_blocks, frame_spacing};
use markdag_core::layout::layout::{
    ExtraSpacing, LAYOUT_DEFAULTS, LayoutOptions, LayoutResult, layout_children_of, layout_graph,
    layout_graph_framed,
};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document};
use markdag_core::layout::project::project;
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect, Severity,
};

const TOL: f64 = 0.5;
const EXACT: f64 = 1e-6;

// ---- 入力の組み立て ----

struct Doc {
    input: LayoutInput,
    groups: Vec<GroupDef>,
    groups_of: IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
    labels: IndexMap<u32, String>,
}

fn doc(source: &str) -> Doc {
    let parsed = parse_document(source);
    let model = build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    );
    let errors: Vec<String> = model
        .diagnostics
        .iter()
        .filter(|item| item.severity == Severity::Error)
        .map(|item| format!("{} {}", item.code, item.message))
        .collect();
    assert!(errors.is_empty(), "文書に error がある: {errors:?}");
    let nodes = parsed
        .nodes
        .iter()
        .map(|node| LayoutInputNode {
            id: node.id,
            label: node.ref_text.clone(),
            width: node.ref_text.chars().count() as f64 * 8.0 + 16.0,
            height: 20.0 + node.html.matches('\n').count() as f64 * 14.0,
            groups: node.groups.clone(),
        })
        .collect();
    let tree_edges = parsed
        .nodes
        .iter()
        .filter_map(|node| {
            node.parent.map(|parent| LayoutInputEdge {
                source: parent,
                target: node.id,
            })
        })
        .collect();
    Doc {
        input: LayoutInput {
            name: "aggregate-target".to_string(),
            nodes,
            tree_edges,
            relations: model.relations.clone(),
            suppress_root_line: model.suppress_root_line.clone(),
            folded: Vec::new(),
        },
        groups: model.groups.clone(),
        groups_of: model.groups_of.clone(),
        direction: model.direction,
        labels: parsed
            .nodes
            .iter()
            .map(|node| (node.id, node.ref_text.clone()))
            .collect(),
    }
}

impl Doc {
    fn options(&self) -> LayoutOptions {
        LayoutOptions {
            direction: self.direction,
            ..LAYOUT_DEFAULTS
        }
    }

    fn id(&self, label: &str) -> u32 {
        let found: Vec<u32> = self
            .labels
            .iter()
            .filter(|(_, text)| text.as_str() == label)
            .map(|(id, _)| *id)
            .collect();
        assert_eq!(found.len(), 1, "「{label}」のノードがちょうど 1 つ");
        found[0]
    }
}

struct Run {
    doc: Doc,
    result: LayoutDocumentResult,
}

fn run(source: &str) -> Run {
    let doc = doc(source);
    let result = layout_document(
        &doc.input,
        &doc.groups,
        &doc.groups_of,
        Some(doc.options()),
        None,
    )
    .expect("layout_document で配置できる");
    Run { doc, result }
}

impl Run {
    fn rect(&self, label: &str) -> Rect {
        self.result.rects[&self.doc.id(label)]
    }

    fn cx(&self, label: &str) -> f64 {
        center_x(&self.rect(label))
    }

    fn cy(&self, label: &str) -> f64 {
        let rect = self.rect(label);
        rect.y + rect.height / 2.0
    }

    // 下線の高さ (線の端の式: 矩形の下の辺 + そのノードの深さの線の太さ / 2)
    fn underline_y(&self, label: &str) -> f64 {
        let id = self.doc.id(label);
        let depth = self
            .result
            .graph
            .nodes
            .iter()
            .find(|node| node.id == id)
            .expect("見えているノード")
            .depth;
        bottom(&self.rect(label)) + self.doc.options().line_width.at(depth) / 2.0
    }

    fn outline(&self, group: &str) -> Rect {
        let found: Vec<Rect> = self
            .result
            .frames
            .iter()
            .filter(|entry| entry.frame.group.id == group)
            .map(|entry| entry.outline.expect("枠の outline がある"))
            .collect();
        assert_eq!(found.len(), 1, "グループ {group} の枠がちょうど 1 つ");
        found[0]
    }

    // 行き先の 1 行目の文字と共通の親の 1 行目の文字で集約を引く (aggregates の添字)
    fn aggregate(&self, target: &str, common_parent: &str) -> usize {
        let (t, p) = (self.doc.id(target), self.doc.id(common_parent));
        let found: Vec<usize> = self
            .result
            .aggregates
            .iter()
            .enumerate()
            .filter(|(_, aggregate)| aggregate.target == t && aggregate.common_parent == p)
            .map(|(index, _)| index)
            .collect();
        assert_eq!(
            found.len(),
            1,
            "共通の親「{common_parent}」から「{target}」への集約がちょうど 1 つ"
        );
        found[0]
    }

    fn point(&self, aggregate: usize) -> [f64; 2] {
        self.result.aggregates[aggregate].point
    }

    fn route(&self, aggregate: usize) -> &Vec<[f64; 2]> {
        &self.result.aggregates[aggregate].route
    }

    fn layout_parent(&self, label: &str) -> String {
        let parent = self.result.graph.layout_parent[&self.doc.id(label)];
        self.doc.labels[&parent].clone()
    }

    // まとめた PlacedEdge の points は [始点の端, 集約点, route の 2 点目以降] (design.md 3.5)
    fn assert_points_follow_route(&self, aggregate: usize, what: &str) {
        let placed_aggregate = &self.result.aggregates[aggregate];
        assert!(
            !placed_aggregate.edges.is_empty(),
            "{what}: まとめた線がある"
        );
        for &index in &placed_aggregate.edges {
            let placed = &self.result.edges[index];
            assert_eq!(
                placed.aggregate,
                Some(aggregate),
                "{what}: aggregate の添字"
            );
            let points = placed.points.as_ref().expect("集約した線は points を持つ");
            assert_eq!(
                points.len(),
                placed_aggregate.route.len() + 1,
                "{what}: points は route より 1 点多い"
            );
            assert_point(
                points[0],
                placed.source,
                &format!("{what}: points の始めは source"),
            );
            for (k, point) in placed_aggregate.route.iter().enumerate() {
                assert_point(
                    points[k + 1],
                    *point,
                    &format!("{what}: points[{}] は route[{k}]", k + 1),
                );
            }
            assert_point(
                placed.target,
                *placed_aggregate.route.last().unwrap(),
                &format!("{what}: target は route の最後"),
            );
        }
    }
}

// ---- 矩形と点の関係 ----

fn right(rect: &Rect) -> f64 {
    rect.x + rect.width
}

fn bottom(rect: &Rect) -> f64 {
    rect.y + rect.height
}

fn center_x(rect: &Rect) -> f64 {
    rect.x + rect.width / 2.0
}

fn same(a: f64, b: f64) -> bool {
    (a - b).abs() <= TOL
}

fn assert_point(actual: [f64; 2], expected: [f64; 2], what: &str) {
    assert!(
        same(actual[0], expected[0]) && same(actual[1], expected[1]),
        "{what}: {actual:?} が {expected:?} と同じでない"
    );
}

fn assert_aligned(actual: f64, expected: f64, what: &str) {
    assert!(
        (actual - expected).abs() <= EXACT,
        "{what}: {actual} と {expected} の差 {} が 1e-6 より大きい",
        (actual - expected).abs()
    );
}

// ---- 見本の Markdown ----

const RELEASE_BODY: &str = "# 新機能リリースの流れ

## 要件定義

## 設計 %design
### 画面設計
### API設計

## 実装 %build
### フロントエンド
- [x] 一覧画面
- [ ] 登録フォーム
- [ ] テスト
### バックエンド
- [x] 検索API
- [ ] 登録API
- [ ] テスト

## 検証 %qa
- [ ] 結合テスト
- [ ] 受入テスト

## **公開**
";

// 見本 release*-c.md (joins が真) と release*.md (偽)。direction と group_direction が None なら書かない
fn release(direction: Option<&str>, group_direction: Option<&str>, joins: bool) -> String {
    let mut source = "---\ntitle: 新機能リリースの流れ\nmarkdag:\n".to_string();
    if let Some(value) = direction {
        source.push_str(&format!("    direction: {value}\n"));
    }
    source.push_str("    relations:\n        chain:\n");
    if joins {
        source.push_str(
            "            - 要件定義 --> 設計\n        join:\n            - 設計/* --> 実装\n            - 実装/* --> 検証\n            - 検証/* --> 公開\n",
        );
    } else {
        source.push_str("            - 要件定義 --> 設計 --> 実装 --> 検証 --> 公開\n");
    }
    source.push_str("    groups:\n");
    for ((id, label), color) in [
        ("design", "設計チーム"),
        ("build", "開発チーム"),
        ("qa", "品質保証"),
    ]
    .into_iter()
    .zip(["#3B7DD8", "#8A5FC2", "#E0A100"])
    {
        source.push_str(&format!(
            "        {id}:\n            label: {label}\n            color: \"{color}\"\n            boundary: true\n"
        ));
        if let Some(value) = group_direction {
            source.push_str(&format!("            direction: {value}\n"));
        }
    }
    source.push_str("---\n\n");
    source.push_str(RELEASE_BODY);
    source
}

// tools/samples/build/u7-nested-frame.md の写し
const U7_NESTED_FRAME: &str = "---
title: 入れ子の枠の中から集約する
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
    groups:
        dept:
            label: 設計部
            color: \"#3B7DD8\"
            boundary: true
        team:
            label: 画面チーム
            color: \"#E0A100\"
            boundary: true
            direction: LR
            members:
                - 設計/画面設計
                - 設計/画面遷移
---

# 新機能

## 設計 %dept
### 画面設計
### 画面遷移
### API設計

## 実装
";

// tools/samples/build/u7-no-frame.md の写し
const U7_NO_FRAME: &str = "---
title: 枠のない集約 (行き先が枠の中)
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
    groups:
        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
---

# 新機能

## 設計
### 画面設計
### API設計
### DB設計

## 実装 %build
### フロントエンド
### バックエンド
";

// tools/samples/build/u7-two-joins.md の写し
const U7_TWO_JOINS: &str = "---
title: 同じ行き先へ 2 つの join の行
markdag:
    direction: TB
    relations:
        join:
            - 調査/* --> 実装
            - 設計/* --> 実装
    groups:
        research:
            label: 調査チーム
            color: \"#2E9E6A\"
            boundary: true
        design:
            label: 設計チーム
            color: \"#3B7DD8\"
            boundary: true
---

# 新機能

## 調査 %research
### 競合調査
### 利用者調査

## 設計 %design
### 画面設計
### API設計

## 実装
";

// tools/samples/build/d001-nested-target.md の写し
const D001_NESTED_TARGET: &str = "---
title: 行き先がトップレベルでない集約
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 公開/告知
    groups:
        design:
            label: 設計チーム
            color: \"#3B7DD8\"
            boundary: true
---

# 新機能

## 設計 %design
### 画面設計
### API設計

## 実装
### 一覧画面

## 公開
### 告知
### 本番反映
";

// join も chain もない図 (tests/layout_no_direction.rs の NO_JOIN_NO_CHAIN と同じ)
const NO_JOIN_NO_CHAIN: &str = "---
title: join も chain もない図
markdag:
    relations:
        depends:
            - 調査 --> 実装
---

# 機能追加

## 調査
### 既存を読む
### 試作する

## 実装
### 本体
### テスト
";

// ---- C-7 (全体が上から下、枠の中が左から右) ----

#[test]
fn aggregate_target_c7_target_on_the_flow_column() {
    // 公開 は品質保証の集約点の真下ではなく、全体の流れの列 (検証 と同じ x。見本では左の端の列) に置く
    let run = run(&release(Some("TB"), Some("LR"), true));
    assert_aligned(
        run.cx("公開"),
        run.cx("検証"),
        "公開 の中央の x は 検証 の中央の x",
    );
    assert_aligned(
        run.cx("公開"),
        run.cx("要件定義"),
        "公開 は 要件定義 → 設計 の流れの列にいる",
    );
    let a = run.aggregate("公開", "検証");
    assert!(
        run.point(a)[0] > run.cx("公開") + TOL,
        "集約点 (品質保証の枠の右の room) は 公開 より右に残る"
    );
    assert!(
        run.rect("公開").y >= bottom(&run.outline("qa")) - TOL,
        "公開 は品質保証の枠の下"
    );
}

#[test]
fn aggregate_target_c7_route_goes_down_left_and_into_target() {
    // 線は集約点から下へ出て、枠の下 (outline の下の辺 + spacing_depth(TB) / 2) を左へ渡り、公開 の上の辺の中央へ入る
    let run = run(&release(Some("TB"), Some("LR"), true));
    let a = run.aggregate("公開", "検証");
    let point = run.point(a);
    let route = run.route(a).clone();
    assert_eq!(route.len(), 4, "route は 4 点 (C-7)");
    let gutter_y = bottom(&run.outline("qa")) + LAYOUT_DEFAULTS.spacing_horizontal / 2.0 / 2.0;
    assert_point(route[0], point, "route の始めは集約点");
    assert_point(
        route[1],
        [point[0], gutter_y],
        "2 点目は集約点の真下の枠の下",
    );
    assert_point(
        route[2],
        [run.cx("公開"), gutter_y],
        "3 点目は 公開 の中央の x まで横に渡った所",
    );
    assert!(
        route[2][0] < route[1][0] - TOL,
        "横に渡る向きは左 (集約点の延長上ではない)"
    );
    let goal = run.rect("公開");
    assert_point(
        route[3],
        [center_x(&goal), goal.y],
        "4 点目は 公開 の上の辺の中央",
    );
    assert!(route[2][1] < goal.y - TOL, "横に渡る線は 公開 の上");
    run.assert_points_follow_route(a, "C-7 の 検証/* --> 公開");
}

#[test]
fn aggregate_target_c7_every_target_on_the_flow_column() {
    // 同じ形の行き先すべて: 実装 (設計/*) と 検証 (実装/*) も前の工程の見出しと同じ列
    let run = run(&release(Some("TB"), Some("LR"), true));
    for (target, parent) in [("実装", "設計"), ("検証", "実装"), ("公開", "検証")] {
        assert_aligned(
            run.cx(target),
            run.cx(parent),
            &format!("{target} の中央の x は {parent} の中央の x"),
        );
        let a = run.aggregate(target, parent);
        assert_eq!(run.route(a).len(), 4, "{target}: route は 4 点");
        run.assert_points_follow_route(a, target);
    }
}

// ---- C-8 (全体が左から右、枠の中が上から下) ----

#[test]
fn aggregate_target_c8_target_on_the_flow_row() {
    // 公開 は全体の流れの行 (検証 と同じ高さ) に置く
    let run = run(&release(Some("LR"), Some("TB"), true));
    assert_aligned(
        run.cy("公開"),
        run.cy("検証"),
        "公開 の中央の y は 検証 の中央の y",
    );
    assert_aligned(
        run.underline_y("公開"),
        run.underline_y("検証"),
        "公開 の下線は 検証 の下線と同じ高さ",
    );
    assert_aligned(
        run.cy("公開"),
        run.cy("要件定義"),
        "公開 は 要件定義 → 設計 の流れの行にいる",
    );
    let a = run.aggregate("公開", "検証");
    assert!(
        run.point(a)[1] > run.underline_y("公開") + TOL,
        "集約点 (品質保証の枠の下の room) は 公開 の下線より下に残る"
    );
    assert!(
        run.rect("公開").x >= right(&run.outline("qa")) - TOL,
        "公開 は品質保証の枠の右"
    );
}

#[test]
fn aggregate_target_c8_route_goes_right_up_and_into_target() {
    // 線は集約点から右へ出て、枠の右 (outline の右の辺 + spacing_depth(LR) / 2) で上へ曲がり、公開 の下線の左端へ入る
    let run = run(&release(Some("LR"), Some("TB"), true));
    let a = run.aggregate("公開", "検証");
    let point = run.point(a);
    let route = run.route(a).clone();
    assert_eq!(route.len(), 4, "route は 4 点 (C-8)");
    let gutter_x = right(&run.outline("qa")) + LAYOUT_DEFAULTS.spacing_horizontal / 2.0;
    assert_point(route[0], point, "route の始めは集約点");
    assert_point(route[1], [gutter_x, point[1]], "2 点目は集約点の右の枠の外");
    assert_point(
        route[2],
        [gutter_x, run.underline_y("公開")],
        "3 点目は 公開 の下線の高さまで縦に渡った所",
    );
    assert!(
        route[2][1] < route[1][1] - TOL,
        "縦に渡る向きは上 (集約点の延長上ではない)"
    );
    let goal = run.rect("公開");
    assert_point(
        route[3],
        [goal.x, run.underline_y("公開")],
        "4 点目は 公開 の下線の左端",
    );
    assert!(route[2][0] < goal.x - TOL, "縦に渡る線は 公開 の左");
    run.assert_points_follow_route(a, "C-8 の 検証/* --> 公開");
}

// ---- C-6 (中と外の向きが同じ。集約点も流れの列) ----

#[test]
fn aggregate_target_c6_points_and_targets_on_one_column() {
    // 上から下だけの図: 集約点は元の項目の中点ではなく共通の親の中央の x。行き先もその列で、集約点からの 1 本は真下へ
    let run = run(&release(Some("TB"), None, true));
    let column = run.cx("要件定義");
    for (target, parent) in [("実装", "設計"), ("検証", "実装"), ("公開", "検証")] {
        let a = run.aggregate(target, parent);
        assert_aligned(run.cx(parent), column, &format!("{parent} は流れの列"));
        assert_aligned(
            run.point(a)[0],
            column,
            &format!("{target} への集約点は流れの列"),
        );
        assert_aligned(run.cx(target), column, &format!("{target} は流れの列"));
        let route = run.route(a);
        assert_eq!(route.len(), 2, "{target}: route は 2 点");
        assert_aligned(
            route[1][0],
            route[0][0],
            &format!("{target}: 集約点からの 1 本は縦"),
        );
        run.assert_points_follow_route(a, target);
    }
}

// ---- 直す 7: q/u7-nested-frame、q/u7-two-joins、q/u7-no-frame ----

#[test]
fn aggregate_target_u7_nested_frame_point_and_target_under_the_spine() {
    // 集約点と 実装 を 新機能 → 設計 の縦の線の延長上に置く
    let run = run(U7_NESTED_FRAME);
    let spine = run.cx("設計");
    assert_aligned(run.cx("新機能"), spine, "新機能 → 設計 は縦の線");
    let a = run.aggregate("実装", "設計");
    assert_eq!(
        run.result.aggregates[a]
            .frame
            .map(|f| run.result.frames[f].frame.group.id.clone()),
        Some("dept".to_string()),
        "集約点の枠は設計部 (12/18 で決まりはこのまま)"
    );
    assert_aligned(run.point(a)[0], spine, "集約点の x は 設計 の中央の x");
    assert_aligned(run.cx("実装"), spine, "実装 の中央の x は 設計 の中央の x");
    let route = run.route(a);
    assert_eq!(route.len(), 2, "route は 2 点 (中と外が TB)");
    assert_aligned(
        route[1][0],
        spine,
        "集約点からの 1 本は 実装 の上の辺の中央へ縦に入る",
    );
    assert!(
        run.rect("実装").y >= bottom(&run.outline("dept")) - TOL,
        "実装 は設計部の枠の下"
    );
    run.assert_points_follow_route(a, "u7-nested-frame");
}

#[test]
fn aggregate_target_u7_two_joins_target_under_the_root() {
    // 実装 を 新機能 の真下 (全体の流れの列) に置き、2 つの枠の集約点からの線がそこへ入る
    let run = run(U7_TWO_JOINS);
    assert_aligned(
        run.cx("実装"),
        run.cx("新機能"),
        "実装 の中央の x は 新機能 の中央の x",
    );
    for (parent, group) in [("調査", "research"), ("設計", "design")] {
        let a = run.aggregate("実装", parent);
        let outline = run.outline(group);
        assert!(
            run.rect("実装").y >= bottom(&outline) - TOL,
            "実装 は {group} の枠の下"
        );
        let point = run.point(a);
        assert!(
            point[0] >= outline.x - TOL && point[0] <= right(&outline) + TOL,
            "{parent}/* の集約点は {group} の枠の中"
        );
        assert_aligned(
            point[0],
            run.cx(parent),
            &format!("{parent}/* の集約点は {parent} の列"),
        );
        let route = run.route(a);
        assert_point(
            *route.last().unwrap(),
            [run.cx("実装"), run.rect("実装").y],
            &format!("{parent}/* の線は 実装 の上の辺の中央へ入る"),
        );
        run.assert_points_follow_route(a, parent);
    }
}

#[test]
fn aggregate_target_u7_no_frame_lines_above_and_below_aligned() {
    // 枠のない集約: 新機能 → 設計 の縦の線と、集約点から 実装 への線が 1 本の縦の線にそろう
    let run = run(U7_NO_FRAME);
    let spine = run.cx("設計");
    assert_aligned(run.cx("新機能"), spine, "新機能 → 設計 は縦の線");
    let a = run.aggregate("実装", "設計");
    assert_eq!(run.result.aggregates[a].frame, None, "集約点を置く枠はない");
    assert_aligned(run.point(a)[0], spine, "集約点の x は 設計 の中央の x");
    assert_aligned(run.cx("実装"), spine, "実装 の中央の x は 設計 の中央の x");
    let route = run.route(a);
    assert_eq!(route.len(), 2, "route は 2 点");
    assert_aligned(route[1][0], route[0][0], "集約点からの 1 本は縦");
    for source in ["画面設計", "API設計", "DB設計"] {
        assert!(
            run.outline("build").y > bottom(&run.rect(source)) + TOL,
            "開発チームの枠は {source} より下"
        );
    }
    run.assert_points_follow_route(a, "u7-no-frame");
}

// ---- 直す 8: q/d001-nested-target ----

#[test]
fn aggregate_target_d001_nested_target_moves_after_common_parent() {
    // 入れ子の行き先 告知 も共通の親 (設計) の次の段へ動かし、集約点と 告知 を同じ縦の線に置く
    let run = run(D001_NESTED_TARGET);
    assert_eq!(
        run.layout_parent("告知"),
        "設計",
        "告知 の配置上の親は 設計"
    );
    assert_eq!(
        run.layout_parent("本番反映"),
        "公開",
        "本番反映 は 公開 の下のまま"
    );
    let design = run.outline("design");
    assert!(
        run.rect("告知").y >= bottom(&design) - TOL,
        "告知 は設計チームの枠の下"
    );
    let a = run.aggregate("告知", "設計");
    let column = run.cx("設計");
    assert_aligned(run.point(a)[0], column, "集約点の x は 設計 の中央の x");
    assert_aligned(run.cx("告知"), column, "告知 の中央の x は 設計 の中央の x");
    let route = run.route(a);
    assert_eq!(route.len(), 2, "route は 2 点");
    assert_aligned(route[1][0], route[0][0], "集約点からの 1 本は縦");
    run.assert_points_follow_route(a, "d001");
}

// ---- direction を書かない図 (may-change の形): 中と外がどちらも LR ----

#[test]
fn aggregate_target_no_direction_release_c_points_and_targets_on_the_row() {
    // 書かない release-c: 集約点は共通の親の下線の高さ、行き先の下線もその高さ (集約点からの 1 本は横)
    let run = run(&release(None, None, true));
    for (target, parent) in [("実装", "設計"), ("検証", "実装"), ("公開", "検証")] {
        let a = run.aggregate(target, parent);
        let row = run.underline_y(parent);
        assert_aligned(
            run.point(a)[1],
            row,
            &format!("{target} への集約点は {parent} の下線の高さ"),
        );
        assert_aligned(
            run.underline_y(target),
            row,
            &format!("{target} の下線は {parent} の下線の高さ"),
        );
        let route = run.route(a);
        assert_eq!(route.len(), 2, "{target}: route は 2 点");
        assert_aligned(
            route[1][1],
            route[0][1],
            &format!("{target}: 集約点からの 1 本は横"),
        );
        run.assert_points_follow_route(a, target);
    }
}

// ---- join も chain の枠もない図は 0.14.0 と同じ ----

// 旧経路の写し (tests/layout_no_direction.rs の old_path と同じ。loose の枠がある文書は使わない)
fn old_path(doc: &Doc) -> (Vec<Frame>, LayoutResult) {
    let options = LayoutOptions {
        direction: None,
        extra_spacing: None,
        ..LAYOUT_DEFAULTS
    };
    let graph = project(&doc.input).unwrap();
    let children_of = layout_children_of(&graph);
    let frames = compute_frames(&graph, &doc.groups, &doc.groups_of, &children_of);
    if frames.is_empty() {
        let result = layout_graph(
            &graph,
            Some(LayoutOptions {
                extra_spacing: Some(ExtraSpacing {
                    frames: Vec::new(),
                    rects: None,
                }),
                ..options
            }),
        )
        .unwrap();
        return (frames, result);
    }
    let blocks = frame_blocks(&graph, &frames, &children_of);
    assert!(blocks.loose.is_empty(), "loose の枠のない文書を使う");
    let spacing = frame_spacing(&[], None);
    let mut between = |upper: u32, lower: u32| spacing.between(upper, lower);
    let result = layout_graph_framed(
        &graph,
        Some(options),
        Some(&mut between),
        &children_of,
        &frames,
        &blocks,
    )
    .unwrap();
    (frames, result)
}

#[test]
fn aggregate_target_without_join_or_chain_frames_unchanged() {
    for (name, source) in [
        ("join も chain もない", NO_JOIN_NO_CHAIN.to_string()),
        (
            "chain が別々のグループの見出しをつなぐ (release)",
            release(None, None, false),
        ),
    ] {
        let run = run(&source);
        assert_eq!(run.doc.direction, None, "{name}: direction なし");
        assert!(run.result.aggregates.is_empty(), "{name}: 集約はない");
        assert!(run.result.node_directions.is_empty(), "{name}: 旧経路");
        let (frames, old) = old_path(&run.doc);
        let frames_now: Vec<Frame> = run
            .result
            .frames
            .iter()
            .map(|item| item.frame.clone())
            .collect();
        assert_eq!(frames_now, frames, "{name}: 枠は compute_frames のまま");
        let rects: IndexMap<u32, Rect> = old
            .nodes
            .iter()
            .map(|(id, placed)| (*id, placed.rect))
            .collect();
        assert_eq!(run.result.rects, rects, "{name}: rects");
        assert_eq!(run.result.edges, old.edges, "{name}: edges");
        assert_eq!(run.result.bounds, old.bounds, "{name}: bounds");
    }
}
