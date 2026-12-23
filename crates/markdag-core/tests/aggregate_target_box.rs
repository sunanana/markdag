// 行き先を動かすと行き先のいた枠が箱でなくなる集約は、その集約だけ前の置き方に戻す
// (関門「ユーザーが直した図をもう 1 度見る」2/7 の決定、2026-12-22。design.md 8.6 の 6)。
// 決まり:
//   集約の行き先 T を共通の親の次へ動かす (3.2 の 4、8.6 の 1) と、T をメンバーに含む描く枠のどれかが
//   動かす前は箱なのに動かしたあとは箱にできない (loose になる) とき、T は動かさない。
//   T の配置上の親は Markdown の親のまま、T の位置は錨にそろえず今の真ん中の決まりで置く。
//   集約の組と集約点は作り、集約点は 8.6 の 2 のまま (共通の親の線の点、枠の room の中)。route は [集約点, T の入る点]。
//   戻すのは T へ入る集約だけで、同じ図のほかの集約は今までどおり動かす。warning は出さない。
//   B-01 の形 (`設計/* --> 実装/統合`) では 統合 が 実装 の下に残り、開発チームの枠は根が 実装 1 つの箱になる。
// 期待は関係 (配置上の親、箱と loose、枠どうしの重なり、点の列) で書き、px は断定しない。そろう所は 1e-6、上下左右は 0.5。
// 入力の Markdown は records/gate-recheck-20261222/samples/b01-nested-target-frame.md と
// tools/samples/build/d001-nested-target.md の写しと、その変形。
// ノードの大きさは審判の harness と同じ疑似の値 (文字数 x 8 + 16、高さ 20 + 改行 x 14)。
// 関数名は `cargo test -p markdag-core --test aggregate_target_box` で走り、aggregate_target_box_ で始める。
use indexmap::IndexMap;
use markdag_core::layout::frames::LABEL_HEIGHT;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions};
use markdag_core::layout::pipeline::{
    DirectedStructure, LayoutDocumentResult, directed_structure, layout_document,
};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect, Severity,
};

const TOL: f64 = 0.5;
const EXACT: f64 = 1e-6;

// ---- 入力の組み立て ----

struct Doc {
    source: String,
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
        source: source.to_string(),
        input: LayoutInput {
            name: "aggregate-target-box".to_string(),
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

    fn label(&self, id: u32) -> String {
        self.labels[&id].clone()
    }

    fn structure(&self) -> DirectedStructure {
        directed_structure(&self.input, &self.groups, &self.groups_of, &self.options())
            .expect("向きつきの経路の構造を作れる")
    }

    // check の入口 (native::diagnose) の warning
    fn warnings(&self) -> Vec<String> {
        markdag_core::native::diagnose(&self.source, Default::default())
            .into_iter()
            .filter(|entry| entry.severity == Severity::Warning)
            .map(|entry| format!("{} {}", entry.code, entry.message))
            .collect()
    }
}

struct Run {
    doc: Doc,
    structure: DirectedStructure,
    result: LayoutDocumentResult,
}

fn run(source: &str) -> Run {
    let doc = doc(source);
    let structure = doc.structure();
    let result = layout_document(
        &doc.input,
        &doc.groups,
        &doc.groups_of,
        Some(doc.options()),
        None,
    )
    .expect("layout_document で配置できる");
    Run {
        doc,
        structure,
        result,
    }
}

impl Run {
    fn rect(&self, label: &str) -> Rect {
        self.result.rects[&self.doc.id(label)]
    }

    fn cx(&self, label: &str) -> f64 {
        center_x(&self.rect(label))
    }

    fn layout_parent(&self, label: &str) -> String {
        let parent = self.result.graph.layout_parent[&self.doc.id(label)];
        self.doc.label(parent)
    }

