// 編集のあとも、操作が触らないノードの親、並び、本文、詳細、リンク先、印、タスクの状態、折りたたみが変わらないことを、公開の関数だけで確かめる。
// - 操作は、原文の事情では断らない。読み方が変わる所は書き直して通す
// - 項目の外にある中身は、どの操作のあとも項目の外に残る。コードの字は、字下げの中の空白も含めて変わらない
// - 残るノードのリンクが使う参照の定義は、書いてあったノードを消しても動かしても効き続ける
use markdag_core::edit::{edit_source, inspect_node};
use markdag_core::parse::parse_document;
use markdag_core::types::OutlineNode;
use serde_json::{Value, json};

const KEYED: &str = "---\nmarkdag: {}\n---\n";

fn both(body: &str) -> [String; 2] {
    [format!("{KEYED}{body}"), body.to_string()]
}

fn nodes_of(source: &str) -> Vec<OutlineNode> {
    parse_document(source).nodes
}

// 開きの字から閉じの字までを除いたもの
fn without(html: &str, open: &str, close: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    while let Some(at) = rest.find(open) {
        out.push_str(&rest[..at]);
        let inside = &rest[at + open.len()..];
        rest = inside
            .find(close)
            .map_or("", |end| &inside[end + close.len()..]);
    }
    out + rest
}

// 比べる本文: 行の番号、段落を包む要素、コードの外の空白の数、詳細の印を除いたもの
fn body(html: &str) -> String {
    let html = without(html, " data-lines=\"", "\"");
    // 引用が詳細かは、markdag のキーを足すと変わる
    let html = html.replace(" class=\"mdag-details\"", "");
    let mut out = String::new();
    let mut rest = html.as_str();
    while !rest.is_empty() {
        let (text, code) = rest.split_at(rest.find("<pre").unwrap_or(rest.len()));
        let text = text.replace("<p>", " ").replace("</p>", " ");
        for word in text.split_whitespace() {
            out.push(' ');
            out.push_str(word);
        }
        let end = code
            .find("</pre>")
            .map_or(code.len(), |end| end + "</pre>".len());
        out.push(' ');
        out.push_str(&code[..end]);
        rest = &code[end..];
    }
    out.trim().to_string()
}

fn without_details(html: &str) -> String {
    let html = without(html, " data-lines=\"", "\"");
    without(
        &html,
        "<blockquote class=\"mdag-details\">",
        "</blockquote>",
    )
}

fn without_number(name: &str) -> &str {
    let rest = name.trim_start_matches(|c: char| c.is_ascii_digit());
    match rest.strip_prefix('.') {
        Some(rest) if rest.len() + 1 < name.len() => rest.trim_start(),
        _ => name,
    }
}

// 中身に skip のどれかを含むノードと、中身のないノードを除いた、残りのノードの中身 (文書の順)
fn rest(source: &str, skip: &[&str], with_details: bool) -> Vec<String> {
    let nodes = nodes_of(source);
    let is_skipped = |node: &OutlineNode| {
        // 番号だけの項目も、中身のないもの
        body(&node.html)
            .trim_end_matches('.')
            .chars()
            .all(|c| c.is_ascii_digit())
            || skip.iter().any(|name| node.html.contains(name))
    };
    nodes
        .iter()
        .filter(|node| !is_skipped(node))
        .map(|node| {
            let mut parent = node.parent.map(|id| &nodes[id as usize - 1]);
            while let Some(above) = parent.filter(|above| is_skipped(above)) {
                parent = above.parent.map(|id| &nodes[id as usize - 1]);
            }
            let content = if with_details {
                body(&node.html)
            } else {
                body(&without_details(&node.html))
            };
            let marks: Vec<String> = (node.tags.iter().map(|tag| format!("#{}", tag.key)))
                .chain(node.groups.iter().map(|name| format!("%{name}")))
                .chain(node.ref_id.iter().map(|id| format!("${id}")))
                .chain(node.task.iter().map(|task| format!("{:?}", task.state)))
                .chain((node.fold_hint != 0.0).then(|| format!("fold {}", node.fold_hint)))
                .collect();
            format!(
                "{} > {} {marks:?} {}",
                parent.map_or("", |parent| without_number(&parent.ref_text)),
                without_number(&node.ref_text),
                without_number(&content),
            )
        })
        .collect()
}

fn target_at(source: &str, index: usize) -> Value {
    let nodes = nodes_of(source);
    let node = &nodes[index];
    json!({ "id": node.id, "refText": node.ref_text })
}

#[track_caller]
fn at(source: &str, name: &str) -> Value {
    let nodes = nodes_of(source);
    let index = nodes
        .iter()
        .position(|node| node.ref_text == name)
        .unwrap_or_else(|| panic!("{name:?} のノードがある: {source:?}"));
    target_at(source, index)
}

fn run(source: &str, op: &Value) -> Value {
    let op = serde_json::from_value(op.clone()).expect("EditOp の JSON");
    serde_json::to_value(edit_source(source, &op)).expect("JSON にできる")
}

