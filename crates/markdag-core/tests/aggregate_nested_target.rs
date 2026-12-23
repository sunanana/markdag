// 上の見出しも join の行き先のとき、入れ子の行き先は動かさず、上の見出しの先に置く
// (最後の関門 3/9 の答え b、2026-12-24。design.md 8.6 の 7)。
// 決まり:
//   集約の行き先 T の Markdown の先祖 X (T 自身を除く。何段上でもよい) のどれかが join の行き先のとき、T は動かさない。
//   X へ入る join の線は 1 本でもよく、集約の組にならなくてもよい。
//   T の配置上の親は Markdown の親のまま、錨を持たない。集約の組、集約点、route は作る。
//   例外: T の組の共通の親が X 自身か X の配置上の子孫なら、X は数えない (動かしても X の先になる)。
//   先祖に集約の行き先を持たない行き先を先に決め、持つ行き先はそのあとに、持つ数の少ない順に決める。
// 前は 統合 が 実装 と同じ共通の親の次へ動いて並び、実装 から 統合 への親子の線が後ろへ戻っていた。
// 期待は関係 (配置上の親、前後、重なり、集約の組、箱) で書き、px は断定しない。同じ配置かは 1e-6、点と辺は 0.5。
// 入力の Markdown は records/picked-final-gate/pictures/ の q3-lr.md と q3-tb.md の写しと、その変形。
// ノードの大きさは審判の harness と同じ疑似の値 (文字数 x 8 + 16、高さ 20 + 改行 x 14)。
// 関数名は `cargo test -p markdag-core --test aggregate_nested_target` で走り、aggregate_nested_target_ で始める。
use indexmap::IndexMap;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions};
use markdag_core::layout::pipeline::{
    DirectedStructure, LayoutDocumentResult, directed_structure, layout_document,
};
use markdag_core::layout::project::VisibleEdgeKind;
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
    // 当たらないパスは warning になるので、relations の書き間違いもここで止める。
    // shape-mismatch は始点が 1 つの join に出る warning で、線は引かれるので除く
    let problems: Vec<String> = model
        .diagnostics
        .iter()
        .filter(|item| matches!(item.severity, Severity::Error | Severity::Warning))
        .filter(|item| item.code != "shape-mismatch")
        .map(|item| format!("{} {}", item.code, item.message))
        .collect();
    assert!(
        problems.is_empty(),
        "文書に error か warning がある: {problems:?}"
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
            name: "aggregate-nested-target".to_string(),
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

    fn names(&self, ids: &[u32]) -> Vec<String> {
        ids.iter().map(|id| self.labels[id].clone()).collect()
    }
}

struct Run {
    doc: Doc,
    structure: DirectedStructure,
    result: LayoutDocumentResult,
}

