// 1 行に項目の印が 2 つ以上並ぶ形 (`- 1. 設計`) と、図に出ない外側の項目を持つ形と、1 つの親にリスト・表・小見出しが並ぶ形の編集を、
// 公開の関数だけで確かめる。
// - 操作は、図に見えている項目だけに効く。外側の印は、残る項目へ渡すか、残るものがなければ一緒に消える
// - 外側に自分の中身 (続きの段落など) があるときは、外側もノードとして残り、中身は図から消えない
// - 名前が印の次の行にある項目は、名前の変更とタスクの付け外しで 1 行になる
// - 包みに書いた参照の定義は、包みが消えても残り、ほかの項目のリンク先は変わらない
// - 並んだ子は、足す・消す・動かすのどれでも、触らないものが同じ親の下に残る。見出しで書けない中身を持つ項目は、項目のまま動く
use markdag_core::edit::{edit_source, inspect_node};
use markdag_core::parse::{body_diagnostics, parse_document};
use markdag_core::types::{NodeTarget, OutlineNode};
use serde_json::{Value, json};

const KEYED: &str = "---\nmarkdag: {}\n---\n";

fn both(body: &str) -> [String; 2] {
    [format!("{KEYED}{body}"), body.to_string()]
}

fn nodes_of(source: &str) -> Vec<OutlineNode> {
    parse_document(source).nodes
}

// 図の木。深さを字下げで、名前、タスクの状態、印を並べる
fn tree(source: &str) -> Vec<String> {
    nodes_of(source)
        .iter()
        .map(|node| {
            let task = match &node.task {
                Some(task) => format!(" <{}>", json!(task.state).as_str().unwrap_or_default()),
                None => String::new(),
            };
            let tags: String = node
                .tags
                .iter()
                .map(|tag| format!(" #{}", tag.key))
                .collect();
            let groups: String = node.groups.iter().map(|name| format!(" %{name}")).collect();
            let id = node
                .ref_id
                .as_ref()
                .map_or(String::new(), |id| format!(" ${id}"));
            format!(
                "{}{}{task}{tags}{groups}{id}",
                "  ".repeat(node.depth as usize - 1),
                if node.ref_text.is_empty() {
                    "-"
                } else {
                    &node.ref_text
                },
            )
        })
        .collect()
}

#[track_caller]
fn assert_tree(source: &str, expected: &[&str]) {
    assert_eq!(tree(source), expected, "{source:?}");
}

// 期待の木の `?名前` を読み替える。引用、表、コードだけの項目は、キーのある文書では名前を持たず、キーのない文書ではその字が名前になる
fn expected_tree(source: &str, nodes: &[&str]) -> Vec<String> {
    nodes
        .iter()
        .map(|line| match line.split_once('?') {
            Some((indent, _)) if source.starts_with(KEYED) => format!("{indent}-"),
            Some((indent, name)) => format!("{indent}{name}"),
            None => (*line).to_string(),
        })
        .collect()
}

#[track_caller]
fn at(source: &str, name: &str) -> Value {
    let found = nodes_of(source)
        .into_iter()
        .find(|node| node.ref_text == name)
        .unwrap_or_else(|| panic!("{name:?} のノードがある: {source:?} {:?}", tree(source)));
    json!({ "id": found.id, "refText": found.ref_text })
}

fn run(source: &str, op: Value) -> Value {
    let op = serde_json::from_value(op).expect("EditOp の JSON");
    serde_json::to_value(edit_source(source, &op)).expect("JSON にできる")
}

// 書き換えたあとの原文。差し替えは 1 つの列なので、取り消し 1 回で戻る
#[track_caller]
fn edited(source: &str, op: Value) -> String {
    written(source, &op).0
}

#[track_caller]
fn written(source: &str, op: &Value) -> (String, Value) {
    let result = run(source, op.clone());
    assert_eq!(result["status"], "edited", "{source:?} {op} {result}");
    let mut lines: Vec<String> = source.split('\n').map(str::to_string).collect();
    let mut next = 0;
    let splices = result["splices"].as_array().expect("差し替えの列");
    for splice in splices {
        let start = splice["start"].as_u64().unwrap_or_default();
        assert!(start >= next, "差し替えは昇順で重ならない: {result}");
        next = start + splice["deleteCount"].as_u64().unwrap_or_default();
    }
    for splice in splices.iter().rev() {
        let start = splice["start"].as_u64().unwrap_or_default() as usize;
        let count = splice["deleteCount"].as_u64().unwrap_or_default() as usize;
        let written = splice["lines"].as_array().expect("書く行").iter();
        lines.splice(
            start..start + count,
            written.map(|line| line.as_str().unwrap_or_default().to_string()),
        );
    }
    (lines.join("\n"), result)
}

// 選ばれたノードの名前
fn selected(result: &Value) -> Vec<&str> {
    result["select"]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|node| node["refText"].as_str())
        .collect()
}

#[track_caller]
fn delete(source: &str, names: &[&str]) -> String {
    let nodes: Vec<Value> = names.iter().map(|name| at(source, name)).collect();
    edited(source, json!({ "kind": "deleteNodes", "nodes": nodes }))
}

#[track_caller]
fn move_to(source: &str, name: &str, parent: &str) -> String {
    edited(
        source,
        json!({ "kind": "moveNode", "node": at(source, name), "parent": at(source, parent) }),
    )
}

#[track_caller]
fn rename(source: &str, name: &str, label: &str) -> String {
    edited(
        source,
        json!({ "kind": "renameNode", "node": at(source, name), "label": label }),
    )
}

#[track_caller]
fn add(source: &str, kind: &str, name: &str) -> String {
    let field = if kind == "addChild" { "parent" } else { "node" };
    edited(
        source,
        json!({ "kind": kind, field: at(source, name), "label": "新" }),
    )
}

#[track_caller]
fn toggle(source: &str, name: &str) -> String {
    edited(
        source,
        json!({ "kind": "toggleTaskMark", "nodes": [at(source, name)] }),
    )
}

#[track_caller]
fn tag(source: &str, name: &str) -> String {
    edited(
        source,
        json!({ "kind": "setTag", "nodes": [at(source, name)], "key": "t" }),
    )
}