// 書き換えたあとの原文。差し替えは 1 つの列なので、取り消し 1 回で戻る
#[track_caller]
fn edited(source: &str, op: &Value) -> String {
    let result = run(source, op);
    assert_eq!(result["status"], "edited", "{source:?}\n{op}\n{result}");
    let mut lines: Vec<String> = source.split('\n').map(str::to_string).collect();
    for splice in result["splices"]
        .as_array()
        .expect("差し替えの列")
        .iter()
        .rev()
    {
        let start = splice["start"].as_u64().unwrap_or_default() as usize;
        let count = splice["deleteCount"].as_u64().unwrap_or_default() as usize;
        let written = splice["lines"].as_array().expect("書く行").iter();
        lines.splice(
            start..start + count,
            written.map(|line| line.as_str().unwrap_or_default().to_string()),
        );
    }
    lines.join("\n")
}

fn delete(targets: &[Value]) -> Value {
    json!({ "kind": "deleteNodes", "nodes": targets })
}

fn move_to(source: &str, name: &str, parent: &str) -> Value {
    json!({ "kind": "moveNode", "node": at(source, name), "parent": at(source, parent) })
}

fn toggle(target: &Value) -> Value {
    json!({ "kind": "toggleTaskMark", "nodes": [target] })
}

fn details(target: &Value, text: &str) -> Value {
    json!({ "kind": "setDetails", "node": target, "text": text })
}

// 相手のノードに当てられる操作の全部 (消す操作のほか)。書く名前は「新」
fn operations(target: &Value) -> Vec<Value> {
    vec![
        json!({ "kind": "renameNode", "node": target, "label": "新" }),
        json!({ "kind": "setTag", "nodes": [target], "key": "新", "value": null }),
        json!({ "kind": "groupNodes", "nodes": [target] }),
        toggle(target),
        details(target, "新"),
        json!({ "kind": "addChild", "parent": target, "label": "新" }),
        json!({ "kind": "addSibling", "node": target, "label": "新" }),
        json!({ "kind": "addSiblingBefore", "node": target, "label": "新" }),
    ]
}

// ---- 1. 詳細を足す項目のコード ----

#[test]
fn details_never_overwrite_the_lines_of_the_first_block() {
    for (body_text, kept) in [
        (
            "- ~~~\n  - child\n  > IMPORTANT\n  ~~~\n",
            "  - child\n  > IMPORTANT\n  ~~~\n",
        ),
        (
            "1. ```js\n   > IMPORTANT\n\n   1. child\n   ```\n",
            "   > IMPORTANT\n\n   1. child\n   ```\n",
        ),
        (
            "- ~~~\n  > IMPORTANT\n  ~~~\n  > old\n",
            "  > IMPORTANT\n  ~~~\n",
        ),
        ("- ~~~\n  > IMPORTANT\n", "  > IMPORTANT\n"),
        (
            "-     > IMPORTANT\n      - child\n",
            "> IMPORTANT\n      - child\n",
        ),
        ("- # IMPORTANT\n  text\n", "# IMPORTANT\n  text\n"),
        (
            "- <div>\n  > IMPORTANT\n  </div>\n",
            "<div>\n  > IMPORTANT\n  </div>\n",
        ),
        (
            "- | IMPORTANT |\n  | - |\n  | 1 |\n",
            "| IMPORTANT |\n  | - |\n  | 1 |\n",
        ),
    ] {
        let source = format!("# R\n{body_text}- B\n");
        for text in ["DETAIL", "DETAIL\n\n~~~\nsecond"] {
            let written = edited(&source, &details(&target_at(&source, 1), text));
            assert!(written.contains(kept), "{source:?} {written:?}");
            let facts = inspect_node(
                &written,
                &serde_json::from_value(target_at(&written, 1)).expect("NodeTarget の JSON"),
            )
            .expect("操作の相手");
            assert!(
                facts
                    .details
                    .as_deref()
                    .is_some_and(|found| found.ends_with(text)),
                "{written:?} {:?}",
                facts.details
            );
            // キーを足すと、段落のない項目は名前がなくなるので、中身だけを比べる。1 行目の引用は、詳細にも数える
            let contents = |source: &str| -> Vec<String> {
                let plain = |html: &str| html.replace(" class=\"mdag-details\"", "");
                let nodes = nodes_of(source).into_iter();
                nodes.map(|node| body(&plain(&node.html))).collect()
            };
            let (before, after) = (
                contents(&source.replace("  > old\n", "")),
                contents(&written),
            );
            assert_eq!(after.len(), before.len(), "{source:?} {written:?}");
            for (after, before) in after.iter().zip(&before) {
                assert!(
                    after.starts_with(before),
                    "{source:?} {written:?}\n{after}\n{before}"
                );
            }
        }
    }
}

