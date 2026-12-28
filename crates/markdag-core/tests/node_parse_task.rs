// 項目と見出しの名前とタスクの読み方、記号の付け外しを、公開の関数だけで確かめる。
// - 名前は、最初の段落の 1 行目の文字。番号付きの項目は「番号. 」から始まり、項目の間の空行の有無で変わらない
// - タスクは、項目の印と同じ行から始まる段落か見出しの、先頭の記号で決まる。4 つの状態を、番号と空行と段の深さによらず同じ絵にする
// - 事実の canToggleTask が true の項目は記号を付け外しでき、false の項目は断る
use markdag_core::edit::{edit_source, inspect_node};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::task::toggle_task;
use markdag_core::parse::{parse_document, replace_leading_mark};
use markdag_core::types::{NodeTarget, OutlineNode, TaskIcons, TaskState};
use serde_json::{Value, json};

const KEYED: &str = "---\nmarkdag: {}\n---\n";
const STATES: [(&str, TaskState); 5] = [
    ("[ ]", TaskState::Todo),
    ("[/]", TaskState::Doing),
    ("[x]", TaskState::Done),
    ("[X]", TaskState::Done),
    ("[-]", TaskState::Canceled),
];

fn both(body: &str) -> [String; 2] {
    [format!("{KEYED}{body}"), body.to_string()]
}

fn nodes_of(source: &str) -> Vec<OutlineNode> {
    parse_document(source).nodes
}

fn names(source: &str) -> Vec<String> {
    nodes_of(source)
        .into_iter()
        .map(|node| node.ref_text)
        .collect()
}

#[track_caller]
fn named(source: &str, name: &str) -> OutlineNode {
    nodes_of(source)
        .into_iter()
        .find(|node| node.ref_text == name)
        .unwrap_or_else(|| panic!("{name:?} のノードがある: {source:?} {:?}", names(source)))
}

fn state_of(node: &OutlineNode) -> Option<TaskState> {
    node.task.as_ref().map(|task| task.state)
}

fn icon(state: TaskState) -> String {
    let icons = parse_document("").task_icons.expect("記号の絵がある");
    match state {
        TaskState::Todo => icons.todo,
        TaskState::Doing => icons.doing,
        TaskState::Done => icons.done,
        TaskState::Canceled => icons.canceled,
    }
}

