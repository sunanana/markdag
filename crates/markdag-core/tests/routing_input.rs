// 線の道筋の計算に渡す値と、返る形の確かめ。
//   - 上から下の親子の間隔 (spacing_depth_down) を、左から右の間隔と別に決められる。書かなければ左から右の半分
//   - 向きを書いた、配置上の親を含まない枠の一覧 (routing.frame_entries)
//   - 測った値、道筋だけを求める線、描かない根は、渡しても渡さなくてもノードと枠の矩形が同じ
//   - 境界の JSON の形
// 期待は決まりから書く。ノードの大きさは、幅が文字数 x 8 + 16、高さが 20 の決めた値
use indexmap::IndexMap;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions};
use markdag_core::layout::pipeline::{
    LayoutDocumentResult, layout_document, layout_document_with_routing,
};
use markdag_core::layout::project::VisibleEdgeKind;
use markdag_core::layout::ranges::base_gap;
use markdag_core::layout::routing::{
    Anchor, ExtraLine, FrameEntry, Measured, On, RoutedLine, RoutingInput, Side, Split, Title,
};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutError, LayoutInput, LayoutInputEdge, LayoutInputNode,
};
use serde_json::{Value, json};

struct Doc {
    input: LayoutInput,
    groups: Vec<GroupDef>,
    groups_of: IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
}

fn doc(source: &str) -> Doc {
    let parsed = parse_document(source);
    let model = build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    );
    Doc {
        input: LayoutInput {
            name: "routing-input".to_string(),
            nodes: parsed
                .nodes
                .iter()
                .map(|node| LayoutInputNode {
                    id: node.id,
                    label: node.ref_text.clone(),
                    width: node.ref_text.chars().count() as f64 * 8.0 + 16.0,
                    height: 20.0,
                    groups: node.groups.clone(),
                })
                .collect(),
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
        },
        groups: model.groups.clone(),
        groups_of: model.groups_of.clone(),
        direction: model.direction,
    }
}

impl Doc {
    fn options(&self) -> LayoutOptions {
        LayoutOptions {
            direction: self.direction,
            ..LAYOUT_DEFAULTS
        }
    }

    fn try_with(&self, options: LayoutOptions) -> Result<LayoutDocumentResult, LayoutError> {
        layout_document(
            &self.input,
            &self.groups,
            &self.groups_of,
            Some(options),
            None,
        )
    }

    fn try_routed(&self, routing: &RoutingInput) -> Result<LayoutDocumentResult, LayoutError> {
        layout_document_with_routing(
            &self.input,
            &self.groups,
            &self.groups_of,
            Some(self.options()),
            None,
            routing,
        )
    }

    fn lay(&self) -> LayoutDocumentResult {
        self.try_with(self.options()).expect("配置できる")
    }

    fn id(&self, label: &str) -> u32 {
        let mut found = self.input.nodes.iter().filter(|node| node.label == label);
        let id = found.next().expect("ラベルのノードがある").id;
        assert!(found.next().is_none(), "「{label}」が 1 つだけ");
        id
    }

    fn ids(&self, labels: &[&str]) -> Vec<u32> {
        labels.iter().map(|label| self.id(label)).collect()
    }
}

fn entries(source: &str) -> (Doc, Vec<FrameEntry>) {
    let doc = doc(source);
    let entries = doc.lay().routing.frame_entries;
    (doc, entries)
}

// ---- 間隔 ----

// 上から下の図の、親の下の端から子の上の端まで
fn gap_between_parent_and_child(spacing_horizontal: f64, spacing_depth_down: Option<f64>) -> f64 {
    let doc = doc("---\nmarkdag:\n    direction: TB\n---\n# 根\n\n## 子\n");
    let result = doc
        .try_with(LayoutOptions {
            spacing_horizontal,
            spacing_depth_down,
            ..doc.options()
        })
        .expect("配置できる");
    let (parent, child) = (result.rects[&doc.id("根")], result.rects[&doc.id("子")]);
    child.y - (parent.y + parent.height)
}

