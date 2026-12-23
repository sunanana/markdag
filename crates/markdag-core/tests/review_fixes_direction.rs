// 向き (direction) と join の集約点のレビューで見つかった誤り (2026-12-23) の、配置と診断の側の確かめ。
// 決まり (指摘の番号ごと):
//   RB-01 同じメンバーの見えない枠 (枠のないグループ) が 2 つあるとき、誤りにせず、後に書いたグループを内側としてその向きで並べる
//   RA-01 行き先の枠が元の項目より前に置かれると決まっている (その枠のメンバーが元の項目の配置上の祖先にいる) join は集約せず、
//         集約しない join の線のまま、上や後ろへ戻る線の端 (design.md 7.1) につなぐ。direction を書かない図は旧経路と同じ値
//   RB-02 同じ枠に置く集約点のうち、元の項目の集まりが違う組が 2 つ以上あれば、点を組ごとの元の項目の入る点の中点に置く。
//         近すぎれば兄弟の方向へずらし、違う組の「点から行き先への 1 本」どうしは同じ線の上に重ねない (交わるのはよい)
//   RA-04 集約の 1 本の行き先の上に兄弟がいれば、集約しない線と同じく行き先の下線の右の端に入る (全体 TB・枠 LR)
//   RA-06 join の元の項目が多い図でも配置の値は変わらない
//   RB-06 グループのほかのまとまりで向きが効いているときの direction-unused は、一部のまとまりの話だと書き、行を消す案内を付けない
//   RB-08 どのノードにも付いていないグループの direction は図を変えない。閉じた枝の中に隠れているだけのメンバーは数える
// 「守り」と書いた試験は、直す前から通る形 (直したあとも変わらない形) を押さえる。
// 期待は座標どうしの関係で書く。値を固定した所 (守り) は、値の出どころを試験の前に書く。
// ノードの大きさは審判の harness と同じ疑似の値 (文字数 x 8 + 16、高さ 20 + 改行 x 14)。
// 旧経路の写し (old_path) は tests/layout_no_direction.rs と同じ作り (枠があって loose がない文書だけ)。
// 関数名は `cargo test -p markdag-core --test review_fixes_direction` で走り、review_fixes_direction_ で始める。
use indexmap::IndexMap;
use markdag_core::edit::edit_source;
use markdag_core::layout::frames::{Frame, compute_frames, frame_blocks, frame_spacing};
use markdag_core::layout::layout::{
    LAYOUT_DEFAULTS, LayoutOptions, LayoutResult, PlacedEdge, layout_children_of,
    layout_graph_framed,
};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document};
use markdag_core::layout::project::{VisibleEdgeKind, project};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Diagnostic, Direction, EditOp, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect,
    Severity,
};

// 上下左右の関係と点の一致の許容
const TOL: f64 = 0.5;
// 線の端が下線の高さとみる許容 (下線の太さの半分を含む)
const UNDERLINE_TOL: f64 = 2.0;
// 2 つの集約点が離れているとみる最小の間。枠のない集約点を手前にずらして並べる今の間隔 (5。design.md 8.2) より少し小さい値。
// 枠の中でどれだけ空けるかは決まっていないので、この幅までは許す
const POINT_GAP_MIN: f64 = 4.5;

// ---- 入力の組み立て ----

struct Doc {
    input: LayoutInput,
    groups: Vec<GroupDef>,
    groups_of: IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
    labels: IndexMap<u32, String>,
    diagnostics: Vec<Diagnostic>,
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
            name: "review-fixes-direction".to_string(),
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
        diagnostics: model.diagnostics,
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

    fn layout(self) -> Run {
        let result = layout_document(
            &self.input,
            &self.groups,
            &self.groups_of,
            Some(self.options()),
            None,
        )
        .unwrap_or_else(|error| panic!("配置できる: {error:?}"));
        Run { doc: self, result }
    }

    fn unused(&self) -> Vec<&Diagnostic> {
        self.diagnostics
            .iter()
            .filter(|item| item.code == "direction-unused")
            .collect()
    }
}

struct Run {
    doc: Doc,
    result: LayoutDocumentResult,
}

fn run(source: &str) -> Run {
    doc(source).layout()
}

impl Run {
    fn rect(&self, label: &str) -> Rect {
        self.result.rects[&self.doc.id(label)]
    }

