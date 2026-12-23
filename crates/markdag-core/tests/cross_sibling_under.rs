// 全体 LR・枠 TB で、枠をまたぐ線と後ろへ戻る線を兄弟の下へ回す (縦積みと枠ごとの向きの計画、2026-12-23 の承認の関門 5/15 と 7/15 の b)。
// 上から下の枠の中で横に並んだ兄弟が間にいる左から右の線は、兄弟の下線の下を回る:
// - 枠をまたぐ線 (画面 → フロント、要件 → バック。組み合わせの表の 3-19): 端は design.md 7.1 のまま (始点の下線の右の端から、終点の下線の左の端へ)
// - 後ろへ戻る線 (バック → API。3-23): バック の下線の左の端から出て、API の下線の右の端に入る (左向きの矢じり)
//   間に兄弟がいない後ろへ戻る線 (フロント → API) も、出る側か入る側のどちらかが上から下の範囲にいれば同じ端 (2026-12-23 に決めた)
// 配置 (Rust) が決めるのは PlacedEdge の source / target (7.1 の端) と、線が下を回る間の兄弟の一覧 (under_siblings)。
// 兄弟の下を回る形 (曲げ) は見ない (e2e/cross-sibling-under.spec.ts)。
// 守り: 間に兄弟がいない前へ進む線、chain の線、両端がどちらも左から右の範囲にいる線 (後ろへ戻る線も) は 7.1 の端のまま。
// 期待は関係 (端がノードの矩形のどの辺のどこにあるか) で書き、px は断定しない。許容は 0.5。
// 入力の Markdown は計画の確認用の見本 (tools/samples/combos/ の t3-cross-c、t3-cycle-c、t3-join-single-c) の写しと、そこから relations、枠の direction、閉じる見出しを替えたもの。
// 関数名は `cargo test -p markdag-core cross_sibling_under` で選ばれるよう cross_sibling_under_ で始める。
use indexmap::IndexMap;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions, PlacedEdge};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect, Severity,
};

const TOL: f64 = 0.5;

// ---- 入力 ----

const T3_CROSS_C: &str = "---
title: 表3 枠をまたぐ線 c
markdag:
    direction: LR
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
            direction: TB
        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
            direction: TB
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

const T3_CYCLE_C: &str = "---
title: 表3 閉路 (流れに逆らう線) c
markdag:
    direction: LR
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
            direction: TB
        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
            direction: TB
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

