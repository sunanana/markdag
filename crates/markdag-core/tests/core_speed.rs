// 計算の時間が、文書の大きさの 2 乗で増えないことを、公開の入口から確かめる。
// 時間の絶対値は混み具合と機械で変わるので見ない。大きさを 4 倍にしたときの時間の比で判定する
// (2 乗なら 16 倍前後、比例なら 4 倍前後)。時間を見るテストの関数名は speed_、答えを見るものは same_ で始める
use std::collections::HashSet;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use indexmap::IndexMap;
use markdag_core::edit::edit_source;
use markdag_core::layout::aggregate::{
    JoinAggregate, assign_aggregate_frames, assign_anchors, assign_point_ranges, join_aggregates,
    place_after_common_parent,
};
use markdag_core::layout::frames::{Frame, FrameBlock, FrameBlocks, compute_frames, frame_blocks};
use markdag_core::layout::layout::{
    LAYOUT_DEFAULTS, LayoutOptions, PlacedEdge, PlacedNode, layout_children_of,
};
use markdag_core::layout::pipeline::layout_document;
use markdag_core::layout::project::{
    VisibleEdge, VisibleEdgeKind, VisibleGraph, VisibleNode, project,
};
use markdag_core::layout::ranges::{
    DirectionRange, EdgeInput, RangeTree, direction_ranges, edges_under_siblings,
};
use markdag_core::model::locator::FrontmatterLocator;
use markdag_core::model::model::{ModelOptions, build_model, format_diagnostics};
use markdag_core::model::util::JsValue;
use markdag_core::parse::{parse_document, parse_yaml};
use markdag_core::types::{
    Direction, EditOp, EditSourceResult, GraphModel, GroupDef, LayoutInput, LayoutInputEdge,
    LayoutInputNode, NodeTarget, ParsedDocument, PathStep, Rect,
};
use serde_json::Value;

// 大きさを 4 倍にしたときに許す時間の比
const LARGEST_RATIO: f64 = 9.0;

// 時間を計るテストどうしが並んで動くと、互いの時間を延ばす。計る間は 1 つだけにする
static TURN: Mutex<()> = Mutex::new(());

fn timed(run: impl Fn()) -> Duration {
    let begun = Instant::now();
    run();
    begun.elapsed()
}

// base と other を交互に動かし、それぞれのいちばん速かった時間と、その比 (other が base の何倍か) を返す。
// 3 回ずつ動かして比が limit に届かなければ終わる。届いたら、少し待ちながら 20 回まで測り直す。
// 混んでいると、長く動く other だけが毎回割り込まれ、短い base は割り込まれずに済む回がある。
// 測り直すときは、base を repeats 回続けて動かして、割り込まれやすさをそろえる
fn compared(
    limit: f64,
    repeats: u32,
    base: impl Fn(),
    other: impl Fn(),
) -> (Duration, Duration, f64) {
    let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let fastest_of = |rounds: usize, repeats: u32, pause: Duration| {
        let mut fastest = (Duration::MAX, Duration::MAX);
        let mut ratio = f64::MAX;
        for round in 1..=rounds {
            std::thread::sleep(pause);
            let short = timed(|| (0..repeats).for_each(|_| base())) / repeats;
            fastest = (fastest.0.min(short), fastest.1.min(timed(&other)));
            ratio = fastest.1.as_secs_f64() / fastest.0.as_secs_f64();
            if round >= 3 && ratio < limit {
                break;
            }
        }
        (fastest.0, fastest.1, ratio)
    };
    let first = fastest_of(3, 1, Duration::ZERO);
    if first.2 < limit {
        return first;
    }
    fastest_of(20, repeats, Duration::from_millis(50))
}

// size と、その 4 倍の大きさの入力を作って run に渡し、時間の比が境より小さいことを確かめる
fn assert_not_quadratic<T>(size: usize, make: impl Fn(usize) -> T, run: impl Fn(&T)) {
    let (small, large) = (make(size), make(size * 4));
    let (short, long, ratio) = compared(LARGEST_RATIO, 4, || run(&small), || run(&large));
    println!("{size}: {short:?}、{}: {long:?}、比 {ratio:.1}", size * 4);
    assert!(
        ratio < LARGEST_RATIO,
        "大きさを 4 倍にすると {ratio:.1} 倍かかる ({short:?} → {long:?})"
    );
}

fn key(name: &str) -> PathStep {
    PathStep::Key(name.to_string())
}

#[test]
fn speed_positions_in_long_frontmatter() {
    assert_not_quadratic(
        4000,
        |count| {
            let items: String = (0..count).map(|index| format!("  - n{index}\n")).collect();
            (count, format!("---\nlist:\n{items}---\n"))
        },
        |(count, source)| {
            let locator = FrontmatterLocator::new(Some(source));
            for index in 0..*count {
                let at = locator.value(&[key("list"), PathStep::Index(index)], None);
                assert_eq!(at.map(|at| at.line as usize), Some(index + 3));
            }
        },
    );
}

// n 個のキーを持つ写像の frontmatter
fn many_keys(count: usize) -> String {
    let keys: String = (0..count)
        .map(|index| format!("  key{index}: 1\n"))
        .collect();
    format!("---\nmap:\n{keys}---\n# R\n")
}

#[test]
fn speed_keys_in_position_tree() {
    assert_not_quadratic(4000, many_keys, |source| {
        let locator = FrontmatterLocator::new(Some(source));
        assert_eq!(locator.syntax_errors(), Vec::new());
    });
}

#[test]
fn speed_keys_in_frontmatter_value() {
    assert_not_quadratic(4000, many_keys, |source| {
        assert!(matches!(
            parse_document(source).frontmatter,
            JsValue::Object(entries) if entries.contains_key("map")
        ));
    });
}

// 重複とみなすキーは、解決した値の型も字も等しいものだけ。frontmatter の行、誤りの位置 (行、桁、長さ)、
// 読めたときのキーの並びを、値の読み取りと位置の木の両方で確かめる
#[test]
fn same_duplicate_keys_by_type_and_value() {
    type Case = (
        &'static str,
        &'static [(u32, u32, u32)],
        &'static [&'static str],
    );
    let cases: [Case; 17] = [
        ("1: a\n\"1\": b\n1.0: c", &[(4, 1, 6)], &[]),
        ("\"1\": a\n1: b\n'1': c", &[(4, 1, 6)], &[]),
        ("1: a\n1.0: b\n\"1\": c", &[(3, 1, 6)], &[]),
        ("1: a\n\"1\": b", &[], &["1"]),
        ("true: a\n\"true\": b", &[], &["true"]),
        ("true: a\nTrue: b", &[(3, 1, 7)], &[]),
        ("null: a\n~: b\n: c", &[(3, 1, 4), (4, 1, 3)], &[]),
        ("~: a\n\"\": b\n\"null\": c", &[], &["", "null"]),
        (".nan: a\n.NaN: b", &[], &["NaN"]),
        ("-0: a\n0: b", &[(3, 1, 4)], &[]),
        ("1: a\n1.0: b", &[(3, 1, 6)], &[]),
        (".inf: a\n-.inf: b\n.Inf: c", &[(4, 1, 7)], &[]),
        ("? [a, b]\n: 1\n? [a, b]\n: 2", &[], &["[ a, b ]"]),
        ("? [a]\n: 1\n\"[ a ]\": 2", &[], &["[ a ]"]),
        ("x: &k name\n*k : 1\nname: 2\n*k : 3", &[], &["x", "name"]),
        ("a: 1\nb: 2\na: 3\na: 4", &[(4, 1, 4), (5, 1, 4)], &[]),
        ("? a\n? a\na:", &[(3, 1, 3), (4, 1, 2)], &[]),
    ];
    for (keys, errors, names) in cases {
        let source = format!("---\n{keys}\n---\n# R\n");
        let found: Vec<(u32, u32, u32)> = FrontmatterLocator::new(Some(&source))
            .syntax_errors()
            .into_iter()
            .map(|error| {
                assert_eq!(error.message, "Map keys must be unique", "{keys:?}");
                let at = error.at.expect("キーの位置");
                (at.line, at.column, at.length)
            })
            .collect();
        assert_eq!(found, errors, "{keys:?} の誤りの位置");
        let JsValue::Object(entries) = parse_document(&source).frontmatter else {
            panic!("{keys:?} の frontmatter は写像");
        };
        let read: Vec<&str> = entries.keys().map(String::as_str).collect();
        assert_eq!(read, names, "{keys:?} のキー");
    }
}

// 解析の 1 回が、frontmatter の YAML を読む時間のほかにほとんどかからないこと (読む回数が 1 回であること)
#[test]
fn speed_frontmatter_is_read_once() {
    let source = format!("{}\n- a %g\n", many_keys(4000).replace("map:", "markdag:"));
    let yaml = source.split("---\n").nth(1).expect("frontmatter の中身");
    let (once, whole, ratio) = compared(
        1.6,
        1,
        || assert!(parse_yaml(yaml).is_some()),
        || assert!(parse_document(&source).extracted),
    );
    println!("YAML 1 回: {once:?}、解析: {whole:?}、比 {ratio:.2}");
    assert!(ratio < 1.6, "YAML を 1 回読む時間の {ratio:.2} 倍かかる");
}

