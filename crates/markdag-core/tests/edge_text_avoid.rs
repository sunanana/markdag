// 線が文字を避ける (縦積みと枠ごとの向きの計画、作った図を見る 9/18 と関門の直す 6。design.md 7.1 の上へ戻る線と 7.6)。
// 配置 (Rust) が決めるのは線の端 (PlacedEdge の source / target) だけで、文字を避ける曲げ、枠のラベルのずらし、×N の置き場は
// 描く側 (view.ts) が毎こま決める (7.6 の 3)。この試験は Rust の分を見る:
// - 上から下の線で、終点の矩形が始点の矩形より上にある線 (上へ戻る線) は、始点の上の辺の中央から出て、終点の下線の中央
//   (開閉の丸を持てば丸の下の端) に入る (q/u6-mutual の b2 → a2)
// - そのほかの上から下の線の端は 7.1 のまま (下線の中央または丸の下の端から、上の辺の中央へ)
// - 集約しない線の points は None のまま (避ける曲げは onLayout に出さない)。兄弟の親から親を含まない箱の根へ入る木の線だけは、
//   入口と角の中継点を持つ (関門 9/13 の答え b)
// - 向きつきの経路を通らない図 (direction も join も chain の枠もない図) の線は 0.14.0 のまま (戻る線も下線の右端から下線の左端へ)
// 期待は関係 (端がノードの矩形のどの辺のどこにあるか) で書き、px は断定しない。許容は 0.5。
// 入力の Markdown は計画の確認用の見本 (tools/samples/build/) と design/samples/、設計のレビューの入力 A-08 の写し。
// 関数名は `cargo test -p markdag-core edge_text_avoid` で選ばれるよう edge_text_avoid_ で始める。
use indexmap::IndexMap;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions, PlacedEdge};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect, Severity,
};

const TOL: f64 = 0.5;
// 上から下の範囲で開閉の丸を持つノードの、下線から丸の下の端まで (半径 6、中心を半径の 0.7 倍下げる。直す 1)
const FOLD_EXIT_DROP: f64 = 6.0 * 0.7 + 6.0;

// ---- 入力 ----

const U6_MUTUAL: &str = "---
title: 枠どうしで互いに依存する
markdag:
    direction: TB
    relations:
        depends:
            - 前工程/a1 --> 後工程/b1
            - 後工程/b2 --> 前工程/a2
    groups:
        front:
            label: 前工程
            color: \"#3B7DD8\"
            boundary: true
        back:
            label: 後工程
            color: \"#8A5FC2\"
            boundary: true
---

# 枠どうしで互いに依存する

## 前工程 %front
### a1
### a2

## 後工程 %back
### b1
### b2
";

// 上へ戻る線の終点が開閉の丸を持つ形 (q/u6-mutual の a2 に子を足した写し)
const U6_MUTUAL_TARGET_WITH_CHILD: &str = "---
title: 戻る先が子を持つ
markdag:
    direction: TB
    relations:
        depends:
            - 前工程/a1 --> 後工程/b1
            - 後工程/b2 --> 前工程/a2
    groups:
        front:
            label: 前工程
            boundary: true
        back:
            label: 後工程
            boundary: true
---

# 枠どうしで互いに依存する

## 前工程 %front
### a1
### a2
- a3

## 後工程 %back
### b1
### b2
";

const U6_CROSS: &str = "---
title: 向きの違う枠をまたぐ線
markdag:
    direction: TB
    relations:
        chain:
            - 設計 --> 実装
        depends:
            - 設計/API設計 --> 実装/バックエンド
    groups:
        design:
            label: 設計チーム
            boundary: true
            direction: LR
        build:
            label: 開発チーム
            boundary: true
            direction: TB
---

# 新機能

## 設計 %design
### 画面設計
### API設計

## 実装 %build
### フロントエンド
### バックエンド
";

const U5_NESTED: &str = "---
title: 向きの違う入れ子の枠
markdag:
    direction: LR
    groups:
        dev:
            label: 開発チーム
            boundary: true
            direction: TB
        front:
            label: 画面
            boundary: true
            direction: LR
---

# 新機能

## 実装 %dev
### フロントエンド %front
- 一覧画面
- 登録画面
### バックエンド
- 検索API
- 登録API

