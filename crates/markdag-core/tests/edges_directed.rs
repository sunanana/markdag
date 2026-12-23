// 線の端と集約の経路、TS へ渡す値 (段 5 の確かめること。design.md 3.5、7.1、8.4、15.5)。
// direction を書いた図の PlacedEdge は、両端を含むいちばん内側の範囲の向き (direction) を持ち、
// TB なら始点の下線の中央から終点の上の辺の中央へ、LR なら今と同じ下線の右端から下線の左端へ結ぶ。
// 集約した線だけは例外で、向きは集約点のいる範囲の向き (inner) になり、points は [始点の端, 集約点, route の 2 点目以降]。
// PlacedAggregate の route は集約点から行き先の入る点までで、inner と outer の組で 3 つの形 (C-6〜C-8) になる。
// 期待は関係 (端がノードの矩形のどの辺のどこにあるか、点の数、点どうしの上下左右) で書き、px は断定しない。許容は 0.5。
// 下線の高さは今の線の端の式 (矩形の下の辺 + そのノードの深さの線の太さ / 2) で、矩形と線の太さの式から求める。
// direction を書かない図は 0.14.0 と同じ値で、JSON に新しい欄 (direction、aggregate、nodeDirections、aggregates、room) が出ない。
// 入力の Markdown は見本 (design/samples/) と設計のレビューの入力 (A-04、A-08、A-13) を写したもの。
// 関数名は `cargo test -p markdag-core edges_directed` で選ばれるよう edges_directed_15_5_ で始め、15.5 の項目を名前に入れる。
#[path = "judge_harness.rs"]
mod judge_harness;
#[path = "judge_shape.rs"]
mod judge_shape;

use std::fs;
use std::path::Path;

use indexmap::{IndexMap, IndexSet};
use markdag_core::layout::frames::compute_frames;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions, layout_children_of};
use markdag_core::layout::pipeline::{
    DirectedLayout, DirectedStructure, LayoutDocumentResult, directed_structure, layout_directed,
    layout_document, uses_directions,
};
use markdag_core::layout::project::project;
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, LayoutInputRelation,
    ParsedDocument, Rect, Severity,
};
use serde_json::Value;

const TOL: f64 = 0.5;
// 上から下の範囲で開閉の丸を持つノードから下へ出る線は、下線の中央の下に下げた開閉の丸 (半径 6、中心を半径の 0.7 倍下げる) の
// 下の端から出る (2026-12-21 作った図を見る 1/18。deviations.md の FX1-01)
const FOLD_EXIT_DROP: f64 = 6.0 * 0.7 + 6.0;

// ---- 入力の組み立て ----

struct Doc {
    input: LayoutInput,
    groups: Vec<GroupDef>,
    groups_of: IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
    // ノードの id → 1 行目の文字 (refText)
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
    assert!(
        errors.is_empty(),
        "文書に error がある: {errors:?}\n{source}"
    );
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
            name: "edges-directed".to_string(),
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

    // 公開の入口 (wasm の layout_document と同じ関数) の結果
    fn document(&self) -> LayoutDocumentResult {
        layout_document(
            &self.input,
            &self.groups,
            &self.groups_of,
            Some(self.options()),
            None,
        )
        .expect("layout_document で配置できる")
    }
}

// 配置まで済んだ向きつきの文書。座標の問い合わせはここから
struct Run {
    doc: Doc,
    layout: DirectedLayout,
}

fn run(source: &str) -> Run {
    let doc = doc(source);
    assert!(
        uses_directions(&doc.groups, &doc.options()),
        "向きつきの経路に入る文書"
    );
    let layout = layout_directed(&doc.input, &doc.groups, &doc.groups_of, &doc.options())
        .expect("向きつきの経路で配置できる");
    Run { doc, layout }
}

impl Run {
    fn structure(&self) -> &DirectedStructure {
        &self.layout.structure
    }

    fn result(&self) -> &LayoutDocumentResult {
        &self.layout.result
    }

    fn rect_of(&self, id: u32) -> Rect {
        self.result().rects[&id]
    }

    fn rect(&self, label: &str) -> Rect {
        self.rect_of(self.doc.id(label))
    }

    // 下線の高さ (今の線の端の式: 矩形の下の辺 + そのノードの深さの線の太さ / 2)
    fn underline_y_of(&self, id: u32) -> f64 {
        let depth = self
            .result()
            .graph
            .nodes
            .iter()
            .find(|node| node.id == id)
            .expect("見えているノード")
            .depth;
        bottom(&self.rect_of(id)) + self.doc.options().line_width.at(depth) / 2.0
    }

    // 線が出る点 (7.1): LR は下線の右端、TB は下線の中央。TB で始点が上から下の範囲にいて開閉の丸を持てば、丸の下の端
    fn exit_of(&self, id: u32, direction: Direction) -> [f64; 2] {
        let rect = self.rect_of(id);
        let y = self.underline_y_of(id);
        match direction {
            Direction::Lr => [right(&rect), y],
            Direction::Tb => [center_x(&rect), y + self.fold_drop_of(id)],
        }
    }

    // 始点が上から下の範囲にいて開閉の丸を持つ (閉じているか、見えている子がいる) なら FOLD_EXIT_DROP、ほかは 0
    fn fold_drop_of(&self, id: u32) -> f64 {
        let nodes = &self.result().graph.nodes;
        let has_fold = nodes
            .iter()
            .any(|node| (node.id == id && node.folded) || node.tree_parent == Some(id));
        if has_fold && self.result().node_directions.get(&id) == Some(&Direction::Tb) {
            FOLD_EXIT_DROP
        } else {
            0.0
        }
    }

    // 線が入る点 (7.1): LR は下線の左端、TB は上の辺の中央
    fn entry_of(&self, id: u32, direction: Direction) -> [f64; 2] {
        let rect = self.rect_of(id);
        match direction {
            Direction::Lr => [rect.x, self.underline_y_of(id)],
            Direction::Tb => [center_x(&rect), rect.y],
        }
    }

    // 始点と終点の 1 行目の文字で線を引く (結果の edges の添字)。ちょうど 1 本
    fn edge_between(&self, source: &str, target: &str) -> usize {
        let (s, t) = (self.doc.id(source), self.doc.id(target));
        let found: Vec<usize> = self
            .result()
            .edges
            .iter()
            .enumerate()
            .filter(|(_, placed)| placed.edge.source == s && placed.edge.target == t)
            .map(|(index, _)| index)
            .collect();
        assert_eq!(found.len(), 1, "{source} → {target} の線がちょうど 1 本");
        found[0]
    }

