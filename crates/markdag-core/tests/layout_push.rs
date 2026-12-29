// 線が逆へ戻らずに着けない行き先を、進む向きへ送る計算の確かめ。
//   - 行き先の端は、ふさいでいる行の終わりの端 + 親と子の間隔 (左から右 52、上から下 40) ちょうどになる
//   - 送るのは行き先だけで、その子は一緒に動く。枠の中の行き先でも枠の頭は動かず、枠が右へ広がる
//   - 着ける図は、送る計算がないときと同じ場所になる
// 期待は決まりから手で計算して書く。ノードの大きさは、幅が 1 字 16、高さが 20 で、箱はその左右に 8 ずつ広い。
// 深さ 3 のノードが並ぶときの、行から行までは 26.375 (高さ 20、間隔 5、下線の太さ 1.375)
use indexmap::IndexMap;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions, layout_graph};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document, route_document};
use markdag_core::layout::project::{VisibleEdgeKind, project};
use markdag_core::layout::routing::{RoutedLine, RoutingInput};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect,
};

const TOL: f64 = 0.01;
// 親と子の間隔
const GAP_RIGHT: f64 = 52.0;
const GAP_DOWN: f64 = 40.0;
// 入れ子でない枠の、左右の余白
const PAD: f64 = 8.0;

// ---- 入力の組み立て ----

struct Doc {
    input: LayoutInput,
    groups: Vec<GroupDef>,
    groups_of: IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
}

// heights にないノードの高さは 20
fn doc_with(source: &str, heights: &[(&str, f64)]) -> Doc {
    let parsed = parse_document(source);
    let model = build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    );
    assert!(model.diagnostics.is_empty(), "{:?}", model.diagnostics);
    let nodes = parsed
        .nodes
        .iter()
        .map(|node| LayoutInputNode {
            id: node.id,
            label: node.ref_text.clone(),
            width: node.ref_text.chars().count() as f64 * 16.0,
            height: heights
                .iter()
                .find(|(label, _)| *label == node.ref_text)
                .map_or(20.0, |&(_, height)| height),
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
            name: "routing-push".to_string(),
            nodes,
            tree_edges,
            relations: model.relations.clone(),
            suppress_root_line: model.suppress_root_line.clone(),
            folded: Vec::new(),
        },
        groups: model.groups.clone(),
        groups_of: model.groups_of.clone(),
        direction: model.direction,
    }
}

fn doc(source: &str) -> Doc {
    doc_with(source, &[])
}

impl Doc {
    fn options(&self) -> LayoutOptions {
        LayoutOptions {
            direction: self.direction,
            ..LAYOUT_DEFAULTS
        }
    }

    fn lay(self) -> Laid {
        let result = layout_document(
            &self.input,
            &self.groups,
            &self.groups_of,
            Some(self.options()),
            None,
        )
        .expect("配置できる");
        Laid { doc: self, result }
    }

    fn id(&self, label: &str) -> u32 {
        let mut found = self.input.nodes.iter().filter(|node| node.label == label);
        let node = found.next().unwrap_or_else(|| panic!("「{label}」がある"));
        assert!(found.next().is_none(), "「{label}」が 1 つだけ");
        node.id
    }
}

struct Laid {
    doc: Doc,
    result: LayoutDocumentResult,
}

impl Laid {
    fn rect(&self, label: &str) -> Rect {
        self.result.rects[&self.doc.id(label)]
    }

    fn left(&self, label: &str) -> f64 {
        self.rect(label).x
    }

    fn right(&self, label: &str) -> f64 {
        let rect = self.rect(label);
        rect.x + rect.width
    }

    fn outline(&self, group: &str) -> Rect {
        let mut found = self
            .result
            .frames
            .iter()
            .filter(|frame| frame.frame.group.id == group);
        let frame = found
            .next()
            .unwrap_or_else(|| panic!("枠「{group}」がある"));
        assert!(found.next().is_none(), "枠「{group}」が 1 つだけ");
        frame.outline.expect("枠の矩形がある")
    }