const T3_JOIN_SINGLE_C: &str = "---
title: 表3 集約しない join (始点 1 つ) c
markdag:
    direction: LR
    relations:
        chain:
            - 要件 --> 設計
            - 実装 --> 公開
        join:
            - 設計/API --> 実装
    groups:
        design:
            label: 設計チーム
            color: \"#3B7DD8\"
            boundary: true
            direction: TB
        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
            direction: TB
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
            name: "cross-sibling-under".to_string(),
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

    fn fold(mut self, label: &str) -> Doc {
        let id = self.id(label);
        self.input.folded.push(id);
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

impl Run {
    fn rect(&self, label: &str) -> Rect {
        self.result.rects[&self.doc.id(label)]
    }

    // y が下線の高さ (矩形の下の辺から下線の太さの半分まで) にある
    fn on_underline(&self, label: &str, y: f64) -> bool {
        let id = self.doc.id(label);
        let depth = self
            .result
            .graph
            .nodes
            .iter()
            .find(|node| node.id == id)
            .expect("見えているノード")
            .depth;
        let edge = bottom(&self.rect(label));
        y >= edge - TOL && y <= edge + LAYOUT_DEFAULTS.line_width.at(depth) / 2.0 + TOL
    }

    fn is_underline_left_end(&self, label: &str, point: [f64; 2]) -> bool {
        (point[0] - self.rect(label).x).abs() <= TOL && self.on_underline(label, point[1])
    }

    fn is_underline_right_end(&self, label: &str, point: [f64; 2]) -> bool {
        (point[0] - right(&self.rect(label))).abs() <= TOL && self.on_underline(label, point[1])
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

    // left と right が横に並ぶ (縦の範囲が重なり、left の右の辺が right の左の辺より左)
    fn assert_left_of(&self, left: &str, other: &str) {
        let (a, b) = (self.rect(left), self.rect(other));
        assert!(
            bottom(&a).min(bottom(&b)) - a.y.max(b.y) > 0.0,
            "{left} と {other} の縦の範囲が重なる (横に並ぶ)"
        );
        assert!(
            right(&a) <= b.x + TOL,
            "{left} の右の辺 ({}) は {other} の左の辺 ({}) より左",
            right(&a),
            b.x
        );
    }

    // 左から右の線の、7.1 の端 (始点の下線の右の端から、終点の下線の左の端へ)
    fn assert_plain_ends(&self, source: &str, target: &str) {
        let placed = self.edge(source, target);
        assert_eq!(
            placed.direction,
            Some(Direction::Lr),
            "{source} → {target} は左から右の線"
        );
        self.assert_right_end_to_left_end(source, target);
    }

    fn assert_right_end_to_left_end(&self, source: &str, target: &str) {
        let placed = self.edge(source, target);
        assert!(
            self.is_underline_right_end(source, placed.source),
            "{source} → {target} の source は {source} の下線の右の端: {:?} ({source} の矩形 {:?})",
            placed.source,
            self.rect(source)
        );
        assert!(
            self.is_underline_left_end(target, placed.target),
            "{source} → {target} の target は {target} の下線の左の端: {:?} ({target} の矩形 {:?})",
            placed.target,
            self.rect(target)
        );
    }
}

// ---- 3-23: 後ろへ戻る線 (7/15) ----

impl Run {
    // 後ろへ戻る線 (行き先が左にある左から右の線) が、始点の下線の左の端から出て、行き先の下線の右の端に入る
    fn assert_back_ends(&self, source: &str, target: &str) {
        let placed = self.edge(source, target);
        assert_eq!(
            placed.direction,
            Some(Direction::Lr),
            "{source} → {target} は左から右の線"
        );
        assert_eq!(placed.aggregate, None);
        assert!(
            right(&self.rect(target)) < self.rect(source).x,
            "{source} → {target} は後ろへ戻る線 ({target} が {source} より左)"
        );
        assert!(
            self.is_underline_left_end(source, placed.source),
            "{source} → {target} の source は {source} の下線の左の端: {:?} ({source} の矩形 {:?})",
            placed.source,
            self.rect(source)
        );
        assert!(
            self.is_underline_right_end(target, placed.target),
            "{source} → {target} の target は {target} の下線の右の端: {:?} ({target} の矩形 {:?})",
            placed.target,
            self.rect(target)
        );
    }

    fn assert_direction(&self, label: &str, direction: Direction) {
        assert_eq!(
            self.result.node_directions.get(&self.doc.id(label)),
            Some(&direction),
            "{label} のいる範囲の向き"
        );
    }
}

#[test]
fn cross_sibling_under_cycle_c_back_edge_leaves_left_end_and_enters_right_end() {
    let run = doc(T3_CYCLE_C).run();
    run.assert_left_of("フロント", "バック");
    run.assert_back_ends("バック", "API");
}

// 開発チームの枠 (build) の direction を外す
fn without_build_direction(source: &str) -> String {
    let (head, tail) = source.split_once("        build:\n").expect("build がある");
    format!(
        "{head}        build:\n{}",
        tail.replacen("            direction: TB\n", "", 1)
    )
}

#[test]
fn cross_sibling_under_back_edge_without_sibling_between_uses_same_ends() {
    // フロント は開発チームのいちばん左、API は設計チームのいちばん右 (t3-cycle-near-c)
    let source = T3_CYCLE_C.replace("実装/バック", "実装/フロント");
    let run = doc(&source).run();
    run.assert_left_of("フロント", "バック");
    run.assert_left_of("画面", "API");
    run.assert_back_ends("フロント", "API");
}

#[test]
fn cross_sibling_under_back_edge_with_only_source_in_top_down_range_uses_same_ends() {
    // 設計チームの direction を外す (t3-cycle-near-exit-c)
    let source = T3_CYCLE_C.replace("実装/バック", "実装/フロント").replacen(
        "            direction: TB\n",
        "",
        1,
    );
    let run = doc(&source).run();
    run.assert_direction("フロント", Direction::Tb);
    run.assert_direction("API", Direction::Lr);
    run.assert_back_ends("フロント", "API");
}

#[test]
fn cross_sibling_under_back_edge_with_only_target_in_top_down_range_uses_same_ends() {
    // 開発チームの direction を外す (t3-cycle-near-enter-c)
    let source = without_build_direction(&T3_CYCLE_C.replace("実装/バック", "実装/フロント"));
    let run = doc(&source).run();
    run.assert_direction("フロント", Direction::Lr);
    run.assert_direction("API", Direction::Tb);
    run.assert_back_ends("フロント", "API");
}

// ---- 3-19: 枠をまたぐ線 (5/15)。端は 7.1 のまま ----

#[test]
fn cross_sibling_under_cross_c_edges_keep_plain_ends() {
    let run = doc(T3_CROSS_C).run();
    run.assert_left_of("画面", "API");
    run.assert_left_of("フロント", "バック");
    run.assert_plain_ends("画面", "フロント");
    run.assert_plain_ends("要件", "バック");
}

// ---- 守り ----

#[test]
fn cross_sibling_under_edge_without_sibling_between_keeps_plain_ends() {
    // API は設計チームのいちばん右の兄弟で、実装 との間に兄弟がいない
    let run = doc(T3_JOIN_SINGLE_C).run();
    run.assert_left_of("画面", "API");
    run.assert_plain_ends("API", "実装");
}

#[test]
fn cross_sibling_under_chain_edges_keep_plain_ends() {
    for source in [T3_CROSS_C, T3_CYCLE_C] {
        let run = doc(source).run();
        run.assert_plain_ends("要件", "設計");
        run.assert_plain_ends("設計", "実装");
        run.assert_plain_ends("実装", "公開");
    }
}

#[test]
fn cross_sibling_under_edge_inside_left_right_range_keeps_plain_ends() {
    // 図全体 (左から右の範囲) の中で横に並んだ 設計 と 実装 が間にいる線。上から下の範囲の兄弟ではないので当てない
    let source = T3_CYCLE_C.replace("実装/バック --> 設計/API", "要件 --> 公開");
    let run = doc(&source).run();
    run.assert_left_of("要件", "設計");
    run.assert_left_of("設計", "実装");
    run.assert_left_of("実装", "公開");
    run.assert_plain_ends("要件", "公開");
}

// 前への依存がある所へ戻る線は閉路の error になるので、閉じた見出しの中のノードへの線が、代わりに見出しへ引かれる形で作る

#[test]
fn cross_sibling_under_back_edge_between_left_right_nodes_keeps_plain_ends() {
    // 上から下の枠がある図でも、公開 と 要件 はどちらも左から右の範囲 (図全体) にいる
    let source = T3_CYCLE_C
        .replace("実装/バック --> 設計/API", "公開 --> 要件/聞き取り")
        .replace("## 要件\n", "## 要件\n### 聞き取り\n");
    let run = doc(&source).fold("要件").run();
    run.assert_direction("設計", Direction::Tb);
    run.assert_direction("要件", Direction::Lr);
    run.assert_direction("公開", Direction::Lr);
    run.assert_left_of("要件", "設計");
    assert!(
        right(&run.rect("要件")) < run.rect("公開").x,
        "公開 → 要件 は後ろへ戻る線"
    );
    run.assert_plain_ends("公開", "要件");
}

#[test]
fn cross_sibling_under_back_edge_without_top_down_range_keeps_plain_ends() {
    let plain = T3_CYCLE_C.replace("            direction: TB\n", "");
    // 集約があると、書いた向きが左から右だけの図も向きつきの経路を通る
    let aggregated = plain.replace(
        "            - 要件 --> 設計 --> 実装 --> 公開\n",
        "            - 要件 --> 設計 --> 実装\n        join:\n            - 実装/* --> 公開\n",
    );
    for (source, direction) in [(plain, None), (aggregated, Some(Direction::Lr))] {
        let run = doc(&source).fold("設計").run();
        assert_eq!(run.edge("バック", "設計").direction, direction);
        assert!(
            right(&run.rect("設計")) < run.rect("バック").x,
            "バック → 設計 は後ろへ戻る線"
        );
        run.assert_right_end_to_left_end("バック", "設計");
    }
}

// ---- 間の兄弟 (design.md 7.1 の「兄弟の下を回る線」。「同じ範囲」は範囲の木の添字が同じこと) ----

// 上から下の枠の中の兄弟 バック が、向きの違う枠のないグループ (api) の根で、間の兄弟は別の範囲の バック と同じ範囲の インフラ
const SIBLING_IN_ANOTHER_RANGE: &str = "---
title: 兄弟が向きの違う枠のないグループの根
markdag:
    direction: LR
    relations:
        chain:
            - 実装 --> 公開
        depends:
            - フロント --> 公開
    groups:
        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
            direction: TB
        api:
            label: API 班
            color: \"#3B7DD8\"
            direction: LR
---

# 新機能

## 実装 %build
### フロント
### バック %api
#### 検索
### インフラ

## 公開
";

impl Run {
    // 線が下を回る、始点の側と終点の側の兄弟の名前 (回らない線は None)
    fn siblings_under(&self, source: &str, target: &str) -> Option<(Vec<String>, Vec<String>)> {
        let (s, t) = (self.doc.id(source), self.doc.id(target));
        let names = |ids: &[u32]| ids.iter().map(|id| self.doc.labels[id].clone()).collect();
        self.result
            .under_siblings
            .iter()
            .find(|under| {
                let edge = &self.result.edges[under.edge].edge;
                edge.source == s && edge.target == t
            })
            .map(|under| (names(&under.source), names(&under.target)))
    }
}

#[test]
fn cross_sibling_under_counts_a_sibling_in_an_inner_range() {
    let run = doc(SIBLING_IN_ANOTHER_RANGE).run();
    run.assert_left_of("フロント", "バック");
    run.assert_left_of("バック", "インフラ");
    run.assert_direction("フロント", Direction::Tb);
    run.assert_direction("バック", Direction::Lr);
    run.assert_direction("インフラ", Direction::Tb);
    assert_eq!(
        run.siblings_under("フロント", "公開"),
        Some((
            ["バック", "検索", "インフラ"].map(str::to_string).to_vec(),
            Vec::new()
        )),
        "内側の左から右の範囲は、線が当たれば枝の先の 検索 まで一緒に下を回る"
    );
}

#[test]
fn cross_sibling_under_lists_the_siblings_between_the_two_ends() {
    // 3-19: 画面 → フロント は始点の側の API、要件 → バック は終点の側の フロント の下を回る。chain の線は間に兄弟がいない
    let run = doc(T3_CROSS_C).run();
    assert_eq!(
        run.siblings_under("画面", "フロント"),
        Some((vec!["API".to_string()], Vec::new()))
    );
    assert_eq!(
        run.siblings_under("要件", "バック"),
        Some((Vec::new(), vec!["フロント".to_string()]))
    );
    assert_eq!(run.siblings_under("要件", "設計"), None);
    assert_eq!(run.siblings_under("設計", "実装"), None);
    // 3-23: 後ろへ戻る バック → API は、始点の側の フロント の下を回る
    let run = doc(T3_CYCLE_C).run();
    assert_eq!(
        run.siblings_under("バック", "API"),
        Some((vec!["フロント".to_string()], Vec::new()))
    );
}
