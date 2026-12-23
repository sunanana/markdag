// 左から右の図で、枠をまたぐ線が下を回る、間の別の枠 (上から下の範囲) の見出しの選び方
// (2026-12-24、最後の関門 2/9 の b。design.md 7.1 の「別の枠の見出しの下を回る線」)。
// 前は API → 公開 が、間の 検証 の下線と開閉の丸に重なって走っていた。
// 配置が決めるのは、下を通る見出しの列 (row) と、横に渡る範囲の左の端と右の端のノード (across)。線の端は変えない。決まり:
//   相手は、両端の間に収まる、線の端を含まない上から下の範囲のノード。左から右の範囲のノードは相手にしない
//   線のふだんの形が、見出しの文字、下線 (下の辺から 4 まで)、開閉の丸のどれかにかかれば、その見出しの列の下を通る
//   線の始点がかかった見出しの中央より上で、同じ範囲に上の列があれば、上の列の下を通る
//   across は、その範囲のノード全部の左の端と右の端
//   通り道は始点から終点への順。同じ枠の兄弟の下を回る線 (source / target) には、それに足す
// 描いた線の形は e2e/other-frame-heading.spec.ts。
// 期待は見出しの名前で書き、座標は断定しない。関数名は other_frame_heading_ で始める。
use indexmap::IndexMap;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Severity,
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

// ---- 入力の Markdown ----

#[derive(Clone, Copy)]
enum Team {
    Design,
    Build,
    Qa,
}

impl Team {
    fn name(self) -> &'static str {
        match self {
            Team::Design => "design",
            Team::Build => "build",
            Team::Qa => "qa",
        }
    }

    fn body(self) -> &'static str {
        match self {
            Team::Design => "## 設計 %design\n### 画面\n### API\n\n",
            Team::Build => "## 実装 %build\n### フロント\n\n",
            Team::Qa => "## 検証 %qa\n### 結合テスト\n\n",
        }
    }
}

// 枠と、枠に書く direction (None は書かない)
type Frame = (Team, Option<&'static str>);

const THREE: [Frame; 3] = [
    (Team::Design, Some("TB")),
    (Team::Build, Some("TB")),
    (Team::Qa, Some("TB")),
];
const TWO: [Frame; 2] = [(Team::Design, Some("TB")), (Team::Qa, Some("TB"))];

const BRANCHED: [&str; 2] = ["設計 --> 実装", "設計 --> 検証 --> 公開"];
const STRAIGHT: [&str; 1] = ["設計 --> 検証 --> 公開"];

struct Shape<'a> {
    direction: Option<&'a str>,
    chain: &'a [&'a str],
    // relations の種類 (depends か join) と 1 行
    relation: (&'a str, &'a str),
    frames: &'a [Frame],
    // 枠のない見出し (枠の見出しより前と後)
    before: &'a [&'a str],
    after: &'a [&'a str],
}

impl Default for Shape<'_> {
    fn default() -> Self {
        Shape {
            direction: Some("LR"),
            chain: &BRANCHED,
            relation: ("depends", "API --> 公開"),
            frames: &THREE,
            before: &[],
            after: &["公開"],
        }
    }
}

impl Shape<'_> {
    fn source(&self) -> String {
        let mut text = String::from("---\nmarkdag:\n");
        if let Some(direction) = self.direction {
            text += &format!("    direction: {direction}\n");
        }
        text += "    relations:\n        chain:\n";
        for line in self.chain {
            text += &format!("            - {line}\n");
        }
        let (kind, line) = self.relation;
        text += &format!("        {kind}:\n            - {line}\n    groups:\n");
        for (team, direction) in self.frames {
            text += &format!("        {}:\n            boundary: true\n", team.name());
            if let Some(direction) = direction {
                text += &format!("            direction: {direction}\n");
            }
        }
        text += "---\n\n# 新機能\n\n";
        for label in self.before {
            text += &format!("## {label}\n\n");
        }
        for (team, _) in self.frames {
            text += team.body();
        }
        for label in self.after {
            text += &format!("## {label}\n\n");
        }
        text
    }

    fn run(&self) -> Run {
        run(&self.source(), &[])
    }

    fn run_closed(&self, closed: &[&str]) -> Run {
        run(&self.source(), closed)
    }
}