// 要素のタグを除いた文字
fn text_of(html: &str) -> String {
    let mut text = String::new();
    let mut inside = false;
    for c in html.chars() {
        match c {
            '<' => inside = true,
            '>' if inside => inside = false,
            _ if !inside => text.push(c),
            _ => {}
        }
    }
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn target_of(node: &OutlineNode) -> NodeTarget {
    NodeTarget {
        id: f64::from(node.id),
        ref_text: node.ref_text.clone(),
    }
}

fn can_toggle(source: &str, node: &OutlineNode) -> bool {
    inspect_node(source, &target_of(node))
        .expect("ノードがある")
        .can_toggle_task
}

fn edit(source: &str, op: Value) -> Value {
    let op = serde_json::from_value(op).expect("EditOp の JSON");
    serde_json::to_value(edit_source(source, &op)).expect("JSON にできる")
}

fn at(node: &OutlineNode) -> Value {
    json!({ "id": node.id, "refText": node.ref_text })
}

// 書き換えの差し替えを原文に当てたもの。断ったか変えなかったなら None
fn applied(source: &str, result: &Value) -> Option<String> {
    if result["status"] != "edited" {
        return None;
    }
    let mut lines: Vec<String> = source.split('\n').map(str::to_string).collect();
    for splice in result["splices"].as_array()?.iter().rev() {
        let start = splice["start"].as_u64()? as usize;
        let count = splice["deleteCount"].as_u64()? as usize;
        let written = splice["lines"].as_array()?.iter();
        lines.splice(
            start..start + count,
            written.map(|line| line.as_str().unwrap_or_default().to_string()),
        );
    }
    Some(lines.join("\n"))
}

fn toggled(source: &str, nodes: &[&OutlineNode]) -> Option<String> {
    let nodes: Vec<Value> = nodes.iter().map(|node| at(node)).collect();
    applied(
        source,
        &edit(source, json!({ "kind": "toggleTaskMark", "nodes": nodes })),
    )
}

// ---- 4 つの状態 ----

#[test]
fn task_states_are_read_in_every_form() {
    let forms = [
        ("- {} 設計\n- 次\n", "設計"),
        ("* {} 設計\n", "設計"),
        ("1. {} 設計\n2. 次\n", "1. 設計"),
        ("1) {} 設計\n", "1. 設計"),
        ("- 1. {} 設計\n", "1. 設計"),
        ("- - {} 設計\n", "設計"),
        ("- {} 設計\n\n- 次\n", "設計"),
        ("1. {} 設計\n\n2. 次\n", "1. 設計"),
        ("- 1. {} 設計\n\n  2. 次\n", "1. 設計"),
        ("- {}\t設計\n", "設計"),
        ("1. {}\t設計\n\n2. 次\n", "1. 設計"),
        ("## {} 設計\n", "設計"),
        ("##\t{}\t設計\n", "設計"),
        ("{} 設計\n---\n", "設計"),
    ];
    for (form, name) in forms {
        for (mark, state) in STATES {
            for source in both(&format!("# R\n\n{}", form.replace("{}", mark))) {
                let node = named(&source, name);
                assert_eq!(state_of(&node), Some(state), "{source:?}");
                assert_eq!(node.html.matches("<svg").count(), 1, "{source:?}");
                assert!(node.html.contains(&icon(state)), "{source:?}");
                assert_eq!(text_of(&node.html), name, "{source:?}");
                let line = node.lines.as_ref().map(|lines| lines.start);
                assert_eq!(node.task.map(|task| task.line), line, "{source:?}");
            }
        }
    }
}

#[test]
fn task_icon_comes_after_the_number_inside_the_first_paragraph() {
    for source in both("# R\n\n1. [/] 設計\n\n2. 次\n") {
        let html = named(&source, "1. 設計").html;
        let start = html.find(">1. <svg").expect("番号のあとに絵");
        assert!(
            html[..start].trim_start().starts_with("<p data-lines="),
            "{html}"
        );
    }
}

#[test]
fn marks_that_do_not_start_a_paragraph_on_the_item_line_stay_in_the_name() {
    let cases = [
        // 印のあとの空白が 5 つ以上は字下げのコード
        ("-     [x] 設計\n- z\n", "[x] 設計", false),
        ("-\t\t[x] 設計\n- z\n", "[x] 設計", false),
        // 記号が次の行にある項目
        ("-\n  [ ] 設計\n- z\n", "[ ] 設計", true),
        ("-\n  [X] 設計\n- z\n", "[X] 設計", true),
    ];
    for (body, name, can) in cases {
        for source in both(&format!("# R\n\n{body}")) {
            let node = named(&source, name);
            assert_eq!(state_of(&node), None, "{source:?}");
            assert!(!node.html.contains("<svg"), "{source:?}");
            assert_eq!(can_toggle(&source, &node), can, "{source:?}");
        }
    }
}

// ---- 名前 ----

#[test]
fn name_on_the_second_line_is_read() {
    for source in both("# R\n\n-\n  設計\n- z\n") {
        assert_eq!(names(&source), ["R", "設計", "z"], "{source:?}");
    }
    for source in both("# R\n\n1.\n   設計\n2. z\n") {
        assert_eq!(names(&source), ["R", "1. 設計", "2. z"], "{source:?}");
    }
}

#[test]
fn name_does_not_come_from_the_blocks_below_the_first_line() {
    let below = [
        "| 列 |\n  | --- |\n  | 値 |",
        "```\n  コード\n  ```",
        "<div>箱</div>",
    ];
    for block in below {
        for gap in ["", "\n"] {
            // 画像だけの 1 行目のすぐ下の行は段落の続きになりうるので、表は空行をはさむ
            if gap.is_empty() && block.starts_with('|') {
                continue;
            }
            for (first, name) in [("![絵](a.png)", ""), ("甲", "甲")] {
                for source in both(&format!("# R\n\n- {first}\n{gap}  {block}\n- z\n")) {
                    assert_eq!(names(&source), ["R", name, "z"], "{source:?}");
                }
            }
        }
    }
    let logo = "---\nmarkdag:\n    icons: {}\n---\n# R\n\n- :star:\n  ```\n  コード\n  ```\n- z\n";
    assert_eq!(names(logo), ["R", "", "z"]);
}

#[test]
fn numbered_items_starting_with_html_have_a_name() {
    for gap in ["", "\n"] {
        let source = format!("# R\n\n1. <div>a</div>\n{gap}2. z\n");
        let node = named(&source, "1. a");
        assert_eq!(node.html, "1. \n<div>a</div>", "{source:?}");
        assert!(!can_toggle(&source, &node), "{source:?}");
    }
    let keyed = format!("{KEYED}# R\n\n1. <div>a</div>\n2. z\n");
    assert_eq!(names(&keyed), ["R", "1. <div>a</div>", "2. z"]);
}

// 見出し、引用、コード、表で始まる番号付きの項目は、markdag のキーがなければ、名前は番号だけで、中身は番号の次の行から
#[test]
fn numbered_items_starting_with_a_block_keep_the_number_as_the_name() {
    let blocks = [
        ("# h", "<h1 data-lines=\"2,3\">h</h1>"),
        (
            "> q",
            "<blockquote data-lines=\"2,3\">\n<p data-lines=\"2,3\">q</p>\n</blockquote>",
        ),
        (
            "```\n   c\n   ```",
            "<pre data-lines=\"2,5\"><code data-lines=\"2,5\">c\n</code></pre>",
        ),
        (
            "| x |\n   | - |",
            "<table data-lines=\"2,4\">\n<thead data-lines=\"2,3\">\n<tr data-lines=\"2,3\">\n<th>x</th>\n</tr>\n</thead>\n</table>",
        ),
    ];
    for (block, html) in blocks {
        for gap in ["", "\n"] {
            let source = format!("# R\n\n1. {block}\n{gap}2. z\n");
            let nodes = nodes_of(&source);
            assert_eq!(nodes[1].ref_text, "1.", "{source:?}");
            assert_eq!(nodes[1].html, format!("1. \n{html}"), "{source:?}");
        }
    }
}

// ---- 項目の間の空行 (番号付き) ----

// 最初の段落を包む要素と、その前の改行を除いた内容
fn without_first_paragraph(html: &str) -> String {
    let html = html.trim_start_matches('\n');
    let Some((_, inner)) = html
        .strip_prefix("<p")
        .and_then(|rest| rest.split_once('>'))
    else {
        return html.to_string();
    };
    inner.replacen("</p>", "", 1)
}

fn numbered(items: &[&str], numbers: &[&str], gap: &str) -> String {
    let written: Vec<String> = items
        .iter()
        .zip(numbers)
        .map(|(item, number)| format!("{number}{item}\n"))
        .collect();
    format!("# R\n\n{}", written.join(gap))
}

#[test]
fn numbered_items_read_the_same_with_blank_lines_between() {
    // (項目の中身, 名前)。続きの行は、番号と空白の 3 桁の後ろに書く
    let contents = [
        (" 設計", "設計"),
        (" **設計**", "設計"),
        (" ![絵](a.png)", ""),
        (" ![絵](a.png) 設計", "設計"),
        (" 設計\n   続き", "設計"),
        (" 設計\n\n   続きの段落", "設計"),
        (" 設計\n   > 詳細", "設計"),
        (" 設計\n   - 子", "設計"),
        (" [ ] 設計", "設計"),
        (" [/] 設計", "設計"),
        (" [x] 設計", "設計"),
        (" [-] 設計", "設計"),
        (" 設計 %g #k:v", "設計"),
        ("\n   設計", "設計"),
        ("\n   設計\n   - 子", "設計"),
    ];
    // markdag のキーのある文書でだけ、1 行目が文字に読まれるもの
    let keyed_only = [
        (" # h", "# h"),
        (" > q", "> q"),
        (" <div>a</div>", "<div>a</div>"),
        (" :star:", ""),
    ];
    let styles: [[&str; 2]; 4] = [["1.", "2."], ["1)", "2)"], ["0.", "1."], ["1.", "1."]];
    let keyed_head = "---\nmarkdag:\n    icons: {}\n    groups:\n        g: { label: 組 }\n---\n";
    let compare = |head: &str, content: &str, name: &str| {
        for numbers in styles {
            let start: u32 = numbers[0].trim_end_matches(['.', ')']).parse().unwrap_or(0);
            let source =
                |gap: &str| format!("{head}{}", numbered(&[content, " 次"], &numbers, gap));
            let (tight, loose) = (nodes_of(&source("")), nodes_of(&source("\n")));
            assert_eq!(tight.len(), loose.len(), "{content:?}");
            let expected = if head.is_empty() && content.contains(" %g") {
                format!("{start}. 設計 %g #k:v")
            } else {
                format!("{start}. {name}").trim_end().to_string()
            };
            assert_eq!(loose[1].ref_text, expected, "{:?}", source("\n"));
            assert_eq!(
                loose.last().map(|node| node.ref_text.clone()),
                Some(format!("{}. 次", start + 1))
            );
            for (a, b) in tight.iter().zip(&loose) {
                assert_eq!(a.ref_text, b.ref_text, "{content:?}");
                assert_eq!(state_of(a), state_of(b), "{content:?}");
                assert_eq!(a.milestone, b.milestone, "{content:?}");
                assert_eq!((&a.groups, a.tags.len()), (&b.groups, b.tags.len()));
            }
            assert_eq!(tight[1].details, loose[1].details, "{content:?}");
            assert_eq!(
                without_first_paragraph(&tight[1].html),
                without_first_paragraph(&loose[1].html),
                "{content:?}"
            );
            let html = loose[1].html.trim_start();
            assert!(html.starts_with("<p data-lines="), "{html}");
            assert!(html.contains(&format!(">{start}. ")), "{html}");
        }
    };
    for (content, name) in contents {
        compare(keyed_head, content, name);
        compare("", content, name);
    }
    for (content, name) in keyed_only {
        compare(keyed_head, content, name);
    }
}

#[test]
fn numbered_items_after_a_definition_read_the_same_with_blank_lines_between() {
    for head in [KEYED, ""] {
        let source = |gap: &str| format!("{head}# R\n\n1. [x]: /here\n   設計\n{gap}2. [他][x]\n");
        for gap in ["", "\n"] {
            assert_eq!(names(&source(gap)), ["R", "1. 設計", "2. 他"], "{gap:?}");
        }
        let html = |gap: &str| without_first_paragraph(&nodes_of(&source(gap))[1].html);
        assert_eq!(html(""), html("\n"));
        assert_eq!(html(""), "1. 設計");
    }
}

#[test]
fn second_paragraph_starts_its_own_line() {
    for source in both("# R\n\n1. 設計\n\n   続き\n\n2. 次\n") {
        let html = named(&source, "1. 設計").html;
        assert_eq!(html.matches("<p ").count(), 2, "{html}");
        assert_eq!(text_of(&html), "1. 設計 続き");
    }
}

// 中の項目が先にある外側の項目は、名前がなく、番号は自分の段落の頭に出る
#[test]
fn outer_item_puts_the_number_at_its_own_paragraph() {
    for source in both("# R\n\n1. - A\n\n   続き\n") {
        let nodes = nodes_of(&source);
        assert_eq!(names(&source), ["R", "", "A"], "{source:?}");
        assert_eq!(text_of(&nodes[1].html), "1. 続き", "{source:?}");
        assert!(nodes[1].html.contains(">1. 続き</p>"), "{}", nodes[1].html);
    }
}

// ---- 参照と書き換え (空行のある番号付きのリスト) ----

#[test]
fn references_find_numbered_items_with_blank_lines_between() {
    let source = "---\nmarkdag:\n    relations:\n        depends:\n            - 1. 設計 --> 2. 実装\n    groups:\n        g:\n            label: 組\n            members: [1. 設計]\n    branches: [2. 実装]\n---\n# R\n\n1. 設計\n\n2. 実装\n";
    let parsed = parse_document(source);
    let model = build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    );
    assert!(model.diagnostics.is_empty(), "{:?}", model.diagnostics);
    assert_eq!(model.relations.len(), 1);
}

