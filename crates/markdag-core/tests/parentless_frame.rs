// 親を含まずに兄弟だけを囲む枠 (メンバーのまとまりの根が 2 つ以上) の direction。
// 2026-12-22 の関門 9/13 の答え b で、作った図を見る 7/18 の決定 (関門の直す 4: 使わない + warning) を取り消した。
// 今の決まり: 親を含まない枠も、箱にできれば書いた向きの範囲にする。兄弟もその子孫も枠の向きで並ぶ。
//   warning direction-unused の「親を含まない」は出さない。枠のないグループ (見えない枠) も同じ (AI の既定、design.md 4.6 の 3)。
//   chain でつないで 1 つにまとまった見出しは根が 1 つなので、もともと範囲になる。
// 前の決まりを見ていた期待は書き直した (records/deviations.md の P9-01〜)。新しい決まりの細部は parentless_direction.rs が見る。
// 期待は座標どうしの関係で書き、px は断定しない (許容 0.5)。
// 入力の Markdown は計画の確認用の見本 (tools/samples/build/ の u4-siblings-frame、u5-nested) を写したものと、その変形。
// ノードの大きさは審判の harness と同じ疑似の値 (文字数 x 8 + 16、高さ 20 + 改行 x 14)。
// 関数名は `cargo test -p markdag-core --test parentless_frame` で走り、parentless_frame_ で始める。
use indexmap::IndexMap;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Diagnostic, Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect, Severity,
};

const TOL: f64 = 0.5;
const CODE: &str = "direction-unused";

// ---- 入力の組み立て ----

