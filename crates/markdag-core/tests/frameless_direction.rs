// 枠のないグループ (boundary を書かない、または false) に書いた direction も向きの範囲にする
// (作った図を見る 5/18 の決定 b、関門の直す 3。design.md 4.1 の「枠のないグループの範囲」、spec.md 並べ方 1)。
// 決まり:
//   枠のないグループのメンバーのまとまり (枠のあるグループと同じ compute_frames_directed のつながる条件) を「見えない枠」とし、
//   外の範囲と違う向きを書いたものだけを範囲にする。見えない枠は描かず (結果の frames に入れない)、余白 0、ラベルの行 0。
//   入れ子、枠との重なり (描く枠を先に箱にする)、箱にできない形 (loose は範囲にしない) は枠のあるグループと同じ考え方。
//   U3 の warning (group-invalid「… は boundary: true のグループにだけ効きます」) は出さない。
//   経路の分岐 (i) は boundary を問わず TB を書いたグループを数える。direction も join も chain の枠もない図は 0.14.0 のまま。
// 期待は座標どうしの関係で書き、px は断定しない (許容 0.5)。
// 入力の Markdown は計画の確認用の見本 (tools/samples/build/ の u3-no-boundary、d006-boundary-false、u7-no-frame) を写したもの。
// ノードの大きさは審判の harness と同じ疑似の値 (文字数 x 8 + 16、高さ 20 + 改行 x 14)。
// 関数名は `cargo test -p markdag-core --test frameless_direction` で走り、frameless_direction_ で始める。
use indexmap::IndexMap;
use markdag_core::layout::frames::{LABEL_HEIGHT, frame_padding};
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Diagnostic, Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect, Severity,
};

const TOL: f64 = 0.5;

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
            name: "frameless-direction".to_string(),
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
        diagnostics: model.diagnostics.clone(),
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
}

struct Run {
    doc: Doc,
    result: LayoutDocumentResult,
}

fn run(source: &str) -> Run {
    let doc = doc(source);
    let result = layout_document(
        &doc.input,
        &doc.groups,
        &doc.groups_of,
        Some(doc.options()),
        None,
    )
    .expect("layout_document で配置できる");
    Run { doc, result }
}

impl Run {
    fn rect(&self, label: &str) -> Rect {
        self.result.rects[&self.doc.id(label)]
    }

    fn cx(&self, label: &str) -> f64 {
        let rect = self.rect(label);
        rect.x + rect.width / 2.0
    }

    fn cy(&self, label: &str) -> f64 {
        let rect = self.rect(label);
        rect.y + rect.height / 2.0
    }

    // ノードのいちばん内側の範囲の向き。nodeDirections がない (向きつきの経路に入らない) なら None
    fn direction(&self, label: &str) -> Option<Direction> {
        self.result
            .node_directions
            .get(&self.doc.id(label))
            .copied()
    }