fn non_blank(source: &str) -> Vec<&str> {
    source
        .split('\n')
        .filter(|line| !line.trim().is_empty())
        .collect()
}

// 操作の名前と、原文から操作を作る関数
type Operation<'f> = (&'f str, &'f dyn Fn(&str) -> Value);

#[test]
fn edits_of_numbered_items_only_differ_in_blank_lines() {
    let head =
        "---\nmarkdag:\n    relations:\n        depends:\n            - 2. 実装 --> 3. 公開\n---\n";
    let body = |gap: &str| {
        format!("{head}# R\n\n## 前\n\n1. 設計\n{gap}2. 実装\n{gap}3. 公開\n\n## 後\n\n- 別\n")
    };
    let (tight, loose) = (body(""), body("\n"));
    let ops: [Operation<'_>; 8] = [
        (
            "名前の変更",
            &|s| json!({ "kind": "renameNode", "node": at(&named(s, "2. 実装")), "label": "新" }),
        ),
        (
            "線を引く",
            &|s| json!({ "kind": "addRelation", "from": at(&named(s, "1. 設計")), "to": at(&named(s, "2. 実装")) }),
        ),
        (
            "下に足す",
            &|s| json!({ "kind": "addSibling", "node": at(&named(s, "1. 設計")), "label": "新" }),
        ),
        (
            "上に足す",
            &|s| json!({ "kind": "addSiblingBefore", "node": at(&named(s, "1. 設計")), "label": "新" }),
        ),
        (
            "子を足す",
            &|s| json!({ "kind": "addChild", "parent": at(&named(s, "2. 実装")), "label": "新" }),
        ),
        (
            "消す",
            &|s| json!({ "kind": "deleteNodes", "nodes": [at(&named(s, "1. 設計"))] }),
        ),
        (
            "動かす",
            &|s| json!({ "kind": "moveNode", "node": at(&named(s, "1. 設計")), "parent": at(&named(s, "後")) }),
        ),
        (
            "チェックを付ける",
            &|s| json!({ "kind": "toggleTaskMark", "nodes": [at(&named(s, "1. 設計"))] }),
        ),
    ];
    for (name, op) in ops {
        let after = |source: &str| {
            let result = edit(source, op(source));
            applied(source, &result).unwrap_or_else(|| panic!("{name}: {result}"))
        };
        let (tight, loose) = (after(&tight), after(&loose));
        assert_eq!(non_blank(&tight), non_blank(&loose), "{name}");
        assert!(
            loose.contains("\n\n3. ") || loose.contains("\n\n2. "),
            "{name}: {loose}"
        );
    }
}