#[test]
fn details_of_an_item_that_starts_with_a_quote_replace_the_rest_of_the_quote() {
    // 1 行目の引用は、キーを足すと書いたままの文字になる。2 行目からは、書き換える前も詳細として入力に出る
    for (body_text, before, expected) in [
        ("- > a\n", None, "- > a\n  > DETAIL\n"),
        ("- > a\n  > b\n", Some("b"), "- > a\n  > DETAIL\n"),
    ] {
        let source = format!("# R\n{body_text}- B\n");
        let node = target_at(&source, 1);
        let target = serde_json::from_value(node.clone()).expect("NodeTarget の JSON");
        let facts = inspect_node(&source, &target).expect("操作の相手");
        assert_eq!(facts.details.as_deref(), before);
        let written = edited(&source, &details(&node, "DETAIL"));
        assert!(
            written
                .replace("    >", "  >")
                .ends_with(&format!("# R\n{expected}- B\n")),
            "{written:?}"
        );
    }
}

// ---- 2. 空の項目の下に続く、項目の外の中身 ----

#[test]
fn what_follows_an_empty_item_stays_outside_of_it() {
    let below = [
        "\n  | a | b |\n  | - | - |\n",
        "\n      code\n        deep\n",
        "\n       five\n\n      code\n",
        "\n  ~~~\n  code\n    deep\n  ~~~\n",
        "\n   ~~~\n   code\n\n     deep\n   ~~~\n",
        "\n  1. B\n     - C\n",
        "\n  text\n  more\n",
        "\n  > quote\n  > more\n",
        "\n  ![i](i.png)\n",
        "\n  text\n\n  | a |\n  | - |\n\n  1. B\n",
        "\n\n  | a |\n  | - |\n",
    ];
    for below in below {
        for body_text in [
            format!("# R\n\n- A\n-\n{below}"),
            format!("# R\n\n- A\n-\n{below}\n## S\n\n- D\n"),
            format!(
                "# R\n\n- P\n  - A\n  -\n{}- Q\n",
                below.replace("\n ", "\n   ")
            ),
            format!("# R\n\n1. A\n2.\n{}", below.replace("\n ", "\n  ")),
        ] {
            for source in both(&body_text) {
                let nodes = nodes_of(&source);
                let Some(index) = nodes.iter().position(|node| {
                    matches!(node.html.trim(), "" | "2." | "<p>2.</p>") && node.lines.is_some()
                }) else {
                    panic!("空の項目がある: {source:?}");
                };
                let empty = target_at(&source, index);
                let skip = ["新"];
                let expected = rest(&source, &skip, true);
                for op in operations(&empty)
                    .iter()
                    .chain([&delete(std::slice::from_ref(&empty))])
                {
                    // 名前のない項目は、タスクにできない
                    if op["kind"] == "toggleTaskMark" {
                        let result = run(&source, op);
                        let code = result["reason"]["code"].as_str().unwrap_or_default();
                        assert!(["empty-name", "marker-line"].contains(&code), "{result}");
                        continue;
                    }
                    let written = edited(&source, op);
                    assert_eq!(
                        rest(&written, &skip, true),
                        expected,
                        "{source:?}\n{op}\n{written:?}"
                    );
                }
            }
        }
    }
}

// ---- 3. 切り口の上と下 ----

#[test]
fn blocks_above_and_below_a_cut_stay_apart() {
    for (body_text, index) in [
        ("# R\n- A\n~~~\nY\n~~~\n続き\n", 2),
        ("# R\n- A\n- B\n  ~~~\n  Y\n  ~~~\n続き\n- C\n", 2),
        ("# R\n- A\n- B\n  | Y |\n  | - |\n続き\n", 2),
        ("# R\n| t |\n| - |\n~~~\nY\n~~~\n続き\n", 2),
        ("# R\n- A\n  > q\n- B\n  ~~~\n  Y\n  ~~~\n続き\n", 2),
        ("# R\n- A\n  - B\n    ~~~\n    Y\n    ~~~\n  続き\n- C\n", 2),
        ("# R\n- A\n~~~\nY\n~~~\n===\n- C\n", 2),
        ("# R\n- A\n~~~\nY\n~~~\n| t |\n| - |\n", 2),
        ("# R\n- A\n~~~\nY\n~~~\n    code\n", 2),
    ] {
        for source in both(body_text) {
            let expected: Vec<String> = {
                let mut all = rest(&source, &[], true);
                all.remove(index);
                all
            };
            let gone = target_at(&source, index);
            let written = edited(&source, &delete(std::slice::from_ref(&gone)));
            assert_eq!(
                rest(&written, &[], true),
                expected,
                "{source:?} {written:?}"
            );
            let source = format!("{source}\n## S\n");
            let op = json!({ "kind": "moveNode", "node": gone, "parent": at(&source, "S") });
            let written = edited(&source, &op);
            let mut found = rest(&written, &[], true);
            let moved = found.pop();
            let section = found.pop();
            assert_eq!(section.as_deref(), Some("R > S [] S"), "{written:?}");
            assert!(
                moved.is_some_and(|moved| moved.starts_with("S > ")),
                "{written:?}"
            );
            assert_eq!(found, expected, "{source:?} {written:?}");
        }
    }
}

// ---- 4. 空行のあるリストの折りたたみのコメント ----

