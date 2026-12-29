// 向きつきの経路の、線の向きと集約、TS へ渡す値。
// direction を書いた図の PlacedEdge は、両端を含むいちばん内側の範囲の向き (direction) を持つ。
// 集約した線だけは例外で、向きは集約点のいる範囲の向き (inner) になる。線の端と道筋は routing の試験が見る。
// 期待は関係で書き、px は断定しない。許容は 0.5。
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

// ---- 線の向き ----

#[test]
fn edges_directed_15_5_cross_frame_edges_use_outer_range_direction() {
    // 枠をまたぐ線は外の範囲の向き。枠の中の線は枠の向き
    let cases = [
        (
            Some("TB"),
            Some("LR"),
            "レビューを受ける",
            "ビルドする",
            Direction::Tb,
        ),
        (
            Some("LR"),
            Some("TB"),
            "結合テスト",
            "ステージングに出す",
            Direction::Lr,
        ),
        (
            Some("TB"),
            Some("LR"),
            "ビルドする",
            "単体テスト",
            Direction::Lr,
        ),
    ];
    for (whole, frame, source, target, want) in cases {
        let run = run(&steps(whole, frame));
        let placed = &run.result().edges[run.edge_between(source, target)];
        assert_eq!(placed.direction, Some(want), "{source} → {target}");
    }
}

#[test]
fn edges_directed_15_5_every_edge_follows_innermost_common_range() {
    // 見本 9 個とレビューの入力: 向きつきの経路ではすべての線に direction が入る。
    // 集約しない線の向きは両端を含むいちばん内側の範囲の向き、集約した線の向きは集約点のいる範囲の向き (inner)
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
                }
            }
        }
    }
    assert!(plain > 0 && aggregated > 0, "両方の線を確かめた");
}

// ---- 集約 ----

#[test]
fn edges_directed_15_5_aggregated_edge_direction_is_point_range() {
    // まとめた PlacedEdge の向き (A-04、B-02): C-8 で 画面設計 → 集約点 は TB、C-7 では LR、C-6 では TB。
    // A-04 の入力では LR (部品の範囲)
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
fn edges_directed_15_5_placed_aggregates_match_structure() {
    // PlacedAggregate は集約の組 (段 2) と同じ順で、key、target、sources、edges、commonParent、frame が組と同じ。
    // point は段 4 の集約点、inner は集約点のいる範囲の向き、outer は集約点から行き先への 1 本の向き。
    // inner と outer の組の形 (同じ向き、LR / TB、TB / LR、frame がない) が、どれも入力に出てくる。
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
            let shape = match (placed.frame, placed.inner, placed.outer) {
                (None, _, _) => "frame なし",
                (Some(_), inner, outer) if inner == outer => "C-6",
                (Some(_), Direction::Lr, Direction::Tb) => "C-7",
                (Some(_), Direction::Tb, Direction::Lr) => "C-8",
                _ => unreachable!(),
            };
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
    // direction を書いた図の JSON: PlacedEdge に direction ("LR" / "TB")、まとめた線にだけ aggregate (添字)。
    // nodeDirections は [id, "LR" | "TB"] の組の配列、aggregates は PlacedAggregate の配列 (欄は camelCase)。
    // frames の room は集約点を置く枠にだけあり、足さない側 (0) の欄は省く
    let run = run(&release(Some("TB"), None, true));
    let json = json_of(run.result());
    let (mut plain, mut aggregated) = (0, 0);
    for edge in json["edges"].as_array().unwrap() {
        let direction = edge["direction"]
            .as_str()
            .expect("PlacedEdge に direction がある");
        assert!(direction == "LR" || direction == "TB");
        match edge.get("aggregate") {
            Some(index) => {
                assert!(index.as_u64().is_some(), "aggregate は添字");
                aggregated += 1;
            }
            None => plain += 1,
        }
    }
    assert!(plain > 0 && aggregated > 0, "両方の線がある");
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
        ] {
            assert!(object.contains_key(key), "PlacedAggregate に {key} の欄");
        }
        assert!(object["key"].as_str().unwrap().starts_with("aggregate:"));
        assert!(object["frame"].as_u64().is_some(), "C-6 の集約は枠がある");
        assert_eq!(object["point"].as_array().map(Vec::len), Some(2));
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
