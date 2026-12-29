// direction を書かない図にも集約と枠のまとまりを入れる (作った図を見る 18/18。amendments の D-005 の決定 d、関門の「直す 11」)。
// 描き方は direction の有無ではなく書いた記法で決める:
//   1 つの join の行から同じ行き先へ 2 本以上 → 集約点でまとめる (design.md 3.2 の 3 の集約の組)
//   chain でつないだ同じグループ (boundary: true) の見出し → 1 つの枠にまとめる (design.md 6.1 の compute_frames_directed)
// どちらも起きない図は 0.14.0 と同じ (今の direction なしの経路そのもの)。起きる図は、同じ文書に direction: LR を書いた図と同じ配置。
// 旧経路の写し (old_path) は layout_document_with_counts の direction なしの分岐と同じ関数を同じ順に呼ぶ
// (枠がなければ layout_graph を 1 回、枠があって loose がなければ layout_graph_framed を 1 回)。loose の枠がある文書は繰り返しの回を写さないので座標を比べない。
// 入力の Markdown は計画の確認用の見本 (tools/samples/build/ の d004、d005) と見本 release、steps、plan を写したもの。
// ノードの大きさは審判の harness と同じ疑似の値 (文字数 x 8 + 16、高さ 20 + 改行 x 14)。
// 関数名は `cargo test -p markdag-core --test layout_no_direction` で走り、layout_no_direction_ で始める。
#[path = "judge_harness.rs"]
mod judge_harness;
#[path = "judge_shape.rs"]
mod judge_shape;

use std::fs;
use std::path::Path;

use indexmap::{IndexMap, IndexSet};
use markdag_core::layout::frames::{
    Frame, compute_frames, compute_frames_directed, frame_blocks, frame_spacing,
};
use markdag_core::layout::layout::{
    ExtraSpacing, LAYOUT_DEFAULTS, LayoutOptions, LayoutResult, layout_children_of, layout_graph,
    layout_graph_framed,
};
use markdag_core::layout::pipeline::{
    FrameBoxCounts, LayoutDocumentResult, directed_structure, layout_document_with_counts,
};
use markdag_core::layout::project::{VisibleEdgeKind, project};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, LayoutInputRelation,
    ParsedDocument, Rect, Severity,
};
use serde_json::Value;

struct Doc {
    input: LayoutInput,
    groups: Vec<GroupDef>,
    groups_of: IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
    labels: IndexMap<u32, String>,
    root: u32,
}

// 環境変数 MARKDAG_TEST_NO_DIRECTION_AS_LR が 1 なら、direction を書かない文書に direction: LR を足してから読む。
// 実装の前に、期待 (集約の組、枠のメンバー) が書いた図の経路の結果と合うかを確かめるための切り替え。
// この切り替えでは旧経路と比べる試験は落ちる (書いた図の経路を通るため)
fn doc(source: &str) -> Doc {
    let lr_source;
    let source = if std::env::var("MARKDAG_TEST_NO_DIRECTION_AS_LR").as_deref() == Ok("1")
        && source.contains("markdag:\n")
        && !source.contains("    direction:")
    {
        lr_source = with_lr(source);
        lr_source.as_str()
    } else {
        source
    };
    let parsed = parse_document(source);
    let model = build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    );
    let errors: Vec<&str> = model
        .diagnostics
        .iter()
        .filter(|item| item.severity == Severity::Error)
        .map(|item| item.code.as_str())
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
    let root = parsed
        .nodes
        .iter()
        .find(|node| node.parent.is_none())
        .map(|node| node.id)
        .expect("ルートがある");
    Doc {
        input: LayoutInput {
            name: "layout-no-direction".to_string(),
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
        root,
    }
}

impl Doc {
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

    fn names(&self, ids: &[u32]) -> Vec<String> {
        ids.iter().map(|id| self.label(*id)).collect()
    }

    fn fold(mut self, labels: &[&str]) -> Self {
        self.input.folded = labels.iter().map(|label| self.id(label)).collect();
        self
    }

    fn options(&self) -> LayoutOptions {
        LayoutOptions {
            direction: self.direction,
            ..LAYOUT_DEFAULTS
        }
    }

    fn layout(&self) -> (LayoutDocumentResult, FrameBoxCounts) {
        layout_document_with_counts(
            &self.input,
            &self.groups,
            &self.groups_of,
            Some(self.options()),
            None,
        )
        .expect("配置できる")
    }

    // 枠をグループとメンバーの文字 (並べ替えたもの) で
    fn frame_rows(&self, frames: &[Frame]) -> Vec<(String, Vec<String>)> {
        let mut rows: Vec<(String, Vec<String>)> = frames
            .iter()
            .map(|frame| {
                let mut names = self.names(&frame.members);
                names.sort();
                (frame.group.id.clone(), names)
            })
            .collect();
        rows.sort();
        rows
    }

