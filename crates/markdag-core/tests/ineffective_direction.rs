// 書いた direction が効かない形に warning を出す (作った図を見る 8/18、10/18、11/18 の決定。関門の直す 5。design.md 4.8)。
// 決まり:
//   判定はモデルの段 (折りたたみの前) で、配置の構造 (枠、箱と loose、範囲の木) から行う。配置は変えない。
//   コードは直す 4 と同じ direction-unused。理由ごとに文を分け、位置は効かない direction のキー。キー 1 つに 1 件。
//   - 外側に隠れる枠: 同じメンバーの内側の範囲が自分に書いた向きで並ぶ。外側の枠の direction に出す (値が同じでも出す)
//   - ルートを含む枠: ルートのいる範囲が図全体でなく、その向きが図全体の direction と違う。markdag.direction に出す
//     (枠が図全体と同じ向きなら出さない)
//   - 箱にできない枠 (loose。ほかのグループとメンバーの一部だけが重なる。chain のまとまりで起きる D-004 も):
//     その枠の direction に出す (値が外と同じでも出す。枠のないグループも)。根が 2 つ以上でも同じ文で 1 件
//     (親を含まない枠の「親を含まない」の文は関門 9/13 の答え b で無くした)
//   - 出さない: 向きの違う入れ子 (u5-nested)、内側が direction を書かない同じメンバーの枠、外と同じ向きの見えない枠、
//     direction のキーがない文書
// 入力の Markdown は計画の確認用の見本 (tools/samples/build/ の u5-same-members、u5-root-frame、u5-nested、u16-loose、
// d004-chain-loose) を写したものと、その変形。ノードの大きさは審判の harness と同じ疑似の値 (文字数 x 8 + 16、高さ 20 + 改行 x 14)。
// 本当に使われていないことは、知らせた行を消した文書と、配置の結果が同じかで見る。
// 関数名は `cargo test -p markdag-core --test ineffective_direction` で走り、ineffective_direction_ で始める。
use indexmap::IndexMap;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Diagnostic, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect, Severity,
    SourcePosition,
};

const CODE: &str = "direction-unused";

// ---- 文と hint (design.md 4.8 の 3) ----

fn hidden_message(group: &str, inner: &str) -> String {
    format!(
        "グループ「{group}」はグループ「{inner}」と同じメンバーを囲み、内側の「{inner}」の向きで並ぶので、direction は使われません"
    )
}

fn hidden_hint(inner: &str) -> String {
    format!(
        "並びの向きは「{inner}」の direction で決まります。使わないなら direction の行を消します"
    )
}

fn root_message(group: &str, direction: &str) -> String {
    format!(
        "図全体の direction は使われません。グループ「{group}」がルートを含んですべてのノードを囲み、その向き ({direction}) で並びます"
    )
}

fn root_hint(group: &str) -> String {
    format!(
        "図全体の向きで並べるには、グループ「{group}」の direction を消すか、図全体と同じ向きにします"
    )
}

fn loose_message(group: &str) -> String {
    format!(
        "グループ「{group}」はほかのグループとメンバーの一部だけが重なるので、1 つのかたまりに並べられず、direction は使われません。メンバーは外の向きで並びます"
    )
}

const LOOSE_HINT: &str = "重なるグループとメンバーを入れ子か別々にすると、この向きで並びます。chain でつないだ見出しは 1 つのまとまりになり、重なりが広がることがあります。使わないなら direction の行を消します";

// ---- 見本の写し ----

const SAME_MEMBERS: &str = r##"---
title: 同じメンバーの 2 つの枠で向きが違う
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
    groups:
        phase:
            label: 工程
            color: "#3B7DD8"
            boundary: true
            direction: LR
        owner:
            label: 担当
            color: "#E0A100"
            boundary: true
            direction: TB
---

# 新機能

## 設計 %phase %owner
### 画面設計
### API設計

## 実装
"##;

const ROOT_FRAME: &str = r##"---
title: ルートを含む枠に向きを書く
markdag:
    direction: TB
    groups:
        all:
            label: 全体
            color: "#3B7DD8"
            boundary: true
            direction: LR
---

# 新機能 %all

## 設計
### 画面設計
### API設計

## 実装
### 一覧画面
"##;