    fn line(&self, source: &str, target: &str) -> &RoutedLine {
        let (source, target) = (self.doc.id(source), self.doc.id(target));
        let edges = &self.result.graph.edges;
        self.result
            .routing
            .lines
            .iter()
            .find(|line| {
                line.edge.is_some_and(|index| {
                    let edge = &edges[index];
                    edge.kind != VisibleEdgeKind::Tree
                        && edge.source == source
                        && edge.target == target
                })
            })
            .expect("線がある")
    }

    fn pushed(&self) -> usize {
        assert!(!self.result.routing.stats.hit_limit, "上限に当たらない");
        self.result.routing.stats.pushed
    }
}

fn assert_near(actual: f64, expected: f64, what: &str) {
    assert!(
        (actual - expected).abs() < TOL,
        "{what}: {actual} が {expected}"
    );
}

fn assert_not_going_left(line: &RoutedLine) {
    for pair in line.points.windows(2) {
        assert!(
            pair[1][0] >= pair[0][0] - TOL,
            "左へ戻らない: {:?}",
            line.points
        );
    }
}

// ---- 向きも枠もない図 ----

const PUSHED: &str = "\
---
markdag:
    relations:
        depends:
            - 調べる --> 片付け
---

# 引っ越し

## 準備
- 調べる
- 新しい住所を知らせる
- 箱を買う

## 当日
- 荷物を運ぶ
- 片付け
";

#[test]
fn target_moves_right_of_the_row_in_the_way() {
    let laid = doc(PUSHED).lay();
    assert_near(
        laid.left("片付け"),
        laid.right("新しい住所を知らせる") + GAP_RIGHT,
        "片付けの左",
    );
    assert_eq!(laid.pushed(), 1);
    let line = laid.line("調べる", "片付け");
    assert!(!line.forced && !line.back, "{line:?}");
    assert!(line.points.len() <= 4, "{:?}", line.points);
    assert_not_going_left(line);
}

#[test]
fn acceptance_example_moves_the_target_and_its_children() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../testdata/acceptance/gui-editor/screen/keys-add-sibling-mac/after-above.md"
    );
    let written = std::fs::read_to_string(path).expect("例がある");
    let laid = doc(&written).lay();
    assert_near(
        laid.left("片付け"),
        laid.right("新しいノード") + GAP_RIGHT,
        "片付けの左",
    );
    let line = laid.line("調べる", "片付け");
    assert!(!line.forced && !line.back, "{line:?}");
    assert!(line.points.len() <= 4, "{:?}", line.points);
    assert_not_going_left(line);

    let with_child = format!("{}\n    - 箱をほどく\n", written.trim_end());
    let laid = doc(&with_child).lay();
    assert_near(
        laid.left("片付け"),
        laid.right("新しいノード") + GAP_RIGHT,
        "片付けの左",
    );
    assert_near(
        laid.left("箱をほどく"),
        laid.right("片付け") + GAP_RIGHT,
        "子の左",
    );
}

const STEPS: &str = "\
---
markdag:
    relations:
        chain:
            - 画面の絵 --> 一覧の画面
            - 項目の一覧 --> 登録の画面
---

# 予約サイト

## 設計
### 画面の絵
### 項目の一覧

## 実装
### 一覧の画面
### 登録の画面
### 検索の画面
";

// 着ける線だけの図は、送る計算のない配置の関数と、1 ビットも違わない
#[test]
fn reachable_targets_stay_where_they_are() {
    let doc = doc(STEPS);
    let graph = project(&doc.input).expect("射影できる");
    let plain = layout_graph(&graph, Some(doc.options())).expect("配置できる");
    let laid = doc.lay();
    assert_eq!(laid.pushed(), 0);
    let rects: IndexMap<u32, Rect> = plain
        .nodes
        .iter()
        .map(|(&id, placed)| (id, placed.rect))
        .collect();
    assert_eq!(laid.result.rects, rects);
    assert_eq!(laid.result.bounds, plain.bounds);
    assert_eq!(laid.result.planned_x, plain.planned_x);
}

// 下の行とのすき間へ下りる道だけが残る形。列の間 (376〜428) を下り、違う親の行の間を通って、荷物の行の右を下りる
const DESCENDING: &str = "\
---
markdag:
    relations:
        depends:
            - 調べる --> 片付け