// frontmatter の囲いの書き方ごとの、markdag の文書か、読んだ値、ノードの名前とグループと行の範囲
#[test]
fn same_nodes_and_lines_for_each_frontmatter_fence() {
    let cases: [(&str, bool, &str, &str); 18] = [
        ("# R\n\n- a %g\n", false, "{}", "R@0-1 a %g@2-3"),
        (
            "---\nmarkdag: {}\n# R\n\n- a %g\n",
            false,
            "{}",
            "R@2-3 a %g@4-5",
        ),
        ("---\n---\n# R\n\n- a %g\n", false, "{}", "R@2-3 a %g@4-5"),
        (
            "---\r\n---\r\n# R\r\n\r\n- a %g\r\n",
            false,
            "{}",
            "R@2-3 a %g@4-5",
        ),
        (
            "---\r\ntitle: T\r\nmarkdag:\r\n  a: 1\r\n---\r\n# R\r\n\r\n- a %g\r\n",
            true,
            "{\"title\":\"T\",\"markdag\":{\"a\":1}}",
            "R@5-6 a%g@7-8",
        ),
        (
            "\u{feff}---\nmarkdag: {}\n---\n# R\n\n- a %g\n",
            true,
            "{\"markdag\":{}}",
            "R@3-4 a%g@5-6",
        ),
        (
            "---\nmarkdag: [\n---\n# R\n\n- a %g\n",
            false,
            "{}",
            "R@3-4 a %g@5-6",
        ),
        (
            "---\n- markdag\n---\n# R\n\n- a %g\n",
            false,
            "[\"markdag\"]",
            "R@3-4 a %g@5-6",
        ),
        (
            "---\ntitle: T\n---\n- a %g\n",
            false,
            "{\"title\":\"T\"}",
            "a %g@3-4",
        ),
        (
            "---\nmarkdag: {}\n--- \n# R\n\n- a %g\n---\n- b %g\n",
            false,
            "{}",
            "R@3-4 a %g@5-6 b %g@7-8",
        ),
        (
            "---\nmarkdag: {}\n---\n# R\n\n- a %g\n\n---\n\n- b %g\n---\n",
            true,
            "{\"markdag\":{}}",
            "R@3-4 a%g@5-7 b%g@9-10",
        ),
        (
            "---\nmarkdag:\n  list:\n  - x %g\n  - \"[X] y #k:v\"\n---\n# R\n\n- [X] a %g\n",
            true,
            "{\"markdag\":{\"list\":[\"x %g\",\"[X] y #k:v\"]}}",
            "R@6-7 a%g@8-9",
        ),
        (
            "---\nmarkdag: |\n\n  # x %g\n\n---\n- a %g\n",
            true,
            "{\"markdag\":\"\\n# x %g\\n\"}",
            "a%g@6-7",
        ),
        ("---\nmarkdag: {}\n---\n", true, "{\"markdag\":{}}", "@-"),
        ("---\nmarkdag: {}\n---", false, "{}", "markdag: {}@1-3"),
        (
            "---\n\nmarkdag: {}\n\n---\n- a %g\n",
            true,
            "{\"markdag\":{}}",
            "a%g@5-6",
        ),
        (
            "---\ntitle: 題\nmarkdag:\n---\n- a %g\n- b\n",
            true,
            "{\"title\":\"題\",\"markdag\":null}",
            "題@- a%g@4-5 b@5-6",
        ),
        (
            "---\n\n---\nmarkdag: {}\n---\n- a %g\n",
            false,
            "{}",
            "markdag: {}@3-5 a %g@5-6",
        ),
    ];
    for (source, extracted, frontmatter, nodes) in cases {
        let parsed = parse_document(source);
        assert_eq!(parsed.extracted, extracted, "{source:?}");
        let value = serde_json::to_string(&parsed.frontmatter).expect("frontmatter の JSON");
        assert_eq!(value, frontmatter, "{source:?}");
        let found: Vec<String> = parsed
            .nodes
            .iter()
            .map(|node| {
                let groups: String = node.groups.iter().map(|name| format!("%{name}")).collect();
                let lines = node.lines.as_ref().map_or("-".to_string(), |lines| {
                    format!("{}-{}", lines.start, lines.end)
                });
                format!("{}{groups}@{lines}", node.ref_text)
            })
            .collect();
        assert_eq!(found.join(" "), nodes, "{source:?}");
    }
}

fn model_of(parsed: &ParsedDocument, source: Option<&str>) -> GraphModel {
    build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        source,
        &ModelOptions::default(),
    )
}

// 前半のノードから後半のノードへ、名前で指した線を 1 本ずつ引く
fn paired_relations(count: usize) -> ParsedDocument {
    let half = count / 2;
    let relations: String = (0..half)
        .map(|index| format!("            - n{index} --> n{}\n", index + half))
        .collect();
    let items: String = (0..count).map(|index| format!("- n{index}\n")).collect();
    parse_document(&format!(
        "---\nmarkdag:\n    relations:\n        depends:\n{relations}---\n# R\n\n{items}"
    ))
}

#[test]
fn speed_references_by_name() {
    assert_not_quadratic(2000, paired_relations, |parsed| {
        let model = model_of(parsed, None);
        assert_eq!(model.relations.len(), (parsed.nodes.len() - 1) / 2);
        assert_eq!(model.diagnostics, Vec::new());
    });
}

// 章ごとに同じ工程の名前がくり返し、線は「章/工程」で指す
fn chapters(count: usize) -> String {
    let steps = ["設計", "実装", "テスト", "確認"];
    let total = count / 5;
    let relations: String = (0..total - 1)
        .map(|index| {
            let (from, to) = (steps[index % 4], steps[(index + 1) % 4]);
            format!("            - 章{index}/{from} --> 章{}/{to}\n", index + 1)
        })
        .collect();
    let items: String = (0..total)
        .map(|index| {
            let steps: String = steps.iter().map(|step| format!("    - {step}\n")).collect();
            format!("- 章{index}\n{steps}")
        })
        .collect();
    format!("---\nmarkdag:\n    relations:\n        depends:\n{relations}---\n# R\n\n{items}")
}

#[test]
fn speed_references_through_ancestors() {
    assert_not_quadratic(
        1500,
        |count| parse_document(&chapters(count)),
        |parsed| {
            let model = model_of(parsed, None);
            assert_eq!(model.relations.len(), parsed.nodes.len() / 5 - 1);
            assert_eq!(model.diagnostics, Vec::new());
        },
    );
}

// 項目ごとに違うグループを付け、その半分だけを frontmatter でも宣言する
#[test]
fn speed_model_of_items_in_different_groups() {
    assert_not_quadratic(
        3000,
        |count| {
            let defined: String = (0..count)
                .step_by(2)
                .map(|index| format!("    g{index}: {{ boundary: false }}\n"))
                .collect();
            let items: String = (0..count)
                .map(|index| format!("- n{index} %g{index}\n"))
                .collect();
            let source = format!("---\nmarkdag:\n  groups:\n{defined}---\n# R\n\n{items}");
            (count, parse_document(&source))
        },
        |(count, parsed)| {
            let groups = model_of(parsed, None).groups;
            // 宣言したものが先に、宣言のないものが本文の順にあとへ続く
            let expected = (0..*count).step_by(2).chain((1..*count).step_by(2));
            assert!(
                groups
                    .iter()
                    .map(|group| group.id.clone())
                    .eq(expected.map(|index| format!("g{index}")))
            );
        },
    );
}

// 参照の答え方 (決まる、同じ名前が複数、祖先つき、前方一致の候補、名前のないノードの中の文字、$id の重複と綴り違い、近い候補)
#[test]
fn same_answers_for_references() {
    let source = include_str!("fixtures/core_speed/references.md");
    let model = model_of(&parse_document(source), Some(source));
    let relations: Vec<String> = model
        .relations
        .iter()
        .map(|relation| format!("{}>{}", relation.source, relation.target))
        .collect();
    assert_eq!(
        format!(
            "{}\n{}\n",
            relations.join(" "),
            format_diagnostics(&model.diagnostics)
        ),
        include_str!("fixtures/core_speed/references.txt")
    );
}

// とても長い名前が 1 つあっても、見つからない参照を 1 件ずつ知らせる
#[test]
fn same_missing_references_beside_a_very_long_name() {
    let source = format!(
        "---\nmarkdag:\n    branches:\n        - foo\n        - bar\n---\n# R\n\n- {}\n- fob\n- baz\n",
        "ab".repeat(33_000)
    );
    let model = model_of(&parse_document(&source), Some(&source));
    let missing: Vec<(&str, Option<&str>)> = model
        .diagnostics
        .iter()
        .map(|item| (item.code.as_str(), item.hint.as_deref()))
        .collect();
    assert_eq!(
        missing,
        [
            ("ref-not-found", Some("もしかして「fob」")),
            ("ref-not-found", Some("もしかして「baz」")),
        ]
    );
}

// 1 本の鎖になる relations。downward は、後ろの組から順に書いた上から下への鎖 (線を足すたびに、行き先の側が長くなる)。
// そうでなければ、上から順に書いた下から上への鎖
fn chain(count: usize, downward: bool) -> ParsedDocument {
    let relations: String = (1..count)
        .map(|index| {
            let (from, to) = if downward {
                (count - 1 - index, count - index)
            } else {
                (index, index - 1)
            };
            format!("            - n{from} --> n{to}\n")
        })
        .collect();
    let items: String = (0..count).map(|index| format!("- n{index}\n")).collect();
    parse_document(&format!(
        "---\nmarkdag:\n    relations:\n        depends:\n{relations}---\n# R\n\n{items}"
    ))
}

fn layout_input(parsed: &ParsedDocument, model: &GraphModel) -> LayoutInput {
    LayoutInput {
        name: String::new(),
        nodes: parsed
            .nodes
            .iter()
            .map(|node| LayoutInputNode {
                id: node.id,
                label: node.ref_text.clone(),
                width: 40.0,
                height: 20.0,
                groups: node.groups.clone(),
            })
            .collect(),
        tree_edges: parsed
            .nodes
            .iter()
            .filter_map(|node| {
                Some(LayoutInputEdge {
                    source: node.parent?,
                    target: node.id,
                })
            })
            .collect(),
        relations: model.relations.clone(),
        suppress_root_line: model.suppress_root_line.clone(),
        folded: Vec::new(),
    }
}

#[test]
fn speed_cycle_check_of_model() {
    for downward in [true, false] {
        assert_not_quadratic(
            600,
            |count| chain(count, downward),
            |parsed| {
                assert_eq!(
                    model_of(parsed, None).relations.len(),
                    parsed.nodes.len() - 2
                );
            },
        );
    }
}

#[test]
fn speed_cycle_check_of_layout() {
    for downward in [true, false] {
        assert_not_quadratic(
            1200,
            |count| {
                let parsed = chain(count, downward);
                layout_input(&parsed, &model_of(&parsed, None))
            },
            |input| {
                let graph = project(input).expect("射影できる");
                assert!(graph.edges.iter().all(|edge| !edge.excluded_from_layout));
            },
        );
    }
}