// ---- 記号の付け外し ----

// 名前、親、状態の並び
fn outline(source: &str) -> Vec<(Option<u32>, String, Option<TaskState>)> {
    nodes_of(source)
        .into_iter()
        .map(|node| {
            let state = state_of(&node);
            (node.parent, node.ref_text, state)
        })
        .collect()
}

#[test]
fn task_marks_can_be_added_exactly_when_the_facts_say_so() {
    let bodies = [
        "- 設計\n- 次\n",
        "- 設計\n\n- 次\n",
        "1. 設計\n2. 次\n",
        "1. 設計\n\n2. 次\n\n   続き\n",
        "- 1. 設計\n  2. 次\n",
        "- - - 設計\n",
        "1. - A\n\n   続き\n",
        "- [ ] 設計\n- [/] 次\n",
        "- [ ] 設計\n\n- [-] 次\n",
        "1. [/] 設計\n\n2. [-] 次\n",
        "- 1. [x] 設計\n  2. [X] 次\n",
        "- [ ]\t設計\n- [ ]   次\n",
        "-\n  設計\n- 次\n",
        "-\n  設計\n\n- 次\n",
        "-\n  設計\n  続き\n  - 子\n",
        "1.\n   設計\n   - 子\n\n     続き\n",
        "-\n  [ ] 設計\n",
        "-     設計\n- 次\n",
        "-\t\t設計\n- 次\n",
        "- # h\n- > q\n- ***\n- ```\n  c\n  ```\n",
        "1. # h\n2. > q\n",
        "- <div>a</div>\n- 次\n",
        "1. <div>a</div>\n",
        "- <div>x</div>\n\n  - [ ] A\n  - B\n",
        "- <div>x</div>\n  - [ ] A\n  - B\n",
        "- [ ] <div>a</div>\n- 次\n",
        "1. [ ] <div>a</div>\n\n2. 次\n",
        "- [ ] <div>a</div>\n  続き\n",
        "- [ ] <div>a</div>\n  - b\n",
        "- [ ] <!-- c -->\n- 次\n",
        "- [a]: http://x\n- 次\n",
        "- [ ] [a]:\n  /here\n- 次\n",
        "- 設計\n  ---\n- 次\n",
        "- [ ] 設計\n  ---\n- 次\n",
        "- a | b\n  --- | ---\n- 次\n",
        "- ![絵](a.png)\n- \n",
        "- [ ] \n- 次\n",
        "## 見出し\n\n- a\n",
        "## [ ] 見出し\n\n- a\n",
        "見出し\n---\n",
        "[/] 見出し\n---\n",
        "[ ] <div>a</div>\n---\n",
        "| 表 |\n| --- |\n\n```\nコード\n```\n",
    ];
    for body in bodies {
        for source in both(&format!("# R\n\n{body}")) {
            for node in nodes_of(&source) {
                let can = can_toggle(&source, &node);
                let after = toggled(&source, &[&node]);
                assert_eq!(after.is_some(), can, "{:?}: {source:?}", node.ref_text);
                let Some(after) = after else {
                    continue;
                };
                let mut expected = outline(&source);
                expected[node.id as usize - 1].2 = match state_of(&node) {
                    None => Some(TaskState::Todo),
                    Some(_) => None,
                };
                assert_eq!(outline(&after), expected, "{source:?} -> {after:?}");
            }
        }
    }
}

