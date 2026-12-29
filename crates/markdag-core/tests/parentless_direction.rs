// 親を含まずに兄弟だけを囲む枠も、書いた direction で枠の中を並べる (関門 9/13 の答え b、2026-12-22。4/7 の決定を取り消す)。
// ユーザーの言葉: 「親がいるからこそダイレクションが決められるではなく、グルーピングになっていたら、
// そのグルーピングの中を基準にしてダイレクションができるっていうふうにしましょう」。
// 決まり:
//   - 親を含まない枠 (メンバーのまとまりの根が 2 つ以上) も、箱にできれば書いた向きの範囲にする。兄弟は枠の向きで並ぶ
//     (TB の枠なら左から右、LR の枠なら上から下)。枠の外の兄弟は外の範囲の向きのまま
//   - warning direction-unused の「親を含まない」(Parentless) は出さない。ほかの 3 つの形 (同じメンバーの内側に隠れる、
//     一部だけ重なる、ルートを含む) は今までどおり出す。根が 2 つ以上で箱にできない枠は「一部だけ重なる」の文で出す (AI の既定)
//   - 外の親から枠のメンバーへ入る線は、枠の中の向きに合わせて入る: TB の枠は各メンバーの上の辺から、LR の枠は左の辺から
//   - 枠のないグループ (見えない枠) も同じ決まり (AI の既定。design.md 4.6 の 3 の箱にする条件のまま)
// 線は、端 (PlacedEdge の source / target) と、道筋の点 (points) が文字の矩形に入らないことを見る。
// 期待は座標どうしの関係で書き、px は断定しない (許容 0.5)。
// 入力の Markdown は計画の確認用の見本 (tools/samples/build/ の u4-siblings-frame、u7-nested-frame、u5-same-members、
// u5-root-frame、u16-loose、d004-chain-loose) を写したものと、その変形。
// ノードの大きさは審判の harness と同じ疑似の値 (文字数 x 8 + 16、高さ 20 + 改行 x 14)。
// 関数名は `cargo test -p markdag-core --test parentless_direction` で走り、parentless_direction_ で始める。
use indexmap::IndexMap;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions, PlacedEdge};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Diagnostic, Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect, Severity,
    SourcePosition,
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
            name: "parentless-direction".to_string(),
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

    // CLI と MCP の check と同じ入口 (native::diagnose) の direction-unused
    fn checked(&self) -> Vec<Diagnostic> {
        markdag_core::native::diagnose(&self.source, Default::default())
            .into_iter()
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

    // markdag.direction (図全体) のキーの位置
    fn diagram_key(&self) -> SourcePosition {
        let line = self
            .source
            .lines()
            .position(|line| line == "    direction: TB" || line == "    direction: LR")
            .expect("図全体の direction の行がある");
        SourcePosition {
            line: (line + 1) as u32,
            column: 5,
            length: "direction".len() as u32,
        }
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

    fn outline(&self, group: &str) -> Rect {
        self.result
            .frames
            .iter()
            .find(|entry| entry.frame.group.id == group)
            .unwrap_or_else(|| panic!("枠 {group} がある"))
            .outline
            .unwrap_or_else(|| panic!("枠 {group} の outline がある"))
    }

    // 木の線 source → target
    fn tree_edge(&self, source: &str, target: &str) -> &PlacedEdge {
        let (s, t) = (self.doc.id(source), self.doc.id(target));
        self.result
            .edges
            .iter()
            .find(|placed| placed.edge.source == s && placed.edge.target == t)
            .unwrap_or_else(|| panic!("線 {source} → {target} がある"))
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

fn inside(outer: &Rect, inner: &Rect, what: &str) {
    assert!(
        inner.x >= outer.x - TOL
            && inner.y >= outer.y - TOL
            && right(inner) <= right(outer) + TOL
            && bottom(inner) <= bottom(outer) + TOL,
        "{what}: {inner:?} が {outer:?} の中"
    );
}

// 点が矩形の内側 (辺から TOL より内) にあるか
fn strictly_inside(rect: &Rect, [x, y]: [f64; 2]) -> bool {
    x > rect.x + TOL && x < right(rect) - TOL && y > rect.y + TOL && y < bottom(rect) - TOL
}

// 線の端と道筋の点が、両端でないノードの文字の矩形 (配置の矩形。下線は下の辺) の内側に入らない
fn edge_points_avoid_text(run: &Run, placed: &PlacedEdge, what: &str) {
    let mut points = vec![placed.source, placed.target];
    if let Some(route) = &placed.points {
        points.extend(route.iter().copied());
    }
    for (id, rect) in &run.result.rects {
        if *id == placed.edge.source || *id == placed.edge.target {
            continue;
        }
        for point in &points {
            assert!(
                !strictly_inside(rect, *point),
                "{what}: 線の点 {point:?} が {} の文字の矩形 {rect:?} の中",
                run.doc.labels[id]
            );
        }
    }
}

// TB の枠のメンバーへ入る線: 終点はメンバーの上の辺 (x は左右の辺の間)
fn enters_from_top(run: &Run, source: &str, member: &str) {
    let placed = run.tree_edge(source, member);
    let rect = run.rect(member);
    let [x, y] = placed.target;
    near(
        y,
        rect.y,
        &format!("{source} → {member} の終点は {member} の上の辺"),
    );
    assert!(
        x >= rect.x - TOL && x <= right(&rect) + TOL,
        "{source} → {member} の終点の x {x} は {member} の左右の辺の間 ({} .. {})",
        rect.x,
        right(&rect)
    );
    edge_points_avoid_text(run, placed, &format!("{source} → {member}"));
}

// LR の枠のメンバーへ入る線: 終点はメンバーの左の辺 (y は上の辺と下線の間)
fn enters_from_left(run: &Run, source: &str, member: &str) {
    let placed = run.tree_edge(source, member);
    let rect = run.rect(member);
    let [x, y] = placed.target;
    near(
        x,
        rect.x,
        &format!("{source} → {member} の終点は {member} の左の辺"),
    );
    assert!(
        y >= rect.y - TOL && y <= bottom(&rect) + TOL,
        "{source} → {member} の終点の y {y} は {member} の上の辺と下線の間 ({} .. {})",
        rect.y,
        bottom(&rect)
    );
    edge_points_avoid_text(run, placed, &format!("{source} → {member}"));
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
}

const SAMPLE: U4 = U4 {
    overall: Some("LR"),
    boundary: true,
    app: Some("TB"),
    children: false,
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

## 実装
### 一覧画面 %app
{list}### 登録画面 %app
{form}### 検索API
### 登録API
"
    )
}

// q/u7-nested-frame (tools/samples/build/u7-nested-frame.md) の写し。画面チーム (LR) は 設計 の子の 画面設計 と 画面遷移 だけを囲む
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
            color: \"#3B7DD8\"
            boundary: true
        team:
            label: 画面チーム
            color: \"#E0A100\"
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

// q/u5-same-members の写し (ineffective_direction.rs と同じ)。phase は内側の owner に隠れる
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

// q/u5-root-frame の写し。ルートを含む all (LR) が図全体の TB を隠す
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

// q/d004-chain-loose の写し。back は front と 実装 を一部共有して箱にできない (根は 実装 の 1 つ)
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

// q/u16-loose の写し。b は a と Y を一部共有して箱にできず、根は Y と Z の 2 つ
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

fn hidden_message(group: &str, inner: &str) -> String {
    format!(
        "グループ「{group}」はグループ「{inner}」と同じメンバーを囲み、内側の「{inner}」の向きで並ぶので、direction は使われません"
    )
}

fn root_message(group: &str, direction: &str) -> String {
    format!(
        "図全体の direction は使われません。グループ「{group}」がルートを含んですべてのノードを囲み、その向き ({direction}) で並びます"
    )
}

fn loose_message(group: &str) -> String {
    format!(
        "グループ「{group}」はほかのグループとメンバーの一部だけが重なるので、1 つのかたまりに並べられず、direction は使われません。メンバーは外の向きで並びます"
    )
}

// ---- q/u4-siblings-frame: 兄弟は枠の向きで並ぶ ----

#[test]
fn parentless_direction_u4_members_line_up_side_by_side_inside_the_frame() {
    // TB の枠の中: 一覧画面 と 登録画面 は上がそろい、左から右に並ぶ。どちらも枠の中
    let r = run(&u4(SAMPLE));
    assert_eq!(r.frame_groups(), ["app"], "アプリ担当の枠を描く");
    side_by_side(&r, "一覧画面", "登録画面");
    let app = r.outline("app");
    inside(&app, &r.rect("一覧画面"), "一覧画面 は枠 app の中");
    inside(&app, &r.rect("登録画面"), "登録画面 は枠 app の中");
    assert!(app.x >= right(&r.rect("実装")) - TOL, "枠 app は 実装 の右");
}

#[test]
fn parentless_direction_u4_outside_siblings_keep_the_outer_lr_column() {
    // 枠の外の 検索API と 登録API は外の LR のまま: 枠 app の下に上下に並び (左がそろう)、実装 の右
    let r = run(&u4(SAMPLE));
    let app = r.outline("app");
    let search = r.rect("検索API");
    assert!(
        search.y >= bottom(&app) - TOL,
        "検索API は枠 app の下 ({} < {})",
        search.y,
        bottom(&app)
    );
    assert!(
        search.x < right(&app) && right(&search) > app.x,
        "検索API は枠 app と同じ列 (左右の区間が重なる)"
    );
    stacked(&r, "検索API", "登録API");
    assert!(
        search.x >= right(&r.rect("実装")) - TOL,
        "検索API は 実装 の右"
    );
}

#[test]
fn parentless_direction_u4_node_directions() {
    let r = run(&u4(SAMPLE));
    for label in ["一覧画面", "登録画面"] {
        assert_eq!(
            r.direction(label),
            Direction::Tb,
            "{label} は枠 app (TB) の中"
        );
    }
    for label in ["実装", "検索API", "登録API", "新機能"] {
        assert_eq!(r.direction(label), Direction::Lr, "{label} は図全体 (LR)");
    }
}

#[test]
fn parentless_direction_u4_direction_is_used() {
    // 書いた TB が効くので、direction の行を消した文書とは配置が違う
    let written = run(&u4(SAMPLE));
    let plain = run(&u4(U4 {
        app: None,
        ..SAMPLE
    }));
    assert_ne!(written.result.rects, plain.result.rects);
}

#[test]
fn parentless_direction_u4_descendants_follow_the_frame_direction() {
    // メンバーの子孫も枠の向き (TB): 子は親の下に、左から右に並ぶ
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
    for label in ["一覧画面", "登録画面", "一覧の表", "絞り込み", "入力欄"] {
        assert_eq!(r.direction(label), Direction::Tb, "{label}");
    }
}

#[test]
fn parentless_direction_tb_diagram_with_an_lr_frame_stacks_members_in_the_frame() {
    // 図全体が TB、親を含まない枠に LR: 一覧画面 と 登録画面 は枠の中で上下に並び、検索API と 登録API は外の TB で枠の右に左右に並ぶ
    let r = run(&u4(U4 {
        overall: Some("TB"),
        app: Some("LR"),
        ..SAMPLE
    }));
    stacked(&r, "一覧画面", "登録画面");
    let app = r.outline("app");
    inside(&app, &r.rect("一覧画面"), "一覧画面 は枠 app の中");
    inside(&app, &r.rect("登録画面"), "登録画面 は枠 app の中");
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
    for label in ["一覧画面", "登録画面"] {
        assert_eq!(r.direction(label), Direction::Lr, "{label}");
    }
    for label in ["実装", "検索API"] {
        assert_eq!(r.direction(label), Direction::Tb, "{label}");
    }
}

#[test]
fn parentless_direction_frameless_group_lines_up_in_its_direction_too() {
    // AI の既定: 枠のないグループ (見えない枠) も、根が同じ親の下で隣り合えば範囲にする (design.md 4.6 の 3 のまま)。
    // 枠は描かない。LR の図の TB と、TB の図の LR
    for (overall, app, inner) in [("LR", "TB", Direction::Tb), ("TB", "LR", Direction::Lr)] {
        let r = run(&u4(U4 {
            overall: Some(overall),
            boundary: false,
            app: Some(app),
            children: false,
        }));
        let name = format!("{overall} の図の {app}");
        assert!(r.frame_groups().is_empty(), "{name}: 枠を描かない");
        for label in ["一覧画面", "登録画面"] {
            assert_eq!(r.direction(label), inner, "{name}: {label}");
        }
        if inner == Direction::Tb {
            side_by_side(&r, "一覧画面", "登録画面");
        } else {
            stacked(&r, "一覧画面", "登録画面");
        }
        assert!(r.doc.unused().is_empty(), "{name}: warning なし");
    }
}

#[test]
fn parentless_direction_same_direction_as_outside_only_widens_the_entry_side() {
    // LR の図の親を含まない枠に LR: 並びは外と同じで、warning なし。direction の行を消した文書と違うのは、
    // 向きを書いた枠の入口の一覧にこの枠が入ることと、枠の入口の側 (左) が 8 から 32 に広がること。
    // 枠は箱として並ぶので、枠の左の辺が親の右の端から間隔の 52、メンバーがそこから 32 の 84 に来る
    // (消した文書ではメンバーが 52)。メンバーと枠の右の辺は 32 だけ右へ寄る
    let shape = U4 {
        app: Some("LR"),
        ..SAMPLE
    };
    let r = run(&u4(shape));
    stacked(&r, "一覧画面", "登録画面");
    assert!(r.doc.unused().is_empty());
    let plain = run(&u4(U4 {
        app: None,
        ..SAMPLE
    }));
    let entries = &r.result.routing.frame_entries;
    assert_eq!(entries.len(), 1);
    assert_eq!(plain.result.routing.frame_entries, []);
    assert_eq!(r.result.graph, plain.result.graph);
    assert_eq!(r.result.rects.len(), plain.result.rects.len());
    let members = ["一覧画面", "登録画面"].map(|label| r.doc.id(label));
    for (id, rect) in &r.result.rects {
        let shift = if members.contains(id) { 32.0 } else { 0.0 };
        let before = plain.result.rects[id];
        near(rect.x, before.x + shift, &format!("ノード {id} の左"));
        near(rect.y, before.y, &format!("ノード {id} の上"));
        assert_eq!((rect.width, rect.height), (before.width, before.height));
    }
    let (frame, before) = (r.outline("app"), plain.outline("app"));
    near(frame.x, right(&r.rect("実装")) + 52.0, "枠の左の辺");
    near(r.rect("一覧画面").x - frame.x, 32.0, "枠の入口の帯");
    near(right(&frame), right(&before) + 32.0, "枠の右の辺");
    near(frame.y, before.y, "枠の上の辺");
    near(frame.height, before.height, "枠の高さ");
}

// ---- q/u7-nested-frame: 画面チームの LR が効く ----

#[test]
fn parentless_direction_u7_nested_frame_lr_takes_effect() {
    // 画面チーム (LR) は 画面設計 と 画面遷移 だけを囲む。枠の中で上下に並び (左がそろう)、
    // 枠の外の API設計 は設計部 (図全体の TB を継ぐ) の中で枠の右に並ぶ
    let r = run(U7_NESTED_FRAME);
    assert_eq!(r.frame_groups(), ["dept", "team"]);
    stacked(&r, "画面設計", "画面遷移");
    let team = r.outline("team");
    inside(&team, &r.rect("画面設計"), "画面設計 は画面チームの中");
    inside(&team, &r.rect("画面遷移"), "画面遷移 は画面チームの中");
    let api = r.rect("API設計");
    assert!(
        api.x >= right(&team) - TOL,
        "API設計 は画面チームの右 ({} < {})",
        api.x,
        right(&team)
    );
    for label in ["画面設計", "画面遷移"] {
        assert_eq!(r.direction(label), Direction::Lr, "{label}");
    }
    for label in ["設計", "API設計", "実装"] {
        assert_eq!(r.direction(label), Direction::Tb, "{label}");
    }
}

// ---- warning ----

#[test]
fn parentless_direction_no_parentless_warning() {
    // 親を含まない枠の direction には warning を出さない (枠のある / ない、子のある形、外と同じ値、q/u7-nested-frame)
    let cases = [
        ("q/u4-siblings-frame", u4(SAMPLE)),
        (
            "枠のないグループ",
            u4(U4 {
                boundary: false,
                ..SAMPLE
            }),
        ),
        (
            "子のある形",
            u4(U4 {
                children: true,
                ..SAMPLE
            }),
        ),
        (
            "TB の図の LR の枠",
            u4(U4 {
                overall: Some("TB"),
                app: Some("LR"),
                ..SAMPLE
            }),
        ),
        (
            "外と同じ値",
            u4(U4 {
                app: Some("LR"),
                ..SAMPLE
            }),
        ),
        ("q/u7-nested-frame", U7_NESTED_FRAME.to_string()),
    ];
    for (name, source) in cases {
        let d = doc(&source);
        assert!(d.unused().is_empty(), "{name}: {:?}", d.unused());
        assert!(
            d.checked().is_empty(),
            "{name}: check の入口でも出ない: {:?}",
            d.checked()
        );
        assert!(
            d.diagnostics
                .iter()
                .all(|item| !item.message.contains("親を含まない")),
            "{name}: 「親を含まない」の文がない"
        );
    }
}

#[test]
fn parentless_direction_same_members_still_warns() {
    // 同じメンバーの内側の枠に隠れる外側の枠 (q/u5-same-members の phase) は今までどおり
    let d = doc(SAME_MEMBERS);
    let unused = d.unused();
    assert_eq!(unused.len(), 1, "{unused:?}");
    assert_eq!(unused[0].severity, Severity::Warning);
    assert_eq!(unused[0].message, hidden_message("phase", "owner"));
    assert_eq!(unused[0].at, Some(d.group_key("phase")));
}

#[test]
fn parentless_direction_root_frame_still_warns() {
    // ルートを含む枠に隠れる図全体の direction (q/u5-root-frame) は今までどおり
    let d = doc(ROOT_FRAME);
    let unused = d.unused();
    assert_eq!(unused.len(), 1, "{unused:?}");
    assert_eq!(unused[0].message, root_message("all", "LR"));
    assert_eq!(unused[0].at, Some(d.diagram_key()));
}

#[test]
fn parentless_direction_partly_overlapping_frame_still_warns() {
    // 一部だけ重なる枠 (q/d004-chain-loose の back、根は 1 つ) は今までどおり
    let d = doc(D004);
    let unused = d.unused();
    assert_eq!(unused.len(), 1, "{unused:?}");
    assert_eq!(unused[0].message, loose_message("back"));
    assert_eq!(unused[0].at, Some(d.group_key("back")));
}

#[test]
fn parentless_direction_partly_overlapping_frame_with_two_roots_warns_as_loose() {
    // AI の既定: q/u16-loose の b (根は Y と Z の 2 つで、a と一部だけ重なり箱にできない) は、
    // 「親を含まない」の文がなくなったので「一部だけ重なる」の文で 1 件。向きはどの値でも効かない
    let d = doc(U16_LOOSE);
    let unused = d.unused();
    assert_eq!(unused.len(), 1, "{unused:?}");
    assert_eq!(unused[0].message, loose_message("b"));
    assert_eq!(unused[0].at, Some(d.group_key("b")));
    let r = run(U16_LOOSE);
    for label in ["Y", "Z", "y1", "z1"] {
        assert_eq!(r.direction(label), Direction::Tb, "{label} は外の TB");
    }
}

// ---- 外の親から枠のメンバーへ入る線 ----

#[test]
fn parentless_direction_u4_edges_enter_tb_frame_members_from_the_top() {
    // 実装 → 一覧画面、実装 → 登録画面 は各メンバーの上の辺から入る (前の実装の左から下線へ入る形にしない)
    let r = run(&u4(SAMPLE));
    enters_from_top(&r, "実装", "一覧画面");
    enters_from_top(&r, "実装", "登録画面");
    // 枠の外の兄弟へは今までどおり LR の線 (終点は左下の角)
    let search = r.tree_edge("実装", "検索API");
    near(
        search.target[0],
        r.rect("検索API").x,
        "実装 → 検索API の終点は左の辺",
    );
    near(
        search.target[1],
        bottom(&r.rect("検索API")),
        "実装 → 検索API の終点は下の辺",
    );
}

#[test]
fn parentless_direction_frameless_tb_group_edges_enter_from_the_top() {
    // AI の既定: 枠のないグループでも同じ (見えない枠の TB の範囲の兄弟へは上の辺から入る)
    let r = run(&u4(U4 {
        boundary: false,
        ..SAMPLE
    }));
    enters_from_top(&r, "実装", "一覧画面");
    enters_from_top(&r, "実装", "登録画面");
}

#[test]
fn parentless_direction_lr_frame_edges_enter_members_from_the_left() {
    // TB の図の LR の枠 (u4 の変形) と q/u7-nested-frame: 外の親からメンバーへの線は各メンバーの左の辺から入る
    let r = run(&u4(U4 {
        overall: Some("TB"),
        app: Some("LR"),
        ..SAMPLE
    }));
    enters_from_left(&r, "実装", "一覧画面");
    enters_from_left(&r, "実装", "登録画面");
    let u7 = run(U7_NESTED_FRAME);
    enters_from_left(&u7, "設計", "画面設計");
    enters_from_left(&u7, "設計", "画面遷移");
}

#[test]
fn parentless_direction_member_children_edges_follow_the_frame_direction() {
    // メンバーから子への線は枠の向き (TB): 始点は下線の中央 (開閉の丸を持つので丸の下の端。design.md 7.1)、終点は子の上の辺
    let r = run(&u4(U4 {
        children: true,
        ..SAMPLE
    }));
    let placed = r.tree_edge("一覧画面", "一覧の表");
    let (parent, child) = (r.rect("一覧画面"), r.rect("一覧の表"));
    assert!(
        placed.source[1] >= bottom(&parent) - TOL && placed.source[1] < child.y,
        "始点は 一覧画面 の下線から下 ({})",
        placed.source[1]
    );
    assert!(
        placed.source[0] > parent.x && placed.source[0] < right(&parent),
        "始点は 一覧画面 の下線の中 (右端でない)"
    );
    near(placed.target[1], child.y, "終点は 一覧の表 の上の辺");
    assert_eq!(placed.direction, Some(Direction::Tb));
}