    fn frame_groups(&self) -> Vec<String> {
        self.result
            .frames
            .iter()
            .map(|entry| entry.frame.group.id.clone())
            .collect()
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

    // labels の矩形の外接
    fn hull(&self, labels: &[&str]) -> Rect {
        let rects: Vec<Rect> = labels.iter().map(|label| self.rect(label)).collect();
        let left = rects.iter().map(|r| r.x).fold(f64::INFINITY, f64::min);
        let top = rects.iter().map(|r| r.y).fold(f64::INFINITY, f64::min);
        let right_edge = rects.iter().map(right).fold(f64::NEG_INFINITY, f64::max);
        let bottom_edge = rects.iter().map(bottom).fold(f64::NEG_INFINITY, f64::max);
        Rect {
            x: left,
            y: top,
            width: right_edge - left,
            height: bottom_edge - top,
        }
    }
}

fn right(rect: &Rect) -> f64 {
    rect.x + rect.width
}

fn bottom(rect: &Rect) -> f64 {
    rect.y + rect.height
}

fn near(a: f64, b: f64, what: &str) {
    assert!(
        (a - b).abs() <= TOL,
        "{what}: {a} と {b} の差が {TOL} を超える"
    );
}

fn group_invalid(diagnostics: &[Diagnostic]) -> Vec<String> {
    diagnostics
        .iter()
        .filter(|item| item.code == "group-invalid")
        .map(|item| item.message.clone())
        .collect()
}

fn diagnose(markdown: &str) -> Vec<Diagnostic> {
    markdag_core::native::diagnose(markdown, Default::default())
}

// ---- 入力の文書 ----

// q/u3-no-boundary (tools/samples/build/u3-no-boundary.md)。design の boundary の行: None は書かない、Some は true / false を書く
fn u3(design_boundary: Option<bool>) -> String {
    let boundary = match design_boundary {
        None => String::new(),
        Some(value) => format!("            boundary: {value}\n"),
    };
    format!(
        "---
title: 枠のないグループに向きを書く
markdag:
    direction: TB
    relations:
        chain:
            - 設計 --> 実装
    groups:
        design:
            label: 設計チーム
            color: \"#3B7DD8\"
{boundary}            direction: LR
        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
            direction: LR
---

# 新機能

## 設計 %design
### 画面設計
### API設計

## 実装 %build
### フロントエンド
### バックエンド
"
    )
}

// q/d006-boundary-false (tools/samples/build/d006-boundary-false.md)。design_boundary が真なら d006-boundary-true の形
fn d006(design_boundary: bool) -> String {
    format!(
        "---
title: 枠を隠したグループに向きが残る
markdag:
    relations:
        chain:
            - 設計 --> 実装
    groups:
        design:
            label: 設計チーム
            color: \"#3B7DD8\"
            boundary: {design_boundary}
            direction: TB
        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
---

# 新機能

## 設計 %design
### 画面設計
### API設計

## 実装 %build
### フロントエンド
### バックエンド
"
    )
}

// 枠のないグループだけに TB を書いた最小の文書 (relations も枠もない)。x は A とその子
const ONLY_FRAMELESS_TB: &str = "---
title: 枠のないグループにだけ TB
markdag:
    groups:
        x:
            label: エックス
            direction: TB
---

# root

## A %x
### a1
### a2

## B
### b1
### b2
";

// 枠のないグループ (LR) の中に、direction を書かない枠のあるグループ。図全体は TB
const FRAMELESS_OUTSIDE_FRAMED: &str = "---
title: 見えない範囲の中の枠
markdag:
    direction: TB
    groups:
        x:
            label: エックス
            direction: LR
        build:
            label: 開発チーム
            boundary: true
---

# 新機能

## 実装 %x
### フロントエンド %build
#### 一覧画面
#### 登録画面
### バックエンド
";

// 枠のあるグループ (LR) の中に、枠のないグループ (TB)。図全体は TB
const FRAMED_OUTSIDE_FRAMELESS: &str = "---
title: 枠の中の見えない範囲
markdag:
    direction: TB
    groups:
        build:
            label: 開発チーム
            boundary: true
            direction: LR
        ui:
            label: 画面
            direction: TB
---

# 新機能

## 実装 %build
### フロントエンド %ui
#### 一覧画面
#### 登録画面
### バックエンド
";

// 枠のないグループ x (A と B) と枠のあるグループ y (B と C) が一部だけ重なる。図全体は LR。
// with_key が偽なら x の direction の行を書かない
fn partly_shared(with_key: bool) -> String {
    let key = if with_key {
        "            direction: TB\n"
    } else {
        ""
    };
    format!(
        "---
title: 一部だけ重なる見えない範囲と枠
markdag:
    groups:
        x:
            label: エックス
{key}            members:
                - A
                - B
        y:
            label: ワイ
            boundary: true
            direction: TB
            members:
                - B
                - C
---

# root

## A
### a1
### a2

## B
### b1
### b2

## C
### c1
### c2
"
    )
}

// q/u7-no-frame (tools/samples/build/u7-no-frame.md) の 設計 を枠のないグループにしたもの。
// design_direction が None なら design に direction を書かない
fn u7_frameless(design_direction: Option<&str>) -> String {
    let key = design_direction
        .map(|value| format!("            direction: {value}\n"))
        .unwrap_or_default();
    format!(
        "---
title: 枠のないグループの集約
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
    groups:
        design:
            label: 設計チーム
{key}        build:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
---

# 新機能

## 設計 %design
### 画面設計
### API設計
### DB設計

## 実装 %build
### フロントエンド
### バックエンド
"
    )
}

// ---- 向きが当たる (直す 3) ----

#[test]
fn frameless_direction_u3_children_of_design_follow_lr_like_the_framed_team() {
    // q/u3-no-boundary: 設計チーム (枠なし、LR) の子は 設計 の右に縦に並び、開発チーム (枠あり、LR) の 実装 の子と同じ並び
    let r = run(&u3(None));
    for label in ["設計", "画面設計", "API設計"] {
        assert_eq!(
            r.direction(label),
            Some(Direction::Lr),
            "{label}: 枠のないグループの範囲 (LR)"
        );
    }
    assert_eq!(r.direction("新機能"), Some(Direction::Tb), "図全体は TB");
    for (parent, first, second) in [
        ("設計", "画面設計", "API設計"),
        ("実装", "フロントエンド", "バックエンド"),
    ] {
        assert!(
            r.rect(first).x >= right(&r.rect(parent)) - TOL,
            "{first} は {parent} の右"
        );
        near(
            r.rect(first).x,
            r.rect(second).x,
            &format!("{first} と {second} の左端"),
        );
        assert!(
            r.rect(second).y >= bottom(&r.rect(first)) - TOL,
            "{second} は {first} の下"
        );
        near(
            r.cy(parent),
            (r.rect(first).y + bottom(&r.rect(second))) / 2.0,
            &format!("{parent} は子の並びの真ん中"),
        );
    }
    near(
        r.rect("画面設計").x - right(&r.rect("設計")),
        r.rect("フロントエンド").x - right(&r.rect("実装")),
        "親の右から子の左までの間は 2 つのグループで同じ",
    );
    near(
        r.rect("API設計").y - r.rect("画面設計").y,
        r.rect("バックエンド").y - r.rect("フロントエンド").y,
        "子どうしの縦の間は 2 つのグループで同じ",
    );
}

#[test]
fn frameless_direction_u3_keeps_the_spine_of_the_tb_flow() {
    // 確認用の絵 b (records/gate-build-answer-u3b/u3b/b-no-frame.png): 新機能 → 設計 → 実装 が 1 本の縦の線
    let r = run(&u3(None));
    near(r.cx("設計"), r.cx("新機能"), "設計 は 新機能 の真下");
    near(r.cx("実装"), r.cx("設計"), "実装 は 設計 の真下");
    assert!(
        r.rect("設計").y >= bottom(&r.rect("新機能")) - TOL,
        "設計 は 新機能 の下"
    );
    assert!(
        r.outline("build").y >= bottom(&r.hull(&["設計", "画面設計", "API設計"])) - TOL,
        "開発チームの枠は 設計チームのメンバーの下"
    );
}

#[test]
fn frameless_direction_u3_draws_no_frame_and_takes_no_padding_or_label_row() {
    // 枠のある同じ文書 (design に boundary: true) と比べる。メンバーの並びは同じで、枠の余白とラベルの行のぶんだけ詰まる
    let frameless = run(&u3(None));
    let framed = run(&u3(Some(true)));
    assert_eq!(frameless.frame_groups(), ["build"], "見えない枠は描かない");
    assert_eq!(framed.frame_groups(), ["design", "build"]);
    let members = ["設計", "画面設計", "API設計"];
    // メンバーどうしの並びは同じ (設計 からの相対の位置)
    for label in &members[1..] {
        for (axis, a, b) in [
            (
                "x",
                frameless.rect(label).x - frameless.rect("設計").x,
                framed.rect(label).x - framed.rect("設計").x,
            ),
            (
                "y",
                frameless.rect(label).y - frameless.rect("設計").y,
                framed.rect(label).y - framed.rect("設計").y,
            ),
        ] {
            near(a, b, &format!("{label} の 設計 からの {axis}"));
        }
    }
    // 上: 枠のある文書の枠の外側 (ラベルの行の上の端) があった所に、メンバーの上の端が来る
    let hull = frameless.hull(&members);
    let parent_bottom = bottom(&frameless.rect("新機能"));
    near(
        hull.y - parent_bottom,
        framed.outline("design").y - LABEL_HEIGHT - bottom(&framed.rect("新機能")),
        "新機能 から 設計チームの上の端までの間",
    );
    // 下: 開発チームの枠のラベルの行の上の端までの間は、枠のある文書の design の枠の下の辺からの間と同じ
    near(
        frameless.outline("build").y - LABEL_HEIGHT - bottom(&hull),
        framed.outline("build").y - LABEL_HEIGHT - bottom(&framed.outline("design")),
        "設計チームの下の端から 開発チームのラベルの行までの間",
    );
    // 全体の高さは、枠の上の余白 + ラベルの行 + 下の余白のぶんだけ低い
    let padding = frame_padding(0);
    near(
        framed.result.bounds.height - frameless.result.bounds.height,
        padding.top + LABEL_HEIGHT + padding.bottom,
        "全体の高さの差",
    );
}

#[test]
fn frameless_direction_u3_has_no_group_invalid_warning() {
    // U3 の warning「… は boundary: true のグループにだけ効きます」は出さない。boundary を書かない、false、凡例の目で隠した形
    for (name, source) in [
        ("u3 (boundary を書かない)", u3(None)),
        ("u3 (boundary: false)", u3(Some(false))),
        ("d006 (boundary: false)", d006(false)),
        ("枠のないグループにだけ TB", ONLY_FRAMELESS_TB.to_string()),
    ] {
        assert_eq!(
            group_invalid(&doc(&source).diagnostics),
            Vec::<String>::new(),
            "{name}: build_model"
        );
        assert_eq!(
            group_invalid(&diagnose(&source)),
            Vec::<String>::new(),
            "{name}: diagnose"
        );
    }
}

#[test]
fn frameless_direction_u3_explicit_boundary_false_is_the_same_as_omitted() {
    // boundary: false を明示しても、書かないときと同じ配置 (向きは当たる)
    let omitted = run(&u3(None));
    let explicit = run(&u3(Some(false)));
    assert_eq!(
        explicit.direction("画面設計"),
        Some(Direction::Lr),
        "向きが当たる"
    );
    assert_eq!(omitted.result, explicit.result);
}

#[test]
fn frameless_direction_d006_hidden_frame_keeps_the_direction() {
    // q/d006-boundary-false: 凡例の目で枠を隠した (boundary: false) グループの TB は当たったまま。
    // 図全体は direction を書かず、join も chain の枠もないので、枠のないグループの TB だけで向きつきの経路に入る (分岐の (i))
    let hidden = run(&d006(false));
    let shown = run(&d006(true));
    assert!(
        !hidden.result.node_directions.is_empty(),
        "向きつきの経路に入る (nodeDirections がある)"
    );
    assert_eq!(
        hidden.result.node_directions, shown.result.node_directions,
        "枠を隠しても、ノードごとの向きは枠を出したときと同じ"
    );
    assert_eq!(hidden.frame_groups(), ["build"], "隠した枠は描かない");
    // 設計 の子は 設計 の下に左から右へ並び、設計 は子の並びの真ん中
    let (first, second) = (hidden.rect("画面設計"), hidden.rect("API設計"));
    near(first.y, second.y, "画面設計 と API設計 の上の端");
    assert!(
        first.y >= bottom(&hidden.rect("設計")) - TOL,
        "子は 設計 の下"
    );
    assert!(second.x >= right(&first) - TOL, "API設計 は 画面設計 の右");
    near(
        hidden.cx("設計"),
        (first.x + right(&second)) / 2.0,
        "設計 は子の並びの真ん中",
    );
    // メンバーの並びは枠を出したときと同じで、枠の左右の余白のぶんだけ詰まる
    for label in ["画面設計", "API設計"] {
        near(
            hidden.rect(label).x - hidden.rect("設計").x,
            shown.rect(label).x - shown.rect("設計").x,
            &format!("{label} の 設計 からの x"),
        );
        near(
            hidden.rect(label).y - hidden.rect("設計").y,
            shown.rect(label).y - shown.rect("設計").y,
            &format!("{label} の 設計 からの y"),
        );
    }
    let hull = hidden.hull(&["設計", "画面設計", "API設計"]);
    near(
        hull.x - right(&hidden.rect("新機能")),
        shown.outline("design").x - right(&shown.rect("新機能")),
        "新機能 から 設計チームの左の端までの間",
    );
    near(
        hidden.outline("build").x - right(&hull),
        shown.outline("build").x - right(&shown.outline("design")),
        "設計チームの右の端から 開発チームの枠までの間",
    );
}

#[test]
fn frameless_direction_tb_only_on_a_frameless_group_takes_the_directed_path() {
    // relations も枠もなく、枠のないグループにだけ TB を書いた図も向きつきの経路に入る (分岐の (i) は boundary を問わない)
    let r = run(ONLY_FRAMELESS_TB);
    assert!(r.frame_groups().is_empty(), "枠は描かない");
    assert_eq!(r.direction("a1"), Some(Direction::Tb));
    assert_eq!(
        r.direction("b1"),
        Some(Direction::Lr),
        "グループの外は図全体の LR"
    );
    near(r.rect("a1").y, r.rect("a2").y, "a1 と a2 は横に並ぶ");
    assert!(
        r.rect("a2").x >= right(&r.rect("a1")) - TOL,
        "a2 は a1 の右"
    );
    assert!(r.rect("a1").y >= bottom(&r.rect("A")) - TOL, "a1 は A の下");
    assert!(r.rect("b1").x >= right(&r.rect("B")) - TOL, "b1 は B の右");
    assert!(
        r.rect("b2").y >= bottom(&r.rect("b1")) - TOL,
        "b2 は b1 の下"
    );
}

// ---- 入れ子、枠との重なり、箱にできない形 ----

#[test]
fn frameless_direction_framed_group_inside_inherits_the_frameless_direction() {
    // 見えない範囲 (LR) の中の、direction を書かない枠は見えない範囲の向きを継ぐ
    let r = run(FRAMELESS_OUTSIDE_FRAMED);
    assert_eq!(r.frame_groups(), ["build"]);
    for label in [
        "実装",
        "フロントエンド",
        "一覧画面",
        "登録画面",
        "バックエンド",
    ] {
        assert_eq!(r.direction(label), Some(Direction::Lr), "{label}");
    }
    assert!(
        r.rect("一覧画面").x >= right(&r.rect("フロントエンド")) - TOL,
        "一覧画面 は フロントエンド の右"
    );
    assert!(
        r.outline("build").x >= right(&r.rect("実装")) - TOL,
        "開発チームの枠は 実装 の右"
    );
    // 見えない範囲は余白とラベルの行を取らない: 範囲の上の端 (中の枠のラベルの行を含む) は 新機能 の下に TB の深さの間隔だけ空けて来る
    let hull = r.hull(&[
        "実装",
        "フロントエンド",
        "一覧画面",
        "登録画面",
        "バックエンド",
    ]);
    let top = hull.y.min(r.outline("build").y - LABEL_HEIGHT);
    near(
        top - bottom(&r.rect("新機能")),
        LAYOUT_DEFAULTS
            .spacing_depth_down
            .expect("上から下の深さの間隔がある"),
        "新機能 から見えない範囲の上の端まで",
    );
}

#[test]
fn frameless_direction_frameless_group_inside_a_frame_is_a_range_and_does_not_widen_the_frame() {
    // 枠 (LR) の中の見えない範囲 (TB)。外の枠は見えない範囲を入れ子の段に数えない (余白は level 0 のまま)
    let r = run(FRAMED_OUTSIDE_FRAMELESS);
    assert_eq!(r.frame_groups(), ["build"]);
    assert_eq!(r.direction("実装"), Some(Direction::Lr));
    assert_eq!(r.direction("バックエンド"), Some(Direction::Lr));
    for label in ["フロントエンド", "一覧画面", "登録画面"] {
        assert_eq!(r.direction(label), Some(Direction::Tb), "{label}");
    }
    near(
        r.rect("一覧画面").y,
        r.rect("登録画面").y,
        "一覧画面 と 登録画面 は横に並ぶ",
    );
    assert!(
        r.rect("一覧画面").y >= bottom(&r.rect("フロントエンド")) - TOL,
        "一覧画面 は フロントエンド の下"
    );
    assert!(
        r.rect("フロントエンド").x >= right(&r.rect("実装")) - TOL,
        "フロントエンド は 実装 の右"
    );
    let hull = r.hull(&[
        "実装",
        "フロントエンド",
        "一覧画面",
        "登録画面",
        "バックエンド",
    ]);
    let outline = r.outline("build");
    let padding = frame_padding(0);
    near(outline.x, hull.x - padding.side, "枠の左の辺");
    near(outline.y, hull.y - padding.top, "枠の上の辺");
    near(right(&outline), right(&hull) + padding.side, "枠の右の辺");
    near(
        bottom(&outline),
        bottom(&hull) + padding.bottom,
        "枠の下の辺",
    );
}

#[test]
fn frameless_direction_partly_shared_with_a_frame_leaves_the_frame_boxed() {
    // 一部だけ重なるときは描く枠を先に箱にする。見えない範囲は loose になり範囲にしない (向きは当たらず、書かない文書と同じ)。
    // 枠 y は兄弟の B と C だけを囲む (親を含まない) が、書いた TB が当たる (関門 9/13 の答え b。deviations.md の P9-26)
    let written = run(&partly_shared(true));
    let plain = run(&partly_shared(false));
    assert_eq!(written.frame_groups(), ["y"]);
    assert_eq!(
        written.direction("c1"),
        Some(Direction::Tb),
        "枠 y の TB が当たる"
    );
    assert_eq!(
        written.direction("a1").unwrap_or(Direction::Lr),
        Direction::Lr,
        "x は範囲にならない"
    );
    assert_eq!(written.result, plain.result);
}

#[test]
fn frameless_direction_aggregate_sources_in_a_frameless_group_follow_its_direction() {
    // 集約の元の項目が見えない範囲 (LR) にいる。元の項目は 設計 の右に縦に並び、集約は 1 組、見えない枠は描かない
    let r = run(&u7_frameless(Some("LR")));
    assert_eq!(r.frame_groups(), ["build"]);
    for label in ["画面設計", "API設計", "DB設計"] {
        assert_eq!(r.direction(label), Some(Direction::Lr), "{label}");
        assert!(
            r.rect(label).x >= right(&r.rect("設計")) - TOL,
            "{label} は 設計 の右"
        );
    }
    assert_eq!(r.result.aggregates.len(), 1, "集約は 1 組");
    let aggregate = &r.result.aggregates[0];
    for &source in &aggregate.sources {
        let rect = r.result.rects[&source];
        let [x, y] = aggregate.point;
        let inside = x > rect.x + TOL
            && x < right(&rect) - TOL
            && y > rect.y + TOL
            && y < bottom(&rect) - TOL;
        assert!(!inside, "集約点は元の項目の矩形に入らない (IA2)");
    }
    if let Some(frame) = aggregate.frame {
        assert!(frame < r.result.frames.len(), "集約の frame は描く枠の添字");
    }
}

// ---- 変えない図 ----

#[test]
fn frameless_direction_same_direction_as_the_outside_is_the_same_as_unwritten() {
    // 外の範囲と同じ向きを書いた枠のないグループは範囲にしない: 書かない文書と同じ結果
    for (name, written, plain) in [
        (
            "TB の図の TB (集約あり)",
            u7_frameless(Some("TB")),
            u7_frameless(None),
        ),
        (
            "LR の図の LR (relations も枠もない)",
            ONLY_FRAMELESS_TB.replace("direction: TB", "direction: LR"),
            ONLY_FRAMELESS_TB.replace("            direction: TB\n", ""),
        ),
    ] {
        assert_eq!(run(&written).result, run(&plain).result, "{name}");
    }
    // LR の図の LR は向きつきの経路に入らない
    let lr = run(&ONLY_FRAMELESS_TB.replace("direction: TB", "direction: LR"));
    assert!(lr.result.node_directions.is_empty(), "LR だけなら今の経路");
}

#[test]
fn frameless_direction_without_direction_join_or_chain_frames_is_unchanged() {
    // direction も join も chain の枠もない図 (枠のないグループだけ) は 0.14.0 の経路のまま: nodeDirections も枠もない
    let plain = ONLY_FRAMELESS_TB.replace("            direction: TB\n", "");
    let r = run(&plain);
    assert!(r.result.node_directions.is_empty());
    assert!(r.result.frames.is_empty());
    assert!(r.result.aggregates.is_empty());
    assert_eq!(group_invalid(&diagnose(&plain)), Vec::<String>::new());
}