#[test]
fn routing_input_down_spacing_is_half_of_the_right_spacing_unless_written() {
    for (horizontal, down, expected) in [
        (80.0, None, 40.0),
        (60.0, None, 30.0),
        (60.0, Some(40.0), 40.0),
        (80.0, Some(0.0), 0.0),
    ] {
        assert_eq!(
            gap_between_parent_and_child(horizontal, down),
            expected,
            "左から右 {horizontal}、上から下 {down:?}"
        );
        let options = LayoutOptions {
            spacing_horizontal: horizontal,
            spacing_depth_down: down,
            ..LAYOUT_DEFAULTS
        };
        assert_eq!(base_gap(&options), expected);
    }
}

#[test]
fn routing_input_down_spacing_does_not_move_a_diagram_from_left_to_right() {
    let doc = doc("# 根\n\n## 子\n- 孫\n");
    let wide = LayoutOptions {
        spacing_depth_down: Some(200.0),
        ..doc.options()
    };
    assert_eq!(doc.try_with(wide).unwrap(), doc.lay());
}

// 枠の集約点を置く側の幅 (枠の右の辺まで) も、上から下の間隔と同じ値から決まる
#[test]
fn routing_input_down_spacing_sets_the_room_of_a_join_point() {
    let doc = doc(
        "---\nmarkdag:\n    groups:\n        g: {boundary: true}\n    relations:\n        join:\n            - 甲 & 乙 --> 先\n---\n# 根\n\n## 甲 %g\n## 乙 %g\n## 先\n",
    );
    for (down, expected) in [(None, 30.0), (Some(24.0), 24.0)] {
        let result = doc
            .try_with(LayoutOptions {
                spacing_horizontal: 60.0,
                spacing_depth_down: down,
                ..doc.options()
            })
            .unwrap();
        assert_eq!(result.aggregates.len(), 1);
        let room = result.frames[0].room.expect("集約点を置く枠に room がある");
        assert_eq!((room.right, room.bottom), (expected, 0.0), "{down:?}");
    }
}

#[test]
fn routing_input_down_spacing_takes_zero_to_a_million() {
    let doc = doc("---\nmarkdag:\n    direction: TB\n---\n# 根\n\n## 子\n");
    let run = |down: f64| {
        doc.try_with(LayoutOptions {
            spacing_depth_down: Some(down),
            ..doc.options()
        })
    };
    for down in [0.0, 1e6] {
        assert!(run(down).is_ok(), "{down} は通る");
    }
    for down in [-1.0, 1e6 + 1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let error = run(down).expect_err("誤りになる");
        assert!(error.message.contains("spacingDepthDown"), "{error}");
    }
}

#[test]
fn routing_input_down_spacing_is_left_out_of_the_json_unless_written() {
    let plain = LayoutOptions {
        spacing_depth_down: None,
        ..LAYOUT_DEFAULTS
    };
    let json = serde_json::to_value(&plain).unwrap();
    assert!(json.get("spacingDepthDown").is_none());
    assert_eq!(
        serde_json::from_value::<LayoutOptions>(json).unwrap(),
        plain
    );
    let written = LayoutOptions {
        spacing_depth_down: Some(40.0),
        ..LAYOUT_DEFAULTS
    };
    let json = serde_json::to_value(&written).unwrap();
    assert_eq!(json["spacingDepthDown"], json!(40));
    assert_eq!(
        serde_json::from_value::<LayoutOptions>(json).unwrap(),
        written
    );
}

// ---- 枠の入口 ----

const PARENTLESS_TB_IN_LR: &str = include_str!(
    "../../../testdata/acceptance/layout-direction/library/parentless-frame-tb-in-lr/input.md"
);

#[test]
fn routing_input_entry_of_siblings_from_top_to_bottom_in_left_to_right() {
    let (doc, found) = entries(PARENTLESS_TB_IN_LR);
    let expected = FrameEntry {
        group: 0,
        member: doc.id("画面"),
        parent: doc.id("設計"),
        roots: doc.ids(&["画面", "API"]),
        direction: Direction::Tb,
        outer_direction: Direction::Lr,
        drawn: true,
    };
    assert_eq!(found, std::slice::from_ref(&expected));

    // 枠の線を消しても、入口は同じ
    let hidden = PARENTLESS_TB_IN_LR.replace("            boundary: true\n", "");
    assert_ne!(hidden, PARENTLESS_TB_IN_LR);
    let (_, found) = entries(&hidden);
    let expected = FrameEntry {
        drawn: false,
        ..expected
    };
    assert_eq!(found, [expected]);
}