fn links(source: &str) -> Vec<String> {
    nodes_of(source)
        .iter()
        .flat_map(|node| {
            node.html
                .split("href=\"")
                .skip(1)
                .filter_map(|rest| rest.split('"').next())
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .collect()
}

// 外側の印と、2 行目からの字下げ、子を足す字下げ
const OUTERS: [(&str, &str, &str); 8] = [
    ("- ", "  ", "     "),
    ("* ", "  ", "     "),
    ("1. ", "   ", "      "),
    ("- - ", "    ", "       "),
    ("-\t", "\t", "\t\t"),
    ("*\t", "\t", "\t\t"),
    ("1.\t", "\t", "\t\t"),
    ("-\t-\t", "\t\t", "\t\t\t"),
];

#[test]
fn every_operation_on_an_item_that_shares_its_line_with_an_outer_marker() {
    for (outer, pad, deep) in OUTERS {
        let first = format!("{outer}1. 設計");
        let second = format!("{pad}2. 実装");
        let source = format!("# R\n\n{first}\n{second}\n\n## B\n");
        let cases: Vec<(&str, Value, Vec<String>)> = vec![
            (
                "先頭を消す",
                json!({ "kind": "deleteNodes", "names": ["1. 設計"] }),
                vec![format!("{outer}1. 実装"), String::new(), "## B".into()],
            ),
            (
                "2 つ目を消す",
                json!({ "kind": "deleteNodes", "names": ["2. 実装"] }),
                vec![first.clone(), String::new(), "## B".into()],
            ),
            (
                "両方を消す",
                json!({ "kind": "deleteNodes", "names": ["1. 設計", "2. 実装"] }),
                vec!["## B".into()],
            ),
            (
                "下に兄弟",
                json!({ "kind": "addSibling", "name": "1. 設計", "label": "新" }),
                vec![
                    first.clone(),
                    format!("{pad}2. 新"),
                    format!("{pad}3. 実装"),
                    String::new(),
                    "## B".into(),
                ],
            ),
            (
                "上に兄弟",
                json!({ "kind": "addSiblingBefore", "name": "1. 設計", "label": "新" }),
                vec![
                    format!("{outer}1. 新"),
                    format!("{pad}2. 設計"),
                    format!("{pad}3. 実装"),
                    String::new(),
                    "## B".into(),
                ],
            ),
            (
                "子",
                json!({ "kind": "addChild", "parentName": "1. 設計", "label": "新" }),
                vec![
                    first.clone(),
                    format!("{deep}- 新"),
                    second.clone(),
                    String::new(),
                    "## B".into(),
                ],
            ),
            (
                "見出し B へ動かす",
                json!({ "kind": "moveNode", "name": "1. 設計", "parentName": "B" }),
                vec![
                    format!("{outer}1. 実装"),
                    String::new(),
                    "## B".into(),
                    String::new(),
                    "### 設計".into(),
                ],
            ),
            (
                "タスクにする",
                json!({ "kind": "toggleTaskMark", "names": ["1. 設計"] }),
                vec![
                    format!("{outer}1. [ ] 設計"),
                    second.clone(),
                    String::new(),
                    "## B".into(),
                ],
            ),
            (
                "名前",
                json!({ "kind": "renameNode", "name": "1. 設計", "label": "新" }),
                vec![
                    format!("{outer}1. 新"),
                    second.clone(),
                    String::new(),
                    "## B".into(),
                ],
            ),
        ];
        for (label, op, expected) in cases {
            let expected = format!("# R\n\n{}\n", expected.join("\n"));
            for keyed in ["", KEYED] {
                for newline in ["\n", "\r\n"] {
                    let written_as = |body: &str| format!("{keyed}{body}").replace('\n', newline);
                    let source = written_as(&source);
                    let op = with_targets(&source, &op);
                    let after = edited(&source, op);
                    assert_eq!(after, written_as(&expected), "{label}: {source:?}");
                }
            }
        }
        // 付けた記号を外すと元の原文に戻る
        for source in both(&source) {
            let tasked = toggle(&source, "1. 設計");
            assert_tree(&tasked, &["R", "  1. 設計 <todo>", "  2. 実装", "  B"]);
            assert_eq!(toggle(&tasked, "1. 設計"), source);
        }
    }
}

// names、name、parentName を、その原文のノードを指すものに替えた操作
fn with_targets(source: &str, op: &Value) -> Value {
    let mut op = op.clone();
    let fields = op.as_object_mut().expect("操作");
    let kind = fields["kind"].clone();
    if let Some(names) = fields.remove("names") {
        let nodes: Vec<Value> = names
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(|name| at(source, name))
            .collect();
        fields.insert("nodes".into(), nodes.into());
    }
    for (from, to) in [("name", "node"), ("parentName", "parent")] {
        if let Some(name) = fields.remove(from) {
            fields.insert(to.into(), at(source, name.as_str().unwrap_or_default()));
        }
    }
    fields.insert("kind".into(), kind);
    op
}

#[test]
fn an_outer_marker_on_its_own_line_goes_away_with_its_last_item() {
    for source in both("# R\n\n-\n  1. 設計\n  2. 実装\n\n## B\n") {
        let head = source.split("# R").next().unwrap_or_default();
        let body = |text: &str| format!("{head}{text}");
        assert_eq!(
            delete(&source, &["1. 設計"]),
            body("# R\n\n-\n  1. 実装\n\n## B\n")
        );
        assert_eq!(
            delete(&source, &["1. 設計", "2. 実装"]),
            body("# R\n\n## B\n")
        );
        assert_eq!(
            add(&source, "addSiblingBefore", "1. 設計"),
            body("# R\n\n-\n  1. 新\n  2. 設計\n  3. 実装\n\n## B\n")
        );
    }
    // 間に空行があっても、残る項目は外側の印のすぐ次の行に来る
    for source in both("# R\n\n-\n  1. 設計\n\n  2. 実装\n") {
        let after = delete(&source, &["1. 設計"]);
        assert!(after.ends_with("# R\n\n-\n  1. 実装\n"), "{after:?}");
        assert_tree(&after, &["R", "  1. 実装"]);
    }
    // 空の見出し
    for source in both("# R\n\n##\n\n- 設計\n- 実装\n\n## B\n") {
        let after = delete(&source, &["設計"]);
        assert!(
            after.ends_with("# R\n\n##\n\n- 実装\n\n## B\n"),
            "{after:?}"
        );
        let after = delete(&source, &["設計", "実装"]);
        assert!(after.ends_with("# R\n\n## B\n"), "{after:?}");
        assert_tree(&after, &["R", "  B"]);
    }
}

#[test]
fn inner_wrappers_that_became_empty_do_not_pass_their_marker_on() {
    for (body, name, expected, nodes) in [
        (
            "# R\n\n- - - A\n\n  1. B\n",
            "A",
            "# R\n\n- 1. B\n",
            vec!["R", "  1. B"],
        ),
        (
            "# R\n\n- - A\n  - B\n",
            "A",
            "# R\n\n- - B\n",
            vec!["R", "  B"],
        ),
        (
            "# R\n\n- - 1. A\n    2. B\n  - C\n",
            "1. A",
            "# R\n\n- - 1. B\n  - C\n",
            vec!["R", "  1. B", "  C"],
        ),
        ("# R\n\n- - A\n- B\n", "A", "# R\n\n- B\n", vec!["R", "  B"]),
        (
            "# R\n\n- P\n  - 1. A\n    2. B\n",
            "1. A",
            "# R\n\n- P\n  - 1. B\n",
            vec!["R", "  P", "    1. B"],
        ),
        (
            "# R\n\n- P\n  - 1. A\n- Q\n",
            "1. A",
            "# R\n\n- P\n- Q\n",
            vec!["R", "  P", "  Q"],
        ),
    ] {
        for source in both(body) {
            let after = delete(&source, &[name]);
            assert!(after.ends_with(expected), "{source:?} {after:?}");
            assert_tree(&after, &nodes);
        }
    }
}

#[test]
fn a_numbered_list_counts_the_outer_items_that_are_not_drawn() {
    for (body, name, expected) in [
        ("# R\n\n1. A\n2. - B\n3. C\n", "B", "# R\n\n1. A\n2. C\n"),
        (
            "# R\n\n1. 1. A\n2. 1. B\n3. 1. C\n",
            "1. B",
            "# R\n\n1. 1. A\n2. 1. C\n",
        ),
        (
            "# R\n\n1. 1. A\n   2. B\n2. C\n",
            "1. A",
            "# R\n\n1. 1. B\n2. C\n",
        ),
        (
            "# R\n\n1. - A\n1. - B\n1. C\n",
            "A",
            "# R\n\n1. - B\n1. C\n",
        ),
    ] {
        for source in both(body) {
            let after = match nodes_of(&source)
                .iter()
                .filter(|node| node.ref_text == name)
                .count()
            {
                1 => delete(&source, &[name]),
                count => panic!("{name:?} が {count} 個: {source:?}"),
            };
            assert!(after.ends_with(expected), "{source:?} {after:?}");
        }
    }
}

#[test]
fn what_is_left_of_an_outer_item_moves_up_to_its_marker() {
    // (原文, 消す項目, あとの原文, あとの木)
    let cases: [(&str, &[&str], &str, &[&str]); 13] = [
        (
            "- 1. A\n\n  続き\n",
            &["1. A"],
            "- 続き\n",
            &["R", "  続き"],
        ),
        (
            "- 1. A\n\n  続き\n  次の行\n",
            &["1. A"],
            "- 続き\n  次の行\n",
            &["R", "  続き"],
        ),
        (
            "- 1. A\n\n  説明\n\n  1. B\n",
            &["1. A"],
            "- 説明\n\n  1. B\n",
            &["R", "  説明", "    1. B"],
        ),
        (
            "- 1. A\n  2. B\n\n  続き\n",
            &["1. A", "2. B"],
            "- 続き\n",
            &["R", "  続き"],
        ),
        (
            "- 1. A\n  2. B\n\n  続き\n",
            &["1. A"],
            "- 1. B\n\n  続き\n",
            &["R", "  -", "    1. B"],
        ),
        (
            "- 1. A\n\n  > 注\n",
            &["1. A"],
            "-\n  > 注\n",
            &["R", "  ?注"],
        ),
        (
            "- 1. A\n\n  > 注\n\n  1. B\n",
            &["1. A"],
            "-\n  > 注\n\n  1. B\n",
            &["R", "  ?注", "    1. B"],
        ),
        (
            "- 1. A\n\n  | a |\n  | - |\n",
            &["1. A"],
            "-\n  | a |\n  | - |\n",
            &["R", "  ?a"],
        ),
        (
            "- 1. A\n\n  ```\n  code\n  ```\n",
            &["1. A"],
            "-\n  ```\n  code\n  ```\n",
            &["R", "  ?code"],
        ),
        (
            "- 1. A\n\n  ![図](a.png)\n",
            &["1. A"],
            "-\n  ![図](a.png)\n",
            &["R", "  -"],
        ),
        (
            "- - 1. A\n\n    内\n\n  外\n",
            &["1. A"],
            "- - 内\n\n  外\n",
            &["R", "  -", "    内"],
        ),
        (
            "-\n  1. A\n\n  続き\n",
            &["1. A"],
            "-\n  続き\n",
            &["R", "  続き"],
        ),
        (
            "* 1. A\n\n  続き\n",
            &["1. A"],
            "* 続き\n",
            &["R", "  続き"],
        ),
    ];
    for (body, names, expected, nodes) in cases {
        for source in both(&format!("# R\n\n{body}\n## B\n")) {
            let after = delete(&source, names);
            assert!(
                after.ends_with(&format!("# R\n\n{expected}\n## B\n")),
                "{source:?} {after:?}"
            );
            let mut nodes: Vec<&str> = nodes.to_vec();
            nodes.push("  B");
            // 画像だけの中身は、名前に画像の代わりの字を持たない
            assert_eq!(tree(&after), expected_tree(&source, &nodes), "{after:?}");
            // 動かすときも、元の所は消したときと同じ
            if let [name] = names {
                let moved = move_to(&source, name, "B");
                assert!(
                    moved.contains(&format!("# R\n\n{expected}\n## B\n")),
                    "{source:?} {moved:?}"
                );
            }
        }
    }
}

#[test]
fn text_that_moves_up_stays_text() {
    for source in both("# R\n\n- 1. A\n\n  [ ] 続き #tag\n") {
        let after = delete(&source, &["1. A"]);
        assert!(after.ends_with("# R\n\n- \\[ ] 続き \\#tag\n"), "{after:?}");
        assert_tree(&after, &["R", "  [ ] 続き #tag"]);
    }
}

#[test]
fn a_bare_marker_line_does_not_turn_the_paragraph_above_into_a_heading() {
    for (body, expected, nodes) in [
        (
            "# R\n\n前文\n- 1. A\n\n  > 注\n",
            "前文\n\n-\n  > 注\n",
            vec!["R", "  ?注"],
        ),
        (
            "# R\n\n前文\n- 1. A\n\n  続き\n",
            "前文\n- 続き\n",
            vec!["R", "  続き"],
        ),
        (
            "# R\n\n- P\n  - 1. A\n\n    > 注\n",
            "- P\n\n  -\n    > 注\n",
            vec!["R", "  P", "    ?注"],
        ),
        (
            "# R\n\n- P\n- 1. A\n\n  > 注\n",
            "- P\n-\n  > 注\n",
            vec!["R", "  P", "  ?注"],
        ),
        // 最後の子を消す
        ("# R\n\n前文\n- 1. A\n", "# R\n\n前文\n", vec!["R"]),
        (
            "# R\n\n前文\n-  1. A\n\n## B\n",
            "# R\n\n前文\n\n## B\n",
            vec!["R", "  B"],
        ),
    ] {
        for source in both(body) {
            let after = delete(&source, &["1. A"]);
            assert!(after.ends_with(expected), "{source:?} {after:?}");
            assert_eq!(tree(&after), expected_tree(&source, &nodes), "{after:?}");
        }
    }
}

#[test]
fn later_items_keep_their_parent_when_the_first_list_goes_away() {
    for between in [
        "段落",
        "> 注",
        "| a |\n  | - |",
        "```\n  code\n  ```",
        "<!-- 覚え書き -->",
    ] {
        for source in both(&format!("# R\n\n- 1. A\n\n  {between}\n\n  1. B\n\n## C\n")) {
            let before = tree(&source);
            let parent = |tree: &[String]| {
                let at = tree.iter().position(|line| line.ends_with("1. B"))?;
                let depth = tree[at].len() - tree[at].trim_start().len();
                tree[..at]
                    .iter()
                    .rev()
                    .find(|line| line.len() - line.trim_start().len() < depth)
                    .map(|line| line.trim_start().to_string())
            };
            for after in [delete(&source, &["1. A"]), move_to(&source, "1. A", "C")] {
                // B は同じ外側の項目の子のまま。外側の名前だけが、1 行目に来た中身のとおりに変わる
                let name = match between {
                    "段落" => "段落",
                    "> 注" => "?注",
                    "| a |\n  | - |" => "?a",
                    "```\n  code\n  ```" => "?code",
                    _ => "",
                };
                let expected = if name.is_empty() {
                    parent(&before)
                } else {
                    expected_tree(&source, &[name]).pop()
                };
                assert_eq!(parent(&tree(&after)), expected, "{source:?} {after:?}");
                // 間の中身は、書いた字がどれも残る
                for line in between.lines() {
                    assert!(after.contains(line.trim()), "{after:?}");
                }
            }
        }
    }
}

#[test]
fn an_outer_item_with_its_own_content_gets_a_line_of_its_own_for_a_name_or_a_mark() {
    for (body, renamed, tagged) in [
        (
            "- 1. A\n\n  続き\n",
            "- 外\n  1. A\n\n  続き\n",
            "- #t\n  1. A\n\n  続き\n",
        ),
        (
            "- 2. A\n\n  続き\n",
            "- 外\n\n  2. A\n\n  続き\n",
            "- #t\n  2. A\n\n  続き\n",
        ),
        (
            "* - A %g\n\n  続き\n",
            "* 外\n  - A %g\n\n  続き\n",
            "* #t\n  - A %g\n\n  続き\n",
        ),
        (
            "- - 1. A\n\n    内\n\n  外の中身\n",
            "- 外\n  - 1. A\n\n    内\n\n  外の中身\n",
            "- #t\n  - 1. A\n\n    内\n\n  外の中身\n",
        ),
    ] {
        for source in both(&format!("# R\n\n{body}")) {
            let before = tree(&source);
            let after = rename(&source, "", "外");
            assert!(after.ends_with(renamed), "{source:?} {after:?}");
            let mut expected = before.clone();
            expected[1] = "  外".to_string();
            assert_eq!(tree(&after), expected, "{after:?}");

            let after = tag(&source, "");
            assert!(after.ends_with(tagged), "{source:?} {after:?}");
            let mut expected = tree(&format!("{KEYED}{}", source.trim_start_matches(KEYED)));
            expected[1] += " #t";
            assert_eq!(tree(&after), expected, "{after:?}");

            let grouped = edited(
                &source,
                json!({ "kind": "groupNodes", "nodes": [at(&source, "")] }),
            );
            assert_eq!(
                grouped.matches("%group1").count(),
                1,
                "外側だけに印が付く: {grouped:?}"
            );
            assert!(tree(&grouped)[1].ends_with(" %group1"), "{grouped:?}");
        }
    }
    // 前の行が段落なら、印だけの行との間に空行をはさむ
    for source in both("# R\n\n前文\n- 1. A\n\n  続き\n") {
        let after = tag(&source, "");
        assert_tree(&after, &["R", "  - #t", "    1. A"]);
    }
}

#[test]
fn a_line_drawn_to_an_outer_item_marks_only_the_outer_item() {
    // (原文, 線を引いたあとの本文)
    for (body, written) in [
        ("- 1. A\n\n  続き\n- B\n", "- $n1\n  1. A\n\n  続き\n- B\n"),
        (
            "- - A\n\n    内\n\n  外の中身\n- B\n",
            "- $n1\n  - A\n\n    内\n\n  外の中身\n- B\n",
        ),
        (
            "前文\n- 1. A\n\n  続き\n- B\n",
            "前文\n\n- $n1\n  1. A\n\n  続き\n- B\n",
        ),
        // 上の行の字が印の形でも、段落の続きなら空行をはさむ
        (
            "- B\n  2.\n  - 1. A\n\n    続き\n",
            "- B\n  2.\n\n  - $n1\n    1. A\n\n    続き\n",
        ),
    ] {
        for source in both(&format!("# R\n\n{body}")) {
            // B は外側の項目の親のことがある (そのときは木の線がもうあるので、始点は R)
            let from = if body.starts_with("- B") { "R" } else { "B" };
            let after = edited(
                &source,
                json!({ "kind": "addRelation", "from": at(&source, from), "to": at(&source, "") }),
            );
            assert!(after.ends_with(written), "{source:?} {after:?}");
            assert!(after.contains(&format!("{from} --> $n1")), "{after:?}");
            assert_eq!(tree(&after).len(), tree(&source).len(), "{after:?}");
        }
    }
}

#[test]
fn a_name_on_the_second_line_is_joined_when_it_changes() {
    for (body, renamed, tasked, untasked) in [
        ("-\n  設計\n", "- 新\n", "- [ ] 設計\n", "- 設計\n"),
        (
            "-\n  設計\n  次の行\n",
            "- 新\n  次の行\n",
            "- [ ] 設計\n  次の行\n",
            "- 設計\n  次の行\n",
        ),
        (
            "1.\n   設計\n   - 子\n",
            "1. 新\n   - 子\n",
            "1. [ ] 設計\n   - 子\n",
            "1. 設計\n   - 子\n",
        ),
        (
            "- -\n    設計\n",
            "- - 新\n",
            "- - [ ] 設計\n",
            "- - 設計\n",
        ),
        (
            "-\n  設計 #tag\n",
            "- 新\n",
            "- [ ] 設計 \\#tag\n",
            "- 設計 \\#tag\n",
        ),
    ] {
        for source in both(&format!("# R\n\n{body}")) {
            let name = tree(&source)[1].trim_start().to_string();
            let after = rename(&source, &name, "新");
            assert!(
                after.ends_with(&format!("# R\n\n{renamed}")),
                "{source:?} {after:?}"
            );
            let on = toggle(&source, &name);
            assert!(
                on.ends_with(&format!("# R\n\n{tasked}")),
                "{source:?} {on:?}"
            );
            let off = toggle(&on, &name);
            assert!(
                off.ends_with(&format!("# R\n\n{untasked}")),
                "{source:?} {off:?}"
            );
            assert_eq!(tree(&off), tree(&source));
        }
    }
    // 印の行に書いた印は、行の終わりに残る
    let source = format!("{KEYED}# R\n\n- #tag\n  設計\n");
    assert!(rename(&source, "設計", "新").ends_with("\n- 新 #tag\n"));
    let on = toggle(&source, "設計");
    assert!(on.ends_with("\n- [ ] 設計 #tag\n"), "{on:?}");
    assert!(toggle(&on, "設計").ends_with("\n- 設計 #tag\n"));
}

#[test]
fn the_name_of_a_second_line_item_is_offered_for_editing() {
    for source in both("# R\n\n-\n  設計\n- [x]: /here\n  実装 [x]\n- 1. A\n\n  続き\n") {
        let label = |name: &str| {
            let node = nodes_of(&source)
                .into_iter()
                .find(|node| node.ref_text == name)
                .expect("ノードがある");
            let target = NodeTarget {
                id: f64::from(node.id),
                ref_text: node.ref_text,
            };
            inspect_node(&source, &target).expect("ノードがある").label
        };
        assert_eq!(label("設計"), "設計");
        assert_eq!(label("実装 x"), "実装 [x]");
        // 外側の名前は空で、中の項目の字は入らない
        assert_eq!(label(""), "");
        assert_eq!(label("1. A"), "A");
        // 初めの値のまま決めたら変えない
        let same = run(
            &source,
            json!({ "kind": "renameNode", "node": at(&source, "設計"), "label": "設計" }),
        );
        assert_eq!(same["status"], "unchanged", "{same}");
    }
}

#[test]
fn definitions_on_the_marker_line_stay_when_the_name_changes() {
    // (定義と名前の行, 名前を変えたあと, チェックを付けたあと)
    let cases = [
        (
            "- [x]: /here\n  設計\n",
            "- [x]: /here\n  新\n",
            "- [ ] 設計\n\n  [x]: /here\n",
        ),
        (
            "- [x]: <https://e.com/a>\n  設計\n",
            "- [x]: <https://e.com/a>\n  新\n",
            "- [ ] 設計\n\n  [x]: <https://e.com/a>\n",
        ),
        (
            "- [x]: /here\n  設計\n  - 子\n",
            "- [x]: /here\n  新\n  - 子\n",
            "- [ ] 設計\n\n  [x]: /here\n  - 子\n",
        ),
        (
            "- [x]: /here\n  設計\n  2. 子\n",
            "- [x]: /here\n  新\n  2. 子\n",
            "- [ ] 設計\n  2. 子\n\n  [x]: /here\n",
        ),
        (
            "- [x]: /here\n  設計\n\n  2. 子\n",
            "- [x]: /here\n  新\n\n  2. 子\n",
            "- [ ] 設計\n\n  [x]: /here\n\n  2. 子\n",
        ),
        (
            "- [x]: /here\n  設計\n\n  > 注\n  > 注2\n",
            "- [x]: /here\n  新\n\n  > 注\n  > 注2\n",
            "- [ ] 設計\n\n  [x]: /here\n\n  > 注\n  > 注2\n",
        ),
        (
            "- [x]:\n  /here\n  \"題\"\n  設計\n  次の行\n",
            "- [x]:\n  /here\n  \"題\"\n  新\n  次の行\n",
            "- [ ] 設計\n  次の行\n\n  [x]:\n  /here\n  \"題\"\n",
        ),
        (
            "1. [x]: /here\n   [y]: /there\n   設計\n",
            "1. [x]: /here\n   [y]: /there\n   新\n",
            "1. [ ] 設計\n\n   [x]: /here\n   [y]: /there\n",
        ),
        (
            "- - [x]: /here\n    設計\n",
            "- - [x]: /here\n    新\n",
            "- - [ ] 設計\n\n    [x]: /here\n",
        ),
    ];
    for (body, renamed, tasked) in cases {
        for source in both(&format!("# R\n\n{body}\n## [B][x]\n")) {
            let name = tree(&source)[1].trim_start().to_string();
            let after = rename(&source, &name, "新");
            assert!(
                after.contains(&format!("# R\n\n{renamed}")),
                "{source:?} {after:?}"
            );
            assert_eq!(links(&after), links(&source));

            let on = toggle(&source, &name);
            assert!(
                on.contains(&format!("# R\n\n{tasked}")),
                "{source:?} {on:?}"
            );
            assert_eq!(links(&on), links(&source));
            let off = toggle(&on, &name);
            assert_eq!(tree(&off), tree(&source), "{off:?}");
            assert_eq!(links(&off), links(&source));
        }
    }
    // 行の終わりに印のある定義
    let source = format!("{KEYED}# R\n\n- [x]: /here %g\n  設計\n\n## [B][x]\n");
    let on = toggle(&source, "設計");
    assert!(on.contains("\n- [ ] 設計 %g\n\n  [x]: /here\n"), "{on:?}");
    assert_eq!(links(&on), ["/here"]);
    let after = rename(&source, "設計", "新");
    assert!(after.contains("\n- [x]: /here %g\n  新\n"), "{after:?}");
}

#[test]
fn definitions_in_an_outer_item_survive_it() {
    // (包み, 消したあと)
    let cases = [
        ("- [x]: /here\n  - A\n", "[x]: /here\n"),
        ("10. [x]: /here\n    - A\n", "[x]: /here\n"),
        ("- - [x]: /here\n    - A\n", "[x]: /here\n"),
        (
            "- [x]:\n  /here\n  \"題\"\n  - A\n",
            "[x]:\n/here\n\"題\"\n",
        ),
        (
            "- [x]: /here\n  [y]: /there\n  - A\n",
            "[x]: /here\n[y]: /there\n",
        ),
        ("- P\n- [x]: /here\n  - A\n", "- P\n\n[x]: /here\n"),
        ("- P\n  - [x]: /here\n    - A\n", "- P\n\n  [x]: /here\n"),
        (
            "1. P\n2. [x]: /here\n   - A\n3. Q\n",
            "1. P\n\n[x]: /here\n\n2. Q\n",
        ),
        (
            "- - [x]: /here\n    - A\n  - Q\n",
            "- [x]: /here\n\n  - Q\n",
        ),
        ("-\n  [x]: /here\n  - A\n", "[x]: /here\n"),
    ];
    for (body, expected) in cases {
        for source in both(&format!("# R\n\n{body}\n## [B][x]\n")) {
            let after = delete(&source, &["A"]);
            assert!(
                after.ends_with(&format!("# R\n\n{expected}\n## [B][x]\n")),
                "{source:?} {after:?}"
            );
            assert_eq!(links(&after), links(&source));
            let before: Vec<String> = tree(&source)
                .into_iter()
                .filter(|line| line.trim_start() != "A")
                .collect();
            assert_eq!(
                tree(&after).len(),
                before.len(),
                "A のほかは残る: {after:?}"
            );
            let moved = move_to(&source, "A", "B");
            assert_eq!(links(&moved), links(&source), "{moved:?}");
        }
    }
    // 定義の行の終わりの印は、包みと一緒に消える
    for mark in ["%g", "#t", "$x", "<!-- markdag: fold -->"] {
        let source = format!("{KEYED}# R\n\n- [x]: /here {mark}\n  - A\n- P\n\n## [B][x]\n");
        if !tree(&source).contains(&"  A".to_string()) {
            continue;
        }
        for after in [delete(&source, &["A"]), move_to(&source, "A", "B")] {
            assert!(after.contains("\n[x]: /here\n"), "{after:?}");
            assert!(!after.contains(mark), "{after:?}");
            assert_eq!(links(&after), ["/here"]);
        }
    }
}

#[test]
fn an_outer_line_with_only_marks_goes_away_with_its_items() {
    let source = format!("{KEYED}# R\n\n- $x\n  - A\n  - B\n\n## C\n");
    assert_tree(&source, &["R", "  A", "  B", "  C"]);
    assert_eq!(
        delete(&source, &["A"]),
        format!("{KEYED}# R\n\n- $x\n  - B\n\n## C\n")
    );
    assert_eq!(
        delete(&source, &["A", "B"]),
        format!("{KEYED}# R\n\n## C\n")
    );
    let moved = move_to(&source, "A", "C");
    assert_tree(&moved, &["R", "  B", "  C", "    A"]);
    let moved = move_to(&moved, "B", "C");
    assert_tree(&moved, &["R", "  C", "    A", "    B"]);
    assert!(!moved.contains("$x"), "{moved:?}");
}

#[test]
fn a_child_of_an_empty_item_takes_its_place() {
    // (原文, 空の項目の名前, あとの木)
    for (body, name, nodes) in [
        ("# R\n\n-\n- P\n", "", vec!["R", "  新", "  P"]),
        // 番号だけの項目の名前は、キーのない文書では番号
        ("# R\n\n1.\n2. P\n", "?1.", vec!["R", "  新", "  2. P"]),
        ("# R\n\n- P\n-\n", "", vec!["R", "  P", "  新"]),
    ] {
        for source in both(body) {
            let name = expected_tree(&source, &[name]).join("");
            let parent = at(&source, name.trim_start_matches('-'));
            let op = json!({ "kind": "addChild", "parent": parent, "label": "新" });
            let (after, result) = written(&source, &op);
            assert_tree(&after, &nodes);
            assert_eq!(selected(&result), ["新"]);
        }
    }
    let source = format!("{KEYED}# R\n\n- $x\n- P\n");
    let op = json!({ "kind": "addChild", "parent": at(&source, ""), "label": "新" });
    let (after, result) = written(&source, &op);
    assert_tree(&after, &["R", "  新", "  P"]);
    assert_eq!(selected(&result), ["新"]);
    let (after, result) = written(
        &source,
        &json!({ "kind": "moveNode", "node": at(&source, "P"), "parent": at(&source, "") }),
    );
    assert_tree(&after, &["R", "  P"]);
    assert_eq!(selected(&result), ["P"]);
}

#[test]
fn the_only_sibling_can_move_under_an_empty_item() {
    for (body, nodes) in [
        ("# R\n\n-\n- C\n", vec!["R", "  C"]),
        ("# R\n\n-\n- C\n  - D\n", vec!["R", "  C", "    D"]),
        ("# R\n\n- C\n-\n", vec!["R", "  C"]),
        (
            "# R\n\n## A\n\n-\n- C\n\n## B\n",
            vec!["R", "  A", "    C", "  B"],
        ),
    ] {
        for source in both(body) {
            let op =
                json!({ "kind": "moveNode", "node": at(&source, "C"), "parent": at(&source, "") });
            let (after, result) = written(&source, &op);
            assert_tree(&after, &nodes);
            assert_eq!(selected(&result), ["C"], "{after:?}");
        }
    }
}

#[test]
fn a_paragraph_after_the_children_stays_with_its_item() {
    for source in both("# R\n\n- 親\n  - 1. 子\n    2. 弟\n\n  追記\n\n## B\n") {
        let kept = |after: &str| {
            let parent = nodes_of(after)
                .into_iter()
                .find(|node| node.ref_text == "親")
                .unwrap_or_else(|| panic!("親がある: {after:?}"));
            assert!(parent.html.contains("追記"), "{after:?} {}", parent.html);
        };
        let after = delete(&source, &["1. 子"]);
        kept(&after);
        assert_tree(&after, &["R", "  親", "    1. 弟", "  B"]);
        let after = delete(&source, &["1. 子", "2. 弟"]);
        kept(&after);
        assert_tree(&after, &["R", "  親", "  B"]);
        let after = move_to(&source, "1. 子", "B");
        kept(&after);
        assert_tree(&after, &["R", "  親", "    1. 弟", "  B", "    子"]);
        let after = add(&source, "addSibling", "2. 弟");
        kept(&after);
        assert_tree(
            &after,
            &["R", "  親", "    1. 子", "    2. 弟", "    3. 新", "  B"],
        );
        // 親を消す・動かすと、子と段落も一緒に動く
        let after = delete(&source, &["親"]);
        assert!(!after.contains("追記"), "{after:?}");
        assert_tree(&after, &["R", "  B"]);
        let after = move_to(&source.replace("## B", "- 先"), "親", "先");
        kept(&after);
        assert_tree(
            &after,
            &["R", "  先", "    親", "      1. 子", "      2. 弟"],
        );
    }
}

#[test]
fn bare_markers_never_line_up_into_a_thematic_break() {
    for (body, after_delete) in [
        ("- * * A\n\n    *\n      B\n", "- * *\n      B\n"),
        (
            "- * * * A\n\n      *\n        B\n",
            "- * *\n      *\n        B\n",
        ),
        ("- - - A\n\n    -\n      B\n", "- -\n    -\n      B\n"),
        (
            "- - - - A\n\n      -\n        B\n",
            "- -\n    - -\n        B\n",
        ),
    ] {
        for source in both(&format!("# R\n\n{body}\n## C\n")) {
            let after = delete(&source, &["A"]);
            assert!(
                after.ends_with(&format!("# R\n\n{after_delete}\n## C\n")),
                "{after:?}"
            );
            assert_tree(&after, &["R", "  B", "  C"]);
        }
    }
    // 外側の 3 つ目が自分の中身を持つ
    for source in both("# R\n\n- - - 1. A\n\n      続き\n") {
        let after = tag(&source, "");
        assert!(
            after.ends_with("# R\n\n- -\n    - #t\n      1. A\n\n      続き\n"),
            "{after:?}"
        );
        assert_tree(&after, &["R", "  - #t", "    1. A"]);
    }
    // 動かすと、リストの印が前の項目とそろって同じ記号が 3 つ並ぶ
    for source in both("# R\n\n- P\n  - Q\n\n* - -\n      A\n\n    続き\n\n  外\n") {
        let outer = nodes_of(&source)[3].clone();
        let node = json!({ "id": outer.id, "refText": outer.ref_text });
        let op = json!({ "kind": "moveNode", "node": node, "parent": at(&source, "P") });
        let after = edited(&source, op);
        assert!(
            after.ends_with("# R\n\n- P\n  - Q\n  -\n    - -\n        A\n\n      続き\n\n    外\n"),
            "{after:?}"
        );
    }
}

#[test]
fn an_item_ends_where_its_last_block_ends() {
    // ヘッダーだけの表で終わる入れ子の項目。表の区切りの行も項目の行
    for (block, end) in [
        ("| 列 |\n    | - |", 8),
        ("| 列 |\n    | - |\n    | 1 |", 9),
        ("```\n    code\n    ```", 9),
    ] {
        for source in both(&format!("# R\n\n- 親\n  - 子\n\n    {block}\n\n## B\n")) {
            let nodes = nodes_of(&source);
            let start = nodes[0].lines.as_ref().map_or(0, |lines| lines.start);
            let lines = nodes[2]
                .lines
                .as_ref()
                .map(|lines| (lines.start - start, lines.end - start));
            assert!(
                lines.is_some_and(|(from, to)| from == 3 && to + 1 >= end),
                "{source:?} {lines:?}"
            );
            let after = delete(&source, &["子"]);
            assert!(after.ends_with("# R\n\n- 親\n\n## B\n"), "{after:?}");
            let after = add(&source, "addSibling", "子");
            assert_tree(&after, &["R", "  親", "    子", "    新", "  B"]);
            assert!(after.contains(block), "{after:?}");
        }
    }
}

#[test]
fn a_name_that_looks_like_a_mark_stays_a_name_when_the_key_is_added() {
    for body in [
        "# R\n\n- $x\n- A\n",
        "# R\n\n- $x\n  - 子\n",
        "# R\n\n- $x\n",
        "# R\n\n- #a %b\n  - 子\n",
        "# R\n\n- 1. $x\n",
        "# R\n\n## $x\n",
    ] {
        let before = tree(body);
        let name = before[1].trim_start();
        for op in [
            json!({ "kind": "setTag", "names": [name], "key": "t" }),
            json!({ "kind": "groupNodes", "names": [name] }),
            json!({ "kind": "setDetails", "name": name, "text": "詳細" }),
        ] {
            let (after, _) = written(body, &with_targets(body, &op));
            let nodes = nodes_of(&after);
            let names: Vec<&str> = nodes.iter().map(|node| node.ref_text.as_str()).collect();
            let expected: Vec<&str> = before.iter().map(|line| line.trim_start()).collect();
            assert_eq!(names, expected, "{after:?}");
            let marked = &nodes[1];
            assert!(marked.ref_id.is_none(), "{after:?}");
            match op["kind"].as_str() {
                Some("setTag") => assert_eq!(marked.tags.len(), 1, "{after:?}"),
                Some("groupNodes") => assert_eq!(marked.groups.len(), 1, "{after:?}"),
                _ => assert!(marked.details.is_some(), "{after:?}"),
            }
        }
    }
}

#[test]
fn a_heading_with_only_marks_stays_when_its_neighbours_go() {
    let source = format!("{KEYED}# R\n\n## %g\n\n- A\n\n## B\n");
    assert_tree(&delete(&source, &["A"]), &["R", "  - %g", "  B"]);
    assert_tree(&delete(&source, &["B"]), &["R", "  - %g", "    A"]);
    assert_tree(&delete(&source, &["A", "B"]), &["R", "  - %g"]);
}

#[test]
fn one_operation_on_a_shared_line_only_changes_what_it_names() {
    for source in both("# R\n\n- 1. 設計\n  2. 実装\n") {
        for (after, nodes) in [
            (tag(&source, "1. 設計"), ["R", "  1. 設計 #t", "  2. 実装"]),
            (
                edited(
                    &source,
                    json!({ "kind": "setDetails", "node": at(&source, "1. 設計"), "text": "詳細" }),
                ),
                ["R", "  1. 設計", "  2. 実装"],
            ),
        ] {
            assert_tree(&after, &nodes);
        }
    }
}

const TABLE: &str = "| x | y |\n| - | - |\n| 1 | 2 |\n";
const IMAGE: &str = "![i](i.png)\n";

#[test]
fn a_child_is_added_after_everything_the_parent_has() {
    // (親と今ある子, 足したあとに増える行, 図での親)
    let cases = [
        // 表・コード・画像のあとは、ほかの子に項目があれば同じ種類の印の新しいリスト。番号は 1 から
        (format!("# R\n\n- a\n\n{TABLE}"), "\n- 新\n", "R"),
        (format!("# R\n\n* a\n\n{IMAGE}"), "\n* 新\n", "R"),
        (format!("# R\n\n3. a\n4. b\n\n{TABLE}"), "\n1. 新\n", "R"),
        ("# R\n\n- a\n\n```js\nc\n```\n".to_string(), "\n- 新\n", "R"),
        // 前の項目の前に並ぶ外側の印の幅は、字下げに入れない
        (format!("# R\n\n- - - a\n\n{IMAGE}"), "\n- 新\n", "R"),
        // ほかの子に項目がなければ、子のないときの形
        (format!("# R\n\n{TABLE}"), "\n## 新\n", "R"),
        (format!("# R\n\n###### S\n\n{TABLE}"), "\n- 新\n", "S"),
        // 小見出しのあと
        (
            format!("# R\n\n- a\n\n{TABLE}\n## S\n\n- b\n"),
            "\n## 新\n",
            "R",
        ),
        // 続きのない所に書いた段落は、足した見出しの下に入らない
        (format!("# R\n\n{TABLE}\n段落\n"), "\n## 新\n", "R"),
    ];
    for (body, added, parent) in cases {
        for source in both(&body) {
            let after = add(&source, "addChild", parent);
            assert_eq!(after, format!("{source}{added}"));
            let mut expected = tree(&source);
            let depth = expected
                .iter()
                .find(|line| line.trim_start() == parent)
                .map_or(0, |line| line.len() - line.trim_start().len());
            let name = added.trim().trim_start_matches(['#', '-', '*', ' ']);
            expected.push(format!("{}{name}", " ".repeat(depth + 2)));
            assert_eq!(tree(&after), expected, "{after:?}");
        }
    }
}

#[test]
fn a_child_of_a_document_without_headings_is_added_at_the_end() {
    for (body, added, expected) in [
        (
            format!("- a\n\n{TABLE}"),
            "\n- 新\n",
            &["-", "  a", "  -", "  新"][..],
        ),
        (
            format!("{TABLE}\n{IMAGE}"),
            "\n- 新\n",
            &["-", "  -", "  -", "  新"][..],
        ),
    ] {
        for source in both(&body) {
            let after = add(&source, "addChild", "");
            assert_eq!(after, format!("{source}{added}"));
            assert_tree(&after, expected);
        }
    }
}

#[test]
fn a_child_can_be_added_wherever_the_parent_can_have_one() {
    for source in both(&format!("# R\n\n- a\n\n{TABLE}\n## S\n\n{IMAGE}")) {
        for node in nodes_of(&source) {
            let target = NodeTarget {
                id: f64::from(node.id),
                ref_text: node.ref_text.clone(),
            };
            let facts = inspect_node(&source, &target).expect("ノードがある");
            assert_eq!(
                facts.can_add_child,
                !node.ref_text.is_empty(),
                "{source:?} {node:?}"
            );
        }
    }
}

#[test]
fn an_item_with_more_than_a_name_stays_an_item_under_a_heading() {
    // (動かす項目 P のブロック, 図での P と配下)
    for (moved, drawn) in [
        ("- P\n\n  続き\n", &["P"][..]),
        ("- P\n  続きの行\n", &["P"][..]),
        ("- P\n  - c\n\n  続き\n", &["P", "  c"][..]),
        ("- P\n\n  | x | y |\n  | - | - |\n  | 1 | 2 |\n", &["P"][..]),
        ("- P\n\n  ```js\n  c\n  ```\n  - c\n", &["P", "  c"][..]),
    ] {
        // (移す先の S, 動かしたあとの S)。小見出しがあれば最初の小見出しの前、なければ最後
        for (before, after) in [
            (
                "## S\n\n### B\n".to_string(),
                format!("## S\n\n{moved}\n### B\n"),
            ),
            ("## S\n".to_string(), format!("## S\n{moved}")),
            (
                format!("## S\n\n{TABLE}"),
                format!("## S\n\n{TABLE}\n{moved}"),
            ),
            (
                format!("## S\n\n{TABLE}\n### B\n\n- b\n"),
                format!("## S\n\n{TABLE}\n{moved}\n### B\n\n- b\n"),
            ),
            (
                "## S\n\n- s\n\n### B\n".to_string(),
                format!("## S\n\n- s\n{moved}\n### B\n"),
            ),
        ] {
            for source in both(&format!("# R\n\n{moved}\n{before}")) {
                let (written, result) = written(
                    &source,
                    &json!({ "kind": "moveNode", "node": at(&source, "P"), "parent": at(&source, "S") }),
                );
                assert!(
                    written.ends_with(&format!("# R\n\n{after}")),
                    "{source:?} {written:?}"
                );
                assert_eq!(selected(&result), ["P"]);
                let lines = tree(&written);
                let at = lines
                    .iter()
                    .position(|line| line == "    P")
                    .unwrap_or_else(|| panic!("P が S の子: {written:?} {lines:?}"));
                let drawn: Vec<String> = drawn.iter().map(|line| format!("    {line}")).collect();
                assert_eq!(lines[at..at + drawn.len()], drawn, "{written:?}");
                assert_eq!(lines.len(), tree(&source).len(), "{written:?}");
            }
        }
    }
}

#[test]
fn details_of_an_item_that_becomes_a_heading_gather_under_it() {
    let source = format!(
        "{KEYED}# R\n\n- P\n  - c\n\n  > 詳細\n  > 続き\n\n  - d\n\n  > 別\n\n## S\n\n### B\n"
    );
    let after = move_to(&source, "P", "S");
    assert!(
        after.ends_with("### B\n\n### P\n\n> 詳細\n> 続き\n\n> 別\n\n- c\n\n- d\n"),
        "{after:?}"
    );
    assert_tree(
        &after,
        &["R", "  S", "    B", "    P", "      c", "      d"],
    );
    let details = |source: &str| {
        nodes_of(source)
            .into_iter()
            .find(|node| node.ref_text == "P")
            .map(|node| {
                node.details
                    .iter()
                    .map(|html| {
                        html.split(" data-lines=\"")
                            .map(|part| part.split_once('"').map_or(part, |(_, rest)| rest))
                            .collect::<String>()
                    })
                    .collect::<Vec<_>>()
            })
    };
    assert_eq!(details(&after), details(&source));

    // キーのない文書の見出しは詳細を持てないので、引用を持つ項目は項目のまま
    let source = "# R\n\n- P\n  - c\n\n  > 引用\n\n## S\n\n### B\n";
    let after = move_to(source, "P", "S");
    assert_eq!(after, "# R\n\n## S\n\n- P\n  - c\n\n  > 引用\n\n### B\n");
}

#[test]
fn a_name_on_the_second_line_moves_as_a_heading() {
    for source in both("# R\n\n-\n  P\n  - c\n\n## S\n\n### B\n") {
        let after = move_to(&source, "P", "S");
        assert!(after.ends_with("### B\n\n### P\n- c\n"), "{after:?}");
        assert_tree(&after, &["R", "  S", "    B", "    P", "      c"]);
    }
}

#[test]
fn a_block_moves_in_front_of_the_subheadings() {
    for block in [TABLE, IMAGE, "```js\nc\n```\n"] {
        for source in both(&format!("# R\n\n{block}\n## S\n\n- s\n\n### B\n\n- b\n")) {
            let after = move_to(&source, "", "S");
            assert!(
                after.ends_with(&format!("# R\n\n## S\n\n- s\n\n{block}\n### B\n\n- b\n")),
                "{after:?}"
            );
            assert_tree(&after, &["R", "  S", "    s", "    -", "    B", "      b"]);
        }
    }
}

#[test]
fn a_heading_that_has_a_table_stays_a_heading_under_a_heading() {
    for source in both(&format!(
        "# R\n\n## A\n\n- P\n  - p\n\n## B\n\n{TABLE}\n### C\n\n- c\n"
    )) {
        let after = move_to(&source, "B", "A");
        assert!(
            after.ends_with(&format!("- P\n  - p\n\n### B\n\n{TABLE}\n#### C\n\n- c\n")),
            "{after:?}"
        );
        assert_tree(
            &after,
            &[
                "R",
                "  A",
                "    P",
                "      p",
                "    B",
                "      -",
                "      C",
                "        c",
            ],
        );
        // 移す先が項目なら、表はその項目の中身になる
        let after = move_to(&source, "B", "P");
        assert_tree(
            &after,
            &[
                "R",
                "  A",
                "    P",
                "      p",
                "      B",
                "        C",
                "          c",
            ],
        );
        assert!(after.contains("| 1 | 2 |"), "{after:?}");
    }
}

#[test]
fn an_empty_heading_ends_the_section_above_it() {
    let body = "# R\n\n## A\n\n- a\n\n##\n\n### X\n\n- x\n\n## Z\n";
    for source in both(body) {
        assert_tree(&source, &["R", "  A", "    a", "  X", "    x", "  Z"]);
        let after = add(&source, "addSibling", "A");
        assert!(after.contains("- a\n\n## 新\n\n##\n\n### X\n"), "{after:?}");
        assert_tree(
            &after,
            &["R", "  A", "    a", "  新", "  X", "    x", "  Z"],
        );

        let after = add(&source, "addChild", "A");
        assert_tree(
            &after,
            &["R", "  A", "    a", "    新", "  X", "    x", "  Z"],
        );

        let after = delete(&source, &["A"]);
        assert!(
            after.ends_with("# R\n\n##\n\n### X\n\n- x\n\n## Z\n"),
            "{after:?}"
        );

        let after = move_to(&source, "A", "Z");
        assert_tree(&after, &["R", "  X", "    x", "  Z", "    A", "      a"]);

        // 残りのない空の見出しは、行も消える
        let after = delete(&source, &["X"]);
        assert!(after.ends_with("- a\n\n## Z\n"), "{after:?}");
        let after = move_to(&source, "X", "A");
        assert_tree(&after, &["R", "  A", "    a", "    X", "      x", "  Z"]);
        assert!(!after.contains("\n##\n"), "{after:?}");
    }
    // 動かす見出しの中の空の見出しも、段をそろえて動く
    for source in both("# R\n\n## A\n\n###\n\n#### X\n\n- x\n\n## Z\n\n- z\n") {
        assert_tree(&source, &["R", "  A", "    X", "      x", "  Z", "    z"]);
        let after = move_to(&source, "A", "Z");
        assert_tree(
            &after,
            &["R", "  Z", "    z", "    A", "      X", "        x"],
        );
    }
}

#[test]
fn a_hidden_empty_child_shows_up_when_it_gets_a_sibling() {
    // (本文, 子を足す親, 足したあとの本文)
    for (body, parent, after) in [
        ("# R\n\n- A\n\n  -\n", "A", "# R\n\n- A\n\n  -\n  - 新\n"),
        ("# R\n\n- A\n  - -\n", "A", "# R\n\n- A\n  - -\n    - 新\n"),
        (
            "# R\n\n## A\n\n###\n",
            "A",
            "# R\n\n## A\n\n###\n\n### 新\n",
        ),
    ] {
        for source in both(body) {
            assert_tree(&source, &["R", "  A"]);
            let written = add(&source, "addChild", parent);
            assert!(written.ends_with(after), "{written:?}");
            assert_tree(&written, &["R", "  A", "    -", "    新"]);
        }
    }
}

#[test]
fn a_hidden_empty_child_stays_when_something_else_goes() {
    for source in both("- - -\n\n# R\n\n- A\n  - -\n- B\n\n  -\n- C\n") {
        let after = delete(&source, &["C"]);
        assert!(
            after.ends_with("# R\n\n- A\n  - -\n- B\n\n  -\n"),
            "{after:?}"
        );
        let after = delete(&source, &["A"]);
        assert!(after.ends_with("# R\n\n- B\n\n  -\n- C\n"), "{after:?}");
        let after = move_to(&source, "C", "A");
        assert_tree(&after, &["R", "  A", "    -", "    C", "  B"]);
    }
    // 最初の見出しより前に書いたものも残る
    for source in both("- - A\n- - B\n\n# R\n\n- C\n- D\n") {
        let after = delete(&source, &["C"]);
        assert!(after.ends_with("- - A\n- - B\n\n# R\n\n- D\n"), "{after:?}");
    }
}

const MARKED: &str = "## %g\n\n";

#[test]
fn a_heading_with_only_marks_moves_with_what_it_holds() {
    let warnings = |source: &str| {
        body_diagnostics(source)
            .iter()
            .filter(|found| found.code == "mark-not-applied")
            .count()
    };
    // (見出しの中身, 見出しへ動かしたときの、見出しの下の木)
    for (held, below) in [
        ("- A\n- B\n", &["A", "B"][..]),
        ("### A\n\n### B\n", &["A", "B"][..]),
        ("", &[][..]),
    ] {
        // 見出しへは、最後の子が項目でも見出しのまま動き、印が効く
        let source = format!("{KEYED}# R\n\n{MARKED}{held}\n## S\n\n- s\n");
        let (after, result) = written(
            &source,
            &json!({ "kind": "moveNode", "node": at(&source, ""), "parent": at(&source, "S") }),
        );
        let mut expected = vec![
            "R".to_string(),
            "  S".into(),
            "    s".into(),
            "    - %g".into(),
        ];
        expected.extend(below.iter().map(|name| format!("      {name}")));
        assert_eq!(tree(&after), expected, "{after:?}");
        assert_eq!(selected(&result), [""]);
        assert_eq!(warnings(&after), 0);

        // 項目へは、図から消えて中の子が動かした先の子になる
        for (target, items) in [("s", "- s\n"), ("s", "- s\n  - c\n")] {
            let source = format!("{KEYED}# R\n\n{MARKED}{held}\n## S\n\n{items}");
            let after = move_to(&source, "", target);
            let mut expected = vec!["R".to_string(), "  S".into(), "    s".into()];
            if items.contains('c') {
                expected.push("      c".into());
            }
            if below.is_empty() && items.contains('c') {
                expected.push("      - %g".into());
            }
            expected.extend(below.iter().map(|name| format!("      {name}")));
            assert_eq!(tree(&after), expected, "{after:?}");
            let shown = below.is_empty() && items.contains('c');
            assert_eq!(warnings(&after), usize::from(!shown), "{after:?}");
            assert!(after.contains("- %g"), "{after:?}");
        }

        // 6 段の見出しの下では項目になる
        for (items, more) in [("", 0), ("\n- s\n", 1)] {
            let source = format!("{KEYED}# R\n\n## T\n\n###### S\n{items}\n{MARKED}{held}");
            let after = move_to(&source, "", "S");
            assert!(after.contains("\n- %g\n"), "{after:?}");
            let shown = below.is_empty() && more > 0;
            assert_eq!(warnings(&after), usize::from(!shown), "{after:?}");
            let mut expected = vec!["R".to_string(), "  T".into(), "    S".into()];
            expected.extend((0..more).map(|_| "      s".to_string()));
            if shown {
                expected.push("      - %g".into());
            }
            expected.extend(below.iter().map(|name| format!("      {name}")));
            assert_eq!(tree(&after), expected, "{after:?}");
        }
    }
}

#[test]
fn a_heading_with_only_marks_inside_the_moved_part_keeps_its_place() {
    let body = "# R\n\n## P\n\n### %g\n\n- A\n- B\n\n## S\n\n- s\n  - t\n";
    let source = format!("{KEYED}{body}");
    let after = move_to(&source, "P", "S");
    assert_tree(
        &after,
        &[
            "R",
            "  S",
            "    s",
            "      t",
            "    P",
            "      - %g",
            "        A",
            "        B",
        ],
    );
    let after = move_to(&source, "P", "s");
    assert_tree(
        &after,
        &[
            "R",
            "  S",
            "    s",
            "      t",
            "      P",
            "        A",
            "        B",
        ],
    );

    // 中身のある印だけの見出しは、項目としても残る
    let source = format!("{KEYED}# R\n\n{MARKED}{IMAGE}\n{IMAGE}\n## S\n\n- s\n");
    let (after, result) = written(
        &source,
        &json!({ "kind": "moveNode", "node": at(&source, ""), "parent": at(&source, "s") }),
    );
    assert_tree(&after, &["R", "  S", "    s", "      - %g"]);
    assert_eq!(result["select"]["nodes"][0]["id"], 4, "{after:?}");
}

#[test]
fn removing_the_table_between_two_lists_joins_them() {
    for source in both(&format!("# R\n\n1. a\n2. b\n\n{TABLE}\n1. c\n\n## S\n")) {
        let after = delete(&source, &[""]);
        assert_tree(&after, &["R", "  1. a", "  2. b", "  3. c", "  S"]);
    }
    let source = format!(
        "---\nmarkdag:\n    relations:\n        depends:\n            - S --> 1. c\n---\n# R\n\n1. a\n2. b\n\n{TABLE}\n1. c\n\n## S\n"
    );
    let after = delete(&source, &[""]);
    assert!(after.contains("- S --> 3. c\n"), "{after:?}");
}

#[test]
fn a_move_out_of_the_first_list_leaves_the_numbers_of_the_others_to_their_own_list() {
    for source in both("# R\n\n## X\n\n1. a\n\n## Y\n\n1. b\n2. c\n\n## Z\n\n1. d\n2. e\n") {
        let after = move_to(&source, "1. a", "Y");
        assert!(
            after.ends_with("## X\n\n## Y\n\n1. b\n2. c\n3. a\n\n## Z\n\n1. d\n2. e\n"),
            "{after:?}"
        );
        let after = move_to(&source, "1. b", "Z");
        assert!(
            after.ends_with("1. a\n\n## Y\n\n1. c\n\n## Z\n\n1. d\n2. e\n3. b\n"),
            "{after:?}"
        );
    }
    for source in both("# R\n\n1. 1. A\n2. 1. B\n3. 1. C\n") {
        assert!(delete(&source, &["1. B"]).ends_with("# R\n\n1. 1. A\n2. 1. C\n"));
    }
    for source in both("# R\n\n1. 1. A\n   2. B\n2. 1. C\n") {
        assert!(delete(&source, &["1. A"]).ends_with("# R\n\n1. 1. B\n2. 1. C\n"));
    }
}

#[test]
fn the_root_follows_the_number_of_top_level_nodes() {
    for title in ["", "title: 題\n"] {
        let head = format!("---\n{title}markdag: {{}}\n---\n");
        let root = if title.is_empty() { "-" } else { "題" };
        // 2 つが 1 つに減る
        let source = format!("{head}- A\n- B\n");
        assert_tree(&source, &[root, "  A", "  B"]);
        let (after, result) = written(
            &source,
            &json!({ "kind": "deleteNodes", "nodes": [at(&source, "B")] }),
        );
        assert_eq!(after, format!("{head}- A\n"));
        assert_tree(&after, &["A"]);
        assert_eq!(selected(&result), ["A"]);
        let after = move_to(&source, "B", "A");
        assert_tree(&after, &["A", "  B"]);
        // 表とコードをまとめて消す
        let source = format!("{head}- A\n\n{TABLE}\n```js\nc\n```\n");
        let blocks: Vec<Value> = nodes_of(&source)
            .iter()
            .skip(2)
            .map(|node| json!({ "id": node.id, "refText": node.ref_text }))
            .collect();
        let (after, result) = written(&source, &json!({ "kind": "deleteNodes", "nodes": blocks }));
        assert_tree(&after, &["A"]);
        assert_eq!(selected(&result), ["A"]);
    }
    // 印だけの項目は、ルートになるときは残る
    let source = format!("{KEYED}- $x\n- A\n");
    assert_tree(&delete(&source, &["A"]), &["- $x"]);
}

#[test]
fn what_was_written_before_the_headings_shows_up_when_they_all_go() {
    for (title, root) in [("", "-"), ("title: 題\n", "題")] {
        let head = format!("---\n{title}markdag: {{}}\n---\n");
        let source = format!("{head}- A\n\n# B\n\n- b\n\n# C\n");
        assert_tree(&source, &[root, "  B", "    b", "  C"]);
        let (after, result) = written(
            &source,
            &json!({ "kind": "deleteNodes", "nodes": [at(&source, "B"), at(&source, "C")] }),
        );
        assert_eq!(after, format!("{head}- A\n"));
        assert_tree(&after, &["A"]);
        assert_eq!(selected(&result), ["A"]);

        let source = format!("{head}- A1\n  - a\n- A2\n\n{TABLE}\n# B\n\n# C\n");
        let after = delete(&source, &["B", "C"]);
        assert_tree(&after, &[root, "  A1", "    a", "  A2", "  -"]);
        // 見出しが 1 つでも残れば出ない
        let after = delete(&source, &["C"]);
        assert_tree(&after, &["B"]);
    }
}

#[test]
fn every_item_can_go_at_once() {
    for source in both("- A\n  - a\n- B\n") {
        let after = delete(&source, &["A", "B"]);
        assert_tree(&after, &["-"]);
    }
    for source in both(&format!("# R\n\n- A\n\n{TABLE}\n1. B\n\n## S\n")) {
        let after = delete(&source, &["A", "", "1. B", "S"]);
        assert_tree(&after, &["R"]);
    }
}

// 間のものを消すか動かして、図に出ていなかった引用が見出しのすぐ下に来ると、その見出しの詳細に読まれる。
// 名前のない見出しは、中身ができるので図に出る
#[test]
fn a_quote_that_comes_right_below_a_heading_becomes_its_details() {
    for (heading, name, held, below) in [
        ("## A", "A", "", vec![]),
        ("##", "", "\n### B\n", vec!["B"]),
        ("##", "", "\n- b\n- c\n", vec!["b", "c"]),
    ] {
        let source = format!("{KEYED}# R\n\n- r\n\n{heading}\n\n- a\n\n> 注\n{held}");
        for after in [delete(&source, &["a"]), move_to(&source, "a", "r")] {
            let nodes = nodes_of(&after);
            let found = nodes.iter().find(|node| node.details.is_some());
            let found = found.unwrap_or_else(|| panic!("詳細がある: {after:?}"));
            assert_eq!((found.ref_text.as_str(), found.parent), (name, Some(1)));
            let children: Vec<&str> = nodes
                .iter()
                .filter(|node| node.parent == Some(found.id))
                .map(|node| node.ref_text.as_str())
                .collect();
            assert_eq!(children, below, "{after:?}");
        }
    }
}

// 中のリストと、前の番号付きの項目を一緒に消すと、外側の項目は名前と番号の両方が変わる
#[test]
fn an_outer_item_can_change_its_name_and_its_number_at_once() {
    for source in both("# R\n\n9. a\n\n10. - 1. b\n\n    c\n") {
        let nodes = nodes_of(&source);
        let targets: Vec<Value> = [1, 3]
            .iter()
            .filter_map(|&index: &usize| nodes.get(index))
            .map(|node| json!({ "id": node.id, "refText": node.ref_text }))
            .collect();
        let after = edited(&source, json!({ "kind": "deleteNodes", "nodes": targets }));
        assert_tree(&after, &["R", "  9. c"]);
    }
}

fn details_at(source: &str, index: usize) -> (Value, Option<String>) {
    let nodes = nodes_of(source);
    let node = nodes
        .get(index)
        .unwrap_or_else(|| panic!("{index} 番目のノードがある: {source:?}"));
    let target = NodeTarget {
        id: f64::from(node.id),
        ref_text: node.ref_text.clone(),
    };
    let facts = inspect_node(source, &target).expect("ノードがある");
    let shown = node.details.as_deref().map(|html| {
        html.split('<')
            .map(|part| part.split_once('>').map_or(part, |(_, text)| text))
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    });
    (json!(facts.details), shown)
}

// index 番目のノードの詳細を text にする
#[track_caller]
fn set_details_at(source: &str, index: usize, text: &str) -> (String, Value) {
    let nodes = nodes_of(source);
    let node = &nodes[index];
    written(
        source,
        &json!({
            "kind": "setDetails",
            "node": { "id": node.id, "refText": node.ref_text },
            "text": text,
        }),
    )
}

#[test]
fn details_are_edited_wherever_the_quote_is() {
    // (項目 A の書き方, 今の詳細, 新しい詳細を書いたあと, 詳細を外したあと)
    for (body, details, replaced, removed) in [
        (
            "- A\n  > q\n  - b\n",
            "q",
            "- A\n  > 新\n  - b\n",
            "- A\n  - b\n",
        ),
        (
            "- A\n  - b\n\n  > q\n",
            "q",
            "- A\n  - b\n\n  > 新\n",
            "- A\n  - b\n",
        ),
        (
            "- A\n\n  > p\n\n  - b\n\n  > q\n",
            "p\nq",
            "- A\n\n  > 新\n\n  - b\n",
            "- A\n\n  - b\n",
        ),
        (
            "- A\n\n  > p\n\n  > q\n\n  - b\n",
            "p\nq",
            "- A\n\n  > 新\n\n  - b\n",
            "- A\n\n  - b\n",
        ),
        (
            "- A\n  - b\n\n  > q1\n\n  続き\n\n  > q2\n",
            "q1\nq2",
            "- A\n  - b\n\n  > 新\n\n  続き\n",
            "- A\n  - b\n\n  続き\n",
        ),
        // 行頭に > のない続きの行も、引用の行
        (
            "- A\n  - b\n\n  > q\n続き\n",
            "q\n続き",
            "- A\n  - b\n\n  > 新\n",
            "- A\n  - b\n",
        ),
        // コードの中の > は引用ではない
        (
            "- A\n\n  ```\n  > c\n  ```\n\n  > q\n",
            "q",
            "- A\n\n  ```\n  > c\n  ```\n\n  > 新\n",
            "- A\n\n  ```\n  > c\n  ```\n",
        ),
        (
            "- A\n\n      > c\n\n  > q\n",
            "q",
            "- A\n\n      > c\n\n  > 新\n",
            "- A\n\n      > c\n",
        ),
        (
            "- A\n\n  ````\n  ```\n  > c\n  ````\n\n  > q\n",
            "q",
            "- A\n\n  ````\n  ```\n  > c\n  ````\n\n  > 新\n",
            "- A\n\n  ````\n  ```\n  > c\n  ````\n",
        ),
        (
            "- A\n\n  > ```\n  > c\n  > ```\n\n  - b\n",
            "```\nc\n```",
            "- A\n\n  > 新\n\n  - b\n",
            "- A\n\n  - b\n",
        ),
    ] {
        for (source, keyed) in both(&format!("# R\n\n{body}\n- z\n  - y\n"))
            .iter()
            .zip([true, false])
        {
            let (written_details, shown) = details_at(source, 1);
            assert_eq!(written_details, details, "{source:?}");
            assert_eq!(shown.is_some(), keyed, "{source:?}");
            for (text, expected) in [("新", replaced), ("", removed)] {
                let (after, _) = set_details_at(source, 1, text);
                assert!(
                    after.ends_with(&format!("# R\n\n{expected}\n- z\n  - y\n")),
                    "{source:?} {after:?}"
                );
                assert_eq!(tree(&after), tree(source), "{after:?}");
                let (written_details, shown) = details_at(&after, 1);
                let expected = (!text.is_empty()).then_some(text);
                assert_eq!(written_details, json!(expected), "{after:?}");
                assert_eq!(shown.as_deref(), expected, "{after:?}");
            }
        }
    }
}

#[test]
fn a_greater_than_sign_in_a_code_block_is_not_a_quote() {
    for body in [
        "- A\n\n      > c\n",
        "- A\n\n\t\t> c\n",
        "- A\n\n  ```\n  > c\n  ```\n",
        "- A\n\n  ````\n  ```\n  > c\n  ````\n",
        "- A\n\n  <pre>\n  > c\n  </pre>\n",
    ] {
        for source in both(&format!("# R\n\n{body}")) {
            assert_eq!(details_at(&source, 1).0, Value::Null, "{source:?}");
            let (after, _) = set_details_at(&source, 1, "新");
            assert!(after.contains("> c\n"), "{after:?}");
            let expected = (json!("新"), Some("新".to_string()));
            assert_eq!(details_at(&after, 1), expected, "{after:?}");
        }
    }
}

#[test]
fn a_quote_on_the_marker_line_is_left_as_it_is() {
    // キーのない文書だけの形。キーを足すと、1 行目は文字に読まれる
    for (body, details, after) in [
        ("- > Q\n", None, "- > Q\n  > 新\n"),
        ("- > Q\n  > q\n", Some("q"), "- > Q\n  > 新\n"),
        ("- > Q\n\n  > q\n", Some("q"), "- > Q\n\n  > 新\n"),
    ] {
        let source = format!("# R\n\n{body}- z\n  - y\n");
        assert_eq!(details_at(&source, 1).0, json!(details), "{source:?}");
        let (written, _) = set_details_at(&source, 1, "新");
        assert!(
            written.ends_with(&format!("# R\n\n{after}- z\n  - y\n")),
            "{written:?}"
        );
        assert_eq!(details_at(&written, 1).0, "新");
    }
}

#[test]
fn an_outer_item_gets_details_without_touching_the_inner_ones() {
    let table = TABLE.trim_end().replace('\n', "\n  ");
    // (外側の項目の書き方, 詳細を書いたあと)
    for (body, after) in [
        (
            "- 1. A\n     > a\n\n  説明\n".to_string(),
            "- 1. A\n     > a\n\n  説明\n  > 新\n".to_string(),
        ),
        (
            "- 1. A\n     > a\n  2. B\n\n  説明\n  続き\n\n  後ろ\n".to_string(),
            "- 1. A\n     > a\n  2. B\n\n  説明\n  続き\n  > 新\n\n  後ろ\n".to_string(),
        ),
        // 段落がなければ、最後のブロックのあと
        (
            format!("- 1. A\n     > a\n\n  {table}\n"),
            format!("- 1. A\n     > a\n\n  {table}\n\n  > 新\n"),
        ),
        (
            "- 1. A\n     > a\n\n  ```\n  > c\n  ```\n".to_string(),
            "- 1. A\n     > a\n\n  ```\n  > c\n  ```\n\n  > 新\n".to_string(),
        ),
        // 書いてあれば、その場所
        (
            "- 1. A\n     > a\n\n  説明\n\n  > q\n".to_string(),
            "- 1. A\n     > a\n\n  説明\n\n  > 新\n".to_string(),
        ),
        (
            "- 1. A\n     > a\n\n  > q\n".to_string(),
            "- 1. A\n     > a\n\n  > 新\n".to_string(),
        ),
    ] {
        // 文書の入れ子の字下げが広くても、外側の内容の桁に書く
        for tail in ["- z\n", "- z\n    - y\n"] {
            for source in both(&format!("# R\n\n{body}{tail}")) {
                let inner = details_at(&source, 2);
                let (written, _) = set_details_at(&source, 1, "新");
                assert!(
                    written.ends_with(&format!("# R\n\n{after}{tail}")),
                    "{source:?} {written:?}"
                );
                assert_eq!(tree(&written), tree(&source), "{written:?}");
                assert_eq!(details_at(&written, 1).0, "新", "{written:?}");
                assert_eq!(details_at(&written, 2).0, inner.0, "{written:?}");
                assert_eq!(inner.0, "a");
            }
        }
    }
    for source in both("# R\n\n- 1. A\n     > a\n\n  説明\n\n  > q\n\n- z\n") {
        let (written, _) = set_details_at(&source, 1, "");
        assert!(
            written.ends_with("# R\n\n- 1. A\n     > a\n\n  説明\n\n- z\n"),
            "{written:?}"
        );
        assert_eq!(tree(&written), tree(&source));
        assert_eq!(details_at(&written, 2).0, "a");
    }
}

#[test]
fn an_outer_item_goes_away_with_the_details_that_were_all_it_had() {
    for source in both("# R\n\n- r\n- 1. A\n     > a\n  2. B\n\n  > q\n\n- z\n") {
        let shown = ["R", "  r", "  1. A", "  2. B", "  z"];
        let (after, result) = set_details_at(&source, 2, "");
        assert!(
            after.ends_with("# R\n\n- r\n- 1. A\n     > a\n  2. B\n\n- z\n"),
            "{after:?}"
        );
        assert_tree(&after, &shown);
        assert_eq!(selected(&result), ["1. A"]);
        assert_eq!(details_at(&after, 2).0, "a");
    }
    // 名前のない見出しも同じ
    let source = format!("{KEYED}# R\n\n##\n\n> q\n\n### B\n\n### C\n");
    let (after, result) = set_details_at(&source, 1, "");
    assert_eq!(after, format!("{KEYED}# R\n\n##\n\n### B\n\n### C\n"));
    assert_tree(&after, &["R", "  B", "  C"]);
    assert_eq!(selected(&result), ["B"]);
    // 子のない空の項目は、ただ 1 つの子なら図から消えて、親を選ぶ
    for source in both("# R\n\n- A\n\n  -\n    > q\n") {
        let (after, result) = set_details_at(&source, 2, "");
        assert!(after.ends_with("# R\n\n- A\n\n  -\n"), "{after:?}");
        assert_tree(&after, &["R", "  A"]);
        assert_eq!(selected(&result), ["A"]);
    }
    for source in both("# R\n\n-\n  > q\n- z\n") {
        let (after, result) = set_details_at(&source, 1, "");
        assert!(after.ends_with("# R\n\n-\n- z\n"), "{after:?}");
        assert_tree(&after, &["R", "  -", "  z"]);
        assert_eq!(selected(&result), [""]);
    }
    // 最上位の外側がなくなれば、中の項目がルートになる
    for source in both("- 1. A\n\n  > q\n") {
        let (after, result) = set_details_at(&source, 0, "");
        assert!(after.ends_with("- 1. A\n"), "{after:?}");
        assert_tree(&after, &["1. A"]);
        assert_eq!(selected(&result), ["1. A"]);
    }
    // 行末の印を持つ外側は、図から消えて警告が出る
    let source = format!("{KEYED}# R\n\n- r\n- $x\n  - A\n\n  > q\n");
    assert_tree(&source, &["R", "  r", "  - $x", "    A"]);
    let (after, result) = set_details_at(&source, 2, "");
    assert_eq!(after, format!("{KEYED}# R\n\n- r\n- $x\n  - A\n"));
    assert_tree(&after, &["R", "  r", "  A"]);
    assert_eq!(selected(&result), ["A"]);
}

#[test]
fn new_details_leave_the_text_around_them_as_it_is() {
    let table = TABLE.trim_end().replace('\n', "\n  ");
    // (項目の書き方, 詳細を書いたあと)
    for (body, after) in [
        (
            "- A\n  続き\n  - b\n",
            "- A\n  続き\n  > 新\n  - b\n".to_string(),
        ),
        ("-\n  A\n  - b\n", "-\n  A\n  > 新\n  - b\n".to_string()),
        (
            "-\n  A\n  続き\n\n  段落\n  - b\n",
            "-\n  A\n  続き\n  > 新\n\n  段落\n  - b\n".to_string(),
        ),
        (
            "- A\n\n  段落\n  - b\n",
            "- A\n  > 新\n\n  段落\n  - b\n".to_string(),
        ),
        // 引用のすぐ下で引用の続きに読まれるものとの間には、空行をはさむ
        (
            &format!("- A\n  {table}\n  - b\n"),
            format!("- A\n  > 新\n\n  {table}\n  - b\n"),
        ),
        (
            "- A\n  <div>x</div>\n\n  - b\n",
            "- A\n  > 新\n  <div>x</div>\n\n  - b\n".to_string(),
        ),
        (
            "- A\n  ```\n  c\n  ```\n  - b\n",
            "- A\n  > 新\n  ```\n  c\n  ```\n  - b\n".to_string(),
        ),
        // 段落のない項目
        (
            "-\n  ```\n  > c\n  ```\n  - b\n",
            "-\n  ```\n  > c\n  ```\n\n  > 新\n  - b\n".to_string(),
        ),
    ] {
        for source in both(&format!("# R\n\n{body}- z\n  - y\n")) {
            let (written, _) = set_details_at(&source, 1, "新");
            assert!(
                written.ends_with(&format!("# R\n\n{after}- z\n  - y\n")),
                "{source:?} {written:?}"
            );
            // キーを足すと、段落のない項目は名前がなくなる
            let read = tree(&format!("{KEYED}# R\n\n{body}- z\n  - y\n"));
            assert_eq!(tree(&written), read, "{written:?}");
            assert_eq!(details_at(&written, 1).0, "新", "{written:?}");
            // 外せば、空行のほかは元に戻る
            let (back, _) = set_details_at(&written, 1, "");
            let filled = |text: &str| -> Vec<String> {
                let body = text.split_once("# R\n").map_or(text, |(_, body)| body);
                body.lines()
                    .filter(|line| !line.trim().is_empty())
                    .map(str::to_string)
                    .collect()
            };
            assert_eq!(filled(&back), filled(&source), "{back:?}");
            assert_eq!(tree(&back), read, "{back:?}");
        }
    }
}

#[test]
fn what_stood_below_the_old_quote_stays_out_of_the_new_one() {
    // (項目の書き方, 詳細を書いたあと, 詳細を外したあと)。段落や、1 以外の番号の項目は、上の段落の続きに読まれないようにする
    for (body, replaced, removed) in [
        (
            "- A\n  > # h\n  次\n",
            "- A\n  > 新\n\n  次\n",
            "- A\n\n  次\n",
        ),
        (
            "- A\n  > # h\n  3. c\n",
            "- A\n  > 新\n  3. c\n",
            "- A\n\n  3. c\n",
        ),
        (
            "- A\n\n  段落\n  > # h\n  次\n",
            "- A\n\n  段落\n  > 新\n\n  次\n",
            "- A\n\n  段落\n\n  次\n",
        ),
    ] {
        for source in both(&format!("# R\n\n{body}- z\n  - y\n")) {
            for (text, expected) in [("新", replaced), ("", removed)] {
                let (after, _) = set_details_at(&source, 1, text);
                assert!(
                    after.ends_with(&format!("# R\n\n{expected}- z\n  - y\n")),
                    "{source:?} {after:?}"
                );
                assert_eq!(tree(&after), tree(&source), "{after:?}");
            }
        }
    }
    // 見出しのすぐ下の引用も同じ
    let source = format!("{KEYED}# R\n\n## A\n> # h\n次\n\n- b\n");
    let (after, _) = set_details_at(&source, 1, "新");
    assert_eq!(after, format!("{KEYED}# R\n\n## A\n> 新\n\n次\n\n- b\n"));
    let (after, _) = set_details_at(&source, 1, "");
    assert_eq!(tree(&after), tree(&source));
    assert!(after.contains("## A\n"), "{after:?}");
}

#[test]
fn removing_the_details_between_two_numbered_lists_joins_them() {
    let head = "---\nmarkdag:\n    relations:\n        depends:\n            - z --> 1. c\n---\n";
    let source = format!("{head}# R\n\n- A\n\n  1. b\n\n  > q\n\n  1. c\n- z\n");
    assert_tree(&source, &["R", "  A", "    1. b", "    1. c", "  z"]);
    let (after, result) = set_details_at(&source, 1, "");
    assert_tree(&after, &["R", "  A", "    1. b", "    2. c", "  z"]);
    assert!(after.contains("- z --> 2. c\n"), "{after:?}");
    assert_eq!(selected(&result), ["A"]);
}

// 1 行に残る印が区切り線に読まれ、残る中身が 1 行目に上げられないときは、いちばん内側の印を次の行に分ける
#[test]
fn bare_markers_that_line_up_are_split_even_before_a_block() {
    let table = "| x | y |\n      | - | - |";
    for (block, gaps) in [
        ("> q", &["\n\n", "\n"][..]),
        ("```\n      c\n      ```", &["\n\n", "\n"]),
        (table, &["\n\n"]),
    ] {
        for gap in gaps {
            let source = format!("{KEYED}# R\n\n- - - - A{gap}      {block}\n\n- z\n");
            assert_tree(&source, &["R", "  -", "    A", "  z"]);
            let after = delete(&source, &["A"]);
            assert_eq!(
                after,
                format!("{KEYED}# R\n\n- -\n    -\n      {block}\n\n- z\n")
            );
            assert_tree(&after, &["R", "  -", "  z"]);
            let after = move_to(&source, "A", "z");
            assert_tree(&after, &["R", "  -", "  z", "    A"]);
        }
    }
}

// 段落でなかった 1 行目が名前の段落になっても、すぐ下の、段落に割り込めない項目が名前の続きに読まれない
#[test]
fn an_item_that_cannot_interrupt_a_paragraph_stays_a_child_of_the_renamed_item() {
    let source = "# R\n\n- > q\n  9) A\n";
    assert_eq!(rename(source, "q", "新"), "# R\n\n- 新\n\n  9) A\n");
    let source = "# R\n\n- > q\n  1) A\n";
    assert_eq!(rename(source, "q", "新"), "# R\n\n- 新\n  1) A\n");
    for (first, after) in [("- $x", "- 新 $x"), ("-", "- 新")] {
        for item in ["3. A", "-\n    A"] {
            for newline in ["\n", "\r\n"] {
                let source = format!("{KEYED}# R\n\n{first}\n  {item}\n\n  {IMAGE}- z\n")
                    .replace('\n', newline);
                let (written, result) = written(
                    &source,
                    &json!({ "kind": "renameNode", "node": { "id": 2, "refText": "" }, "label": "新" }),
                );
                let expected = format!("{KEYED}# R\n\n{after}\n\n  {item}\n\n  {IMAGE}- z\n")
                    .replace('\n', newline);
                assert_eq!(written, expected);
                assert_eq!(selected(&result), ["新"]);
                assert_eq!(tree(&written).len(), tree(&source).len());
            }
        }
    }
}

// 書いた引用の続きに読まれない行の前には、空行を足さない
#[test]
fn a_blank_line_follows_new_details_only_where_the_next_line_would_join_them() {
    let apart = [
        "- a",
        "3. a",
        "-\n    a",
        "```\n  c\n  ```",
        "***",
        "<div>x</div>",
        "<!-- c -->",
    ];
    let joined = ["次", "| x |\n  | - |", "[r]: /u", IMAGE.trim()];
    for (blocks, gap) in [(&apart[..], ""), (&joined[..], "\n")] {
        for block in blocks {
            let flat = block.replace("\n  ", "\n");
            for (before, after) in [
                (
                    format!("## A\n> # q\n{flat}\n"),
                    format!("## A\n> 新\n{gap}{flat}\n"),
                ),
                (
                    format!("- A\n  > # q\n  {block}\n"),
                    format!("- A\n  > 新\n{gap}  {block}\n"),
                ),
            ] {
                let source = format!("{KEYED}# R\n\n{before}\n## Z\n\n- z\n  - y\n");
                let (written, _) = set_details_at(&source, 1, "新");
                assert_eq!(
                    written,
                    format!("{KEYED}# R\n\n{after}\n## Z\n\n- z\n  - y\n")
                );
                assert_eq!(tree(&written), tree(&source));
            }
            // 見出しに足すときは、次の行が何でも空行をはさむ
            let source = format!("{KEYED}# R\n\n## A\n{flat}\n");
            let (written, _) = set_details_at(&source, 1, "新");
            assert_eq!(written, format!("{KEYED}# R\n\n## A\n> 新\n\n{flat}\n"));
            assert_eq!(tree(&written), tree(&source));
        }
    }
}

// すぐ下の行が兄弟の項目なら、名前の続きには読まれないので、空行をはさまない
#[test]
fn no_blank_line_is_added_between_a_renamed_item_and_its_next_sibling() {
    for first in ["# q", "> q", "<div>q</div>", "***", "![q](q.png)"] {
        for (own, next) in [("1.", "2. b"), ("1)", "2) b"), ("-", "-"), ("-", "2. b")] {
            let source = format!("# R\n\n{own} {first}\n{next}\n");
            let target = nodes_of(&source)
                .into_iter()
                .find(|node| node.lines.as_ref().is_some_and(|lines| lines.start == 2))
                .unwrap();
            let op = json!({ "kind": "renameNode", "node": { "id": target.id, "refText": target.ref_text }, "label": "新" });
            assert_eq!(edited(&source, op), format!("# R\n\n{own} 新\n{next}\n"));
        }
    }
}

// 見出しを項目に書き直すとき、見出しのすぐ下にあったものが、名前の続きに読まれない
#[test]
fn what_follows_a_heading_stays_what_it_was_when_the_heading_becomes_an_item() {
    let apart = [
        "- \n- b",
        "-\n  b\n- c",
        "1.\n2. b",
        "2. b\n3. c",
        "9) b",
        "    x\n    y",
        "---",
        "[r]: /u",
    ];
    let same = [
        "- b",
        "1. b",
        "p",
        "| x |\n| - |",
        "***",
        "> q",
        "<div>x</div>",
        "```\nx\n```",
        "![x](x.png)",
    ];
    for (belows, gap) in [(&apart[..], "\n"), (&same[..], "")] {
        for below in belows {
            for head in ["", KEYED] {
                let source = format!("{head}# R\n\n- x\n- [z][r]\n\n## A\n{below}\n");
                let moved = move_to(&source, "A", "x");
                let inside: String = below
                    .lines()
                    .map(|line| format!("      {line}\n"))
                    .collect();
                assert_eq!(
                    moved,
                    format!("{head}# R\n\n- x\n    - A\n{gap}{inside}- [z][r]\n"),
                    "{source}"
                );
                let names = |source: &str| -> Vec<String> {
                    let mut names: Vec<String> = nodes_of(source)
                        .into_iter()
                        .map(|node| node.ref_text)
                        .collect();
                    names.retain(|name| !name.is_empty());
                    names.sort();
                    names
                };
                assert_eq!(names(&moved), names(&source), "{moved}");
            }
        }
    }
}

// 番号だけの字も、名前として書ける。そのまま書くと、名前のない項目の入れ子に読まれる
#[test]
fn a_name_that_is_only_a_number_stays_a_name() {
    for head in ["", KEYED] {
        for (label, written) in [("1.", "1\\."), ("12.", "12\\."), ("9)", "9\\)")] {
            let source = format!("{head}# R\n\n- x\n");
            let renamed = rename(&source, "x", label);
            assert_eq!(renamed, format!("{head}# R\n\n- {written}\n"));
            assert_eq!(nodes_of(&renamed)[1].ref_text, label);
            let op = json!({ "kind": "addChild", "parent": at(&source, "x"), "label": label });
            let added = edited(&source, op);
            assert_eq!(added, format!("{head}# R\n\n- x\n    - {written}\n"));
            assert_eq!(nodes_of(&added)[2].ref_text, label);
        }
    }
}

// 見出しの本文はブロックに読まれないので、チェックを外しても `\` は付かず、付ける前の原文に戻る
#[test]
fn a_heading_that_starts_like_a_block_gets_its_text_back_without_the_task_mark() {
    for body in [
        "1. 設計",
        "1) a ##",
        "- a",
        "# a",
        "> a",
        "---",
        "+ a %g #k:v",
    ] {
        for lead in ["## ", "##   ", " ## "] {
            for head in ["", KEYED] {
                let source = format!("{head}# R\n\n{lead}{body}\n");
                let target = |source: &str| {
                    let node = &nodes_of(source)[1];
                    json!({ "kind": "toggleTaskMark", "nodes": [{ "id": node.id, "refText": node.ref_text }] })
                };
                let marked = edited(&source, target(&source));
                assert_eq!(marked, format!("{head}# R\n\n{lead}[ ] {body}\n"));
                assert_eq!(edited(&marked, target(&marked)), source);
            }
        }
    }
    // 下線の見出しの 1 行目は、逃がさないとリストに読まれる
    let source = "# R\n\n[ ] 1. a\n---\n";
    assert_eq!(toggle(source, "1. a"), "# R\n\n1\\. a\n---\n");
}

// 印だけの見出しは、印を外すと図に出なくなり、配下が親に直接つながる。選ぶのは最初の子
#[test]
fn a_heading_with_only_marks_goes_away_when_its_last_mark_is_removed() {
    let id_at = |source: &str, line: u32| -> Value {
        let nodes = nodes_of(source);
        let node = nodes
            .iter()
            .find(|node| node.lines.as_ref().is_some_and(|lines| lines.start == line))
            .unwrap();
        json!({ "id": node.id, "refText": node.ref_text })
    };
    let source = format!("{KEYED}# R\n\n## #k:v\n\n- a\n- b\n\n## c\n");
    let line = KEYED.lines().count() as u32 + 2;
    let remove = |source: &str, line: u32| json!({ "kind": "removeTag", "nodes": [id_at(source, line)], "key": "k" });
    let (text, result) = written(&source, &remove(&source, line));
    assert_eq!(text, format!("{KEYED}# R\n\n##\n\n- a\n- b\n\n## c\n"));
    assert_tree(&text, &["R", "  a", "  b", "  c"]);
    assert_eq!(selected(&result), ["a"]);
    // ルートも同じ。残りが 2 つ以上なら、名前のないルートの下に並ぶ
    let source = format!("{KEYED}# #k:v\n\n- a\n- b\n");
    let (text, result) = written(&source, &remove(&source, line - 2));
    assert_eq!(text, format!("{KEYED}#\n\n- a\n- b\n"));
    assert_tree(&text, &["-", "  a", "  b"]);
    assert_eq!(selected(&result), ["a"]);
    // 印がほかに残るか、子がなければ、図に残る
    for (marks, below, tree) in [
        ("#k:v %g", "- a\n", &["R", "  - %g", "    a"][..]),
        ("#k:v", "## c\n", &["R", "  -", "  c"]),
    ] {
        let source = format!("{KEYED}# R\n\n## {marks}\n\n{below}");
        let (text, result) = written(&source, &remove(&source, line));
        assert_tree(&text, tree);
        assert_eq!(selected(&result), [""]);
    }
    // グループの解除は、全部のノードの印を一度に外す
    let source = "---\nmarkdag:\n    groups:\n        g: { boundary: true }\n---\n# R\n\n## %g\n\n- a\n- b\n\n## %g\n\n- c %g\n\n## d %g\n";
    let text = edited(source, json!({ "kind": "ungroup", "group": "g" }));
    assert_eq!(
        text,
        "---\nmarkdag:\n---\n# R\n\n##\n\n- a\n- b\n\n##\n\n- c\n\n## d\n"
    );
    assert_tree(&text, &["R", "  a", "  b", "  c", "  d"]);
}

// 名前のないものが題のある文書のただ 1 つのノードになると、題が名前になる。もとに戻すときは名前がなくなる
#[test]
fn the_title_names_the_last_node_without_a_name() {
    let table = "| x |\n| - |\n| y |\n";
    for (last, name) in [
        ("```\nx\n```\n", "T"),
        (table, "T"),
        ("-\n", "T"),
        ("- b\n", "b"),
    ] {
        for first in ["- a\n\n", "* a\n\n"] {
            let source = format!("---\ntitle: T\n---\n\n{first}{last}");
            assert_eq!(nodes_of(&source).len(), 3, "{source}");
            let left = delete(&source, &["a"]);
            assert_eq!(left, format!("---\ntitle: T\n---\n\n{last}"));
            assert_eq!(nodes_of(&left).len(), 1);
            assert_eq!(nodes_of(&left)[0].ref_text, name);
        }
    }
}

// 間の項目がなくなって名前のすぐ下に来た行が、名前の続きや下線に読まれない
#[test]
fn what_is_left_below_a_name_after_a_cut_stays_an_item() {
    let apart = ["-\n    - c", "-\n  - c", "1.\n  2. c", "2. c", "-\n    c"];
    let same = ["- c", "1. c", "\n  2. c", "\n  -\n    - c"];
    for (belows, gap) in [(&apart[..], "\n"), (&same[..], "")] {
        for below in belows {
            for name in ["- a", "-\n  a", "1. a"] {
                for head in ["", KEYED] {
                    let below = if name == "1. a" {
                        format!("  {below}").replace("\n  ", "\n    ")
                    } else {
                        format!("  {below}")
                    };
                    let pad = if name == "1. a" { "    " } else { "  " };
                    let below = below.trim_start_matches(' ');
                    let below = if below.starts_with('\n') {
                        below.to_string()
                    } else {
                        format!("{pad}{below}")
                    };
                    let source = format!("{head}# R\n\n{name}\n{pad}- b\n{below}\n\n## Z\n\n- z\n");
                    let expected = format!("{head}# R\n\n{name}\n{gap}{below}\n\n## Z\n\n- z\n");
                    let left = delete(&source, &["b"]);
                    assert_eq!(left, expected, "{source}");
                    assert!(nodes_of(&left).iter().all(|node| !node.html.contains("<h")));
                    let moved = move_to(&source, "b", "Z");
                    assert_eq!(moved, format!("{expected}- b\n"), "{source}");
                }
            }
        }
    }
}

// 番号だけの項目しかない文書でも、子を足すと、足したものがその位置に入る
#[test]
fn a_child_of_a_document_with_only_a_number_takes_its_place() {
    for (marker, indent) in [("-", "  "), ("1.", "   "), ("1)", "   ")] {
        let source = format!("{marker}\n");
        let node = &nodes_of(&source)[0];
        let op = json!({ "kind": "addChild", "parent": { "id": 1, "refText": node.ref_text }, "label": "新" });
        let text = edited(&source, op);
        assert_eq!(text, format!("{marker}\n{indent}- 新\n"));
        assert_tree(&text, &["新"]);
    }
}

// 題が名前になっているルートに詳細を足しても、名前は題のまま
#[test]
fn details_can_be_added_to_a_root_named_by_the_title() {
    let source = "---\ntitle: T\nmarkdag: {}\n---\n# %g\n- a\n- b\n";
    let (text, _) = set_details_at(source, 0, "新");
    assert_eq!(
        text,
        "---\ntitle: T\nmarkdag: {}\n---\n# %g\n> 新\n\n- a\n- b\n"
    );
    assert_tree(&text, &["T %g", "  a", "  b"]);
}

// 最後が字下げのコードか、閉じていない囲みのコードの項目は、あとに空行があっても、コードの終わりまでが 1 つの項目
#[test]
fn an_item_that_ends_in_code_is_kept_whole_with_blank_lines_below() {
    for code in ["      x\n      y\n\n      z", "  ```\n  x\n\n  z"] {
        let deep = code.replace("\n  ", "\n    ");
        for blanks in ["\n", "\n\n", "\n\n\n"] {
            for below in ["", "- b\n", "1. b\n", "## H\n", "> q\n"] {
                for head in ["", KEYED] {
                    let own = format!("- a\n\n{code}\n");
                    let source = format!("{head}# R\n\n- c\n{own}{blanks}{below}");
                    let left = delete(&source, &["a"]);
                    assert!(!left.contains(['x', 'z', '`']), "{source}\n→\n{left}");
                    let moved = move_to(&source, "a", "c");
                    let whole = own.replace("\n- ", "\n    - ").replace("\n  ", "\n      ");
                    assert!(
                        moved.contains(whole.trim_end().trim_start_matches("- a")),
                        "{source}\n→\n{moved}"
                    );
                    // 入れ子の項目の最後でも同じ
                    let source = format!("{head}# R\n\n- c\n  - a\n\n  {deep}\n{blanks}{below}");
                    let left = delete(&source, &["a"]);
                    assert!(!left.contains(['x', 'z', '`']), "{source}\n→\n{left}");
                }
            }
        }
    }
    // 子は、コードのあとに入る
    let source = "# R\n\n- a\n\n      x\n      y\n\n\n- b\n  - c\n\n        z\n        z\n\n";
    assert_eq!(
        add(source, "addChild", "a"),
        "# R\n\n- a\n\n      x\n      y\n  - 新\n\n\n- b\n  - c\n\n        z\n        z\n\n"
    );
    assert_eq!(
        add(source, "addChild", "c"),
        "# R\n\n- a\n\n      x\n      y\n\n\n- b\n  - c\n\n        z\n        z\n    - 新\n\n"
    );
}