    fn direction(&self, label: &str) -> Option<Direction> {
        self.result
            .node_directions
            .get(&self.doc.id(label))
            .copied()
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

    fn join(&self, source: &str, target: &str) -> &PlacedEdge {
        let (s, t) = (self.doc.id(source), self.doc.id(target));
        let found: Vec<&PlacedEdge> = self
            .result
            .edges
            .iter()
            .filter(|placed| {
                placed.edge.kind == VisibleEdgeKind::Join
                    && placed.edge.source == s
                    && placed.edge.target == t
            })
            .collect();
        assert_eq!(
            found.len(),
            1,
            "join の線 {source} → {target} がちょうど 1 本"
        );
        found[0]
    }

    // 元の項目の 1 つと行き先の文字で集約を引く (aggregates の添字)
    fn aggregate(&self, source: &str, target: &str) -> usize {
        self.join(source, target)
            .aggregate
            .unwrap_or_else(|| panic!("{source} → {target} は集約に入る線"))
    }

    fn point(&self, aggregate: usize) -> [f64; 2] {
        self.result.aggregates[aggregate].point
    }

    fn aggregate_targets(&self) -> Vec<&str> {
        self.result
            .aggregates
            .iter()
            .map(|aggregate| self.doc.labels[&aggregate.target].as_str())
            .collect()
    }

    // 元の項目の入る点の、兄弟の方向の位置 (左から右は下線の高さ、上から下は中央の x)
    fn along(&self, label: &str, inner: Direction) -> f64 {
        match inner {
            Direction::Lr => self.underline_y(label),
            Direction::Tb => center_x(&self.rect(label)),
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

fn assert_near(actual: [f64; 2], expected: [f64; 2], tolerance: f64, what: &str) {
    assert!(
        (actual[0] - expected[0]).abs() <= tolerance
            && (actual[1] - expected[1]).abs() <= tolerance,
        "{what}: {actual:?} が {expected:?} と同じでない"
    );
}

fn along_of(point: [f64; 2], inner: Direction) -> f64 {
    match inner {
        Direction::Lr => point[1],
        Direction::Tb => point[0],
    }
}

// 旧経路の写し (tests/layout_no_direction.rs の old_path のうち、枠があって loose がない形)
fn old_path(doc: &Doc) -> (Vec<Frame>, LayoutResult) {
    let options = LayoutOptions {
        direction: None,
        extra_spacing: None,
        ..LAYOUT_DEFAULTS
    };
    let graph = project(&doc.input).unwrap();
    let children_of = layout_children_of(&graph);
    let frames = compute_frames(&graph, &doc.groups, &doc.groups_of, &children_of);
    assert!(!frames.is_empty(), "枠のある文書");
    let blocks = frame_blocks(&graph, &frames, &children_of);
    assert!(blocks.loose.is_empty(), "箱にできない枠がない文書");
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

// 結果が旧経路の写しと同じ (座標は等号で比べる)
fn assert_old_path(name: &str, run: &Run) {
    assert!(
        run.result.aggregates.is_empty(),
        "{name}: 集約の組を作らない"
    );
    assert!(
        run.result.node_directions.is_empty(),
        "{name}: 向きつきの経路に入らない"
    );
    assert!(
        run.result.frames.iter().all(|frame| frame.room.is_none()),
        "{name}: 枠に集約点の場所を足さない"
    );
    assert!(
        run.result
            .edges
            .iter()
            .all(|edge| edge.direction.is_none() && edge.aggregate.is_none()),
        "{name}: 線に direction と aggregate の欄がない"
    );
    assert_eq!(
        run.result.graph,
        project(&run.doc.input).unwrap(),
        "{name}: graph"
    );
    let (frames, old) = old_path(&run.doc);
    let frames_now: Vec<Frame> = run
        .result
        .frames
        .iter()
        .map(|entry| entry.frame.clone())
        .collect();
    assert_eq!(frames_now, frames, "{name}: 枠");
    let rects: IndexMap<u32, Rect> = old
        .nodes
        .iter()
        .map(|(id, placed)| (*id, placed.rect))
        .collect();
    assert_eq!(run.result.rects, rects, "{name}: rects");
    assert_eq!(run.result.edges, old.edges, "{name}: edges");
    assert_eq!(run.result.bounds, old.bounds, "{name}: bounds");
}

fn direction_line(indent: usize, value: Option<&str>) -> String {
    value.map_or(String::new(), |value| {
        format!("{}direction: {value}\n", " ".repeat(indent))
    })
}

// ---- RB-01 同じメンバーの、枠のないグループ 2 つ ----

// レビュー B の再現 1。first と second は先に書いたグループと後に書いたグループの向き
fn twin_hidden(whole: Option<&str>, first: &str, second: &str) -> String {
    format!(
        "---
markdag:
{}    groups:
        team: {{ label: 開発チーム, direction: {first} }}
        phase: {{ label: フェーズ1, direction: {second} }}
---
# 新機能
## 設計
- 画面設計
- API設計
## 実装 %team %phase
- 一覧
- 登録
## 公開
",
        direction_line(4, whole)
    )
}

// 実装の子が inner の向きで並び、枠の外 (設計とその子) は outer の向きのまま
fn assert_twin(run: &Run, outer: Direction, inner: Direction) {
    for label in ["実装", "一覧", "登録"] {
        assert_eq!(
            run.direction(label),
            Some(inner),
            "{label} は後に書いたグループの向きの範囲にいる"
        );
    }
    for label in ["新機能", "設計", "画面設計", "公開"] {
        assert_eq!(
            run.direction(label),
            Some(outer),
            "{label} は図全体の向きの範囲にいる"
        );
    }
    assert_children(run, "実装", ["一覧", "登録"], inner);
    assert_children(run, "設計", ["画面設計", "API設計"], outer);
}

fn assert_children(run: &Run, parent: &str, children: [&str; 2], direction: Direction) {
    let p = run.rect(parent);
    let [a, b] = children.map(|label| run.rect(label));
    match direction {
        Direction::Lr => {
            assert!(
                a.x >= right(&p) - TOL && b.x >= right(&p) - TOL,
                "{parent} の子は右に並ぶ"
            );
            assert!(b.y >= bottom(&a) - TOL, "{parent} の子どうしは縦に並ぶ");
        }
        Direction::Tb => {
            assert!(
                a.y >= bottom(&p) - TOL && b.y >= bottom(&p) - TOL,
                "{parent} の子は下に並ぶ"
            );
            assert!(b.x >= right(&a) - TOL, "{parent} の子どうしは横に並ぶ");
        }
    }
}

#[test]
fn review_fixes_direction_rb01_twin_frameless_groups_tb_then_lr_lay_out_in_the_later_direction() {
    let run = run(&twin_hidden(None, "TB", "LR"));
    assert_twin(&run, Direction::Lr, Direction::Lr);
}

#[test]
fn review_fixes_direction_rb01_twin_frameless_groups_on_the_root_only_document_lay_out() {
    let run = run("---
markdag:
    groups:
        g1: { label: 甲, direction: TB }
        g2: { label: 乙, direction: LR }
---
# R %g1 %g2
");
    assert_eq!(run.result.rects.len(), 1);
    assert_eq!(run.direction("R"), Some(Direction::Lr));
}

#[test]
fn review_fixes_direction_rb01_twin_frameless_groups_in_a_tb_diagram_lr_then_tb_lay_out_in_the_later_direction()
 {
    let run = run(&twin_hidden(Some("TB"), "LR", "TB"));
    assert_twin(&run, Direction::Tb, Direction::Tb);
}

// 守り: 逆の順は直す前から描ける
#[test]
fn review_fixes_direction_rb01_guard_the_other_order_already_uses_the_later_direction() {
    assert_twin(
        &run(&twin_hidden(None, "LR", "TB")),
        Direction::Lr,
        Direction::Tb,
    );
    assert_twin(
        &run(&twin_hidden(Some("TB"), "TB", "LR")),
        Direction::Tb,
        Direction::Lr,
    );
}

// ---- RA-01 行き先が前の枠の中にある集約 ----

// レビュー A の再現。whole は図全体、frames は 2 つの枠の向き。chained が偽なら chain の行を書かない
fn back_aggregate(whole: Option<&str>, frames: Option<&str>, chained: bool) -> String {
    let frame_direction = frames.map_or(String::new(), |value| format!(", direction: {value}"));
    format!(
        "---
markdag:
{}    groups:
        a: {{ label: 設計チーム, boundary: true{frame_direction} }}
        b: {{ label: 開発チーム, boundary: true{frame_direction} }}
    relations:
{}        join:
            - 実装/* --> 確認
---
# 計画
## 設計 %a
### 画面
### 確認
## 実装 %b
### 表
### 裏
",
        direction_line(4, whole),
        if chained {
            "        chain:\n            - 設計 --> 実装\n"
        } else {
            ""
        }
    )
}

#[test]
fn review_fixes_direction_ra01_back_target_without_direction_is_the_same_as_the_old_path() {
    assert_old_path("向きを書かない図", &run(&back_aggregate(None, None, true)));
}

// 左から右だけを書いた図は書かない図といつも同じ経路 (design.md 3.2 の 1)
#[test]
fn review_fixes_direction_ra01_back_target_with_lr_written_is_the_same_as_the_old_path() {
    assert_old_path(
        "図全体と枠に LR を書いた図",
        &run(&back_aggregate(Some("LR"), Some("LR"), true)),
    );
}

// 集約しない join の線: 組がなく、線は points も aggregate も持たない
fn assert_plain_joins(run: &Run) {
    assert!(
        run.result.aggregates.is_empty(),
        "集約の組を作らない (行き先: {:?})",
        run.aggregate_targets()
    );
    for source in ["表", "裏"] {
        let line = run.join(source, "確認");
        assert_eq!(line.aggregate, None, "{source} → 確認 は集約に入らない");
        assert_eq!(line.points, None, "{source} → 確認 は中継点を持たない");
    }
}

#[test]
fn review_fixes_direction_ra01_back_target_tb_with_lr_frames_uses_the_upward_line_ends() {
    let run = run(&back_aggregate(Some("TB"), Some("LR"), true));
    assert_plain_joins(&run);
    let target = run.rect("確認");
    let (upper, lower) = (run.rect("表"), run.rect("裏"));
    assert!(
        bottom(&target) < upper.y,
        "前提: 確認 は元の項目より上 (上へ戻る線)"
    );
    for source in ["表", "裏"] {
        assert_near(
            run.join(source, "確認").target,
            [center_x(&target), run.underline_y("確認")],
            UNDERLINE_TOL,
            &format!("{source} → 確認 は 確認 の下線の中央に入る"),
        );
    }
    assert_near(
        run.join("表", "確認").source,
        [center_x(&upper), upper.y],
        TOL,
        "表 → 確認 は 表 の上の辺の中央から出る",
    );
    // 裏 は左から右の枠の中で上に兄弟 (表) がいるので、兄弟の右の外を回る端
    assert_near(
        run.join("裏", "確認").source,
        [right(&lower), run.underline_y("裏")],
        UNDERLINE_TOL,
        "裏 → 確認 は 裏 の下線の右の端から出る",
    );
}

#[test]
fn review_fixes_direction_ra01_back_target_lr_with_tb_frames_uses_the_backward_line_ends() {
    let run = run(&back_aggregate(Some("LR"), Some("TB"), true));
    assert_plain_joins(&run);
    let target = run.rect("確認");
    for source in ["表", "裏"] {
        let rect = run.rect(source);
        assert!(
            right(&target) < rect.x,
            "前提: 確認 は {source} より左 (後ろへ戻る線)"
        );
        let line = run.join(source, "確認");
        assert_near(
            line.source,
            [rect.x, run.underline_y(source)],
            UNDERLINE_TOL,
            &format!("{source} → 確認 は {source} の下線の左の端から出る"),
        );
        assert_near(
            line.target,
            [right(&target), run.underline_y("確認")],
            UNDERLINE_TOL,
            &format!("{source} → 確認 は 確認 の下線の右の端に入る"),
        );
    }
}

#[test]
fn review_fixes_direction_ra01_back_target_tb_with_tb_frames_uses_the_upward_line_ends() {
    let run = run(&back_aggregate(Some("TB"), Some("TB"), true));
    assert_plain_joins(&run);
    let target = run.rect("確認");
    for source in ["表", "裏"] {
        let rect = run.rect(source);
        assert!(
            bottom(&target) < rect.y,
            "前提: 確認 は {source} より上 (上へ戻る線)"
        );
        let line = run.join(source, "確認");
        assert_near(
            line.source,
            [center_x(&rect), rect.y],
            TOL,
            &format!("{source} → 確認 は {source} の上の辺の中央から出る"),
        );
        assert_near(
            line.target,
            [center_x(&target), run.underline_y("確認")],
            UNDERLINE_TOL,
            &format!("{source} → 確認 は 確認 の下線の中央に入る"),
        );
    }
}

// 組を作らないのは前の枠の中へ戻る集約だけで、同じ元の項目から先へ進む集約は作る
#[test]
fn review_fixes_direction_ra01_only_the_back_target_loses_its_aggregate() {
    let source = back_aggregate(None, None, true)
        .replace(
            "            - 実装/* --> 確認\n",
            "            - 実装/* --> 確認\n            - 実装/* --> 公開\n",
        )
        .replace("### 裏\n", "### 裏\n## 公開\n");
    let run = run(&source);
    assert_eq!(run.aggregate_targets(), ["公開"]);
    for source in ["表", "裏"] {
        assert_eq!(run.join(source, "確認").aggregate, None);
        assert!(run.join(source, "公開").aggregate.is_some());
    }
}

// 前後は、行き先を付け替えたあとの配置上の親子で見る。1 つ目の join で 実装 が 設計 の枠の次に並ぶので、
// 実装 の項目から 設計 の枠の中へ戻る 2 つ目の join だけが組にならない (chain はない)
#[test]
fn review_fixes_direction_ra01_the_order_made_by_another_aggregate_counts() {
    let source = back_aggregate(None, None, false)
        .replace(
            "            - 実装/* --> 確認\n",
            "            - 画面 & 仕様 --> 実装\n            - 実装/* --> 確認\n",
        )
        .replace("### 画面\n", "### 画面\n### 仕様\n");
    let run = run(&source);
    assert_eq!(run.aggregate_targets(), ["実装"]);
    for source in ["表", "裏"] {
        assert_eq!(run.join(source, "確認").aggregate, None);
        assert!(
            run.rect(source).x > right(&run.outline("a")),
            "{source} は 設計 の枠より右"
        );
    }
}

// 守り: 前後が決まっていなければ (chain を外した形) 今までどおり集約し、行き先は元の項目の先に置く
#[test]
fn review_fixes_direction_ra01_guard_without_the_chain_the_join_still_aggregates() {
    let run = run(&back_aggregate(None, None, false));
    assert_eq!(run.aggregate_targets(), ["確認"]);
    let aggregate = run.aggregate("表", "確認");
    assert_eq!(run.aggregate("裏", "確認"), aggregate);
    let ahead = right(&run.rect("表")).max(right(&run.rect("裏")));
    assert!(
        run.rect("確認").x > ahead,
        "確認 は元の項目より右に置かれる"
    );
    assert_near(
        run.join("表", "確認").target,
        [run.rect("確認").x, run.underline_y("確認")],
        UNDERLINE_TOL,
        "1 本は 確認 の下線の左の端に入る",
    );
}

// ---- RB-02 1 つの枠から出る 2 つの集約 ----

const FIRST: [&str; 2] = ["一覧画面", "登録画面"];
const SECOND: [&str; 2] = ["検索API", "登録API"];

// (名前, 図全体の向き, 枠の向き, 枠の中の向き, 枠の外の向き)
type Shape = (
    &'static str,
    Option<&'static str>,
    Option<&'static str>,
    Direction,
    Direction,
);
const SHAPES: [Shape; 5] = [
    ("向きなし", None, None, Direction::Lr, Direction::Lr),
    ("LR", Some("LR"), None, Direction::Lr, Direction::Lr),
    ("TB", Some("TB"), None, Direction::Tb, Direction::Tb),
    (
        "全体 TB・枠 LR",
        Some("TB"),
        Some("LR"),
        Direction::Lr,
        Direction::Tb,
    ),
    (
        "全体 LR・枠 TB",
        Some("LR"),
        Some("TB"),
        Direction::Tb,
        Direction::Lr,
    ),
];

// レビュー B の再現。joins は join の行 (元の項目と行き先)
fn two_aggregates(whole: Option<&str>, frame: Option<&str>, joins: &[(&[&str], &str)]) -> String {
    let lines: String = joins
        .iter()
        .map(|(sources, target)| format!("            - {} --> {target}\n", sources.join(" & ")))
        .collect();
    let frame_direction = frame.map_or(String::new(), |value| format!(", direction: {value}"));
    format!(
        "---
markdag:
{}    relations:
        join:
{lines}    groups:
        build: {{ label: 開発チーム, boundary: true{frame_direction} }}
---
# 新機能
## 実装 %build
- 一覧画面
- 登録画面
- 検索API
- 登録API
## 画面テスト
## APIテスト
",
        direction_line(4, whole)
    )
}

fn assert_shape(name: &str, run: &Run, index: usize, inner: Direction, outer: Direction) {
    let placed = &run.result.aggregates[index];
    assert_eq!(
        (placed.inner, placed.outer),
        (inner, outer),
        "{name}: 前提の枠の中と外の向き"
    );
    assert!(
        placed.frame.is_some(),
        "{name}: 前提: 集約点を枠の中に置く組"
    );
}

// 2 つの集約点が、兄弟の方向で同じ所にない
fn assert_points_apart(name: &str, a: [f64; 2], b: [f64; 2], inner: Direction) {
    let gap = (along_of(a, inner) - along_of(b, inner)).abs();
    assert!(
        gap >= POINT_GAP_MIN,
        "{name}: 2 つの集約点 {a:?} と {b:?} が兄弟の方向に離れている (間は {gap})"
    );
}

// 元の項目からの線は、自分の組の集約点を通って自分の行き先へ続く
fn assert_own_point(name: &str, run: &Run, sources: &[&str], target: &str, point: [f64; 2]) {
    for source in sources {
        let points = run
            .join(source, target)
            .points
            .as_ref()
            .unwrap_or_else(|| panic!("{name}: {source} → {target} は中継点を持つ"));
        assert_near(
            points[1],
            point,
            TOL,
            &format!("{name}: {source} の線は {target} へ続く集約点につながる"),
        );
    }
}

// 集約点は枠の中で、元の項目より先 (枠の中の向きの先)
fn assert_point_in_frame(
    name: &str,
    run: &Run,
    sources: &[&str],
    point: [f64; 2],
    inner: Direction,
) {
    let frame = run.outline("build");
    assert!(
        point[0] > frame.x
            && point[0] < right(&frame)
            && point[1] > frame.y
            && point[1] < bottom(&frame),
        "{name}: 集約点 {point:?} が開発チームの枠 {frame:?} の中"
    );
    for source in sources {
        let rect = run.rect(source);
        let ahead = match inner {
            Direction::Lr => point[0] > right(&rect),
            Direction::Tb => point[1] > bottom(&rect),
        };
        assert!(ahead, "{name}: 集約点 {point:?} が {source} より先");
    }
}

// 縦横の線分どうしが同じ線の上で重なる長さ (それ以外の組は 0)
fn shared_length(a: [[f64; 2]; 2], b: [[f64; 2]; 2]) -> f64 {
    for (fixed, free) in [(0, 1), (1, 0)] {
        let straight = |s: [[f64; 2]; 2]| (s[0][fixed] - s[1][fixed]).abs() <= TOL;
        if straight(a) && straight(b) && (a[0][fixed] - b[0][fixed]).abs() <= TOL {
            let low = a[0][free].min(a[1][free]).max(b[0][free].min(b[1][free]));
            let high = a[0][free].max(a[1][free]).min(b[0][free].max(b[1][free]));
            return (high - low).max(0.0);
        }
    }
    0.0
}

// 違う組の、集約点から行き先への 1 本どうしが同じ線の上に重ならない (交わるのはよい)
fn assert_routes_do_not_run_together(name: &str, run: &Run, first: usize, second: usize) {
    let segments = |index: usize| -> Vec<[[f64; 2]; 2]> {
        run.result.aggregates[index]
            .route
            .windows(2)
            .map(|pair| [pair[0], pair[1]])
            .collect()
    };
    for a in segments(first) {
        for b in segments(second) {
            let shared = shared_length(a, b);
            assert!(
                shared <= TOL,
                "{name}: 1 本どうしが {shared} の長さで重なる ({a:?} と {b:?})"
            );
        }
    }
}

fn midpoint(run: &Run, sources: &[&str], inner: Direction) -> f64 {
    let along: Vec<f64> = sources
        .iter()
        .map(|label| run.along(label, inner))
        .collect();
    let low = along.iter().copied().fold(f64::INFINITY, f64::min);
    let high = along.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    (low + high) / 2.0
}

fn assert_two_aggregates(shape: &Shape, first: [&str; 2], second: [&str; 2], at_midpoint: bool) {
    let (name, whole, frame, inner, outer) = *shape;
    let run = run(&two_aggregates(
        whole,
        frame,
        &[(&first, "画面テスト"), (&second, "APIテスト")],
    ));
    let (a, b) = (
        run.aggregate(first[0], "画面テスト"),
        run.aggregate(second[0], "APIテスト"),
    );
    assert_ne!(a, b, "{name}: 前提: 組は 2 つ");
    for (index, sources, target) in [(a, first, "画面テスト"), (b, second, "APIテスト")] {
        assert_shape(name, &run, index, inner, outer);
        assert_own_point(name, &run, &sources, target, run.point(index));
        assert_point_in_frame(name, &run, &sources, run.point(index), inner);
        if at_midpoint {
            let expected = midpoint(&run, &sources, inner);
            let actual = along_of(run.point(index), inner);
            assert!(
                (actual - expected).abs() <= TOL,
                "{name}: {target} へ続く集約点の兄弟の方向の位置 {actual} が、元の項目 {sources:?} の入る点の中点 {expected}"
            );
        }
    }
    assert_points_apart(name, run.point(a), run.point(b), inner);
    assert_routes_do_not_run_together(name, &run, a, b);
}

#[test]
fn review_fixes_direction_rb02_two_aggregates_without_direction_have_separate_points() {
    assert_two_aggregates(&SHAPES[0], FIRST, SECOND, true);
}

#[test]
fn review_fixes_direction_rb02_two_aggregates_in_an_lr_diagram_have_separate_points() {
    assert_two_aggregates(&SHAPES[1], FIRST, SECOND, true);
}

#[test]
fn review_fixes_direction_rb02_two_aggregates_in_a_tb_diagram_have_separate_points() {
    assert_two_aggregates(&SHAPES[2], FIRST, SECOND, true);
}

#[test]
fn review_fixes_direction_rb02_two_aggregates_of_an_lr_frame_in_a_tb_diagram_have_separate_routes()
{
    assert_two_aggregates(&SHAPES[3], FIRST, SECOND, true);
}

#[test]
fn review_fixes_direction_rb02_two_aggregates_of_a_tb_frame_in_an_lr_diagram_have_separate_routes()
{
    assert_two_aggregates(&SHAPES[4], FIRST, SECOND, true);
}

// 元の項目が互い違い (1 つ目と 4 つ目、2 つ目と 3 つ目) で中点が同じになる形。点は中点から動くので、中点は見ない
#[test]
fn review_fixes_direction_rb02_interleaved_sources_with_the_same_midpoint_have_separate_points() {
    for shape in &SHAPES[..3] {
        assert_two_aggregates(
            shape,
            ["一覧画面", "登録API"],
            ["登録画面", "検索API"],
            false,
        );
    }
}

#[test]
fn review_fixes_direction_rb02_interleaved_sources_of_a_frame_across_directions_have_separate_points()
 {
    for shape in &SHAPES[3..] {
        assert_two_aggregates(
            shape,
            ["一覧画面", "登録API"],
            ["登録画面", "検索API"],
            false,
        );
    }
}

// 行き先が同じでも、元の項目の集まりが違う組なら点を分ける (1 本どうしは行き先の手前で寄るので、重なりは見ない)
#[test]
fn review_fixes_direction_rb02_two_aggregates_into_the_same_target_have_separate_points() {
    for (name, whole, frame, inner, _) in &SHAPES[..3] {
        let run = run(&two_aggregates(
            *whole,
            *frame,
            &[(&FIRST, "画面テスト"), (&SECOND, "画面テスト")],
        ));
        let (a, b) = (
            run.aggregate(FIRST[0], "画面テスト"),
            run.aggregate(SECOND[0], "画面テスト"),
        );
        assert_ne!(a, b, "{name}: 前提: 組は 2 つ");
        assert_points_apart(name, run.point(a), run.point(b), *inner);
        assert_own_point(name, &run, &FIRST, "画面テスト", run.point(a));
        assert_own_point(name, &run, &SECOND, "画面テスト", run.point(b));
    }
}

// 守り: 組が 1 つの図は点が動かない。SINGLE_POINTS は直す前 (324d492 に未コミットの差分を足した作業ツリー、2026-12-23) の
// layout_document の値で、並びは SHAPES と同じ
const SINGLE_POINTS: [[f64; 2]; 5] = [
    [364.0, 4.5],
    [364.0, 4.5],
    [-42.5, 182.0],
    [61.5, 115.875],
    [210.5, 37.625],
];

#[test]
fn review_fixes_direction_rb02_guard_a_single_aggregate_keeps_its_point() {
    for ((name, whole, frame, inner, outer), expected) in SHAPES.iter().zip(SINGLE_POINTS) {
        let run = run(&two_aggregates(*whole, *frame, &[(&FIRST, "画面テスト")]));
        let index = run.aggregate(FIRST[0], "画面テスト");
        assert_shape(name, &run, index, *inner, *outer);
        assert_near(
            run.point(index),
            expected,
            1e-6,
            &format!("{name}: 組が 1 つの集約点"),
        );
    }
}

// ---- RA-04 行き先が枠の中の下の方の子にある集約の 1 本 ----

// レビュー A の再現 (20-target-inside、縦横を入れ替えた 21-target-inside-lr)
fn target_inside(whole: &str, frame: &str) -> String {
    format!(
        "---
markdag:
    direction: {whole}
    groups:
        design: {{ label: 設計チーム, boundary: true, direction: {frame} }}
        build: {{ label: 開発チーム, boundary: true, direction: {frame} }}
    relations:
        join:
            - 設計/* --> 実装/統合
---
# 計画
## 設計 %design
### 画面
### 帳票
## 実装 %build
### 表の処理をつくる
### 裏の処理をつくる
### 統合
"
    )
}

// onLayout に出る線の端 (PlacedEdge.target) も、集約しない線と同じ下線の右の端 (design.md 7.1)
#[test]
fn review_fixes_direction_ra04_target_below_its_siblings_is_entered_at_the_right_end_of_the_underline()
 {
    let run = run(&target_inside("TB", "LR"));
    let target = run.rect("統合");
    for label in ["表の処理をつくる", "裏の処理をつくる"] {
        assert!(
            bottom(&run.rect(label)) <= target.y + TOL,
            "前提: {label} は 統合 の上の兄弟"
        );
    }
    let index = run.aggregate("画面", "統合");
    let expected = [right(&target), run.underline_y("統合")];
    for source in ["画面", "帳票"] {
        assert_near(
            run.join(source, "統合").target,
            expected,
            UNDERLINE_TOL,
            &format!("{source} → 統合 の端は 統合 の下線の右の端"),
        );
    }
    assert_near(
        *run.result.aggregates[index]
            .route
            .last()
            .expect("route の最後"),
        expected,
        UNDERLINE_TOL,
        "route の最後は 統合 の下線の右の端",
    );
}

// 守り: 縦横を入れ替えた形は、兄弟の下を回っても端は下線の左の端のまま
#[test]
fn review_fixes_direction_ra04_guard_the_transposed_form_still_enters_at_the_left_end() {
    let run = run(&target_inside("LR", "TB"));
    let target = run.rect("統合");
    for source in ["画面", "帳票"] {
        assert_near(
            run.join(source, "統合").target,
            [target.x, run.underline_y("統合")],
            UNDERLINE_TOL,
            &format!("{source} → 統合 の端は 統合 の下線の左の端"),
        );
    }
}

// 集約点から行き先まで向きが変わらない形 (枠の外の通り道を通らない)
fn straight_inside(whole: &str, framed: bool, target: &str) -> String {
    let inside = if whole == "TB" { "LR" } else { "TB" };
    let (design, tag) = if framed {
        (
            format!(
                "        design: {{ label: 設計チーム, boundary: true, direction: {whole} }}\n"
            ),
            " %design",
        )
    } else {
        (String::new(), "")
    };
    format!(
        "---\nmarkdag:\n    direction: {whole}\n    groups:\n{design}        build: {{ label: 開発チーム, boundary: true, direction: {inside} }}\n    relations:\n        join:\n            - 設計/* --> 実装/{target}\n---\n# 計画\n## 設計{tag}\n### 画面\n### 帳票\n## 実装 %build\n### 表の処理をつくる\n### 裏の処理をつくる\n### 統合\n"
    )
}

// 向きが変わらない集約の 1 本も、行き先の上に兄弟がいれば下線の右の端へ、横に並ぶ兄弟が間にいれば下を渡って左の端へ入る。
// 描く側が下を渡る兄弟は、組の最初の線に 1 件だけ渡る
#[test]
fn review_fixes_direction_ra04_a_straight_trunk_also_goes_around_the_siblings() {
    for framed in [true, false] {
        let down = run(&straight_inside("TB", framed, "統合"));
        let target = down.rect("統合");
        let index = down.aggregate("画面", "統合");
        let expected = [right(&target), down.underline_y("統合")];
        let route = &down.result.aggregates[index].route;
        assert_near(
            *route.last().expect("route の最後"),
            expected,
            UNDERLINE_TOL,
            &format!("全体 TB、枠 {framed}: route の最後は下線の右の端"),
        );
        assert_near(
            down.join("画面", "統合").target,
            expected,
            UNDERLINE_TOL,
            &format!("全体 TB、枠 {framed}: 線の端は下線の右の端"),
        );
        assert!(down.result.under_siblings.is_empty());

        let across = run(&straight_inside("LR", framed, "統合"));
        let target = across.rect("統合");
        let index = across.aggregate("画面", "統合");
        assert_near(
            *across.result.aggregates[index]
                .route
                .last()
                .expect("route の最後"),
            [target.x, across.underline_y("統合")],
            UNDERLINE_TOL,
            &format!("全体 LR、枠 {framed}: route の最後は下線の左の端"),
        );
        let lowest = ["表の処理をつくる", "裏の処理をつくる"]
            .map(|label| bottom(&across.rect(label)))
            .into_iter()
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(
            across.result.aggregates[index]
                .route
                .iter()
                .any(|point| point[1] > lowest),
            "全体 LR、枠 {framed}: route が兄弟の下を渡る"
        );
        assert_eq!(across.result.under_siblings.len(), 1);
        assert_eq!(across.result.under_siblings[0].target.len(), 2);
    }
}

// 守り: 間に兄弟がいない行き先への 1 本は 2 点のまま
#[test]
fn review_fixes_direction_ra04_guard_a_straight_trunk_without_siblings_between_keeps_two_points() {
    for whole in ["TB", "LR"] {
        for framed in [true, false] {
            let run = run(&straight_inside(whole, framed, "表の処理をつくる"));
            let index = run.aggregate("画面", "表の処理をつくる");
            assert_eq!(
                run.result.aggregates[index].route.len(),
                2,
                "全体 {whole}、枠 {framed}"
            );
            assert!(run.result.under_siblings.is_empty());
        }
    }
}

// ---- RB-02 組が 4 つの枠 ----

const FOUR: [([&str; 2], &str); 4] = [
    (["一覧画面", "登録画面"], "画面テスト"),
    (["検索API", "登録API"], "APIテスト"),
    (["集計", "通知"], "運用テスト"),
    (["課金", "返金"], "決済テスト"),
];

fn four_aggregates(whole: Option<&str>, frame: Option<&str>) -> String {
    let joins: String = FOUR
        .iter()
        .map(|([a, b], target)| format!("            - {a} & {b} --> {target}\n"))
        .collect();
    let items: String = FOUR
        .iter()
        .map(|([a, b], _)| format!("- {a}\n- {b}\n"))
        .collect();
    let targets: String = FOUR
        .iter()
        .map(|(_, target)| format!("## {target}\n"))
        .collect();
    let frame_direction = frame.map_or(String::new(), |value| format!(", direction: {value}"));
    format!(
        "---\nmarkdag:\n{}    relations:\n        join:\n{joins}    groups:\n        build: {{ label: 開発チーム, boundary: true{frame_direction} }}\n---\n# 新機能\n## 実装 %build\n{items}{targets}",
        direction_line(4, whole)
    )
}

// 組が増えても点はどれも離れ、1 本どうしは重ならない。枠の中と外の向きが違う形では、枠の外の通り道が
// 枠の辺と、行き先の矢じり (先は行き先の手前 4、長さ 11) の間に収まる
#[test]
fn review_fixes_direction_rb02_four_aggregates_of_one_frame_stay_apart() {
    for shape in &SHAPES {
        let (name, whole, frame, inner, outer) = *shape;
        let run = run(&four_aggregates(whole, frame));
        let indexes: Vec<usize> = FOUR
            .iter()
            .map(|(sources, target)| run.aggregate(sources[0], target))
            .collect();
        for (at, &index) in indexes.iter().enumerate() {
            let (sources, target) = &FOUR[at];
            assert_shape(name, &run, index, inner, outer);
            assert_own_point(name, &run, sources, target, run.point(index));
            assert_point_in_frame(name, &run, sources, run.point(index), inner);
            for &other in &indexes[at + 1..] {
                assert_points_apart(name, run.point(index), run.point(other), inner);
                assert_routes_do_not_run_together(name, &run, index, other);
            }
            if inner == outer {
                continue;
            }
            let (outline, rect) = (run.outline("build"), run.rect(target));
            let gutter = run.result.aggregates[index].route[1];
            let (passage, side, arrow) = match outer {
                Direction::Tb => (gutter[1], bottom(&outline), rect.y - 4.0 - 11.0),
                Direction::Lr => (gutter[0], right(&outline), rect.x - 4.0 - 11.0),
            };
            assert!(
                passage > side && passage < arrow,
                "{name}: {target} への通り道 {passage} が枠の辺 {side} と矢じり {arrow} の間"
            );
        }
    }
}

// ---- RA-06 join の元の項目が多い図 ----

// 工程を stages 個、それぞれに枠と項目を items 個置き、隣の工程へ join する (レビュー A の AxB-join)
fn many_joins(stages: usize, items: usize, whole: Option<&str>) -> String {
    let groups: String = (0..stages)
        .map(|stage| format!("        g{stage}: {{ label: 組{stage}, boundary: true }}\n"))
        .collect();
    let joins: String = (1..stages)
        .map(|stage| format!("            - 工程{}/* --> 工程{stage}\n", stage - 1))
        .collect();
    let body: String = (0..stages)
        .map(|stage| {
            let list: String = (0..items)
                .map(|item| format!("- 項目{stage}の{item}\n"))
                .collect();
            format!("## 工程{stage} %g{stage}\n{list}")
        })
        .collect();
    format!(
        "---\nmarkdag:\n{}    groups:\n{groups}    relations:\n        join:\n{joins}---\n# 計画\n{body}",
        direction_line(4, whole)
    )
}

// 守り: 20 工程 x 15 項目の配置の値。直す前 (上の SINGLE_POINTS と同じ作業ツリー) の layout_document の値を少数だけ写した
struct ManyJoins {
    whole: Option<&'static str>,
    // 見出し 工程10、最後の項目 項目19の14 の左上の点と、工程10 へ入る集約点、枠 g10、図の外接
    heading: [f64; 2],
    last_item: [f64; 2],
    point: [f64; 2],
    frame: [f64; 4],
    bounds: [f64; 4],
}

const MANY_JOINS: [ManyJoins; 2] = [
    ManyJoins {
        whole: None,
        heading: [3576.0, -10.0],
        last_item: [6960.0, 174.625],
        point: [3468.0, 10.875],
        frame: [3568.0, -202.625, 280.0, 405.25],
        bounds: [0.0, -194.625, 7048.0, 389.25],
    },
    ManyJoins {
        whole: Some("TB"),
        heading: [-32.0, 1902.0],
        last_item: [567.0, 3600.0],
        point: [0.0, 1820.0],
        frame: [-663.0, 1894.0, 1326.0, 128.0],
        bounds: [-655.0, 0.0, 1310.0, 3620.0],
    },
];

#[test]
fn review_fixes_direction_ra06_guard_many_join_sources_keep_their_layout() {
    for expected in &MANY_JOINS {
        let name = expected.whole.unwrap_or("向きなし");
        let run = run(&many_joins(20, 15, expected.whole));
        assert_eq!(run.result.rects.len(), 321, "{name}: ノードの数");
        assert_eq!(run.result.aggregates.len(), 19, "{name}: 集約の数");
        let (heading, item) = (run.rect("工程10"), run.rect("項目19の14"));
        let point = run.point(run.aggregate("項目9の0", "工程10"));
        let frame = run.outline("g10");
        let bounds = run.result.bounds;
        assert_near(
            [heading.x, heading.y],
            expected.heading,
            1e-6,
            &format!("{name}: 工程10"),
        );
        assert_near(
            [item.x, item.y],
            expected.last_item,
            1e-6,
            &format!("{name}: 項目19の14"),
        );
        assert_near(
            point,
            expected.point,
            1e-6,
            &format!("{name}: 工程10 へ入る集約点"),
        );
        for (rect, values, what) in [
            (frame, expected.frame, "枠 g10"),
            (bounds, expected.bounds, "図の外接"),
        ] {
            assert_near(
                [rect.x, rect.y],
                [values[0], values[1]],
                1e-6,
                &format!("{name}: {what} の左上"),
            );
            assert_near(
                [rect.width, rect.height],
                [values[2], values[3]],
                1e-6,
                &format!("{name}: {what} の大きさ"),
            );
        }
    }
}

// ---- RB-06 一部のまとまりでだけ効かない direction の文 ----

// レビュー B の再現 (loose-split)。後半 は 実装・検証 のまとまりが箱にできず、離れた 運用 では効いている
const LOOSE_SPLIT: &str = "---
markdag:
    direction: TB
    relations:
        chain: [ \"設計 --> 実装 --> 検証\" ]
    groups:
        f: { label: 前半, boundary: true, direction: LR }
        b: { label: 後半, boundary: true, direction: LR }
---
# R
## 設計 %f
- 画面
- API
## 実装 %f %b
- 一覧
- 登録
## 検証 %b
- 結合
- 受入
## 運用 %b
- 監視
- 保守
";

// 内側に隠れるまとまり (設計。工程 と 担当 が同じメンバー) と、効いているまとまり (運用) を持つグループ
const HIDDEN_SPLIT: &str = "---
markdag:
    direction: TB
    groups:
        phase: { label: 工程, boundary: true, direction: LR }
        owner: { label: 担当, boundary: true, direction: TB }
---
# R
## 設計 %phase %owner
- 画面
- API
## 実装
## 運用 %phase
- 監視
- 保守
";

// direction-unused がグループ group の direction のキーに 1 件だけ出ている文 (message と hint をつないだもの)
fn unused_text(source: &str, group: &str) -> String {
    let doc = doc(source);
    let items = doc.unused();
    assert_eq!(items.len(), 1, "direction-unused は 1 件: {items:?}");
    let item = items[0];
    assert_eq!(item.severity, Severity::Warning);
    let at = item.at.as_ref().expect("位置がある");
    let line = source
        .lines()
        .nth(at.line as usize - 1)
        .expect("位置の行がある");
    assert!(
        line.trim_start().starts_with(&format!("{group}:")),
        "位置は {group} の定義の行: {line}"
    );
    format!("{} {}", item.message, item.hint.as_deref().unwrap_or(""))
}

fn assert_partial_text(text: &str) {
    assert!(
        text.contains("一部のまとまり"),
        "一部のまとまりの話だと分かる: {text}"
    );
    assert!(
        !text.contains("行を消します"),
        "行を消す案内を付けない (消すと効いているまとまりが変わる): {text}"
    );
}

#[test]
fn review_fixes_direction_rb06_loose_part_of_an_effective_group_says_it_is_partial() {
    let run = run(LOOSE_SPLIT);
    assert_eq!(
        run.direction("運用"),
        Some(Direction::Lr),
        "前提: 運用 では b の向きが効いている"
    );
    assert_eq!(
        run.direction("検証"),
        Some(Direction::Tb),
        "前提: 検証 では b の向きが効かない"
    );
    assert_partial_text(&unused_text(LOOSE_SPLIT, "b"));
}

#[test]
fn review_fixes_direction_rb06_hidden_part_of_an_effective_group_says_it_is_partial() {
    let run = run(HIDDEN_SPLIT);
    assert_eq!(
        run.direction("運用"),
        Some(Direction::Lr),
        "前提: 運用 では phase の向きが効いている"
    );
    assert_eq!(
        run.direction("設計"),
        Some(Direction::Tb),
        "前提: 設計 では内側の owner の向きで並ぶ"
    );
    assert_partial_text(&unused_text(HIDDEN_SPLIT, "phase"));
}

// 守り: 効いているまとまりがなければ (運用 の %b と %phase を外した形) 今の文のまま
#[test]
fn review_fixes_direction_rb06_guard_a_group_without_any_effective_part_keeps_the_text() {
    for (source, group) in [
        (LOOSE_SPLIT.replace("## 運用 %b", "## 運用"), "b"),
        (HIDDEN_SPLIT.replace("## 運用 %phase", "## 運用"), "phase"),
    ] {
        let text = unused_text(&source, group);
        assert!(!text.contains("一部のまとまり"), "{group}: {text}");
        assert!(
            text.contains("direction は使われません") && text.contains("行を消します"),
            "{group}: 使われないことと、行を消す案内がある: {text}"
        );
    }
}

// ---- RB-08 メンバーのないグループの direction ----

// レビュー B の再現 (emptytb-20)。qa は足すグループの定義の行 (なければ空)
fn empty_group(qa: &str) -> String {
    format!(
        "---
markdag:
    relations:
        depends:
            - N8の長い名前の項目です --> N3
    groups:
{qa}        g0: {{ label: G0, boundary: true }}
---

# R
## N1
- N2
    - N3 %g0
    - N12 %g0
        - N13
        - N14
        - N15
- N4
    - N5
        - N6
        - N7
- N8の長い名前の項目です %g0
    - N9の長い名前の項目です
        - N10
        - N11
"
    )
}

#[test]
fn review_fixes_direction_rb08_direction_of_a_group_without_members_does_not_change_the_layout() {
    let without = run(&empty_group(""));
    for (name, line) in [
        (
            "枠のないグループ",
            "        qa: { label: 品質保証, direction: TB }\n",
        ),
        (
            "枠のあるグループ",
            "        qa: { label: 品質保証, boundary: true, direction: TB }\n",
        ),
    ] {
        let with = run(&empty_group(line));
        for (id, rect) in &without.result.rects {
            assert_eq!(
                with.result.rects.get(id),
                Some(rect),
                "{name}: ノード「{}」の矩形",
                without.doc.labels[id]
            );
        }
        assert!(
            with.result == without.result,
            "{name}: 矩形のほかの配置の結果も同じ"
        );
    }
}

// 守り: 閉じた枝の中に隠れているだけのメンバーは数える。枝を閉じても向きつきの経路のまま
#[test]
fn review_fixes_direction_rb08_guard_a_member_hidden_in_a_folded_branch_still_counts() {
    let source = empty_group("        qa: { label: 品質保証, direction: TB }\n")
        .replace("        - N13\n", "        - N13 %qa\n");
    let opened = doc(&source).layout();
    assert_eq!(
        opened.direction("N13"),
        Some(Direction::Tb),
        "前提: 開いた図では N13 が qa の向き"
    );
    let folded = doc(&source).fold(&["N12"]).layout();
    assert!(
        !folded.result.rects.contains_key(&folded.doc.id("N13")),
        "前提: 閉じた枝の中の N13 は見えない"
    );
    assert!(
        !folded.result.node_directions.is_empty(),
        "閉じても向きつきの経路のまま (開け閉めで経路が替わらない)"
    );
}

// 守り: 図が変わらなくても、向きを書く操作 (GUI の「向き」) は断らない
#[test]
fn review_fixes_direction_rb08_guard_setting_the_direction_of_a_group_without_members_is_not_refused()
 {
    let source = empty_group("        qa:\n            label: 品質保証\n");
    let op: EditOp = serde_json::from_value(serde_json::json!({
        "kind": "setGroupDirection", "group": "qa", "direction": "TB"
    }))
    .expect("EditOp の JSON");
    let result = serde_json::to_value(edit_source(&source, &op)).expect("結果は JSON にできる");
    assert_eq!(result["status"], "edited", "{result}");
    assert_eq!(
        result["splices"][0]["lines"],
        serde_json::json!(["            direction: TB"]),
        "{result}"
    );
}