#[test]
fn fold_comments_read_the_same_with_and_without_blank_lines_between_items() {
    for comment in ["<!-- markdag: fold -->", "<!-- markdag: foldAll -->"] {
        for form in [
            "- A C\n  - x\nG- B\n",
            "1. A C\n   - x\nG2. B\n",
            "- 1. A C\n     - x\nG- B\n",
            "- [ ] A C\n  - x\nG- B\n",
            "- A C %g\n  - x\nG- B\n",
            "- A\n  続き C\n  - x\nG- B\n",
            "- A\n  C\n  - x\nG- B\n",
            "- A\n  ~~~\n  y\n  ~~~\n  続き C\n  - x\nG- B\n",
            "- A\n  - x\n  ~~~\n  y\n  ~~~\n  C\nG- B\n",
            "- A C 続き\n  - x\nG- B\n",
        ] {
            for source in both(&format!("# R\n\n{}", form.replace('C', comment))) {
                let tight = rest(&source.replace('G', ""), &[], true);
                assert!(tight.iter().any(|node| node.contains("fold ")), "{tight:?}");
                assert_eq!(
                    rest(&source.replace('G', "\n"), &[], true),
                    tight,
                    "{source:?}"
                );
            }
        }
    }
}

#[test]
fn fold_comments_stay_when_a_list_gets_blank_lines() {
    let fold = "<!-- markdag: fold -->";
    for source in both(&format!("# R\n- [r]: /here\n  A\n- B {fold}\n  - C\n")) {
        let written = edited(&source, &toggle(&at(&source, "A")));
        let folded = nodes_of(&written);
        let folded = folded.iter().find(|node| node.ref_text == "B").expect("B");
        assert_eq!(folded.fold_hint, 1.0, "{written:?}");
    }
    for source in both(&format!("# R\n\n- B {fold}\n  - C\n\n- D\n")) {
        let mut ops = operations(&at(&source, "B"))[..5].to_vec();
        // 名前の入力の初めの値は、コメントも含む
        ops[0]["label"] = json!(format!("新 {fold}"));
        for op in &ops {
            let written = edited(&source, op);
            assert!(written.contains(fold), "{op} {written:?}");
            assert_eq!(nodes_of(&written)[1].fold_hint, 1.0, "{op} {written:?}");
        }
    }
}

// ---- 5、6. 参照の定義 ----

#[test]
fn definitions_used_by_the_rest_stay_when_their_node_is_deleted() {
    for body_text in [
        "# R\n- [r]: /one\n  S\n- B\n  > [link][r]\n",
        "# R\n- [r]: /one\n  S\n- B [link][r]\n",
        "# R\n- 1. [r]: /one\n     S\n- B [link][r]\n",
        "# R\n- P\n  - [r]: /one\n    S\n- B [link][r]\n",
        "# R\n- P\n  - [r]: /one\n    S\n  - T\n- B [link][r]\n",
        "# R\n- [r]:\n  /one\n  'title'\n  S\n- B [link][r]\n",
        "# R\n\n- S\n\n  [r]: /one\n\n- B [link][r]\n",
        "# R\n\n- S\n  - x\n\n    [r]: /one\n\n- B [link][r]\n",
        "# R\n\n- S\n\n  > [r]: /one\n\n- B [link][r]\n",
        "# R\n\n## S\n\n[r]: /one\n\n- A\n\n## T\n\n- B [link][r]\n",
        "# R\n\n## S\n\n[r]: /one\n[q]: /two\n\n## T\n\n- B [link][r] [q]\n",
        "# R\n\n## S\n\ntext\n\n[r]: /one\n\n## T\n\n- B [link][r]\n",
        "# R\n- [r]: /one\n  S\n- [r]: /two\n  C\n- B [link][r]\n",
        "# R\n- B ![link][r]\n- [r]: /one\n  S\n",
        "# R\n- B [r]\n- [R]: /one\n  S\n",
    ] {
        for source in both(body_text) {
            let expected: Vec<String> = rest(&source, &["/none"], true)
                .into_iter()
                .filter(|node| {
                    !["S", "x", "A"].iter().any(|name| {
                        node.split(" > ")
                            .nth(1)
                            .is_some_and(|node| node.starts_with(&format!("{name} ")))
                    })
                })
                .collect();
            let name = nodes_of(&source).into_iter().map(|node| node.ref_text);
            let name = name
                .into_iter()
                .find(|name| without_number(name) == "S")
                .expect("S");
            let written = edited(&source, &delete(&[at(&source, &name)]));
            assert_eq!(
                rest(&written, &[], true),
                expected,
                "{source:?} {written:?}"
            );
        }
    }
}

#[test]
fn unused_definitions_go_with_their_node() {
    for (body_text, expected) in [
        ("# R\n- [r]: /one\n  S\n- B\n", "# R\n- B\n"),
        (
            "# R\n\n## S\n\n[r]: /one\n\n- A\n\n## T\n\n- B\n",
            "# R\n\n## T\n\n- B\n",
        ),
        // 後ろの同じ名前の定義は、残るリンクに使われていない
        (
            "# R\n- [r]: /one\n  A\n- [r]: /two\n  S\n- B [r]\n",
            "# R\n- [r]: /one\n  A\n- B [r]\n",
        ),
    ] {
        for source in both(body_text) {
            let written = edited(&source, &delete(&[at(&source, "S")]));
            assert!(written.ends_with(expected), "{source:?} {written:?}");
        }
    }
}