// ---- 配置 ----

struct Run {
    labels: IndexMap<u32, String>,
    result: LayoutDocumentResult,
}

// ノードの幅は画面で測った値に近い疑似の値にする (英字 9、ほかの文字 16、枠の中の縦の棒 8)。
// 丸や下線にかかるかは幅で変わり、審判の harness の値 (1 文字 8) では 要件 → 公開 が 設計 の丸から外れる
fn pseudo_width(label: &str, grouped: bool) -> f64 {
    let text: f64 = label
        .chars()
        .map(|letter| if letter.is_ascii() { 9.0 } else { 16.0 })
        .sum();
    text + if grouped { 8.0 } else { 0.0 }
}

fn run(source: &str, closed: &[&str]) -> Run {
    let parsed = parse_document(source);
    let model = build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    );
    let problems: Vec<String> = model
        .diagnostics
        .iter()
        .filter(|item| matches!(item.severity, Severity::Error | Severity::Warning))
        .map(|item| format!("{} {}", item.code, item.message))
        .collect();
    assert!(
        problems.is_empty(),
        "文書に error か warning がある: {problems:?}"
    );
    let grouped = |id: u32| {
        model
            .groups_of
            .get(&id)
            .is_some_and(|names| !names.is_empty())
    };
    let nodes = parsed
        .nodes
        .iter()
        .map(|node| LayoutInputNode {
            id: node.id,
            label: node.ref_text.clone(),
            width: pseudo_width(&node.ref_text, grouped(node.id)),
            height: 20.0,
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
    let labels: IndexMap<u32, String> = parsed
        .nodes
        .iter()
        .map(|node| (node.id, node.ref_text.clone()))
        .collect();
    let input = LayoutInput {
        name: "other-frame-heading".to_string(),
        nodes,
        tree_edges,
        relations: model.relations.clone(),
        suppress_root_line: model.suppress_root_line.clone(),
        folded: closed.iter().map(|label| id_of(&labels, label)).collect(),
    };
    let result = place(&input, &model.groups, &model.groups_of, model.direction);
    Run { labels, result }
}

fn place(
    input: &LayoutInput,
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
) -> LayoutDocumentResult {
    let options = LayoutOptions {
        direction,
        ..LAYOUT_DEFAULTS
    };
    layout_document(input, groups, groups_of, Some(options), None)
        .expect("layout_document で配置できる")
}

fn id_of(labels: &IndexMap<u32, String>, label: &str) -> u32 {
    let found: Vec<u32> = labels
        .iter()
        .filter(|(_, text)| text.as_str() == label)
        .map(|(id, _)| *id)
        .collect();
    assert_eq!(found.len(), 1, "「{label}」のノードがちょうど 1 つ");
    found[0]
}

// 線が下を回るもの。名前で比べる
#[derive(Debug, Default, PartialEq)]
struct Under {
    source: Vec<String>,
    target: Vec<String>,
    // 下を通る列と、横に渡る範囲の左の端と右の端
    headings: Vec<(Vec<String>, Vec<String>)>,
}

fn strings(labels: &[&str]) -> Vec<String> {
    labels.iter().map(|label| label.to_string()).collect()
}

fn headings(expected: &[(&[&str], [&str; 2])]) -> Vec<(Vec<String>, Vec<String>)> {
    expected
        .iter()
        .map(|(row, across)| (strings(row), strings(across)))
        .collect()
}

impl Run {
    fn id(&self, label: &str) -> u32 {
        id_of(&self.labels, label)
    }

    fn names(&self, ids: &[u32]) -> Vec<String> {
        ids.iter().map(|id| self.labels[id].clone()).collect()
    }

    // 何かの下を回る線の全部。集約の 1 本は始点を「集約点」と呼ぶ
    fn unders(&self) -> Vec<(String, Under)> {
        self.result
            .under_siblings
            .iter()
            .map(|under| {
                let placed = &self.result.edges[under.edge];
                let source = match placed.aggregate {
                    Some(_) => "集約点",
                    None => self.labels[&placed.edge.source].as_str(),
                };
                let name = format!("{source} → {}", self.labels[&placed.edge.target]);
                let found = Under {
                    source: self.names(&under.source),
                    target: self.names(&under.target),
                    headings: under
                        .headings
                        .iter()
                        .map(|heading| (self.names(&heading.row), self.names(&heading.across)))
                        .collect(),
                };
                (name, found)
            })
            .collect()
    }

    // 下を回る線は name の 1 本だけで、同じ枠の兄弟の下は回らず、headings の下を回る
    fn assert_only_under_headings(&self, name: &str, expected: &[(&[&str], [&str; 2])]) {
        let under = Under {
            headings: headings(expected),
            ..Under::default()
        };
        assert_eq!(self.unders(), vec![(name.to_string(), under)]);
    }

    fn assert_nothing_under(&self, what: &str) {
        let found = self.unders();
        assert!(found.is_empty(), "{what}: {found:?}");
    }
}

// ---- かかる形 ----

#[test]
fn other_frame_heading_gate_shape_goes_under_the_heading() {
    // 関門で見せた文書 (records/picked-final-gate/pictures/q2.md) と同じ形。chain の線は 1 件も出ない
    Shape::default()
        .run()
        .assert_only_under_headings("API → 公開", &[(&["検証"], ["結合テスト", "結合テスト"])]);
}

#[test]
fn other_frame_heading_is_added_to_the_siblings_of_the_same_frame() {
    let run = Shape {
        relation: ("depends", "画面 --> 公開"),
        ..Shape::default()
    }
    .run();
    let under = Under {
        source: strings(&["API"]),
        target: Vec::new(),
        headings: headings(&[(&["検証"], ["結合テスト", "結合テスト"])]),
    };
    assert_eq!(run.unders(), vec![("画面 → 公開".to_string(), under)]);
}

#[test]
fn other_frame_heading_below_its_middle_goes_under_the_lower_row() {
    // 1 列に並ぶ図。始点の API は 結合テスト と同じ高さで、下線は 結合テスト の中央より下
    Shape {
        chain: &STRAIGHT,
        frames: &TWO,
        ..Shape::default()
    }
    .run()
    .assert_only_under_headings(
        "API → 公開",
        &[(&["結合テスト"], ["結合テスト", "結合テスト"])],
    );
}

#[test]
fn other_frame_heading_lists_two_frames_from_source_to_target() {
    Shape {
        chain: &["要件 --> 設計 --> 実装", "設計 --> 検証 --> 公開"],
        relation: ("depends", "要件 --> 公開"),
        before: &["要件"],
        ..Shape::default()
    }
    .run()
    .assert_only_under_headings(
        "要件 → 公開",
        &[
            (&["設計"], ["画面", "API"]),
            (&["検証"], ["結合テスト", "結合テスト"]),
        ],
    );
}

// 枠の中に枠があり、内側の枠の見出しが、余白とラベルのぶんだけ列より下がる図
const INNER_FRAME: &str = "---
markdag:
    direction: LR
    relations:
        chain:
            - 要件 --> 調査 --> 設計 --> 公開
        depends:
            - LINE
    groups:
        design: { label: 設計チーム, boundary: true, direction: TB }
        inner: { label: 内側, boundary: true, direction: TB }
---
# 新機能
## 要件
## 調査
## 設計 %design
### 画面
### 帳票
### API %inner
## 公開
## 運用
### 手順1
";

#[test]
fn other_frame_heading_row_includes_the_heading_of_an_inner_frame() {
    // 上の辺の高い 画面と帳票の設計書 の下の辺から、API の上の辺までには線を通せないので、2 つを 1 つの列として下を回る
    let source = INNER_FRAME
        .replace("### 画面\n### 帳票\n", "### 画面と帳票の設計書\n")
        .replace("LINE", "運用/手順1 --> 公開");
    run(&source, &[]).assert_only_under_headings(
        "手順1 → 公開",
        &[(
            &["画面と帳票の設計書", "API"],
            ["画面と帳票の設計書", "API"],
        )],
    );
}

#[test]
fn other_frame_heading_siblings_include_the_heading_of_an_inner_frame() {
    let run = run(&INNER_FRAME.replace("LINE", "設計/画面 --> 公開"), &[]);
    let under = Under {
        source: strings(&["帳票", "API"]),
        target: Vec::new(),
        headings: Vec::new(),
    };
    assert_eq!(run.unders(), vec![("画面 → 公開".to_string(), under)]);
}

#[test]
fn other_frame_heading_siblings_leave_out_an_inner_frame_the_line_misses() {
    // 高い所から下りてくる線は、余白とラベルのぶん下がった内側の枠の上を通って 末尾 へ入る。枠の下まで回さない
    let run = run(
        "---
markdag:
    direction: LR
    relations:
        depends:
            - 要件 --> 設計/末尾
    groups:
        design: { label: 設計チーム, boundary: true, direction: TB }
        inner: { label: 内側, boundary: true, direction: LR }
---
# 新機能
## 要件
## 調査
### 面談
### 計測
### 集計
## 設計 %design
### 画面 %inner
#### 一覧
#### 登録
#### 詳細
### 末尾
",
        &[],
    );
    run.assert_nothing_under("内側の枠に当たらない 要件 → 末尾");
}

#[test]
fn other_frame_heading_applies_to_a_line_going_back() {
    Shape {
        relation: ("depends", "公開 --> API"),
        ..Shape::default()
    }
    .run()
    .assert_only_under_headings("公開 → API", &[(&["検証"], ["結合テスト", "結合テスト"])]);
}

#[test]
fn other_frame_heading_above_its_middle_goes_under_the_upper_row_for_a_trunk_outside_the_frame() {
    // 枠の外の通り道から 公開 の下線の高さへ出て、フロント の中央より上を横切るので、上の列の 実装 の下を通る
    Shape {
        relation: ("join", "設計/* --> 公開"),
        ..Shape::default()
    }
    .run()
    .assert_only_under_headings("集約点 → 公開", &[(&["実装"], ["フロント", "フロント"])]);
}

#[test]
fn other_frame_heading_applies_to_a_trunk_straight_from_the_aggregate_point() {
    // 設計チームの枠の中も左から右なので、集約点から 公開 へまっすぐ向かい、検証 の丸を通る
    Shape {
        chain: &STRAIGHT,
        relation: ("join", "設計/* --> 公開"),
        frames: &[(Team::Design, None), (Team::Qa, Some("TB"))],
        ..Shape::default()
    }
    .run()
    .assert_only_under_headings(
        "集約点 → 公開",
        &[(&["検証"], ["結合テスト", "結合テスト"])],
    );
}

#[test]
fn other_frame_heading_of_a_closed_branch_spans_only_the_heading() {
    // 検証 の枝を閉じると 結合テスト が消え、横に渡る範囲は 検証 だけになる
    Shape::default()
        .run_closed(&["検証"])
        .assert_only_under_headings("API → 公開", &[(&["検証"], ["検証", "検証"])]);
}

// ---- 守り: かからない図では 1 件も出ない ----

#[test]
fn other_frame_heading_is_empty_when_the_closed_branch_leaves_the_line_clear() {
    Shape {
        chain: &STRAIGHT,
        frames: &TWO,
        ..Shape::default()
    }
    .run_closed(&["検証"])
    .assert_nothing_under("検証 を閉じると、API → 公開 は 検証 の下を離れて通る");
}

#[test]
fn other_frame_heading_is_empty_when_the_line_misses_the_frame_between() {
    // 調査 は左から右の範囲 (図全体) にいるので、線がその文字を通っても相手にしない
    for line in ["API --> 公開", "公開 --> API"] {
        Shape {
            chain: &["設計 --> 検証", "設計 --> 調査 --> 公開"],
            relation: ("depends", line),
            frames: &TWO,
            after: &["調査", "公開"],
            ..Shape::default()
        }
        .run()
        .assert_nothing_under(line);
    }
}

#[test]
fn other_frame_heading_is_empty_when_the_trunk_misses_the_frames_between() {
    let outside = Shape {
        chain: &STRAIGHT,
        relation: ("join", "設計/* --> 公開"),
        frames: &TWO,
        ..Shape::default()
    };
    outside
        .run()
        .assert_nothing_under("枠の外の通り道を通る 1 本");
    let straight = Shape {
        relation: ("join", "設計/* --> 公開"),
        frames: &[
            (Team::Design, None),
            (Team::Build, Some("TB")),
            (Team::Qa, Some("TB")),
        ],
        ..Shape::default()
    };
    straight
        .run()
        .assert_nothing_under("集約点からまっすぐ向かう 1 本");
}

#[test]
fn other_frame_heading_ignores_frames_going_left_to_right() {
    let frames: [(&str, [Frame; 3]); 3] = [
        (
            "間の枠だけが左から右",
            [
                (Team::Design, Some("TB")),
                (Team::Build, Some("TB")),
                (Team::Qa, Some("LR")),
            ],
        ),
        (
            "枠がどれも左から右",
            [
                (Team::Design, Some("LR")),
                (Team::Build, Some("LR")),
                (Team::Qa, Some("LR")),
            ],
        ),
        (
            "枠に direction を書かない",
            [(Team::Design, None), (Team::Build, None), (Team::Qa, None)],
        ),
    ];
    for (what, frames) in frames {
        Shape {
            frames: &frames,
            ..Shape::default()
        }
        .run()
        .assert_nothing_under(what);
    }
}

#[test]
fn other_frame_heading_is_empty_without_any_direction() {
    Shape {
        direction: None,
        frames: &[(Team::Design, None), (Team::Build, None), (Team::Qa, None)],
        ..Shape::default()
    }
    .run()
    .assert_nothing_under("direction をどこにも書かない図");
}

// ---- 描く側へ渡す JSON ----

fn read_as<T: DeserializeOwned>(_: &T, value: Value) -> T {
    serde_json::from_value(value).expect("書いた JSON を読み戻せる")
}

#[test]
fn other_frame_heading_is_written_to_json_as_row_and_across() {
    let run = Shape::default().run();
    let written = serde_json::to_value(&run.result.under_siblings).expect("JSON に書ける");
    let (heading, wide) = (run.id("検証"), run.id("結合テスト"));
    assert_eq!(
        written[0]["headings"],
        json!([{ "row": [heading], "across": [wide, wide] }])
    );
    assert_eq!(
        read_as(&run.result.under_siblings, written),
        run.result.under_siblings
    );
}

#[test]
fn other_frame_heading_is_omitted_from_json_when_empty() {
    // 画面 → 検証 は同じ枠の兄弟 API の下だけを回り、間に別の枠の見出しがない
    let run = Shape {
        relation: ("depends", "画面 --> 検証"),
        ..Shape::default()
    }
    .run();
    let under = Under {
        source: strings(&["API"]),
        ..Under::default()
    };
    assert_eq!(run.unders(), vec![("画面 → 検証".to_string(), under)]);
    let written = serde_json::to_value(&run.result.under_siblings).expect("JSON に書ける");
    let keys: Vec<&String> = written[0]
        .as_object()
        .expect("1 件はオブジェクト")
        .keys()
        .collect();
    assert_eq!(keys, ["edge", "source", "target"]);
    assert_eq!(
        read_as(&run.result.under_siblings, written),
        run.result.under_siblings
    );
}
