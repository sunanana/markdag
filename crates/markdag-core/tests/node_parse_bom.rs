// 文書の先頭に続く U+FEFF (BOM) が、読み方にも書き換えにも効かないことを、公開の関数だけで確かめる。
// - 解析、診断、問い合わせの結果は、BOM のない同じ文書と同じ (行も桁も)
// - 書き換えたあとの原文は「BOM + BOM のない文書での結果」。選び直すもの、知らせ、断る理由も同じ
// - 変わらない行は差し替えに入れない
// あわせて、図に出ない項目の行に書いた印の警告 (mark-not-applied) の、数と位置と文を固定する
use indexmap::IndexMap;
use markdag_core::edit::{edit_source, inspect_node};
use markdag_core::model::locator::FrontmatterLocator;
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::model::util::JsValue;
use markdag_core::parse::parse_document;
use markdag_core::parse::task::toggle_task;
use markdag_core::types::{
    Diagnostic, Direction, EditOp, EditSourceResult, LineSplice, NodeTarget, PathStep, TaskMark,
};

const BOMS: [&str; 3] = ["\u{feff}", "\u{feff}\u{feff}", "\u{feff}\u{feff}\u{feff}"];
const MARKS: [&str; 5] = ["[ ]", "[/]", "[x]", "[X]", "[-]"];

// 1 行目の種類と、改行と、frontmatter の有無の組
fn documents() -> Vec<String> {
    let mut firsts: Vec<String> = [
        "- a\n- b\n- c\n",
        "- a #x\n- b #y %g\n",
        "1. a\n2. b\n3. c\n",
        "3) a\n\n4) b\n",
        "  - a\n  - b\n",
        "- a\n    - a1\n- b\n",
        "- a\n    > 詳細\n- b\n",
        "- 1. a\n- b\n",
        "-\n- b\n",
        "# A\n\n- x\n- y\n",
        "# A #k:v\n# B\n",
        " # A\n # B\n",
        "A\n===\n\n- x\n",
        "段落\n\n- a\n- b\n",
        "| a | b |\n| - | - |\n| 1 | 2 |\n",
        "```js\nlet a;\n```\n",
        "![画](a.png)\n\n- a\n",
        "[x]: /u\n\n- [字][x]\n",
        "<!-- markdag: fold -->\n\n- a\n",
        "\n- a\n- b\n",
        "- a",
        "",
        "\n",
    ]
    .map(str::to_string)
    .to_vec();
    for mark in MARKS {
        firsts.push(format!("- {mark} a\n- b\n- c\n"));
        firsts.push(format!("1. {mark} a\n2. {mark} b\n"));
        firsts.push(format!("# {mark} A\n\n- x\n"));
        firsts.push(format!("- a\n- {mark} b\n"));
    }
    let keyed = "---\nmarkdag:\n    relations:\n        depends: a --> b\n    groups:\n        g:\n            label: 枠\n---\n";
    let mut documents = firsts.clone();
    for head in [
        keyed,
        "---\ntitle: 題\n---\n",
        "---\ntitle: 題\nmarkdag:\n---\n\n",
        "---\n---\n",
        "---\nmarkdag: [\n---\n",
        "---\nmarkdag: { groups: { g: 枠 } }\n---\n",
    ] {
        for first in [
            "- a\n- b\n",
            "# R\n\n- [ ] a %g\n- b\n",
            "- [x] a\n- b\n",
            "",
        ] {
            documents.push(format!("{head}{first}"));
        }
    }
    let crlf: Vec<String> = documents
        .iter()
        .map(|text| text.replace('\n', "\r\n"))
        .collect();
    documents.extend(crlf);
    documents.push("- a\r- [x] b\n- c\n".to_string());
    documents.push("---\nmarkdag:\n---\n- a\r- b #k\n".to_string());
    documents
}

fn diagnostics_of(source: &str, extra: &ModelOptions) -> Vec<Diagnostic> {
    let parsed = parse_document(source);
    build_model(&parsed.nodes, &parsed.frontmatter, Some(source), extra).diagnostics
}