// 期待値の一覧にある操作の全部を当て、答えが同じことを確かめる
fn assert_same_edits(expected: &str, least: usize) {
    let edits: Value = serde_json::from_str(expected).expect("書き換えの一覧が読める");
    let cases = edits["cases"].as_array().expect("操作の一覧がある");
    assert!(cases.len() >= least);
    for case in cases {
        let document = case["document"].as_str().expect("文書の名前がある");
        let source = edits["documents"][document].as_str().expect("文書がある");
        let op: EditOp = serde_json::from_value(case["op"].clone()).expect("操作が読める");
        let result = serde_json::to_value(edit_source(source, &op)).expect("答えが書ける");
        assert_eq!(result, case["result"], "{document}: {op:?}");
    }
}

// 期待値は 0.16.1 の答え。フロー形式と複数行の値の frontmatter、単独の \r、BOM、番号付きのリストのある文書に、操作の全部を当てたもの
// (BOM のある文書の分は、BOM のない同じ文書での答えの頭に BOM を付けたもの)
#[test]
fn same_edits_for_each_way_of_writing() {
    assert_same_edits(include_str!("fixtures/core_speed/edits.json"), 300);
}

// 期待値は 0.16.1 の答え。参照をいくつも書き直す文書 (コメント、折り返し、別名、フロー形式の混ざった一覧、空になる一覧、
// depends に移る式) に、名前の変更とまとめて消す操作を当てたもの
#[test]
fn same_edits_that_rewrite_references() {
    assert_same_edits(
        include_str!("fixtures/core_speed/reference_edits.json"),
        200,
    );
}

// 平らなリストの項目 n0, n1, …。ordered なら連番の番号付き
fn flat_items(count: usize, ordered: bool) -> String {
    (0..count)
        .map(|index| {
            if ordered {
                format!("{}. n{index}\n", index + 1)
            } else {
                format!("- n{index}\n")
            }
        })
        .collect()
}

fn assert_edits(source: &str, op: &EditOp) {
    let result = edit_source(source, op);
    assert!(
        matches!(result, EditSourceResult::Edited { .. }),
        "{result:?}"
    );
}

fn node_target(id: usize, ref_text: &str) -> NodeTarget {
    NodeTarget {
        id: id as f64,
        ref_text: ref_text.to_string(),
    }
}

// 1 つのノードを指す線が、項目の 4 つに 1 つから出ている文書。指されるノードは最後にある
fn hub(count: usize) -> (String, NodeTarget) {
    let lines: String = (0..count / 4)
        .map(|index| format!("            - n{index} --> 中心\n"))
        .collect();
    let source = format!(
        "---\nmarkdag:\n    relations:\n        depends:\n{lines}---\n# R\n\n{}- 中心\n",
        flat_items(count, false)
    );
    (source, node_target(count + 2, "中心"))
}

#[test]
fn speed_rename_of_a_node_with_many_references() {
    assert_not_quadratic(300, hub, |(source, node)| {
        assert_edits(
            source,
            &EditOp::RenameNode {
                node: node.clone(),
                label: "真ん中".to_string(),
            },
        );
    });
}

#[test]
fn speed_delete_of_a_node_with_many_references() {
    assert_not_quadratic(300, hub, |(source, node)| {
        assert_edits(
            source,
            &EditOp::DeleteNodes {
                nodes: vec![node.clone()],
            },
        );
    });
}

// 見出しの全部を選んで 1 回で書き換える (frontmatter がないので、markdag の指定も足す)
fn assert_editing_all_is_not_quadratic(size: usize, op: impl Fn(Vec<NodeTarget>) -> EditOp) {
    assert_not_quadratic(
        size,
        |count| {
            let headings: String = (0..count).map(|index| format!("## h{index}\n\n")).collect();
            let nodes = (0..count)
                .map(|index| node_target(index + 2, &format!("h{index}")))
                .collect();
            (format!("# R\n\n{headings}"), op(nodes))
        },
        |(source, op)| assert_edits(source, op),
    );
}

#[test]
fn speed_grouping_of_all_the_nodes() {
    assert_editing_all_is_not_quadratic(2000, |nodes| EditOp::GroupNodes { nodes });
}

#[test]
fn speed_tagging_of_all_the_nodes() {
    assert_editing_all_is_not_quadratic(6000, |nodes| EditOp::SetTag {
        nodes,
        key: "z".to_string(),
        value: Some("v".to_string()),
        replace_key: None,
    });
}

#[test]
fn speed_joining_of_all_the_nodes_on_a_chain() {
    assert_not_quadratic(
        800,
        |count| {
            // 合流先から、鎖をたどって全部の始点へ届くか調べる。先頭の 2 つだけは鎖の外
            let relations: String = (3..count)
                .map(|index| format!("            - n{} --> n{index}\n", index - 1))
                .collect();
            let source = format!(
                "---\nmarkdag:\n    relations:\n        depends:\n{relations}---\n# R\n\n{}",
                flat_items(count, false)
            );
            let node = |index: usize| node_target(index + 2, &format!("n{index}"));
            let op = EditOp::JoinInto {
                sources: (0..count).filter(|&index| index != 2).map(node).collect(),
                target: node(2),
            };
            (source, op)
        },
        |(source, op)| assert_edits(source, op),
    );
}

// 番号の印 ($n1、$n2、…) が埋まった文書で、同じ名前の項目を合流させると、続きの番号を項目の数だけ採る
#[test]
fn speed_numbering_of_marks() {
    assert_not_quadratic(
        1000,
        |count| {
            let marked: String = (0..count)
                .map(|index| format!("- n{index} $n{}\n", index + 1))
                .collect();
            let sources = (0..60).map(|index| node_target(count + 2 + index, "x"));
            (
                format!(
                    "---\nmarkdag: {{}}\n---\n# R\n\n{marked}{}- y\n",
                    "- x\n".repeat(60)
                ),
                EditOp::JoinInto {
                    sources: sources.collect(),
                    target: node_target(count + 62, "y"),
                },
            )
        },
        |(source, op)| assert_edits(source, op),
    );
}

// 1 つのノードを、たくさんのグループが members で指す文書
#[test]
fn speed_rename_of_a_node_in_many_groups() {
    assert_not_quadratic(
        200,
        |count| {
            let groups: String = (0..count)
                .map(|index| {
                    format!("        g{index}:\n            members:\n                - 中心\n")
                })
                .collect();
            format!("---\nmarkdag:\n    groups:\n{groups}---\n# R\n\n- 中心\n")
        },
        |source| {
            assert_edits(
                source,
                &EditOp::RenameNode {
                    node: node_target(2, "中心"),
                    label: "真ん中".to_string(),
                },
            );
        },
    );
}

// 1 項目おきにまとめて消す。relations なら、消す項目ごとに線が 1 本ずつ外れる
fn assert_deleting_half_is_not_quadratic(size: usize, relations: bool, ordered: bool) {
    assert_not_quadratic(
        size,
        |count| {
            let lines: String = (0..count / 2)
                .map(|index| format!("            - n{} --> n{}\n", index * 2, index * 2 + 1))
                .collect();
            let head = if relations {
                format!("---\nmarkdag:\n    relations:\n        depends:\n{lines}---\n")
            } else {
                String::new()
            };
            let nodes = (0..count / 2)
                .map(|index| {
                    let at = index * 2;
                    let name = if ordered {
                        format!("{}. n{at}", at + 1)
                    } else {
                        format!("n{at}")
                    };
                    node_target(at + 2, &name)
                })
                .collect();
            (
                format!("{head}# R\n\n{}", flat_items(count, ordered)),
                EditOp::DeleteNodes { nodes },
            )
        },
        |(source, op)| assert_edits(source, op),
    );
}

#[test]
fn speed_delete_of_half_the_items() {
    assert_deleting_half_is_not_quadratic(2500, false, false);
}

#[test]
fn speed_delete_of_half_the_ordered_items() {
    assert_deleting_half_is_not_quadratic(4000, false, true);
}

#[test]
fn speed_delete_of_items_with_relations() {
    assert_deleting_half_is_not_quadratic(150, true, false);
}

// 始点が 2 つの join の片方をまとめて消すと、残った式が全部 depends の一覧の末尾に移る
#[test]
fn speed_delete_that_moves_expressions() {
    assert_not_quadratic(
        100,
        |count| {
            let lines: String = (0..count)
                .map(|index| format!("            - a{index} & x{index} --> b{index}\n"))
                .collect();
            let items: String = (0..count)
                .map(|index| format!("- a{index}\n- x{index}\n- b{index}\n"))
                .collect();
            let nodes = (0..count)
                .map(|index| node_target(index * 3 + 3, &format!("x{index}")))
                .collect();
            (
                format!("---\nmarkdag:\n    relations:\n        join:\n{lines}---\n# R\n\n{items}"),
                EditOp::DeleteNodes { nodes },
            )
        },
        |(source, op)| assert_edits(source, op),
    );
}

// 1 行に印が並ぶ文書。quoted なら値を " で囲み、中に空白を入れる
fn assert_marks_in_a_line_are_not_quadratic(size: usize, quoted: bool) {
    assert_not_quadratic(
        size,
        |count| {
            let value = if quoted { "\"a b\"" } else { "v" };
            let marks: String = (0..count)
                .map(|index| format!(" #k{index}:{value}"))
                .collect();
            (
                count,
                format!("---\nmarkdag: {{}}\n---\n# R\n\n- a{marks}\n"),
            )
        },
        |(count, source)| {
            let parsed = parse_document(source);
            assert_eq!(parsed.nodes[1].ref_text, "a");
            assert_eq!(parsed.nodes[1].tags.len(), *count);
        },
    );
}

#[test]
fn speed_marks_at_the_end_of_a_line() {
    assert_marks_in_a_line_are_not_quadratic(4000, false);
}

#[test]
fn speed_quoted_marks_at_the_end_of_a_line() {
    assert_marks_in_a_line_are_not_quadratic(3000, true);
}

fn field<T: serde::de::DeserializeOwned>(case: &Value, name: &str) -> T {
    serde_json::from_value(case[name].clone()).expect("欄が読める")
}