    // グループの枠の添字 (frames の添字)。この試験の手書きの文書ではグループごとに枠は 1 つ
    fn frame(&self, group: &str) -> usize {
        let found: Vec<usize> = self
            .result()
            .frames
            .iter()
            .enumerate()
            .filter(|(_, entry)| entry.frame.group.id == group)
            .map(|(index, _)| index)
            .collect();
        assert_eq!(found.len(), 1, "グループ {group} の枠がちょうど 1 つ");
        found[0]
    }

    fn outline_of(&self, frame: usize) -> Rect {
        self.result().frames[frame]
            .outline
            .expect("枠の outline がある")
    }

    // 行き先の 1 行目の文字で PlacedAggregate を引く (aggregates の添字)
    fn aggregate_to(&self, target: &str) -> usize {
        let id = self.doc.id(target);
        let found: Vec<usize> = self
            .result()
            .aggregates
            .iter()
            .enumerate()
            .filter(|(_, aggregate)| aggregate.target == id)
            .map(|(index, _)| index)
            .collect();
        assert_eq!(found.len(), 1, "「{target}」への集約がちょうど 1 つ");
        found[0]
    }

    // 範囲の向き
    fn range_direction(&self, range: usize) -> Direction {
        self.structure().ranges.ranges[range].direction
    }

    // 範囲 r の祖先の範囲 (自身を先頭に、図全体へ向かって)
    fn range_chain(&self, mut range: usize) -> Vec<usize> {
        let ranges = &self.structure().ranges.ranges;
        let mut chain = vec![range];
        while let Some(parent) = ranges[range].parent {
            chain.push(parent);
            range = parent;
        }
        chain
    }

    // 2 つの範囲を含むいちばん内側の範囲
    fn common_range(&self, a: usize, b: usize) -> usize {
        let of_b = self.range_chain(b);
        *self
            .range_chain(a)
            .iter()
            .find(|range| of_b.contains(range))
            .expect("図全体 (0 番) はどの範囲も含む")
    }

    // 線の向き (7.1): 両端を含むいちばん内側の範囲の向き
    fn edge_range_direction(&self, source: u32, target: u32) -> Direction {
        let range_of = &self.structure().ranges.range_of;
        self.range_direction(self.common_range(range_of[&source], range_of[&target]))
    }

    // source → target が、兄弟の親から親を含まない箱 (根が 2 つ以上) の根へ入る木の線で、箱が外と違う向きの範囲なら、その向き
    fn sibling_box_direction(
        &self,
        source: u32,
        target: u32,
        placed: &markdag_core::layout::layout::PlacedEdge,
    ) -> Option<Direction> {
        if placed.edge.kind != markdag_core::layout::project::VisibleEdgeKind::Tree {
            return None;
        }
        let boxes = &self.structure().boxes;
        let block = boxes.blocks.blocks.iter().find(|block| {
            block.roots.len() >= 2 && block.parent == Some(source) && block.roots.contains(&target)
        })?;
        let range = boxes
            .ranges
            .ranges
            .iter()
            .find(|range| range.frame == Some(block.frame))?;
        let outer = boxes.ranges.ranges[range.parent?].direction;
        (range.direction != outer).then_some(range.direction)
    }