fn targets(source: &str) -> Vec<NodeTarget> {
    parse_document(source)
        .nodes
        .iter()
        .map(|node| NodeTarget {
            id: f64::from(node.id),
            ref_text: node.ref_text.clone(),
        })
        .collect()
}

fn target(source: &str, name: &str) -> NodeTarget {
    targets(source)
        .into_iter()
        .find(|target| target.ref_text == name)
        .unwrap_or_else(|| panic!("{name} がある: {source:?}"))
}

fn names(source: &str) -> Vec<String> {
    targets(source)
        .into_iter()
        .map(|target| target.ref_text)
        .collect()
}

fn applied(source: &str, splices: &[LineSplice]) -> String {
    let mut lines: Vec<String> = source.split('\n').map(str::to_string).collect();
    for splice in splices.iter().rev() {
        let start = splice.start as usize;
        lines.splice(
            start..start + splice.delete_count as usize,
            splice.lines.iter().cloned(),
        );
    }
    lines.join("\n")
}

// 書き換えたあとの原文と、差し替えの列を除いた結果
fn outcome(source: &str, op: &EditOp) -> (Option<String>, EditSourceResult) {
    match edit_source(source, op) {
        EditSourceResult::Edited {
            splices,
            select,
            rename,
            notes,
            tag,
        } => (
            Some(applied(source, &splices)),
            EditSourceResult::Edited {
                splices: Vec::new(),
                select,
                rename,
                notes,
                tag,
            },
        ),
        other => (None, other),
    }
}

fn edited(source: &str, op: &EditOp) -> String {
    let (text, result) = outcome(source, op);
    text.unwrap_or_else(|| panic!("書き換えるはず: {source:?} {op:?} {result:?}"))
}

fn every_op(source: &str) -> Vec<EditOp> {
    let all = targets(source);
    let label = || "新".to_string();
    let mut ops = vec![
        EditOp::DefineGroup,
        EditOp::SetDirection {
            direction: Some(Direction::Tb),
        },
        EditOp::SetDirection { direction: None },
        EditOp::RenameGroup {
            group: "g".to_string(),
            label: label(),
        },
        EditOp::SetGroupColor {
            group: "g".to_string(),
            color: "#112233".to_string(),
        },
        EditOp::SetGroupBoundary {
            group: "g".to_string(),
            boundary: true,
        },
        EditOp::SetGroupDirection {
            group: "g".to_string(),
            direction: Some(Direction::Tb),
        },
        EditOp::Ungroup {
            group: "g".to_string(),
        },
        EditOp::ToggleTaskMark { nodes: all.clone() },
        EditOp::GroupNodes { nodes: all.clone() },
    ];
    for (at, node) in all.iter().enumerate() {
        let one = || vec![node.clone()];
        let other = all[(at + 1) % all.len()].clone();
        ops.extend([
            EditOp::AddChild {
                parent: node.clone(),
                label: label(),
            },
            EditOp::AddSibling {
                node: node.clone(),
                label: label(),
            },
            EditOp::AddSiblingBefore {
                node: node.clone(),
                label: label(),
            },
            EditOp::RenameNode {
                node: node.clone(),
                label: label(),
            },
            EditOp::RenameNode {
                node: node.clone(),
                label: "[ ] 1. 新".to_string(),
            },
            EditOp::DeleteNodes { nodes: one() },
            EditOp::MoveNode {
                node: node.clone(),
                parent: other.clone(),
            },
            EditOp::MoveNode {
                node: other.clone(),
                parent: node.clone(),
            },
            EditOp::SetDetails {
                node: node.clone(),
                text: "書いた詳細\n2 行目".to_string(),
            },
            EditOp::SetTag {
                nodes: one(),
                key: "k".to_string(),
                value: Some("v".to_string()),
                replace_key: None,
                replace: None,
                input: false,
            },
            EditOp::RemoveTag {
                nodes: one(),
                key: "x".to_string(),
                tag: None,
            },
            EditOp::ToggleTag {
                nodes: one(),
                key: "x".to_string(),
                value: None,
                exact: false,
                written: None,
            },
            EditOp::ToggleTaskMark { nodes: one() },
            EditOp::AddToGroup {
                group: "g".to_string(),
                nodes: one(),
            },
            EditOp::AddRelation {
                from: node.clone(),
                to: other.clone(),
            },
            EditOp::JoinInto {
                sources: one(),
                target: other.clone(),
            },
            EditOp::JoinIntoNew {
                sources: vec![node.clone(), other.clone()],
                label: label(),
            },
        ]);
    }
    ops
}