#[test]
fn adding_then_removing_a_task_mark_returns_the_source() {
    let bodies = [
        "- 設計 %g\n\n- 次\n",
        "1. 設計\n2. 次\n",
        "1. 設計\n\n2. 次\n",
        "- 1. 設計\n  2. 次\n",
        "* 1) 設計\n",
        "- 設計\n\n  続き\n\n  > 詳細\n",
    ];
    for body in bodies {
        for source in both(&format!("# R\n\n{body}")) {
            for node in nodes_of(&source) {
                let marked = toggled(&source, &[&node]).expect("付けられる");
                let line = node.lines.as_ref().expect("行がある").start as usize;
                for (index, (old, new)) in source.split('\n').zip(marked.split('\n')).enumerate() {
                    assert_eq!(old == new, index != line, "{source:?} -> {marked:?}");
                }
                let task = &nodes_of(&marked)[node.id as usize - 1];
                assert_eq!(toggled(&marked, &[task]), Some(source.clone()));
            }
        }
    }
}

// HTML のブロックに読まれていた下の行は、1 行目を文字に読むと項目になる。タスクにできるのは、その項目だけ
#[test]
fn items_below_an_html_line_can_be_tasks() {
    let keyed = format!("{KEYED}# R\n\n- <div>x</div>\n  - [ ] A\n- <div>y</div>\n  - B\n");
    let bare = "# R\n\n- <div>x</div>\n\n  - [ ] A\n\n- <div>y</div>\n\n  - B\n".to_string();
    for source in [keyed, bare] {
        let nodes = nodes_of(&source);
        let can: Vec<bool> = nodes.iter().map(|node| can_toggle(&source, node)).collect();
        assert_eq!(can, [true, false, true, false, true], "{source:?}");
        assert_eq!(state_of(&nodes[2]), Some(TaskState::Todo), "{source:?}");
    }
}