#[test]
fn moving_a_node_keeps_where_the_other_links_go() {
    for (body_text, name, parent) in [
        (
            "# H\n\n- [x]: /first\n  A\n\n- [x]: /second\n  B\n\n- [Other][x]\n",
            "A",
            "B",
        ),
        (
            "# H\n\n- [x]: /first\n  A [x]\n\n- [x]: /second\n  B\n\n- [Other][x]\n",
            "A",
            "B",
        ),
        (
            "# H\n\n- C\n\n- [x]: /first\n  D\n\n- [x]: /second\n  A\n\n- [Other][x]\n",
            "A",
            "C",
        ),
        (
            "# H\n\n## A\n\n[x]: /first\n\n- a\n\n## B\n\n[x]: /second\n\n- [Other][x]\n",
            "A",
            "B",
        ),
        (
            "# H\n\n- [x]: /first\n  A\n\n- B\n\n- [Other][x]\n",
            "A",
            "B",
        ),
        (
            "# H\n- [x]: /first\n  [y]: /only\n  A\n- [x]: /second\n  B\n- [Other][x] [y]\n",
            "A",
            "B",
        ),
    ] {
        for source in both(body_text) {
            let moved = |lines: Vec<String>| -> Vec<String> {
                let mut lines: Vec<String> = lines
                    .iter()
                    .filter_map(|line| line.split_once(" > ").map(|(_, node)| node.to_string()))
                    .collect();
                lines.sort();
                lines
            };
            let full = |name: &str| {
                let mut nodes = nodes_of(&source).into_iter();
                let node = nodes.find(|node| node.ref_text.starts_with(name));
                node.expect("ノード").ref_text
            };
            let written = edited(&source, &move_to(&source, &full(name), &full(parent)));
            assert_eq!(
                moved(rest(&written, &[], true)),
                moved(rest(&source, &[], true)),
                "{source:?} {written:?}"
            );
            let nodes = nodes_of(&written);
            let node = nodes
                .iter()
                .find(|node| node.ref_text.starts_with(name))
                .expect("動かしたノード");
            let above = node
                .parent
                .map(|id| nodes[id as usize - 1].ref_text.clone());
            assert_eq!(above.as_deref(), Some(parent), "{written:?}");
        }
    }
}

// ---- 7、8. 名前の前の参照の定義 ----

#[test]
fn definitions_over_two_lines_are_never_the_name() {
    for definition in [
        "[y]:\n===",
        "[y]:\n---",
        "[y]:\n/u\n'title'",
        "[y]:\n-",
        "[y]:\n#h",
    ] {
        let lines: Vec<String> = definition.lines().map(str::to_string).collect();
        let body_text = format!("# R\n- {}\n  Link\n- [linked][y]\n", lines.join("\n"));
        let indented = format!("# R\n- {}\n  Link\n- [linked][y]\n", lines.join("\n  "));
        for source in both(&body_text).into_iter().chain(both(&indented)) {
            let nodes = nodes_of(&source);
            if nodes.get(1).is_none_or(|node| node.ref_text != "Link") {
                // 字下げのない `-` などは、定義の続きでなく別のブロックに読まれる
                continue;
            }
            let link = at(&source, "Link");
            let facts = inspect_node(
                &source,
                &serde_json::from_value(link.clone()).expect("NodeTarget の JSON"),
            )
            .expect("操作の相手");
            assert_eq!(facts.label, "Link", "{source:?}");
            let expected = rest(&source, &["Link", "新"], true);
            for op in operations(&link) {
                let written = edited(&source, &op);
                assert_eq!(
                    rest(&written, &["Link", "新"], true),
                    expected,
                    "{source:?}\n{op}\n{written:?}"
                );
                assert_eq!(
                    nodes_of(&written)
                        .iter()
                        .filter(|node| node.html.contains("Link"))
                        .count(),
                    usize::from(op["kind"] != "renameNode"),
                    "{written:?}"
                );
            }
        }
    }
}

#[test]
fn the_gap_after_a_marker_stays_when_a_mark_is_written_above_definitions() {
    let source = format!("{KEYED}# R\n-   [r]: /url\n    A\n  - [B][r]\n");
    let written = edited(&source, &toggle(&at(&source, "A")));
    assert_eq!(
        rest(&written, &["A"], true),
        rest(&source, &["A"], true),
        "{written:?}"
    );
    assert!(written.contains("-   [ ] A\n"), "{written:?}");
}

// ---- 9. 末尾に改行のない文書 ----