    // frames の添字 → その枠の範囲の添字
    fn range_of_frame(&self, frame: usize) -> usize {
        self.structure()
            .ranges
            .ranges
            .iter()
            .position(|range| range.frame == Some(frame))
            .expect("箱にした枠は範囲になる")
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

fn same_point(a: [f64; 2], b: [f64; 2]) -> bool {
    same(a[0], b[0]) && same(a[1], b[1])
}

fn contains_point(outer: &Rect, point: [f64; 2]) -> bool {
    point[0] >= outer.x - TOL
        && point[0] <= right(outer) + TOL
        && point[1] >= outer.y - TOL
        && point[1] <= bottom(outer) + TOL
}

fn assert_point(actual: [f64; 2], expected: [f64; 2], what: &str) {
    assert!(
        same_point(actual, expected),
        "{what}: {actual:?} が {expected:?} と同じでない"
    );
}

// 結果の edges の添字のうち、集約に入る線
fn aggregated_edges(result: &LayoutDocumentResult) -> Vec<usize> {
    result
        .edges
        .iter()
        .enumerate()
        .filter(|(_, placed)| placed.aggregate.is_some())
        .map(|(index, _)| index)
        .collect()
}

// ---- 見本の Markdown (design/samples/ の写し。tests/layout_ranges.rs と同じ組み立て) ----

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

const STEPS_BODY: &str = "# リリース作業の手順

## ブランチを切る %dev
## 変更を入れる %dev
## レビューを受ける %dev

## ビルドする %ci
## 単体テスト %ci
## 結合テスト %ci

## ステージングに出す %release
## 動作確認 %release
## 本番に出す %release
";

const COLORS: [&str; 3] = ["#3B7DD8", "#8A5FC2", "#E0A100"];

fn groups_yaml(source: &mut String, groups: [(&str, &str); 3], group_direction: Option<&str>) {
    source.push_str("    groups:\n");
    for ((id, label), color) in groups.into_iter().zip(COLORS) {
        source.push_str(&format!(
            "        {id}:\n            label: {label}\n            color: \"{color}\"\n            boundary: true\n"
        ));
        if let Some(value) = group_direction {
            source.push_str(&format!("            direction: {value}\n"));
        }
    }
}

// 見本 release*.md。direction が None なら direction を書かない release.md (と -c の形の書かない版)。
// joins が真なら -c の形 (設計/* --> 実装 などの join)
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
    groups_yaml(
        &mut source,
        [
            ("design", "設計チーム"),
            ("build", "開発チーム"),
            ("qa", "品質保証"),
        ],
        group_direction,
    );
    source.push_str("---\n\n");
    source.push_str(RELEASE_BODY);
    source
}

// 見本 steps*.md。direction が None なら direction を書かない steps.md
fn steps(direction: Option<&str>, group_direction: Option<&str>) -> String {
    let mut source = "---\ntitle: リリース作業の手順\nmarkdag:\n".to_string();
    if let Some(value) = direction {
        source.push_str(&format!("    direction: {value}\n"));
    }
    source.push_str(
        "    relations:\n        chain:\n            - ブランチを切る --> 変更を入れる --> レビューを受ける --> ビルドする --> 単体テスト --> 結合テスト --> ステージングに出す --> 動作確認 --> 本番に出す\n",
    );
    groups_yaml(
        &mut source,
        [("dev", "開発"), ("ci", "CI"), ("release", "リリース")],
        group_direction,
    );
    source.push_str("---\n\n");
    source.push_str(STEPS_BODY);
    source
}

// design.md 11 章の見本の 9 個 (名前は見本のファイル名)
fn samples() -> Vec<(&'static str, String)> {
    vec![
        ("release-tb.md", release(Some("TB"), None, false)),
        ("release-tb-lr.md", release(Some("TB"), Some("LR"), false)),
        ("release-lr-tb.md", release(Some("LR"), Some("TB"), false)),
        ("steps-tb.md", steps(Some("TB"), None)),
        ("steps-tb-lr.md", steps(Some("TB"), Some("LR"))),
        ("steps-lr-tb.md", steps(Some("LR"), Some("TB"))),
        ("release-tb-c.md", release(Some("TB"), None, true)),
        ("release-tb-lr-c.md", release(Some("TB"), Some("LR"), true)),
        ("release-lr-tb-c.md", release(Some("LR"), Some("TB"), true)),
    ]
}

// ---- 設計のレビューの入力 (records/design-review-a.md の同じ番号の節の写し) ----

// A-04: 元の項目が向きの違う内側の枠 (部品、LR) にいて、集約点は外の枠 (設計チーム、TB)
const INNER_FRAME_SOURCES_A04: &str = "---
title: 向きの違う内側の枠から集約する
markdag:
    direction: LR
    relations:
        join:
            - 設計/* --> 実装
    groups:
        design:
            label: 設計チーム
            boundary: true
            direction: TB
        parts:
            label: 部品
            boundary: true
            direction: LR
            members:
                - 設計/*
---

# 新機能

## 設計 %design
### 画面設計
### API設計
### DB設計

## 実装
";

// A-08: 行き先が箱の出口に置けず後戻りする (図全体 TB、設計チームの枠 LR)
const FALLBACK_TARGET_A08: &str = "---
title: 出口に置けず後戻りする行き先
markdag:
    direction: TB
    relations:
        chain:
            - 告知 --> 調整/日程
        join:
            - 設計/* --> 告知
    groups:
        design:
            label: 設計チーム
            boundary: true
            direction: LR
---

# 新機能

## 設計 %design
### 画面設計
### API設計

## 調整 %design
### 日程

## 告知
";

// A-13: 行き先だけが上から下の枠の中 (図全体の direction は書かない。集約の frame は None)
const TARGET_ONLY_IN_TB_FRAME_A13: &str = "---
title: 行き先だけが上から下の枠の中
markdag:
    relations:
        join:
            - 設計/* --> 実装
    groups:
        build:
            label: 開発チーム
            boundary: true
            direction: TB
---

# 新機能

## 設計
### 画面設計
### API設計

## 実装 %build
### フロントエンド
### バックエンド
";

fn review_inputs() -> Vec<(&'static str, &'static str)> {
    vec![
        ("A-04", INNER_FRAME_SOURCES_A04),
        ("A-08", FALLBACK_TARGET_A08),
        ("A-13", TARGET_ONLY_IN_TB_FRAME_A13),
    ]
}

// ---- 線の向きと端 (7.1) ----

#[test]
fn edges_directed_15_5_release_tb_edge_from_bottom_center_to_top_center() {
    // release-tb.md: 要件定義 → 設計 は TB。source = (要件定義 の中央の x, 下線の y)、target = (設計 の中央の x, 設計 の上の辺)
    let run = run(&release(Some("TB"), None, false));
    let placed = &run.result().edges[run.edge_between("要件定義", "設計")];
    assert_eq!(placed.direction, Some(Direction::Tb));
    let source = run.rect("要件定義");
    let target = run.rect("設計");
    assert_point(
        placed.source,
        [
            center_x(&source),
            run.underline_y_of(run.doc.id("要件定義")),
        ],
        "source は 要件定義 の下線の中央",
    );
    assert!(
        placed.source[1] >= bottom(&source) - TOL,
        "source の y は 要件定義 の下の辺より上でない"
    );
    assert_point(
        placed.target,
        [center_x(&target), target.y],
        "target は 設計 の上の辺の中央 (矢じりの手前の空きを含めない)",
    );
    assert_eq!(placed.aggregate, None, "chain の線は集約しない");
}

#[test]
fn edges_directed_15_5_release_tb_lr_lr_edge_keeps_underline_ends() {
    // release-tb-lr.md の 設計 → 画面設計 (設計チームの枠の中、LR): source は下線の右端、target は下線の左端 (今の式)
    let run = run(&release(Some("TB"), Some("LR"), false));
    let placed = &run.result().edges[run.edge_between("設計", "画面設計")];
    assert_eq!(placed.direction, Some(Direction::Lr));
    let source = run.rect("設計");
    let target = run.rect("画面設計");
    assert_point(
        placed.source,
        [right(&source), run.underline_y_of(run.doc.id("設計"))],
        "source は 設計 の下線の右端",
    );
    assert_point(
        placed.target,
        [target.x, run.underline_y_of(run.doc.id("画面設計"))],
        "target は 画面設計 の下線の左端",
    );
}

#[test]
fn edges_directed_15_5_cross_frame_edges_use_outer_range_direction() {
    // steps-tb-lr.md の レビューを受ける → ビルドする は TB (外の範囲)。steps-lr-tb.md の 結合テスト → ステージングに出す は LR
    let tb = run(&steps(Some("TB"), Some("LR")));
    let placed = &tb.result().edges[tb.edge_between("レビューを受ける", "ビルドする")];
    assert_eq!(placed.direction, Some(Direction::Tb));
    let source = tb.rect("レビューを受ける");
    let target = tb.rect("ビルドする");
    assert_point(
        placed.source,
        [
            center_x(&source),
            tb.underline_y_of(tb.doc.id("レビューを受ける")),
        ],
        "steps-tb-lr: source は下線の中央",
    );
    assert_point(
        placed.target,
        [center_x(&target), target.y],
        "steps-tb-lr: target は上の辺の中央",
    );

    let lr = run(&steps(Some("LR"), Some("TB")));
    let placed = &lr.result().edges[lr.edge_between("結合テスト", "ステージングに出す")];
    assert_eq!(placed.direction, Some(Direction::Lr));
    let source = lr.rect("結合テスト");
    let target = lr.rect("ステージングに出す");
    assert_point(
        placed.source,
        [right(&source), lr.underline_y_of(lr.doc.id("結合テスト"))],
        "steps-lr-tb: source は下線の右端",
    );
    assert_point(
        placed.target,
        [target.x, lr.underline_y_of(lr.doc.id("ステージングに出す"))],
        "steps-lr-tb: target は下線の左端",
    );
}

#[test]
fn edges_directed_15_5_every_edge_follows_innermost_common_range() {
    // 見本 9 個とレビューの入力: 向きつきの経路ではすべての線に direction が入る。
    // 集約しない線の向きは両端を含むいちばん内側の範囲の向きで、端は 7.1 の式。
    // 集約した線の向きは集約点のいる範囲の向き (inner) で、source は inner の向きの出る点
    let mut inputs: Vec<(String, String)> = samples()
        .into_iter()
        .map(|(name, source)| (name.to_string(), source))
        .collect();
    inputs.extend(
        review_inputs()
            .into_iter()
            .map(|(name, source)| (name.to_string(), source.to_string())),
    );
    let (mut plain, mut aggregated) = (0, 0);
    for (name, source) in inputs {
        let run = run(&source);
        let result = run.result();
        assert_eq!(
            result.edges.len(),
            result.graph.edges.len(),
            "{name}: 見えている線ごとに PlacedEdge が 1 つ"
        );
        for (index, placed) in result.edges.iter().enumerate() {
            assert_eq!(
                placed.edge, result.graph.edges[index],
                "{name}: edges は graph.edges と同じ順"
            );
            let (s, t) = (placed.edge.source, placed.edge.target);
            let label = format!("{name}: {} → {}", run.doc.labels[&s], run.doc.labels[&t]);
            let direction = placed
                .direction
                .unwrap_or_else(|| panic!("{label}: direction がない"));
            match placed.aggregate {
                None => {
                    plain += 1;
                    assert_eq!(
                        direction,
                        run.edge_range_direction(s, t),
                        "{label}: 向きは両端を含むいちばん内側の範囲の向き"
                    );
                    // 兄弟の親から親を含まない箱 (根が 2 つ以上、外と違う向き) の根へ入る木の線 (関門 9/13 の答え b。
                    // deviations.md の P9-27): 外の向きで出て、箱の向きで入る (上から下の箱は上の辺の中央、左から右の箱は
                    // 左の辺の下の端)。points は [出る点, 入口, 角, 入る点]
                    if let Some(inner) = run.sibling_box_direction(s, t, placed) {
                        let rect = run.rect_of(t);
                        let target = match inner {
                            Direction::Tb => [center_x(&rect), rect.y],
                            Direction::Lr => [rect.x, bottom(&rect)],
                        };
                        assert_point(placed.source, run.exit_of(s, direction), &label);
                        assert_point(placed.target, target, &label);
                        let points = placed.points.as_ref().expect("points がある");
                        assert_eq!(points.len(), 4, "{label}: points は 4 点");
                        assert_point(points[0], placed.source, &label);
                        assert_point(points[3], placed.target, &label);
                        continue;
                    }
                    // 上へ戻る線 (7.1、2026-12-22 作った図を見る 9/18): 始点の上の辺の中央から、終点の出る点へ下から入る
                    let (source, target) = if direction == Direction::Tb
                        && bottom(&run.rect_of(t)) < run.rect_of(s).y
                    {
                        let rect = run.rect_of(s);
                        ([center_x(&rect), rect.y], run.exit_of(t, direction))
                    } else {
                        (run.exit_of(s, direction), run.entry_of(t, direction))
                    };
                    assert_point(placed.source, source, &label);
                    assert_point(placed.target, target, &label);
                }
                Some(a) => {
                    aggregated += 1;
                    let aggregate = &result.aggregates[a];
                    assert!(
                        aggregate.edges.contains(&index),
                        "{label}: aggregate の添字の集約が、この線を edges に持つ"
                    );
                    assert_eq!(
                        direction, aggregate.inner,
                        "{label}: 集約した線の向きは inner"
                    );
                    assert_point(
                        placed.source,
                        run.exit_of(s, aggregate.inner),
                        &format!("{label}: source は inner の向きの出る点"),
                    );
                }
            }
        }
    }
    assert!(plain > 0 && aggregated > 0, "両方の線を確かめた");
}

// ---- 集約した線の points と route の形 (A-10、B-04、8.4) ----

#[test]
fn edges_directed_15_5_release_tb_c_c6_points_three_route_two() {
    // release-tb-c.md: aggregates 3 つ。まとめた PlacedEdge の points = [始点, 集約点, 行き先の入る点] (3 点)。route は 2 点 (C-6)
    let run = run(&release(Some("TB"), None, true));
    let result = run.result();
    assert_eq!(result.aggregates.len(), 3, "集約は 3 つ");
    for (target, group) in [("実装", "design"), ("検証", "build"), ("公開", "qa")] {
        let a = run.aggregate_to(target);
        let aggregate = &result.aggregates[a];
        assert_eq!(
            aggregate.frame,
            Some(run.frame(group)),
            "{target}: 枠 {group}"
        );
        assert_eq!(
            (aggregate.inner, aggregate.outer),
            (Direction::Tb, Direction::Tb),
            "{target}: C-6 は TB / TB"
        );
        assert_eq!(aggregate.route.len(), 2, "{target}: route は 2 点");
        assert_point(aggregate.route[0], aggregate.point, "route の始めは集約点");
        assert_point(
            aggregate.route[1],
            run.entry_of(aggregate.target, Direction::Tb),
            &format!("{target}: route の終わりは行き先の上の辺の中央"),
        );
        for &index in &aggregate.edges {
            let placed = &result.edges[index];
            assert_eq!(placed.aggregate, Some(a));
            let points = placed.points.as_ref().expect("集約した線は points を持つ");
            assert_eq!(points.len(), 3, "{target}: points は 3 点");
            assert_point(points[0], placed.source, "points の始めは source");
            assert_point(points[1], aggregate.point, "points の 2 点目は集約点");
            assert_point(
                points[2],
                aggregate.route[1],
                "points の終わりは行き先の入る点",
            );
            assert_eq!(placed.direction, Some(Direction::Tb), "C-6 の元の線は TB");
        }
    }
}

// C-7 と C-8 の共通: まとめた PlacedEdge の points は 5 点で、points[1] が集約点、points[1..] が route と同じ
fn assert_five_points_follow_route(run: &Run, a: usize, what: &str) {
    let result = run.result();
    let aggregate = &result.aggregates[a];
    assert_eq!(aggregate.route.len(), 4, "{what}: route は 4 点");
    assert_point(aggregate.route[0], aggregate.point, "route の始めは集約点");
    for &index in &aggregate.edges {
        let placed = &result.edges[index];
        assert_eq!(placed.aggregate, Some(a));
        let points = placed.points.as_ref().expect("集約した線は points を持つ");
        assert_eq!(points.len(), 5, "{what}: points は 5 点");
        assert_point(points[0], placed.source, "points の始めは source");
        assert_point(points[1], aggregate.point, "points の 2 点目は集約点");
        for (k, point) in aggregate.route.iter().enumerate() {
            assert_point(
                points[k + 1],
                *point,
                &format!("{what}: points[{}] は route[{k}]", k + 1),
            );
        }
    }
}

#[test]
fn edges_directed_15_5_release_tb_lr_c_c7_route_goes_below_frame() {
    // release-tb-lr-c.md (C-7): inner LR / outer TB。route は 4 点で、2 点目と 3 点目の y が枠の下の辺より下、
    // 4 点目が行き先の上の辺の中央 (開発チームの集約は 検証 の上の辺の中央)
    let run = run(&release(Some("TB"), Some("LR"), true));
    let result = run.result();
    assert_eq!(result.aggregates.len(), 3);
    for (target, group) in [("実装", "design"), ("検証", "build"), ("公開", "qa")] {
        let a = run.aggregate_to(target);
        let aggregate = &result.aggregates[a];
        assert_eq!(
            (aggregate.inner, aggregate.outer),
            (Direction::Lr, Direction::Tb),
            "{target}: C-7 は LR / TB"
        );
        assert_five_points_follow_route(&run, a, target);
        let outline = run.outline_of(run.frame(group));
        let route = &aggregate.route;
        assert!(
            route[1][1] > bottom(&outline) + TOL && route[2][1] > bottom(&outline) + TOL,
            "{target}: 2 点目と 3 点目の y が枠 {group} の下の辺より下"
        );
        assert!(
            same(route[1][0], aggregate.point[0]),
            "{target}: 2 点目の x は集約点の x"
        );
        assert!(
            same(route[2][1], route[1][1]),
            "{target}: 3 点目の y は 2 点目と同じ"
        );
        let goal = run.rect(target);
        assert!(
            same(route[2][0], center_x(&goal)),
            "{target}: 3 点目の x は行き先の中央"
        );
        assert!(
            route[1][1] <= goal.y + TOL,
            "{target}: 横に渡る線は行き先の手前 (上) にある"
        );
        assert_point(
            route[3],
            [center_x(&goal), goal.y],
            &format!("{target}: 4 点目は行き先の上の辺の中央"),
        );
    }
}

#[test]
fn edges_directed_15_5_release_lr_tb_c_c8_route_goes_right_of_frame() {
    // release-lr-tb-c.md (C-8): inner TB / outer LR。route の 2 点目と 3 点目の x が枠の右の辺より右、4 点目が行き先の下線の左端
    let run = run(&release(Some("LR"), Some("TB"), true));
    let result = run.result();
    assert_eq!(result.aggregates.len(), 3);
    for (target, group) in [("実装", "design"), ("検証", "build"), ("公開", "qa")] {
        let a = run.aggregate_to(target);
        let aggregate = &result.aggregates[a];
        assert_eq!(
            (aggregate.inner, aggregate.outer),
            (Direction::Tb, Direction::Lr),
            "{target}: C-8 は TB / LR"
        );
        assert_five_points_follow_route(&run, a, target);
        let outline = run.outline_of(run.frame(group));
        let route = &aggregate.route;
        assert!(
            route[1][0] > right(&outline) + TOL && route[2][0] > right(&outline) + TOL,
            "{target}: 2 点目と 3 点目の x が枠 {group} の右の辺より右"
        );
        assert!(
            same(route[1][1], aggregate.point[1]),
            "{target}: 2 点目の y は集約点の y"
        );
        assert!(
            same(route[2][0], route[1][0]),
            "{target}: 3 点目の x は 2 点目と同じ"
        );
        let goal_id = run.doc.id(target);
        assert!(
            same(route[2][1], run.underline_y_of(goal_id)),
            "{target}: 3 点目の y は行き先の下線の高さ"
        );
        assert!(
            route[1][0] <= run.rect(target).x + TOL,
            "{target}: 縦に渡る線は行き先の手前 (左) にある"
        );
        assert_point(
            route[3],
            run.entry_of(goal_id, Direction::Lr),
            &format!("{target}: 4 点目は行き先の下線の左端"),
        );
    }
}

#[test]
fn edges_directed_15_5_aggregated_edge_direction_is_point_range() {
    // まとめた PlacedEdge の向き (A-04、B-02): C-8 で 画面設計 → 集約点 は TB、source は 画面設計 の下線の中央。
    // C-7 では LR で source は下線の右端。C-6 では TB。A-04 の入力では LR (部品の範囲)
    let cases: [(&str, String, &str, Direction); 4] = [
        (
            "C-8",
            release(Some("LR"), Some("TB"), true),
            "画面設計",
            Direction::Tb,
        ),
        (
            "C-7",
            release(Some("TB"), Some("LR"), true),
            "画面設計",
            Direction::Lr,
        ),
        (
            "C-6",
            release(Some("TB"), None, true),
            "画面設計",
            Direction::Tb,
        ),
        // 部品の枠は親を含まないが、書いた LR で並ぶ (関門 9/13 の答え b。deviations.md の P9-24)
        (
            "A-04",
            INNER_FRAME_SOURCES_A04.to_string(),
            "画面設計",
            Direction::Lr,
        ),
    ];
    for (name, source, from, want) in cases {
        let run = run(&source);
        let index = run.edge_between(from, "実装");
        let placed = &run.result().edges[index];
        assert!(
            placed.aggregate.is_some(),
            "{name}: {from} → 実装 は集約した線"
        );
        assert_eq!(placed.direction, Some(want), "{name}: 向き");
        let rect = run.rect(from);
        let x = match want {
            Direction::Tb => center_x(&rect),
            Direction::Lr => right(&rect),
        };
        assert_point(
            placed.source,
            [x, run.underline_y_of(run.doc.id(from))],
            &format!("{name}: source は {from} の {want:?} の出る点"),
        );
    }
    // A-04: 集約点のいる範囲は部品で、集約の frame (設計チーム、TB) の範囲とは違う。部品の枠は親を含まないが
    // 範囲の向きは書いた LR (関門 9/13 の答え b。deviations.md の P9-24)
    let a04 = run(INNER_FRAME_SOURCES_A04);
    let aggregate = &a04.result().aggregates[a04.aggregate_to("実装")];
    assert_eq!(
        aggregate.inner,
        Direction::Lr,
        "A-04: inner は部品の範囲の向き"
    );
    assert_eq!(
        aggregate.frame,
        Some(a04.frame("design")),
        "A-04: 集約の frame は設計チーム"
    );
}

#[test]
fn edges_directed_15_5_aggregated_edge_target_is_route_end() {
    // まとめた PlacedEdge の target は行き先の入る点 (route の最後の点と同じ)。points の最後とも同じ
    let mut inputs: Vec<(String, String)> = samples()
        .into_iter()
        .filter(|(name, _)| name.ends_with("-c.md"))
        .map(|(name, source)| (name.to_string(), source))
        .collect();
    inputs.extend(
        review_inputs()
            .into_iter()
            .map(|(name, source)| (name.to_string(), source.to_string())),
    );
    let mut checked = 0;
    for (name, source) in inputs {
        let run = run(&source);
        let result = run.result();
        assert!(!result.aggregates.is_empty(), "{name}: 集約がある");
        for index in aggregated_edges(result) {
            let placed = &result.edges[index];
            let aggregate = &result.aggregates[placed.aggregate.unwrap()];
            let end = *aggregate.route.last().expect("route は空でない");
            assert_point(
                placed.target,
                end,
                &format!("{name}: target は route の最後"),
            );
            assert_point(
                end,
                run.entry_of(aggregate.target, aggregate.outer),
                &format!("{name}: route の最後は outer の向きの行き先の入る点"),
            );
            let points = placed.points.as_ref().expect("集約した線は points を持つ");
            assert_point(
                *points.last().unwrap(),
                placed.target,
                &format!("{name}: points の最後は target"),
            );
            checked += 1;
        }
    }
    assert!(checked > 0);
}

#[test]
fn edges_directed_15_5_placed_aggregates_match_structure() {
    // PlacedAggregate は集約の組 (段 2) と同じ順で、key、target、sources、edges、commonParent、frame が組と同じ。
    // point は段 4 の集約点、inner は集約点のいる範囲の向き、outer は集約点から行き先への 1 本の向き。
    // route の形は inner と outer の組で決まる (同じ向きか frame がない → 2 点、LR / TB → C-7 の 4 点、TB / LR → C-8 の 4 点)。
    // 集約点は線が出ていく枠 (frame) の outline (room 込み) の中
    let mut inputs: Vec<(String, String)> = samples()
        .into_iter()
        .map(|(name, source)| (name.to_string(), source))
        .collect();
    inputs.extend(
        review_inputs()
            .into_iter()
            .map(|(name, source)| (name.to_string(), source.to_string())),
    );
    let mut shapes: IndexMap<&str, usize> = IndexMap::new();
    for (name, source) in inputs {
        let run = run(&source);
        let structure = run.structure();
        let result = run.result();
        assert_eq!(
            result.aggregates.len(),
            structure.aggregates.len(),
            "{name}: 集約の数は組の数"
        );
        for (a, (placed, group)) in result
            .aggregates
            .iter()
            .zip(&structure.aggregates)
            .enumerate()
        {
            let label = format!("{name}: {}", group.key);
            assert_eq!(placed.key, group.key, "{label}: key");
            assert_eq!(
                placed.key,
                format!("aggregate:{}>{}", group.origin, group.target),
                "{label}: key は aggregate:<origin>>target"
            );
            assert_eq!(placed.target, group.target, "{label}: target");
            assert_eq!(placed.sources, group.sources, "{label}: sources");
            assert_eq!(placed.edges, group.edges, "{label}: edges");
            assert_eq!(
                placed.common_parent, group.common_parent,
                "{label}: commonParent"
            );
            assert_eq!(placed.frame, group.frame, "{label}: frame");
            assert_point(
                placed.point,
                run.layout.ranges.aggregate_points[a],
                &format!("{label}: point は段 4 の集約点"),
            );
            assert_eq!(
                placed.inner,
                run.range_direction(group.point_range),
                "{label}: inner は point_range の向き"
            );
            let target_range = structure.ranges.range_of[&group.target];
            let outer = match group.frame {
                Some(frame) => {
                    run.range_direction(run.common_range(run.range_of_frame(frame), target_range))
                }
                None => run.range_direction(group.point_range),
            };
            assert_eq!(placed.outer, outer, "{label}: outer");
            for &index in &placed.edges {
                assert_eq!(
                    result.edges[index].aggregate,
                    Some(a),
                    "{label}: まとめた線の aggregate はこの集約の添字"
                );
            }
            if let Some(frame) = placed.frame {
                assert!(
                    contains_point(&run.outline_of(frame), placed.point),
                    "{label}: 集約点は線が出ていく枠の中"
                );
            }
            assert_point(
                placed.route[0],
                placed.point,
                &format!("{label}: route の始めは集約点"),
            );
            let shape = match (placed.frame, placed.inner, placed.outer) {
                (None, _, _) => "frame なし",
                (Some(_), inner, outer) if inner == outer => "C-6",
                (Some(_), Direction::Lr, Direction::Tb) => "C-7",
                (Some(_), Direction::Tb, Direction::Lr) => "C-8",
                _ => unreachable!(),
            };
            let want = if matches!(shape, "C-7" | "C-8") { 4 } else { 2 };
            assert_eq!(
                placed.route.len(),
                want,
                "{label}: {shape} の route の点の数"
            );
            *shapes.entry(shape).or_default() += 1;
        }
        // 集約に入らない線は aggregate を持たない
        let members: IndexSet<usize> = result
            .aggregates
            .iter()
            .flat_map(|aggregate| aggregate.edges.iter().copied())
            .collect();
        for (index, placed) in result.edges.iter().enumerate() {
            if !members.contains(&index) {
                assert_eq!(placed.aggregate, None, "{name}: 集約に入らない線");
            }
        }
    }
    for shape in ["C-6", "C-7", "C-8", "frame なし"] {
        assert!(
            shapes.get(shape).copied().unwrap_or(0) > 0,
            "{shape} の形を確かめた: {shapes:?}"
        );
    }
}

#[test]
fn edges_directed_15_5_a08_fallback_route_is_c7_four_points() {
    // A-08 (段 4 のテスト役が段 5 に回したもの): 設計チームの枠は兄弟の 設計 と 調整 だけを囲む (親を含まない) が、
    // 書いた LR で並ぶ (関門 9/13 の答え b。deviations.md の P9-25)。inner LR / outer TB の C-7 の形で、route は 4 点、
    // points は 5 点、2 点目と 3 点目の y が設計チームの枠の下の辺より下、4 点目が 告知 の上の辺の中央
    let run = run(FALLBACK_TARGET_A08);
    let a = run.aggregate_to("告知");
    let aggregate = &run.result().aggregates[a];
    assert_eq!(
        (aggregate.inner, aggregate.outer),
        (Direction::Lr, Direction::Tb),
        "C-7 の形 (LR / TB)"
    );
    assert_five_points_follow_route(&run, a, "告知");
    let route = &aggregate.route;
    assert_eq!(route.len(), 4, "A-08: route は 4 点");
    let design = run.outline_of(run.frame("design"));
    assert!(
        route[1][1] > bottom(&design) + TOL && route[2][1] > bottom(&design) + TOL,
        "2 点目と 3 点目の y が設計チームの枠の下の辺より下"
    );
    let goal = run.rect("告知");
    assert_point(
        route[3],
        [center_x(&goal), goal.y],
        "4 点目は 告知 の上の辺の中央",
    );
}

#[test]
fn edges_directed_15_5_release_tb_c_aggregated_edge_counts() {
    // release-tb-c.md: 元の項目から集約点までの線 10 本 (2 + 6 + 2)、集約点から行き先への 1 本 3 つ
    let run = run(&release(Some("TB"), None, true));
    let result = run.result();
    assert_eq!(
        aggregated_edges(result).len(),
        10,
        "元の項目から集約点までの線"
    );
    assert_eq!(result.aggregates.len(), 3, "集約点から行き先への 1 本");
    let total: usize = result
        .aggregates
        .iter()
        .map(|aggregate| aggregate.edges.len())
        .sum();
    assert_eq!(total, 10);
}

// ---- nodeDirections ----

#[test]
fn edges_directed_15_5_node_directions_release_lr_tb_c() {
    // release-lr-tb-c.md で 画面設計 は TB、要件定義 は LR。
    // nodeDirections にないノードは LR として読む (design.md 3.6)。どのノードもいちばん内側の範囲の向き
    let run = run(&release(Some("LR"), Some("TB"), true));
    let result = run.result();
    let of = |label: &str| {
        result
            .node_directions
            .get(&run.doc.id(label))
            .copied()
            .unwrap_or(Direction::Lr)
    };
    assert_eq!(
        result.node_directions.get(&run.doc.id("画面設計")),
        Some(&Direction::Tb),
        "画面設計 は TB (nodeDirections にある)"
    );
    assert_eq!(of("要件定義"), Direction::Lr);
    for node in &result.graph.nodes {
        let range = run.structure().ranges.range_of[&node.id];
        assert_eq!(
            result
                .node_directions
                .get(&node.id)
                .copied()
                .unwrap_or(Direction::Lr),
            run.range_direction(range),
            "{}: いちばん内側の範囲の向き",
            node.label
        );
    }
    for id in result.node_directions.keys() {
        assert!(
            result.graph.nodes.iter().any(|node| node.id == *id),
            "nodeDirections は見えているノードだけ"
        );
    }
}

// ---- JSON の欄 (境界の形) ----

fn json_of(result: &LayoutDocumentResult) -> Value {
    serde_json::to_value(result).expect("LayoutDocumentResult は JSON にできる")
}

// direction を書かない図の JSON に、段 5 の新しい欄がない
fn assert_no_directed_fields(json: &Value, what: &str) {
    let object = json.as_object().expect("JSON の object");
    for key in ["nodeDirections", "aggregates"] {
        assert!(!object.contains_key(key), "{what}: {key} の欄がない");
    }
    for edge in json["edges"].as_array().expect("edges") {
        let edge = edge.as_object().unwrap();
        for key in ["direction", "aggregate"] {
            assert!(
                !edge.contains_key(key),
                "{what}: PlacedEdge に {key} の欄がない"
            );
        }
    }
    for frame in json["frames"].as_array().expect("frames") {
        assert!(
            !frame.as_object().unwrap().contains_key("room"),
            "{what}: 枠に room の欄がない"
        );
    }
}

// direction を書かない文書で、集約の組ができるか、chain のまとまりで枠の分け方が変わる (design.md 3.2 の 1 の (ii)、(iii))。
// 作った図を見る 18/18 (D-005 の決定 d) で、この文書は向きつきの経路に入り、新しい欄が出る
fn occurs(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
) -> bool {
    let structure = directed_structure(input, groups, groups_of, &LAYOUT_DEFAULTS).unwrap();
    let graph = project(input).unwrap();
    let frames = compute_frames(&graph, groups, groups_of, &layout_children_of(&graph));
    !structure.aggregates.is_empty() || structure.frames != frames
}

#[test]
fn edges_directed_15_5_undirected_json_has_no_new_fields() {
    // direction を書かない文書: PlacedEdge の JSON に direction と aggregate の欄がない。
    // LayoutDocumentResult の JSON に nodeDirections、aggregates、frames の room の欄がない。
    // 集約の組か chain のまとまりが起きる文書 (release の join の形、steps) は向きつきの経路に入るので、nodeDirections の欄がある
    // (作った図を見る 18/18。0.14.0 の期待は、どれも新しい欄がない。deviations.md の F11-03)
    for (name, source, directed) in [
        ("release.md", release(None, None, false), false),
        ("release.md の join の形", release(None, None, true), true),
        ("steps.md", steps(None, None), true),
    ] {
        let doc = doc(&source);
        assert!(
            !uses_directions(&doc.groups, &doc.options()),
            "{name}: 書かない図"
        );
        assert_eq!(
            occurs(&doc.input, &doc.groups, &doc.groups_of),
            directed,
            "{name}: 集約かまとまりが起きるか"
        );
        let result = doc.document();
        assert!(!result.frames.is_empty(), "{name}: 枠がある");
        if directed {
            assert!(
                json_of(&result)
                    .as_object()
                    .unwrap()
                    .contains_key("nodeDirections"),
                "{name}: 向きつきの経路の欄がある"
            );
        } else {
            assert_no_directed_fields(&json_of(&result), name);
        }
    }
}

// 審判のコーパスの 1 文書 (配置の入力と枠の材料)
struct CorpusDoc {
    file: String,
    input: LayoutInput,
    groups: Vec<GroupDef>,
    groups_of: IndexMap<u32, Vec<String>>,
}

// 審判のコーパスの文書を、groups と groups_of と配置の入力にする
fn judge_corpus() -> Vec<CorpusDoc> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/judge/expected");
    let mut files: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    files.sort();
    files
        .into_iter()
        .map(|path| {
            let expected: Value =
                serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
            let file = path.file_name().unwrap().to_str().unwrap().to_string();
            let (parsed, model) = judge_shape::boundary_from_expected(&expected).unwrap();
            let parsed: ParsedDocument = serde_json::from_value(parsed).unwrap();
            let groups: Vec<GroupDef> = serde_json::from_value(model["groups"].clone()).unwrap();
            let groups_of: IndexMap<u32, Vec<String>> = model["groupsOf"]
                .as_array()
                .unwrap()
                .iter()
                .map(|pair| serde_json::from_value(pair.clone()).unwrap())
                .collect();
            let relations: Vec<LayoutInputRelation> =
                serde_json::from_value(model["relations"].clone()).unwrap();
            let suppress: Vec<u32> =
                serde_json::from_value(model["suppressRootLine"].clone()).unwrap();
            let input =
                judge_harness::layout_input(&parsed.nodes, &relations, &suppress, &IndexSet::new());
            CorpusDoc {
                file,
                input,
                groups,
                groups_of,
            }
        })
        .collect()
}

#[test]
fn edges_directed_15_5_undirected_judge_corpus_json_has_no_new_fields() {
    // 審判のコーパスを direction なしで配置: 集約もまとまりも起きない文書の JSON に新しい欄がない
    let mut checked = 0;
    let mut directed: Vec<String> = Vec::new();
    for CorpusDoc {
        file,
        input,
        groups,
        groups_of,
    } in judge_corpus()
    {
        if uses_directions(&groups, &LAYOUT_DEFAULTS) {
            continue;
        }
        let result = layout_document(&input, &groups, &groups_of, None, None).unwrap();
        // 集約の組か chain のまとまりが起きる文書は向きつきの経路に入る (作った図を見る 18/18。deviations.md の F11-04)
        if occurs(&input, &groups, &groups_of) {
            assert!(
                json_of(&result)
                    .as_object()
                    .unwrap()
                    .contains_key("nodeDirections"),
                "{file}: 向きつきの経路の欄がある"
            );
            directed.push(file);
            continue;
        }
        assert_no_directed_fields(&json_of(&result), &file);
        checked += 1;
    }
    assert!(checked > 0);
    assert_eq!(
        directed,
        ["ex-large-project.json", "ex-notation.json", "fx-epic.json"]
    );
}

#[test]
fn edges_directed_15_5_lr_only_edges_same_as_undirected() {
    // direction: LR だけで枠も集約もない文書: 線の端は書かない同じ文書と 1e-6 以内で同じ。
    // LR だけの図は書かない図と同じ経路を通るので、direction の欄はない (design.md 3.2 の 1 の案 B。
    // 0.14.0 までの段の期待は Some(LR)。deviations.md の F11-05)
    let lr = LayoutOptions {
        direction: Some(Direction::Lr),
        ..LAYOUT_DEFAULTS
    };
    let mut compared = 0;
    for CorpusDoc {
        file,
        input,
        groups,
        groups_of,
    } in judge_corpus()
    {
        let structure = directed_structure(&input, &groups, &groups_of, &lr).unwrap();
        if !structure.frames.is_empty() || !structure.aggregates.is_empty() {
            continue;
        }
        let directed =
            layout_document(&input, &groups, &groups_of, Some(lr.clone()), None).unwrap();
        let plain = layout_document(&input, &groups, &groups_of, None, None).unwrap();
        assert_eq!(directed.edges.len(), plain.edges.len(), "{file}: 線の数");
        for (a, b) in plain.edges.iter().zip(&directed.edges) {
            assert_eq!(a.edge, b.edge, "{file}: 線の並び");
            assert_eq!(
                b.direction, None,
                "{file}: direction の欄はない (書かない図と同じ経路)"
            );
            assert_eq!(b.aggregate, None, "{file}: 集約しない");
            assert_eq!(a.is_layout_link, b.is_layout_link, "{file}: isLayoutLink");
            for (p, q) in [(a.source, b.source), (a.target, b.target)] {
                assert!(
                    (p[0] - q[0]).abs() <= 1e-6 && (p[1] - q[1]).abs() <= 1e-6,
                    "{file}: 線の端 {p:?} と {q:?}"
                );
            }
        }
        compared += 1;
    }
    assert!(compared > 0, "比べた文書がある");
}

#[test]
fn edges_directed_15_5_directed_json_fields() {
    // direction を書いた図の JSON: PlacedEdge に direction ("LR" / "TB")、まとめた線にだけ aggregate (添字) と points。
    // nodeDirections は [id, "LR" | "TB"] の組の配列、aggregates は PlacedAggregate の配列 (欄は camelCase)。
    // frames の room は集約点を置く枠にだけあり、足さない側 (0) の欄は省く
    let run = run(&release(Some("TB"), None, true));
    let json = json_of(run.result());
    for edge in json["edges"].as_array().unwrap() {
        let direction = edge["direction"]
            .as_str()
            .expect("PlacedEdge に direction がある");
        assert!(direction == "LR" || direction == "TB");
        match edge.get("aggregate") {
            Some(index) => {
                assert!(index.as_u64().is_some(), "aggregate は添字");
                assert_eq!(edge["points"].as_array().map(Vec::len), Some(3));
            }
            None => assert!(edge.get("points").is_none(), "集約しない線に points はない"),
        }
    }
    let pairs = json["nodeDirections"]
        .as_array()
        .expect("nodeDirections は配列");
    assert!(!pairs.is_empty());
    for pair in pairs {
        let pair = pair.as_array().expect("[id, 向き] の組");
        assert_eq!(pair.len(), 2);
        assert!(pair[0].as_u64().is_some());
        assert!(matches!(pair[1].as_str(), Some("LR" | "TB")));
    }
    let aggregates = json["aggregates"].as_array().expect("aggregates は配列");
    assert_eq!(aggregates.len(), 3);
    for aggregate in aggregates {
        let object = aggregate.as_object().unwrap();
        for key in [
            "key",
            "target",
            "sources",
            "edges",
            "commonParent",
            "inner",
            "outer",
            "point",
            "route",
        ] {
            assert!(object.contains_key(key), "PlacedAggregate に {key} の欄");
        }
        assert!(object["key"].as_str().unwrap().starts_with("aggregate:"));
        assert!(object["frame"].as_u64().is_some(), "C-6 の集約は枠がある");
        assert_eq!(object["point"].as_array().map(Vec::len), Some(2));
        assert_eq!(object["route"].as_array().map(Vec::len), Some(2));
    }
    let frames = json["frames"].as_array().unwrap();
    let mut with_room = 0;
    for frame in frames {
        if let Some(room) = frame.get("room") {
            with_room += 1;
            let room = room.as_object().expect("room は object");
            assert!(
                room["bottom"].as_f64().unwrap() > 0.0,
                "TB の集約の room は下"
            );
            assert!(!room.contains_key("right"), "0 の側 (right) の欄は省く");
        }
    }
    assert_eq!(with_room, 3, "room は集約点を置く 3 つの枠にだけある");

    // 集約のない向きつきの図: aggregates と room と aggregate の欄はなく、nodeDirections と direction はある
    let plain = run_json(&release(Some("TB"), Some("LR"), false));
    let object = plain.as_object().unwrap();
    assert!(object.contains_key("nodeDirections"));
    assert!(!object.contains_key("aggregates"), "空の aggregates は省く");
    for edge in plain["edges"].as_array().unwrap() {
        assert!(edge.get("direction").is_some());
        assert!(edge.get("aggregate").is_none());
    }
    for frame in plain["frames"].as_array().unwrap() {
        assert!(
            frame.get("room").is_none(),
            "集約のない図の枠に room はない"
        );
    }
}

fn run_json(source: &str) -> Value {
    json_of(run(source).result())
}

#[test]
fn edges_directed_15_5_room_on_frames_matches_stage4_rooms() {
    // LayoutDocumentFrame.room は段 4 の rooms (枠ごとの FrameRoom) と同じ。room のある枠だけに欄がある
    for (name, source) in samples() {
        let run = run(&source);
        let result = run.result();
        assert_eq!(result.frames.len(), run.layout.ranges.rooms.len(), "{name}");
        for (index, entry) in result.frames.iter().enumerate() {
            assert_eq!(
                entry.room, run.layout.ranges.rooms[index],
                "{name}: 枠 {index} の room"
            );
        }
    }
}