#[test]
fn task_marks_before_html_can_be_removed() {
    // (記号のある行からの並び, 外したあと, markdag のキーのない文書で断るか)。キーのない文書では、HTML のブロックが
    // すぐ下の行を飲み込まないように空行をはさむ
    let cases = [
        ("{}[ ] <div>a</div>\n", "{}<div>a</div>\n", false),
        (
            "{}[x] <div>a</div>\n{i}> 詳細\n",
            "{}<div>a</div>\n{gap}{i}> 詳細\n",
            false,
        ),
        (
            "{}[/] <div>a</div>\n{i}- b\n",
            "{}<div>a</div>\n{gap}{i}- b\n",
            false,
        ),
        // 続きの行との間の改行は、HTML のブロックの中では改行にならず、空行をはさむと段落が分かれる
        (
            "{}[-] <div>a</div>\n{i}続き\n",
            "{}<div>a</div>\n{i}続き\n",
            true,
        ),
    ];
    for head in [KEYED, ""] {
        for (marker, indent, number) in [("- ", "  ", ""), ("1. ", "   ", "1. ")] {
            for between in ["", "\n"] {
                for (task, plain, refused) in cases {
                    let fill = |form: &str, gap: &str| {
                        let written = form
                            .replace("{gap}", gap)
                            .replace("{}", marker)
                            .replace("{i}", indent);
                        let next = if number.is_empty() { "- z" } else { "2. z" };
                        format!("{head}# R\n\n{written}{between}{next}\n")
                    };
                    let source = fill(task, "");
                    let node = &nodes_of(&source)[1];
                    let expected = if head.is_empty() {
                        (!refused).then(|| fill(plain, "\n"))
                    } else {
                        Some(fill(plain, ""))
                    };
                    assert_eq!(can_toggle(&source, node), expected.is_some(), "{source:?}");
                    let after = toggled(&source, &[node]);
                    assert_eq!(after, expected, "{source:?}");
                    if let Some(after) = after {
                        assert_eq!(names(&after), names(&source), "{after:?}");
                    }
                }
            }
        }
    }
}