    fn result_frame_rows(&self, result: &LayoutDocumentResult) -> Vec<(String, Vec<String>)> {
        let frames: Vec<Frame> = result
            .frames
            .iter()
            .map(|item| item.frame.clone())
            .collect();
        self.frame_rows(&frames)
    }

    // 集約を (元の項目, 行き先, 共通の親, 集約点の枠のグループ) で
    fn aggregate_rows(
        &self,
        result: &LayoutDocumentResult,
    ) -> Vec<(Vec<String>, String, String, Option<String>)> {
        result
            .aggregates
            .iter()
            .map(|aggregate| {
                (
                    self.names(&aggregate.sources),
                    self.label(aggregate.target),
                    self.label(aggregate.common_parent),
                    aggregate
                        .frame
                        .map(|frame| result.frames[frame].frame.group.id.clone()),
                )
            })
            .collect()
    }
}

// markdag: の直下に direction: LR を足す (ほかは同じ文書)
fn with_lr(source: &str) -> String {
    assert!(source.contains("markdag:\n"), "markdag のキーがある文書");
    source.replacen("markdag:\n", "markdag:\n    direction: LR\n", 1)
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

// 旧経路の写し。loose の枠がある文書は None (繰り返しの回を写さない)
fn old_path(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
) -> Option<(Vec<Frame>, LayoutResult)> {
    let options = LayoutOptions {
        direction: None,
        extra_spacing: None,
        ..LAYOUT_DEFAULTS
    };
    let graph = project(input).unwrap();
    let children_of = layout_children_of(&graph);
    let frames = compute_frames(&graph, groups, groups_of, &children_of);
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
        return Some((frames, result));
    }
    let blocks = frame_blocks(&graph, &frames, &children_of);
    if !blocks.loose.is_empty() {
        return None;
    }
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
    Some((frames, result))
}

// 12 本が 1 つのノードに集まり、列の間を広げる図
const WIDENED: &str = "edge-relations-grammar.json:layout";

// 結果が旧経路の写しと同じ (座標はビットまで)。名前は失敗の文に出す
fn assert_same_as_old_path(
    name: &str,
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    result: &LayoutDocumentResult,
) -> bool {
    assert!(
        result.node_directions.is_empty(),
        "{name}: nodeDirections は空 (旧経路)"
    );
    assert!(result.aggregates.is_empty(), "{name}: 集約はない");
    assert!(
        result.frames.iter().all(|frame| frame.room.is_none()),
        "{name}: 枠に room はない"
    );
    assert!(
        result
            .edges
            .iter()
            .all(|edge| edge.direction.is_none() && edge.aggregate.is_none()),
        "{name}: 線に direction と aggregate の欄はない"
    );
    assert_eq!(
        result.graph,
        project(input).unwrap(),
        "{name}: graph は project のまま"
    );
    let Some((frames, old)) = old_path(input, groups, groups_of) else {
        return false;
    };
    let frames_now: Vec<Frame> = result
        .frames
        .iter()
        .map(|item| item.frame.clone())
        .collect();
    assert_eq!(frames_now, frames, "{name}: 枠は compute_frames のまま");
    assert_eq!(result.passes, 1, "{name}: loose がなければ 1 回");
    let rects: IndexMap<u32, Rect> = old
        .nodes
        .iter()
        .map(|(id, placed)| (*id, placed.rect))
        .collect();
    let gaps: IndexMap<u32, f64> = old
        .nodes
        .iter()
        .map(|(id, placed)| (*id, placed.gap))
        .collect();
    // 線が入り切らずに列の間を広げた図は、どのノードも左へは動かず、上下の場所は同じ
    if result.routing.stats.widened > 0 {
        assert_eq!(name, WIDENED);
        assert!(rects.iter().all(|(id, old)| {
            let now = result.rects[id];
            now.x >= old.x && now.y == old.y
        }));
        return true;
    }
    assert_eq!(result.rects, rects, "{name}: rects");
    assert_eq!(result.gaps, gaps, "{name}: gaps");
    assert_eq!(result.bounds, old.bounds, "{name}: bounds");
    assert_eq!(result.planned_x, old.planned_x, "{name}: plannedX");
    true
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-6
}

fn shifted(rect: &Rect, dx: f64, dy: f64) -> Rect {
    Rect {
        x: rect.x + dx,
        y: rect.y + dy,
        ..*rect
    }
}

