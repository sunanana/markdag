// 配置の数の確かめ: 親と子の間隔、枠の余白、枠の入口の側に空ける幅、合流の線のために枠の中に空ける幅。
// 期待は配置の決まりの表から計算して書く (配置の結果を写さない)。許容は 0.01。
// ノードの大きさはこのファイルの中で決めた数で、画面の字の幅には頼らない。渡す幅は字の幅で、箱はその左右に 8 ずつ広い
use indexmap::IndexMap;
use markdag_core::layout::frames::{LABEL_HEIGHT, frame_padding};
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect,
};

mod common;
use common::published_options;

const TOL: f64 = 0.01;

// 親の箱から子の箱まで
const GAP_RIGHT: f64 = 52.0;
const GAP_DOWN: f64 = 40.0;
// 枠のラベルの行。枠の上の辺の上に取る
const LABEL: f64 = 14.0;
// 枠の余白。上、左、右は 8、下は 14。内側の枠が 1 段増えるごとに、四辺とも 22 広がる
const PAD: f64 = 8.0;
const PAD_BOTTOM: f64 = 14.0;
const NEST: f64 = 22.0;
// 向きを書いた、親を含まない枠の入口の側: 枠の辺から分かれ目の線まで 20、線から子まで、左から右は 12、上から下は 20
const ENTRY_RIGHT: f64 = 20.0 + 12.0;
const ENTRY_DOWN: f64 = 20.0 + 20.0;
// 分かれ目の線の両側 (外の枠の辺と、内側の枠の辺) に 20 ずつ
const ENTRY_TO_INNER_FRAME: f64 = 20.0 + 20.0;
// 合流: 集約点を置く側と、向きの違う枠の中で行き先の高さまで寄せる側 (中身から線まで 10、線から枠の辺まで 20)
const JOIN_POINT_SIDE: f64 = 40.0;
const JOIN_TURN_SIDE: f64 = 10.0 + 20.0;
// 元の項目の組が 1 種類増えるごとに
const PER_KIND: f64 = 10.0;
// 親 (か手前の枠) の右端から、枠の左の辺まで。開閉の丸と、枠の辺から線までの 14 が入る幅
const BEFORE_FRAME: f64 = 28.0;

// 兄弟の間: 並びの間隔 5 と、上の箱の下線の太さ (深さ 3 の線は 1 + 3 / 8)
const SIBLING_AT_DEPTH_3: f64 = 5.0 + 1.375;

// ---- 入力の組み立て ----

struct Laid {
    ids: IndexMap<u32, String>,
    result: LayoutDocumentResult,
}

// sizes にないノードは、幅が文字数 x 8 + 16、高さが 20
fn lay_with(
    source: &str,
    sizes: &[(&str, f64, f64)],
    options: impl Fn(Option<Direction>) -> LayoutOptions,
) -> Laid {
    let parsed = parse_document(source);
    let model = build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    );
    assert!(model.diagnostics.is_empty(), "{:?}", model.diagnostics);
    for (label, _, _) in sizes {
        assert!(
            parsed.nodes.iter().any(|node| node.ref_text == *label),
            "大きさを決めた「{label}」がドキュメントにある"
        );
    }
    let nodes = parsed
        .nodes
        .iter()
        .map(|node| {
            let written = sizes.iter().find(|(label, _, _)| *label == node.ref_text);
            let (width, height) = written.map_or(
                (node.ref_text.chars().count() as f64 * 8.0 + 16.0, 20.0),
                |&(_, width, height)| (width, height),
            );
            LayoutInputNode {
                id: node.id,
                label: node.ref_text.clone(),
                width,
                height,
                groups: node.groups.clone(),
            }
        })
        .collect();
    let input = LayoutInput {
        name: "spacing-numbers".to_string(),
        nodes,
        tree_edges: parsed
            .nodes
            .iter()
            .filter_map(|node| {
                node.parent.map(|parent| LayoutInputEdge {
                    source: parent,
                    target: node.id,
                })
            })
            .collect(),
        relations: model.relations.clone(),
        suppress_root_line: model.suppress_root_line.clone(),
        folded: Vec::new(),
    };
    let groups: &[GroupDef] = &model.groups;
    Laid {
        ids: parsed
            .nodes
            .iter()
            .map(|node| (node.id, node.ref_text.clone()))
            .collect(),
        result: layout_document(
            &input,
            groups,
            &model.groups_of,
            Some(options(model.direction)),
            None,
        )
        .expect("配置できる"),
    }
}

fn lay_sized(source: &str, sizes: &[(&str, f64, f64)]) -> Laid {
    lay_with(source, sizes, |direction| LayoutOptions {
        direction,
        ..LAYOUT_DEFAULTS
    })
}

fn lay(source: &str) -> Laid {
    lay_sized(source, &[])
}

// 0.16.0 の間隔で配置する
fn lay_published(source: &str) -> Laid {
    lay_with(source, &[], |direction| LayoutOptions {
        direction,
        ..published_options()
    })
}