    fn structure_parent(&self, label: &str) -> String {
        let parent = self.structure.graph.layout_parent[&self.doc.id(label)];
        self.doc.label(parent)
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

    // 枠の outline にラベルの行を上に足した矩形 (描く枠が占める所)
    fn frame_area(&self, group: &str) -> Rect {
        let outline = self.outline(group);
        Rect {
            x: outline.x,
            y: outline.y - LABEL_HEIGHT,
            width: outline.width,
            height: outline.height + LABEL_HEIGHT,
        }
    }

    // 構造の描く枠の添字。この試験の文書ではグループごとに枠は 1 つ
    fn frame_index(&self, group: &str) -> usize {
        let found: Vec<usize> = self
            .structure
            .frames
            .iter()
            .enumerate()
            .filter(|(_, frame)| frame.group.id == group)
            .map(|(index, _)| index)
            .collect();
        assert_eq!(found.len(), 1, "グループ {group} の枠がちょうど 1 つ");
        found[0]
    }

    // 枠が箱で、根がちょうど roots のとき真。loose なら偽
    fn assert_box_with_roots(&self, group: &str, roots: &[&str]) {
        let index = self.frame_index(group);
        assert!(
            !self.structure.blocks.loose.contains(&index),
            "{group} の枠は loose でない"
        );
        let blocks: Vec<_> = self
            .structure
            .blocks
            .blocks
            .iter()
            .filter(|block| block.frame == index)
            .collect();
        assert_eq!(blocks.len(), 1, "{group} の枠は箱 1 つ");
        let names: Vec<String> = blocks[0]
            .roots
            .iter()
            .map(|id| self.doc.label(*id))
            .collect();
        assert_eq!(names, roots, "{group} の箱の根");
    }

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

    fn aggregate_frame_group(&self, aggregate: usize) -> Option<String> {
        self.result.aggregates[aggregate]
            .frame
            .map(|f| self.result.frames[f].frame.group.id.clone())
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
            let points = placed.points.as_ref().expect("集約した線は points を持つ");
            assert_eq!(
                points.len(),
                placed_aggregate.route.len() + 1,
                "{what}: points は route より 1 点多い"
            );
            for (k, point) in placed_aggregate.route.iter().enumerate() {
                assert_point(
                    points[k + 1],
                    *point,
                    &format!("{what}: points[{}] は route[{k}]", k + 1),
                );
            }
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

// 2 つの矩形が重ならない (辺が接するのは 0.5 まで許す)
fn assert_apart(a: &Rect, b: &Rect, what: &str) {
    let apart = right(a) <= b.x + TOL
        || right(b) <= a.x + TOL
        || bottom(a) <= b.y + TOL
        || bottom(b) <= a.y + TOL;
    assert!(apart, "{what}: {a:?} と {b:?} が重なる");
}

fn assert_inside(point: [f64; 2], rect: &Rect, what: &str) {
    assert!(
        point[0] >= rect.x - TOL
            && point[0] <= right(rect) + TOL
            && point[1] >= rect.y - TOL
            && point[1] <= bottom(rect) + TOL,
        "{what}: {point:?} が {rect:?} の中にない"
    );
}

// ---- 見本の Markdown ----

// records/gate-recheck-20261222/samples/b01-nested-target-frame.md の写し (設計のレビュー B-01 の入力と同じ)
const B01_NESTED_TARGET_FRAME: &str = "---
title: 入れ子の行き先への join (枠あり)
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装/統合
    groups:
        design:
            label: 設計チーム
            boundary: true
        build:
            label: 開発チーム
            boundary: true
---

# 入れ子の行き先への join

## 設計 %design
### 画面設計
### API設計

## 実装 %build
### 統合
### 単体
";

// tools/samples/build/d001-nested-target.md の写し (行き先 告知 はどの描く枠にもいない)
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

// d001 の変形: 行き先 告知 だけをメンバーにする枠がある (動かしても根は 告知 1 つで箱のまま)
const D001_TARGET_OWN_FRAME: &str = "---
title: 行き先だけを囲む枠
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 公開/告知
    groups:
        design:
            label: 設計チーム
            boundary: true
        notice:
            label: 告知チーム
            boundary: true
---

# 新機能

## 設計 %design
### 画面設計
### API設計

## 実装
### 一覧画面

## 公開
### 告知 %notice
### 本番反映
";

// 同じ図に 2 つの集約: 設計/* --> 実装/統合 は戻し (開発チームの枠が箱でなくなる)、
// 調査/* --> 公開/告知 は動かす (告知 はどの描く枠にもいない)
const MIXED_TWO_JOINS: &str = "---
title: 戻す集約と動かす集約
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装/統合
            - 調査/* --> 公開/告知
    groups:
        research:
            label: 調査チーム
            boundary: true
        design:
            label: 設計チーム
            boundary: true
        build:
            label: 開発チーム
            boundary: true
---

# 新機能

## 調査 %research
### 市場
### 競合

## 設計 %design
### 画面設計
### API設計

## 実装 %build
### 統合
### 単体

## 公開
### 告知
### 本番反映
";

fn without_diagram_direction(source: &str) -> String {
    let replaced = source.replacen("    direction: TB\n", "", 1);
    assert_ne!(replaced, source, "direction: TB の行を消せた");
    replaced
}

fn with_build_direction(source: &str, direction: &str) -> String {
    let from = "            label: 開発チーム\n            boundary: true\n";
    let to = format!("{from}            direction: {direction}\n");
    let replaced = source.replacen(from, &to, 1);
    assert_ne!(replaced, source, "開発チームに direction を足せた");
    replaced
}

// ---- B-01: 戻す ----

#[test]
fn aggregate_target_box_b01_target_stays_under_its_markdown_parent() {
    let run = run(B01_NESTED_TARGET_FRAME);
    assert_eq!(
        run.structure_parent("統合"),
        "実装",
        "構造: 統合 の配置上の親は 実装 のまま"
    );
    assert_eq!(
        run.layout_parent("統合"),
        "実装",
        "結果: 統合 の配置上の親は 実装 のまま"
    );
    assert_eq!(run.layout_parent("単体"), "実装", "単体 は 実装 の下");
    let a = run.aggregate("統合", "設計");
    assert_eq!(
        run.result.aggregates[a].sources,
        vec![run.doc.id("画面設計"), run.doc.id("API設計")],
        "集約の組は作る (元の項目は 画面設計 と API設計)"
    );
}

#[test]
fn aggregate_target_box_b01_build_frame_is_one_box() {
    let run = run(B01_NESTED_TARGET_FRAME);
    run.assert_box_with_roots("build", &["実装"]);
    run.assert_box_with_roots("design", &["設計"]);
}

#[test]
fn aggregate_target_box_b01_frames_do_not_overlap() {
    let run = run(B01_NESTED_TARGET_FRAME);
    assert_apart(
        &run.frame_area("build"),
        &run.frame_area("design"),
        "開発チームの枠 (ラベルの行を含む) と設計チームの枠",
    );
    let design = run.frame_area("design");
    for label in ["実装", "統合", "単体"] {
        assert_apart(
            &run.rect(label),
            &design,
            &format!("{label} は設計チームの枠の外"),
        );
    }
}

#[test]
fn aggregate_target_box_b01_point_on_the_common_parent_column_and_route_into_target() {
    // 集約点は 8.6 の 2 のまま: 設計 へ入る線の延長上 (設計 の中央の x)、設計チームの枠の room の中。
    // 集約点からの 1 本は 統合 の上の辺の中央へ入る
    let run = run(B01_NESTED_TARGET_FRAME);
    let a = run.aggregate("統合", "設計");
    assert_eq!(
        run.aggregate_frame_group(a),
        Some("design".to_string()),
        "集約点の枠は設計チーム"
    );
    let point = run.point(a);
    assert_aligned(point[0], run.cx("設計"), "集約点の x は 設計 の中央の x");
    assert_inside(point, &run.outline("design"), "集約点は設計チームの枠の中");
    for source in ["画面設計", "API設計"] {
        assert!(
            point[1] > bottom(&run.rect(source)) - TOL,
            "集約点は {source} より下"
        );
    }
    let route = run.route(a);
    assert_eq!(route.len(), 2, "route は 2 点 (中と外が TB)");
    assert_point(
        route[1],
        [run.cx("統合"), run.rect("統合").y],
        "route の終わりは 統合 の上の辺の中央",
    );
    assert!(
        run.rect("統合").y >= bottom(&run.outline("design")) - TOL,
        "統合 は設計チームの枠の下 (深さの制約はそのまま)"
    );
    run.assert_points_follow_route(a, "b01");
}

#[test]
fn aggregate_target_box_b01_no_warning() {
    let d = doc(B01_NESTED_TARGET_FRAME);
    assert!(
        d.warnings().is_empty(),
        "戻しても warning を出さない: {:?}",
        d.warnings()
    );
}

#[test]
fn aggregate_target_box_b01_build_direction_takes_effect_without_warning() {
    // 開発チームが箱になるので、開発チームに書いた direction は効き、効かない direction の warning も出ない
    let source = with_build_direction(B01_NESTED_TARGET_FRAME, "LR");
    let d = doc(&source);
    assert!(
        d.warnings().is_empty(),
        "開発チームに direction: LR を書いても warning を出さない: {:?}",
        d.warnings()
    );
    let run = run(&source);
    run.assert_box_with_roots("build", &["実装"]);
    for label in ["実装", "統合", "単体"] {
        assert_eq!(
            run.result.node_directions.get(&run.doc.id(label)),
            Some(&Direction::Lr),
            "{label} は開発チームの範囲 (LR)"
        );
    }
}

#[test]
fn aggregate_target_box_b01_without_diagram_direction_also_reverts() {
    // direction を書かない図の集約 (8.1) でも同じ決まり
    let source = without_diagram_direction(B01_NESTED_TARGET_FRAME);
    let run = run(&source);
    assert_eq!(
        run.layout_parent("統合"),
        "実装",
        "統合 の配置上の親は 実装 のまま"
    );
    run.assert_box_with_roots("build", &["実装"]);
    assert_apart(
        &run.frame_area("build"),
        &run.frame_area("design"),
        "開発チームの枠と設計チームの枠",
    );
    assert!(doc(&source).warnings().is_empty(), "warning を出さない");
}

// ---- 枠が箱のままなら今までどおり動かす (退行の確かめ) ----

#[test]
fn aggregate_target_box_d001_target_without_frame_still_moves() {
    let run = run(D001_NESTED_TARGET);
    assert_eq!(
        run.layout_parent("告知"),
        "設計",
        "告知 の配置上の親は 設計"
    );
    let a = run.aggregate("告知", "設計");
    let column = run.cx("設計");
    assert_aligned(run.point(a)[0], column, "集約点の x は 設計 の中央の x");
    assert_aligned(run.cx("告知"), column, "告知 の中央の x は 設計 の中央の x");
    let route = run.route(a);
    assert_eq!(route.len(), 2, "route は 2 点");
    assert_aligned(route[1][0], route[0][0], "集約点からの 1 本は縦");
}

#[test]
fn aggregate_target_box_target_own_frame_stays_a_box_and_moves() {
    // 告知 だけの枠は、動かしても根が 告知 1 つの箱のまま → 動かす
    let run = run(D001_TARGET_OWN_FRAME);
    assert_eq!(
        run.layout_parent("告知"),
        "設計",
        "告知 の配置上の親は 設計"
    );
    run.assert_box_with_roots("notice", &["告知"]);
    let a = run.aggregate("告知", "設計");
    let column = run.cx("設計");
    assert!(
        same(run.point(a)[0], column),
        "集約点の x は 設計 の中央の x"
    );
    assert!(
        same(run.cx("告知"), column),
        "告知 の中央の x は 設計 の中央の x"
    );
    assert!(warnings_empty(D001_TARGET_OWN_FRAME), "warning を出さない");
}

fn warnings_empty(source: &str) -> bool {
    doc(source).warnings().is_empty()
}

// ---- 戻すのは該当の集約だけ ----

#[test]
fn aggregate_target_box_mixed_reverts_only_the_breaking_aggregate() {
    let run = run(MIXED_TWO_JOINS);
    // 調査/* --> 公開/告知 は動かす (実装の前にも通る半分を先に見る)
    assert_eq!(
        run.layout_parent("告知"),
        "調査",
        "告知 の配置上の親は 調査"
    );
    let a = run.aggregate("告知", "調査");
    let column = run.cx("調査");
    assert_aligned(run.point(a)[0], column, "集約点の x は 調査 の中央の x");
    assert_aligned(run.cx("告知"), column, "告知 の中央の x は 調査 の中央の x");
    let route = run.route(a);
    assert_eq!(route.len(), 2, "route は 2 点");
    assert_aligned(route[1][0], route[0][0], "集約点からの 1 本は縦");
    assert!(
        run.rect("告知").y >= bottom(&run.outline("research")) - TOL,
        "告知 は調査チームの枠の下"
    );
    // 設計/* --> 実装/統合 は戻す
    assert_eq!(
        run.layout_parent("統合"),
        "実装",
        "統合 の配置上の親は 実装 のまま"
    );
    run.assert_box_with_roots("build", &["実装"]);
    for other in ["design", "research"] {
        assert_apart(
            &run.frame_area("build"),
            &run.frame_area(other),
            &format!("開発チームの枠と {other} の枠"),
        );
    }
    assert!(warnings_empty(MIXED_TWO_JOINS), "warning を出さない");
}