const SAME_DIRECTION: &str = "---\nmarkdag:\n    groups:\n        g: {boundary: true, direction: LR}\n---\n# 根\n\n## 親\n### 一 %g\n### 二 %g\n### 三 %g\n### 四\n";

#[test]
fn routing_input_entry_of_a_frame_with_the_same_direction_as_the_outside() {
    let (doc, found) = entries(SAME_DIRECTION);
    let expected = FrameEntry {
        group: 0,
        member: doc.id("一"),
        parent: doc.id("親"),
        roots: doc.ids(&["一", "二", "三"]),
        direction: Direction::Lr,
        outer_direction: Direction::Lr,
        drawn: true,
    };
    assert_eq!(found, std::slice::from_ref(&expected));

    let (_, found) = entries(
        &SAME_DIRECTION
            .replace("direction: LR}", "direction: TB}")
            .replace("markdag:\n", "markdag:\n    direction: TB\n"),
    );
    let expected = FrameEntry {
        direction: Direction::Tb,
        outer_direction: Direction::Tb,
        ..expected
    };
    assert_eq!(found, [expected]);
}

#[test]
fn routing_input_no_entry_without_a_written_direction() {
    let plain = SAME_DIRECTION.replace(", direction: LR", "");
    for source in [
        plain.clone(),
        plain.replace("markdag:\n", "markdag:\n    direction: TB\n"),
    ] {
        let (doc, found) = entries(&source);
        assert_eq!(doc.lay().frames.len(), 1);
        assert_eq!(found, []);
    }
}

// 根が 1 つの枠も入る (分かれる線を持つかは、受け取る側が根の数で見る)
#[test]
fn routing_input_entry_of_a_frame_with_one_root() {
    let (doc, found) = entries(
        "---\nmarkdag:\n    groups:\n        g: {boundary: true, direction: TB}\n---\n# 根\n\n## 親 %g\n### 一\n### 二\n",
    );
    assert_eq!(
        found,
        [FrameEntry {
            group: 0,
            member: doc.id("親"),
            parent: doc.id("根"),
            roots: doc.ids(&["親"]),
            direction: Direction::Tb,
            outer_direction: Direction::Lr,
            drawn: true,
        }]
    );
}

// 図の根を含む枠には、入る線がない
#[test]
fn routing_input_no_entry_of_a_frame_around_the_root() {
    let (doc, found) = entries(
        "---\nmarkdag:\n    groups:\n        g: {boundary: true, direction: TB}\n---\n# 根 %g\n\n## 一\n## 二\n",
    );
    assert_eq!(doc.lay().frames.len(), 1);
    assert_eq!(found, []);
}

// 並びはグループを書いた順ではなくドキュメントの順。同じノードから始まる枠は外側が先で、外の向きは、すぐ外の枠の向き
#[test]
fn routing_input_entries_follow_the_document_from_the_outside() {
    let (doc, found) = entries(
        "---\nmarkdag:\n    groups:\n        last: {boundary: true, direction: TB}\n        deep: {boundary: true, direction: LR}\n        inner: {boundary: true, direction: TB}\n        outer: {boundary: true, direction: TB}\n---\n# 根\n\n## 前\n### 一 %outer %inner\n### 二 %outer %inner\n- 甲 %deep\n- 乙 %deep\n### 三 %outer\n## 後\n### 四 %last\n### 五 %last\n",
    );
    let brief: Vec<_> = found
        .iter()
        .map(|entry| {
            let directions = (entry.direction, entry.outer_direction);
            (entry.group, entry.roots.clone(), directions)
        })
        .collect();
    let (lr, tb) = (Direction::Lr, Direction::Tb);
    assert_eq!(
        brief,
        [
            (3, doc.ids(&["一", "二", "三"]), (tb, lr)),
            (2, doc.ids(&["一", "二"]), (tb, tb)),
            (1, doc.ids(&["甲", "乙"]), (lr, tb)),
            (0, doc.ids(&["四", "五"]), (tb, lr)),
        ]
    );
}