impl Laid {
    fn rect(&self, label: &str) -> Rect {
        let mut found = self.ids.iter().filter(|(_, text)| *text == label);
        let (id, _) = found.next().unwrap_or_else(|| panic!("「{label}」がある"));
        assert!(found.next().is_none(), "「{label}」が 1 つだけ");
        self.result.rects[id]
    }

    fn frame(&self, group: &str) -> Rect {
        let mut found = self
            .result
            .frames
            .iter()
            .filter(|entry| entry.frame.group.id == group);
        let entry = found
            .next()
            .unwrap_or_else(|| panic!("枠 {group} が見える"));
        assert!(found.next().is_none(), "枠 {group} が 1 つだけ");
        entry.outline.expect("枠の矩形がある")
    }

    // ノードと枠の全部を囲む矩形
    fn extent(&self) -> Rect {
        let outlines = self.result.frames.iter().filter_map(|entry| entry.outline);
        union(self.result.rects.values().copied().chain(outlines))
    }
}

fn right(rect: Rect) -> f64 {
    rect.x + rect.width
}

fn bottom(rect: Rect) -> f64 {
    rect.y + rect.height
}

fn union(rects: impl IntoIterator<Item = Rect>) -> Rect {
    rects
        .into_iter()
        .reduce(|a, b| {
            let (x, y) = (a.x.min(b.x), a.y.min(b.y));
            Rect {
                x,
                y,
                width: right(a).max(right(b)) - x,
                height: bottom(a).max(bottom(b)) - y,
            }
        })
        .expect("矩形が 1 つ以上ある")
}

// 枠の辺から中身の端までの、左、上、右、下
fn margins(frame: Rect, content: Rect) -> [f64; 4] {
    [
        content.x - frame.x,
        content.y - frame.y,
        right(frame) - right(content),
        bottom(frame) - bottom(content),
    ]
}

#[track_caller]
fn near(actual: f64, expected: f64, what: &str) {
    assert!(
        (actual - expected).abs() <= TOL,
        "{what}: 期待 {expected}、実際 {actual}"
    );
}

#[track_caller]
fn all_near<const N: usize>(actual: [f64; N], expected: [f64; N], what: &str) {
    assert!(
        actual
            .iter()
            .zip(expected)
            .all(|(actual, expected)| (actual - expected).abs() <= TOL),
        "{what}: 期待 {expected:?}、実際 {actual:?}"
    );
}

// 図全体の向き、グループの定義 (1 行ずつ)、合流 (1 行ずつ) から frontmatter を作る
fn front(direction: &str, groups: &[&str], joins: &[&str]) -> String {
    let mut lines = vec!["---".to_string(), "markdag:".to_string()];
    lines.push(format!("    direction: {direction}"));
    if !groups.is_empty() {
        lines.push("    groups:".to_string());
        lines.extend(groups.iter().map(|group| format!("        {group}")));
    }
    if !joins.is_empty() {
        lines.push("    relations:".to_string());
        lines.push("        join:".to_string());
        lines.extend(joins.iter().map(|join| format!("            - {join}")));
    }
    lines.push("---\n".to_string());
    lines.join("\n")
}

// ---- 親と子の間隔 ----

// 決まり: 親と子の間隔 (左から右) 52
#[test]
fn spacing_child_is_52_to_the_right_of_its_parent() {
    let laid = lay("# 根\n\n## 子\n### 孫\n");
    for (parent, child) in [("根", "子"), ("子", "孫")] {
        near(
            laid.rect(child).x - right(laid.rect(parent)),
            GAP_RIGHT,
            &format!("{parent} → {child}"),
        );
    }
}

// 決まり: relations の行き先の横の位置は、始点の右端 + 間隔 以上。間にふさぐ行がなければ、ちょうど間隔
#[test]
fn spacing_relation_target_is_52_to_the_right_of_its_source() {
    let laid = lay(
        "---\nmarkdag:\n    relations:\n        chain:\n            - 甲 --> 乙\n---\n# 根\n\n## 甲\n## 乙\n",
    );
    near(
        laid.rect("乙").x - right(laid.rect("甲")),
        GAP_RIGHT,
        "甲 → 乙",
    );
}

// 決まり: 親と子の間隔 (上から下) 40
#[test]
fn spacing_child_is_40_below_its_parent() {
    let laid = lay(&format!("{}# 根\n\n## 子\n### 孫\n", front("TB", &[], &[])));
    for (parent, child) in [("根", "子"), ("子", "孫")] {
        near(
            laid.rect(child).y - bottom(laid.rect(parent)),
            GAP_DOWN,
            &format!("{parent} → {child}"),
        );
    }
}