// 名前が 2 行目の項目に付けると、2 行をつないだ 1 行になる。名前の中の印の形の字は、名前のまま
#[test]
fn adding_a_task_mark_joins_a_name_on_the_second_line() {
    let cases = [
        ("-\n  設計\n- z\n", "- [ ] 設計\n- z\n", "- 設計\n- z\n"),
        (
            "-\n  設計 #tag\n- z\n",
            "- [ ] 設計 \\#tag\n- z\n",
            "- 設計 \\#tag\n- z\n",
        ),
        (
            "-\n  設計\n  続き\n\n  - 子\n",
            "- [ ] 設計\n  続き\n\n  - 子\n",
            "- 設計\n  続き\n\n  - 子\n",
        ),
        ("- 1.\n     設計\n", "- 1. [ ] 設計\n", "- 1. 設計\n"),
    ];
    for (body, marked, bare) in cases {
        for head in [KEYED, ""] {
            let source = format!("{head}# R\n\n{body}");
            let node = &nodes_of(&source)[1];
            let after = toggled(&source, &[node]).expect("付けられる");
            assert_eq!(after, format!("{head}# R\n\n{marked}"));
            assert_eq!(names(&after), names(&source));
            let task = &nodes_of(&after)[1];
            assert_eq!(
                toggled(&after, &[task]),
                Some(format!("{head}# R\n\n{bare}"))
            );
        }
    }
    let source = format!("{KEYED}# R\n\n- #tag\n  設計\n- z\n");
    let after = toggled(&source, &[&named(&source, "設計")]).expect("付けられる");
    assert_eq!(after, format!("{KEYED}# R\n\n- [ ] 設計 #tag\n- z\n"));
    assert_eq!(named(&after, "設計").tags.len(), 1);
}