#[test]
fn documents_read_the_same_with_and_without_boms() {
    for source in documents() {
        let plain = parse_document(&source);
        for bom in BOMS {
            assert_eq!(
                parse_document(&format!("{bom}{source}")),
                plain,
                "{bom:?} {source:?}"
            );
        }
    }
}

#[test]
fn nodes_are_inspected_the_same_with_and_without_boms() {
    for source in documents() {
        for node in targets(&source) {
            let plain = inspect_node(&source, &node);
            assert!(plain.is_some());
            for bom in BOMS {
                assert_eq!(
                    inspect_node(&format!("{bom}{source}"), &node),
                    plain,
                    "{bom:?} {source:?} {node:?}"
                );
            }
        }
    }
}

#[test]
fn diagnostics_have_the_same_positions_with_and_without_boms() {
    let deep = format!("{}a\n", "- ".repeat(140));
    let head = "---\nmarkdag:\n    icons: {}\n---\n";
    let mut sources: Vec<String> = [
        "- # h\n- a\n".to_string(),
        "- 1. > q\n".to_string(),
        "- | a |\n  | - |\n".to_string(),
        "# R\n\n<h2>x</h2>\n".to_string(),
        "<h2>x</h2>\n".to_string(),
        "- :nothing: a\n- b :none:\n".to_string(),
        "- - $x\n".to_string(),
        "- a %nogroup\n- b\n".to_string(),
        deep.clone(),
    ]
    .iter()
    .flat_map(|body| [body.clone(), format!("{head}{body}")])
    .collect();
    sources.extend([
        "---\nmarkdag: [\n---\n# R\n".to_string(),
        "---\nmarkdag:\n    unknown: 1\n    relations:\n        depends: a --> none\n---\n- a\n".to_string(),
        "---\nmarkdag:\n    types:\n        $ref: t.yaml\n    icons:\n        $ref: i.yaml\n---\n- a #k:v\n".to_string(),
        "---\ntitle: 題\n---\n- a\n".to_string(),
    ]);
    sources.extend(documents());
    let extra = ModelOptions {
        icons: Some(IndexMap::from([("i.yaml".to_string(), JsValue::Null)])),
        ..ModelOptions::default()
    };
    let mut with_position = 0;
    for source in sources {
        for options in [&ModelOptions::default(), &extra] {
            let plain = diagnostics_of(&source, options);
            with_position += plain.iter().filter(|item| item.at.is_some()).count();
            for bom in BOMS {
                assert_eq!(
                    diagnostics_of(&format!("{bom}{source}"), options),
                    plain,
                    "{bom:?} {source:?}"
                );
            }
        }
    }
    assert!(with_position > 20, "{with_position}");
}

#[test]
fn every_op_writes_the_same_text_after_the_bom() {
    let (mut checked, mut written) = (0, 0);
    let mut failures = Vec::new();
    for source in documents() {
        for op in every_op(&source) {
            let (text, result) = outcome(&source, &op);
            for bom in &BOMS[..2] {
                let bommed = format!("{bom}{source}");
                let expected = (text.as_ref().map(|text| format!("{bom}{text}")), &result);
                let (text, result) = outcome(&bommed, &op);
                checked += 1;
                written += usize::from(text.is_some());
                if (text.clone(), &result) != expected {
                    failures.push(format!(
                        "{bommed:?} {op:?}\n  {expected:?} のはずが\n  {:?}",
                        (text, &result)
                    ));
                }
            }
        }
    }
    assert!(written * 4 > checked, "{written} / {checked}");
    assert!(
        failures.is_empty(),
        "{checked} 件のうち {} 件が合わない:\n{}",
        failures.len(),
        failures[..failures.len().min(5)].join("\n")
    );
}