fn run(source: &str) -> Run {
    let doc = doc(source);
    let structure = directed_structure(&doc.input, &doc.groups, &doc.groups_of, &doc.options())
        .expect("向きつきの経路の構造を作れる");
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

    fn assert_parent(&self, label: &str, expected: &str, what: &str) {
        let id = self.doc.id(label);
        for (stage, graph) in [
            ("構造", &self.structure.graph),
            ("結果", &self.result.graph),
        ] {
            assert_eq!(
                self.doc.labels[&graph.layout_parent[&id]], expected,
                "{what}: {stage}の {label} の配置上の親"
            );
        }
    }

    fn assert_children(&self, parent: &str, expected: &[&str], what: &str) {
        let children = &self.structure.children_of[&self.doc.id(parent)];
        assert_eq!(
            self.doc.names(children),
            expected,
            "{what}: {parent} の配置上の子の並び"
        );
    }

    // label が before より流れの先にある (左から右なら右、上から下なら下)
    fn assert_after(&self, flow: Direction, label: &str, before: &str, what: &str) {
        let (rect, other) = (self.rect(label), self.rect(before));
        let (start, end) = match flow {
            Direction::Lr => (rect.x, right(&other)),
            Direction::Tb => (rect.y, bottom(&other)),
        };
        assert!(
            start > end,
            "{what}: {label} の始まり {start} が {before} の終わり {end} より先でない"
        );
    }

    // 集約の組を (元の項目, 行き先) で、join の行の順に
    fn aggregate_names(&self) -> Vec<(Vec<String>, String)> {
        self.result
            .aggregates
            .iter()
            .map(|aggregate| {
                (
                    self.doc.names(&aggregate.sources),
                    self.doc.labels[&aggregate.target].clone(),
                )
            })
            .collect()
    }

    fn assert_aggregates(&self, expected: &[(&[&str], &str)], what: &str) {
        let expected: Vec<(Vec<String>, String)> = expected
            .iter()
            .map(|(sources, target)| {
                (
                    sources.iter().map(|name| name.to_string()).collect(),
                    target.to_string(),
                )
            })
            .collect();
        assert_eq!(self.aggregate_names(), expected, "{what}: 集約の組");
    }

    fn anchor(&self, target: &str) -> Option<String> {
        let id = self.doc.id(target);
        let found: Vec<Option<u32>> = self
            .structure
            .aggregates
            .iter()
            .filter(|aggregate| aggregate.target == id)
            .map(|aggregate| aggregate.anchor)
            .collect();
        assert_eq!(found.len(), 1, "「{target}」への集約がちょうど 1 つ");
        found[0].map(|anchor| self.doc.labels[&anchor].clone())
    }

    // 行き先の入る点 (TB は上の辺の中央、LR は下線の左端)
    fn entry(&self, flow: Direction, label: &str) -> [f64; 2] {
        let rect = self.rect(label);
        if flow == Direction::Tb {
            return [rect.x + rect.width / 2.0, rect.y];
        }
        let id = self.doc.id(label);
        let depth = self
            .result
            .graph
            .nodes
            .iter()
            .find(|node| node.id == id)
            .expect("見えているノード")
            .depth;
        [
            rect.x,
            bottom(&rect) + self.doc.options().line_width.at(depth) / 2.0,
        ]
    }

    // どの組も集約点から行き先の入る点で終わり、まとめた線がその route に沿う
    fn assert_routes_reach_targets(&self, flow: Direction, what: &str) {
        for aggregate in &self.result.aggregates {
            let target = &self.doc.labels[&aggregate.target];
            let what = format!("{what} の {target} への集約");
            assert_point(aggregate.route[0], aggregate.point, &what);
            assert_point(
                *aggregate.route.last().expect("route の終わり"),
                self.entry(flow, target),
                &what,
            );
            assert_eq!(
                aggregate.edges.len(),
                aggregate.sources.len(),
                "{what}: 元の項目ごとに線が 1 本"
            );
            for &index in &aggregate.edges {
                let points = self.result.edges[index]
                    .points
                    .as_ref()
                    .expect("集約した線は points を持つ");
                assert_eq!(points.len(), aggregate.route.len() + 1, "{what}: 点の数");
                for (point, expected) in points[1..].iter().zip(&aggregate.route) {
                    assert_point(*point, *expected, &what);
                }
            }
        }
    }

    // 設計チームの枠が 設計 を根にした箱 1 つで、設計 と子だけを囲む
    fn assert_design_box(&self, what: &str) {
        let block_roots: Vec<Vec<String>> = self
            .structure
            .blocks
            .blocks
            .iter()
            .filter(|block| self.structure.frames[block.frame].group.id == "design")
            .map(|block| self.doc.names(&block.roots))
            .collect();
        assert_eq!(block_roots, [["設計"]], "{what}: 設計チームの箱の根");
        assert!(
            self.structure.blocks.loose.is_empty(),
            "{what}: loose の枠がない"
        );
        let outlines: Vec<Rect> = self
            .result
            .frames
            .iter()
            .filter(|entry| entry.frame.group.id == "design")
            .map(|entry| entry.outline.expect("枠の outline がある"))
            .collect();
        assert_eq!(outlines.len(), 1, "{what}: 設計チームの枠がちょうど 1 つ");
        for (id, rect) in &self.result.rects {
            let label = &self.doc.labels[id];
            if ["設計", "画面設計", "API設計"].contains(&label.as_str()) {
                assert!(
                    inside(rect, &outlines[0]),
                    "{what}: {label} は設計チームの枠の中"
                );
            } else {
                assert!(
                    !overlap(rect, &outlines[0]),
                    "{what}: {label} は設計チームの枠の外"
                );
            }
        }
    }

    // 1 の形の関係: 実装 は 設計 の次へ動き、統合 は 実装 の下のまま 実装 の先にある
    fn assert_child_after_moved_parent(&self, flow: Direction, what: &str) {
        self.assert_parent("実装", "設計", what);
        self.assert_parent("統合", "実装", what);
        self.assert_parent("確認", "統合", what);
        self.assert_children("実装", &["一覧", "統合"], what);
        self.assert_after(flow, "統合", "実装", what);
        self.assert_after(flow, "確認", "統合", what);
        for source in ["画面設計", "API設計"] {
            self.assert_after(flow, "統合", source, what);
        }
    }

    fn overlapping_nodes(&self) -> Vec<String> {
        let rects: Vec<(&u32, &Rect)> = self.result.rects.iter().collect();
        let mut found = Vec::new();
        for (index, (a, rect)) in rects.iter().enumerate() {
            for (b, other) in &rects[index + 1..] {
                if overlap(rect, other) {
                    found.push(format!(
                        "{} と {}",
                        self.doc.labels[*a], self.doc.labels[*b]
                    ));
                }
            }
        }
        found
    }
}