const NESTED: &str = r##"---
title: 向きの違う入れ子の枠
markdag:
    direction: LR
    groups:
        dev:
            label: 開発チーム
            color: "#8A5FC2"
            boundary: true
            direction: TB
        front:
            label: 画面
            color: "#3B7DD8"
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
"##;

const U16_LOOSE: &str = r##"---
title: 箱にできない枠に向きを書く
markdag:
    direction: TB
    groups:
        a:
            label: 前半
            color: "#3B7DD8"
            boundary: true
            members:
                - X/**
                - Y/**
        b:
            label: 後半
            color: "#8A5FC2"
            boundary: true
            direction: LR
            members:
                - Y/**
                - Z/**
---

# 箱にできない枠

## X
### x1
### x2
## Y
### y1
### y2
## Z
### z1
### z2
"##;

const D004: &str = r##"---
title: chain のまとまりで一部共有になる枠
markdag:
    direction: TB
    relations:
        chain:
            - 設計 --> 実装 --> 検証
    groups:
        front:
            label: 前半
            color: "#3B7DD8"
            boundary: true
            direction: LR
        back:
            label: 後半
            color: "#8A5FC2"
            boundary: true
            direction: LR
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
"##;

// ---- 変形 ----

fn replaced(source: &str, from: &str, to: &str) -> String {
    assert!(source.contains(from), "置き換える文字列がある: {from:?}");
    source.replacen(from, to, 1)
}

// u5-same-members の owner の boundary と direction の 2 行を差し替える
fn same_members_owner(owner: &str) -> String {
    replaced(
        SAME_MEMBERS,
        "            boundary: true\n            direction: TB\n---",
        &format!("{owner}---"),
    )
}

fn same_members_equal() -> String {
    replaced(
        SAME_MEMBERS,
        "            direction: LR\n",
        "            direction: TB\n",
    )
}

fn root_frame_direction(direction: &str) -> String {
    replaced(
        ROOT_FRAME,
        "            direction: LR\n",
        &format!("            direction: {direction}\n"),
    )
}

fn root_frame_without_group_direction() -> String {
    replaced(ROOT_FRAME, "            direction: LR\n", "")
}

fn root_frame_lr_diagram_tb_frame() -> String {
    replaced(
        &root_frame_direction("TB"),
        "    direction: TB\n    groups",
        "    direction: LR\n    groups",
    )
}

fn root_frame_frameless() -> String {
    replaced(ROOT_FRAME, "            boundary: true\n", "")
}

fn root_frame_without_diagram_direction() -> String {
    replaced(ROOT_FRAME, "    direction: TB\n    groups", "    groups")
}

// ルートを含む枠 all (LR) の内側に、同じメンバーの枠 inner (TB) がある
fn root_frame_with_inner() -> String {
    let source = replaced(
        ROOT_FRAME,
        "            direction: LR\n---",
        "            direction: LR\n        inner:\n            label: 内側\n            boundary: true\n            direction: TB\n---",
    );
    replaced(&source, "# 新機能 %all", "# 新機能 %all %inner")
}

fn d004_without_diagram_direction() -> String {
    replaced(D004, "    direction: TB\n    relations", "    relations")
}

// back を枠のないグループにする (boundary の行を消す)
fn d004_frameless_back(source: &str) -> String {
    replaced(
        source,
        "            boundary: true\n            direction: LR\n---",
        "            direction: LR\n---",
    )
}

fn d004_without_any_direction() -> String {
    d004_without_diagram_direction().replace("            direction: LR\n", "")
}

// ---- 入力の組み立て ----

struct Doc {
    source: String,
    input: LayoutInput,
    groups: Vec<GroupDef>,
    groups_of: IndexMap<u32, Vec<String>>,
    options: LayoutOptions,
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
        source: source.to_string(),
        input: LayoutInput {
            name: "ineffective-direction".to_string(),
            nodes,
            tree_edges,
            relations: model.relations.clone(),
            suppress_root_line: model.suppress_root_line.clone(),
            folded: Vec::new(),
        },
        groups: model.groups.clone(),
        groups_of: model.groups_of.clone(),
        options: LayoutOptions {
            direction: model.direction,
            ..LAYOUT_DEFAULTS
        },
        diagnostics: model.diagnostics.clone(),
    }
}

impl Doc {
    fn unused(&self) -> Vec<&Diagnostic> {
        self.diagnostics
            .iter()
            .filter(|item| item.code == CODE)
            .collect()
    }

    // markdag.groups.<group>.direction のキーの位置 (行と桁は 1 始まり。frontmatter の --- が 1 行目)
    fn group_key(&self, group: &str) -> SourcePosition {
        let lines: Vec<&str> = self.source.lines().collect();
        let start = lines
            .iter()
            .position(|line| *line == format!("        {group}:"))
            .expect("グループの定義の行がある");
        let offset = lines[start + 1..]
            .iter()
            .take_while(|line| line.starts_with("            "))
            .position(|line| line.starts_with("            direction:"))
            .expect("グループの direction の行がある");
        SourcePosition {
            line: (start + 1 + offset + 1) as u32,
            column: 13,
            length: "direction".len() as u32,
        }
    }

    // markdag.direction のキーの位置
    fn diagram_key(&self) -> SourcePosition {
        let line = self
            .source
            .lines()
            .position(|line| line.starts_with("    direction:"))
            .expect("図全体の direction の行がある");
        SourcePosition {
            line: (line + 1) as u32,
            column: 5,
            length: "direction".len() as u32,
        }
    }

    // モデルのグループの JSON に parentless の欄があるか
    fn has_parentless_field(&self, group: &str) -> bool {
        let found = self
            .groups
            .iter()
            .find(|item| item.id == group)
            .unwrap_or_else(|| panic!("グループ {group} がある"));
        serde_json::to_value(found)
            .expect("JSON にできる")
            .get("parentless")
            .is_some()
    }

    fn layout(&self) -> LayoutDocumentResult {
        layout_document(
            &self.input,
            &self.groups,
            &self.groups_of,
            Some(self.options.clone()),
            None,
        )
        .expect("layout_document で配置できる")
    }
}

// 1 件の warning (文、hint、位置) を断定する
fn expect_one(d: &Doc, message: &str, hint: &str, at: SourcePosition) {
    let unused = d.unused();
    let seen: Vec<(&str, Option<&SourcePosition>)> = unused
        .iter()
        .map(|item| (item.message.as_str(), item.at.as_ref()))
        .collect();
    assert_eq!(
        unused.len(),
        1,
        "direction-unused がちょうど 1 件: {seen:?}"
    );
    let item = unused[0];
    assert_eq!(item.severity, Severity::Warning);
    assert_eq!(item.message, message);
    assert_eq!(item.hint.as_deref(), Some(hint));
    assert_eq!(item.at, Some(at));
    // check の入口 (native::diagnose) でも同じ 1 件
    let checked: Vec<Diagnostic> = markdag_core::native::diagnose(&d.source, Default::default())
        .into_iter()
        .filter(|entry| entry.code == CODE)
        .collect();
    assert_eq!(checked, vec![item.clone()], "diagnose でも同じ 1 件");
}

fn expect_none(name: &str, source: &str) {
    let d = doc(source);
    let seen: Vec<&str> = d
        .unused()
        .iter()
        .map(|item| item.message.as_str())
        .collect();
    assert!(
        seen.is_empty(),
        "{name}: direction-unused が出ない: {seen:?}"
    );
}

// ---- 外側に隠れる枠 (u5-same-members) ----

#[test]
fn ineffective_direction_same_members_warns_the_outer_frame() {
    // phase (LR) と owner (TB) は同じメンバー。groups で先の phase が外側で、中は owner の TB で並ぶ
    let d = doc(SAME_MEMBERS);
    expect_one(
        &d,
        &hidden_message("phase", "owner"),
        &hidden_hint("owner"),
        d.group_key("phase"),
    );
}

#[test]
fn ineffective_direction_same_members_warns_even_when_the_values_match() {
    // 外側も TB。外側の direction はどの値でも読まれない (直す 4 の「外と同じ値でも出す」と揃える)
    let d = doc(&same_members_equal());
    expect_one(
        &d,
        &hidden_message("phase", "owner"),
        &hidden_hint("owner"),
        d.group_key("phase"),
    );
}

#[test]
fn ineffective_direction_same_members_with_a_frameless_inner_group() {
    // owner を枠のないグループ (TB) にすると、見えない枠が phase の内側の範囲になり、phase の LR を隠す
    let d = doc(&same_members_owner("            direction: TB\n"));
    expect_one(
        &d,
        &hidden_message("phase", "owner"),
        &hidden_hint("owner"),
        d.group_key("phase"),
    );
    // owner が phase と同じ LR なら見えない枠は範囲にならず、phase の LR が効く
    expect_none(
        "枠のない owner が LR",
        &same_members_owner("            direction: LR\n"),
    );
}

#[test]
fn ineffective_direction_same_members_inner_without_direction_says_nothing() {
    // 内側の owner が direction を書かなければ、owner は phase の LR を継ぐので phase の direction は効く
    expect_none(
        "owner に direction なし",
        &same_members_owner("            boundary: true\n"),
    );
}

// ---- ルートを含む枠 (u5-root-frame) ----

#[test]
fn ineffective_direction_root_frame_warns_the_diagram_direction() {
    let d = doc(ROOT_FRAME);
    expect_one(
        &d,
        &root_message("all", "LR"),
        &root_hint("all"),
        d.diagram_key(),
    );
    // 図全体が LR で枠が TB の逆の組も同じ
    let flipped = doc(&root_frame_lr_diagram_tb_frame());
    expect_one(
        &flipped,
        &root_message("all", "TB"),
        &root_hint("all"),
        flipped.diagram_key(),
    );
}

#[test]
fn ineffective_direction_frameless_root_group_warns_the_diagram_direction() {
    // 枠のないグループでも、ルートを含んで図全体と違う向きなら同じ
    let d = doc(&root_frame_frameless());
    expect_one(
        &d,
        &root_message("all", "LR"),
        &root_hint("all"),
        d.diagram_key(),
    );
}

#[test]
fn ineffective_direction_root_frame_says_nothing_when_it_matches_or_is_not_written() {
    // 枠が図全体と同じ向き、枠に direction がない (図全体の向きを継ぐ)、図全体の direction がない (警告するキーがない)
    expect_none("枠も TB", &root_frame_direction("TB"));
    expect_none("枠に direction なし", &root_frame_without_group_direction());
    expect_none(
        "図全体に direction なし",
        &root_frame_without_diagram_direction(),
    );
}

#[test]
fn ineffective_direction_root_frame_hidden_by_an_inner_frame() {
    // all (LR) と inner (TB) がどちらもルートを含む同じメンバー。中は inner の TB で並ぶ。
    // all の direction は外側に隠れる枠の文で 1 件。ルートのいる範囲の向き (TB) は図全体の TB と同じなので図全体には出さない
    let d = doc(&root_frame_with_inner());
    expect_one(
        &d,
        &hidden_message("all", "inner"),
        &hidden_hint("inner"),
        d.group_key("all"),
    );
}

// ---- 箱にできない枠 (D-004、U16) ----

#[test]
fn ineffective_direction_chain_loose_frame_warns() {
    // front と back は 実装 を一部共有する。先の front を箱にし、back は loose
    let d = doc(D004);
    expect_one(&d, &loose_message("back"), LOOSE_HINT, d.group_key("back"));
}

#[test]
fn ineffective_direction_chain_loose_frame_warns_without_the_diagram_direction() {
    // 図全体の direction を書かない図 (枠の LR だけ) にも当たる (作った図を見る 18/18 のあと)
    let d = doc(&d004_without_diagram_direction());
    expect_one(&d, &loose_message("back"), LOOSE_HINT, d.group_key("back"));
}

#[test]
fn ineffective_direction_loose_frameless_group_warns() {
    // back を枠のないグループにしても、front と一部だけ重なる見えない枠は箱にできない。
    // TB の図の LR (外と違う) でも、LR の図の LR (外と同じ) でも出す
    for (name, source) in [
        ("TB の図", d004_frameless_back(D004)),
        (
            "図全体に direction なし",
            d004_frameless_back(&d004_without_diagram_direction()),
        ),
    ] {
        let d = doc(&source);
        let unused = d.unused();
        assert_eq!(unused.len(), 1, "{name}: 1 件");
        assert_eq!(unused[0].message, loose_message("back"), "{name}");
        assert_eq!(unused[0].at, Some(d.group_key("back")), "{name}");
    }
}

#[test]
fn ineffective_direction_loose_with_two_roots_is_loose_once() {
    // q/u16-loose の b は根が Y と Z の 2 つで loose。親を含まない枠の文はない (関門 9/13 の答え b) ので、箱にできない文で 1 件
    let d = doc(U16_LOOSE);
    expect_one(&d, &loose_message("b"), LOOSE_HINT, d.group_key("b"));
}

#[test]
fn ineffective_direction_groups_have_no_parentless_field() {
    // GUI の「向き」はどのグループでも押せる (関門 9/13 の答え b) ので、モデルのグループに parentless の欄はない
    assert!(!doc(SAME_MEMBERS).has_parentless_field("phase"));
    assert!(!doc(D004).has_parentless_field("back"));
    assert!(!doc(&root_frame_with_inner()).has_parentless_field("all"));
    assert!(!doc(U16_LOOSE).has_parentless_field("b"));
}

// ---- 出さない形 ----

#[test]
fn ineffective_direction_nested_frames_and_unwritten_documents_say_nothing() {
    expect_none("向きの違う入れ子 (u5-nested)", NESTED);
    expect_none(
        "direction のキーがない D-004",
        &d004_without_any_direction(),
    );
    expect_none(
        "direction のキーがないルートを含む枠",
        &root_frame_without_diagram_direction().replace("            direction: LR\n", ""),
    );
}

// ---- 使われないと知らせた行を消しても、配置は変わらない ----

fn cases() -> Vec<(&'static str, String)> {
    vec![
        ("same-members", SAME_MEMBERS.to_string()),
        ("same-members-equal", same_members_equal()),
        (
            "same-members-frameless-owner",
            same_members_owner("            direction: TB\n"),
        ),
        ("root-frame", ROOT_FRAME.to_string()),
        ("root-frame-lr-diagram", root_frame_lr_diagram_tb_frame()),
        ("root-frame-frameless", root_frame_frameless()),
        ("root-frame-with-inner", root_frame_with_inner()),
        ("u16-loose", U16_LOOSE.to_string()),
        ("d004", D004.to_string()),
        (
            "d004-no-diagram-direction",
            d004_without_diagram_direction(),
        ),
        ("d004-frameless-back", d004_frameless_back(D004)),
        (
            "d004-frameless-back-no-diagram-direction",
            d004_frameless_back(&d004_without_diagram_direction()),
        ),
    ]
}

// 図に見えるもの: ノードの矩形、枠 (グループの id とメンバーと矩形)、線の点の列。
// 図全体の向きを消すと原点の取り方が変わるので、場所はルートからの差にする
fn seen(result: &LayoutDocumentResult) -> [Vec<String>; 3] {
    let root = result.rects[&result.graph.root_id];
    let place = |x: f64, y: f64| format!("{:.6},{:.6}", x - root.x, y - root.y);
    let area = |rect: &Rect| {
        let Rect {
            x,
            y,
            width,
            height,
        } = *rect;
        format!("{} {width}x{height}", place(x, y))
    };
    let rects = result.rects.iter();
    let rects = rects.map(|(id, rect)| format!("{id} {}", area(rect)));
    let frames = result.frames.iter().map(|laid| {
        let outline = laid.outline.as_ref().map(&area);
        format!(
            "{} {:?} {outline:?}",
            laid.frame.group.id, laid.frame.members
        )
    });
    let lines = result.routing.lines.iter().map(|line| {
        let points = line.points.iter().map(|&[x, y]| place(x, y));
        format!("{:?} {}", line.edge, points.collect::<Vec<_>>().join(" "))
    });
    [rects.collect(), frames.collect(), lines.collect()]
}

#[test]
fn ineffective_direction_layout_is_the_same_without_the_line() {
    for (name, source) in cases() {
        let written = doc(&source);
        let lines: Vec<u32> = (written.unused().iter())
            .map(|item| item.at.as_ref().expect("位置がある").line)
            .collect();
        assert!(!lines.is_empty(), "{name}: 使われない direction がある");
        let kept = (1..).zip(source.lines());
        let kept = kept.filter(|(line, _)| !lines.contains(line));
        let erased: String = kept.map(|(_, text)| format!("{text}\n")).collect();
        let erased = doc(&erased);
        assert!(erased.unused().is_empty(), "{name}: 消したあとは出ない");
        let [erased, written] = [erased, written].map(|doc| seen(&doc.layout()));
        assert_eq!(erased, written, "{name}");
    }
}