## 公開
";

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
            boundary: true
        team:
            label: 画面チーム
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

const D002_DOUBLE_STAR: &str = "---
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

// C-6 (design/samples/release-tb-c.md)
const C6: &str = "---
title: 新機能リリースの流れ
markdag:
    direction: TB
    relations:
        chain:
            - 要件定義 --> 設計
        join:
            - 設計/* --> 実装
            - 実装/* --> 検証
            - 検証/* --> 公開
    groups:
        design:
            label: 設計チーム
            boundary: true
        build:
            label: 開発チーム
            boundary: true
        qa:
            label: 品質保証
            boundary: true
---

# 新機能リリースの流れ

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

// A-08 (records/design-review-a.md の写し。crates/markdag-core/tests/edges_directed.rs と同じ入力)
const A08: &str = "---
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

// ---- 向きつきの経路を通らない図 ----

// q/u6-mutual から direction を外した図
const LR_MUTUAL_FRAMES: &str = "---
title: 枠どうしで互いに依存する (書かない)
markdag:
    relations:
        depends:
            - 前工程/a1 --> 後工程/b1
            - 後工程/b2 --> 前工程/a2
    groups:
        front:
            label: 前工程
            boundary: true
        back:
            label: 後工程
            boundary: true
---

# 枠どうしで互いに依存する

## 前工程 %front
### a1
### a2

## 後工程 %back
### b1
### b2
";

// 閉じた見出しへ戻る線 (testdata/acceptance/own-names/screen/variables-read/input.md の relations と同じ形。設計 を閉じる)
const LR_BACK_TO_FOLDED: &str = "---
title: 閉じた見出しへ戻る線
markdag:
    relations:
        depends:
            - 画面 --> 実装
            - 実装 --> API
---

# 図

## 設計
- 画面
- API

## 実装
";

// ---- 組み立て ----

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
            name: "edge-text-avoid".to_string(),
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

struct Run {
    doc: Doc,
    result: LayoutDocumentResult,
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

    fn fold(mut self, labels: &[&str]) -> Self {
        self.input.folded = labels.iter().map(|label| self.id(label)).collect();
        self
    }

    fn run(self) -> Run {
        let options = LayoutOptions {
            direction: self.direction,
            ..LAYOUT_DEFAULTS
        };
        let result = layout_document(
            &self.input,
            &self.groups,
            &self.groups_of,
            Some(options),
            None,
        )
        .expect("layout_document で配置できる");
        Run { doc: self, result }
    }
}

fn right(rect: &Rect) -> f64 {
    rect.x + rect.width
}

fn bottom(rect: &Rect) -> f64 {
    rect.y + rect.height
}

fn center_x(rect: &Rect) -> f64 {
    rect.x + rect.width / 2.0
}

fn same_point(a: [f64; 2], b: [f64; 2]) -> bool {
    (a[0] - b[0]).abs() <= TOL && (a[1] - b[1]).abs() <= TOL
}

impl Run {
    // 兄弟の親から、親を含まない箱 (外と違う向きの範囲) の根へ入る木の線か。終点の向きが線の向きと違い、
    // 始点の配置上の子のうち終点と同じ向きのものが 2 つ以上 (根が 2 つ以上) で、points が 4 点
    fn enters_sibling_box(&self, placed: &PlacedEdge) -> bool {
        let (s, t) = (placed.edge.source, placed.edge.target);
        let Some(&inner) = self.result.node_directions.get(&t) else {
            return false;
        };
        if placed.direction == Some(inner) || self.result.graph.layout_parent.get(&t) != Some(&s) {
            return false;
        }
        let siblings = self
            .result
            .graph
            .layout_parent
            .iter()
            .filter(|(child, parent)| {
                **parent == s && self.result.node_directions.get(*child) == Some(&inner)
            })
            .count();
        siblings >= 2
            && placed
                .points
                .as_ref()
                .is_some_and(|points| points.len() == 4)
    }

    fn rect(&self, id: u32) -> Rect {
        self.result.rects[&id]
    }

    fn underline_y(&self, id: u32) -> f64 {
        let depth = self
            .result
            .graph
            .nodes
            .iter()
            .find(|node| node.id == id)
            .expect("見えているノード")
            .depth;
        bottom(&self.rect(id)) + LAYOUT_DEFAULTS.line_width.at(depth) / 2.0
    }

    // 上から下の範囲で開閉の丸を持つ (閉じているか、見えている子がいる) なら FOLD_EXIT_DROP
    fn fold_drop(&self, id: u32) -> f64 {
        let nodes = &self.result.graph.nodes;
        let has_fold = nodes
            .iter()
            .any(|node| (node.id == id && node.folded) || node.tree_parent == Some(id));
        if has_fold && self.result.node_directions.get(&id) == Some(&Direction::Tb) {
            FOLD_EXIT_DROP
        } else {
            0.0
        }
    }

    // 下線の中央 (丸を持てば丸の下の端)
    fn below_point(&self, id: u32) -> [f64; 2] {
        [
            center_x(&self.rect(id)),
            self.underline_y(id) + self.fold_drop(id),
        ]
    }

    fn top_center(&self, id: u32) -> [f64; 2] {
        let rect = self.rect(id);
        [center_x(&rect), rect.y]
    }

    // 上へ戻る線: 終点の矩形の下の辺が始点の矩形の上の辺より上
    fn goes_up(&self, source: u32, target: u32) -> bool {
        bottom(&self.rect(target)) < self.rect(source).y
    }

    fn label(&self, id: u32) -> &str {
        &self.doc.labels[&id]
    }

    fn edge(&self, source: &str, target: &str) -> &markdag_core::layout::layout::PlacedEdge {
        let (s, t) = (self.doc.id(source), self.doc.id(target));
        let found: Vec<_> = self
            .result
            .edges
            .iter()
            .filter(|placed| placed.edge.source == s && placed.edge.target == t)
            .collect();
        assert_eq!(found.len(), 1, "{source} → {target} の線がちょうど 1 本");
        found[0]
    }
}

fn directed_inputs() -> Vec<(&'static str, Run)> {
    vec![
        ("q/u6-mutual", doc(U6_MUTUAL).run()),
        (
            "q/u6-mutual (戻る先が子を持つ)",
            doc(U6_MUTUAL_TARGET_WITH_CHILD).run(),
        ),
        ("q/u6-cross", doc(U6_CROSS).run()),
        ("q/u5-nested", doc(U5_NESTED).run()),
        ("q/u7-nested-frame", doc(U7_NESTED_FRAME).run()),
        ("q/d001-nested-target", doc(D001_NESTED_TARGET).run()),
        ("q/d002-double-star", doc(D002_DOUBLE_STAR).run()),
        ("C-6", doc(C6).run()),
        (
            "C-6 (フロントエンドを閉じた)",
            doc(C6).fold(&["フロントエンド"]).run(),
        ),
        ("A-08", doc(A08).run()),
    ]
}

// ---- 上へ戻る線 (7.1) ----

#[test]
fn edge_text_avoid_u6_mutual_up_edge_leaves_top_and_enters_below_underline() {
    let run = doc(U6_MUTUAL).run();
    let (b2, a2) = (run.doc.id("b2"), run.doc.id("a2"));
    assert!(
        run.goes_up(b2, a2),
        "b2 → a2 は上へ戻る線 (a2 が b2 より上)"
    );
    let placed = run.edge("b2", "a2");
    assert_eq!(placed.direction, Some(Direction::Tb), "上から下の線");
    assert_eq!(placed.aggregate, None);
    assert!(
        same_point(placed.source, run.top_center(b2)),
        "source は b2 の上の辺の中央: {:?} と {:?}",
        placed.source,
        run.top_center(b2)
    );
    assert!(
        same_point(placed.target, run.below_point(a2)),
        "target は a2 の下線の中央: {:?} と {:?}",
        placed.target,
        run.below_point(a2)
    );
    assert!(
        placed.target[1] < placed.source[1],
        "target は source より上"
    );
    assert_eq!(placed.points, None, "points は付けない");
}

#[test]
fn edge_text_avoid_up_edge_target_with_fold_enters_below_fold_circle() {
    let run = doc(U6_MUTUAL_TARGET_WITH_CHILD).run();
    let (b2, a2) = (run.doc.id("b2"), run.doc.id("a2"));
    assert!(run.goes_up(b2, a2), "b2 → a2 は上へ戻る線");
    assert!(run.fold_drop(a2) > 0.0, "a2 は開閉の丸を持つ");
    let placed = run.edge("b2", "a2");
    assert!(
        same_point(placed.source, run.top_center(b2)),
        "source は b2 の上の辺の中央: {:?} と {:?}",
        placed.source,
        run.top_center(b2)
    );
    assert!(
        same_point(placed.target, run.below_point(a2)),
        "target は a2 の開閉の丸の下の端: {:?} と {:?}",
        placed.target,
        run.below_point(a2)
    );
}

#[test]
fn edge_text_avoid_every_tb_edge_uses_up_or_down_ends() {
    // 集約しない上から下の線: 上へ戻る線は上の辺の中央 → 下線の中央 (丸の下の端)、ほかは 7.1 のまま
    let mut wrong: Vec<String> = Vec::new();
    let (mut up, mut down) = (0, 0);
    for (name, run) in directed_inputs() {
        for placed in &run.result.edges {
            if placed.direction != Some(Direction::Tb) || placed.aggregate.is_some() {
                continue;
            }
            let (s, t) = (placed.edge.source, placed.edge.target);
            // 兄弟の親から親を含まない箱の根へ入る木の線は箱の向きで入る (関門 9/13 の答え b。deviations.md の P9-28)
            if run.enters_sibling_box(placed) {
                continue;
            }
            let (source, target) = if run.goes_up(s, t) {
                up += 1;
                (run.top_center(s), run.below_point(t))
            } else {
                down += 1;
                (run.below_point(s), run.top_center(t))
            };
            if !same_point(placed.source, source) || !same_point(placed.target, target) {
                wrong.push(format!(
                    "{name}: {} → {} ({:?}): source {:?} (期待 {:?})、target {:?} (期待 {:?})",
                    run.label(s),
                    run.label(t),
                    placed.edge.kind,
                    placed.source,
                    source,
                    placed.target,
                    target
                ));
            }
        }
    }
    assert!(
        up > 0 && down > 0,
        "上へ戻る線とほかの線の両方を見た ({up}、{down})"
    );
    assert!(wrong.is_empty(), "端が違う線:\n{}", wrong.join("\n"));
}

// ---- 避ける曲げは描く側だけ (7.6 の 3) ----

#[test]
fn edge_text_avoid_plain_edges_have_no_points() {
    for (name, run) in directed_inputs() {
        for placed in &run.result.edges {
            // 兄弟の親から親を含まない箱の根へ入る木の線だけは、入口と角の中継点を持つ (関門 9/13 の答え b。deviations.md の P9-28)
            if placed.aggregate.is_some() || run.enters_sibling_box(placed) {
                continue;
            }
            assert_eq!(
                placed.points,
                None,
                "{name}: {} → {} の points は None (文字を避ける曲げは onLayout に出さない)",
                run.label(placed.edge.source),
                run.label(placed.edge.target)
            );
        }
    }
}

// ---- 向きつきの経路を通らない図は 0.14.0 のまま ----

#[test]
fn edge_text_avoid_undirected_edges_keep_underline_ends() {
    let inputs = vec![
        (
            "q/u6-mutual から direction を外した図",
            doc(LR_MUTUAL_FRAMES).run(),
        ),
        (
            "閉じた見出しへ戻る線",
            doc(LR_BACK_TO_FOLDED).fold(&["設計"]).run(),
        ),
    ];
    let mut back = 0;
    for (name, run) in inputs {
        assert!(
            run.result.node_directions.is_empty(),
            "{name}: 向きつきの経路を通らない"
        );
        for placed in &run.result.edges {
            let (s, t) = (placed.edge.source, placed.edge.target);
            let label = format!("{name}: {} → {}", run.label(s), run.label(t));
            assert_eq!(placed.direction, None, "{label}: direction がない");
            assert_eq!(placed.points, None, "{label}: points がない");
            let source = [right(&run.rect(s)), run.underline_y(s)];
            let target = [run.rect(t).x, run.underline_y(t)];
            assert!(
                same_point(placed.source, source),
                "{label}: source は下線の右端"
            );
            assert!(
                same_point(placed.target, target),
                "{label}: target は下線の左端"
            );
            if placed.target[0] < placed.source[0] {
                back += 1;
            }
        }
    }
    assert!(back > 0, "戻る線 (終点が始点より左) を 1 本以上見た");
}