// 1 行目を変えない書き換えは、1 行目を差し替えに入れない。1 行目が変わるときだけ、新しい 1 行目の頭に BOM を付ける
#[test]
fn splices_touch_the_first_line_only_when_it_changes() {
    let splices = |source: &str, op: &EditOp| match edit_source(source, op) {
        EditSourceResult::Edited { splices, .. } => splices,
        other => panic!("{source:?} {op:?} {other:?}"),
    };
    let splice = |start, delete_count, lines: &[&str]| LineSplice {
        start,
        delete_count,
        lines: lines.iter().map(|line| (*line).to_string()).collect(),
    };
    let source = "\u{feff}- a\n- b\n- c\n";
    let of = |name: &str| target(source, name);
    let delete = |name: &str| EditOp::DeleteNodes {
        nodes: vec![of(name)],
    };
    assert_eq!(splices(source, &delete("c")), [splice(2, 1, &[])]);
    // 1 行目を消すと、次の行の頭に BOM が付く
    assert_eq!(
        splices(source, &delete("a")),
        [splice(0, 1, &[]), splice(1, 1, &["\u{feff}- b"])]
    );
    let before = |name: &str| EditOp::AddSiblingBefore {
        node: of(name),
        label: "新".to_string(),
    };
    assert_eq!(
        splices(source, &before("a")),
        [splice(0, 0, &["\u{feff}- 新"]), splice(0, 1, &["- a"])]
    );
    assert_eq!(splices(source, &before("b")), [splice(1, 0, &["- 新"])]);
    // 頭に足した行の下で、もとの 1 行目も BOM のない字になる
    let direction = EditOp::SetDirection {
        direction: Some(Direction::Tb),
    };
    let text = applied(source, &splices(source, &direction));
    assert!(text.starts_with("\u{feff}---\nmarkdag:\n"), "{text:?}");
    assert_eq!(text.matches('\u{feff}').count(), 1, "{text:?}");
}

#[test]
fn toggle_task_keeps_the_boms() {
    let cycle = [TaskMark::Space, TaskMark::Slash, TaskMark::X];
    for bom in BOMS {
        for (line, next) in [
            ("- [ ] a", "- [/] a"),
            ("1. [/] a\r", "1. [x] a\r"),
            ("# [X] a", "# [ ] a"),
            ("- 1. [ ] a", "- 1. [/] a"),
        ] {
            let result = toggle_task(&format!("{bom}{line}\n- b\n"), 0.0, Some(&cycle));
            let result = result.unwrap_or_else(|| panic!("{bom:?} {line:?}"));
            assert_eq!((result.line, result.text), (0, format!("{bom}{next}")));
        }
        assert_eq!(toggle_task(&format!("{bom}- a\n"), 0.0, None), None);
        let below = toggle_task(&format!("{bom}- a\n- [ ] b\n"), 1.0, None).expect("2 行目");
        assert_eq!(below.text, "- [x] b");
    }
}

#[test]
fn frontmatter_after_boms_is_located() {
    let source = "---\nmarkdag:\n    direction: TB\n---\n- a\n";
    let path = ["markdag", "direction"].map(|key| PathStep::Key(key.to_string()));
    let plain = FrontmatterLocator::new(Some(source));
    assert_eq!(plain.fence_lines(), Some((0, 3)));
    for bom in BOMS {
        let locator = FrontmatterLocator::new(Some(&format!("{bom}{source}")));
        assert_eq!(locator.fence_lines(), plain.fence_lines());
        assert_eq!(locator.block(&path), plain.block(&path));
    }
}

// ---- 依頼の元になった不具合 ----