// 期待値の一覧にある配置の全部で、答えが同じことを確かめる
fn assert_same_layouts(expected: &str) {
    let layouts: Value = serde_json::from_str(expected).expect("配置の一覧が読める");
    let cases = layouts["cases"].as_array().expect("配置の一覧がある");
    assert!(cases.len() > 20);
    for case in cases {
        let groups_of: Vec<(u32, Vec<String>)> = field(case, "groupsOf");
        let laid = layout_document(
            &field::<LayoutInput>(case, "input"),
            &field::<Vec<GroupDef>>(case, "groups"),
            &groups_of.into_iter().collect::<IndexMap<_, _>>(),
            field::<Option<LayoutOptions>>(case, "options"),
            field::<Option<usize>>(case, "maxPasses"),
        );
        match laid {
            Ok(result) => {
                let text = serde_json::to_string(&result).expect("配置が書ける");
                let result: Value = serde_json::from_str(&text).expect("配置が読める");
                assert_eq!(result, case["result"], "{}", case["input"]);
            }
            Err(error) => assert_eq!(Value::from(error.message), case["error"], "{case}"),
        }
    }
}

#[test]
fn same_layout_with_nodes_out_of_reach_of_the_root() {
    assert_same_layouts(include_str!("fixtures/core_speed/unreachable_layouts.json"));
}

// 入口は負の大きさも受け付けるので、上の辺より下の辺が上にある枠もできる
#[test]
fn same_layout_with_negative_sizes() {
    assert_same_layouts(include_str!("fixtures/core_speed/negative_sizes.json"));
}

// 向きを書いた枠 (描く枠と見えない枠、入れ子、箱にできない枠)、合流の点、別の枠の見出しの下を渡る線
#[test]
fn same_layout_with_directions() {
    assert_same_layouts(include_str!("fixtures/core_speed/directed_layouts.json"));
}

// 文書の配置。frames は、少なくともできる枠の数
fn assert_document_layout_is_not_quadratic(
    size: usize,
    source: impl Fn(usize) -> String,
    frames: impl Fn(usize) -> usize,
) {
    assert_not_quadratic(
        size,
        |count| {
            let parsed = parse_document(&source(count));
            let model = model_of(&parsed, None);
            (layout_input(&parsed, &model), model, frames(count))
        },
        |(input, model, frames)| {
            let options = LayoutOptions {
                direction: model.direction,
                ..LAYOUT_DEFAULTS
            };
            let laid = layout_document(input, &model.groups, &model.groups_of, Some(options), None)
                .expect("配置できる");
            assert_eq!(laid.rects.len(), input.nodes.len());
            assert!(laid.frames.len() >= *frames);
        },
    );
}

// 枠のある文書の配置。groups はグループの数、items は 1 つの見出しの下に並ぶ項目。
// 枝をまたぐグループは、つながりごとに枠が分かれる
fn assert_layout_is_not_quadratic(
    size: usize,
    direction: &str,
    groups: impl Fn(usize) -> usize,
    items: impl Fn(usize) -> String,
) {
    assert_document_layout_is_not_quadratic(
        size,
        |count| {
            let boundaries: String = (0..groups(count))
                .map(|index| format!("        g{index}:\n            boundary: true\n"))
                .collect();
            format!(
                "---\nmarkdag:\n    direction: {direction}\n    groups:\n{boundaries}---\n# R\n\n{}",
                items(count)
            )
        },
        &groups,
    );
}

#[test]
fn speed_layout_of_many_items() {
    assert_layout_is_not_quadratic(
        1500,
        "LR",
        |_| 1,
        |count| {
            let rest: String = (2..count).map(|index| format!("- n{index}\n")).collect();
            format!("- n0 %g0\n- n1 %g0\n{rest}")
        },
    );
}

#[test]
fn speed_layout_of_many_groups_from_top_to_bottom() {
    assert_layout_is_not_quadratic(
        800,
        "TB",
        |count| count / 10,
        |count| {
            (0..count)
                .map(|index| format!("- n{index} %g{}\n", index / 10))
                .collect()
        },
    );
}

// 1 つの見出しの下に項目が並び、groups_of が答えたグループ (g0、g1、…) に入る文書の、枠と箱の計算
// (どの枠も箱になる)。frames は枠の数
fn assert_frames_are_not_quadratic(
    size: usize,
    groups_of: impl Fn(usize, usize) -> Vec<usize>,
    frames: impl Fn(usize) -> usize,
) {
    assert_not_quadratic(
        size,
        |count| {
            let items: Vec<Vec<usize>> = (0..count).map(|index| groups_of(index, count)).collect();
            let last = items.iter().flatten().max().expect("グループがある");
            let boundaries: String = (0..=*last)
                .map(|index| format!("        g{index}:\n            boundary: true\n"))
                .collect();
            let lines: String = items
                .iter()
                .enumerate()
                .map(|(index, groups)| {
                    let marks: String = groups.iter().map(|group| format!(" %g{group}")).collect();
                    format!("- n{index}{marks}\n")
                })
                .collect();
            let parsed = parse_document(&format!(
                "---\nmarkdag:\n    groups:\n{boundaries}---\n# R\n\n{lines}"
            ));
            let model = model_of(&parsed, None);
            let graph = project(&layout_input(&parsed, &model)).expect("射影できる");
            (layout_children_of(&graph), graph, model, frames(count))
        },
        |(children_of, graph, model, count)| {
            let found = compute_frames(graph, &model.groups, &model.groups_of, children_of);
            assert_eq!(found.len(), *count);
            let blocks = frame_blocks(graph, &found, children_of);
            assert_eq!(blocks.blocks.len(), *count);
        },
    );
}

#[test]
fn speed_frames_apart_from_each_other() {
    assert_frames_are_not_quadratic(1600, |index, _| vec![index / 2], |count| count / 2);
}

#[test]
fn speed_one_frame_around_all_the_items() {
    assert_frames_are_not_quadratic(4000, |_, _| vec![0], |_| 1);
}

#[test]
fn speed_frames_with_the_same_members() {
    assert_frames_are_not_quadratic(
        1500,
        |index, count| {
            if index < 2 {
                (0..count).collect()
            } else {
                Vec::new()
            }
        },
        |count| count,
    );
}

#[test]
fn speed_layout_of_frames_apart_from_each_other() {
    assert_layout_is_not_quadratic(
        1500,
        "LR",
        |count| count / 2,
        |count| {
            (0..count)
                .map(|index| format!("- n{index} %g{}\n", index / 2))
                .collect()
        },
    );
}

// 40 項目ごとに、10 項目を共有する 2 つのグループ。片方は箱にできず、輪郭をずらす対象になる
#[test]
fn speed_layout_of_partly_shared_frames() {
    assert_layout_is_not_quadratic(
        1500,
        "LR",
        |count| count / 20,
        |count| {
            (0..count)
                .map(|index| {
                    let (pair, at) = (index / 40 * 2, index % 40);
                    let first = if at < 25 {
                        format!(" %g{pair}")
                    } else {
                        String::new()
                    };
                    let second = if at >= 15 {
                        format!(" %g{}", pair + 1)
                    } else {
                        String::new()
                    };
                    format!("- n{index}{first}{second}\n")
                })
                .collect()
        },
    );
}

// 30 項目ごとに、一部だけ重なる 2 つのグループ。張り出した枠にメンバーでない項目が入り込み、配置をくり返す
#[test]
fn speed_layout_repeated_for_intruders() {
    assert_layout_is_not_quadratic(
        1000,
        "LR",
        |count| count / 15,
        |count| {
            (0..count)
                .map(|index| {
                    let (pair, at) = (index / 30 * 2, index % 30);
                    let indent = "    ".repeat([0, 1, 1, 2, 2][at % 5]);
                    let mut marks = String::new();
                    if (2..14).contains(&at) && index % 4 != 1 {
                        marks += &format!(" %g{pair}");
                    }
                    if (9..24).contains(&at) && index % 4 != 2 {
                        marks += &format!(" %g{}", pair + 1);
                    }
                    format!("{indent}- n{index}{marks}\n")
                })
                .collect()
        },
    );
}

#[test]
fn speed_layout_of_a_chain_from_top_to_bottom() {
    for downward in [true, false] {
        assert_not_quadratic(
            2500,
            |count| {
                let parsed = chain(count, downward);
                layout_input(&parsed, &model_of(&parsed, None))
            },
            |input| {
                let options = LayoutOptions {
                    direction: Some(Direction::Tb),
                    ..LAYOUT_DEFAULTS
                };
                let laid = layout_document(input, &[], &IndexMap::new(), Some(options), None)
                    .expect("配置できる");
                assert_eq!(laid.rects.len(), input.nodes.len());
            },
        );
    }
}

// 1 項目おきに、1 つずつの枠
fn alternate_items(count: usize) -> String {
    (0..count)
        .map(|index| format!("- n{index}{}\n", if index % 2 == 0 { " %g" } else { "" }))
        .collect()
}

// 左から右の図の中の、上から下の小さな枠の並び
#[test]
fn speed_layout_of_top_to_bottom_frames_beside_items() {
    assert_document_layout_is_not_quadratic(
        600,
        |count| {
            format!(
                "---\nmarkdag:\n    groups:\n        g:\n            boundary: true\n            direction: TB\n---\n# R\n\n{}",
                alternate_items(count)
            )
        },
        |count| count / 2,
    );
}

// 枝ごとの枠に、上から下と左から右を交互に書く
fn branches_with_directions(count: usize, boundary: bool) -> String {
    let groups: String = (0..count / 4)
        .map(|index| {
            let direction = if index % 2 == 0 { "LR" } else { "TB" };
            format!("        g{index}:\n            boundary: {boundary}\n            direction: {direction}\n            members:\n                - p{index}/**\n")
        })
        .collect();
    let items: String = (0..count / 4)
        .map(|index| format!("- p{index}\n    - a{index}\n    - b{index}\n        - c{index}\n"))
        .collect();
    format!("---\nmarkdag:\n    direction: TB\n    groups:\n{groups}---\n# R\n\n{items}")
}

#[test]
fn speed_layout_of_frames_with_their_own_directions() {
    assert_document_layout_is_not_quadratic(
        1600,
        |count| branches_with_directions(count, true),
        |count| count / 4,
    );
}

#[test]
fn speed_layout_of_hidden_groups_with_directions() {
    assert_document_layout_is_not_quadratic(
        2000,
        |count| branches_with_directions(count, false),
        |_| 0,
    );
}