---
# 計画
## 準備
### 調べる
### 新しい住所を知らせる
#### 引っ越し先の役所と銀行と保険の窓口へ順番に届けを出す
### 荷物を部屋ごとに分けて箱に詰める
## 当日
### 片付け
";

#[test]
fn path_may_go_through_the_space_between_rows() {
    let laid = doc(DESCENDING).lay();
    assert_near(
        laid.right("荷物を部屋ごとに分けて箱に詰める"),
        472.0,
        "荷物の右",
    );
    assert_near(laid.left("片付け"), 524.0, "片付けの左");
    assert_eq!(laid.pushed(), 1);
}

#[test]
fn path_between_rows_is_drawn_without_giving_up() {
    let laid = doc(DESCENDING).lay();
    assert_eq!(laid.result.routing.stats.forced, 0);
    assert_not_going_left(laid.line("調べる", "片付け"));
}

// ---- 止まること、行き過ぎないこと ----

// 行き先の 1 つ目の子の行は、行き先の題の高さにかかる。子は行き先と一緒に動くので、ふさぐ物に数えない。
// 数えると、子の右 (432 + 96 = 528) + 52 まで動く
#[test]
fn children_of_the_target_are_not_in_the_way() {
    let laid = doc("\
---
markdag:
    relations:
        depends:
            - 調べる --> 片付け
---
# 計画
## 準備
- 調べる
- 新しい住所を役所と銀行へ知らせる
## 当日
- 片付け
    - 箱をほどく
    - 荷札をはがす
")
    .lay();
    let row = laid.right("新しい住所を役所と銀行へ知らせる");
    assert_near(row, 472.0, "ふさぐ行の右");
    assert_near(laid.left("片付け"), row + GAP_RIGHT, "片付けの左");
    assert_near(
        laid.left("箱をほどく"),
        laid.right("片付け") + GAP_RIGHT,
        "子の左",
    );
    assert_eq!(laid.pushed(), 1);
}

// ふさぐ行が、行き先の後ろに続くノードでも止まる (行き先を送ると、ふさぐ行も右へ動く)
#[test]
fn stops_when_the_row_in_the_way_follows_the_target() {
    let laid = doc("\
---
markdag:
    relations:
        depends:
            - 調べる --> 片付け
            - 片付け --> 鍵を返す
---
# 計画
## 準備
- 調べる
- 新しい住所を役所と銀行へ知らせる
- 鍵を返す
## 当日
- 片付け
")
    .lay();
    assert!(laid.pushed() >= 1);
    let row = laid.right("新しい住所を役所と銀行へ知らせる");
    assert!(laid.left("片付け") >= row + GAP_RIGHT - TOL);
    assert_near(
        laid.left("鍵を返す"),
        laid.right("片付け") + GAP_RIGHT,
        "後ろに続くノードの左",
    );
}

// 行き先「片付け」と、その親「当日の作業」を同じ回に送る。片付けをふさぐ行は親と一緒に動くので、もう 1 回送る。
// 2 回の px を足すと行き過ぎる
#[test]
fn target_and_its_ancestor_do_not_overshoot() {
    let laid = doc("\
---
markdag:
    relations:
        depends:
            - 調べる --> 当日の作業
            - 役所と銀行と保険と学校と水道と電気の窓口に書いた届けを出す --> 片付け
---
# 計画
## 手続き
- 役所と銀行と保険と学校と水道と電気の窓口に書いた届けを出す
## 準備
- 調べる
- 新しい住所を知らせる
## 当日
- 当日の作業
    - 荷物
        - 部屋ごとに分けて箱に詰めて札を付けて積む
    - 片付け
")
    .lay();
    assert_near(
        laid.left("当日の作業"),
        laid.right("新しい住所を知らせる") + GAP_RIGHT,
        "親の左",
    );
    assert_near(
        laid.left("片付け"),
        laid.right("部屋ごとに分けて箱に詰めて札を付けて積む") + GAP_RIGHT,
        "片付けの左",
    );
    assert_eq!(laid.pushed(), 2);
}

// 送った行と一緒に動くノードは、並べ直してから調べる。「片付け」をふさいでいた長い行が、親と一緒に右へ動くと、
// 出口の先 660 から、荷物の右 624 + 5 と長い行の左 676 − 5 の間を下りられる。片付けは線の制約の 648 + 52 = 700 のまま
#[test]
fn target_inside_a_pushed_row_is_checked_again() {
    let laid = doc("\
---
markdag:
    relations:
        depends:
            - 調べる --> 当日の作業
            - 役所と銀行と保険と学校と水道と電気の窓口に届けを出す --> 片付け
---
# 計画
## 手続き
- 役所と銀行と保険と学校と水道と電気の窓口に届けを出す
## 準備
- 調べる
- 新しい住所を知らせる
## 当日
- 当日の作業
    - 荷物
        - 部屋ごとに分けて箱に詰めて札を付けて積む
    - 片付け
")
    .lay();
    assert_near(laid.left("当日の作業"), 428.0, "親の左");
    assert_near(laid.right("荷物"), 624.0, "荷物の右");
    assert_near(
        laid.left("部屋ごとに分けて箱に詰めて札を付けて積む"),
        676.0,
        "長い行の左",
    );
    assert_near(laid.left("片付け"), 700.0, "片付けの左");
    assert_eq!(laid.pushed(), 1);
}

// 枠の外の行にふさがれた線と、枠の中の長い行 (348 から 540) にもふさがれた線が 1 本ずつ。長い行も同じ回に動くので、
// もう 1 本は並べ直してから調べる。先に送ると、長い行の動く前の右の端 540 + 52 まで行き過ぎる
#[test]
fn target_behind_a_pushed_row_is_checked_again() {
    let laid = doc("\
---
markdag:
    relations:
        depends:
            - 予約の項目 --> 本番に出して様子を見る
            - 画面の絵 --> 案内を書く
    groups:
        ops:
            boundary: true
---
# 計画
## 設計
### 画面の絵
### 予約の項目
## 一覧と登録の画面を作ってから試しに触ってみる
## 公開 %ops
### 本番に出して様子を見る
### 案内を書く
")
    .lay();
    // 設計の右 148 + 52 が、2 つの始点の左。予約の項目の右 296 + 52 = 348 が、送る前の本番に出して様子を見るの左
    let row = laid.right("一覧と登録の画面を作ってから試しに触ってみる");
    assert_near(row, 468.0, "間の行の右");
    assert_near(
        laid.left("本番に出して様子を見る"),
        row + GAP_RIGHT,
        "本番に出して様子を見るの左",
    );
    assert_near(laid.left("案内を書く"), row + GAP_RIGHT, "案内を書くの左");
    assert_near(laid.left("公開"), 52.0 + 48.0, "公開の左");
    assert_eq!(laid.pushed(), 2);
}

// ---- 枠 ----

// 向きの範囲ごとに並べる経路へ入れるための、離れた所の枠。上の行の左右の場所は変えない
const ELSEWHERE_GROUP: &str = "        after:\n            direction: TB\n";
const ELSEWHERE_ROWS: &str = "## あと %after\n### 鍵\n### 手紙\n";

// 「当日」の枠と、枠の中の「片付け」へ入る線が 1 本ある図。by_range なら、向きの範囲ごとに並べる
fn framed(body: &str, by_range: bool) -> Laid {
    let (group, rows) = if by_range {
        (ELSEWHERE_GROUP, ELSEWHERE_ROWS)
    } else {
        ("", "")
    };
    let laid = doc(&format!(
        "---
markdag:
    relations:
        depends:
            - 調べる --> 片付け
    groups:
        day:
            boundary: true
{group}---
{body}{rows}"
    ))
    .lay();
    assert_eq!(laid.result.node_directions.is_empty(), !by_range);
    laid
}

// ふさぐ物が行き先と同じ枠の中にいれば、枠の中で行き先だけが動く。枠ごと動かすと、差が縮まらず終わらない
#[test]
fn row_in_the_same_frame_moves_only_the_target() {
    let laid = framed(
        "\
# 計画
## 準備
### 調べる
## 当日 %day
### 荷物を部屋ごとに運ぶ
### 掃除
#### 片付け
### 鍵を大家さんに返して挨拶する
",
        false,
    );
    assert_eq!(laid.pushed(), 1);
    assert_near(laid.right("荷物を部屋ごとに運ぶ"), 376.0, "荷物の右");
    assert_near(laid.left("片付け"), 428.0, "片付けの左");
    let outline = laid.outline("day");
    assert_near(outline.x, 100.0 - PAD, "枠の左");
    assert_near(
        outline.x + outline.width,
        laid.right("片付け") + PAD,
        "枠の右",
    );
}

// 範囲ごとに並べる図では、枠ごと始点の右に置かれる (枠の左の辺 264 + 52 = 316)。枠の中へは、当日と荷物の間から下りられるので、
// そこを上の行でふさぐ。上の行の右 472 + 5 は荷物 (424 から 600) の中なので、荷物の右を下りるしかない
#[test]
fn row_in_the_same_frame_moves_only_the_target_by_range() {
    let laid = framed(
        "\
# 計画
## 準備
### 調べる
### 新しい住所を役所と銀行へ知らせる
## 当日 %day
### 荷物を部屋ごとに運ぶ
### 掃除
#### 片付け
",
        true,
    );
    assert_eq!(laid.pushed(), 1);
    assert_near(
        laid.right("新しい住所を役所と銀行へ知らせる"),
        472.0,
        "上の行の右",
    );
    assert_near(laid.right("荷物を部屋ごとに運ぶ"), 600.0, "荷物の右");
    assert_near(laid.left("片付け"), 652.0, "片付けの左");
    let outline = laid.outline("day");
    assert_near(outline.x, 316.0, "枠の左");
    assert_near(laid.left("当日"), 316.0 + PAD, "当日の左");
    assert_near(
        outline.x + outline.width,
        laid.right("片付け") + PAD,
        "枠の右",
    );
}

// ふさぐ物が枠の外でも、動くのは行き先だけ。枠の頭の左はほかの行とそろったままで、枠が右へ広がる
#[test]
fn row_outside_widens_the_frame() {
    let body = "\
# 計画
## 準備
### 調べる
### 新しい住所を知らせる
#### 引っ越し先の役所と銀行と保険の窓口へ順番に届けを出す
### 荷物を部屋ごとに分けて箱に詰める
## 当日 %day
### 片付け
";
    // 当日の左。範囲のない図では、準備と同じ 100。範囲ごとの図では、線の制約が枠ごと効くので、調べるの右 264 + 52 に枠の余白を足した所
    for (by_range, root) in [(false, 100.0), (true, 316.0 + PAD)] {
        let laid = framed(body, by_range);
        let way = if by_range {
            "範囲ごと"
        } else {
            "範囲なし"
        };
        assert_near(laid.left("片付け"), 524.0, way);
        assert_near(laid.left("当日"), root, way);
        let outline = laid.outline("day");
        assert_near(laid.left("当日") - outline.x, PAD, way);
        assert_near(outline.x + outline.width - laid.right("片付け"), PAD, way);
        assert_eq!(laid.pushed(), 1, "{way}");
    }
}

// 枠を出た先の仕事が、同じ枠の中の行き先へ戻ってくる図。ふさぐ行も始点も枠の根のあとに続くので、枠ごと送ると一緒に動いて、
// 何回送っても着けない。枠の中の行き先だけを送る
#[test]
fn frame_that_carries_the_row_in_the_way_stays() {
    let laid = doc("\
---
markdag:
    relations:
        depends:
            - 設計 --> 確認
            - 確認 --> 荷物を部屋ごとに運ぶ
            - 確認 --> 相談
            - 相談 --> 仕上げ
    groups:
        dev:
            boundary: true
---
# 計画
## 設計 %dev
### 仕上げ %dev
## 荷物を部屋ごとに運ぶ
## 確認
## 相談
")
    .lay();
    assert!(!laid.result.routing.stats.hit_limit);
    assert_eq!(laid.pushed(), 1);
    // 設計 100 から 148、確認 200 から 248、荷物を部屋ごとに運ぶ 300 から 476
    assert_near(laid.left("設計"), 100.0, "設計の左");
    assert_near(laid.right("荷物を部屋ごとに運ぶ"), 476.0, "間の行の右");
    assert_near(laid.left("仕上げ"), 528.0, "仕上げの左");
}

// 上から下の枠の兄弟の間は 5 しかなく、線は下りられない。右の兄弟の右を回る
#[test]
fn siblings_of_a_downward_frame_leave_no_way_between() {
    let laid = doc("\
---
markdag:
    relations:
        depends:
            - 調べる --> 片付け
    groups:
        flow:
            boundary: true
            direction: TB
---
# 計画
## 準備
### 調べる
## 流れ
### 受付する %flow
### 書類を順番に審査する %flow
## 当日
### 片付け
")
    .lay();
    // 送る前の片付けは、調べるの右 264 + 52 = 316 で、その 17 手前は 299。兄弟の間は、その左にある
    let between = laid.right("受付する");
    assert_near(laid.left("書類を順番に審査する") - between, 5.0, "兄弟の間");
    assert!(between > 276.0 && between + 5.0 < 299.0, "{between}");
    assert_near(
        laid.left("片付け"),
        laid.right("書類を順番に審査する") + GAP_RIGHT,
        "片付けの左",
    );
    assert_eq!(laid.pushed(), 1);
}

// 左から右の線が、上から下の枠の 2 つ目の兄弟へ入る。間は並べるときに空けてあり、送る計算では動かさない
#[test]
fn sibling_beside_the_target_in_a_downward_frame_is_not_pushed_away() {
    let laid = doc("\
---
markdag:
    relations:
        depends:
            - 調べる --> 審査
    groups:
        flow:
            boundary: true
            direction: TB
---
# 計画
## 準備
### 調べる
## 流れ
### 受付 %flow
### 審査 %flow
")
    .lay();
    assert_eq!(laid.pushed(), 0);
    assert_near(laid.left("審査") - laid.right("受付"), 19.0, "兄弟の間");
}

// ---- 合流 ----

const JOINED: &str = "\
---
markdag:
    relations:
        join:
            - 調べる & 箱を買う --> 片付け
---
# 計画
## 準備
- 調べる
- 新しい住所を役所と銀行へ知らせる
- 箱を買う
## 片付け
";

// 集める線は行き先の 40 手前に立つ。元の項目から行き先までを調べるので、間の行の右に来る
#[test]
fn join_sources_must_reach_the_target() {
    let laid = doc(JOINED).lay();
    let row = laid.right("新しい住所を役所と銀行へ知らせる");
    assert_near(row, 472.0, "間の行の右");
    assert_near(laid.left("片付け"), 524.0, "片付けの左");
    let [aggregate] = laid.result.aggregates.as_slice() else {
        panic!("集約が 1 つ: {:?}", laid.result.aggregates);
    };
    assert_near(aggregate.point[0], 484.0, "集約点の x");
    assert_eq!(laid.pushed(), 1);
}

#[test]
fn join_lines_do_not_cross_rows() {
    let laid = doc(JOINED).lay();
    assert_eq!(laid.result.routing.stats.forced, 0);
    let row = laid.rect("新しい住所を役所と銀行へ知らせる");
    for source in ["調べる", "箱を買う"] {
        for pair in laid.line(source, "片付け").points.windows(2) {
            let [low, high] = [0, 1].map(|axis: usize| {
                [
                    pair[0][axis].min(pair[1][axis]),
                    pair[0][axis].max(pair[1][axis]),
                ]
            });
            let is_over = low[1] > row.x
                && low[0] < row.x + row.width
                && high[1] > row.y
                && high[0] < row.y + row.height;
            assert!(!is_over, "行の上を通らない: {pair:?}");
        }
    }
}

// 元の項目が上から下の枠の中にいるときは、枠の右の辺から行き先までを調べる
#[test]
fn join_out_of_a_downward_frame_starts_at_the_frame_edge() {
    let body = |row: &str| {
        format!(
            "\
---
markdag:
    relations:
        join:
            - 受付 & 審査 --> 片付け
    groups:
        flow:
            boundary: true
            direction: TB
---
# 計画
## 受付 %flow
## 審査 %flow
## {row}
## 当日
### 片付け
"
        )
    };
    // 計画の右 48 + 52 が枠の左の辺 100。中身は 108 から 48 + 5 + 48 で 209、寄せる幅 30 を足した 239 が枠の右の辺。
    // 行き先は枠の右 + 52 = 291 で、17 手前は 274。間の行 (100 から) の右の端 + 5 がそれより左なら、送らない
    let laid = doc(&body("昼")).lay();
    let outline = laid.outline("flow");
    assert_near(outline.x + outline.width, 239.0, "枠の右");
    assert_near(laid.left("片付け"), 291.0, "短い行");
    assert_eq!(laid.pushed(), 0);
    let long = "昼の休みに近くの店で弁当とお茶を買ってくる";
    let laid = doc(&body(long)).lay();
    assert_near(laid.left("片付け"), laid.right(long) + GAP_RIGHT, "長い行");
    assert_eq!(laid.pushed(), 1);
}

// ---- 上から下の図 ----

#[test]
fn downward_diagram_moves_by_the_downward_gap() {
    let laid = doc_with(
        "\
---
markdag:
    direction: TB
    relations:
        depends:
            - 調べる --> 片付け
---
# 計画
## 準備
### 調べる
### 詰める
## 当日
### 片付け
",
        &[("詰める", 100.0)],
    )
    .lay();
    let beside = laid.rect("詰める");
    let target = laid.rect("片付け");
    assert_near(
        target.y,
        beside.y + beside.height + GAP_DOWN,
        "片付けの上の端",
    );
    assert_eq!(laid.pushed(), 1);
}

// ---- 並べ終えた場所をそのまま使う入口 ----

// 差し替えた場所では送らない。枠の矩形を省くと、並べたときと同じ余白で作るので、線は渡したときと同じ
#[test]
fn given_places_are_not_pushed_and_outlines_may_be_left_out() {
    let framed = "\
---
markdag:
    relations:
        join:
            - 受付 & 審査 --> 片付け
    groups:
        flow:
            boundary: true
            direction: TB
        side:
            boundary: true
            direction: LR
---
# 計画
## 流れ
### 受付 %flow
### 審査 %flow
## 当日
### 荷物 %side
### 掃除 %side
## 片付け
";
    for source in [PUSHED, STEPS, DESCENDING, JOINED, framed] {
        let laid = doc(source).lay();
        let doc = &laid.doc;
        let route = |rects: &IndexMap<u32, Rect>, outlines: &[Option<Rect>]| {
            route_document(
                &doc.input,
                &doc.groups,
                &doc.groups_of,
                rects,
                outlines,
                Some(doc.options()),
                &RoutingInput::default(),
            )
            .expect("線を引ける")
        };
        let outlines: Vec<Option<Rect>> = laid
            .result
            .frames
            .iter()
            .map(|frame| frame.outline)
            .collect();
        let given = route(&laid.result.rects, &outlines);
        assert_eq!(given.lines, laid.result.routing.lines);
        assert_eq!(route(&laid.result.rects, &[]), given);
        assert_eq!(given.stats.pushed, 0);

        // 行き先を、送る前の近さへ戻しても、送らずに線を引く
        let mut near = laid.result.rects.clone();
        for rect in near.values_mut() {
            rect.x *= 0.5;
        }
        assert_eq!(route(&near, &outlines).stats.pushed, 0);
    }
}

// ---- 壊れた大きさ、同じ結果 ----

#[test]
fn unusual_sizes_do_not_stop_the_layout() {
    for height in [0.0, -5.0, 1e9, 1e15, f64::NAN, f64::INFINITY] {
        for label in ["調べる", "新しい住所を知らせる", "片付け"] {
            for (source, name) in [(PUSHED, "枠なし"), (JOINED, "合流")] {
                if source == JOINED && label == "新しい住所を知らせる" {
                    continue;
                }
                let doc = doc_with(source, &[(label, height)]);
                // 受け付けない大きさは誤りとして返る。落ちたり、終わらなかったりしない
                let result = layout_document(
                    &doc.input,
                    &doc.groups,
                    &doc.groups_of,
                    Some(doc.options()),
                    None,
                );
                if let Ok(result) = result {
                    assert_eq!(
                        result.rects.len(),
                        doc.input.nodes.len(),
                        "{name} {label} {height}"
                    );
                }
            }
        }
    }
}

#[test]
fn same_input_gives_the_same_result() {
    for source in [PUSHED, DESCENDING, JOINED] {
        assert_eq!(doc(source).lay().result, doc(source).lay().result);
    }
}