// 同じグループでもメンバーが離れていれば枠は 2 つで、member で見分ける
#[test]
fn routing_input_entries_of_one_group_apart_differ_in_member() {
    let (doc, found) = entries(
        "---\nmarkdag:\n    groups:\n        g: {boundary: true, direction: TB}\n---\n# 根\n\n## 前\n### 一 %g\n### 二 %g\n## 後\n### 三 %g\n### 四 %g\n",
    );
    let places: Vec<(usize, u32)> = found
        .iter()
        .map(|entry| (entry.group, entry.member))
        .collect();
    assert_eq!(places, [(0, doc.id("一")), (0, doc.id("三"))]);
}

// 閉じた枝の中の枠は図に出ないので、入口もない
#[test]
fn routing_input_no_entry_in_a_folded_branch() {
    let mut doc = doc(PARENTLESS_TB_IN_LR);
    doc.input.folded = doc.ids(&["設計"]);
    assert_eq!(doc.lay().routing.frame_entries, []);
}

// ---- 渡す値 ----

// 全部の欄を入れた入力
fn full_input(doc: &Doc) -> RoutingInput {
    let nodes = &doc.input.nodes;
    RoutingInput {
        measured: Measured {
            titles: nodes
                .iter()
                .map(|node| {
                    let title = Title {
                        middle: node.height / 2.0 + 3.0,
                        right: node.width - 4.0,
                        open: node.id % 2 == 0,
                        boxed: false,
                    };
                    (node.id, title)
                })
                .collect(),
            labels: (0..doc.groups.len())
                .map(|group| (group, 64.5 + group as f64))
                .collect(),
        },
        extra_lines: vec![ExtraLine {
            source: nodes[nodes.len() - 1].id,
            target: nodes[1].id,
            kind: VisibleEdgeKind::Chain,
            key: "消えた線".to_string(),
        }],
        hidden_root: Some(nodes[0].id),
    }
}

#[test]
fn routing_input_does_not_move_nodes_or_frames() {
    let undirected = SAME_DIRECTION.replace(", direction: LR", "");
    let no_frames = "# 根\n\n## 一\n- 二\n- 三\n## 四\n";
    for source in [PARENTLESS_TB_IN_LR, SAME_DIRECTION, &undirected, no_frames] {
        let doc = doc(source);
        let plain = doc.lay();
        let given = doc.try_routed(&full_input(&doc)).expect("配置できる");
        assert_eq!(given.graph, plain.graph);
        assert_eq!(given.rects, plain.rects);
        assert_eq!(given.gaps, plain.gaps);
        assert_eq!(given.planned_x, plain.planned_x);
        assert_eq!(given.frames, plain.frames);
        assert_eq!(given.aggregates, plain.aggregates);
        assert_eq!(given.bounds, plain.bounds);
        assert_eq!(given.routing.frame_entries, plain.routing.frame_entries);
        assert_eq!(
            doc.try_routed(&RoutingInput::default())
                .expect("配置できる"),
            plain
        );
    }
}

#[test]
fn routing_input_measured_numbers_are_finite() {
    let doc = doc("# 根\n\n## 子\n");
    let title = |middle: f64, right: f64| RoutingInput {
        measured: Measured {
            titles: IndexMap::from([(
                2,
                Title {
                    middle,
                    right,
                    open: false,
                    boxed: false,
                },
            )]),
            labels: IndexMap::new(),
        },
        ..RoutingInput::default()
    };
    let label = |width: f64| RoutingInput {
        measured: Measured {
            titles: IndexMap::new(),
            labels: IndexMap::from([(0, width)]),
        },
        ..RoutingInput::default()
    };
    for (given, name) in [
        (title(f64::NAN, 10.0), "measured.titles"),
        (title(10.0, f64::INFINITY), "measured.titles"),
        (label(f64::NAN), "measured.labels"),
        (label(1e300), "measured.labels"),
    ] {
        let error = doc.try_routed(&given).expect_err("誤りになる");
        assert!(error.message.contains(name), "{error}");
    }
    // 図にないノードとグループの値は、読まないだけ
    let mut unknown = title(0.0, -5.0);
    unknown.measured.titles.insert(99, titled(1.0));
    unknown.measured.labels.insert(7, 12.0);
    assert!(doc.try_routed(&unknown).is_ok());
}

fn titled(middle: f64) -> Title {
    Title {
        middle,
        right: middle,
        open: true,
        boxed: false,
    }
}

// ---- 境界の JSON ----