// 10 項目ごとの枠と、その境をまたぐ枠。またぐ枠は箱にできない
#[test]
fn speed_layout_of_crossing_frames_from_top_to_bottom() {
    assert_layout_is_not_quadratic(
        1500,
        "TB",
        |count| count / 5,
        |count| {
            (0..count)
                .map(|index| {
                    let pair = index / 10 * 2;
                    let first = if index % 10 < 6 {
                        format!(" %g{pair}")
                    } else {
                        String::new()
                    };
                    let second = if index % 10 >= 4 {
                        format!(" %g{}", pair + 1)
                    } else {
                        String::new()
                    };
                    format!("- n{index}{first}{second}\n")
                })
                .collect()
        },
    );
}

// 章ごとに 2 つの項目が次の項目へ合流する。framed なら、元の 2 つを枠で囲む
fn joins(count: usize, framed: bool) -> String {
    let lines: String = (0..count / 4)
        .map(|index| format!("            - a{index} & b{index} --> c{index}\n"))
        .collect();
    let groups: String = (0..count / 4)
        .filter(|_| framed)
        .map(|index| format!("        g{index}:\n            boundary: true\n            direction: TB\n            members:\n                - a{index}\n                - b{index}\n"))
        .collect();
    let groups = if framed {
        format!("    groups:\n{groups}")
    } else {
        groups
    };
    let items: String = (0..count / 4)
        .map(|index| format!("- p{index}\n    - a{index}\n    - b{index}\n    - c{index}\n"))
        .collect();
    format!("---\nmarkdag:\n    relations:\n        join:\n{lines}{groups}---\n# R\n\n{items}")
}

#[test]
fn speed_layout_of_joins_in_each_branch() {
    assert_document_layout_is_not_quadratic(800, |count| joins(count, false), |_| 0);
}

#[test]
fn speed_layout_of_joins_out_of_frames() {
    assert_document_layout_is_not_quadratic(800, |count| joins(count, true), |count| count / 4);
}

// 上から下の枠を 8 つずつつないだ並びの間を、少し先の枠への線が何本も渡る文書。並びが横へずれていくので、
// 大きくなると、1 本で 100 近い見出しの下を渡る線が出る。乱数の列は決まっているので、文書はいつも同じ
fn frames_under_long_lines(count: usize) -> String {
    let mut state = count as u32;
    let mut below = |limit: usize| {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (f64::from(state) / 4_294_967_296.0 * limit as f64) as usize
    };
    let total = count / 5;
    let steps = ["a", "b", "c", "d"];
    let lines: String = (0..total)
        .map(|_| {
            let from = below(total);
            let source = steps[below(4)];
            let target = steps[below(4)];
            let to = (from + 1 + below(6)).min(total - 1);
            format!("            - {source}{from} --> {target}{to}\n")
        })
        .collect();
    let chain: String = (1..total)
        .filter(|index| index % 8 != 0)
        .map(|index| format!("            - p{} --> p{index}\n", index - 1))
        .collect();
    let groups: String = (0..total)
        .map(|index| {
            format!(
                "        g{index}:\n            boundary: true\n            direction: TB\n            members:\n                - p{index}/**\n"
            )
        })
        .collect();
    let body: String = (0..total)
        .map(|i| format!("- p{i}\n    - a{i}\n    - b{i}\n        - c{i}\n    - d{i}\n"))
        .collect();
    format!(
        "---\nmarkdag:\n    relations:\n        depends:\n{lines}        chain:\n{chain}    groups:\n{groups}---\n# R\n\n{body}"
    )
}

#[test]
fn speed_layout_of_lines_under_many_headings() {
    assert_document_layout_is_not_quadratic(1500, frames_under_long_lines, |count| count / 5);
}

// 枠を chain で長くつなぎ、始めのほうの枠から終わりのほうの枠へ何本か線を引く
#[test]
fn speed_layout_of_a_long_chain_of_frames() {
    assert_document_layout_is_not_quadratic(
        750,
        |count| {
            let total = count / 5;
            let chain: String = (1..total)
                .map(|index| format!("            - p{} --> p{index}\n", index - 1))
                .collect();
            let lines: String = (0..4)
                .map(|index| format!("            - a{index} --> c{}\n", total - 1 - index))
                .collect();
            let groups: String = (0..total)
                .map(|index| {
                    format!(
                        "        g{index}:\n            boundary: true\n            direction: TB\n            members:\n                - p{index}/**\n"
                    )
                })
                .collect();
            let body: String = (0..total)
                .map(|i| format!("- p{i}\n    - a{i}\n    - b{i}\n        - c{i}\n    - d{i}\n"))
                .collect();
            format!(
                "---\nmarkdag:\n    relations:\n        chain:\n{chain}        depends:\n{lines}    groups:\n{groups}---\n# R\n\n{body}"
            )
        },
        |count| count / 5,
    );
}

// 長い鎖 2 本を書いてから、1 本目の途中と 2 本目の途中をつなぐ線を並べる。line は番号ごとの線の両端
fn assert_ladder_is_not_quadratic(size: usize, line: impl Fn(usize) -> Option<(String, String)>) {
    assert_document_layout_is_not_quadratic(
        size,
        |count| {
            let total = count / 2;
            let chains: String = (1..total)
                .map(|index| {
                    let from = index - 1;
                    format!(
                        "            - a{from} --> a{index}\n            - b{from} --> b{index}\n"
                    )
                })
                .collect();
            let lines: String = (0..total)
                .filter_map(&line)
                .map(|(from, to)| format!("            - {from} --> {to}\n"))
                .collect();
            let body: String = (0..total)
                .map(|index| format!("- a{index}\n- b{index}\n"))
                .collect();
            format!(
                "---\nmarkdag:\n    direction: TB\n    relations:\n        depends:\n{chains}{lines}---\n# R\n\n{body}"
            )
        },
        |_| 0,
    );
}

#[test]
fn speed_layout_of_two_chains_with_lines_between_them() {
    assert_ladder_is_not_quadratic(1500, |index| {
        Some((format!("a{index}"), format!("b{index}")))
    });
}

#[test]
fn speed_layout_of_two_chains_with_lines_ahead() {
    assert_ladder_is_not_quadratic(1500, |index| {
        Some((format!("b{}", index.checked_sub(3)?), format!("a{index}")))
    });
}

// 段階ごとに描く枠があり、段階の 2 つの項目が、次の段階の枠の中の項目へ合流する文書
#[test]
fn speed_layout_of_joins_between_frames() {
    assert_document_layout_is_not_quadratic(
        800,
        |count| {
            let total = count / 5;
            let lines: String = (1..total)
                .map(|i| format!("            - a{} & b{} --> c{i}\n", i - 1, i - 1))
                .collect();
            let groups: String = (0..total)
                .map(|i| {
                    format!(
                        "        g{i}:\n            boundary: true\n            members:\n                - p{i}/**\n"
                    )
                })
                .collect();
            let body: String = (0..total)
                .map(|i| format!("- p{i}\n    - a{i}\n    - b{i}\n    - c{i}\n    - d{i}\n"))
                .collect();
            format!(
                "---\nmarkdag:\n    relations:\n        join:\n{lines}    groups:\n{groups}---\n# R\n\n{body}"
            )
        },
        |count| count / 5,
    );
}

// 項目と、その上の見出しの両方が合流の行き先になる文書
#[test]
fn speed_layout_of_joins_into_headings_and_items() {
    assert_document_layout_is_not_quadratic(
        1500,
        |count| {
            let total = count / 6;
            let lines: String = (0..total)
                .map(|index| {
                    let sources = format!("            - a{index} & b{index} -->");
                    format!("{sources} h{index}\n{sources} c{index}\n")
                })
                .collect();
            let body: String = (0..total)
                .map(|i| {
                    format!("- p{i}\n    - a{i}\n    - b{i}\n- h{i}\n    - c{i}\n    - d{i}\n")
                })
                .collect();
            format!("---\nmarkdag:\n    relations:\n        join:\n{lines}---\n# R\n\n{body}")
        },
        |_| 0,
    );
}

// 左から右の図で、上から下の枠の並びをまたぐ線。途中にほかの枠の見出しがかかる
#[test]
fn speed_layout_of_lines_across_top_to_bottom_frames() {
    assert_document_layout_is_not_quadratic(
        300,
        |count| {
            let total = count / 5;
            let steps = ["a", "b", "c", "d"];
            let lines: String = (0..total - 1)
                .map(|index| {
                    let to = (index + 1 + index * 5 % 6).min(total - 1);
                    format!(
                        "            - {}{index} --> {}{to}\n",
                        steps[index % 4],
                        steps[index / 4 % 4]
                    )
                })
                .collect();
            let chain: String = (0..total - 1)
                .filter(|index| index % 8 != 7)
                .map(|index| format!("            - p{index} --> p{}\n", index + 1))
                .collect();
            let groups: String = (0..total)
                .map(|index| format!("        g{index}:\n            boundary: true\n            direction: TB\n            members:\n                - p{index}/**\n"))
                .collect();
            let items: String = (0..total)
                .map(|index| format!("- p{index}\n    - a{index}\n    - b{index}\n        - c{index}\n    - d{index}\n"))
                .collect();
            format!(
                "---\nmarkdag:\n    relations:\n        depends:\n{lines}        chain:\n{chain}    groups:\n{groups}---\n# R\n\n{items}"
            )
        },
        |count| count / 5,
    );
}

// count 個の行をつないだもの
fn lines(count: usize, line: impl Fn(usize) -> String) -> String {
    (0..count).map(|index| line(index) + "\n").collect()
}

// 1 つのノードを全部の枠が共有し、chain でその下に並ぶ文書
#[test]
fn speed_layout_of_frames_sharing_one_node() {
    assert_document_layout_is_not_quadratic(
        700,
        |count| {
            let branches = lines(count, |index| format!("        - n{index}"));
            let chain = lines(count, |index| format!("            - hub --> n{index}"));
            let groups = lines(count, |index| {
                format!(
                    "        g{index}:\n            boundary: true\n            members:\n                - hub\n                - n{index}"
                )
            });
            let body = lines(count, |index| format!("- n{index}"));
            format!(
                "---\nmarkdag:\n    direction: TB\n    branches:\n{branches}    relations:\n        chain:\n{chain}    groups:\n{groups}---\n# R\n\n- hub\n{body}"
            )
        },
        |count| count,
    );
}