#[test]
fn first_line_nodes_take_every_edit_after_a_bom() {
    // 1 行目の見出しに、タグとグループを付ける
    let source = "\u{feff}# A\n\n# B\n";
    let tagged = edited(
        source,
        &EditOp::SetTag {
            nodes: vec![target(source, "A")],
            key: "k".to_string(),
            value: Some("v".to_string()),
            replace_key: None,
            replace: None,
            input: false,
        },
    );
    assert_eq!(tagged, "\u{feff}---\nmarkdag:\n---\n\n# A #k:v\n\n# B\n");
    let nodes = vec![target(&tagged, "A")];
    let grouped = edited(&tagged, &EditOp::GroupNodes { nodes });
    assert!(grouped.contains("# A #k:v %group1\n"), "{grouped:?}");

    // 1 行目のタスクの記号を外す
    let source = "\u{feff}- [ ] a\n- b\n";
    let nodes = vec![target(source, "a")];
    let toggled = edited(source, &EditOp::ToggleTaskMark { nodes });
    assert_eq!(toggled, "\u{feff}- a\n- b\n");

    // 1 行目がタスクの文書で、行を持たないルートの名前を変える
    let source = "\u{feff}- [/] a\n- b\n";
    let renamed = edited(
        source,
        &EditOp::RenameNode {
            node: target(source, ""),
            label: "題".to_string(),
        },
    );
    assert_eq!(renamed, "\u{feff}---\ntitle: 題\n---\n\n- [/] a\n- b\n");

    // BOM だけの文書に子を足す
    let source = "\u{feff}";
    let added = edited(
        source,
        &EditOp::AddChild {
            parent: target(source, ""),
            label: "n".to_string(),
        },
    );
    assert_eq!(added, "\u{feff}- n\n");
}

// 続けて当てても、BOM のない文書と同じ原文になる
#[test]
fn deleting_the_first_node_again_and_again_matches_the_document_without_a_bom() {
    for start in [
        "# A\n\n# B\n\n# C\n\n# D\n",
        "- A\n\n- B\n\n- C\n\n- D\n",
        "- A\n- B\n- [ ] C\n- D\n",
    ] {
        let mut plain = start.to_string();
        let mut bommed = format!("\u{feff}{start}");
        for name in ["A", "B"] {
            let delete = |source: &str| EditOp::DeleteNodes {
                nodes: vec![target(source, name)],
            };
            plain = edited(&plain, &delete(&plain));
            bommed = edited(&bommed, &delete(&bommed));
            assert_eq!(bommed, format!("\u{feff}{plain}"), "{start:?} {name}");
        }
        assert_eq!(names(&plain).last().map(String::as_str), Some("D"));
    }
}

#[test]
fn nodes_read_differently_are_all_counted() {
    let source = "\u{feff}- a #x\n- b #y\n";
    let op = EditOp::SetDetails {
        node: targets(source)[2].clone(),
        text: "詳細".to_string(),
    };
    let EditSourceResult::Edited { notes, .. } = edit_source(source, &op) else {
        panic!("書き換えるはず");
    };
    let counts: Vec<u32> = notes
        .iter()
        .filter(|note| note.message.contains("名前の読み方が変わった"))
        .map(|note| note.count)
        .collect();
    assert_eq!(counts, [2]);
}

// 設定の行がノードにならないので、ルートの名前を変えても設定が残る
#[test]
fn settings_after_a_bom_stay_when_the_root_is_renamed() {
    let source = "\u{feff}---\ntitle: T\nmarkdag:\n    direction: TB\n---\n- a\n- b\n";
    let renamed = edited(
        source,
        &EditOp::RenameNode {
            node: target(source, "T"),
            label: "Z".to_string(),
        },
    );
    assert_eq!(
        renamed,
        "\u{feff}---\ntitle: Z\nmarkdag:\n    direction: TB\n---\n- a\n- b\n"
    );
    assert!(parse_document(&renamed).extracted);
}

// ---- 図に出ない項目の行の印 ----

fn not_applied(source: &str) -> Vec<(u32, u32, u32, String)> {
    diagnostics_of(source, &ModelOptions::default())
        .into_iter()
        .filter(|item| item.code == "mark-not-applied")
        .map(|item| {
            let at = item.at.expect("位置がある");
            (at.line, at.column, at.length, item.message)
        })
        .collect()
}