// ---- 矩形と点の関係 ----

fn right(rect: &Rect) -> f64 {
    rect.x + rect.width
}

fn bottom(rect: &Rect) -> f64 {
    rect.y + rect.height
}

// 辺が接するのは 0.5 まで重なりに数えない
fn overlap(a: &Rect, b: &Rect) -> bool {
    a.x + TOL < right(b) && b.x + TOL < right(a) && a.y + TOL < bottom(b) && b.y + TOL < bottom(a)
}

fn inside(rect: &Rect, outer: &Rect) -> bool {
    rect.x >= outer.x - TOL
        && rect.y >= outer.y - TOL
        && right(rect) <= right(outer) + TOL
        && bottom(rect) <= bottom(outer) + TOL
}

fn assert_point(actual: [f64; 2], expected: [f64; 2], what: &str) {
    assert!(
        (actual[0] - expected[0]).abs() <= TOL && (actual[1] - expected[1]).abs() <= TOL,
        "{what}: {actual:?} が {expected:?} と同じでない"
    );
}

fn assert_same_rects(a: &Run, b: &Run, what: &str) {
    assert_eq!(
        a.result.rects.len(),
        b.result.rects.len(),
        "{what}: ノードの数"
    );
    for (id, rect) in &a.result.rects {
        let other = &b.result.rects[id];
        let same = (rect.x - other.x).abs() <= EXACT
            && (rect.y - other.y).abs() <= EXACT
            && (rect.width - other.width).abs() <= EXACT
            && (rect.height - other.height).abs() <= EXACT;
        assert!(
            same,
            "{what}: {} の矩形が違う: {rect:?} と {other:?}",
            a.doc.labels[id]
        );
    }
}

// ---- 見本の Markdown ----