// 同じメンバーの枠がたくさんあり、どれも先に箱になる枠と一部だけ重なる文書
#[test]
fn speed_layout_of_the_same_members_beside_a_box() {
    assert_document_layout_is_not_quadratic(
        2000,
        |count| {
            let groups = lines(count / 5, |index| {
                format!(
                    "        g{index}:\n            boundary: true\n            members:\n                - n1\n                - n2\n                - n3"
                )
            });
            let body = lines(count, |index| format!("- n{index}"));
            format!(
                "---\nmarkdag:\n    groups:\n        first:\n            boundary: true\n            members:\n                - n0\n                - n1\n{groups}---\n# R\n\n{body}"
            )
        },
        |count| count / 5,
    );
}

// 章ごとに、名前を書きかけた参照が 1 つずつ。候補は、その章の 1 件だけ
#[test]
fn speed_unfinished_references_through_ancestors() {
    assert_not_quadratic(
        400,
        |count| {
            let relations = lines(count, |index| {
                format!("            - 章{index}/設 --> 終わり")
            });
            let body = lines(count, |index| format!("- 章{index}\n    - 設計"));
            let source = format!(
                "---\nmarkdag:\n    relations:\n        depends:\n{relations}---\n# R\n\n{body}- 終わり\n"
            );
            (count, parse_document(&source))
        },
        |(count, parsed)| {
            let model = model_of(parsed, None);
            assert_eq!(model.diagnostics.len(), *count);
        },
    );
}

// 番号のない入れ子のリストの後ろの半分から、3 つに 1 つを消す
#[test]
fn speed_delete_of_items_in_nested_lists() {
    assert_not_quadratic(
        700,
        |count| {
            let source = lines(count / 4, |index| {
                format!("- p{index}\n    - a{index}\n        - c{index}\n    - b{index}")
            });
            let source = format!("# R\n\n{source}");
            let nodes = parse_document(&source)
                .nodes
                .iter()
                .skip(count / 2)
                .step_by(3)
                .map(|node| node_target(node.id as usize, &node.ref_text))
                .collect();
            (source, EditOp::DeleteNodes { nodes })
        },
        |(source, op)| assert_edits(source, op),
    );
}

// 合流を順につないで、行き先が 1 列に深く続く文書。どの行き先も、半分先へも線を引く
#[test]
fn speed_layout_of_joins_along_a_chain() {
    assert_document_layout_is_not_quadratic(
        1000,
        |count| {
            let fork = lines(count / 2, |index| {
                format!("            - p{index} --> p{}", index + count / 2)
            });
            let join = lines(count - 2, |index| {
                format!("            - p{} & p{index} --> p{}", index + 1, index + 2)
            });
            let body = lines(count, |index| format!("- p{index}"));
            format!(
                "---\nmarkdag:\n    relations:\n        fork:\n{fork}        join:\n{join}---\n# R\n\n{body}"
            )
        },
        |_| 0,
    );
}

// 同じ行き先へ、たくさんの合流が入る文書
#[test]
fn speed_layout_of_joins_into_one_node() {
    assert_document_layout_is_not_quadratic(
        1200,
        |count| {
            let join = lines(count / 3, |index| {
                format!("            - a{index} & b{index} --> 終わり")
            });
            let body = lines(count / 3, |index| {
                format!("- p{index}\n    - a{index}\n    - b{index}")
            });
            format!(
                "---\nmarkdag:\n    relations:\n        join:\n{join}---\n# R\n\n{body}- 終わり\n"
            )
        },
        |_| 0,
    );
}

// 全部を囲む枠と枝ごとの枠があり、合流の行き先を移すと枝の枠が分かれるので、移さずに残す文書
#[test]
fn speed_layout_of_joins_kept_in_their_frames() {
    assert_document_layout_is_not_quadratic(
        600,
        |count| {
            let total = count / 2;
            let join = lines(total - 1, |index| {
                format!("            - p{index} & a{index} --> a{}", index + 1)
            });
            let groups = lines(total, |index| {
                format!("        g{index}:\n            boundary: true\n            direction: TB")
            });
            let body = lines(total, |index| {
                format!("- p{index} %all %g{index}\n    - a{index} %all %g{index}")
            });
            format!(
                "---\nmarkdag:\n    direction: LR\n    relations:\n        join:\n{join}    groups:\n        all:\n            boundary: true\n{groups}---\n# R\n\n{body}"
            )
        },
        |count| count / 2,
    );
}

// 同じメンバーの枠が、向きを書いて深く入れ子になる文書。書いた向きが効くかの診断も、配置も段の数だけ外へたどる
#[test]
fn speed_directions_of_deeply_nested_frames() {
    let source = |count: usize| {
        let groups = lines(count, |index| {
            let direction = if index % 2 == 0 { "TB" } else { "LR" };
            format!(
                "        g{index}:\n            boundary: true\n            direction: {direction}\n            members:\n                - a\n                - b"
            )
        });
        format!("---\nmarkdag:\n    groups:\n{groups}---\n# R\n\n- a\n- b\n- c\n")
    };
    assert_not_quadratic(
        500,
        |count| parse_document(&source(count)),
        |parsed| {
            let model = model_of(parsed, None);
            assert!(model.groups.len() >= 500);
        },
    );
    assert_document_layout_is_not_quadratic(500, source, |count| count);
}

// 同じ id のノードが 2 つある入力。図の部品は断らずに受け付けるので、並びの調べ方が変わっても答えは同じでなければならない
#[test]
fn same_layout_with_repeated_ids() {
    assert_same_layouts(include_str!("fixtures/core_speed/repeated_ids.json"));
}

fn frame(id: &str, members: &[u32], level: u32, boundary: bool) -> Frame {
    let group = serde_json::json!({
        "id": id, "label": id, "boundary": boundary, "defined": true, "color": null
    });
    Frame {
        group: serde_json::from_value(group).expect("グループが読める"),
        members: members.to_vec(),
        level,
    }
}

// frames の添字の並びを、そのまま箱にしたもの
fn boxes(frames: &[usize]) -> FrameBlocks {
    let block = |&frame: &usize| FrameBlock {
        frame,
        parent: Some(1),
        roots: Vec::new(),
        level: 0,
    };
    FrameBlocks {
        blocks: frames.iter().map(block).collect(),
        loose: Vec::new(),
    }
}

fn range(frame: Option<usize>, direction: Direction, parent: Option<usize>) -> DirectionRange {
    DirectionRange {
        frame,
        direction,
        parent,
    }
}

// 範囲の木は、呼ぶ側が欄を埋めて作れて、作ったあとに欄を書き換えられる。答えは、いつも呼んだときの欄から決まる
#[test]
fn same_range_tree_after_its_fields_change() {
    let frames = [
        frame("outer", &[2, 3, 4, 5], 2, true),
        frame("hidden", &[3, 4, 5], 1, false),
        frame("inner", &[4, 5], 0, true),
    ];
    let mut tree = RangeTree {
        ranges: vec![
            range(None, Direction::Lr, None),
            range(Some(0), Direction::Tb, Some(0)),
        ],
        range_of: [(1, 0), (2, 1), (3, 1), (4, 1), (5, 1)]
            .into_iter()
            .collect(),
    };
    assert_eq!(tree.range_of_frame(0), Some(1));
    assert_eq!(tree.range_of_frame(2), None);
    assert_eq!(tree.nested_frames(&frames, 0), [0]);
    assert_eq!(tree.innermost_containing(&frames, &[4, 5]), 1);

    tree.ranges.push(range(Some(1), Direction::Lr, Some(1)));
    tree.ranges.push(range(Some(2), Direction::Tb, Some(2)));
    tree.range_of.extend([(3, 2), (4, 3), (5, 3)]);
    assert_eq!(tree.range_of_frame(1), Some(2));
    assert_eq!(tree.range_of_frame(2), Some(3));
    // 描く枠の内側は、見えない枠を飛ばす。見えない枠の内側は、すぐ内側の範囲
    assert_eq!(tree.nested_frames(&frames, 1), [2]);
    assert_eq!(tree.nested_frames(&frames, 2), [2]);
    assert_eq!(tree.innermost_containing(&frames, &[4, 5]), 3);
    assert_eq!(tree.innermost_containing(&frames, &[3, 5]), 2);
    assert_eq!(tree.innermost_containing(&frames, &[1, 5]), 0);
    assert_eq!(tree.common(3, 1), 1);
    assert_eq!(tree.direction_of(4), Direction::Tb);

    tree.ranges[2].frame = None;
    assert_eq!(tree.range_of_frame(1), None);
    assert_eq!(tree.innermost_of(9), 0);
}