const TREE_WITH_RELATIONS: &str = "---\nmarkdag:\n    direction: TB\n    relations:\n        chain:\n            - 設計 --> 実装 --> 公開\n        depends:\n            - 画面 --> 登録\n        join:\n            - 一覧 & 登録 --> 確かめ\n---\n# 予約\n\n## 設計\n### 画面\n### 項目\n\n## 実装\n### 一覧\n- 並べ替え\n### 登録\n\n## 確かめ\n## 公開\n";

// 変えないこと: 上から下の図の、深さの間隔と兄弟の間隔。枠のない図の箱は、1 つも動かない
#[test]
fn spacing_diagram_from_top_to_bottom_without_frames_does_not_move() {
    let laid = lay(TREE_WITH_RELATIONS);
    assert_eq!(laid.result.rects.len(), 10);
    assert_eq!(
        laid.result.rects,
        lay_published(TREE_WITH_RELATIONS).result.rects
    );
}

// 変えないこと: 兄弟の間隔。左から右の図は横にだけ縮む
#[test]
fn spacing_diagram_from_left_to_right_keeps_the_rows() {
    let source = "# 根\n\n## 前\n### 一\n### 二\n## 後\n### 三\n- 四\n- 五\n";
    let rows = |laid: Laid| -> Vec<(u32, f64, f64)> {
        laid.result
            .rects
            .iter()
            .map(|(id, rect)| (*id, rect.y, rect.height))
            .collect()
    };
    let laid = lay(source);
    near(
        laid.rect("二").y - bottom(laid.rect("一")),
        SIBLING_AT_DEPTH_3,
        "兄弟の間",
    );
    assert_eq!(rows(laid), rows(lay_published(source)));
}

// ---- 枠の余白 ----

// 決まり: 枠の下の余白 14 + 22 × 入れ子の段。ほかの辺は 8 + 22 × 段のまま。変えないこと: ラベルの高さ
#[test]
fn spacing_frame_padding_is_wider_only_at_the_bottom() {
    for (level, side, below) in [(0, 8.0, 14.0), (1, 30.0, 36.0), (2, 52.0, 58.0)] {
        let padding = frame_padding(level);
        all_near(
            [padding.top, padding.side, padding.bottom],
            [side, side, below],
            &format!("入れ子の段 {level} の上、左右、下"),
        );
    }
    near(LABEL_HEIGHT, LABEL, "ラベルの行");
}

const NESTED_AROUND_ONE: [&str; 3] = [
    "outer: {boundary: true}",
    "middle: {boundary: true}",
    "inner: {boundary: true}",
];

// 同じ決まりを、描く枠の矩形で
#[test]
fn spacing_nested_frames_leave_the_padding_around_a_node() {
    for direction in ["LR", "TB"] {
        let laid = lay(&format!(
            "{}# 根\n\n## 子 %outer %middle %inner\n",
            front(direction, &NESTED_AROUND_ONE, &[])
        ));
        for (group, level) in [("inner", 0.0), ("middle", 1.0), ("outer", 2.0)] {
            let side = PAD + NEST * level;
            all_near(
                margins(laid.frame(group), laid.rect("子")),
                [side, side, side, PAD_BOTTOM + NEST * level],
                &format!("{direction} の {group}"),
            );
        }
    }
}

// 決まり: 親の右端から枠の左の辺まで 28 以上になるように足す。向きを書かない枠が 1 重、2 重、3 重のとき
#[test]
fn spacing_undirected_frames_start_28_or_more_after_the_parent() {
    for (depth, to_child, to_frame) in [(1, 52.0, 44.0), (2, 58.0, 28.0), (3, 80.0, 28.0)] {
        let groups = &NESTED_AROUND_ONE[..depth];
        let marks = ["%outer", "%middle", "%inner"][..depth].join(" ");
        let laid = lay(&format!(
            "{}# 根\n\n## 子 {marks}\n",
            front("LR", groups, &[])
        ));
        let from = right(laid.rect("根"));
        near(
            laid.rect("子").x - from,
            to_child,
            &format!("{depth} 重の、親から子"),
        );
        near(
            laid.frame("outer").x - from,
            to_frame,
            &format!("{depth} 重の、親から枠"),
        );
    }
}

// 同じ決まりの「手前の枠」: 始点が別の枠に入っていれば、その枠の右の辺から次の枠の左の辺まで
#[test]
fn spacing_undirected_frames_start_28_or_more_after_the_frame_before() {
    let marks = ["%outer", "%outer %middle", "%outer %middle %inner"];
    for (before, after) in [(1, 1), (1, 2), (2, 1), (2, 2), (1, 3)] {
        let groups: Vec<String> = (0..before)
            .map(|at| format!("b{at}: {{boundary: true}}"))
            .chain(
                NESTED_AROUND_ONE[..after]
                    .iter()
                    .map(|group| group.to_string()),
            )
            .collect();
        let groups: Vec<&str> = groups.iter().map(String::as_str).collect();
        let marks_before: Vec<String> = (0..before).map(|at| format!("%b{at}")).collect();
        let source = format!(
            "{}# 根\n\n## 甲 {}\n## 乙 {}\n",
            front("LR", &groups, &[]).replace(
                "    groups:\n",
                "    relations:\n        chain:\n            - 甲 --> 乙\n    groups:\n",
            ),
            marks_before.join(" "),
            marks[after - 1],
        );
        let laid = lay(&source);
        let between = laid.frame("outer").x - right(laid.frame("b0"));
        assert!(
            between >= BEFORE_FRAME - TOL,
            "手前が {before} 重、後ろが {after} 重: 枠の間 {between} が {BEFORE_FRAME} 以上"
        );
    }
}

