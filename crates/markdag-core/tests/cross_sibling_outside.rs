// 全体 TB・枠 LR で、枠をまたぐ線と上へ戻る線を兄弟の右の外へ回す (縦積みと枠ごとの向きの計画、2026-12-23 の承認の関門 4/15 と 6/15 の b)。
// 左から右の枠の中で縦に並んだ兄弟のうち、下の兄弟 (上に兄弟がいるノード) に出入りする上から下の線は、
// 上の兄弟の下線のそばを通らないよう、下の兄弟の下線の右の端で出入りする:
// - 枠をまたぐ線 (要件 → バック、組み合わせの表の 3-18): バック の下線の右の端に入る (左向きの矢じり)
// - 上へ戻る線 (バック → API、3-22): バック の下線の右の端から出て、API の下線の中央 (7.1 のまま) に入る
// 配置 (Rust) が決めるのは PlacedEdge の source / target (design.md 7.1 の端)。兄弟の右の外を回る形 (曲げ) は見ない。
// 守り: 上の兄弟 (フロント) へ入る線と、枠も上から下の図 (兄弟が横に並ぶ) の線は 7.1 の端のまま。
// 期待は関係 (端がノードの矩形のどの辺のどこにあるか) で書き、px は断定しない。許容は 0.5。
// 入力の Markdown は計画の確認用の見本 (tools/samples/combos/ の t3-cross-a、t3-cross-b、t3-cycle-a、t3-cycle-b) の写し。
// 関数名は `cargo test -p markdag-core cross_sibling_outside` で選ばれるよう cross_sibling_outside_ で始める。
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

const T3_CROSS_A: &str = "---
title: 表3 枠をまたぐ線 a
markdag:
    direction: TB
    relations:
        chain:
            - 要件 --> 設計 --> 実装 --> 公開
        depends:
            - 設計/画面 --> 実装/フロント
            - 要件 --> 実装/バック
    groups:
        design:
            label: 設計チーム
            color: \"#3B7DD8\"
            boundary: true
        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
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
";

const T3_CROSS_B: &str = "---
title: 表3 枠をまたぐ線 b
markdag:
    direction: TB
    relations:
        chain:
            - 要件 --> 設計 --> 実装 --> 公開
        depends:
            - 設計/画面 --> 実装/フロント
            - 要件 --> 実装/バック
    groups:
        design:
            label: 設計チーム
            color: \"#3B7DD8\"
            boundary: true
            direction: LR
        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
            direction: LR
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
";

const T3_CYCLE_A: &str = "---
title: 表3 閉路 (流れに逆らう線) a
markdag:
    direction: TB
    relations:
        chain:
            - 要件 --> 設計 --> 実装 --> 公開
        depends:
            - 実装/バック --> 設計/API
    groups:
        design:
            label: 設計チーム
            color: \"#3B7DD8\"
            boundary: true
        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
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
";

const T3_CYCLE_B: &str = "---
title: 表3 閉路 (流れに逆らう線) b
markdag:
    direction: TB
    relations:
        chain:
            - 要件 --> 設計 --> 実装 --> 公開
        depends:
            - 実装/バック --> 設計/API
    groups:
        design:
            label: 設計チーム
            color: \"#3B7DD8\"
            boundary: true
            direction: LR
        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
            direction: LR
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
";