#[test]
fn every_item_below_the_frontmatter_can_be_deleted_without_a_last_newline() {
    for (source, expected) in [
        ("- A\n- B", ""),
        ("- A\n- B\n", ""),
        ("\n- A\n- B", ""),
        ("# R\n- A\n- B", "# R"),
    ] {
        for carriage in ["\n", "\r\n"] {
            let source = format!("{KEYED}{source}").replace('\n', carriage);
            let written = edited(&source, &delete(&[at(&source, "A"), at(&source, "B")]));
            assert!(
                written.starts_with(&KEYED.replace('\n', carriage)),
                "{source:?} {written:?}"
            );
            assert_eq!(
                written
                    .replace("\r\n", "\n")
                    .trim_start_matches(KEYED)
                    .trim(),
                expected,
                "{source:?}"
            );
            assert!(parse_document(&written).extracted, "{written:?}");
        }
    }
}

// ---- 10. 外側の項目に残る段落 ----

#[test]
fn text_left_in_an_outer_item_reads_the_same_on_the_marker_line() {
    for left in [
        "B <b>used</b>",
        "B <!-- memo -->",
        "<b>B</b> used",
        "B <!-- markdag: fold -->",
        "B %g",
        "B\n  <b>used</b>",
        "B `code` **b**",
    ] {
        for source in both(&format!("# R\n- 1. A\n\n  {left}\n- C\n")) {
            let content = |source: &str| -> Vec<String> {
                nodes_of(source)
                    .iter()
                    .map(|node| body(&node.html))
                    .collect()
            };
            let read = content(&source);
            let written = edited(&source, &delete(&[at(&source, "1. A")]));
            assert_eq!(
                content(&written),
                [&read[0], &read[1], &read[3]].map(String::clone),
                "{source:?} {written:?}"
            );
        }
    }
}

// ---- 11. 題だけの文書 ----

#[test]
fn nodes_are_added_below_a_heading_when_a_document_has_only_a_title() {
    // 題の 1 行目が名前になる。書いた見出しは、図に出ていた字の全部が名前になる
    for (head, title) in [
        ("title: Plan", "Plan"),
        ("title: Plan\nmarkdag: {}", "Plan"),
        ("title: '# Plan #'\nmarkdag: {}", "# Plan #"),
        ("title: '[ ] *Plan* %g'\nmarkdag: {}", "[ ] *Plan* %g"),
        ("title: 1. Plan $id", "1. Plan $id"),
        ("title: '> R&D'\nmarkdag: {}", "> R&D"),
        ("title: '&'", "&"),
        ("title: '<b>Plan</b>'\nmarkdag: {}", "Plan"),
        ("title: ' Plan <br> A'\nmarkdag: {}", "Plan"),
        ("title: '<div>'", "<div>"),
        ("title: '<https://a.example>'", "<https://a.example>"),
        ("title: |\n  Plan\n  - A\nmarkdag: {}", "Plan - A"),
    ] {
        for below in ["", "\n", "\ntext\n"] {
            let source = format!("---\n{head}\n---\n{below}");
            let root = target_at(&source, 0);
            for op in [
                json!({ "kind": "addChild", "parent": root, "label": "新" }),
                json!({ "kind": "addSibling", "node": root, "label": "新" }),
                json!({ "kind": "addSiblingBefore", "node": root, "label": "新" }),
            ] {
                let written = edited(&source, &op);
                let nodes = nodes_of(&written);
                let names: Vec<&str> = nodes.iter().map(|node| node.ref_text.as_str()).collect();
                assert_eq!(names, [title, "新"], "{written:?}");
                let named = title.strip_suffix(" - A").unwrap_or(title);
                assert_eq!(nodes_of(&source)[0].ref_text, named, "{source:?}");
                assert!(
                    nodes[0].tags.is_empty() && nodes[0].groups.is_empty(),
                    "{written:?}"
                );
                assert!(
                    nodes[0].task.is_none() && nodes[0].ref_id.is_none(),
                    "{written:?}"
                );
                assert!(
                    written.starts_with(&source.trim_end().to_string()),
                    "{written:?}"
                );
            }
        }
    }
}

// 閉じの `---` のあとに改行がないと、frontmatter でなく区切り線と見出しに読まれる。あとに行を足しても、同じに読まれる
#[test]
fn nodes_are_added_when_the_last_line_is_a_rule_without_a_newline() {
    for head in ["title: Plan", "title: Plan\nmarkdag: {}", "A\n\n- b\n\nC"] {
        for eol in ["\n", "\r\n"] {
            let source = format!("---\n{head}\n---").replace('\n', eol);
            let names = |source: &str| -> Vec<String> {
                let nodes = nodes_of(source).into_iter();
                nodes.map(|node| node.ref_text).collect()
            };
            let root = target_at(&source, 0);
            let written = edited(
                &source,
                &json!({ "kind": "addChild", "parent": root, "label": "新" }),
            );
            let mut expected = names(&source);
            expected.push("新".to_string());
            assert_eq!(names(&written), expected, "{written:?}");
            assert_eq!(
                written
                    .split(eol)
                    .skip(1)
                    .take(head.split('\n').count())
                    .collect::<Vec<_>>(),
                head.split('\n').collect::<Vec<_>>(),
                "{written:?}"
            );
        }
    }
}