// ---- 向きを書いた、親を含まない枠の入口の側 ----

const SIBLINGS: &str = "# 根\n\n## 親\n### 甲 %g\n### 乙 %g\n### 丙\n";

fn siblings(outside: &str, inside: &str) -> Laid {
    let group = format!("g: {{boundary: true, direction: {inside}}}");
    lay(&format!("{}{SIBLINGS}", front(outside, &[&group], &[])))
}

// 決まり: 上から下の枠の入口は 20 + 20。左から右の図の中では、枠の左の辺は親の右端 + 52
#[test]
fn spacing_entry_of_a_frame_down_in_a_diagram_to_the_right() {
    let laid = siblings("LR", "TB");
    let (frame, roots) = (laid.frame("g"), union([laid.rect("甲"), laid.rect("乙")]));
    near(
        frame.x - right(laid.rect("親")),
        GAP_RIGHT,
        "親から枠の左の辺",
    );
    all_near(
        margins(frame, roots),
        [PAD, ENTRY_DOWN, PAD, PAD_BOTTOM],
        "左、上、右、下",
    );
    near(laid.rect("甲").y, laid.rect("乙").y, "横に並ぶ");
}

// 決まり: 左から右の枠の入口は 20 + 12。上から下の図の中では、枠の上の辺は親の下の端 + 40 + ラベルの行
#[test]
fn spacing_entry_of_a_frame_to_the_right_in_a_diagram_down() {
    let laid = siblings("TB", "LR");
    let (frame, roots) = (laid.frame("g"), union([laid.rect("甲"), laid.rect("乙")]));
    near(
        frame.y - bottom(laid.rect("親")),
        GAP_DOWN + LABEL,
        "親から枠の上の辺",
    );
    all_near(
        margins(frame, roots),
        [ENTRY_RIGHT, PAD, PAD, PAD_BOTTOM],
        "左、上、右、下",
    );
    near(laid.rect("甲").x, laid.rect("乙").x, "縦に並ぶ");
}

// 決まり: 外と同じ向きを書いた枠も、入口の側は同じ幅。枠の外の兄弟は、親からの間隔のまま
#[test]
fn spacing_entry_of_a_frame_with_the_same_direction_to_the_right() {
    let laid = siblings("LR", "LR");
    let (frame, from) = (laid.frame("g"), right(laid.rect("親")));
    near(frame.x - from, GAP_RIGHT, "親から枠の左の辺");
    for label in ["甲", "乙"] {
        near(
            laid.rect(label).x - from,
            GAP_RIGHT + ENTRY_RIGHT,
            &format!("親から{label}"),
        );
    }
    near(laid.rect("丙").x - from, GAP_RIGHT, "親から枠の外の兄弟");
    all_near(
        margins(frame, union([laid.rect("甲"), laid.rect("乙")])),
        [ENTRY_RIGHT, PAD, PAD, PAD_BOTTOM],
        "左、上、右、下",
    );
}

#[test]
fn spacing_entry_of_a_frame_with_the_same_direction_down() {
    let laid = siblings("TB", "TB");
    let (frame, from) = (laid.frame("g"), bottom(laid.rect("親")));
    near(frame.y - from, GAP_DOWN + LABEL, "親から枠の上の辺");
    for label in ["甲", "乙"] {
        near(
            laid.rect(label).y - from,
            GAP_DOWN + LABEL + ENTRY_DOWN,
            &format!("親から{label}"),
        );
    }
    near(laid.rect("丙").y - from, GAP_DOWN, "親から枠の外の兄弟");
    all_near(
        margins(frame, union([laid.rect("甲"), laid.rect("乙")])),
        [PAD, ENTRY_DOWN, PAD, PAD_BOTTOM],
        "左、上、右、下",
    );
}