struct Doc {
    source: String,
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
        source: source.to_string(),
        input: LayoutInput {
            name: "parentless-frame".to_string(),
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

    fn unused(&self) -> Vec<&Diagnostic> {
        self.diagnostics
            .iter()
            .filter(|item| item.code == CODE)
            .collect()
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

    // ノードのいちばん内側の範囲の向き。nodeDirections にない (向きつきの経路に入らない) なら view と同じく LR
    fn direction(&self, label: &str) -> Direction {
        self.result
            .node_directions
            .get(&self.doc.id(label))
            .copied()
            .unwrap_or(Direction::Lr)
    }

    fn frame_groups(&self) -> Vec<String> {
        self.result
            .frames
            .iter()
            .map(|entry| entry.frame.group.id.clone())
            .collect()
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

// LR の範囲の兄弟: 左がそろい、later が earlier の下
fn stacked(run: &Run, earlier: &str, later: &str) {
    let (a, b) = (run.rect(earlier), run.rect(later));
    near(a.x, b.x, &format!("{earlier} と {later} の左がそろう"));
    assert!(
        b.y >= bottom(&a) - TOL,
        "{later} は {earlier} の下 ({} < {})",
        b.y,
        bottom(&a)
    );
}

// TB の範囲の兄弟: 上がそろい、later が earlier の右
fn side_by_side(run: &Run, earlier: &str, later: &str) {
    let (a, b) = (run.rect(earlier), run.rect(later));
    near(a.y, b.y, &format!("{earlier} と {later} の上がそろう"));
    assert!(
        b.x >= right(&a) - TOL,
        "{later} は {earlier} の右 ({} < {})",
        b.x,
        right(&a)
    );
}

// ---- 入力の文書 ----

#[derive(Clone, Copy)]
struct U4 {
    // 図全体の direction。None は書かない
    overall: Option<&'static str>,
    // app に boundary: true を書くか。偽なら枠のないグループ
    boundary: bool,
    // app の direction。None は書かない
    app: Option<&'static str>,
    // 一覧画面 と 登録画面 の下に子 (リスト) を置くか
    children: bool,
    // 親の 実装 も app に入れるか (親を含む枠)
    parent_in_app: bool,
}

const SAMPLE: U4 = U4 {
    overall: Some("LR"),
    boundary: true,
    app: Some("TB"),
    children: false,
    parent_in_app: false,
};

// q/u4-siblings-frame (tools/samples/build/u4-siblings-frame.md) と、その変形
fn u4(shape: U4) -> String {
    let overall = shape
        .overall
        .map(|value| format!("    direction: {value}\n"))
        .unwrap_or_default();
    let boundary = if shape.boundary {
        "            boundary: true\n"
    } else {
        ""
    };
    let app = shape
        .app
        .map(|value| format!("            direction: {value}\n"))
        .unwrap_or_default();
    let (parent, member) = if shape.parent_in_app {
        (" %app", "")
    } else {
        ("", " %app")
    };
    let (list, form) = if shape.children {
        ("- 一覧の表\n- 絞り込み\n", "- 入力欄\n")
    } else {
        ("", "")
    };
    format!(
        "---
title: 親を含まない枠 (同じ親の下の兄弟だけ)
markdag:
{overall}    groups:
        app:
            label: アプリ担当
            color: \"#3B7DD8\"
{boundary}{app}---

# 新機能

## 実装{parent}
### 一覧画面{member}
{list}### 登録画面{member}
{form}### 検索API
### 登録API
"
    )
}

// q/u5-nested (tools/samples/build/u5-nested.md) の写し。画面 (LR) の枠は親の フロントエンド を含む
const U5_NESTED: &str = "---
title: 向きの違う入れ子の枠
markdag:
    direction: LR
    groups:
        dev:
            label: 開発チーム
            color: \"#8A5FC2\"
            boundary: true
            direction: TB
        front:
            label: 画面
            color: \"#3B7DD8\"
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

// chain でつないだ 2 つの見出しが 1 つの枠にまとまる (B-2 の形)。根は 設計 1 つなので親を含む
const CHAINED_HEADINGS: &str = "---
title: chain でまとまる枠
markdag:
    relations:
        chain:
            - 設計 --> 実装
    groups:
        team:
            label: チーム
            boundary: true
            direction: TB
---

# 新機能

## 設計 %team
### 画面設計
### API設計

## 実装 %team
### 一覧画面
### 登録画面
";

// ---- 兄弟は枠の向きで並ぶ (関門 9/13 の答え b) ----

#[test]
fn parentless_frame_u4_siblings_line_up_in_the_frame_direction() {
    // P9-01: 一覧画面 と 登録画面 は TB の枠の中で左右に並ぶ。検索API と 登録API は外の LR のまま上下に並ぶ
    let r = run(&u4(SAMPLE));
    side_by_side(&r, "一覧画面", "登録画面");
    stacked(&r, "検索API", "登録API");
    assert!(
        r.rect("一覧画面").x >= right(&r.rect("実装")) - TOL,
        "一覧画面 は 実装 の右"
    );
    assert_eq!(
        r.frame_groups(),
        ["app"],
        "アプリ担当の枠は今までどおり描く"
    );
}

#[test]
fn parentless_frame_u4_node_directions_inside_the_frame_are_the_frame_direction() {
    // P9-02: 枠の中は TB、枠の外は図全体の LR
    let r = run(&u4(SAMPLE));
    for label in ["一覧画面", "登録画面"] {
        assert_eq!(r.direction(label), Direction::Tb, "{label}");
    }
    for label in ["検索API", "実装"] {
        assert_eq!(r.direction(label), Direction::Lr, "{label}");
    }
}

#[test]
fn parentless_frame_u4_differs_from_without_the_direction_line() {
    // P9-03: 書いた direction が効くので、行を消した文書とは配置が違う
    let written = run(&u4(SAMPLE));
    let plain = run(&u4(U4 {
        app: None,
        ..SAMPLE
    }));
    assert_ne!(written.result, plain.result);
}

#[test]
fn parentless_frame_descendants_of_members_follow_the_frame_direction() {
    // P9-04: メンバーの子孫も枠の向き (TB): 子は親の下に左右に並ぶ
    let r = run(&u4(U4 {
        children: true,
        ..SAMPLE
    }));
    side_by_side(&r, "一覧画面", "登録画面");
    side_by_side(&r, "一覧の表", "絞り込み");
    assert!(
        r.rect("一覧の表").y >= bottom(&r.rect("一覧画面")) - TOL,
        "一覧の表 は 一覧画面 の下"
    );
    assert!(
        r.rect("入力欄").y >= bottom(&r.rect("登録画面")) - TOL,
        "入力欄 は 登録画面 の下"
    );
    for label in ["一覧画面", "一覧の表", "絞り込み", "入力欄"] {
        assert_eq!(r.direction(label), Direction::Tb, "{label}");
    }
}

#[test]
fn parentless_frame_tb_diagram_with_an_lr_frame_stacks_siblings_in_the_frame() {
    // P9-05: 図全体が TB、親を含まない枠に LR: 兄弟は枠の中で上下に、子孫は親の右に上下に並ぶ。
    // 枠の外の 検索API、登録API は外の TB で枠の右に左右に並ぶ。direction の行を消した文書とは違う
    let shape = U4 {
        overall: Some("TB"),
        app: Some("LR"),
        children: true,
        ..SAMPLE
    };
    let r = run(&u4(shape));
    stacked(&r, "一覧画面", "登録画面");
    let app = r.result.frames[0]
        .outline
        .expect("枠 app の outline がある");
    let search = r.rect("検索API");
    assert!(
        search.x >= right(&app) - TOL,
        "検索API は枠 app の右 ({} < {})",
        search.x,
        right(&app)
    );
    assert!(
        search.y < bottom(&app) && bottom(&search) > app.y,
        "検索API は枠 app と同じ行 (上下の区間が重なる)"
    );
    side_by_side(&r, "検索API", "登録API");
    stacked(&r, "一覧の表", "絞り込み");
    assert!(
        r.rect("一覧の表").x >= right(&r.rect("一覧画面")) - TOL,
        "一覧の表 は 一覧画面 の右"
    );
    for label in ["一覧画面", "登録画面", "一覧の表", "絞り込み", "入力欄"] {
        assert_eq!(r.direction(label), Direction::Lr, "{label}");
    }
    assert_eq!(r.direction("検索API"), Direction::Tb);
    assert_eq!(r.frame_groups(), ["app"]);
    let plain = run(&u4(U4 {
        overall: Some("TB"),
        app: None,
        children: true,
        ..SAMPLE
    }));
    assert_ne!(r.result, plain.result);
}

// ---- 枠のないグループも同じ (AI の既定) ----

#[test]
fn parentless_frame_frameless_group_is_a_range_too() {
    // P9-06: 枠のないグループで親を含まないもの (見えない枠) も、根が同じ親の下で隣り合うので範囲にする (design.md 4.6 の 3)。
    // 枠は描かない。LR の図の TB と、TB の図の LR
    for (overall, app, inner) in [("LR", "TB", Direction::Tb), ("TB", "LR", Direction::Lr)] {
        let shape = U4 {
            overall: Some(overall),
            boundary: false,
            app: Some(app),
            children: true,
            parent_in_app: false,
        };
        let r = run(&u4(shape));
        let name = format!("{overall} の図の {app}");
        assert!(r.frame_groups().is_empty(), "{name}: 枠を描かない");
        for label in ["一覧画面", "登録画面", "一覧の表", "入力欄"] {
            assert_eq!(r.direction(label), inner, "{name}: {label}");
        }
        if inner == Direction::Lr {
            stacked(&r, "一覧画面", "登録画面");
        } else {
            side_by_side(&r, "一覧画面", "登録画面");
        }
        let plain = run(&u4(U4 {
            overall: Some(overall),
            boundary: false,
            app: None,
            children: true,
            parent_in_app: false,
        }));
        assert_ne!(
            r.result, plain.result,
            "{name}: direction の行を消した文書とは違う"
        );
    }
}

// ---- warning は出さない ----

#[test]
fn parentless_frame_u4_has_no_warning() {
    // P9-07: direction-unused (親を含まない) は出さない。CLI と MCP の check と同じ入口でも 0 件
    let d = doc(&u4(SAMPLE));
    assert!(d.unused().is_empty(), "{:?}", d.unused());
    let checked: Vec<Diagnostic> = markdag_core::native::diagnose(&d.source, Default::default())
        .into_iter()
        .filter(|item| item.code == CODE)
        .collect();
    assert!(checked.is_empty(), "{checked:?}");
}

#[test]
fn parentless_frame_no_warning_for_frameless_groups_and_descendants() {
    // P9-08: 枠のないグループ、子のある形、TB の図の枠のないグループでも出さない
    for shape in [
        U4 {
            boundary: false,
            ..SAMPLE
        },
        U4 {
            children: true,
            ..SAMPLE
        },
        U4 {
            overall: Some("TB"),
            boundary: false,
            app: Some("LR"),
            children: true,
            parent_in_app: false,
        },
    ] {
        let d = doc(&u4(shape));
        assert!(d.unused().is_empty(), "{:?}", d.unused());
    }
}

#[test]
fn parentless_frame_value_matching_the_outside_has_no_warning() {
    // P9-09: LR の図の LR は並びが外と同じで、warning も出さない。書かない文書と違うのは、
    // 向きを書いた枠の入口の一覧にこの枠が入ることと、枠の入口の側 (左) が 8 から 32 に広がり、
    // 枠の左の辺が親から間隔の 52 に来ること (メンバーは 52 から 84 へ、32 だけ右へ寄る)
    let shape = U4 {
        app: Some("LR"),
        ..SAMPLE
    };
    let d = doc(&u4(shape));
    assert!(d.unused().is_empty(), "{:?}", d.unused());
    let plain = U4 {
        app: None,
        ..SAMPLE
    };
    let (written, unwritten) = (run(&u4(shape)), run(&u4(plain)));
    assert_eq!(written.result.routing.frame_entries.len(), 1);
    assert_eq!(unwritten.result.routing.frame_entries, []);
    for label in ["新機能", "実装", "検索API", "登録API"] {
        assert_eq!(written.rect(label), unwritten.rect(label), "{label}");
    }
    for label in ["一覧画面", "登録画面"] {
        let (rect, before) = (written.rect(label), unwritten.rect(label));
        near(rect.x, before.x + 32.0, &format!("{label} の左"));
        near(rect.y, before.y, &format!("{label} の上"));
    }
}

#[test]
fn parentless_frame_no_warning_without_a_direction_key() {
    for (name, shape) in [
        (
            "枠のある app",
            U4 {
                app: None,
                ..SAMPLE
            },
        ),
        (
            "枠のない app",
            U4 {
                boundary: false,
                app: None,
                ..SAMPLE
            },
        ),
        (
            "図全体も書かない",
            U4 {
                overall: None,
                app: None,
                children: true,
                ..SAMPLE
            },
        ),
    ] {
        assert!(doc(&u4(shape)).unused().is_empty(), "{name}");
    }
}

// ---- 親を含む枠は今までどおり ----

#[test]
fn parentless_frame_frame_with_the_parent_stays_a_range() {
    // 親の 実装 も app に入れると、枠は親を含む。TB の範囲になり 一覧画面 と 登録画面 は左右に並ぶ。warning なし
    let shape = U4 {
        parent_in_app: true,
        ..SAMPLE
    };
    let r = run(&u4(shape));
    side_by_side(&r, "一覧画面", "登録画面");
    for label in ["実装", "一覧画面", "登録画面"] {
        assert_eq!(r.direction(label), Direction::Tb, "{label}");
    }
    assert!(r.doc.unused().is_empty());
    // 枠のないグループでも同じ
    let frameless = run(&u4(U4 {
        boundary: false,
        parent_in_app: true,
        ..SAMPLE
    }));
    side_by_side(&frameless, "一覧画面", "登録画面");
    assert_eq!(frameless.direction("一覧画面"), Direction::Tb);
    assert!(frameless.doc.unused().is_empty());
}

#[test]
fn parentless_frame_u5_nested_frames_keep_their_directions() {
    // q/u5-nested の 画面 (LR) は親の フロントエンド を含み、開発チーム (TB) は 実装 を含む。どちらも範囲のまま
    let r = run(U5_NESTED);
    assert_eq!(r.direction("一覧画面"), Direction::Lr, "画面の枠の中");
    assert_eq!(r.direction("フロントエンド"), Direction::Lr, "画面の枠の根");
    assert_eq!(
        r.direction("バックエンド"),
        Direction::Tb,
        "開発チームの枠の中"
    );
    assert_eq!(r.direction("公開"), Direction::Lr, "図全体");
    stacked(&r, "一覧画面", "登録画面");
    side_by_side(&r, "検索API", "登録API");
    assert!(r.doc.unused().is_empty());
}

#[test]
fn parentless_frame_chained_headings_have_one_root() {
    // chain でつないで 1 つの枠にまとまった 2 つの見出しは、配置上の親子で根が 1 つ (設計) なので親を含む
    let r = run(CHAINED_HEADINGS);
    assert_eq!(r.frame_groups(), ["team"], "1 つの枠にまとまる");
    for label in ["設計", "画面設計", "実装", "一覧画面"] {
        assert_eq!(r.direction(label), Direction::Tb, "{label}");
    }
    side_by_side(&r, "一覧画面", "登録画面");
    assert!(r.doc.unused().is_empty());
}

// ---- 変えない図 ----

#[test]
fn parentless_frame_without_direction_join_or_chain_frames_is_unchanged() {
    // direction も join も chain の枠もない図は 0.14.0 の経路のまま: nodeDirections と集約がなく、枠は描く
    let r = run(&u4(U4 {
        overall: None,
        app: None,
        children: true,
        ..SAMPLE
    }));
    assert!(r.result.node_directions.is_empty());
    assert!(r.result.aggregates.is_empty());
    assert_eq!(r.frame_groups(), ["app"]);
    stacked(&r, "一覧画面", "登録画面");
    assert!(r.doc.unused().is_empty());
}