#[test]
fn routing_input_json_takes_pairs_and_every_field_is_optional() {
    let read = |json: Value| serde_json::from_value::<RoutingInput>(json).expect("読める");
    assert_eq!(read(json!({})), RoutingInput::default());
    assert_eq!(
        read(
            json!({ "measured": { "titles": [[3, { "middle": 10, "right": 42.5, "open": true }]] } })
        ),
        RoutingInput {
            measured: Measured {
                titles: IndexMap::from([(
                    3,
                    Title {
                        middle: 10.0,
                        right: 42.5,
                        open: true,
                        boxed: false
                    }
                )]),
                labels: IndexMap::new(),
            },
            ..RoutingInput::default()
        }
    );
    assert_eq!(
        read(json!({
            "measured": { "labels": [[0, 88]] },
            "extraLines": [{ "source": 4, "target": 2, "kind": "depends", "key": "k" }],
            "hiddenRoot": 1,
        })),
        RoutingInput {
            measured: Measured {
                titles: IndexMap::new(),
                labels: IndexMap::from([(0, 88.0)]),
            },
            extra_lines: vec![ExtraLine {
                source: 4,
                target: 2,
                kind: VisibleEdgeKind::Depends,
                key: "k".to_string(),
            }],
            hidden_root: Some(1),
        }
    );
}

#[test]
fn routing_input_result_json_has_the_agreed_fields() {
    let doc = doc(PARENTLESS_TB_IN_LR);
    let json = serde_json::to_value(doc.lay()).unwrap();
    let routing = json["routing"].as_object().expect("routing はいつもある");
    let mut keys: Vec<&str> = routing.keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "bounds",
            "frameEntries",
            "joins",
            "labelShifts",
            "lines",
            "stats"
        ]
    );
    assert_eq!(
        routing["frameEntries"],
        json!([{
            "group": 0,
            "member": doc.id("画面"),
            "parent": doc.id("設計"),
            "roots": doc.ids(&["画面", "API"]),
            "direction": "TB",
            "outerDirection": "LR",
            "drawn": true,
        }])
    );
    let mut stats: Vec<&str> = routing["stats"]
        .as_object()
        .expect("stats はオブジェクト")
        .keys()
        .map(String::as_str)
        .collect();
    stats.sort_unstable();
    assert_eq!(
        stats,
        [
            "forced",
            "hitLimit",
            "overBudget",
            "pushed",
            "tight",
            "widened"
        ]
    );
}

#[test]
fn routing_input_line_json_names_what_each_segment_moves_with() {
    let node = |id: u32, side: Side| {
        Some(Anchor {
            on: On::Node(id),
            side,
        })
    };
    let line = RoutedLine {
        edge: Some(0),
        extra: None,
        points: vec![[0.0, 10.0], [20.0, 10.0], [20.0, 40.5]],
        join_at: Some(1),
        split: Some(Split {
            segment: 1,
            length: 4.5,
        }),
        bundle: 2,
        arrow: true,
        back: false,
        forced: false,
        anchors: vec![
            node(3, Side::Title),
            Some(Anchor {
                on: On::Frame {
                    group: 1,
                    member: 4,
                },
                side: Side::Left,
            }),
        ],
        start_anchors: [node(3, Side::Right), node(3, Side::Title)],
        end_anchors: [
            Some(Anchor {
                on: On::Join(0),
                side: Side::Middle,
            }),
            None,
        ],
    };
    let json = serde_json::to_value(&line).unwrap();
    assert_eq!(
        json,
        json!({
            "edge": 0,
            "points": [[0, 10], [20, 10], [20, 40.5]],
            "joinAt": 1,
            "split": { "segment": 1, "length": 4.5 },
            "bundle": 2,
            "arrow": true,
            "back": false,
            "forced": false,
            "anchors": [
                { "on": { "node": 3 }, "side": "title" },
                { "on": { "frame": { "group": 1, "member": 4 } }, "side": "left" },
            ],
            "startAnchors": [
                { "on": { "node": 3 }, "side": "right" },
                { "on": { "node": 3 }, "side": "title" },
            ],
            "endAnchors": [{ "on": { "join": 0 }, "side": "middle" }, null],
        })
    );
    assert_eq!(serde_json::from_value::<RoutedLine>(json).unwrap(), line);
}