// 決まり: 入れ子では内側の枠の余白を足す。外の枠に直に入る根から、外の枠の辺まで
#[test]
fn spacing_entry_adds_the_padding_of_the_inner_frame() {
    for (inner_groups, marks, padding) in [
        (vec!["i: {boundary: true}"], "%i", PAD),
        (
            vec!["i: {boundary: true}", "j: {boundary: true}"],
            "%i %j",
            PAD + NEST,
        ),
    ] {
        let laid = |outside: &str, inside: &str| {
            let outer = format!("g: {{boundary: true, direction: {inside}}}");
            let mut groups = vec![outer.as_str()];
            groups.extend(&inner_groups);
            lay(&format!(
                "{}# 根\n\n## 親\n### 甲 %g {marks}\n### 乙 %g {marks}\n### 丙 %g\n",
                front(outside, &groups, &[])
            ))
        };
        let down = laid("LR", "TB");
        near(
            down.rect("丙").y - down.frame("g").y,
            ENTRY_DOWN + padding,
            &format!("上から下の枠、内側の余白 {padding}"),
        );
        let to_right = laid("TB", "LR");
        near(
            to_right.rect("丙").x - to_right.frame("g").x,
            ENTRY_RIGHT + padding,
            &format!("左から右の枠、内側の余白 {padding}"),
        );
    }
}

// 決まり: 根が全部、内側の枠に入るときは、分かれ目の線から内側の枠の辺までも 20 空ける
#[test]
fn spacing_entry_leaves_20_on_both_sides_when_every_root_is_in_an_inner_frame() {
    let laid = |outside: &str, inside: &str| {
        let outer = format!("g: {{boundary: true, direction: {inside}}}");
        lay(&format!(
            "{}# 根\n\n## 仕上げ\n### 塗る %g %a\n### 乾かす %g %a\n### 磨く %g %b\n### 包む %g %b\n",
            front(
                outside,
                &[&outer, "a: {boundary: true}", "b: {boundary: true}"],
                &[]
            )
        ))
    };
    let to_right = laid("TB", "LR");
    let down = laid("LR", "TB");
    for inner in ["a", "b"] {
        near(
            to_right.frame(inner).x - to_right.frame("g").x,
            ENTRY_TO_INNER_FRAME,
            &format!("左から右の枠の左の辺から、枠 {inner} の左の辺"),
        );
        near(
            down.frame(inner).y - down.frame("g").y,
            ENTRY_TO_INNER_FRAME,
            &format!("上から下の枠の上の辺から、枠 {inner} の上の辺"),
        );
    }
}

// 既定: 根が 1 つの枠では線が分かれないので、入口の側は枠の余白だけ
#[test]
fn spacing_entry_of_one_root_is_the_plain_padding() {
    for (outside, inside) in [("LR", "TB"), ("TB", "LR")] {
        let group = format!("g: {{boundary: true, direction: {inside}}}");
        let laid = lay(&format!(
            "{}# 根\n\n## 親\n### 甲 %g\n### 丙\n",
            front(outside, &[&group], &[])
        ));
        all_near(
            margins(laid.frame("g"), laid.rect("甲")),
            [PAD, PAD, PAD, PAD_BOTTOM],
            &format!("{outside} の図の {inside} の枠"),
        );
    }
}

// 既定: 枠を描かないグループも、入口の側に、描く枠と同じ幅を取る。枠の矩形が返らないので、手前の兄弟からの間で見る。
// ラベルの行は、描く枠にだけある
#[test]
fn spacing_entry_of_a_frame_that_is_not_drawn_takes_the_same_room() {
    let laid = |outside: &str, inside: &str, drawn: bool| {
        let group = format!("g: {{boundary: {drawn}, direction: {inside}}}");
        lay(&format!(
            "{}# 根\n\n## 親\n### 丙\n### 甲 %g\n### 乙 %g\n",
            front(outside, &[&group], &[])
        ))
    };
    for (drawn, label) in [(true, LABEL), (false, 0.0)] {
        let down = laid("LR", "TB", drawn);
        assert_eq!(down.result.frames.len(), usize::from(drawn));
        near(
            down.rect("甲").y - bottom(down.rect("丙")),
            SIBLING_AT_DEPTH_3 + label + ENTRY_DOWN,
            &format!("上から下の枠、描く = {drawn}"),
        );
        let to_right = laid("TB", "LR", drawn);
        assert_eq!(to_right.result.frames.len(), usize::from(drawn));
        near(
            to_right.rect("甲").x - right(to_right.rect("丙")),
            5.0 + ENTRY_RIGHT,
            &format!("左から右の枠、描く = {drawn}"),
        );
    }
}

// 向きを書いたことの印 (枠の入口の一覧と、グループの定義の向き) を除いた結果
fn without_written_direction(laid: Laid) -> LayoutDocumentResult {
    let mut result = laid.result;
    result.routing.frame_entries.clear();
    for entry in &mut result.frames {
        entry.frame.group.direction = None;
    }
    result
}

const WRITTEN_LIKE_NONE: &str = include_str!(
    "../../../testdata/acceptance/layout-direction/library/lr-written-like-none/input.md"
);

// 決まりが当たるのは、親を含まない枠だけ。親を含む枠に外と同じ向きを書いた図は、書かない図と同じ
#[test]
fn spacing_same_direction_around_a_parent_is_like_not_writing_it() {
    let one_root = format!(
        "{}# 根\n\n## 親\n### 甲 %g\n### 丙\n",
        front("LR", &["g: {boundary: true, direction: LR}"], &[])
    );
    for (written, line) in [
        (WRITTEN_LIKE_NONE, "            direction: LR\n"),
        (one_root.as_str(), ", direction: LR"),
    ] {
        let plain = written.replace(line, "");
        assert_ne!(plain, written);
        assert_eq!(
            without_written_direction(lay(written)),
            without_written_direction(lay(&plain))
        );
    }
}