#[test]
fn several_items_are_marked_and_unmarked_at_once() {
    let source = "# R\n\n-\n  甲\n- 乙\n\n1. [ ] <div>丙</div>\n   > 詳細\n2. [x] 丁\n";
    let nodes = nodes_of(source);
    let marked = toggled(source, &[&nodes[1], &nodes[2]]).expect("付けられる");
    assert_eq!(
        marked,
        "# R\n\n- [ ] 甲\n- [ ] 乙\n\n1. [ ] <div>丙</div>\n   > 詳細\n2. [x] 丁\n"
    );
    let bare = toggled(source, &[&nodes[3], &nodes[4]]).expect("外せる");
    assert_eq!(
        bare,
        "# R\n\n-\n  甲\n- 乙\n\n1. <div>丙</div>\n\n   > 詳細\n2. 丁\n"
    );
}

// ---- 状態を進める ----

#[test]
fn toggle_task_changes_only_the_line_of_the_task() {
    let lines = [
        ("- [ ] A", "- [x] A"),
        ("1. [ ] A", "1. [x] A"),
        ("1) [ ]\tA", "1) [x]\tA"),
        ("- 1. [ ] A", "- 1. [x] A"),
        ("  * - 123456789. [ ] A", "  * - 123456789. [x] A"),
        ("- 1. [ ] A [ ] B", "- 1. [x] A [ ] B"),
        ("## [ ] A", "## [x] A"),
        ("[ ] A", "[x] A"),
    ];
    for (line, expected) in lines {
        for (before, after) in [("", ""), ("上\n", "\n下 [ ] C")] {
            let source = format!("{before}{line}{after}");
            let index = before.matches('\n').count() as f64;
            let result = toggle_task(&source, index, None).expect("進む");
            assert_eq!(
                (f64::from(result.line), result.text.as_str()),
                (index, expected)
            );
        }
    }
    let result = toggle_task("\u{feff}- [ ] A\n", 0.0, None).expect("進む");
    assert_eq!(result.text, "\u{feff}- [x] A");
    assert_eq!(toggle_task("- 1234567890. [ ] A", 0.0, None), None);
}

#[test]
fn replace_leading_mark_finds_the_icon_after_the_number_and_the_paragraph() {
    let icons = TaskIcons {
        todo: "<svg>T</svg>".to_string(),
        done: "<svg>D</svg>".to_string(),
        doing: "<svg>G</svg>".to_string(),
        canceled: "<svg>C</svg>".to_string(),
    };
    for head in [
        "",
        "1. ",
        "<p>",
        "\n<p data-lines=\"1,2\">",
        "<p data-lines=\"1,2\">12. ",
    ] {
        let html = format!("{head}<svg>T</svg> a <svg>x</svg>");
        assert_eq!(
            replace_leading_mark(&html, TaskState::Done, Some(&icons)),
            format!("{head}<svg>D</svg> a <svg>x</svg>")
        );
    }
    assert_eq!(
        replace_leading_mark("[ ] a", TaskState::Doing, None),
        "[/] a"
    );
    for html in [
        "a <svg>T</svg> b",
        "<div><svg>T</svg></div>",
        "1.<svg>T</svg>",
    ] {
        assert_eq!(
            replace_leading_mark(html, TaskState::Done, Some(&icons)),
            html
        );
    }
}