#[test]
fn marks_of_items_that_are_not_drawn_are_warned_one_by_one() {
    let message = |written: &str| format!("名前のない項目は図に出ないので、{written} は効きません");
    let head = "---\nmarkdag: {}\n---\n# R\n\n";
    for (body, expected) in [
        ("- $x\n  - A\n", vec![(6, 3, "$x")]),
        ("- %g\n  - A\n", vec![(6, 3, "%g")]),
        ("- #k:v\n  - A\n", vec![(6, 3, "#k:v")]),
        ("- %g #k $x\n  - A\n", vec![(6, 3, "%g #k $x")]),
        ("10. $x\n    - A\n", vec![(6, 5, "$x")]),
        (
            "- <!-- markdag: fold -->\n  - A\n",
            vec![(6, 3, "<!-- markdag: fold -->")],
        ),
        (
            "- $x\n  - $y\n    - A\n- b\n",
            vec![(6, 3, "$x"), (7, 5, "$y")],
        ),
        // 図に出る子の行に書いた印は、その子のもの
        ("- - A $x\n", vec![]),
        ("- - A <!-- markdag: fold -->\n", vec![]),
        // 子も兄弟もない
        ("- $x\n", vec![(6, 3, "$x")]),
        // 兄弟があれば、名前のない項目として図に出る
        ("- $x\n- b\n", vec![]),
        // 名前がある項目と、名前が 2 行目の項目
        ("- a $x\n", vec![]),
        ("- $x\n  名前\n", vec![]),
    ] {
        let expected: Vec<(u32, u32, u32, String)> = expected
            .into_iter()
            .map(|(line, column, written)| {
                let length = u32::try_from(written.chars().count()).expect("短い");
                (line, column, length, message(written))
            })
            .collect();
        for bom in ["", "\u{feff}"] {
            let source = format!("{bom}{head}{body}");
            assert_eq!(not_applied(&source), expected, "{source:?}");
        }
    }
    // キーのない文書では、印は印でなく名前の字。折りたたみの印だけは効かない
    assert_eq!(not_applied("# R\n\n- $x\n  - A\n"), []);
    assert_eq!(
        not_applied("\u{feff}# R\n\n- <!-- markdag: fold -->\n  - A\n"),
        [(3, 3, 22, message("<!-- markdag: fold -->"))]
    );
}

#[test]
fn a_reference_to_an_item_that_is_not_drawn_is_also_not_found() {
    let source = "\u{feff}---\nmarkdag:\n    relations:\n        depends: $x --> A\n---\n# R\n\n- $x\n  - A\n";
    let codes: Vec<String> = diagnostics_of(source, &ModelOptions::default())
        .into_iter()
        .map(|item| item.code)
        .collect();
    assert!(codes.contains(&"mark-not-applied".to_string()), "{codes:?}");
    assert!(codes.contains(&"ref-not-found".to_string()), "{codes:?}");
}

// ---- 先頭でない U+FEFF ----

// 先頭に続くものだけを読み飛ばす。文書の途中の U+FEFF はふつうの字で、1 行目に上がると形が変わる書き換えは断る
#[test]
fn boms_in_the_middle_are_letters() {
    let source = "- a\n\n\u{feff}- b\n\n- c\n";
    assert_eq!(names(source), ["", "a", "c"]);
    assert_eq!(names(&source[5..]), ["", "b", "c"]);
    for bom in ["", "\u{feff}"] {
        let bommed = format!("{bom}{source}");
        let nodes = vec![target(&bommed, "a")];
        let (text, result) = outcome(&bommed, &EditOp::DeleteNodes { nodes });
        // 図に出ていない b の行はそのまま残り、残った c がルートになる
        let expected = format!("{bom}\n\u{feff}- b\n\n- c\n");
        assert_eq!(text.as_deref(), Some(expected.as_str()), "{result:?}");
    }
}