// 枠を描かないグループに外と同じ向きを書いた図も、書かない図と同じ
#[test]
fn spacing_same_direction_without_a_drawn_frame_is_like_not_writing_it() {
    for direction in ["LR", "TB"] {
        let group = format!("g: {{label: 組, direction: {direction}}}");
        let written = format!("{}{SIBLINGS}", front(direction, &[&group], &[]));
        let plain = format!("{}{SIBLINGS}", front(direction, &["g: {label: 組}"], &[]));
        assert_eq!(
            without_written_direction(lay(&written)),
            without_written_direction(lay(&plain)),
            "{direction}"
        );
    }
}

// ---- 合流の線のために、枠の中に空ける幅 ----

const ONE_TARGET: &[&str] = &["作業/* --> 先一"];
const SAME_SOURCES: &[&str] = &["作業/* --> 先一", "作業/* --> 先二", "作業/* --> 先三"];
const TWO_KINDS: &[&str] = &["作業/甲 & 作業/乙 --> 先一", "作業/乙 & 作業/丙 --> 先二"];
const THREE_KINDS: &[&str] = &[
    "作業/甲 & 作業/乙 --> 先一",
    "作業/乙 & 作業/丙 --> 先二",
    "作業/甲 & 作業/丙 --> 先三",
];

// 合流の元の項目を囲む枠 1 つの図。inside が None なら、枠に向きを書かない
fn join_frame(outside: &str, inside: Option<&str>, joins: &[&str]) -> (Rect, [f64; 4]) {
    let group = inside.map_or("g: {boundary: true}".to_string(), |inside| {
        format!("g: {{boundary: true, direction: {inside}}}")
    });
    let laid = lay(&format!(
        "{}# 根\n\n## 作業 %g\n### 甲\n### 乙\n### 丙\n\n## 先一\n## 先二\n## 先三\n",
        front(outside, &[&group], joins)
    ));
    assert_eq!(laid.result.aggregates.len(), joins.len());
    let content = union(["作業", "甲", "乙", "丙"].map(|label| laid.rect(label)));
    let frame = laid.frame("g");
    (frame, margins(frame, content))
}

// 決まり: 集約点を置く側は 40 (3 種類から 1 種類ごとに 10 足す)、寄せる側は 30 (2 種類から 1 種類ごとに 10 足す)。
// 上から下の枠では、集約点が下、寄せる側が右
#[test]
fn spacing_join_out_of_a_frame_down() {
    for (joins, turn, point) in [
        (ONE_TARGET, 30.0, 40.0),
        (TWO_KINDS, 40.0, 40.0),
        (THREE_KINDS, 50.0, 50.0),
    ] {
        all_near(
            join_frame("LR", Some("TB"), joins).1,
            [PAD, PAD, turn, point],
            &format!("{joins:?} の左、上、右、下"),
        );
    }
}

// 左から右の枠では、集約点が右、寄せる側が下
#[test]
fn spacing_join_out_of_a_frame_to_the_right() {
    for (joins, point, turn) in [
        (ONE_TARGET, 40.0, 30.0),
        (TWO_KINDS, 40.0, 40.0),
        (THREE_KINDS, 50.0, 50.0),
    ] {
        all_near(
            join_frame("TB", Some("LR"), joins).1,
            [PAD, PAD, point, turn],
            &format!("{joins:?} の左、上、右、下"),
        );
    }
}

// 決まり: 元の項目がまったく同じ合流は 1 種類。枠の大きさは、行き先が 1 つのときと同じ。
// 元の項目が違う 2 本では、寄せる側だけが 10 広い
#[test]
fn spacing_join_counts_the_same_sources_once() {
    for (outside, inside, wider, taller) in
        [("LR", "TB", PER_KIND, 0.0), ("TB", "LR", 0.0, PER_KIND)]
    {
        let size = |joins: &[&str]| {
            let (frame, _) = join_frame(outside, Some(inside), joins);
            [frame.width, frame.height]
        };
        let one = size(ONE_TARGET);
        all_near(
            size(SAME_SOURCES),
            one,
            &format!("{inside} の枠、行き先 3 つ"),
        );
        all_near(
            size(TWO_KINDS),
            [one[0] + wider, one[1] + taller],
            &format!("{inside} の枠、2 種類"),
        );
    }
}

// 決まり: 寄せる側の幅は、枠の中と外の向きが違うときだけ。同じなら、下は枠の余白のまま
#[test]
fn spacing_join_out_of_a_frame_without_a_turn() {
    for (joins, point) in [(ONE_TARGET, 40.0), (TWO_KINDS, 40.0), (THREE_KINDS, 50.0)] {
        all_near(
            join_frame("LR", None, joins).1,
            [PAD, PAD, point, PAD_BOTTOM],
            &format!("{joins:?} の左、上、右、下"),
        );
    }
}