// 範囲の持つ枠の番号が、枠の並びにないもの。配置からは出ないが、公開の関数には渡せる。
// 内側の範囲から順に見て、答えが先に決まれば、そういう範囲は見ない
#[test]
fn same_point_ranges_beside_a_range_of_a_missing_frame() {
    let point_range = |frames: &[Frame], tree: &RangeTree, sources: &[u32], frame| {
        let mut aggregates = [JoinAggregate {
            key: String::new(),
            origin: 0,
            target: 4,
            sources: sources.to_vec(),
            edges: Vec::new(),
            common_parent: 1,
            frame,
            point_range: 0,
            anchor: None,
        }];
        assign_point_ranges(&mut aggregates, frames, tree);
        aggregates[0].point_range
    };
    let tree = |of_frames: &[Option<usize>]| RangeTree {
        ranges: std::iter::once(range(None, Direction::Lr, None))
            .chain(
                of_frames
                    .iter()
                    .map(|&frame| range(frame, Direction::Tb, Some(0))),
            )
            .collect(),
        range_of: [(1, 0)].into_iter().collect(),
    };
    let frames = [frame("both", &[2, 3], 0, true)];
    let broken = tree(&[Some(7), Some(0)]);
    assert_eq!(point_range(&frames, &broken, &[2, 3], Some(0)), 2);

    let mut state = 20_261_228_u64;
    let mut below = |limit: usize| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        ((state >> 33) as usize) % limit
    };
    let (mut inside, mut outside, mut beside) = (0, 0, 0);
    for _ in 0..4_000 {
        let frames: Vec<Frame> = (0..1 + below(4))
            .map(|_| {
                let members: Vec<u32> = (2..6).filter(|_| below(3) > 0).collect();
                frame("g", &members, 0, true)
            })
            .collect();
        let of_frames: Vec<Option<usize>> = (0..1 + below(5))
            .map(|_| (below(8) > 0).then(|| below(frames.len() + 1)))
            .collect();
        let sources: Vec<u32> = (2..6).filter(|_| below(2) == 0).collect();
        let frame = (below(2) == 0).then_some(0);
        let ids: Vec<u32> = sources
            .iter()
            .copied()
            .chain(frame.is_none().then_some(4))
            .collect();
        // 内側から順に見る素朴な方法。ない枠を見るまでに決まらなければ、どちらの答えもない
        let holds = |at: usize| {
            frames
                .get(at)
                .map(|frame| ids.iter().all(|id| frame.members.contains(id)))
        };
        let mut expected = Some(0);
        for (at, of_frame) in of_frames.iter().enumerate().rev() {
            match of_frame.map(holds) {
                None | Some(Some(false)) => continue,
                Some(Some(true)) => expected = Some(at + 1),
                Some(None) => expected = None,
            }
            break;
        }
        let Some(expected) = expected else {
            continue;
        };
        let broken = of_frames.iter().flatten().any(|&at| at >= frames.len());
        inside += usize::from(expected > 0);
        outside += usize::from(expected == 0);
        beside += usize::from(broken);
        assert_eq!(
            point_range(&frames, &tree(&of_frames), &sources, frame),
            expected,
            "{frames:?} {of_frames:?} {sources:?} {frame:?}"
        );
    }
    assert!(
        inside > 500 && outside > 500 && beside > 500,
        "{inside} {outside} {beside}"
    );
}

// 元の項目のない組と、メンバーのない枠。配置からは出ないが、公開の関数には渡せる。空の集まりは、どの枠にも含まれるとみなす
#[test]
fn same_answers_for_empty_sources_and_members() {
    let frames = [
        frame("outer", &[2, 3, 4], 2, true),
        frame("inner", &[3], 1, true),
        frame("hidden", &[2, 3], 0, false),
    ];
    let tree = RangeTree {
        ranges: vec![
            range(None, Direction::Lr, None),
            range(Some(0), Direction::Tb, Some(0)),
            range(Some(1), Direction::Lr, Some(1)),
        ],
        range_of: [(1, 0), (2, 1), (3, 2), (4, 1), (5, 0)]
            .into_iter()
            .collect(),
    };
    // (行き先, 元の項目, 枠, 範囲)
    let cases: [(u32, &[u32], Option<usize>, usize); 5] = [
        (5, &[], Some(0), 2),
        (4, &[], Some(1), 2),
        (3, &[], None, 2),
        (5, &[2, 4], Some(0), 1),
        (2, &[3], Some(1), 2),
    ];
    for (target, sources, frame, point_range) in cases {
        let mut aggregates = [JoinAggregate {
            key: String::new(),
            origin: 0,
            target,
            sources: sources.to_vec(),
            edges: Vec::new(),
            common_parent: 1,
            frame: None,
            point_range: 0,
            anchor: None,
        }];
        assign_aggregate_frames(&mut aggregates, &frames, &boxes(&[1, 2, 0]));
        assert_eq!(aggregates[0].frame, frame, "{target} へ {sources:?}");
        assign_point_ranges(&mut aggregates, &frames, &tree);
        assert_eq!(
            aggregates[0].point_range, point_range,
            "{target} へ {sources:?}"
        );
    }

    // 見えない枠は、中に入る最初の描く枠の外側に置く。メンバーのない枠も、中に入る
    let parsed = parse_document("- a\n    - b\n    - c\n");
    let graph = project(&layout_input(&parsed, &model_of(&parsed, None))).expect("射影できる");
    let mut hidden = frame("hidden", &[2, 3], 0, false);
    hidden.group.direction = Some(Direction::Tb);
    let frames = [
        frame("outer", &[1, 2, 3], 2, true),
        frame("empty", &[], 0, true),
        hidden,
    ];
    let tree = direction_ranges(&graph, &frames, &boxes(&[1, 2, 0]), None);
    let order: Vec<Option<usize>> = tree.ranges.iter().map(|range| range.frame).collect();
    assert_eq!(order, [None, Some(0), Some(2), Some(1)]);
}

// 同じ字の書きかけの参照がくり返す文書。候補はいつも同じ 1 つか、同じ名前の一覧
#[test]
fn speed_the_same_unfinished_reference_many_times() {
    let sources: [fn(usize) -> String; 2] = [
        |count| {
            let groups = lines(count, |index| {
                format!("        g{index}:\n            members: [Chap/Work]")
            });
            let body = lines(count, |_| "## Chapter\n\n- Work\n".to_string());
            format!("---\nmarkdag:\n    groups:\n{groups}---\n# R\n\n{body}")
        },
        |count| {
            let relations = lines(count, |index| format!("            - 設 --> 章{index}"));
            let body = lines(count, |index| format!("- 章{index}\n    - 設計"));
            format!(
                "---\nmarkdag:\n    relations:\n        depends:\n{relations}---\n# R\n\n{body}"
            )
        },
    ];
    for source in sources {
        assert_not_quadratic(
            300,
            |count| (count, parse_document(&source(count))),
            |(count, parsed)| assert_eq!(model_of(parsed, None).diagnostics.len(), *count),
        );
    }
}

// 祖先を 2 つ付けた参照。外側の祖先はどの参照でも同じで、内側の祖先だけが 1 つの章に絞る
#[test]
fn speed_references_through_two_ancestors() {
    for step in ["設計", "設"] {
        assert_not_quadratic(
            500,
            |count| {
                let relations = lines(count, |index| {
                    format!("            - 全体/章{index}/{step} --> 終わり")
                });
                let body = lines(count, |index| format!("    - 章{index}\n        - 設計"));
                parse_document(&format!(
                    "---\nmarkdag:\n    relations:\n        depends:\n{relations}---\n# R\n\n- 全体\n{body}- 終わり\n"
                ))
            },
            |parsed| {
                let model = model_of(parsed, None);
                let count = model.relations.len() + model.diagnostics.len();
                assert_eq!(count, (parsed.nodes.len() - 3) / 2);
            },
        );
    }
}

// 長い鎖の終わりの近くに並ぶ項目から、鎖の外のたくさんの項目へ合流する図。どの組の共通の親も深い所にいる。
// ends は、合流の元を順に置く、鎖の終わりの項目の数
fn joins_from_the_end_of_a_chain(count: usize, ends: usize) -> (LayoutInput, usize) {
    let branches = lines(count - 1, |index| format!("        - p{}", index + 1));
    let chain = lines(count - 1, |index| {
        format!("            - p{index} --> p{}", index + 1)
    });
    let join = lines(count, |index| {
        let end = index % ends;
        format!("            - a{end} & b{end} --> t{index}")
    });
    let body = lines(count, |index| match (index + ends).checked_sub(count) {
        Some(end) => format!("- p{index}\n    - a{end}\n    - b{end}"),
        None => format!("- p{index}"),
    });
    let targets = lines(count, |index| format!("- t{index}"));
    let parsed = parse_document(&format!(
        "---\nmarkdag:\n    branches:\n{branches}    relations:\n        chain:\n{chain}        join:\n{join}---\n# R\n\n{body}{targets}"
    ));
    (layout_input(&parsed, &model_of(&parsed, None)), count)
}

#[test]
fn speed_anchors_of_joins_at_the_end_of_a_long_chain() {
    for ends in [1, 2, 8] {
        assert_not_quadratic(
            600,
            |count| {
                let (input, count) = joins_from_the_end_of_a_chain(count, ends);
                let mut graph = project(&input).expect("射影できる");
                let aggregates = join_aggregates(&input, &graph);
                assert_eq!(aggregates.len(), count);
                place_after_common_parent(&mut graph, &aggregates);
                (graph, aggregates)
            },
            |(graph, aggregates)| {
                let mut aggregates = aggregates.clone();
                assign_anchors(graph, &mut aggregates, &HashSet::new());
                let mut anchors = aggregates.iter().map(|aggregate| aggregate.anchor);
                assert!(anchors.all(|anchor| anchor.is_some()));
            },
        );
    }
}

// 同じ図で、行き先を付け替えていく途中の判定
#[test]
fn speed_placing_of_joins_at_the_end_of_a_long_chain() {
    for ends in [2, 8] {
        assert_not_quadratic(
            900,
            |count| {
                let (input, count) = joins_from_the_end_of_a_chain(count, ends);
                let graph = project(&input).expect("射影できる");
                let aggregates = join_aggregates(&input, &graph);
                assert_eq!(aggregates.len(), count);
                (graph, aggregates)
            },
            |(graph, aggregates)| {
                let mut placed = graph.clone();
                place_after_common_parent(&mut placed, aggregates);
                assert_ne!(placed.layout_parent, graph.layout_parent);
            },
        );
    }
}

// 同じメンバーの、描く枠と見えない枠が半分ずつの図の、向きの範囲
#[test]
fn speed_ranges_of_drawn_and_hidden_frames_with_the_same_members() {
    assert_not_quadratic(
        1500,
        |count| {
            let parsed = parse_document("- a\n    - b\n    - c\n");
            let graph =
                project(&layout_input(&parsed, &model_of(&parsed, None))).expect("射影できる");
            let frames: Vec<Frame> = (0..count)
                .map(|index| {
                    let level = u32::try_from(count - index).expect("小さい段");
                    let mut frame = frame(&format!("g{index}"), &[2, 3], level, index % 2 == 0);
                    let directions = [Direction::Tb, Direction::Lr];
                    frame.group.direction = Some(directions[index / 2 % 2]);
                    frame
                })
                .collect();
            let boxed: Vec<usize> = (0..count).rev().collect();
            (graph, frames, boxes(&boxed))
        },
        |(graph, frames, blocks)| {
            let tree = direction_ranges(graph, frames, blocks, None);
            assert!(tree.ranges.len() > frames.len() / 2);
        },
    );
}