// records/picked-final-gate/pictures/q3-lr.md の写し
const Q3_LR: &str = "---
markdag:
    direction: LR
    relations:
        join:
            - 設計/* --> 実装
            - 設計/* --> 実装/統合
    groups:
        design:
            label: 設計チーム
            color: \"#3B7DD8\"
            boundary: true
---

# 新機能

## 設計 %design
- 画面設計
- API設計

## 実装
- 一覧
- 統合
    - 確認
";

const Q3_JOINS: [&str; 2] = ["設計/* --> 実装", "設計/* --> 実装/統合"];
const THREE_LEVELS: [&str; 3] = [
    "設計/* --> 実装",
    "設計/* --> 実装/統合",
    "設計/* --> 実装/統合/確認",
];

fn replace_once(source: &str, from: &str, to: &str) -> String {
    assert_eq!(
        source.matches(from).count(),
        1,
        "書き換える所がちょうど 1 つ: {from:?}"
    );
    source.replacen(from, to, 1)
}

fn join_block(lines: &[&str]) -> String {
    let rows: String = lines
        .iter()
        .map(|line| format!("            - {line}\n"))
        .collect();
    format!("        join:\n{rows}")
}

fn q3_with_joins(lines: &[&str]) -> String {
    replace_once(Q3_LR, &join_block(&Q3_JOINS), &join_block(lines))
}

// records/picked-final-gate/pictures/q3-tb.md は q3-lr.md と direction だけが違う
fn q3_tb() -> String {
    replace_once(Q3_LR, "    direction: LR\n", "    direction: TB\n")
}

fn grandparent_target() -> String {
    q3_with_joins(&["設計/* --> 実装", "設計/* --> 実装/統合/確認"])
}

fn single_line_to_parent() -> String {
    q3_with_joins(&["設計/画面設計 --> 実装", "設計/* --> 実装/統合"])
}

fn other_sources() -> String {
    let source = q3_with_joins(&["設計/* --> 実装", "調査/* --> 実装/統合"]);
    replace_once(
        &source,
        "## 設計 %design\n",
        "## 調査\n- 市場調査\n- 競合調査\n\n## 設計 %design\n",
    )
}

fn sources_inside_parent() -> String {
    let source = q3_with_joins(&["実装/一覧/* --> 実装/統合", "設計/* --> 実装"]);
    replace_once(
        &source,
        "- 一覧\n",
        "- 一覧\n    - 一覧画面\n    - 検索画面\n",
    )
}

fn sources_after_parent_by_chain() -> String {
    let source = q3_with_joins(&["設計/* --> 実装", "検証/* --> 実装/統合"]);
    let source = replace_once(
        &source,
        "        join:\n",
        "        chain:\n            - 実装 --> 検証\n        join:\n",
    );
    format!("{source}\n## 検証\n- 結合試験\n- 負荷試験\n")
}

// 検証 は 公開 の子なので、実装 の配置上の子孫になるのは 一覧 の次へ動いたあと。統合 の行を先に書く
fn sources_after_parent_by_another_join() -> String {
    let source = q3_with_joins(&[
        "公開/検証/* --> 実装/統合",
        "設計/* --> 実装",
        "実装/一覧/* --> 公開/検証",
    ]);
    let source = replace_once(
        &source,
        "- 一覧\n",
        "- 一覧\n    - 一覧画面\n    - 検索画面\n",
    );
    format!("{source}\n## 公開\n- 検証\n    - 結合試験\n    - 負荷試験\n")
}

// ---- 親も行き先: 子は親の先 ----

#[test]
fn aggregate_nested_target_lr_child_stays_after_its_parent() {
    run(Q3_LR).assert_child_after_moved_parent(Direction::Lr, "q3-lr");
}

#[test]
fn aggregate_nested_target_tb_child_stays_below_its_parent() {
    run(&q3_tb()).assert_child_after_moved_parent(Direction::Tb, "q3-tb");
}

#[test]
fn aggregate_nested_target_only_the_parent_has_an_anchor() {
    for (what, source) in [("q3-lr", Q3_LR.to_string()), ("q3-tb", q3_tb())] {
        let run = run(&source);
        assert_eq!(
            run.anchor("実装"),
            Some("設計".to_string()),
            "{what}: 実装 の錨は 設計"
        );
        assert_eq!(run.anchor("統合"), None, "{what}: 統合 は錨を持たない");
    }
}

#[test]
fn aggregate_nested_target_both_aggregates_remain() {
    for (what, source, flow) in [
        ("q3-lr", Q3_LR.to_string(), Direction::Lr),
        ("q3-tb", q3_tb(), Direction::Tb),
    ] {
        let run = run(&source);
        run.assert_aggregates(
            &[
                (&["画面設計", "API設計"], "実装"),
                (&["画面設計", "API設計"], "統合"),
            ],
            what,
        );
        run.assert_routes_reach_targets(flow, what);
    }
}

#[test]
fn aggregate_nested_target_design_frame_is_still_a_box() {
    for (what, source) in [("q3-lr", Q3_LR.to_string()), ("q3-tb", q3_tb())] {
        run(&source).assert_design_box(what);
    }
}

#[test]
fn aggregate_nested_target_join_line_order_does_not_change_the_layout() {
    let written = run(Q3_LR);
    let swapped = run(&q3_with_joins(&[Q3_JOINS[1], Q3_JOINS[0]]));
    swapped.assert_child_after_moved_parent(Direction::Lr, "統合 の行が先");
    assert_same_rects(&written, &swapped, "統合 の行が先");
}

// ---- 先祖の段と、先祖へ入る線の数 ----

#[test]
fn aggregate_nested_target_grandparent_target_keeps_both_levels() {
    let run = run(&grandparent_target());
    let what = "2 段上の 実装 が行き先";
    run.assert_parent("実装", "設計", what);
    run.assert_parent("統合", "実装", what);
    run.assert_parent("確認", "統合", what);
    run.assert_after(Direction::Lr, "統合", "実装", what);
    run.assert_after(Direction::Lr, "確認", "統合", what);
    assert_eq!(run.anchor("確認"), None, "{what}: 確認 は錨を持たない");
}

#[test]
fn aggregate_nested_target_three_levels_move_only_the_top() {
    let [top, middle, leaf] = THREE_LEVELS;
    let written = run(&q3_with_joins(&THREE_LEVELS));
    for lines in [
        [top, middle, leaf],
        [top, leaf, middle],
        [middle, top, leaf],
        [middle, leaf, top],
        [leaf, top, middle],
        [leaf, middle, top],
    ] {
        let what = format!("join の行が {lines:?}");
        let run = run(&q3_with_joins(&lines));
        run.assert_child_after_moved_parent(Direction::Lr, &what);
        assert_eq!(run.result.aggregates.len(), 3, "{what}: 集約の組は 3 つ");
        assert_eq!(run.anchor("統合"), None, "{what}: 統合 は錨を持たない");
        assert_eq!(run.anchor("確認"), None, "{what}: 確認 は錨を持たない");
        assert_same_rects(&written, &run, &what);
    }
}

#[test]
fn aggregate_nested_target_single_line_to_the_parent_also_keeps_the_child() {
    let run = run(&single_line_to_parent());
    let what = "実装 への join が 1 本";
    let parent = run.doc.id("実装");
    let joins: Vec<Vec<String>> = run
        .result
        .graph
        .edges
        .iter()
        .filter(|edge| edge.kind == VisibleEdgeKind::Join && edge.target == parent)
        .map(|edge| run.doc.names(&[edge.source]))
        .collect();
    assert_eq!(joins, [["画面設計"]], "{what}: 実装 への join の線");
    run.assert_aggregates(&[(&["画面設計", "API設計"], "統合")], what);
    run.assert_parent("統合", "実装", what);
    run.assert_after(Direction::Lr, "統合", "実装", what);
    for source in ["画面設計", "API設計"] {
        run.assert_after(Direction::Lr, "統合", source, what);
    }
    assert_eq!(run.anchor("統合"), None, "{what}: 統合 は錨を持たない");
}

#[test]
fn aggregate_nested_target_other_sources_keep_the_child_after_both() {
    let run = run(&other_sources());
    let what = "統合 の元の項目だけが 調査 の子";
    run.assert_aggregates(
        &[
            (&["画面設計", "API設計"], "実装"),
            (&["市場調査", "競合調査"], "統合"),
        ],
        what,
    );
    run.assert_parent("実装", "設計", what);
    run.assert_parent("統合", "実装", what);
    for before in ["実装", "市場調査", "競合調査"] {
        run.assert_after(Direction::Lr, "統合", before, what);
    }
    assert_eq!(run.anchor("統合"), None, "{what}: 統合 は錨を持たない");
}

// ---- 例外: 元の項目が親の先に並ぶなら動かす ----

#[test]
fn aggregate_nested_target_sources_inside_the_parent_still_move_the_child() {
    let run = run(&sources_inside_parent());
    let what = "元の項目が 実装 の中";
    run.assert_parent("実装", "設計", what);
    run.assert_parent("統合", "一覧", what);
    assert_eq!(run.anchor("統合"), Some("一覧".to_string()), "{what}: 錨");
    for before in ["実装", "一覧画面", "検索画面"] {
        run.assert_after(Direction::Lr, "統合", before, what);
    }
}

#[test]
fn aggregate_nested_target_sources_after_the_parent_still_move_the_child() {
    let run = run(&sources_after_parent_by_chain());
    let what = "元の項目が chain で 実装 の先";
    run.assert_parent("実装", "設計", what);
    run.assert_parent("検証", "実装", what);
    run.assert_parent("統合", "検証", what);
    assert_eq!(run.anchor("統合"), Some("検証".to_string()), "{what}: 錨");
    for before in ["実装", "結合試験", "負荷試験"] {
        run.assert_after(Direction::Lr, "統合", before, what);
    }
}

#[test]
fn aggregate_nested_target_exception_sees_targets_moved_by_later_lines() {
    let run = run(&sources_after_parent_by_another_join());
    let what = "元の項目がほかの集約で 実装 の先へ動く";
    run.assert_parent("実装", "設計", what);
    run.assert_parent("検証", "一覧", what);
    run.assert_parent("統合", "検証", what);
    for before in ["実装", "結合試験", "負荷試験"] {
        run.assert_after(Direction::Lr, "統合", before, what);
    }
}

// ---- 親が行き先でないなら今までどおり動かす ----

#[test]
fn aggregate_nested_target_without_a_join_to_the_parent_still_moves() {
    let run = run(&q3_with_joins(&["設計/* --> 実装/統合"]));
    let what = "実装 は行き先でない";
    run.assert_parent("実装", "新機能", what);
    run.assert_parent("統合", "設計", what);
    assert_eq!(run.anchor("統合"), Some("設計".to_string()), "{what}: 錨");
    for source in ["画面設計", "API設計"] {
        run.assert_after(Direction::Lr, "統合", source, what);
    }
}

// ---- direction を書かない図、枠のない図、枠の中の向きが違う図 ----

fn without_direction() -> String {
    replace_once(Q3_LR, "    direction: LR\n", "")
}

fn without_groups() -> String {
    let source = replace_once(
        Q3_LR,
        "    groups:
        design:
            label: 設計チーム
            color: \"#3B7DD8\"
            boundary: true
",
        "",
    );
    replace_once(&source, "## 設計 %design\n", "## 設計\n")
}

fn design_top_to_bottom() -> String {
    replace_once(
        Q3_LR,
        "            boundary: true\n",
        "            boundary: true\n            direction: TB\n",
    )
}

#[test]
fn aggregate_nested_target_without_direction_child_stays_after_its_parent() {
    let run = run(&without_direction());
    assert_eq!(run.doc.direction, None, "direction を書かない図");
    run.assert_child_after_moved_parent(Direction::Lr, "direction を書かない図");
}

#[test]
fn aggregate_nested_target_without_groups_child_stays_after_its_parent() {
    let run = run(&without_groups());
    assert!(run.result.frames.is_empty(), "枠のない図");
    assert_eq!(
        run.result.aggregates.len(),
        2,
        "枠がなくても集約の組は 2 つ"
    );
    run.assert_child_after_moved_parent(Direction::Lr, "枠のない図");
}

// 枠のない集約点は、行き先の上の見出しも join の行き先なら、その見出しの手前に置く (前は行き先のすぐ手前で、元の項目からの線が見出しを通った)
#[test]
fn aggregate_nested_target_without_groups_points_are_before_the_heading() {
    let run = run(&without_groups());
    let heading = run.rect("実装");
    let sources = right(&run.rect("画面設計")).max(right(&run.rect("API設計")));
    for aggregate in &run.result.aggregates {
        let target = &run.doc.labels[&aggregate.target];
        assert!(
            aggregate.point[0] > sources && aggregate.point[0] < heading.x,
            "{target} への集約点 {:?} は元の項目の右の端 {sources} と 実装 の左の辺 {} の間",
            aggregate.point,
            heading.x
        );
    }
    run.assert_routes_reach_targets(Direction::Lr, "枠のない図");
}

#[test]
fn aggregate_nested_target_without_groups_point_stays_when_no_line_crosses_the_heading() {
    // 運用 の子からの線は、実装 よりずっと下を通って 統合 の手前へ入る
    let run = run("---
markdag:
    direction: LR
    relations:
        join:
            - 設計/* --> 実装
            - 運用/* --> 実装/統合
---
# 新機能
## 設計
### 画面設計
### API設計
## 実装
### 一覧
### 登録
### 詳細
### 検索
### 統合
## 運用
### 監視
### 手順
");
    let heading = run.rect("実装");
    let aggregate = run
        .result
        .aggregates
        .iter()
        .find(|it| run.doc.labels[&it.target] == "統合")
        .expect("統合 への集約がある");
    assert!(
        aggregate.point[0] > right(&heading),
        "統合 への集約点 {:?} は 実装 の右の辺 {} より先",
        aggregate.point,
        right(&heading)
    );
}

#[test]
fn aggregate_nested_target_without_groups_points_of_other_sources_are_apart() {
    let run = run("---
markdag:
    direction: LR
    relations:
        join:
            - 設計/* --> 実装
            - 調査/* --> 実装/統合
---
# 新機能
## 設計
### 画面設計
### API設計
## 調査
### 面談
### 計測
## 実装
### 統合
");
    let points: Vec<[f64; 2]> = run.result.aggregates.iter().map(|it| it.point).collect();
    assert_eq!(points.len(), 2, "集約の組は 2 つ");
    let distance = (points[0][0] - points[1][0]).hypot(points[0][1] - points[1][1]);
    assert!(
        distance >= 8.0,
        "元の項目の違う 2 つの集約点の丸が重ならない: {points:?}"
    );
}

#[test]
fn aggregate_nested_target_design_top_to_bottom_child_stays_after_its_parent() {
    let run = run(&design_top_to_bottom());
    let direction = |label: &str| run.result.node_directions.get(&run.doc.id(label)).copied();
    assert_eq!(
        direction("画面設計"),
        Some(Direction::Tb),
        "設計チームの中は上から下"
    );
    assert_eq!(
        direction("統合"),
        Some(Direction::Lr),
        "統合 のいる範囲は左から右"
    );
    run.assert_child_after_moved_parent(Direction::Lr, "設計チームの中が上から下");
}

// ---- 重なり ----

#[test]
fn aggregate_nested_target_nodes_do_not_overlap() {
    let found: Vec<String> = [
        ("q3-lr", Q3_LR.to_string()),
        ("q3-tb", q3_tb()),
        ("統合 の行が先", q3_with_joins(&[Q3_JOINS[1], Q3_JOINS[0]])),
        ("2 段上が行き先", grandparent_target()),
        ("3 段とも行き先", q3_with_joins(&THREE_LEVELS)),
        ("実装 への join が 1 本", single_line_to_parent()),
        ("統合 の元の項目だけが 調査 の子", other_sources()),
        ("元の項目が 実装 の中", sources_inside_parent()),
        (
            "元の項目が chain で 実装 の先",
            sources_after_parent_by_chain(),
        ),
        (
            "元の項目がほかの集約で 実装 の先へ動く",
            sources_after_parent_by_another_join(),
        ),
        ("direction を書かない図", without_direction()),
        ("枠のない図", without_groups()),
        ("設計チームの中が上から下", design_top_to_bottom()),
    ]
    .iter()
    .flat_map(|(what, source)| {
        run(source)
            .overlapping_nodes()
            .into_iter()
            .map(move |pair| format!("{what}: {pair}"))
    })
    .collect();
    assert!(found.is_empty(), "ノードの矩形が重なる: {found:#?}");
}
