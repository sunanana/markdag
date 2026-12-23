// 向きつきの経路の入口と、配置の前に決める構造 (段 2 の確かめること。design.md 3.2 と 15.2)。
// direction を書いた図だけ uses_directions が真になり、配置の前に次を決める:
//   集約の組 (join_aggregates)、行き先の配置上の親の付け替え (place_after_common_parent)、
//   chain のまとまりを足した枠 (compute_frames_directed)、集約点を置く枠 (JoinAggregate.frame)、
//   範囲の木 (direction_ranges)、集約点のいる範囲 (JoinAggregate.point_range)。
// directed_structure はそれを 3.2 の順に組んだもの (段 4 へ渡す構造。境界には出さない)。
// 期待は関係 (枠のメンバー、範囲の木の形、配置上の親、集約の組の元の項目と行き先と枠) だけで書き、座標は見ない。
// 入力の Markdown は見本と設計のレビューの入力を写したもの。ノードの大きさは配置の流れの単体テストと同じ疑似の値。
// 関数名は `cargo test -p markdag-core layout_directed` で選ばれるよう layout_directed_ で始め、15.2 の項目を名前に入れる。
use indexmap::IndexMap;
use markdag_core::layout::aggregate::{JoinAggregate, join_aggregates, place_after_common_parent};
use markdag_core::layout::frames::{Frame, compute_frames_directed, frame_blocks};
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions, layout_children_of};
use markdag_core::layout::pipeline::{
    DirectedStructure, directed_structure, layout_document_with_counts, uses_directions,
};
use markdag_core::layout::placement::{Slot, placement_tree};
use markdag_core::layout::project::{VisibleEdgeKind, VisibleGraph, project};
use markdag_core::layout::ranges::{DirectionRange, RangeTree, direction_ranges};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, RelationKind, Severity,
};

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
    Doc {
        input: LayoutInput {
            name: "layout-directed".to_string(),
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
    // 1 行目の文字でノードを引く (引く文字は文書の中で 1 つだけのものに限る)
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

    fn uses(&self) -> bool {
        uses_directions(&self.groups, &self.options())
    }

    fn structure(&self) -> DirectedStructure {
        let structure =
            directed_structure(&self.input, &self.groups, &self.groups_of, &self.options())
                .expect("向きつきの経路の構造を作れる");
        self.check(&structure);
        structure
    }

    // project の配置上の親 (付け替える前)
    fn projected_parent(&self, label: &str) -> String {
        let graph = project(&self.input).unwrap();
        self.label(graph.layout_parent[&self.id(label)])
    }

    fn parent_in(&self, graph: &VisibleGraph, label: &str) -> String {
        self.label(graph.layout_parent[&self.id(label)])
    }

    // 枠をグループと、メンバーの文字の並び (members の順) で
    fn frame_rows(&self, frames: &[Frame]) -> Vec<(String, Vec<String>)> {
        frames
            .iter()
            .map(|frame| (frame.group.id.clone(), self.names(&frame.members)))
            .collect()
    }

    // グループの枠の添字 (frames の添字)。この試験の文書ではグループごとに枠は 1 つ
    fn frame_of(&self, structure: &DirectedStructure, group: &str) -> usize {
        let found: Vec<usize> = structure
            .frames
            .iter()
            .enumerate()
            .filter(|(_, frame)| frame.group.id == group)
            .map(|(index, _)| index)
            .collect();
        assert_eq!(found.len(), 1, "グループ {group} の枠がちょうど 1 つ");
        found[0]
    }

    // 集約の組を (元の項目, 行き先, 共通の親, 集約点の枠のグループ) で
    fn aggregate_rows(
        &self,
        structure: &DirectedStructure,
    ) -> Vec<(Vec<String>, String, String, Option<String>)> {
        structure
            .aggregates
            .iter()
            .map(|aggregate| {
                (
                    self.names(&aggregate.sources),
                    self.label(aggregate.target),
                    self.label(aggregate.common_parent),
                    aggregate
                        .frame
                        .map(|frame| structure.frames[frame].group.id.clone()),
                )
            })
            .collect()
    }

    // どの文書でも成り立つ関係 (3.2 の 3、8、9、10 の定義から)
    fn check(&self, structure: &DirectedStructure) {
        let graph = &structure.graph;
        let order: IndexMap<u32, usize> = graph
            .nodes
            .iter()
            .enumerate()
            .map(|(index, node)| (node.id, index))
            .collect();
        let mut previous_origin: Option<usize> = None;
        for aggregate in &structure.aggregates {
            assert!(aggregate.sources.len() >= 2, "集約の始点は 2 つ以上");
            let positions: Vec<usize> = aggregate.sources.iter().map(|id| order[id]).collect();
            assert!(
                positions.windows(2).all(|pair| pair[0] < pair[1]),
                "sources はドキュメントの順"
            );
            let relation = &self.input.relations[aggregate.origin];
            assert_eq!(
                relation.kind,
                RelationKind::Join,
                "origin は join の relation"
            );
            assert_eq!(relation.target, aggregate.target);
            assert_eq!(aggregate.edges.len(), aggregate.sources.len());
            for &index in &aggregate.edges {
                let edge = &graph.edges[index];
                assert_eq!(edge.kind, VisibleEdgeKind::Join);
                assert!(!edge.excluded_from_layout, "配置から外した線は組に入れない");
                assert_eq!(edge.target, aggregate.target);
                assert!(aggregate.sources.contains(&edge.source));
                let first = edge.member_relation_indexes[0];
                assert_eq!(
                    self.input.relations[first].origin, relation.origin,
                    "組の線は同じ join の行"
                );
            }
            if let Some(previous) = previous_origin {
                assert!(previous < aggregate.origin, "組は origin の小さい順");
            }
            previous_origin = Some(aggregate.origin);
            if let Some(frame) = aggregate.frame {
                let members = &structure.frames[frame].members;
                assert!(aggregate.sources.iter().all(|id| members.contains(id)));
                assert!(!members.contains(&aggregate.target));
                assert!(
                    structure
                        .blocks
                        .blocks
                        .iter()
                        .any(|block| block.frame == frame),
                    "集約点の枠は箱にした枠"
                );
            }
            assert!(aggregate.point_range < structure.ranges.ranges.len());
        }
        let ranges = &structure.ranges;
        assert_eq!(ranges.ranges[0].frame, None, "0 番は図全体");
        assert_eq!(ranges.ranges[0].parent, None);
        // 見えない枠 (direction を書いた枠のないグループ) の範囲は、ここでは frame が None で、boxes の同じ添字の範囲が持つ
        // (design.md 4.6。deviations.md の FX3-04)
        let hidden = ranges
            .ranges
            .iter()
            .skip(1)
            .filter(|range| range.frame.is_none())
            .count();
        assert_eq!(
            ranges.ranges.len(),
            1 + structure.blocks.blocks.len() + hidden,
            "範囲は図全体、箱にした描く枠、範囲にした見えない枠ごとに 1 つ"
        );
        assert_eq!(structure.boxes.ranges.ranges.len(), ranges.ranges.len());
        assert_eq!(structure.boxes.ranges.range_of, ranges.range_of);
        for (index, range) in ranges.ranges.iter().enumerate().skip(1) {
            let Some(frame) = range.frame else {
                let frame = structure.boxes.ranges.ranges[index]
                    .frame
                    .expect("0 番のほかは枠の範囲");
                assert!(
                    !structure.boxes.frames[frame].drawn(),
                    "範囲 {index} は見えない枠の範囲"
                );
                assert!(
                    structure
                        .boxes
                        .blocks
                        .blocks
                        .iter()
                        .any(|block| block.frame == frame),
                    "範囲 {index} の見えない枠は箱にした枠"
                );
                continue;
            };
            assert_eq!(structure.boxes.ranges.ranges[index].frame, Some(frame));
            assert!(
                structure
                    .blocks
                    .blocks
                    .iter()
                    .any(|block| block.frame == frame),
                "範囲 {index} の枠は箱にした枠"
            );
            assert!(
                range
                    .parent
                    .is_some_and(|parent| parent < ranges.ranges.len())
            );
        }
        assert_eq!(
            ranges.range_of.len(),
            graph.nodes.len(),
            "range_of は見えているノード全部 (ルートも)"
        );
    }
}

// 範囲の添字。frame は frames の添字
fn range_of_frame(structure: &DirectedStructure, frame: usize) -> Option<usize> {
    let found: Vec<usize> = structure
        .ranges
        .ranges
        .iter()
        .enumerate()
        .filter(|(_, range)| range.frame == Some(frame))
        .map(|(index, _)| index)
        .collect();
    assert!(found.len() <= 1, "枠の範囲は 1 つまで");
    found.first().copied()
}

fn range_tree(structure: &DirectedStructure) -> &RangeTree {
    &structure.ranges
}

fn range_at(structure: &DirectedStructure, index: usize) -> &DirectionRange {
    &structure.ranges.ranges[index]
}

// ---- 入力の Markdown ----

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

// 見本 release (chain) と release-c (join) の形。direction は図全体、group_direction は 3 つのグループに同じ値
fn release(direction: Option<&str>, group_direction: Option<&str>, joins: bool) -> String {
    let mut source = String::from("---\ntitle: 新機能リリースの流れ\nmarkdag:\n");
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
    for (id, label) in [
        ("design", "設計チーム"),
        ("build", "開発チーム"),
        ("qa", "品質保証"),
    ] {
        source.push_str(&format!(
            "        {id}:\n            label: {label}\n            boundary: true\n"
        ));
        if let Some(value) = group_direction {
            source.push_str(&format!("            direction: {value}\n"));
        }
    }
    source.push_str("---\n\n");
    source.push_str(RELEASE_BODY);
    source
}

// 見本 steps の形
fn steps(direction: Option<&str>, group_direction: Option<&str>) -> String {
    let mut source = String::from("---\ntitle: リリース作業の手順\nmarkdag:\n");
    if let Some(value) = direction {
        source.push_str(&format!("    direction: {value}\n"));
    }
    source.push_str(
        "    relations:\n        chain:\n            - ブランチを切る --> 変更を入れる --> レビューを受ける --> ビルドする --> 単体テスト --> 結合テスト --> ステージングに出す --> 動作確認 --> 本番に出す\n    groups:\n",
    );
    for (id, label) in [("dev", "開発"), ("ci", "CI"), ("release", "リリース")] {
        source.push_str(&format!(
            "        {id}:\n            label: {label}\n            boundary: true\n"
        ));
        if let Some(value) = group_direction {
            source.push_str(&format!("            direction: {value}\n"));
        }
    }
    source.push_str(
        "---\n\n# リリース作業の手順\n\n## ブランチを切る %dev\n## 変更を入れる %dev\n## レビューを受ける %dev\n\n## ビルドする %ci\n## 単体テスト %ci\n## 結合テスト %ci\n\n## ステージングに出す %release\n## 動作確認 %release\n## 本番に出す %release\n",
    );
    source
}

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

// 設計のレビュー A-03: 同じメンバーで向きの違う 2 つの枠
const SAME_MEMBERS_TWO_DIRECTIONS: &str = "---
title: 同じメンバーの枠で向きが違う
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
    groups:
        phase:
            label: 工程
            boundary: true
            direction: LR
        owner:
            label: 担当
            boundary: true
            direction: TB
---

# 新機能

## 設計 %phase %owner
### 画面設計
### API設計

## 実装
";

// 設計のレビュー A-04: 向きの違う内側の枠から集約する
const INNER_FRAME_SOURCES: &str = "---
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

// 設計のレビュー A-06: 行き先がトップレベルでない集約 (枠なし)
const NESTED_TARGET_NO_GROUPS: &str = "---
title: 行き先がトップレベルでない集約
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 公開/告知
---

# 新機能

## 設計
### 画面設計
### API設計

## 公開
### 告知
";

// 設計のレビュー A-07: 同じ行き先へ 2 つの join の行 (調査が先)
const TWO_JOINS_RESEARCH_FIRST: &str = "---
title: 同じ行き先へ 2 つの join の行
markdag:
    direction: TB
    relations:
        join:
            - 調査/* --> 実装
            - 設計/* --> 実装
---

# 新機能

## 調査
### 競合調査
### 利用者調査

## 設計
### 画面設計
### API設計

## 実装
";

// 設計のレビュー A-08: 出口に置けず後戻りする行き先
const FALLBACK_TARGET: &str = "---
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

// 設計のレビュー A-09: 元の項目に共通の親そのものが入る (`/**`)
const SELF_INCLUDED_WITH_DB: &str = "---
title: 元の項目に共通の親そのものが入る
markdag:
    direction: TB
    relations:
        join:
            - 設計/** --> 実装
    groups:
        design:
            label: 設計チーム
            boundary: true
---

# 新機能

## 設計 %design
### 画面設計
### API設計
### DB設計

## 実装
";

// 設計のレビュー A-12: chain のまとまりで一部共有になる枠
const PARTLY_SHARED_BY_CHAIN: &str = "---
title: chain のまとまりで一部共有になる枠
markdag:
    direction: TB
    relations:
        chain:
            - 設計 --> 実装 --> 検証
    groups:
        front:
            label: 前半
            boundary: true
            direction: LR
        back:
            label: 後半
            boundary: true
            direction: LR
---

# 新機能

## 設計 %front
### 画面設計

## 実装 %front %back
### 一覧画面

## 検証 %back
### 結合テスト
";

// 設計のレビュー A-13: 行き先だけが上から下の枠の中 (図全体の direction は書かない)
const TARGET_ONLY_IN_TB_FRAME: &str = "---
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

// 設計のレビュー A-16: ルートが枠のメンバー
const ROOT_IN_FRAME: &str = "---
title: ルートが枠のメンバー
markdag:
    direction: TB
    groups:
        all:
            label: 全体
            boundary: true
            direction: LR
---

# 新機能 %all

## 設計
### 画面設計

## 実装
";

// 設計のレビュー B-01: 入れ子の行き先への join
const NESTED_TARGET_WITH_GROUPS: &str = "---
title: 入れ子の行き先への join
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

// 設計のレビュー B-05: 同じ行き先への 2 つの join の行 (設計が先)
const TWO_JOINS_DESIGN_FIRST: &str = "---
title: 同じ行き先への 2 つの join の行
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
            - 調査/* --> 実装
    groups:
        research:
            label: 調査チーム
            boundary: true
        design:
            label: 設計チーム
            boundary: true
---

# 同じ行き先への 2 つの join の行

## 調査 %research
### 市場
### 競合

## 設計 %design
### 画面設計
### API設計

## 実装
";

// 設計のレビュー B-12: 折りたたみで閉路になる join の線 (閉じるのは試験の側で)
const EXCLUDED_JOIN_EDGE: &str = "---
title: 折りたたみで閉路になる join の線
markdag:
    direction: TB
    relations:
        depends:
            - 結果 --> 準備/y2
        join:
            - 調査/x1 & 準備/y1 --> 結果
---

# 折りたたみで閉路になる join の線

## 調査
### x1

## 準備
### y1
### y2

## 結果
";

// 設計のレビュー B-14: 自分を含む集約 (`/**`)
const SELF_INCLUDED: &str = "---
title: 自分を含む集約
markdag:
    direction: TB
    relations:
        join:
            - 設計/** --> 実装
    groups:
        design:
            label: 設計チーム
            boundary: true
---

# 自分を含む集約

## 設計 %design
### 画面設計
### API設計

## 実装
";

const SINGLE_SOURCE_JOIN: &str = "---
title: 始点が 1 つの join
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
---

# 新機能

## 設計
### 画面設計

## 実装
";

const SOURCES_IN_TWO_FRAMES: &str = "---
title: 始点が 2 つの枠にまたがる join
markdag:
    direction: TB
    relations:
        join:
            - 設計/画面設計 & 実装/一覧画面 --> 検証
    groups:
        design:
            label: 設計チーム
            boundary: true
        build:
            label: 開発チーム
            boundary: true
---

# 新機能

## 設計 %design
### 画面設計

## 実装 %build
### 一覧画面

## 検証
";

const NESTED_FRAMES_OUTER_LR: &str = "---
title: 外が左から右、内は書かない入れ子の枠
markdag:
    direction: TB
    groups:
        outer:
            label: 外
            boundary: true
            direction: LR
        inner:
            label: 内
            boundary: true
            members:
                - 設計/*
---

# 新機能

## 設計 %outer
### 画面設計
### API設計

## 実装
";

// boundary のないグループにだけ direction を書いた文書 (U3。範囲にならず warning)
fn unbounded_group_direction(direction: Option<&str>, with_key: bool) -> String {
    let mut source = String::from("---\ntitle: 枠のないグループの向き\nmarkdag:\n");
    if let Some(value) = direction {
        source.push_str(&format!("    direction: {value}\n"));
    }
    source.push_str("    groups:\n        x:\n            label: エックス\n");
    if with_key {
        source.push_str("            direction: LR\n");
    }
    source.push_str(
        "        y:\n            label: ワイ\n            boundary: true\n---\n\n# 新機能\n\n## 設計 %x\n### 画面設計\n### API設計\n\n## 実装 %y\n### 一覧画面\n",
    );
    source
}

// ---- 経路の分岐 (uses_directions と入口) ----

#[test]
fn layout_directed_15_2_uses_directions_follows_the_written_keys() {
    assert!(
        !doc(&release(None, None, false)).uses(),
        "release は書いていない"
    );
    assert!(doc(&release(Some("TB"), None, false)).uses(), "release-tb");
    assert!(
        doc(&release(Some("LR"), None, false)).uses(),
        "direction: LR だけでも真"
    );
    assert!(
        doc(&release(None, Some("LR"), false)).uses(),
        "boundary: true のグループの direction だけでも真"
    );
    assert!(
        !doc(&unbounded_group_direction(None, true)).uses(),
        "boundary のないグループにだけ direction"
    );
    assert!(doc(&unbounded_group_direction(Some("TB"), true)).uses());
    assert!(!doc(PLAN).uses());
    assert!(!doc(&steps(None, None)).uses());
}

#[test]
fn layout_directed_15_2_entry_ignores_direction_of_a_group_without_boundary() {
    // boundary のないグループの direction は経路を変えない: 欄を消した文書と配置の結果が同じ
    let with_key = doc(&unbounded_group_direction(None, true));
    let without_key = doc(&unbounded_group_direction(None, false));
    let (written, written_counts) = layout_document_with_counts(
        &with_key.input,
        &with_key.groups,
        &with_key.groups_of,
        Some(with_key.options()),
        None,
    )
    .unwrap();
    let (plain, plain_counts) = layout_document_with_counts(
        &without_key.input,
        &without_key.groups,
        &without_key.groups_of,
        Some(without_key.options()),
        None,
    )
    .unwrap();
    assert_eq!(written, plain);
    assert_eq!(written_counts, plain_counts);
}

#[test]
fn layout_directed_15_2_undirected_joins_take_the_common_parent() {
    // plan.md と、release を join に直して direction を書かない文書: 集約の組ができるので向きつきの経路に入り、
    // 配置の結果の graph は directed_structure と同じ (行き先の配置上の親を共通の親に替えたもの)。
    // 作った図を見る 18/18 (D-005 の決定 d)。0.14.0 までの段の期待 (名前 layout_directed_15_2_undirected_joins_keep_the_projected_layout_parent)
    // は project のままだった (deviations.md の F11-06)
    for source in [PLAN.to_string(), release(None, None, true)] {
        let document = doc(&source);
        assert!(!document.uses());
        let (result, _) = layout_document_with_counts(
            &document.input,
            &document.groups,
            &document.groups_of,
            Some(document.options()),
            None,
        )
        .unwrap();
        let projected = project(&document.input).unwrap();
        let structure = document.structure();
        assert!(!structure.aggregates.is_empty());
        assert_ne!(result.graph.layout_parent, projected.layout_parent);
        assert_eq!(result.graph, structure.graph);
    }
}

#[test]
fn layout_directed_15_2_undirected_steps_frames_are_compute_frames_directed() {
    // steps.md (direction なし) の枠は compute_frames_directed と同じ (chain のまとまりを足す)。
    // 作った図を見る 18/18 (D-005 の決定 d)。0.14.0 までの段の期待 (名前 layout_directed_15_2_undirected_steps_frames_are_compute_frames)
    // は compute_frames と同じ 9 つの枠だった (deviations.md の F11-07)
    let document = doc(&steps(None, None));
    let graph = project(&document.input).unwrap();
    let expected = compute_frames_directed(
        &graph,
        &document.groups,
        &document.groups_of,
        &layout_children_of(&graph),
    );
    let (result, _) = layout_document_with_counts(
        &document.input,
        &document.groups,
        &document.groups_of,
        Some(document.options()),
        None,
    )
    .unwrap();
    let frames: Vec<Frame> = result
        .frames
        .iter()
        .map(|item| item.frame.clone())
        .collect();
    assert_eq!(frames, expected);
    assert_eq!(frames.len(), 3, "chain の見出しはグループごとに 1 つの枠");
}

// ---- 枠のまとまり (compute_frames_directed) ----

fn steps_frames_expected() -> Vec<(String, Vec<String>)> {
    vec![
        (
            "dev".to_string(),
            vec![
                "ブランチを切る".to_string(),
                "変更を入れる".to_string(),
                "レビューを受ける".to_string(),
            ],
        ),
        (
            "ci".to_string(),
            vec![
                "ビルドする".to_string(),
                "単体テスト".to_string(),
                "結合テスト".to_string(),
            ],
        ),
        (
            "release".to_string(),
            vec![
                "ステージングに出す".to_string(),
                "動作確認".to_string(),
                "本番に出す".to_string(),
            ],
        ),
    ]
}

fn sorted(mut rows: Vec<(String, Vec<String>)>) -> Vec<(String, Vec<String>)> {
    for row in &mut rows {
        row.1.sort();
    }
    rows.sort();
    rows
}

#[test]
fn layout_directed_15_2_frames_chain_headings_join_one_frame_steps_tb_lr() {
    let document = doc(&steps(Some("TB"), Some("LR")));
    let graph = project(&document.input).unwrap();
    let frames = compute_frames_directed(
        &graph,
        &document.groups,
        &document.groups_of,
        &layout_children_of(&graph),
    );
    assert_eq!(
        sorted(document.frame_rows(&frames)),
        sorted(steps_frames_expected())
    );
    let structure = document.structure();
    assert_eq!(
        sorted(document.frame_rows(&structure.frames)),
        sorted(steps_frames_expected())
    );
}

#[test]
fn layout_directed_15_2_frames_chain_headings_join_one_frame_steps_lr_tb() {
    let document = doc(&steps(Some("LR"), Some("TB")));
    let structure = document.structure();
    assert_eq!(
        sorted(document.frame_rows(&structure.frames)),
        sorted(steps_frames_expected())
    );
}

#[test]
fn layout_directed_15_2_frames_release_tb_lr_has_three_frames() {
    let document = doc(&release(Some("TB"), Some("LR"), false));
    let structure = document.structure();
    let rows = sorted(document.frame_rows(&structure.frames));
    let expected = sorted(vec![
        (
            "design".to_string(),
            vec!["設計", "画面設計", "API設計"]
                .into_iter()
                .map(String::from)
                .collect(),
        ),
        (
            "build".to_string(),
            vec![
                "実装",
                "フロントエンド",
                "一覧画面",
                "登録フォーム",
                "テスト",
                "バックエンド",
                "検索API",
                "登録API",
                "テスト",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
        ),
        (
            "qa".to_string(),
            vec!["検証", "結合テスト", "受入テスト"]
                .into_iter()
                .map(String::from)
                .collect(),
        ),
    ]);
    assert_eq!(rows, expected);
}

#[test]
fn layout_directed_15_2_frames_chain_across_groups_is_not_merged() {
    // 設計 --> 実装 は違うグループの chain なので、設計 の枠に 実装 は入らない (配置上の親子でも)
    let document = doc(&release(Some("TB"), Some("LR"), false));
    let structure = document.structure();
    assert_eq!(document.parent_in(&structure.graph, "実装"), "設計");
    let design = &structure.frames[document.frame_of(&structure, "design")];
    assert!(design.members.contains(&document.id("設計")));
    assert!(!design.members.contains(&document.id("実装")));
    let build = &structure.frames[document.frame_of(&structure, "build")];
    assert!(!build.members.contains(&document.id("設計")));
}

#[test]
fn layout_directed_15_2_frames_partly_shared_by_chain_makes_back_loose() {
    // A-12: chain のまとまりで 前半 と 後半 が一部共有になり、後に選ぶ 後半 は loose (範囲にならない)
    let document = doc(PARTLY_SHARED_BY_CHAIN);
    let graph = project(&document.input).unwrap();
    let children_of = layout_children_of(&graph);
    let frames =
        compute_frames_directed(&graph, &document.groups, &document.groups_of, &children_of);
    let mut rows = document.frame_rows(&frames);
    for row in &mut rows {
        row.1.sort();
    }
    let mut expected = vec![
        (
            "front".to_string(),
            vec!["設計", "画面設計", "実装", "一覧画面"]
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>(),
        ),
        (
            "back".to_string(),
            vec!["実装", "一覧画面", "検証", "結合テスト"]
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>(),
        ),
    ];
    for row in &mut expected {
        row.1.sort();
    }
    assert_eq!(rows, expected);
    let blocks = frame_blocks(&graph, &frames, &children_of);
    let back = frames
        .iter()
        .position(|frame| frame.group.id == "back")
        .unwrap();
    assert_eq!(blocks.loose, vec![back]);

    let structure = document.structure();
    let back = document.frame_of(&structure, "back");
    assert_eq!(structure.blocks.loose, vec![back]);
    assert_eq!(
        range_of_frame(&structure, back),
        None,
        "loose の枠は範囲にならない"
    );
    assert_eq!(range_tree(&structure).ranges.len(), 2);
    let front =
        range_of_frame(&structure, document.frame_of(&structure, "front")).expect("前半 は範囲");
    assert_eq!(range_at(&structure, front).direction, Direction::Lr);
}

// ---- 集約の組と配置上の親 ----

#[test]
fn layout_directed_15_2_aggregates_release_tb_c_three_groups() {
    let document = doc(&release(Some("TB"), None, true));
    let structure = document.structure();
    let s = |items: &[&str]| {
        items
            .iter()
            .map(|item| item.to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        document.aggregate_rows(&structure),
        vec![
            (
                s(&["画面設計", "API設計"]),
                "実装".to_string(),
                "設計".to_string(),
                Some("design".to_string()),
            ),
            (
                s(&[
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
                s(&["結合テスト", "受入テスト"]),
                "公開".to_string(),
                "検証".to_string(),
                Some("qa".to_string()),
            ),
        ]
    );
    assert_eq!(document.parent_in(&structure.graph, "実装"), "設計");
    assert_eq!(document.parent_in(&structure.graph, "検証"), "実装");
    assert_eq!(document.parent_in(&structure.graph, "公開"), "検証");
}

#[test]
fn layout_directed_15_2_aggregates_top_level_target_has_no_tree_edge_from_root() {
    // 付け替えは hints から配置上の親を採った (ルートからの線を抑えた) 行き先にだけ当たる
    let document = doc(&release(Some("TB"), None, true));
    let structure = document.structure();
    let target = document.id("実装");
    assert!(
        !structure
            .graph
            .edges
            .iter()
            .any(|edge| edge.kind == VisibleEdgeKind::Tree && edge.target == target),
        "ルート → 実装 の tree の線はない"
    );
    assert_ne!(
        document.projected_parent("実装"),
        "設計",
        "前提: project の親は替える前の値"
    );
    assert_eq!(document.parent_in(&structure.graph, "実装"), "設計");
}

#[test]
fn layout_directed_15_2_aggregates_folded_sources_make_no_group() {
    // release-tb-c.md で 設計 を閉じる: 設計/* → 実装 の見えている線は 1 本なので組にならない
    let document = doc(&release(Some("TB"), None, true)).fold(&["設計"]);
    let structure = document.structure();
    let targets: Vec<String> = structure
        .aggregates
        .iter()
        .map(|aggregate| document.label(aggregate.target))
        .collect();
    assert_eq!(targets, vec!["検証".to_string(), "公開".to_string()]);
    assert_eq!(
        document.parent_in(&structure.graph, "実装"),
        document.projected_parent("実装"),
        "組がないので 実装 の配置上の親は替えない"
    );
}

#[test]
fn layout_directed_15_2_aggregates_single_source_join_makes_no_group() {
    let document = doc(SINGLE_SOURCE_JOIN);
    let structure = document.structure();
    assert!(structure.aggregates.is_empty());
    assert_eq!(
        document.parent_in(&structure.graph, "実装"),
        document.projected_parent("実装")
    );
}

#[test]
fn layout_directed_15_2_aggregates_two_join_lines_to_one_target_research_first() {
    // A-07: 同じ行き先へ 2 つの join の行 → 2 組、origin の順。配置上の親は先の行 (調査) の共通の親
    let document = doc(TWO_JOINS_RESEARCH_FIRST);
    let structure = document.structure();
    let rows = document.aggregate_rows(&structure);
    assert_eq!(rows.len(), 2);
    assert_eq!(
        rows[0].0,
        vec!["競合調査".to_string(), "利用者調査".to_string()]
    );
    assert_eq!(rows[0].2, "調査");
    assert_eq!(
        rows[1].0,
        vec!["画面設計".to_string(), "API設計".to_string()]
    );
    assert_eq!(rows[1].2, "設計");
    assert!(rows.iter().all(|row| row.1 == "実装"));
    assert_eq!(document.parent_in(&structure.graph, "実装"), "調査");
}

#[test]
fn layout_directed_15_2_aggregates_two_join_lines_to_one_target_design_first() {
    // B-05: 設計/* の行が先 → 実装 の配置上の親は 設計
    let document = doc(TWO_JOINS_DESIGN_FIRST);
    let structure = document.structure();
    let rows = document.aggregate_rows(&structure);
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].2, "設計");
    assert_eq!(rows[1].2, "調査");
    assert_eq!(rows[0].3.as_deref(), Some("design"));
    assert_eq!(rows[1].3.as_deref(), Some("research"));
    assert_eq!(document.parent_in(&structure.graph, "実装"), "設計");
}

#[test]
fn layout_directed_15_2_aggregates_same_input_same_result() {
    // I8: 同じ入力を 2 回 → 同じ結果
    for source in [TWO_JOINS_RESEARCH_FIRST, TWO_JOINS_DESIGN_FIRST] {
        let document = doc(source);
        let first = document.structure();
        let second = document.structure();
        assert_eq!(first.aggregates, second.aggregates);
        assert_eq!(first.graph, second.graph);
        assert_eq!(first.frames, second.frames);
        assert_eq!(first.ranges, second.ranges);
    }
}

#[test]
fn layout_directed_15_2_aggregates_sources_in_two_frames_have_no_frame() {
    // 始点が 2 つの枠にまたがる → frame は None。共通の祖先がルート → 配置上の親は今の決め方のまま
    let document = doc(SOURCES_IN_TWO_FRAMES);
    let structure = document.structure();
    let rows = document.aggregate_rows(&structure);
    assert_eq!(rows.len(), 1);
    assert_eq!(
        rows[0].0,
        vec!["画面設計".to_string(), "一覧画面".to_string()]
    );
    assert_eq!(rows[0].1, "検証");
    assert_eq!(rows[0].2, "新機能", "共通の祖先はルート");
    assert_eq!(rows[0].3, None);
    assert_eq!(
        document.parent_in(&structure.graph, "検証"),
        document.projected_parent("検証")
    );
    assert_eq!(structure.aggregates[0].point_range, 0);
}

#[test]
fn layout_directed_15_2_aggregates_nested_target_keeps_its_parent_b01() {
    // B-01: 行き先がトップレベルでない → 組を作る。統合 を共通の親 設計 の次へ動かすと開発チームの枠が箱でなくなるので、
    // この集約だけ動かさず 統合 の配置上の親は 実装 のまま、開発チームの枠は箱 (design.md 8.6 の 6 の a。deviations.md の FXB-01)
    let document = doc(NESTED_TARGET_WITH_GROUPS);
    let structure = document.structure();
    let rows = document.aggregate_rows(&structure);
    assert_eq!(rows.len(), 1);
    assert_eq!(
        rows[0].0,
        vec!["画面設計".to_string(), "API設計".to_string()]
    );
    assert_eq!(rows[0].1, "統合");
    assert_eq!(document.parent_in(&structure.graph, "統合"), "実装");
    let build = document.frame_of(&structure, "build");
    assert!(!structure.blocks.loose.contains(&build));
    assert!(
        structure
            .blocks
            .blocks
            .iter()
            .any(|block| block.frame == build)
    );
}

#[test]
fn layout_directed_15_2_aggregates_nested_target_keeps_its_parent_a06() {
    // A-06: 公開/告知 はトップレベルでないが、告知 の配置上の親も共通の親 設計 に替える (D-001 の b。deviations.md の FX2-01)
    let document = doc(NESTED_TARGET_NO_GROUPS);
    let structure = document.structure();
    assert_eq!(structure.aggregates.len(), 1);
    assert_eq!(document.label(structure.aggregates[0].target), "告知");
    assert_eq!(document.parent_in(&structure.graph, "告知"), "設計");
}

#[test]
fn layout_directed_15_2_aggregates_self_included_common_parent_a09() {
    // A-09: `設計/** --> 実装` → sources に 設計 が入り、共通の親は 設計 (祖先は自身を含む)
    let document = doc(SELF_INCLUDED_WITH_DB);
    let structure = document.structure();
    let rows = document.aggregate_rows(&structure);
    assert_eq!(rows.len(), 1);
    assert_eq!(
        rows[0].0,
        vec![
            "設計".to_string(),
            "画面設計".to_string(),
            "API設計".to_string(),
            "DB設計".to_string()
        ]
    );
    assert_eq!(rows[0].2, "設計");
    assert_eq!(document.parent_in(&structure.graph, "実装"), "設計");
}

#[test]
fn layout_directed_15_2_aggregates_self_included_common_parent_b14() {
    let document = doc(SELF_INCLUDED);
    let structure = document.structure();
    let rows = document.aggregate_rows(&structure);
    assert_eq!(rows.len(), 1);
    assert_eq!(
        rows[0].0,
        vec![
            "設計".to_string(),
            "画面設計".to_string(),
            "API設計".to_string()
        ]
    );
    assert_eq!(rows[0].2, "設計");
    assert_eq!(document.parent_in(&structure.graph, "実装"), "設計");
}

#[test]
fn layout_directed_15_2_aggregates_excluded_join_edge_is_not_counted() {
    // B-12: 準備 を閉じると 準備 → 結果 は配置から外した線 (前提)。組に入れず、残る始点が x1 だけなので組 0
    let folded = doc(EXCLUDED_JOIN_EDGE).fold(&["準備"]);
    let graph = project(&folded.input).unwrap();
    let source = folded.id("準備");
    let target = folded.id("結果");
    assert!(
        graph
            .edges
            .iter()
            .any(|edge| edge.kind == VisibleEdgeKind::Join
                && edge.source == source
                && edge.target == target
                && edge.excluded_from_layout),
        "前提: 準備 → 結果 の join の線は配置から外されている"
    );
    assert!(folded.structure().aggregates.is_empty());

    // 開いた状態 (y1 と x1 の 2 始点、どちらも外していない) → 組 1
    let open = doc(EXCLUDED_JOIN_EDGE);
    let structure = open.structure();
    let rows = open.aggregate_rows(&structure);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0, vec!["x1".to_string(), "y1".to_string()]);
    assert_eq!(rows[0].1, "結果");
}

#[test]
fn layout_directed_15_2_aggregates_fallback_target_keeps_its_frame() {
    // A-08: 行き先 告知 は箱の出口に置けず後戻りになる。その組の frame は設計チームの枠のまま
    let document = doc(FALLBACK_TARGET);
    let structure = document.structure();
    assert_eq!(structure.aggregates.len(), 1);
    let design = document.frame_of(&structure, "design");
    assert_eq!(structure.aggregates[0].frame, Some(design));

    let graph = &structure.graph;
    let mut predecessors: IndexMap<u32, Vec<u32>> = graph
        .nodes
        .iter()
        .map(|node| (node.id, Vec::new()))
        .collect();
    for (child, parent) in &graph.layout_parent {
        predecessors.get_mut(child).unwrap().push(*parent);
    }
    for edge in &graph.edges {
        if edge.kind != VisibleEdgeKind::Tree && !edge.excluded_from_layout {
            predecessors
                .get_mut(&edge.target)
                .unwrap()
                .push(edge.source);
        }
    }
    let tree = placement_tree(
        graph,
        &structure.children_of,
        &structure.frames,
        &structure.blocks,
        &predecessors,
    );
    assert!(
        tree.fallbacks.contains(&Slot::Node(document.id("告知"))),
        "告知 の単位は後戻り"
    );
}

// ---- 範囲の木と集約点のいる範囲 ----

#[test]
fn layout_directed_15_2_ranges_release_tb_lr_four_ranges() {
    let document = doc(&release(Some("TB"), Some("LR"), false));
    let structure = document.structure();
    let tree = range_tree(&structure);
    assert_eq!(tree.ranges.len(), 4);
    assert_eq!(tree.ranges[0].direction, Direction::Tb);
    for group in ["design", "build", "qa"] {
        let index = range_of_frame(&structure, document.frame_of(&structure, group))
            .unwrap_or_else(|| panic!("{group} の枠は範囲"));
        assert_eq!(tree.ranges[index].direction, Direction::Lr);
        assert_eq!(tree.ranges[index].parent, Some(0));
    }
    let design = range_of_frame(&structure, document.frame_of(&structure, "design")).unwrap();
    assert_eq!(tree.range_of[&document.id("画面設計")], design);
    assert_eq!(tree.range_of[&document.id("設計")], design);
    assert_eq!(tree.range_of[&document.id("要件定義")], 0);
    assert_eq!(tree.range_of[&document.id("新機能リリースの流れ")], 0);
    assert_eq!(tree.range_of[&document.id("公開")], 0);
}

#[test]
fn layout_directed_15_2_ranges_release_tb_frames_inherit_tb() {
    let document = doc(&release(Some("TB"), None, false));
    let structure = document.structure();
    let tree = range_tree(&structure);
    assert_eq!(tree.ranges.len(), 4);
    assert!(
        tree.ranges
            .iter()
            .all(|range| range.direction == Direction::Tb)
    );
}

#[test]
fn layout_directed_15_2_ranges_nested_inner_inherits_outer_lr() {
    // 枠の入れ子 (外 LR、内 direction なし) → 内は LR。範囲の木は 全体 ← 外 ← 内
    let document = doc(NESTED_FRAMES_OUTER_LR);
    let structure = document.structure();
    let tree = range_tree(&structure);
    assert_eq!(tree.ranges.len(), 3);
    assert_eq!(tree.ranges[0].direction, Direction::Tb);
    let outer = range_of_frame(&structure, document.frame_of(&structure, "outer")).unwrap();
    let inner = range_of_frame(&structure, document.frame_of(&structure, "inner")).unwrap();
    assert_eq!(tree.ranges[outer].parent, Some(0));
    assert_eq!(tree.ranges[outer].direction, Direction::Lr);
    assert_eq!(tree.ranges[inner].parent, Some(outer));
    assert_eq!(tree.ranges[inner].direction, Direction::Lr);
    assert_eq!(tree.range_of[&document.id("設計")], outer);
    assert_eq!(tree.range_of[&document.id("画面設計")], inner);
    assert_eq!(tree.range_of[&document.id("実装")], 0);
}

#[test]
fn layout_directed_15_2_ranges_group_without_boundary_is_a_hidden_range() {
    // 2026-12-21 作った図を見る 5/18 (deviations.md の FX3-02): 枠のないグループ x (LR) は外 (TB) と違う向きなので
    // 見えない枠として範囲になる (描く枠の frames には入らず、配置に使う boxes にだけある)。y の範囲は今のまま
    let document = doc(&unbounded_group_direction(Some("TB"), true));
    let structure = document.structure();
    let tree = range_tree(&structure);
    assert_eq!(tree.ranges.len(), 3, "全体、y の枠、x の見えない枠");
    assert!(
        structure.frames.iter().all(|frame| frame.group.id != "x"),
        "boundary のないグループは描く枠にならない"
    );
    let x_frame = structure
        .boxes
        .frames
        .iter()
        .position(|frame| frame.group.id == "x")
        .expect("x は配置に使う見えない枠");
    assert!(!structure.boxes.frames[x_frame].drawn());
    let x = structure
        .boxes
        .ranges
        .ranges
        .iter()
        .position(|range| range.frame == Some(x_frame))
        .expect("x は範囲になる");
    assert_eq!(tree.ranges[x].direction, Direction::Lr);
    assert_eq!(tree.ranges[x].parent, Some(0));
    assert_eq!(tree.range_of[&document.id("設計")], x);
    assert_eq!(tree.range_of[&document.id("画面設計")], x);
    let y = range_of_frame(&structure, document.frame_of(&structure, "y")).unwrap();
    assert_eq!(
        tree.ranges[y].direction,
        Direction::Tb,
        "書かない枠は親の向きを継ぐ"
    );
}

#[test]
fn layout_directed_15_2_ranges_root_in_frame_a16() {
    // A-16: ルートが枠のメンバー → range_of(ルート) は 全体 の枠の範囲 (LR)。範囲 0 にじかにいるノードはない
    let document = doc(ROOT_IN_FRAME);
    let structure = document.structure();
    let tree = range_tree(&structure);
    let all = range_of_frame(&structure, document.frame_of(&structure, "all")).unwrap();
    assert_eq!(tree.ranges[all].direction, Direction::Lr);
    assert_eq!(tree.ranges[0].direction, Direction::Tb);
    assert_eq!(tree.range_of[&document.id("新機能")], all);
    assert_eq!(tree.range_of[&document.id("画面設計")], all);
    assert!(tree.range_of.values().all(|&range| range == all));
}

#[test]
fn layout_directed_15_2_point_range_same_members_two_directions_a03() {
    // A-03: frame は外側の 工程 の枠、point_range は内側の 担当 の範囲 (TB)
    let document = doc(SAME_MEMBERS_TWO_DIRECTIONS);
    let structure = document.structure();
    assert_eq!(structure.aggregates.len(), 1);
    let aggregate = &structure.aggregates[0];
    assert_eq!(
        aggregate.frame,
        Some(document.frame_of(&structure, "phase"))
    );
    let owner = range_of_frame(&structure, document.frame_of(&structure, "owner")).unwrap();
    assert_eq!(aggregate.point_range, owner);
    assert_eq!(range_at(&structure, owner).direction, Direction::Tb);
    let phase = range_of_frame(&structure, document.frame_of(&structure, "phase")).unwrap();
    assert_eq!(range_at(&structure, owner).parent, Some(phase));
    assert_eq!(range_at(&structure, phase).direction, Direction::Lr);
}

#[test]
fn layout_directed_15_2_point_range_inner_frame_sources_a04() {
    // A-04: frame は 設計チーム の枠、point_range は 部品 の範囲。部品の枠は兄弟の 画面設計、API設計、DB設計 だけを囲む
    // (親を含まない) が、書いた LR で並ぶ (関門 9/13 の答え b。deviations.md の P9-23)
    let document = doc(INNER_FRAME_SOURCES);
    let structure = document.structure();
    assert_eq!(structure.aggregates.len(), 1);
    let aggregate = &structure.aggregates[0];
    assert_eq!(
        aggregate.frame,
        Some(document.frame_of(&structure, "design"))
    );
    let parts = range_of_frame(&structure, document.frame_of(&structure, "parts")).unwrap();
    assert_eq!(aggregate.point_range, parts);
    assert_eq!(range_at(&structure, parts).direction, Direction::Lr);
    let design = range_of_frame(&structure, document.frame_of(&structure, "design")).unwrap();
    assert_eq!(range_at(&structure, design).direction, Direction::Tb);
}

#[test]
fn layout_directed_15_2_point_range_release_tb_lr_c_is_each_frame() {
    let document = doc(&release(Some("TB"), Some("LR"), true));
    let structure = document.structure();
    assert_eq!(structure.aggregates.len(), 3);
    for aggregate in &structure.aggregates {
        let frame = aggregate.frame.expect("どの組も枠がある");
        let range = range_of_frame(&structure, frame).expect("枠は範囲");
        assert_eq!(aggregate.point_range, range);
        assert_eq!(range_at(&structure, range).direction, Direction::Lr);
    }
}

#[test]
fn layout_directed_15_2_point_range_without_frame_is_common_range_a13() {
    // A-13: 元の項目を含む枠がない → frame は None、point_range は sources と target を含むいちばん内側 (範囲 0、LR)
    let document = doc(TARGET_ONLY_IN_TB_FRAME);
    assert!(document.uses());
    let structure = document.structure();
    assert_eq!(structure.aggregates.len(), 1);
    let aggregate = &structure.aggregates[0];
    assert_eq!(aggregate.frame, None);
    assert_eq!(aggregate.point_range, 0);
    assert_eq!(
        range_at(&structure, 0).direction,
        Direction::Lr,
        "図全体の direction を書かなければ LR"
    );
    let build = range_of_frame(&structure, document.frame_of(&structure, "build")).unwrap();
    assert_eq!(range_at(&structure, build).direction, Direction::Tb);
    assert_eq!(range_tree(&structure).range_of[&document.id("実装")], build);
}

// ---- 段ごとの関数を 3.2 の順に呼んだものと directed_structure が同じ ----

#[test]
fn layout_directed_15_2_structure_is_the_steps_in_order() {
    let document = doc(&release(Some("TB"), Some("LR"), true));
    let structure = document.structure();

    let mut graph = project(&document.input).unwrap();
    let aggregates: Vec<JoinAggregate> = join_aggregates(&document.input, &graph);
    let rows: Vec<(Vec<u32>, u32, u32, usize)> = aggregates
        .iter()
        .map(|aggregate| {
            (
                aggregate.sources.clone(),
                aggregate.target,
                aggregate.common_parent,
                aggregate.origin,
            )
        })
        .collect();
    let expected: Vec<(Vec<u32>, u32, u32, usize)> = structure
        .aggregates
        .iter()
        .map(|aggregate| {
            (
                aggregate.sources.clone(),
                aggregate.target,
                aggregate.common_parent,
                aggregate.origin,
            )
        })
        .collect();
    assert_eq!(rows, expected);

    place_after_common_parent(&mut graph, &aggregates);
    assert_eq!(graph, structure.graph);
    let children_of = layout_children_of(&graph);
    assert_eq!(children_of, structure.children_of);
    let frames =
        compute_frames_directed(&graph, &document.groups, &document.groups_of, &children_of);
    assert_eq!(frames, structure.frames);
    let blocks = frame_blocks(&graph, &frames, &children_of);
    assert_eq!(blocks, structure.blocks);
    let ranges = direction_ranges(&graph, &frames, &blocks, document.direction);
    assert_eq!(ranges, structure.ranges);
}