fn same_rect(a: &Rect, b: &Rect) -> bool {
    close(a.x, b.x) && close(a.y, b.y) && close(a.width, b.width) && close(a.height, b.height)
}

// ---- 入力の Markdown ----

// tools/samples/build/d005-no-direction.md の写し
const D005_NO_DIRECTION: &str = "---
title: direction を書かない図
markdag:
    relations:
        chain:
            - ブランチを切る --> 変更を入れる --> ビルドする
        join:
            - ビルドする/* --> 公開
    groups:
        dev:
            label: 開発
            color: \"#3B7DD8\"
            boundary: true
        ci:
            label: CI
            color: \"#8A5FC2\"
            boundary: true
---

# 向きを書かない図

## ブランチを切る %dev
## 変更を入れる %dev
## ビルドする %ci
### 単体テスト
### 結合テスト
## 公開
";

// tools/samples/build/d005-lr-written.md の写し (title と 1 行目の見出しの文字も違う)
const D005_LR_WRITTEN: &str = "---
title: 図全体に direction LR を書いた図
markdag:
    direction: LR
    relations:
        chain:
            - ブランチを切る --> 変更を入れる --> ビルドする
        join:
            - ビルドする/* --> 公開
    groups:
        dev:
            label: 開発
            color: \"#3B7DD8\"
            boundary: true
        ci:
            label: CI
            color: \"#8A5FC2\"
            boundary: true
---

# 向きを LR と書いた図

## ブランチを切る %dev
## 変更を入れる %dev
## ビルドする %ci
### 単体テスト
### 結合テスト
## 公開
";

// tools/samples/build/d004-chain-loose.md から direction (図全体の TB と 2 つのグループの LR) を外したもの
const D004_CHAIN_LOOSE_NO_DIRECTION: &str = "---
title: chain のまとまりで一部共有になる枠
markdag:
    relations:
        chain:
            - 設計 --> 実装 --> 検証
    groups:
        front:
            label: 前半
            color: \"#3B7DD8\"
            boundary: true
        back:
            label: 後半
            color: \"#8A5FC2\"
            boundary: true
---

# 新機能

## 設計 %front
### 画面設計
### API設計

## 実装 %front %back
### 一覧画面
### 登録画面

## 検証 %back
### 結合テスト
### 受入テスト
";

// 見本 plan (join だけ、グループなし)
const PLAN: &str = "---
title: 機能追加の計画書
markdag:
    relations:
        join:
            - 調査/* --> 調査 完了
            - 実装/* --> 実装 完了
        depends:
            - 調査 完了 --> 実装
    branches:
        - 調査
        - 実装
---

# 機能追加の計画書

## 調査
- [x] 既存の実装を読む
- [x] 試作する
- [ ] 範囲を決める

## [x] **調査 完了**

## 実装
- [ ] 本体を作る
- [ ] テストを書く
- [ ] ドキュメントを直す

## [ ] **実装 完了**
";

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

// 見本 release (chain で別々のグループの見出しをつなぐ) と release-c (join)。direction は書かない
fn release(joins: bool) -> String {
    let mut source = String::from(
        "---\ntitle: 新機能リリースの流れ\nmarkdag:\n    relations:\n        chain:\n",
    );
    if joins {
        source.push_str(
            "            - 要件定義 --> 設計\n        join:\n            - 設計/* --> 実装\n            - 実装/* --> 検証\n            - 検証/* --> 公開\n",
        );
    } else {
        source.push_str("            - 要件定義 --> 設計 --> 実装 --> 検証 --> 公開\n");
    }
    source.push_str("    groups:\n");
    for (id, label) in [
        ("design", "設計チーム"),
        ("build", "開発チーム"),
        ("qa", "品質保証"),
    ] {
        source.push_str(&format!(
            "        {id}:\n            label: {label}\n            boundary: true\n"
        ));
    }
    source.push_str("---\n\n");
    source.push_str(RELEASE_BODY);
    source
}

// 見本 steps (chain で同じグループの見出しを 3 つずつつなぐ)。boundary を書かない形も作る
fn steps(boundary: bool) -> String {
    let mut source = String::from(
        "---\ntitle: リリース作業の手順\nmarkdag:\n    relations:\n        chain:\n            - ブランチを切る --> 変更を入れる --> レビューを受ける --> ビルドする --> 単体テスト --> 結合テスト --> ステージングに出す --> 動作確認 --> 本番に出す\n    groups:\n",
    );
    for (id, label) in [("dev", "開発"), ("ci", "CI"), ("release", "リリース")] {
        source.push_str(&format!("        {id}:\n            label: {label}\n"));
        if boundary {
            source.push_str("            boundary: true\n");
        }
    }
    source.push_str(
        "---\n\n# リリース作業の手順\n\n## ブランチを切る %dev\n## 変更を入れる %dev\n## レビューを受ける %dev\n\n## ビルドする %ci\n## 単体テスト %ci\n## 結合テスト %ci\n\n## ステージングに出す %release\n## 動作確認 %release\n## 本番に出す %release\n",
    );
    source
}

// join の行の始点が 1 つだけ (集約しない)
const SINGLE_SOURCE_JOIN: &str = "---
title: 始点が 1 つの join
markdag:
    relations:
        join:
            - 設計/* --> 実装
    groups:
        design:
            label: 設計チーム
            boundary: true
---

# 新機能

## 設計 %design
### 画面設計

## 実装
";

// 同じグループの見出しを depends でつなぐ (chain ではない) と、枠のないツリーだけの文書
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

// ---- 集約 (join があれば direction を書かなくても集約点) ----

#[test]
fn layout_no_direction_plan_joins_make_aggregate_points() {
    let document = doc(PLAN);
    let (result, _) = document.layout();
    let rows: Vec<(Vec<String>, String, Option<String>)> = document
        .aggregate_rows(&result)
        .into_iter()
        .map(|(sources, _, parent, frame)| (sources, parent, frame))
        .collect();
    assert_eq!(
        rows,
        vec![
            (
                strings(&["既存の実装を読む", "試作する", "範囲を決める"]),
                "調査".to_string(),
                None,
            ),
            (
                strings(&["本体を作る", "テストを書く", "ドキュメントを直す"]),
                "実装".to_string(),
                None,
            ),
        ],
        "join の行ごとに 1 組 (始点 3 つ、共通の親は見出し)"
    );
    let targets: Vec<String> = result
        .aggregates
        .iter()
        .map(|aggregate| document.label(aggregate.target))
        .collect();
    assert_eq!(targets.len(), 2);
    assert!(targets[0].contains("調査 完了"), "{targets:?}");
    assert!(targets[1].contains("実装 完了"), "{targets:?}");
    for aggregate in &result.aggregates {
        assert_eq!(aggregate.edges.len(), aggregate.sources.len());
        for &index in &aggregate.edges {
            let edge = &result.edges[index];
            assert_eq!(edge.edge.kind, VisibleEdgeKind::Join);
            assert!(
                edge.aggregate.is_some(),
                "まとめた線には aggregate の添字がある"
            );
            assert!(
                edge.points.is_some(),
                "まとめた線は集約点を通る points を持つ"
            );
        }
        assert!(aggregate.point[0].is_finite() && aggregate.point[1].is_finite());
    }
}

#[test]
fn layout_no_direction_release_joins_aggregate_inside_frames() {
    // release-c の形 (direction なし): 3 つの join の行がどれも、元の項目を囲む枠の中の集約点でまとまる
    let document = doc(&release(true));
    let (result, _) = document.layout();
    assert_eq!(
        document.aggregate_rows(&result),
        vec![
            (
                strings(&["画面設計", "API設計"]),
                "実装".to_string(),
                "設計".to_string(),
                Some("design".to_string()),
            ),
            (
                strings(&[
                    "一覧画面",
                    "登録フォーム",
                    "テスト",
                    "検索API",
                    "登録API",
                    "テスト"
                ]),
                "検証".to_string(),
                "実装".to_string(),
                Some("build".to_string()),
            ),
            (
                strings(&["結合テスト", "受入テスト"]),
                "公開".to_string(),
                "検証".to_string(),
                Some("qa".to_string()),
            ),
        ]
    );
    for aggregate in &result.aggregates {
        let frame = aggregate.frame.expect("集約点の枠がある");
        assert!(
            result.frames[frame].room.is_some(),
            "集約点を置く枠は room のぶん広がる"
        );
        assert_eq!(aggregate.inner, Direction::Lr, "書かない図は左から右");
        assert_eq!(aggregate.outer, Direction::Lr);
    }
    // 行き先は元の項目たちの共通の親の次 (spec.md 集約 4)
    for (target, parent) in [("実装", "設計"), ("検証", "実装"), ("公開", "検証")] {
        assert_eq!(
            document.label(result.graph.layout_parent[&document.id(target)]),
            parent,
            "{target} の配置上の親"
        );
    }
}

#[test]
fn layout_no_direction_folded_sources_make_no_aggregate() {
    // 折りたたみで始点が代表ノード 1 つにまとまれば集約しない (書かない図でも同じ)
    let document = doc(&release(true)).fold(&["設計"]);
    let (result, _) = document.layout();
    let targets: Vec<String> = result
        .aggregates
        .iter()
        .map(|aggregate| document.label(aggregate.target))
        .collect();
    assert!(
        !targets.contains(&"実装".to_string()),
        "設計 を閉じると 設計/* --> 実装 は 1 本: {targets:?}"
    );
    assert_eq!(targets, strings(&["検証", "公開"]));
}

// ---- 枠のまとまり (chain でつないだ同じグループの見出しは direction を書かなくても 1 つの枠) ----

#[test]
fn layout_no_direction_steps_chain_headings_share_one_frame() {
    let document = doc(&steps(true));
    let (result, counts) = document.layout();
    assert_eq!(
        document.result_frame_rows(&result),
        vec![
            (
                "ci".to_string(),
                strings(&["ビルドする", "単体テスト", "結合テスト"]).tap_sorted(),
            ),
            (
                "dev".to_string(),
                strings(&["ブランチを切る", "変更を入れる", "レビューを受ける"]).tap_sorted(),
            ),
            (
                "release".to_string(),
                strings(&["ステージングに出す", "動作確認", "本番に出す"]).tap_sorted(),
            ),
        ],
        "グループごとに 1 つの枠 (B-0 の 9 つの枠ではない)"
    );
    assert_eq!(counts, FrameBoxCounts { boxed: 3, loose: 0 });
}

#[test]
fn layout_no_direction_d005_chain_and_join_both_apply() {
    // d005-no-direction: dev の 2 つの見出しが 1 つの枠、ビルドする/* --> 公開 が集約点でまとまる
    let document = doc(D005_NO_DIRECTION);
    let (result, _) = document.layout();
    let rows = document.result_frame_rows(&result);
    assert!(
        rows.contains(&(
            "dev".to_string(),
            strings(&["ブランチを切る", "変更を入れる"]).tap_sorted()
        )),
        "dev は 1 つの枠: {rows:?}"
    );
    assert_eq!(
        rows.iter().filter(|(group, _)| group == "dev").count(),
        1,
        "dev の枠は 1 つ"
    );
    let aggregates = document.aggregate_rows(&result);
    assert_eq!(aggregates.len(), 1, "集約は 1 組: {aggregates:?}");
    assert_eq!(aggregates[0].0, strings(&["単体テスト", "結合テスト"]));
    assert_eq!(aggregates[0].1, "公開");
    assert_eq!(aggregates[0].2, "ビルドする");
}

// 同じグループ (枠あり) の見出し 設計 と 実装 を、relations の 1 行だけでつなぐ文書。
// 設計 に子を置いて 設計 --> 実装 とつなぐと、実装 が子の隣に並んで旧経路でも 1 つの枠になる (縦に隣り合うメンバー)。
// つないだだけではまとめないことを見る文書では 設計 に子を置かない
fn same_group_headings(relation: &str, design_children: &str) -> String {
    format!(
        "---\ntitle: 同じグループの見出しをつなぐ\nmarkdag:\n    relations:\n        {relation}\n    groups:\n        a:\n            label: 開発チーム\n            boundary: true\n---\n\n# 新機能\n\n## 設計 %a\n{design_children}\n## 実装 %a\n### フロント\n\n## 公開\n"
    )
}

// 配置上の親子になった source と 実装 が同じグループでも、枠は 2 つのままで、配置は旧経路と同じ。direction: LR を書いた図も同じ
fn assert_frames_stay_apart(source_text: &str, source: &str, design_members: &[&str]) {
    let mut expected = vec![
        ("a".to_string(), strings(design_members).tap_sorted()),
        ("a".to_string(), strings(&["実装", "フロント"]).tap_sorted()),
    ];
    expected.sort();
    for text in [source_text.to_string(), with_lr(source_text)] {
        let document = doc(&text);
        let (result, counts) = document.layout();
        assert_eq!(
            document.label(result.graph.layout_parent[&document.id("実装")]),
            source,
            "前提: 実装 の配置上の親は {source}"
        );
        assert_eq!(document.result_frame_rows(&result), expected, "{text}");
        assert_eq!(counts, FrameBoxCounts { boxed: 2, loose: 0 }, "{text}");
        assert!(
            assert_same_as_old_path(
                &text,
                &document.input,
                &document.groups,
                &document.groups_of,
                &result
            ),
            "座標まで比べた: {text}"
        );
    }
}

#[test]
fn layout_no_direction_depends_between_same_group_headings_keeps_two_frames() {
    // まとめるのは chain でつないだときだけ (spec.md 並べ方 6、design.md 3.2 の 1 の (iii))
    let source = same_group_headings("depends:\n            - 設計 --> 実装", "");
    assert_frames_stay_apart(&source, "設計", &["設計"]);
}

#[test]
fn layout_no_direction_single_source_join_between_same_group_headings_keeps_two_frames() {
    // 始点が 1 つの join は集約せず、chain でもないので枠もまとめない (design.md 3.2 の 1 の (iii)、spec.md 集約 1)
    let source = same_group_headings(
        "join:\n            - 設計/API --> 実装",
        "### 画面\n### API\n",
    );
    assert_frames_stay_apart(&source, "API", &["設計", "画面", "API"]);
}

#[test]
fn layout_no_direction_chain_between_the_same_headings_makes_one_frame() {
    // depends と同じ文書で relations の行だけを chain にすると、1 つの枠にまとまる
    let source = same_group_headings("chain:\n            - 設計 --> 実装", "");
    let document = doc(&source);
    let (result, counts) = document.layout();
    assert_eq!(
        document.result_frame_rows(&result),
        vec![(
            "a".to_string(),
            strings(&["設計", "実装", "フロント"]).tap_sorted(),
        )]
    );
    assert_eq!(counts, FrameBoxCounts { boxed: 1, loose: 0 });
}

// ---- 書いた図と同じ配置 ----

#[test]
fn layout_no_direction_d005_same_as_the_same_document_with_lr() {
    // d005-no-direction と、それに direction: LR だけを足した文書は、配置の結果がすべて同じ
    let plain = doc(D005_NO_DIRECTION);
    let written = doc(&with_lr(D005_NO_DIRECTION));
    assert_eq!(written.direction, Some(Direction::Lr));
    assert_eq!(plain.layout(), written.layout());
}

#[test]
fn layout_no_direction_d005_files_place_alike() {
    // d005-no-direction.md と d005-lr-written.md (1 行目の見出しの文字だけが違う) の配置が同じ:
    // 枠のメンバー、集約の組、線の種類と両端は同じで、ルート以外の矩形と線の端はルートの幅の差だけ平行に動く
    let plain_doc = doc(D005_NO_DIRECTION);
    let written_doc = doc(D005_LR_WRITTEN);
    let (plain, plain_counts) = plain_doc.layout();
    let (written, written_counts) = written_doc.layout();
    assert_eq!(plain_counts, written_counts, "箱と loose の数");
    assert_eq!(
        plain_doc.result_frame_rows(&plain),
        written_doc.result_frame_rows(&written),
        "枠のメンバー"
    );
    assert_eq!(
        plain_doc.aggregate_rows(&plain),
        written_doc.aggregate_rows(&written),
        "集約の組"
    );
    assert!(!plain.aggregates.is_empty(), "書かない図にも集約がある");
    assert_eq!(plain.node_directions.len(), written.node_directions.len());

    let anchor = "ブランチを切る";
    let a = plain.rects[&plain_doc.id(anchor)];
    let b = written.rects[&written_doc.id(anchor)];
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    for (id, rect) in &plain.rects {
        if *id == plain_doc.root {
            continue;
        }
        let label = plain_doc.label(*id);
        let other = written.rects[&written_doc.id(&label)];
        assert!(
            same_rect(&shifted(rect, dx, dy), &other),
            "{label}: {rect:?} を ({dx}, {dy}) 動かすと {other:?}"
        );
    }
    let edge_rows = |document: &Doc, result: &LayoutDocumentResult, dx: f64, dy: f64| {
        result
            .edges
            .iter()
            .filter(|edge| edge.edge.source != document.root)
            .map(|edge| {
                (
                    edge.edge.kind,
                    document.label(edge.edge.source),
                    document.label(edge.edge.target),
                    [edge.source[0] + dx, edge.source[1] + dy],
                    [edge.target[0] + dx, edge.target[1] + dy],
                    edge.direction,
                    edge.aggregate,
                )
            })
            .collect::<Vec<_>>()
    };
    let plain_edges = edge_rows(&plain_doc, &plain, dx, dy);
    let written_edges = edge_rows(&written_doc, &written, 0.0, 0.0);
    assert_eq!(plain_edges.len(), written_edges.len(), "線の数");
    for (p, w) in plain_edges.iter().zip(&written_edges) {
        assert_eq!((p.0, &p.1, &p.2, p.5, p.6), (w.0, &w.1, &w.2, w.5, w.6));
        assert!(
            close(p.3[0], w.3[0])
                && close(p.3[1], w.3[1])
                && close(p.4[0], w.4[0])
                && close(p.4[1], w.4[1]),
            "{} → {} の端: {:?} {:?} と {:?} {:?}",
            p.1,
            p.2,
            p.3,
            p.4,
            w.3,
            w.4
        );
    }
    for (p, w) in plain.aggregates.iter().zip(&written.aggregates) {
        assert!(
            close(p.point[0] + dx, w.point[0]) && close(p.point[1] + dy, w.point[1]),
            "集約点 {:?} と {:?}",
            p.point,
            w.point
        );
    }
}

#[test]
fn layout_no_direction_d004_chain_loose_same_as_lr_written() {
    // d004-chain-loose から direction を外した文書: chain のまとまりで 前半 と 後半 が 実装 を一部共有し、後半 は loose。
    // 書いた図 (direction: LR を足した同じ文書) と枠、箱の数、配置が同じ
    let plain = doc(D004_CHAIN_LOOSE_NO_DIRECTION);
    let written = doc(&with_lr(D004_CHAIN_LOOSE_NO_DIRECTION));
    let graph = project(&plain.input).unwrap();
    let children_of = layout_children_of(&graph);
    let merged = compute_frames_directed(&graph, &plain.groups, &plain.groups_of, &children_of);
    let (result, counts) = plain.layout();
    assert_eq!(
        plain.result_frame_rows(&result),
        plain.frame_rows(&merged),
        "枠は chain のまとまりを足したもの"
    );
    assert_eq!(
        plain.result_frame_rows(&result),
        vec![
            (
                "back".to_string(),
                strings(&[
                    "実装",
                    "一覧画面",
                    "登録画面",
                    "検証",
                    "結合テスト",
                    "受入テスト"
                ])
                .tap_sorted(),
            ),
            (
                "front".to_string(),
                strings(&[
                    "設計",
                    "画面設計",
                    "API設計",
                    "実装",
                    "一覧画面",
                    "登録画面"
                ])
                .tap_sorted(),
            ),
        ]
    );
    assert_eq!(
        counts,
        FrameBoxCounts { boxed: 1, loose: 1 },
        "後半 は loose"
    );
    assert_eq!((result, counts), written.layout());
}

// ---- join も chain の枠もない図は旧経路のまま ----

#[test]
fn layout_no_direction_without_join_or_chain_frames_is_old_path() {
    // どれも、集約の組ができず、chain のまとまりで枠が変わらない文書
    let cases: Vec<(&str, Doc)> = vec![
        ("join も chain もない", doc(NO_JOIN_NO_CHAIN)),
        (
            "chain が別々のグループの見出しをつなぐ (release)",
            doc(&release(false)),
        ),
        ("始点が 1 つの join", doc(SINGLE_SOURCE_JOIN)),
        (
            "chain の同じグループに boundary がない (steps の枠なし)",
            doc(&steps(false)),
        ),
        (
            "閉じて始点が 1 つになった join (plan の 調査 と 実装 を閉じる)",
            doc(PLAN).fold(&["調査", "実装"]),
        ),
    ];
    let mut compared = 0;
    for (name, document) in &cases {
        assert_eq!(document.direction, None, "{name}: direction なし");
        let (result, _) = document.layout();
        if assert_same_as_old_path(
            name,
            &document.input,
            &document.groups,
            &document.groups_of,
            &result,
        ) {
            compared += 1;
        }
    }
    assert_eq!(compared, cases.len(), "どの文書も座標まで比べた");
}

// 審判のコーパス (tests/fixtures/judge/expected/*.json) の文書。開閉は既定 (initialExpandLevel) と全部開いた形
struct CorpusCase {
    name: String,
    input: LayoutInput,
    groups: Vec<GroupDef>,
    groups_of: IndexMap<u32, Vec<String>>,
}

fn judge_corpus() -> Vec<CorpusCase> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/judge/expected");
    let mut files: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    files.sort();
    let mut cases = Vec::new();
    for path in files {
        let expected: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        let file = path.file_name().unwrap().to_str().unwrap().to_string();
        let (parsed, model) = judge_shape::boundary_from_expected(&expected).unwrap();
        let parsed: ParsedDocument = serde_json::from_value(parsed).unwrap();
        // 審判のコーパスに direction を書いた文書はない (書いた文書は比べの外)
        if model.get("direction").is_some_and(|value| !value.is_null()) {
            continue;
        }
        let groups: Vec<GroupDef> = serde_json::from_value(model["groups"].clone()).unwrap();
        let groups_of: IndexMap<u32, Vec<String>> = model["groupsOf"]
            .as_array()
            .unwrap()
            .iter()
            .map(|pair| serde_json::from_value(pair.clone()).unwrap())
            .collect();
        let relations: Vec<LayoutInputRelation> =
            serde_json::from_value(model["relations"].clone()).unwrap();
        let suppress: Vec<u32> = serde_json::from_value(model["suppressRootLine"].clone()).unwrap();
        let expand = judge_harness::expand_level_of(&parsed.frontmatter);
        let initial = judge_harness::initial_fold(&parsed.nodes, expand);
        for (key, folded) in [("layout", IndexSet::new()), ("layoutFolded", initial)] {
            if key == "layoutFolded" && folded.is_empty() {
                continue;
            }
            cases.push(CorpusCase {
                name: format!("{file}:{key}"),
                input: judge_harness::layout_input(&parsed.nodes, &relations, &suppress, &folded),
                groups: groups.clone(),
                groups_of: groups_of.clone(),
            });
        }
    }
    cases
}

// 集約の組ができるか、chain のまとまりで枠の分け方が変わるか (design.md 3.2 の 3 と 6.1 の定義)
fn occurs(case: &CorpusCase) -> bool {
    let options = LayoutOptions {
        direction: None,
        ..LAYOUT_DEFAULTS
    };
    let structure =
        directed_structure(&case.input, &case.groups, &case.groups_of, &options).unwrap();
    let graph = project(&case.input).unwrap();
    let frames = compute_frames(
        &graph,
        &case.groups,
        &case.groups_of,
        &layout_children_of(&graph),
    );
    !structure.aggregates.is_empty() || structure.frames != frames
}

#[test]
fn layout_no_direction_judge_corpus_follows_the_written_notation() {
    // 審判のコーパスの direction を書かない文書: 集約かまとまりが起きる文書は direction: LR を書いた同じ文書と同じ結果、
    // 起きない文書は旧経路の写しと同じ (loose の枠がある文書は座標を比べず、欄だけ見る)
    let lr = LayoutOptions {
        direction: Some(Direction::Lr),
        ..LAYOUT_DEFAULTS
    };
    let (mut changed, mut kept, mut kept_without_coordinates) = (0, 0, 0);
    let mut failures: Vec<String> = Vec::new();
    for case in judge_corpus() {
        let result = layout_document_with_counts(
            &case.input,
            &case.groups,
            &case.groups_of,
            Some(LAYOUT_DEFAULTS),
            None,
        )
        .unwrap();
        if occurs(&case) {
            let written = layout_document_with_counts(
                &case.input,
                &case.groups,
                &case.groups_of,
                Some(lr.clone()),
                None,
            )
            .unwrap();
            if result != written {
                failures.push(format!(
                    "{}: 集約かまとまりが起きるのに direction: LR を書いた結果と違う (集約 {} 組、書いた図は {} 組)",
                    case.name,
                    result.0.aggregates.len(),
                    written.0.aggregates.len()
                ));
            }
            changed += 1;
        } else if assert_same_as_old_path(
            &case.name,
            &case.input,
            &case.groups,
            &case.groups_of,
            &result.0,
        ) {
            kept += 1;
        } else {
            kept_without_coordinates += 1;
        }
    }
    eprintln!(
        "審判のコーパス: 書いた図と同じになるはずの文書 {changed}、旧経路と座標まで同じ {kept}、loose があり欄だけ見た {kept_without_coordinates}"
    );
    assert!(changed > 0 && kept > 0, "どちらの側の文書もある");
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn layout_no_direction_lr_written_without_join_or_chain_frames_matches_unwritten() {
    // 関門の「直す 11」: GUI の「向き」で「左から右」(direction: LR を書く) と「書かない」を選んでも図が変わらない。
    // 集約もまとまりも起きない枠のある文書で、direction: LR を書いた結果の矩形が書かない結果と 1e-6 以内で同じ
    // (枠のない文書は layout_ranges の 15.4 の試験がすでに見ている)
    let sources: Vec<(String, Doc, Doc)> = vec![
        (
            "release (chain が別々のグループ)".to_string(),
            doc(&release(false)),
            doc(&with_lr(&release(false))),
        ),
        (
            "始点が 1 つの join".to_string(),
            doc(SINGLE_SOURCE_JOIN),
            doc(&with_lr(SINGLE_SOURCE_JOIN)),
        ),
    ];
    let mut failures: Vec<String> = Vec::new();
    for (name, plain, written) in &sources {
        let (a, _) = plain.layout();
        let (b, _) = written.layout();
        assert_eq!(
            plain.result_frame_rows(&a),
            written.result_frame_rows(&b),
            "{name}: 枠"
        );
        for (id, rect) in &a.rects {
            let other = b.rects[id];
            if !same_rect(rect, &other) {
                failures.push(format!(
                    "{name}: {} の矩形 {rect:?} と {other:?}",
                    plain.label(*id)
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

// 並べ替えた写しを返す小さな補助 (期待の表を書きやすくする)
trait TapSorted {
    fn tap_sorted(self) -> Self;
}

impl TapSorted for Vec<String> {
    fn tap_sorted(mut self) -> Self {
        self.sort();
        self
    }
}