// 上から下の枠を chain で横に長くつなぎ、始めの項目から終わりの項目へ数本だけ線を引く。線はどれも、間の全部の見出しを 1 つずつ避ける
#[test]
fn speed_layout_of_a_few_lines_under_every_heading() {
    assert_document_layout_is_not_quadratic(
        250,
        |count| {
            let groups = lines(count, |index| {
                format!(
                    "        g{index}:\n            boundary: true\n            direction: TB\n            members:\n                - p{index}/**"
                )
            });
            let chain = lines(count - 1, |index| {
                format!("            - p{index} --> p{}", index + 1)
            });
            let depends = lines(12, |index| {
                format!("            - a{index} --> a{}", count - 1 - index)
            });
            let body = lines(count, |index| format!("- p{index}\n    - a{index}"));
            format!(
                "---\nmarkdag:\n    direction: LR\n    groups:\n{groups}    relations:\n        chain:\n{chain}        depends:\n{depends}---\n# R\n\n{body}"
            )
        },
        |count| count,
    );
}

// 名前のないノード (1 行目が空の項目、見出しの直下のコード) と、違う誤った参照がどちらも多い文書。
// 誤った参照ごとに、名前のないノードの中身の文字で指そうとしたのかを見る
#[test]
fn speed_different_missing_references_beside_nameless_nodes() {
    for body in ["-\n\n    本文", "```\nfoo\n```\n"] {
        assert_not_quadratic(
            300,
            |count| {
                let relations = lines(count, |index| format!("            - X{index} --> R"));
                let nodes = lines(count, |_| body.to_string());
                let source = format!(
                    "---\nmarkdag:\n    relations:\n        depends:\n{relations}---\n# R\n\n{nodes}"
                );
                (count, parse_document(&source))
            },
            |(count, parsed)| assert_eq!(model_of(parsed, None).diagnostics.len(), *count),
        );
    }
}

// 型、タグ、ロゴ、規則の書き間違いが多い文書。書き間違いごとに、近い名前と、値が指すノードを探す
#[test]
fn speed_many_mistakes_in_tags_types_and_logos() {
    let tag_keys =
        |keys: &str| format!("    tags:\n        unknownKey: deny\n        keys:\n{keys}");
    // 小さいほうの大きさと、(frontmatter, 本文)
    type Shape<'a> = (usize, &'a dyn Fn(usize) -> (String, String));
    let documents: [Shape; 6] = [
        // 定義にないキー
        (180, &|count| {
            let keys = lines(count, |index| format!("            key{index}: {{}}"));
            let body = lines(count, |index| format!("- n #kex{index}:v"));
            (tag_keys(&keys), body)
        }),
        // 値の指すノードがない
        (200, &|count| {
            let body = lines(count, |index| format!("- n #by:$m{index} $n{index}"));
            (tag_keys("            by: { type: nodeId }\n"), body)
        }),
        // ない型
        (400, &|count| {
            let types = lines(count, |index| {
                format!("        t{index}: {{ type: u{index} }}")
            });
            let keys = lines(count, |index| {
                format!("            k{index}: {{ type: t{index} }}")
            });
            (
                format!("    types:\n{types}{}", tag_keys(&keys)),
                String::new(),
            )
        }),
        // 基底の型が長く続き、その途中のどれも使う
        (150, &|count| {
            let types = lines(count, |index| match index.checked_sub(1) {
                Some(base) => format!("        t{index}: {{ type: t{base} }}"),
                None => "        t0: { type: string }".to_string(),
            });
            let keys = lines(count, |index| {
                format!("            k{index}: {{ type: t{index} }}")
            });
            (
                format!("    types:\n{types}{}", tag_keys(&keys)),
                String::new(),
            )
        }),
        // 表にないロゴ
        (250, &|count| {
            let icons = lines(count, |index| format!("        al{index}: 'logos:a'"));
            let keys = lines(count, |index| {
                format!("            k{index}: {{ icon: ak{index} }}")
            });
            (
                format!("    icons:\n{icons}{}", tag_keys(&keys)),
                String::new(),
            )
        }),
        // 規則に書いた、ないグループ
        (250, &|count| {
            let names = lines(count, |index| format!("                - x{index}"));
            let body = lines(count, |index| format!("- n %g{index}"));
            let rules = "    rules:\n        taskToggle:\n            readonlyGroups:\n";
            (format!("{rules}{names}"), body)
        }),
    ];
    for (size, document) in documents {
        assert_not_quadratic(
            size,
            |count| {
                let (front, body) = document(count);
                parse_document(&format!("---\nmarkdag:\n{front}---\n# R\n\n{body}"))
            },
            |parsed| {
                model_of(parsed, None);
            },
        );
    }
}

// 値の一覧の長い enum と、ほかの型のどちらでもよいキー。どの値も受け入れるので、知らせは 1 つもない
#[test]
fn speed_values_accepted_beside_a_long_enum() {
    // 型の指定と、タグの値 (何番目のタグか、値の数から)
    type Accepted<'a> = (&'a str, &'a dyn Fn(usize, usize) -> String);
    let accepted: [Accepted; 3] = [
        ("[string, enum]", &|index, _| format!("w{index}")),
        // 一覧の終わりの値
        ("[enum, string]", &|_, count| format!("v{}", count - 1)),
        ("[enum, string]", &|index, _| format!("v{index}")),
    ];
    for (types, value) in accepted {
        assert_not_quadratic(
            300,
            |count| {
                let values = lines(count, |index| format!("                    - v{index}"));
                let body = lines(count, |index| format!("- n #k:{}", value(index, count)));
                parse_document(&format!(
                    "---\nmarkdag:\n    tags:\n        keys:\n            k:\n                type: {types}\n                values:\n{values}---\n# R\n\n{body}"
                ))
            },
            |parsed| assert!(model_of(parsed, None).diagnostics.is_empty()),
        );
    }
}

// 長い同じ字で始まる名前と、その書き間違い
#[test]
fn speed_misspelled_names_with_a_long_shared_start() {
    assert_not_quadratic(
        150,
        |count| {
            let start = "あいうえお".repeat(8);
            let relations = lines(count, |index| {
                format!("            - {start}{index}x --> R")
            });
            let body = lines(count, |index| format!("- {start}{index}"));
            parse_document(&format!(
                "---\nmarkdag:\n    relations:\n        depends:\n{relations}---\n# R\n\n{body}"
            ))
        },
        |parsed| assert!(!model_of(parsed, None).diagnostics.is_empty()),
    );
}

// 手で作った配置を、公開の関数に直に渡す。始点がとても遠いと、始点からの距離はどの見出しでも同じ値に丸まる。
// 線が渡る見出しは、それでも重ならない。期待値は、全部の区間と比べて足していく作りの答え
#[test]
fn same_headings_under_a_line_from_very_far_away() {
    // (ノードの矩形、線の端、渡る見出し)。1 から 2 へ線を引き、3 から後ろは 1 つずつ別の、上から下の範囲にいる
    type Case = (&'static [[f64; 4]], [[f64; 2]; 2], &'static [u32]);
    let cases: [Case; 2] = [
        (
            &[
                [-1e20, -10.0, 10.0, 10.0],
                [200.0, -10.0, 10.0, 10.0],
                [0.0, -5.0, 30.0, 25.0],
                [10.0, -5.0, 30.0, 55.0],
                [100.0, -5.0, 30.0, 70.0],
            ],
            [[-1e20, 0.0], [200.0, 0.0]],
            &[5, 3],
        ),
        (
            &[
                [-1e17, -20.0, 1.0, 20.0],
                [500.0, -20.0, 1.0, 20.0],
                [0.0, -3.0, 2.0, 5.0],
                [1.0, -3.0, 2.0, 40.0],
                [4.0, -3.0, 3.0, 23.0],
            ],
            [[-1e17, 0.0], [500.0, 0.0]],
            &[5, 3],
        ),
    ];
    for (rects, [source, target], expected) in cases {
        let count = u32::try_from(rects.len()).expect("小さい図");
        let visible = |id: u32| VisibleNode {
            id,
            label: format!("n{id}"),
            width: rects[id as usize - 1][2],
            height: rects[id as usize - 1][3],
            groups: Vec::new(),
            depth: if id == 1 { 1 } else { 2 },
            tree_parent: (id > 1).then_some(1),
            folded: false,
        };
        let edge = VisibleEdge {
            kind: VisibleEdgeKind::Tree,
            source: 1,
            target: 2,
            member_relation_indexes: Vec::new(),
            proxied: false,
            excluded_from_layout: false,
        };
        let graph = VisibleGraph {
            root_id: 1,
            nodes: (1..=count).map(visible).collect(),
            edges: vec![edge.clone()],
            layout_parent: (2..=count).map(|id| (id, 1)).collect(),
        };
        let nodes = (1..=count)
            .map(|id| {
                let [x, y, width, height] = rects[id as usize - 1];
                let placed = PlacedNode {
                    node: visible(id),
                    rect: Rect {
                        x,
                        y,
                        width,
                        height,
                    },
                    gap: 0.0,
                    layout_parent: (id > 1).then_some(1),
                };
                (id, placed)
            })
            .collect();
        let stacks = (3..=count).map(|_| range(None, Direction::Tb, Some(0)));
        let ranges = RangeTree {
            ranges: std::iter::once(range(None, Direction::Lr, None))
                .chain(stacks)
                .collect(),
            range_of: (1..=count)
                .map(|id| (id, (id as usize).saturating_sub(2)))
                .collect(),
        };
        let input = EdgeInput {
            graph: &graph,
            children_of: &layout_children_of(&graph),
            options: &LAYOUT_DEFAULTS,
            nodes: &nodes,
            outlines: &[],
            ranges: &ranges,
            frames: &[],
            blocks: &boxes(&[]),
            aggregates: &[],
            points: &[],
        };
        let placed = PlacedEdge {
            edge,
            source,
            target,
            is_layout_link: true,
            points: None,
            direction: Some(Direction::Lr),
            aggregate: None,
        };
        let found = edges_under_siblings(&input, &[placed]).expect("調べられる");
        let rows: Vec<u32> = found
            .iter()
            .flat_map(|edge| &edge.headings)
            .flat_map(|heading| heading.row.clone())
            .collect();
        assert_eq!(rows, expected, "{source:?} から {target:?}");
    }
}