// ---- 12. 囲みの閉じ ----

#[test]
fn marks_are_read_outside_of_code_only() {
    let source = format!("{KEYED}# R\n~~~~\n~~~\n- S %hidden\n~~~~\n## %g\n- A\n- B\n");
    let nodes = nodes_of(&source);
    assert!(nodes[1].html.contains("- S %hidden"), "{:?}", nodes[1].html);
    let grouped = nodes
        .iter()
        .find(|node| node.ref_text.is_empty() && !node.groups.is_empty());
    assert_eq!(
        grouped.map(|node| node.groups.clone()),
        Some(vec!["g".to_string()])
    );
    for (code, inside) in [
        ("~~~\n```\n- S %hidden\n~~~\n", "- S %hidden"),
        ("```\n```js\n- S %hidden\n```\n", "- S %hidden"),
        ("````\n```\n- S %hidden\n`````\n", "- S %hidden"),
        ("- x\n  ```\n  - S %hidden\n", "- S %hidden"),
    ] {
        let source = format!("{KEYED}# R\n{code}\n## T %g\n- A\n");
        let nodes = nodes_of(&source);
        assert!(
            nodes.iter().any(|node| node.html.contains(inside)),
            "{source:?}"
        );
        let marked = nodes.iter().find(|node| node.ref_text == "T").expect("T");
        assert_eq!(marked.groups, ["g"], "{source:?}");
    }
}

// ---- 乱数の文書で見つかった形 ----

// (原文、操作、書き換えた原文)。原文はどれも markdag のキーを持つ文書の、frontmatter のあと
#[test]
fn shapes_found_in_random_documents_are_rewritten_as_expected() {
    let node = |id: u32, name: &str| json!({ "id": id, "refText": name });
    let to =
        |node: Value, parent: Value| json!({ "kind": "moveNode", "node": node, "parent": parent });
    let rename = |node: Value| json!({ "kind": "renameNode", "node": node, "label": "新" });
    for (source, op, expected) in [
        // 参照の定義だけの項目の名前は、定義の下に書く
        (
            "# R\n- [r]: /x\n- [a][r]\n",
            rename(node(2, "")),
            "# R\n- [r]: /x\n  新\n- [a][r]\n",
        ),
        (
            "# R\n- [r]:\n  /x\n- [a][r]\n",
            rename(node(2, "")),
            "# R\n- [r]:\n  /x\n  新\n- [a][r]\n",
        ),
        // 定義の下の名前に、折りたたみのコメントがある
        (
            "# R\n- [r]: /x\n  A <!-- markdag: foldAll -->\n- B\n",
            toggle(&node(2, "A")),
            "# R\n- [ ] A <!-- markdag: foldAll -->\n\n  [r]: /x\n- B\n",
        ),
        // 改行で終わらない文書の終わりの番号だけの行は、項目に読まれない
        ("# R\n9.\n\n   ~~~", delete(&[node(3, "")]), "# R\n9.\n"),
        // 項目の下の字下げのコードは、上の項目に入らないよう、囲みで書く。印の形の字も、コードの字のまま
        (
            "# R\n- a\n-\n\n      - x %g\n",
            delete(&[node(3, "")]),
            "# R\n- a\n\n```\n  - x %g\n```\n",
        ),
        // 字下げした表は、移した先のリストの項目に入らないよう、字下げを除く
        (
            "# R\n## T\n- a\n\n## U\n  | t |\n  | - |\n",
            to(node(5, ""), node(2, "T")),
            "# R\n## T\n- a\n\n| t |\n| - |\n\n## U\n",
        ),
        // 番号だけの行を `-` にすると、すぐ上の段落の下線に読まれるので、空行をはさむ
        (
            "# R\n## T\n- b\n\n## U\n1. a\n2.\n   ~~~\n   x\n   ~~~\n",
            to(node(6, ""), node(3, "b")),
            "# R\n## T\n- b\n\n    -\n      ~~~\n      x\n      ~~~\n\n## U\n1. a\n",
        ),
    ] {
        let source = format!("{KEYED}{source}");
        assert_eq!(
            edited(&source, &op),
            format!("{KEYED}{expected}"),
            "{source:?}"
        );
    }
}

#[test]
fn an_item_with_only_definitions_has_an_empty_name() {
    for source in both("# R\n- [r]: /x\n- [a][r]\n") {
        let target = serde_json::from_value(target_at(&source, 1)).expect("NodeTarget の JSON");
        let facts = inspect_node(&source, &target).expect("操作の相手");
        assert_eq!(facts.label, "");
        let same = json!({ "kind": "renameNode", "node": target_at(&source, 1), "label": "" });
        assert_eq!(run(&source, &same)["status"], "unchanged");
    }
}

#[test]
fn details_keep_code_that_starts_after_three_markers() {
    // 印だけにすると区切り線に読まれる並び
    let source = "# R\n\n- - - ~~~\n      > t1\n      ~~~\n    - b\n";
    let written = edited(source, &details(&target_at(source, 1), "DETAIL"));
    assert_eq!(
        written,
        "---\nmarkdag:\n---\n\n# R\n\n-\n  -\n    -\n      ~~~\n      > t1\n      ~~~\n\n      > DETAIL\n    - b\n"
    );
}