// ---- 組み立て (crates/markdag-core/tests/edge_text_avoid.rs と同じ組み方) ----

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
            name: "cross-sibling-outside".to_string(),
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
    fn rect(&self, label: &str) -> Rect {
        self.result.rects[&self.doc.id(label)]
    }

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
        bottom(&self.rect(label)) + LAYOUT_DEFAULTS.line_width.at(depth) / 2.0
    }

    // 上から下の範囲で開閉の丸を持つ (閉じているか、見えている子がいる) なら FOLD_EXIT_DROP
    fn fold_drop(&self, label: &str) -> f64 {
        let id = self.doc.id(label);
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
    fn below_point(&self, label: &str) -> [f64; 2] {
        [
            center_x(&self.rect(label)),
            self.underline_y(label) + self.fold_drop(label),
        ]
    }

    fn top_center(&self, label: &str) -> [f64; 2] {
        let rect = self.rect(label);
        [center_x(&rect), rect.y]
    }

    // 下線の右の端 (x は矩形の右の辺、y は矩形の下の辺から下線の太さの半分まで)
    fn is_underline_right_end(&self, label: &str, point: [f64; 2]) -> bool {
        let rect = self.rect(label);
        (point[0] - right(&rect)).abs() <= TOL
            && point[1] >= bottom(&rect) - TOL
            && point[1] <= self.underline_y(label) + TOL
    }

    fn edge(&self, source: &str, target: &str) -> &PlacedEdge {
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

    // upper が lower の真上にいる (下の辺が上の辺より上で、横の範囲が重なる)
    fn assert_stacked(&self, upper: &str, lower: &str) {
        let (a, b) = (self.rect(upper), self.rect(lower));
        assert!(
            bottom(&a) <= b.y + TOL,
            "{upper} の下の辺 ({}) は {lower} の上の辺 ({}) より上",
            bottom(&a),
            b.y
        );
        assert!(
            right(&a).min(right(&b)) - a.x.max(b.x) > 0.0,
            "{upper} と {lower} の横の範囲が重なる"
        );
    }

    // a と b が横に並ぶ (縦の範囲が重なる)
    fn assert_side_by_side(&self, a: &str, b: &str) {
        let (ra, rb) = (self.rect(a), self.rect(b));
        assert!(
            bottom(&ra).min(bottom(&rb)) - ra.y.max(rb.y) > 0.0,
            "{a} と {b} の縦の範囲が重なる (横に並ぶ)"
        );
    }
}

// ---- 3-18: 枠をまたぐ線 (4/15) ----

#[test]
fn cross_sibling_outside_cross_b_enters_lower_sibling_at_underline_right_end() {
    let run = doc(T3_CROSS_B).run();
    run.assert_stacked("フロント", "バック");
    let placed = run.edge("要件", "バック");
    assert_eq!(placed.direction, Some(Direction::Tb), "上から下の線");
    assert_eq!(placed.aggregate, None);
    assert!(
        same_point(placed.source, run.below_point("要件")),
        "source は 要件 の下線の中央 (7.1 のまま): {:?} と {:?}",
        placed.source,
        run.below_point("要件")
    );
    assert!(
        run.is_underline_right_end("バック", placed.target),
        "target は バック の下線の右の端: {:?} (バック の矩形 {:?})",
        placed.target,
        run.rect("バック")
    );
}

#[test]
fn cross_sibling_outside_cross_b_upper_sibling_keeps_top_center() {
    // 上に兄弟のいない フロント へ入る線は 7.1 のまま (上の辺の中央)
    let run = doc(T3_CROSS_B).run();
    let placed = run.edge("画面", "フロント");
    assert_eq!(placed.direction, Some(Direction::Tb), "上から下の線");
    assert!(
        same_point(placed.source, run.below_point("画面")),
        "source は 画面 の下線の中央: {:?} と {:?}",
        placed.source,
        run.below_point("画面")
    );
    assert!(
        same_point(placed.target, run.top_center("フロント")),
        "target は フロント の上の辺の中央: {:?} と {:?}",
        placed.target,
        run.top_center("フロント")
    );
}

// ---- 3-22: 上へ戻る線 (6/15) ----

#[test]
fn cross_sibling_outside_cycle_b_up_edge_leaves_underline_right_end() {
    let run = doc(T3_CYCLE_B).run();
    run.assert_stacked("フロント", "バック");
    let placed = run.edge("バック", "API");
    assert_eq!(placed.direction, Some(Direction::Tb), "上から下の線");
    assert_eq!(placed.aggregate, None);
    assert!(
        bottom(&run.rect("API")) < run.rect("バック").y,
        "バック → API は上へ戻る線 (API が バック より上)"
    );
    assert!(
        run.is_underline_right_end("バック", placed.source),
        "source は バック の下線の右の端: {:?} (バック の矩形 {:?})",
        placed.source,
        run.rect("バック")
    );
    assert!(
        same_point(placed.target, run.below_point("API")),
        "target は API の下線の中央 (7.1 のまま): {:?} と {:?}",
        placed.target,
        run.below_point("API")
    );
}

// ---- 守り: 枠も上から下の a は 7.1 の端のまま ----

#[test]
fn cross_sibling_outside_cross_a_keeps_top_center() {
    let run = doc(T3_CROSS_A).run();
    run.assert_side_by_side("フロント", "バック");
    let placed = run.edge("要件", "バック");
    assert!(
        same_point(placed.source, run.below_point("要件")),
        "source は 要件 の下線の中央: {:?} と {:?}",
        placed.source,
        run.below_point("要件")
    );
    assert!(
        same_point(placed.target, run.top_center("バック")),
        "target は バック の上の辺の中央: {:?} と {:?}",
        placed.target,
        run.top_center("バック")
    );
}

#[test]
fn cross_sibling_outside_cycle_a_up_edge_keeps_top_center() {
    let run = doc(T3_CYCLE_A).run();
    run.assert_side_by_side("フロント", "バック");
    let placed = run.edge("バック", "API");
    assert!(
        same_point(placed.source, run.top_center("バック")),
        "source は バック の上の辺の中央: {:?} と {:?}",
        placed.source,
        run.top_center("バック")
    );
    assert!(
        same_point(placed.target, run.below_point("API")),
        "target は API の下線の中央: {:?} と {:?}",
        placed.target,
        run.below_point("API")
    );
}