// 決まり: どちらの幅も中身の端から測る。中身には、内側の枠も入る
#[test]
fn spacing_join_is_measured_from_the_frame_inside() {
    for (outside, inside, point_is_below) in [("LR", "TB", true), ("TB", "LR", false)] {
        let group = format!("g: {{boundary: true, direction: {inside}}}");
        let laid = lay(&format!(
            "{}# 根\n\n## 作業 %g\n### 甲\n### 乙\n### 丙 %i\n\n## 先\n",
            front(
                outside,
                &[&group, "i: {boundary: true}"],
                &["作業/* --> 先"]
            )
        ));
        let content = union([
            laid.rect("作業"),
            laid.rect("甲"),
            laid.rect("乙"),
            laid.frame("i"),
        ]);
        let [_, _, to_right, to_bottom] = margins(laid.frame("g"), content);
        let expected = if point_is_below {
            [JOIN_TURN_SIDE, JOIN_POINT_SIDE]
        } else {
            [JOIN_POINT_SIDE, JOIN_TURN_SIDE]
        };
        all_near(
            [to_right, to_bottom],
            expected,
            &format!("{inside} の枠の右、下"),
        );
    }
}

// 決まり: 枠のない集約点から行き先まで。左から右 40、上から下は 0.16.0 と同じ 20。行き先は、元の項目から親と子の間隔だけ先
#[test]
fn spacing_join_point_without_a_frame() {
    let laid = |direction: &str| {
        lay(&format!(
            "{}# 根\n\n## 甲\n## 乙\n## 先\n",
            front(direction, &[], &["甲 & 乙 --> 先"])
        ))
    };
    let to_right = laid("LR");
    let target = to_right.rect("先");
    near(
        target.x - to_right.result.aggregates[0].point[0],
        40.0,
        "左から右の、集約点から行き先",
    );
    near(
        target.x - right(to_right.rect("甲")),
        GAP_RIGHT,
        "左から右の、元の項目から行き先",
    );
    let down = laid("TB");
    let target = down.rect("先");
    near(
        target.y - down.result.aggregates[0].point[1],
        20.0,
        "上から下の、集約点から行き先",
    );
    near(
        target.y - bottom(down.rect("甲")),
        GAP_DOWN,
        "上から下の、元の項目から行き先",
    );
}

// ---- 図の全体の幅と高さ。受け入れの例の数の表と同じ形で、字の幅は画面で測った数 ----

const FRAMES_IN_A_DIAGRAM_TO_THE_RIGHT: &str = "---
markdag:
    groups:
        down: {boundary: true, direction: TB}
        nest: {boundary: true, direction: TB}
        inner: {boundary: true}
---

# 横の図

## 準備
- 道具をそろえる
- 場所を決める

## 作業
- 一つ目の作業 %down
    - 下ごしらえ %down
- 二つ目の作業 %down
- 三つ目の作業 %down

## 仕上げ
- 色を塗る %nest %inner
- 乾かす %nest %inner
- 片付ける %nest
";

const ENTRY_SIZES: [(&str, f64, f64); 12] = [
    ("準備", 32.0, 20.0),
    ("作業", 32.0, 20.0),
    ("仕上げ", 48.0, 20.0),
    ("道具をそろえる", 112.0, 20.0),
    ("場所を決める", 96.0, 20.0),
    ("一つ目の作業", 104.0, 20.0),
    ("二つ目の作業", 104.0, 20.0),
    ("三つ目の作業", 104.0, 20.0),
    ("下ごしらえ", 88.0, 20.0),
    ("色を塗る", 78.0, 20.0),
    ("乾かす", 62.0, 20.0),
    ("片付ける", 72.0, 20.0),
];

fn entry_sizes(root: &'static str) -> Vec<(&'static str, f64, f64)> {
    let mut sizes = vec![(root, 48.0, 20.0)];
    sizes.extend(ENTRY_SIZES);
    sizes
}

// 入口の側の幅、枠の下の余白、親と子の間隔を合わせた数。
// 幅: 64 + 52 + 48 + 52 + 縦の枠 (8 + 120 + 5 + 120 + 5 + 120 + 8) = 602。
// 高さ: 準備の子 46.375 + 縦の枠 (40 + 80 + 14) + 外の枠 (48 + 22 + 20 + 36) + 間 (5 か 10、下線の太さ、ラベルの行) 25.375 が 2 つ
#[test]
fn spacing_size_of_frames_in_a_diagram_to_the_right() {
    let laid = lay_sized(FRAMES_IN_A_DIAGRAM_TO_THE_RIGHT, &entry_sizes("横の図"));
    let extent = laid.extent();
    near(extent.width, 602.0, "幅");
    near(extent.height, 357.125, "高さ");
}