#[test]
fn a_numbered_item_with_only_code_can_be_moved_under_a_bullet() {
    // キーのない文書では、番号がなくなるとコードの字が名前になる
    let source = "# R\n- b\n  - c\n- d\n\n## U\n1. a\n2. ~~~\n   x\n   ~~~\n";
    let numbered = nodes_of(source).pop().expect("番号付きの項目");
    let op = json!({
        "kind": "moveNode",
        "node": { "id": numbered.id, "refText": numbered.ref_text },
        "parent": at(source, "b"),
    });
    assert_eq!(
        edited(source, &op),
        "# R\n- b\n  - c\n  - ~~~\n    x\n    ~~~\n- d\n\n## U\n1. a\n"
    );
}

#[test]
fn a_child_under_an_html_block_starts_after_a_blank_line() {
    // HTML のブロックは空行まで続くので、すぐ下に書いた項目は HTML の字になる
    let below_name = "# R\n1. a\n   <div>b</div>\n";
    let [keyed, plain] = both(below_name);
    let only_html = "# R\n- <div>a</div>\n- b\n";
    for (source, expected) in [
        (keyed.as_str(), format!("{keyed}\n    - N\n")),
        (plain.as_str(), format!("{plain}\n    - N\n")),
        (
            only_html,
            "# R\n- <div>a</div>\n\n    - N\n- b\n".to_string(),
        ),
    ] {
        let op = json!({ "kind": "addChild", "parent": target_at(source, 1), "label": "N" });
        assert_eq!(edited(source, &op), expected);
    }
}

#[test]
fn details_go_between_the_name_and_an_html_comment() {
    let source = format!("{KEYED}# R\n- a\n  <!-- c -->\n");
    assert_eq!(
        edited(&source, &details(&target_at(&source, 1), "D")),
        format!("{KEYED}# R\n- a\n    > D\n  <!-- c -->\n")
    );
}

#[test]
fn marks_below_a_table_are_read() {
    // 表のすぐ下では、1 以外の番号からも項目が始まる
    let source = format!("{KEYED}# R\n| a |\n| - |\n2. b\n   ~~~\n   #x:y\n   ~~~\n3. c #k:v\n");
    let last = nodes_of(&source).pop().expect("最後の項目");
    assert_eq!(last.ref_text, "3. c");
    assert_eq!(last.tags.len(), 1);
}

#[test]
fn removing_details_right_below_a_bare_marker_pulls_the_content_up() {
    // 印だけの行の次が空行だと、続く中身は項目の外に出る
    for content in ["```js\n  x\n  ```", "p", "# h", "| a |\n  | - |"] {
        let source = format!("{KEYED}# R\n-\n  > q\n\n  {content}\n");
        assert_eq!(
            edited(&source, &details(&target_at(&source, 1), "")),
            format!("{KEYED}# R\n-\n  {content}\n")
        );
    }
}

#[test]
fn a_title_that_names_an_empty_heading_or_item_is_written_there() {
    // 1 行目に何もない見出しと項目がただ 1 つのとき、題が名前になる
    for (source, expected) in [("#\n", "# T\n\n## N\n"), ("-\n", "- T\n    - N\n")] {
        let title = |body: &str| format!("---\ntitle: T\n---\n{body}");
        let source = title(source);
        let op = json!({ "kind": "addChild", "parent": target_at(&source, 0), "label": "N" });
        assert_eq!(edited(&source, &op), title(expected));
    }
    let source = "---\ntitle: T\n---\n-\n";
    let op = json!({ "kind": "renameNode", "node": target_at(source, 0), "label": "M" });
    assert_eq!(edited(source, &op), "---\ntitle: T\n---\n- M\n");
}

#[test]
fn items_with_a_wide_gap_after_the_marker_keep_their_parts() {
    for (source, op_of, expected) in [
        // キーのある文書は、広い空白のあとも文字に読む。子は、コードの字下げの 4 桁を除いた内容の桁に書く
        (
            format!("{KEYED}# R\n-        a\n- b\n"),
            [2, 1],
            format!("{KEYED}# R\n-        a\n     - b\n"),
        ),
        // キーのない文書は、字下げのコードに読む。1 行目の空白はそのまま残す
        (
            "# R\n- b\n-       a\n      c\n".to_string(),
            [2, 1],
            "# R\n- b\n    -       a\n          c\n".to_string(),
        ),
        // 字下げが深いので名前の続きに読まれる印の行は、移した先でも続きのまま
        (
            format!("{KEYED}# R\n9.   a\n    - c\n+ b\n"),
            [1, 2],
            format!("{KEYED}# R\n+ b\n    - a\n          - c\n"),
        ),
    ] {
        let [node, parent] = op_of.map(|index| target_at(&source, index));
        let op = json!({ "kind": "moveNode", "node": node, "parent": parent });
        assert_eq!(edited(&source, &op), expected);
    }
}