const FRAMES_IN_A_DIAGRAM_DOWN: &str = "---
markdag:
    direction: TB
    groups:
        side: {boundary: true, direction: LR}
        nest: {boundary: true, direction: LR}
        inner: {boundary: true}
---

# 縦の図

## 準備
### 道具をそろえる
### 場所を決める

## 作業
### 一つ目の作業 %side
- 下ごしらえ %side
### 二つ目の作業 %side
### 三つ目の作業 %side

## 仕上げ
### 色を塗る %nest %inner
### 乾かす %nest %inner
### 片付ける %nest
";

// 幅: 準備の子 245 + 横の枠 (32 + 120 + 52 + 104 + 8) + 外の枠 (40 + 8 + 94 + 30) + 間 10 が 2 つ = 753。
// 高さ: 親 2 つと間隔 120 + ラベルの行 14 + 外の枠 (30 + 46.375 + 14 + 6.375 + 20 + 36)
#[test]
fn spacing_size_of_frames_in_a_diagram_down() {
    let laid = lay_sized(FRAMES_IN_A_DIAGRAM_DOWN, &entry_sizes("縦の図"));
    let extent = laid.extent();
    near(extent.width, 753.0, "幅");
    near(extent.height, 286.75, "高さ");
}

const RELEASE: &str = "---
markdag:
    direction: TB
    relations:
        chain:
            - 要件定義 --> 設計
        join:
            - 設計/* --> 実装
            - 実装/* --> 検証
            - 検証/* --> 公開
    groups:
        design: {boundary: true, direction: LR}
        build: {boundary: true, direction: LR}
        qa: {boundary: true, direction: LR}
---

# 新機能リリースの流れ

## 要件定義

## 設計 %design
### 画面設計
### API設計

## 実装 %build
### フロントエンド
- 一覧画面
- 登録フォーム
- テスト
### バックエンド
- 検索API
- 登録API
- テスト

## 検証 %qa
- 結合テスト
- 受入テスト

## 公開
";

// 合流の線を枠の中で寄せる側 (下) に 30。枠 3 つで、前の余白 8 より 22 ずつ高くなる。
// 幅: 図の題の左の半分 87 + 実装の右の半分 28 + 52 + 136 + 52 + 141 + 集約点の側 40 = 536。
// 高さ: 598.6875 (0.16.0) + 22 が 3 つ
#[test]
fn spacing_size_of_joins_between_frames() {
    let laid = lay_sized(
        RELEASE,
        &[
            ("新機能リリースの流れ", 158.0, 20.0),
            ("要件定義", 64.0, 20.0),
            ("設計", 40.0, 20.0),
            ("画面設計", 72.0, 20.0),
            ("API設計", 67.0, 20.0),
            ("実装", 40.0, 20.0),
            ("フロントエンド", 120.0, 20.0),
            ("バックエンド", 104.0, 20.0),
            ("検証", 40.0, 20.0),
            ("一覧画面", 93.0, 20.0),
            ("登録フォーム", 125.0, 20.0),
            ("テスト", 77.0, 20.0),
            ("検索API", 88.0, 20.0),
            ("登録API", 88.0, 20.0),
            ("結合テスト", 109.0, 20.0),
            ("受入テスト", 109.0, 20.0),
            ("公開", 53.0, 20.0),
        ],
    );
    let extent = laid.extent();
    near(extent.width, 536.0, "幅");
    near(extent.height, 664.6875, "高さ");
}

const DETAILS: &str = "---
markdag:
    relations:
        join:
            - 画面を作る/* --> 画面 完了
        depends:
            - 画面の絵を描く --> 知らせを送る
---

# 予約の画面

## 画面を作る
- 画面の絵を描く
- 予約の入力欄を作る
    - 日付を選ぶ欄
    - 名前と電話番号の欄
- 知らせを送る
- 文字の誤りを直す

## 画面 完了
";

// 枠のない、左から右の図。横に続く間隔 4 つが 28 ずつ縮み、高さは 0.16.0 と同じ。
// 幅: 96 + 52 + 96 + 52 + 246 + 52 + 248 + 52 + 85 = 979
#[test]
fn spacing_size_of_nodes_with_details() {
    let laid = lay_sized(
        DETAILS,
        &[
            ("予約の画面", 80.0, 20.0),
            ("画面を作る", 80.0, 20.0),
            ("画面の絵を描く", 230.0, 67.0),
            ("予約の入力欄を作る", 236.0, 67.0),
            ("日付を選ぶ欄", 117.0, 20.0),
            ("名前と電話番号の欄", 206.0, 49.0),
            ("知らせを送る", 232.0, 49.0),
            ("文字の誤りを直す", 149.0, 20.0),
            ("画面 完了", 69.0, 20.0),
        ],
    );
    let extent = laid.extent();
    near(extent.width, 979.0, "幅");
    near(extent.height, 231.03125, "高さ");
}
