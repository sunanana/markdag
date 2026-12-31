// タグの値のリンク (`#k:[表示](URL)`) を書き換える決まり。どの操作でも、触っていないリンクの字は 1 文字も変わらず、
// 文字として渡した値はリンクに化けない。編集のパネルから解析の結果をそのまま渡す欄 (replace、input、exact、written、tag) は、
// 省けば 0.17.0 と同じに書く
use markdag_core::edit::{edit_source, inspect_node};
use markdag_core::parse::parse_document;
use markdag_core::types::{EditOp, NodeTarget, OutlineNode};
use regex::Regex;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const MD: &str = "---\nmarkdag:\n---\n";
// priority は値を 1 つしか持てない
const PRIORITY: &str = "---\nmarkdag:\n    tags:\n        keys:\n            priority:\n                type: string\n---\n";
const LINKS: &str = r#"#pr:[PR 12](https://a.b/x_(1) "題 #1"),[x\]](<y z>),https://c.d/e"#;

// ---- 入出力の補助 ----

fn node_of(source: &str, id: u32) -> OutlineNode {
    let mut nodes = parse_document(source).nodes.into_iter();
    nodes
        .find(|node| node.id == id)
        .unwrap_or_else(|| panic!("id {id} のノードがある: {source:?}"))
}

fn target(source: &str, id: u32) -> Value {
    json!({ "id": id, "refText": node_of(source, id).ref_text })
}

fn run(source: &str, op: Value) -> Value {
    let op: EditOp = serde_json::from_value(op).expect("EditOp の JSON");
    serde_json::to_value(edit_source(source, &op)).expect("JSON にできる")
}

// 包みの写し: splices を後ろから原文の行に当てる
fn applied(source: &str, result: &Value) -> String {
    assert_eq!(
        result["status"], "edited",
        "書き換えるはず: {result}\n{source}"
    );
    let mut lines: Vec<String> = source.split('\n').map(str::to_string).collect();
    let splices = result["splices"].as_array().expect("splices は配列");
    for splice in splices.iter().rev() {
        let start = splice["start"].as_u64().expect("start は数") as usize;
        let count = splice["deleteCount"].as_u64().expect("deleteCount は数") as usize;
        let written: Vec<String> =
            serde_json::from_value(splice["lines"].clone()).expect("lines は文字の配列");
        lines.splice(start..start + count, written);
    }
    lines.join("\n")
}

fn assert_reason(result: &Value, status: &str, code: &str) {
    assert_eq!(result["status"], status, "{result}");
    assert_eq!(result["reason"]["code"], code, "{result}");
}

// 2 番の項目が n、3 番が z の文書
fn doc(head: &str, marks: &str) -> String {
    format!("{head}# R\n- n {marks}\n- z\n")
}

fn item_line(source: &str) -> String {
    let found = source.split('\n').find(|line| line.starts_with("- n"));
    found.unwrap_or_default().to_string()
}

// 操作の JSON に、選んだノード ids を入れて当てる
fn op_on(source: &str, ids: &[u32], mut op: Value) -> Value {
    op["nodes"] = ids.iter().map(|id| target(source, *id)).collect();
    run(source, op)
}

fn tag_ref(key: &str, value: Option<&str>, written: Option<&str>) -> Value {
    let mut tag = json!({ "key": key, "value": value });
    if let Some(written) = written {
        tag["written"] = json!(written);
    }
    tag
}

// パネルで直す前のタグ old を、欄に打った key と value で決める
fn replace(source: &str, ids: &[u32], old: &Value, key: &str, value: Option<&str>) -> Value {
    op_on(
        source,
        ids,
        json!({ "kind": "setTag", "key": key, "value": value, "replaceKey": null, "replace": old, "input": true }),
    )
}

fn set_tag(source: &str, key: &str, value: Option<&str>, input: Option<bool>) -> Value {
    let mut op = json!({ "kind": "setTag", "key": key, "value": value, "replaceKey": null });
    if let Some(input) = input {
        op["input"] = json!(input);
    }
    op_on(source, &[2], op)
}

fn toggle_exactly(source: &str, key: &str, value: Option<&str>, written: Option<&str>) -> Value {
    let mut op = json!({ "kind": "toggleTag", "key": key, "value": value, "exact": true });
    if let Some(written) = written {
        op["written"] = json!(written);
    }
    op_on(source, &[2], op)
}

fn remove_exactly(source: &str, ids: &[u32], tag: &Value) -> Value {
    op_on(
        source,
        ids,
        json!({ "kind": "removeTag", "key": "使わない", "tag": tag }),
    )
}

// ノードのタグ: キーと、値ごとの (文字、`[表示](URL)` と書いた字)
type Row = (String, Vec<(String, Option<String>)>);

fn rows(source: &str, id: u32) -> Vec<Row> {
    let node = node_of(source, id);
    let tags = node.tags.iter().map(|tag| {
        let written = |index: usize| {
            let link = tag.links.iter().find(|link| link.index as usize == index)?;
            link.written.clone()
        };
        let values = tag.values.iter().enumerate();
        let values = values.map(|(index, value)| (value.clone(), written(index)));
        (tag.key.clone(), values.collect())
    });
    tags.collect()
}

fn row(key: &str, values: &[(&str, Option<&str>)]) -> Row {
    let values = values.iter();
    let values = values.map(|(value, written)| (value.to_string(), written.map(str::to_string)));
    (key.to_string(), values.collect())
}

fn label_of(source: &str, id: u32) -> String {
    let target: NodeTarget = serde_json::from_value(target(source, id)).expect("NodeTarget");
    let found = inspect_node(source, &target).expect("ノードがある");
    serde_json::to_value(found).expect("JSON にできる")["label"]
        .as_str()
        .expect("label は文字")
        .to_string()
}

// ---- setTag の replace ----

#[test]
fn replace_changes_only_the_value_it_points_at() {
    let alice = "[alice](https://a.b/x)";
    let (one, two) = ("[PR](https://a.b/1)", "[PR](https://a.b/2)");
    let pr = "[PR 12](u)";
    // (前の印、直すタグ、欄のキー、欄の値、後の印)
    let cases: &[(&str, Value, &str, Option<&str>, &str)] = &[
        // 値の 1 つを直しても、もう片方は元の字のまま
        (
            "#owner:[alice](https://a.b/x),bob",
            tag_ref("owner", Some("bob"), None),
            "owner",
            Some("carol"),
            "#owner:[alice](https://a.b/x),carol",
        ),
        (
            "#owner:[alice](https://a.b/x),bob",
            tag_ref("owner", Some("alice"), Some(alice)),
            "owner",
            Some("[alice](https://c.d)"),
            "#owner:[alice](https://c.d),bob",
        ),
        (
            "#owner:[alice](https://a.b/x),bob",
            tag_ref("owner", Some("alice"), Some(alice)),
            "owner",
            Some("alice"),
            "#owner:alice,bob",
        ),
        (
            "#owner:alice,bob",
            tag_ref("owner", Some("bob"), None),
            "owner",
            Some("carol"),
            "#owner:alice,carol",
        ),
        // 同じ表示で URL の違う値、同じキーを 2 回書いた行、値のないタグ
        (
            "#pr:[PR](https://a.b/1),[PR](https://a.b/2)",
            tag_ref("pr", Some("PR"), Some(two)),
            "pr",
            Some("[PR](https://a.b/3)"),
            "#pr:[PR](https://a.b/1),[PR](https://a.b/3)",
        ),
        (
            "#pr:[PR](https://a.b/1),[PR](https://a.b/2)",
            tag_ref("pr", Some("PR"), Some(one)),
            "pr",
            Some("PR"),
            "#pr:PR,[PR](https://a.b/2)",
        ),
        (
            "#owner:bob #x:1 #owner:[alice](https://a.b/x)",
            tag_ref("owner", Some("alice"), Some(alice)),
            "owner",
            Some("carol"),
            "#owner:bob #x:1 #owner:carol",
        ),
        (
            "#done #x:1",
            tag_ref("done", None, None),
            "done",
            Some("yes"),
            "#done:yes #x:1",
        ),
        // 文字の `[PR 12](u)` と、リンクの `PR 12`
        (
            "#pr:\"[PR 12](u)\",[PR 12](u)",
            tag_ref("pr", Some(pr), None),
            "pr",
            Some("x"),
            "#pr:x,[PR 12](u)",
        ),
        (
            "#pr:\"[PR 12](u)\",[PR 12](u)",
            tag_ref("pr", Some("PR 12"), Some(pr)),
            "pr",
            Some("x"),
            "#pr:\"[PR 12](u)\",x",
        ),
        (
            "#pr:[PR 12](u)",
            tag_ref("pr", Some("PR 12"), Some(pr)),
            "pr",
            Some("PR 12"),
            "#pr:\"PR 12\"",
        ),
        // 空の値、前後に空白のある値と、隣の値
        (
            "#k:\"\",a",
            tag_ref("k", Some(""), None),
            "k",
            Some("v"),
            "#k:v,a",
        ),
        (
            "#k:\" a \",a",
            tag_ref("k", Some(" a "), None),
            "k",
            Some("v"),
            "#k:v,a",
        ),
        (
            "#k:\" a \",a",
            tag_ref("k", Some("a"), None),
            "k",
            Some("v"),
            "#k:\" a \",v",
        ),
        // 値が 1 つで、リンクのないタグは、0.17.0 と同じ
        (
            "#k:\" a \"",
            tag_ref("k", Some(" a "), None),
            "k",
            Some(" a "),
            "#k:a",
        ),
        ("#k:\"\"", tag_ref("k", Some(""), None), "k", Some(""), "#k"),
        // 値を消す
        ("#k:a", tag_ref("k", Some("a"), None), "k", None, "#k"),
        (
            "#k:a,[b](u)",
            tag_ref("k", Some("a"), None),
            "k",
            None,
            "#k:[b](u)",
        ),
        (
            "#k:a #x #k:b",
            tag_ref("k", Some("a"), None),
            "k",
            None,
            "#x #k:b",
        ),
        // 先頭が # のキー
        (
            "#\"#k\":[a](u) #k:[a](u)",
            tag_ref("#k", Some("a"), Some("[a](u)")),
            "#k",
            Some("[b](u)"),
            "#\"#k\":[b](u) #k:[a](u)",
        ),
        (
            "#\"#k\":[a](u) #k:[a](u)",
            tag_ref("k", Some("a"), Some("[a](u)")),
            "k",
            Some("[b](u)"),
            "#\"#k\":[a](u) #k:[b](u)",
        ),
    ];
    for (marks, old, key, value, after) in cases {
        let source = doc(MD, marks);
        let result = replace(&source, &[2], old, key, *value);
        assert_eq!(
            applied(&source, &result),
            doc(MD, after),
            "{marks} {old} {key} {value:?}"
        );
    }
}

#[test]
fn replace_with_another_key_moves_only_that_value() {
    let x = tag_ref("a", Some("x"), None);
    // (文書の頭、前の印、欄のキー、欄の値、後の印)
    let cases: &[(&str, &str, &str, Option<&str>, &str)] = &[
        // 新しいキーのタグがない: もとのタグの位置か、残るならすぐ後ろ
        (MD, "#a:x #c", "b", Some("x"), "#b:x #c"),
        (
            MD,
            "#a:x,[l](u) #c",
            "b",
            Some("[x](v)"),
            "#a:[l](u) #b:[x](v) #c",
        ),
        (MD, "#a:x,y", "b", None, "#a:y #b"),
        // もうある: 後ろに足す。同じ値があれば足さない
        (MD, "#a:x #b:[m](v)", "b", Some("x"), "#b:[m](v),x"),
        (MD, "#b:[m](v) #a:x,y", "b", Some("x"), "#b:[m](v),x #a:y"),
        (MD, "#a:x #b:[m](v)", "b", Some("[m](v)"), "#b:[m](v)"),
        (MD, "#a:x #b:[m](v)", "b", Some("m"), "#b:[m](v),m"),
        (MD, "#a:x #b:[m](v)", "b", None, "#b:[m](v)"),
        (MD, "#a:x #b", "b", Some("x"), "#b:x"),
        // 値を 1 つしか持てないキーは替える
        (
            PRIORITY,
            "#a:x #priority:[m](v)",
            "priority",
            Some("x"),
            "#priority:x",
        ),
    ];
    for (head, marks, key, value, after) in cases {
        let source = doc(head, marks);
        let result = replace(&source, &[2], &x, key, *value);
        assert_eq!(
            applied(&source, &result),
            doc(head, after),
            "{marks} {key} {value:?}"
        );
    }
}

#[test]
fn replace_keeps_the_same_link_as_it_is_written() {
    // リンクの付いた値を、同じリンクに決めても、囲みも字も変えない
    for (marks, old, field) in [
        (
            "#pr:[PR 12](u \"題\"),x",
            tag_ref("pr", Some("PR 12"), Some("[PR 12](u \"題\")")),
            "[PR 12](u \"題\")",
        ),
        (
            "#url:\"https://a.b\"",
            tag_ref("url", Some("https://a.b"), None),
            "https://a.b",
        ),
        (
            "#url:https://a.b",
            tag_ref("url", Some("https://a.b"), None),
            "https://a.b",
        ),
        // 空の値を空のまま決める
        ("#k:\"\",a", tag_ref("k", Some(""), None), ""),
        // 文字の値は、欄に囲んで出した字のまま決める
        (
            "#k:\"[a](https://a.b)\"",
            tag_ref("k", Some("[a](https://a.b)"), None),
            "\"[a](https://a.b)\"",
        ),
        (
            "#k:\"\\\"[a](b)\\\"\"",
            tag_ref("k", Some("\"[a](b)\""), None),
            "\"\\\"[a](b)\\\"\"",
        ),
        (
            "#k:\" [a](b)\"",
            tag_ref("k", Some(" [a](b)"), None),
            "\" [a](b)\"",
        ),
    ] {
        let source = doc(MD, marks);
        let key = old["key"].as_str().expect("key は文字").to_string();
        let result = replace(&source, &[2], &old, &key, Some(field));
        assert_reason(&result, "unchanged", "nothing-to-change");
    }
}

#[test]
fn replace_uses_the_same_link_when_the_field_was_not_touched() {
    // 欄の字を整えると、URL の中の行の区切りが空白になり、リンクに読めなくなる
    for separator in ['\u{2028}', '\u{2029}'] {
        let written = format!("[a](https://a.b/x{separator}y)");
        let source = doc(MD, &format!("#k:{written},b"));
        let old = tag_ref("k", Some("a"), Some(&written));
        let result = replace(&source, &[2], &old, "k", Some(&written));
        assert_reason(&result, "unchanged", "nothing-to-change");
        // キーだけを変える
        let result = replace(&source, &[2], &old, "m", Some(&written));
        assert_eq!(
            item_line(&applied(&source, &result)),
            format!("- n #k:b #m:{written}")
        );
        assert_eq!(result["tag"], tag_ref("m", Some("a"), Some(&written)));
        // 直した字は、今までどおり読む
        let typed = format!(" {written}");
        let result = replace(&source, &[2], &old, "k", Some(&typed));
        assert_eq!(result["tag"]["written"], Value::Null, "{result}");
    }
}

#[test]
fn replace_leaves_one_when_the_new_value_is_already_there() {
    // (前の印、直す前の値、書いた字、欄の値、あとの印、結果の値)
    type Case = (
        &'static str,
        (&'static str, Option<&'static str>),
        &'static str,
        &'static str,
        (&'static str, Option<&'static str>),
    );
    let cases: [Case; 7] = [
        (
            "#k:alice,bob",
            ("alice", None),
            "bob",
            "#k:bob",
            ("bob", None),
        ),
        (
            "#k:bob,alice",
            ("alice", None),
            "bob",
            "#k:bob",
            ("bob", None),
        ),
        (
            "#k:alice,x,bob",
            ("alice", None),
            "bob",
            "#k:x,bob",
            ("bob", None),
        ),
        // 同じキーの、離れたタグにある
        (
            "#k:alice #m:v #k:bob",
            ("alice", None),
            "bob",
            "#m:v #k:bob",
            ("bob", None),
        ),
        (
            "#k:[a](u),b",
            ("a", Some("[a](u)")),
            "b",
            "#k:b",
            ("b", None),
        ),
        (
            "#k:b,[a](u)",
            ("b", None),
            "[a](u)",
            "#k:[a](u)",
            ("a", Some("[a](u)")),
        ),
        // 表示が同じでも、書いた字が違えば別の値
        ("#k:[a](u),b", ("b", None), "a", "#k:[a](u),a", ("a", None)),
    ];
    for (marks, (value, written), typed, expected, now) in cases {
        let source = doc(MD, marks);
        let old = tag_ref("k", Some(value), written);
        let result = replace(&source, &[2], &old, "k", Some(typed));
        let line = item_line(&applied(&source, &result));
        assert_eq!(line, format!("- n {expected}"), "{marks:?} → {typed:?}");
        assert_eq!(result["tag"], tag_ref("k", Some(now.0), now.1), "{marks:?}");
    }
    // 何も変えずに決めたときは、同じ値がほかにあっても、そのまま
    for marks in ["#k:bob,bob", "#k:[a](u),[a](u)"] {
        let source = doc(MD, marks);
        let old = if marks.contains('[') {
            tag_ref("k", Some("a"), Some("[a](u)"))
        } else {
            tag_ref("k", Some("bob"), None)
        };
        let typed = old["written"].as_str().or(old["value"].as_str());
        let result = replace(&source, &[2], &old, "k", typed);
        assert_reason(&result, "unchanged", "nothing-to-change");
    }
}

#[test]
fn replace_refuses_everything_when_a_node_lacks_the_value() {
    let source = format!("{MD}# R\n- n #k:[a](u)\n- z #k:a\n- y\n");
    let link = tag_ref("k", Some("a"), Some("[a](u)"));
    let text = tag_ref("k", Some("a"), None);
    for (ids, old) in [
        (vec![2, 3], &link),
        (vec![2, 3], &text),
        (vec![2, 4], &link),
        (vec![3], &link),
        (vec![2], &text),
        (vec![3], &tag_ref("k", None, None)),
        (vec![3], &tag_ref("K", Some("a"), None)),
    ] {
        let result = replace(&source, &ids, old, "k", Some("v"));
        assert_reason(&result, "refused", "tag-not-found");
    }
    // 値のないタグと、空の値は別
    let source = doc(MD, "#k:\"\"");
    let result = replace(&source, &[2], &tag_ref("k", None, None), "k", Some("v"));
    assert_reason(&result, "refused", "tag-not-found");
    // markdag キーのない文書は、タグを持たない
    let source = doc("", "#k:a");
    let result = replace(&source, &[2], &text, "k", Some("v"));
    assert_reason(&result, "refused", "tag-not-found");
    // 印を書けないノードは、その理由で断る
    let source = format!("{MD}# R\n\n- n #k:a\n\n```\nx\n```\n");
    let result = replace(&source, &[2, 3], &text, "k", Some("v"));
    assert_reason(&result, "refused", "block-node");
}

#[test]
fn replace_writes_every_selected_node() {
    let source = format!("{MD}# R\n- n #k:[a](u),b\n- z #x #k:[a](u)\n");
    let old = tag_ref("k", Some("a"), Some("[a](u)"));
    let result = replace(&source, &[2, 3], &old, "k", Some("[c](v)"));
    assert_eq!(
        applied(&source, &result),
        format!("{MD}# R\n- n #k:[c](v),b\n- z #x #k:[c](v)\n")
    );
    assert_eq!(result["tag"], tag_ref("k", Some("c"), Some("[c](v)")));

    // 値を消す: #k が残るノードが 1 つでもあれば、付いている値は null
    let result = replace(&source, &[2, 3], &old, "k", None);
    assert_eq!(
        applied(&source, &result),
        format!("{MD}# R\n- n #k:b\n- z #x #k\n")
    );
    assert_eq!(result["tag"], tag_ref("k", None, None));
    let result = replace(&source, &[2], &old, "k", None);
    assert!(result.get("tag").is_none(), "{result}");
}

#[test]
fn set_tag_tells_the_value_on_the_node() {
    let x = tag_ref("a", Some("x"), None);
    for (marks, key, value, tag) in [
        ("#a:x", "a", "y z", tag_ref("a", Some("y z"), None)),
        (
            "#a:x",
            " #b ",
            "[PR 12](u)",
            tag_ref("b", Some("PR 12"), Some("[PR 12](u)")),
        ),
        // もうあったので足さなかった値
        (
            "#a:x #b:[m](v)",
            "b",
            "[m](v)",
            tag_ref("b", Some("m"), Some("[m](v)")),
        ),
    ] {
        let source = doc(MD, marks);
        let result = replace(&source, &[2], &x, key, Some(value));
        assert_eq!(result["tag"], tag, "{marks} {key} {value}: {result}");
    }
    let result = set_tag(&doc(MD, ""), "k", Some("[a](u)"), Some(true));
    assert_eq!(result["tag"], tag_ref("k", Some("a"), Some("[a](u)")));
    // 足した欄を渡さなければ、結果の形も 0.17.0 と同じ
    let result = set_tag(&doc(MD, ""), "k", Some("v"), None);
    assert!(result.get("tag").is_none(), "{result}");
}

#[test]
fn set_tag_tells_a_bare_tag_only_when_one_is_left() {
    // 同じキーの値がほかの所に残れば、値のないタグはどのノードにもない
    for (marks, written, tag) in [
        ("#k:a #k:[b](u)", "#k #k:[b](u)", None),
        ("#k #k:b", "#k #k:b", None),
        ("#k:a", "#k", Some(tag_ref("k", None, None))),
        ("#m:v", "#m:v #k", Some(tag_ref("k", None, None))),
    ] {
        // 書いた字が変わらない例でも結果を見られるように、キーのない項目を並べる
        let source = format!("{MD}# R\n- n {marks}\n- z #k:c #k:d\n");
        let op = json!({ "kind": "setTag", "key": "k", "value": null, "replaceKey": null, "input": true });
        let result = op_on(&source, &[2, 3], op);
        let expected = format!("{MD}# R\n- n {written}\n- z #k #k:d\n");
        assert_eq!(applied(&source, &result), expected, "{marks}");
        assert_eq!(result.get("tag"), tag.as_ref(), "{marks}: {result}");
    }
}

// ---- 値の読み方 ----

#[test]
fn set_tag_reads_the_value_as_text_unless_it_is_input() {
    // (値、input での原文とその値、input なしの原文)。input なしは、いつも渡した字の値になる
    let cases: &[(&str, &str, Row, &str)] = &[
        (
            "[PR 12](u)",
            "#pr:[PR 12](u)",
            row("pr", &[("PR 12", Some("[PR 12](u)"))]),
            "#pr:\"[PR 12](u)\"",
        ),
        (
            "\"[PR 12](u)\"",
            "#pr:\"[PR 12](u)\"",
            row("pr", &[("[PR 12](u)", None)]),
            "#pr:\"\\\"[PR 12](u)\\\"\"",
        ),
        (
            " [a, b](u \"題\") ",
            "#pr:[a, b](u \"題\")",
            row("pr", &[("a, b", Some("[a, b](u \"題\")"))]),
            "#pr:\"[a, b](u \\\"題\\\")\"",
        ),
        (
            "https://a.b/c",
            "#pr:https://a.b/c",
            row("pr", &[("https://a.b/c", None)]),
            "#pr:https://a.b/c",
        ),
        (
            "\"x\"",
            "#pr:\"\\\"x\\\"\"",
            row("pr", &[("\"x\"", None)]),
            "#pr:\"\\\"x\\\"\"",
        ),
        // 全部がリンクの形でない字は、文字の値
        (
            "[a](u),b",
            "#pr:\"[a](u),b\"",
            row("pr", &[("[a](u),b", None)]),
            "#pr:\"[a](u),b\"",
        ),
        (
            "[a](javascript:x)",
            "#pr:[a](javascript:x)",
            row("pr", &[("[a](javascript:x)", None)]),
            "#pr:[a](javascript:x)",
        ),
    ];
    for (value, typed, values, given) in cases {
        let source = doc(MD, "#pr:[old](v)");
        let after = applied(&source, &set_tag(&source, "pr", Some(value), Some(true)));
        assert_eq!(after, doc(MD, typed), "input: {value}");
        assert_eq!(
            rows(&after, 2),
            std::slice::from_ref(values),
            "input: {value}"
        );
        for input in [None, Some(false)] {
            let after = applied(&source, &set_tag(&source, "pr", Some(value), input));
            assert_eq!(after, doc(MD, given), "{input:?}: {value}");
            assert_eq!(
                rows(&after, 2),
                [row("pr", &[(value.trim(), None)])],
                "{input:?}: {value}"
            );
        }
    }
}

#[test]
fn set_tag_without_the_new_fields_replaces_the_whole_tag() {
    let source = doc(MD, "#k:[a](u),b #x");
    let after = applied(&source, &set_tag(&source, "k", Some("v"), None));
    assert_eq!(after, doc(MD, "#k:v #x"));
    // キーを変える (replaceKey)
    let op = |key: &str, value: &str| json!({ "kind": "setTag", "key": key, "value": value, "replaceKey": "k" });
    let after = applied(&source, &op_on(&source, &[2], op("j", "v")));
    assert_eq!(after, doc(MD, "#j:v #x"));
    let source = doc(MD, "#k:[a](u) #j:[b](v) #x:[c](w)");
    let after = applied(&source, &op_on(&source, &[2], op("j", "v")));
    assert_eq!(after, doc(MD, "#j:v #x:[c](w)"));
}

// ---- リンクに化けるのを防ぐ囲み ----

#[test]
fn text_values_never_turn_into_links() {
    // (前の行の印、キー、足す値、後の印、足した値を含む読み)
    let cases: &[(&str, &str, &str, &str, Vec<Row>)] = &[
        (
            "",
            "k",
            "[a](https://a.b)",
            "#k:\"[a](https://a.b)\"",
            vec![row("k", &[("[a](https://a.b)", None)])],
        ),
        // 値をまたぐもの
        (
            "#k:[a",
            "k",
            "b](url)",
            "#k:\"[a\",b](url)",
            vec![row("k", &[("[a", None), ("b](url)", None)])],
        ),
        // タグをまたぐもの
        (
            "#k:[A",
            "t",
            "B](url)",
            "#k:[A #t:\"B](url)\"",
            vec![row("k", &[("[A", None)]), row("t", &[("B](url)", None)])],
        ),
        // 題とタグをまたぐもの
        (
            "#k:[A note",
            "t",
            "B](url)",
            "#k:[A note #t:\"B](url)\"",
            vec![row("t", &[("B](url)", None)])],
        ),
        // 題の [ から、囲みの中の字を通って、足した値の終わりまで
        (
            "#k:[b x #t:\"](\\\"\"",
            "t",
            "c)",
            "#k:[b x #t:\"](\\\"\",\"c)\"",
            vec![row("t", &[("](\"", None), ("c)", None)])],
        ),
        // 化けないもの
        (
            "",
            "k",
            "[draft",
            "#k:[draft",
            vec![row("k", &[("[draft", None)])],
        ),
        (
            "",
            "k",
            "[a](b)tail)",
            "#k:[a](b)tail)",
            vec![row("k", &[("[a](b)tail)", None)])],
        ),
        (
            "#p:[l](u)",
            "k",
            "[draft",
            "#p:[l](u) #k:[draft",
            vec![
                row("p", &[("l", Some("[l](u)"))]),
                row("k", &[("[draft", None)]),
            ],
        ),
    ];
    for (marks, key, value, after, read) in cases {
        let source = doc(MD, marks);
        let op = json!({ "kind": "toggleTag", "key": key, "value": value });
        let written = applied(&source, &op_on(&source, &[2], op));
        assert_eq!(item_line(&written), format!("- n {after}"), "{value}");
        assert_eq!(&rows(&written, 2), read, "{value}: {written}");
    }
}

#[test]
fn removing_a_neighbor_does_not_join_the_rest_into_a_link() {
    // 間の値かタグを外すと、残りの字がリンクに読まれる所
    for (marks, key, value, after) in [
        ("#k:\"[a\",x,b](u)", "k", "x", "#k:\"[a\",b](u)"),
        ("#k:\"[draft\",other", "k", "other", "#k:[draft"),
        ("#k:\"[a\",x #t:b](u)", "k", "x", "#k:\"[a\" #t:b](u)"),
        // 外したタグの字が、両どなりのタグをリンクに読ませていなかった
        ("#k:[A #x:\"]\" #t:B](u)", "x", "]", "#k:\"[A\" #t:B](u)"),
    ] {
        let source = doc(MD, marks);
        let old = tag_ref(key, Some(value), None);
        for result in [
            toggle_exactly(&source, key, Some(value), None),
            remove_exactly(&source, &[2], &old),
        ] {
            assert_eq!(applied(&source, &result), doc(MD, after), "{marks}");
        }
    }
}

// ---- toggleTag と removeTag ----

#[test]
fn toggle_adds_and_removes_only_the_pressed_value() {
    let source = doc(MD, "#k:[a](u),b #x");
    let after = applied(&source, &toggle_exactly(&source, "k", Some("b"), None));
    assert_eq!(after, doc(MD, "#k:[a](u) #x"));
    // 表示の文字で外れる (欄を渡さなくても)
    let op = json!({ "kind": "toggleTag", "key": "k", "value": "a" });
    let after = applied(&source, &op_on(&source, &[2], op));
    assert_eq!(after, doc(MD, "#k:b #x"));
    // 書いた形のまま足す。読めない written と、表示の違う written はないものとする
    for (written, value) in [
        (Some("[c](v \"t\")"), "[c](v \"t\")"),
        (Some("[d](v)"), "c"),
        (Some("c](v)"), "c"),
        (None, "c"),
    ] {
        let after = applied(&source, &toggle_exactly(&source, "k", Some("c"), written));
        assert_eq!(
            after,
            doc(MD, &format!("#k:[a](u),b,{value} #x")),
            "{written:?}"
        );
    }
}

#[test]
fn pressing_a_value_twice_brings_only_that_value_back() {
    // (印、押す値とその書いた形、外したあと、もう 1 度押したあと)
    let link = Some("[a](u)");
    let cases: &[(&str, &str, Option<&str>, &str, &str)] = &[
        (
            "#k:\" a \",[a](u)",
            " a ",
            None,
            "#k:[a](u)",
            "#k:[a](u),\" a \"",
        ),
        (
            "#k:\" a \",[a](u)",
            "a",
            link,
            "#k:\" a \"",
            "#k:\" a \",[a](u)",
        ),
        ("#k:\"\",[a](u)", "", None, "#k:[a](u)", "#k:[a](u),\"\""),
        ("#k:\"\",[a](u)", "a", link, "#k:\"\"", "#k:\"\",[a](u)"),
        (
            "#k:\"[a](b)\",\"\\\"[a](b)\\\"\"",
            "[a](b)",
            None,
            "#k:\"\\\"[a](b)\\\"\"",
            "#k:\"\\\"[a](b)\\\"\",\"[a](b)\"",
        ),
        (
            "#k:\"[a](b)\",\"\\\"[a](b)\\\"\"",
            "\"[a](b)\"",
            None,
            "#k:\"[a](b)\"",
            "#k:\"[a](b)\",\"\\\"[a](b)\\\"\"",
        ),
    ];
    for (marks, value, written, removed, back) in cases {
        let source = doc(MD, marks);
        let after = applied(
            &source,
            &toggle_exactly(&source, "k", Some(value), *written),
        );
        assert_eq!(after, doc(MD, removed), "{marks} の {value:?}");
        let again = applied(&after, &toggle_exactly(&after, "k", Some(value), *written));
        assert_eq!(again, doc(MD, back), "{marks} の {value:?} をもう 1 度");
        let by_row = remove_exactly(&source, &[2], &tag_ref("k", Some(value), *written));
        assert_eq!(applied(&source, &by_row), doc(MD, removed), "{marks}");
    }
    // 先頭が # のキー
    let source = doc(MD, "#\"#k\":a #k:a");
    let after = applied(&source, &toggle_exactly(&source, "#k", Some("a"), None));
    assert_eq!(after, doc(MD, "#k:a"));
    assert_reason(
        &toggle_exactly(&source, "", Some("a"), None),
        "refused",
        "tag-key-invalid",
    );
}

#[test]
fn remove_takes_away_only_the_value_it_points_at() {
    let alice = tag_ref("owner", Some("alice"), Some("[alice](u)"));
    let bob = tag_ref("owner", Some("bob"), None);
    for (marks, tag, after) in [
        ("#owner:[alice](u),bob #x", &bob, "#owner:[alice](u) #x"),
        ("#owner:[alice](u),bob #x", &alice, "#owner:bob #x"),
        ("#owner:alice,bob", &bob, "#owner:alice"),
        ("#owner:bob #x", &bob, "#x"),
        // 同じキーを 2 回書いたものも見る。合う値は全部外す
        ("#owner:bob #owner:[alice](u)", &alice, "#owner:bob"),
        (
            "#owner:bob,[alice](u) #x #owner:bob",
            &bob,
            "#owner:[alice](u) #x",
        ),
        ("#owner #x", &tag_ref("owner", None, None), "#x"),
    ] {
        let source = doc(MD, marks);
        let after_removal = applied(&source, &remove_exactly(&source, &[2], tag));
        assert_eq!(after_removal, doc(MD, after), "{marks} {tag}");
    }
    // 持たないノードは飛ばし、どのノードにもなければ変えない
    let source = format!("{MD}# R\n- n #owner:[alice](u)\n- z #owner:alice\n");
    let after = applied(&source, &remove_exactly(&source, &[2, 3], &alice));
    assert_eq!(after, format!("{MD}# R\n- n\n- z #owner:alice\n"));
    let result = remove_exactly(&source, &[3], &alice);
    assert_reason(&result, "unchanged", "nothing-to-change");
    // 欄を渡さなければ、0.17.0 と同じくタグごと外す
    let source = doc(MD, "#owner:[alice](u),bob #x");
    let op = json!({ "kind": "removeTag", "key": "owner" });
    let after = applied(&source, &op_on(&source, &[2], op));
    assert_eq!(after, doc(MD, "#x"));
}

// ---- ほかの操作 ----

#[test]
fn remove_leaves_the_nodes_without_the_value_as_they_are() {
    let a = tag_ref("k", Some("a"), Some("[a](u)"));
    // 値を持たないノードの行は、書き直さない
    let source = format!("{MD}# R\n- Foo #k:[a](u),b\n- [x]\n- z #k:a\n");
    let result = remove_exactly(&source, &[2, 3, 4], &a);
    assert_eq!(
        applied(&source, &result),
        format!("{MD}# R\n- Foo #k:b\n- [x]\n- z #k:a\n")
    );
    // 選択は、選んでいたノードの全部
    let selected = result["select"]["nodes"].as_array().expect("nodes は配列");
    let ids: Vec<u64> = selected
        .iter()
        .filter_map(|node| node["id"].as_u64())
        .collect();
    assert_eq!(ids, [2, 3, 4]);
    // タグを書けないノードを一緒に選んでいても、断らない
    let source = format!("{MD}# R\n## Foo #k:[a](u)\n\n```\nx\n```\n");
    let mut nodes = parse_document(&source).nodes.into_iter();
    let code = nodes.find(|node| node.html.contains("<pre"));
    let code = code.map(|node| node.id).expect("コードのノードがある");
    let result = remove_exactly(&source, &[2, code], &a);
    assert_eq!(
        applied(&source, &result),
        format!("{MD}# R\n## Foo\n\n```\nx\n```\n")
    );
    assert_eq!(result["select"]["nodes"].as_array().map(Vec::len), Some(2));
    // tag を渡さなければ、今までどおり断る
    let whole = op_on(
        &source,
        &[2, code],
        json!({ "kind": "removeTag", "key": "k" }),
    );
    assert_reason(&whole, "refused", "block-node");
}

#[test]
fn remove_takes_the_bare_key_with_the_last_value() {
    let a = tag_ref("k", Some("a"), Some("[a](/1)"));
    for (marks, expected) in [
        ("#k:[a](/1) #k", ""),
        ("#k #k:[a](/1)", ""),
        ("#k #m:v #k:[a](/1) #k", " #m:v"),
        // ほかの値が残れば、値のないタグも残す
        ("#k:[a](/1),b #k", " #k:b #k"),
        ("#k:[a](/1) #k #k:b", " #k #k:b"),
    ] {
        let source = doc(MD, marks);
        let line = item_line(&applied(&source, &remove_exactly(&source, &[2], &a)));
        assert_eq!(line, format!("- n{expected}"), "{marks:?}");
    }
}

#[test]
fn a_bare_tag_is_one_without_any_value() {
    let bare = tag_ref("k", None, None);
    // 3 番は、まとめると k に値がある。パネルには、値のない行として出ない
    for z in ["#k #m:v #k:[a](u)", "#k:[a](u) #k", "#k #k:\"\""] {
        let source = format!("{MD}# R\n- Foo #k\n- Z {z}\n");
        let result = remove_exactly(&source, &[2, 3], &bare);
        let expected = format!("{MD}# R\n- Foo\n- Z {z}\n");
        assert_eq!(applied(&source, &result), expected);
        assert_reason(
            &remove_exactly(&source, &[3], &bare),
            "unchanged",
            "nothing-to-change",
        );
        for (key, value) in [("k", Some("b")), ("m", None)] {
            let refused = replace(&source, &[2, 3], &bare, key, value);
            assert_reason(&refused, "refused", "tag-not-found");
        }
    }
    // 値のないタグに書いた字はないので、written を渡すとどれにも合わない
    let written = tag_ref("k", None, Some("[a](u)"));
    let source = doc(MD, "#k #m:v");
    assert_reason(
        &remove_exactly(&source, &[2], &written),
        "unchanged",
        "nothing-to-change",
    );
    for (key, value) in [("k", Some("b")), ("m", None)] {
        let refused = replace(&source, &[2], &written, key, value);
        assert_reason(&refused, "refused", "tag-not-found");
    }
    // 値のないタグを 2 つ書いたノードは、値のないタグを持つ
    let source = doc(MD, "#k #m:v #k");
    let line = item_line(&applied(&source, &remove_exactly(&source, &[2], &bare)));
    assert_eq!(line, "- n #m:v");
    // tag を渡さなければ、そのキーのタグを持つノードの全部に効く
    let source = format!("{MD}# R\n- Foo #k\n- Z #k #m:v #k:[a](u)\n");
    let whole = op_on(&source, &[2, 3], json!({ "kind": "removeTag", "key": "k" }));
    let expected = format!("{MD}# R\n- Foo\n- Z #m:v #k:[a](u)\n");
    assert_eq!(applied(&source, &whole), expected);
}

#[test]
fn removing_a_value_no_node_has_says_that_the_value_is_missing() {
    let source = format!("{MD}# R\n- n #k #k:a\n- z\n");
    let by_value = [
        tag_ref("k", None, None),
        tag_ref("k", Some("b"), None),
        tag_ref("k", Some("a"), Some("[a](u)")),
        tag_ref("m", Some("a"), None),
    ];
    for tag in &by_value {
        let result = remove_exactly(&source, &[2, 3], tag);
        assert_reason(&result, "unchanged", "nothing-to-change");
        assert_eq!(
            result["reason"]["message"],
            "選んだノードに、指した値のタグがないので、外すものがありません",
            "{tag}"
        );
    }
    // キーで外すときの文は、0.17.0 と同じ
    let by_key = op_on(&source, &[2, 3], json!({ "kind": "removeTag", "key": "m" }));
    assert_reason(&by_key, "unchanged", "nothing-to-change");
    assert_eq!(
        by_key["reason"]["message"],
        "選んだノードにそのキーのタグがないので、外すものがありません"
    );
}

#[test]
fn removing_many_equal_values_does_not_take_the_square_of_the_time() {
    // 値の数を 4 倍にしたときの時間の比で見る (1 つ外すたびに残りを書き直すと 2 乗になり、16 倍前後)
    let time_of = |count: usize| {
        let marks = format!("#k:{},b", vec!["[a](u)"; count].join(","));
        let source = doc(MD, &marks);
        let a = tag_ref("k", Some("a"), Some("[a](u)"));
        let best = (0..3).map(|_| {
            let begun = Instant::now();
            let result = remove_exactly(&source, &[2], &a);
            let spent = begun.elapsed();
            assert_eq!(item_line(&applied(&source, &result)), "- n #k:b");
            spent
        });
        best.min().unwrap_or_default()
    };
    let (few, many) = (time_of(500), time_of(2000));
    assert!(many < few * 9, "500 個 {few:?}、2,000 個 {many:?}");
}

#[test]
fn no_other_operation_rewrites_a_written_link() {
    let sources = [
        format!("{MD}# R\n- n {LINKS}\n    - c {LINKS}\n- z {LINKS}\n"),
        format!("{MD}# R\n\n## n {LINKS}\n\n- c {LINKS}\n\n## z {LINKS}\n"),
        format!("{MD}# R\n\n- n {LINKS}\n\n  - c {LINKS}\n\n1. z {LINKS}\n").replace('\n', "\r\n"),
    ];
    for source in &sources {
        assert_eq!(rows(source, 2)[0].1.len(), 3, "{source}");
        let (n, c, z) = (target(source, 2), target(source, 3), target(source, 4));
        for op in [
            json!({ "kind": "moveNode", "node": c, "parent": z }),
            json!({ "kind": "moveNode", "node": z, "parent": c }),
            json!({ "kind": "renameNode", "node": n, "label": "新しい #名前" }),
            json!({ "kind": "renameNode", "node": n, "label": "[A" }),
            json!({ "kind": "addChild", "parent": n, "label": "子" }),
            json!({ "kind": "addSibling", "node": n, "label": "次" }),
            json!({ "kind": "addSiblingBefore", "node": n, "label": "前" }),
            json!({ "kind": "groupNodes", "nodes": [n, z] }),
            json!({ "kind": "addRelation", "from": n, "to": z }),
            json!({ "kind": "joinInto", "sources": [n, c], "target": z }),
            json!({ "kind": "toggleTaskMark", "nodes": [n, c] }),
            json!({ "kind": "setDetails", "node": n, "text": "詳細 #k:[a](u)" }),
            json!({ "kind": "setTag", "nodes": [n, z], "key": "k", "value": "v", "replaceKey": null }),
        ] {
            let result = run(source, op.clone());
            let after = applied(source, &result);
            assert_eq!(after.matches(LINKS).count(), 3, "{op}: {after}");
            for id in 1..=node_count(&after) {
                for (key, values) in rows(&after, id) {
                    let expected = if key == "pr" { 3 } else { 1 };
                    assert_eq!(values.len(), expected, "{op}: {after}");
                }
            }
        }
        let after = applied(
            source,
            &run(source, json!({ "kind": "deleteNodes", "nodes": [c] })),
        );
        assert_eq!(after.matches(LINKS).count(), 2, "{after}");
    }
}

fn node_count(source: &str) -> u32 {
    parse_document(source).nodes.len() as u32
}

#[test]
fn groups_and_ids_are_written_after_the_links() {
    let source = format!(
        "---\nmarkdag:\n    groups:\n        g:\n            label: G\n---\n# R\n- n {LINKS}\n- n {LINKS}\n- z\n"
    );
    let op = json!({ "kind": "addToGroup", "group": "g", "nodes": [target(&source, 2)] });
    let grouped = applied(&source, &run(&source, op));
    assert_eq!(item_line(&grouped), format!("- n {LINKS} %g"));
    let back = applied(
        &grouped,
        &run(&grouped, json!({ "kind": "ungroup", "group": "g" })),
    );
    assert_eq!(item_line(&back), format!("- n {LINKS}"));
    // 名前の重なるノードに線を引くと、$id が付く
    let op = json!({ "kind": "addRelation", "from": target(&source, 2), "to": target(&source, 4) });
    let related = applied(&source, &run(&source, op));
    assert!(
        item_line(&related).starts_with(&format!("- n {LINKS} $")),
        "{related}"
    );
}

#[test]
fn headings_rewritten_for_a_tag_keep_their_links() {
    // 印を読まない見出しにタグを付けると、ATX の見出しに書き直す。ほかの見出しのリンクは変わらない
    let source = format!("{MD}# R\n\nn\n---\n\n## z {LINKS}\n");
    let after = applied(&source, &set_tag(&source, "k", Some("[a](u)"), Some(true)));
    assert_eq!(
        after,
        format!("{MD}# R\n\n## n #k:[a](u)\n\n## z {LINKS}\n")
    );
}

// ---- 名前の変更 ----

fn renamed(source: &str, id: u32, label: &str) -> String {
    let op = json!({ "kind": "renameNode", "node": target(source, id), "label": label });
    applied(source, &run(source, op))
}

#[test]
fn names_ending_in_a_link_stay_names() {
    for (label, line) in [
        (
            "n #pr:[PR 12](https://a.b)",
            r"- n \#pr:[PR 12](https://a.b)",
        ),
        (
            "n #k:[a #n:v](https://a.b)",
            r"- n \#k:[a \#n:v](https://a.b)",
        ),
        ("#k:[a #n:v](https://a.b)", r"- \#k:[a \#n:v](https://a.b)"),
        (r"n #k:[a](u) #x", r"- n #k:[a](u) \#x"),
        ("n #x #k:[a](u)", r"- n #x \#k:[a](u)"),
    ] {
        for head in [MD, ""] {
            let source = format!("{head}# R\n- a\n- z\n");
            let after = renamed(&source, 2, label);
            assert_eq!(after, format!("{head}# R\n{line}\n- z\n"), "{label}");
            assert_eq!(rows(&after, 2), [], "{label}");
            assert_eq!(label_of(&after, 2), label, "{after}");
        }
        // 見出しでも同じ
        let source = format!("{MD}# R\n\n## a\n");
        let after = renamed(&source, 2, label);
        assert_eq!(rows(&after, 2), [], "{after}");
        assert_eq!(label_of(&after, 2), label, "{after}");
    }
}

#[test]
fn names_do_not_join_the_marks_behind_them() {
    let source = format!("{MD}# R\n- a #t:B](u) %g\n- z\n");
    let label = "n #k:[A part";
    let after = renamed(&source, 2, label);
    assert_eq!(
        after,
        format!("{MD}# R\n- n \\#k:[A part #t:B](u) %g\n- z\n")
    );
    assert_eq!(rows(&after, 2), [row("t", &[("B](u)", None)])]);
    assert_eq!(label_of(&after, 2), label);
    // 何も変えずに決めても、二重に逃がさない
    let op = json!({ "kind": "renameNode", "node": target(&after, 2), "label": label });
    assert_reason(&run(&after, op), "unchanged", "same-name");
}

#[test]
fn labels_come_back_whatever_the_order_of_the_escapes() {
    // 後ろの #j を逃がすと、前の #j から後ろの印までが 1 つのリンクになるので、後ろ、前の順に逃がす
    let source = format!("{MD}# R\n- a #x:\"]](\",b)\n- z\n");
    let label = "n #j:[c %g #j:[c";
    let after = renamed(&source, 2, label);
    assert_eq!(item_line(&after), r#"- n \#j:[c %g \#j:[c #x:"]](",b)"#);
    assert_eq!(rows(&after, 2), rows(&source, 2));
    assert_eq!(label_of(&after, 2), label);
}

#[test]
fn task_marks_do_not_join_the_name_and_the_marks() {
    let source = format!("{MD}# R\n- n \\#k:[A part #t:B](u)\n- z\n");
    let op = json!({ "kind": "toggleTaskMark", "nodes": [target(&source, 2)] });
    let after = applied(&source, &run(&source, op));
    assert_eq!(after, source.replace("- n", "- [ ] n"));
}

// ---- 長い行 ----

#[test]
fn long_lines_are_edited_without_reading_them_once_per_value() {
    // 値や逃がした印の数だけ行を読み直すと、数十秒かかる
    let text = tag_ref("k", Some("[z"), None);
    for (marks, op) in [
        (
            format!("#k:{}[z", "[a,".repeat(3000)),
            json!({ "kind": "toggleTag", "key": "k", "value": "B](u)" }),
        ),
        (
            format!("#k:{}[z,[a](u)", "[a,".repeat(3000)),
            json!({ "kind": "setTag", "key": "k", "value": "B](u)", "replaceKey": null, "replace": text }),
        ),
    ] {
        let source = doc(MD, &marks);
        let begun = Instant::now();
        let after = applied(&source, &op_on(&source, &[2], op));
        assert!(begun.elapsed() < Duration::from_secs(10), "{marks:.20}");
        let values = &rows(&after, 2)[0].1;
        assert!(values.contains(&("B](u)".to_string(), None)), "{marks:.20}");
    }
    let source = doc(MD, &"\\#k:[a](u) ".repeat(700));
    let begun = Instant::now();
    assert!(label_of(&source, 2).ends_with(" #k:[a](u)"));
    assert!(begun.elapsed() < Duration::from_secs(5));
}

// ---- 続けて行う操作 ----

struct Random(u64);

impl Random {
    fn below(&mut self, count: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mixed = (self.0 ^ (self.0 >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        let mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((mixed ^ (mixed >> 31)) % count as u64) as usize
    }

    fn pick<'p>(&mut self, pieces: &[&'p str]) -> &'p str {
        pieces[self.below(pieces.len())]
    }

    fn joined(&mut self, pieces: &[&str], most: usize) -> String {
        let count = 1 + self.below(most);
        (0..count).map(|_| self.pick(pieces)).collect()
    }
}

const VALUE_PIECES: &[&str] = &[
    "[",
    "]",
    "(",
    ")",
    "](",
    "](u)",
    "[a](u)",
    "[b",
    "\"",
    "\\",
    ",",
    " ",
    "a",
    "`",
    "<",
    ">",
    "$",
    " #k:",
    " %g",
    "https://a.b",
];
const NAME_PIECES: &[&str] = &[
    "[", "]", "(", ")", "](", "](u)", "[a](u)", "[b", "\"", ",", " ", "a", " #k:", " #j:[c", " %g",
    " $i",
];
const WRITTEN: &[&str] = &["[a](u)", "[b, c](v \"t\")", "[ #k:x](w)", "[a](v)"];

#[test]
fn a_run_of_edits_never_changes_what_was_not_touched() {
    let mut random = Random(20);
    for round in 0..1500 {
        let lead = if round % 3 == 0 { "## " } else { "- " };
        let mut source = format!("{MD}# R\n\n{lead}n\n");
        let mut tags: Vec<Row> = Vec::new();
        let mut trail: Vec<String> = Vec::new();
        for _ in 0..6 {
            let key = random.pick(&["k", "#x", "owner"]);
            let place = tags.iter().position(|(known, _)| known == key);
            let known: Vec<(String, Option<String>)> =
                place.map_or_else(Vec::new, |at| tags[at].1.clone());
            // 足す値: `[表示](URL)` と書いたものか、文字
            let value = if random.below(3) == 0 {
                let written = random.pick(WRITTEN);
                let text = &written[1..written.find(']').expect("] がある")];
                (text.to_string(), Some(written.to_string()))
            } else {
                (random.joined(VALUE_PIECES, 4), None)
            };
            let exactly = tag_ref(key, Some(&value.0), value.1.as_deref());
            let op = match random.below(5) {
                0 => {
                    let label = format!("n{}", random.joined(NAME_PIECES, 5));
                    json!({ "kind": "renameNode", "node": target(&source, 2), "label": label })
                }
                1 | 2 => {
                    match place {
                        None => tags.push((key.to_string(), vec![value])),
                        Some(at) if known.iter().all(|(text, _)| *text == value.0) => {
                            if known.is_empty() {
                                tags[at].1.push(value);
                            } else {
                                tags.remove(at);
                            }
                        }
                        Some(at) if known.iter().any(|(text, _)| *text == value.0) => {
                            tags[at].1.retain(|(text, _)| *text != value.0);
                        }
                        Some(at) => tags[at].1.push(value),
                    }
                    json!({ "kind": "toggleTag", "nodes": [target(&source, 2)], "key": key, "value": exactly["value"], "exact": true, "written": exactly.get("written") })
                }
                3 if !known.is_empty() => {
                    let old = &known[random.below(known.len())];
                    let at = place.expect("値のあるタグ");
                    let index = known.iter().position(|value| value == old);
                    let typed = match &value.1 {
                        Some(written) => written.clone(),
                        None => value.0.clone(),
                    };
                    let input = value.1.is_some();
                    let text = typed.trim();
                    let new = if input {
                        Some(value.clone())
                    } else {
                        (!text.is_empty()).then(|| (text.to_string(), None))
                    };
                    let values = &mut tags[at].1;
                    let index = index.expect("その値がある");
                    match new {
                        // 同じ値がもうあれば、直す前の値を外すだけ
                        Some(new) if new != *old && values.contains(&new) => {
                            values.remove(index);
                        }
                        Some(new) => values[index] = new,
                        None if values.len() > 1 && old.0.is_empty() => {}
                        None => {
                            values.remove(index);
                        }
                    }
                    json!({
                        "kind": "setTag", "nodes": [target(&source, 2)], "key": key, "value": typed, "replaceKey": null,
                        "replace": tag_ref(key, Some(&old.0), old.1.as_deref()), "input": input,
                    })
                }
                4 if !known.is_empty() => {
                    let old = &known[random.below(known.len())];
                    let at = place.expect("値のあるタグ");
                    tags[at].1.retain(|value| value != old);
                    if tags[at].1.is_empty() {
                        tags.remove(at);
                    }
                    json!({ "kind": "removeTag", "nodes": [target(&source, 2)], "key": "", "tag": tag_ref(key, Some(&old.0), old.1.as_deref()) })
                }
                _ => continue,
            };
            trail.push(format!("{source}\n{op}"));
            let result = run(&source, op.clone());
            if result["status"] != "unchanged" {
                assert_eq!(result["status"], "edited", "{result}\n{}", trail.join("\n"));
                source = applied(&source, &result);
            }
            assert_eq!(rows(&source, 2), tags, "{source}\n{}", trail.join("\n"));
            if op["kind"] == "renameNode" {
                let label = op["label"].as_str().expect("文字").trim().to_string();
                assert_eq!(label_of(&source, 2), label, "{}", trail.join("\n"));
            }
        }
    }
}

// ---- markdag キーのない文書 ----

// 図全体の向きを書く操作。markdag キーがなければ足す
fn add_key(source: &str) -> Value {
    run(source, json!({ "kind": "setDirection", "direction": "TB" }))
}

fn hrefs(source: &str) -> Vec<String> {
    let nodes = parse_document(source).nodes.into_iter();
    let links = nodes.flat_map(|node| node.tags).flat_map(|tag| tag.links);
    links.map(|link| link.href).collect()
}

#[test]
fn adding_the_key_reads_the_links_at_the_end_of_a_line_as_tags() {
    let cases: [(&str, &[&str]); 13] = [
        ("- n #k:[PR 12](/1)", &["/1"]),
        ("- n #k:[a](/1)", &["/1"]),
        (
            "- [題](/0) #k:[a b](/1),[c d](/2) #m:[e f](/3)",
            &["/1", "/2", "/3"],
        ),
        ("- n #k:[a b](/1)\n  [続き](/2)", &["/1"]),
        ("## n #k:[a b](/1)", &["/1"]),
        ("- #k:[a b](/1)", &["/1"]),
        // 図のリンクの形に直る URL
        ("- n #k:[a b](</日 本>)", &["/%E6%97%A5%20%E6%9C%AC"]),
        // 名前とタグに同じ行き先がある
        (
            "- [n](/1) [m](/2) #k:[a b](/1),[c d](/2)\n  [続き](/1)",
            &["/1", "/2"],
        ),
        ("- [n](/1) [m](/2) #k:[a b](/1)", &["/1"]),
        // 離して書いた同じキーは、値がまとまる
        (
            "- n #k:[a b](/1) #m:[c d](/2) #k:[e f](/3)",
            &["/1", "/3", "/2"],
        ),
        // 前の字が、キーのない文書ではリンクを隠している
        ("- n ` #k:[a b](/1),[c` d](/2)", &["/1", "/2"]),
        ("- n ` #k:[a` b](/1),[c d](/2)", &["/1", "/2"]),
        ("- n <b #k:[a b](/1)> #k:[c d](/2)", &["/2"]),
    ];
    for (line, expected) in cases {
        let sibling = if line.starts_with('#') { "## z" } else { "- z" };
        let source = format!("# R\n\n{line}\n{sibling}\n");
        let result = add_key(&source);
        assert_eq!(result["status"], "edited", "{line:?}");
        let written = applied(&source, &result);
        assert!(written.ends_with(&source), "本文は変わらない: {written:?}");
        assert_eq!(hrefs(&written), expected, "{line:?}");
        let notes = result["notes"].as_array().expect("notes は配列");
        assert_eq!(notes[1]["count"], 1, "読み方の変わったノード: {notes:?}");
    }
}

#[test]
fn an_item_that_opens_with_a_quote_keeps_its_links_when_the_key_is_added() {
    for line in [
        "- > [n](/0) #k:[a b](/1)",
        "- > [n](/0) #k:[a b](/1)\n  > [m](/2)",
        "- > [n](/0) #k:[a b](/1)\n  > - [m](/2)",
    ] {
        let source = format!("# R\n\n{line}\n- z\n");
        let written = applied(&source, &add_key(&source));
        assert!(written.contains("[a b](/1)"), "{written:?}");
        assert_eq!(hrefs(&written), ["/1"], "{line:?}");
    }
}

#[test]
fn adding_the_key_is_refused_when_a_link_or_an_image_would_become_text() {
    for line in [
        r#"- n #k:"[a](/1)""#,
        r#"- n #k:"[a](/1)",[b c](/2)"#,
        "- n #k:[![絵 1](p.png)](/1)",
        "- n #k:![絵](p.png),[b c](/2)",
        // 囲んだ値のリンクは、同じ行き先のタグがあっても残らない
        r#"- n #k:"[x](/1)",[a b](/1)"#,
        // 印を除くと、隠れていたリンクが名前に出る
        "- n ` [x](/1) #k:`",
        "- > n ` [x](/1) #k:`",
    ] {
        let source = format!("# R\n\n{line}\n");
        assert_reason(&add_key(&source), "refused", "structure-changed");
    }
}

// 断った理由の文
fn message_of(result: &Value) -> &str {
    assert_reason(result, "refused", "structure-changed");
    result["reason"]["message"].as_str().expect("文がある")
}

#[test]
fn adding_the_key_is_refused_when_a_link_leaves_the_diagram() {
    // (原文、消えるもののある行、消えるもの)
    for (source, line, what) in [
        // 印だけの項目が、ただ 1 つの子なので、ノードごと消える
        ("# R\n- #k:[a](u)\n", 2, "リンク"),
        ("# R\n\n- n\n  - #k:[a](u)\n- z\n", 4, "リンク"),
        ("---\ntitle: t\n---\n# R\n- #k:[a](u)\n", 5, "リンク"),
        // コードの範囲が変わり、押せた所が文字に、コードの中だった別の所がリンクになる。行き先は同じでも、別の所
        (
            "# R\n- n #k:\"[x](/1)\" #j:` #a:[a](/1) #j:`\n- z\n",
            2,
            "リンク",
        ),
        (
            "# R\n- n #k:\"[keep](u)\" #m:` #l:[other`](u)\n",
            2,
            "リンク",
        ),
        ("# R\n- n #k:\"![i](u)\" #m:` #l:[other`](u)\n", 2, "画像"),
        ("# R\n- n #k:![i](u),[a](u)\n- z\n", 2, "画像"),
        ("# R\n- n #k:[a b](u) #q:\"[keep](v)\"\n- z\n", 2, "リンク"),
        // 値の表示の中の画像は、文字になる
        ("# R\n- z\n- n #k:[![i](p.png)](u)\n", 3, "画像"),
    ] {
        let message = message_of(&add_key(source)).to_string();
        let expected = format!("{line} 行目の{what}が図から消える");
        assert!(message.contains(&expected), "{source:?}: {message}");
    }
}

#[test]
fn a_refusal_tells_the_line_of_the_source_it_was_given() {
    // キーを足す前に、項目の印の行から始まるコードを次の行へ移すので、途中の原文では行がずれる
    let source = "# R\n- ```\n  c\n  ```\n- n #k:\"[x](/1)\"\n";
    let message = message_of(&add_key(source)).to_string();
    assert!(message.contains("5 行目のリンク"), "{message}");
    // リンクは関わらない断り
    let other = "# R\n- n ` [x](/1) #k:`\n";
    let message = message_of(&add_key(other)).to_string();
    assert!(!message.contains("図から消える"), "{message}");
}

#[test]
fn a_refusal_tells_the_line_below_a_rewritten_heading() {
    // 下線の見出しに印を書くと、先に下線の行を外すので、途中の原文では下の行がずれる
    let marked = json!({ "kind": "setTag", "key": "m", "value": "v", "replaceKey": null });
    let toggled = json!({ "kind": "toggleTag", "key": "m", "value": "v" });
    let grouped = json!({ "kind": "groupNodes" });
    let one = "R\n===\n\n- n #k:\"[x](u)\"\n";
    let two = "# T\n\nR\n---\n\nS\n---\n\n- n #k:\"[x](u)\"\n";
    for (source, ids, op, line) in [
        (one, vec![1], &marked, 4),
        (one, vec![1], &toggled, 4),
        (two, vec![2, 3], &marked, 9),
        (two, vec![2, 3], &toggled, 9),
        (two, vec![2, 3], &grouped, 9),
        ("# R\n- - a\n- n #k:\"[x](u)\"\n", vec![2], &marked, 3),
    ] {
        let message = message_of(&op_on(source, &ids, op.clone())).to_string();
        let expected = format!("{line} 行目のリンク");
        assert!(message.contains(&expected), "{op} {source:?}: {message}");
    }
}

#[test]
fn links_left_in_the_text_stay_where_they_were() {
    // キーを足すと、下の行のコードの範囲が変わり、同じ行き先の別の所がリンクになる
    for body in [
        "- n #k:[tag](v) #m:`\n  [new](u)` [old](u)`",
        "- n #k:[tag](v) #m:`\n  ![new](u)` ![old](u)`",
        "- [keep](u) #k:[tag](v) #m:`\n  [new](u)` [old](u)`",
        "## n #k:[tag](v)\n\n- m #k:[tag](v) #m:`\n  [new](u)` [old](u)`",
    ] {
        let source = format!("# R\n{body}\n");
        let message = message_of(&add_key(&source)).to_string();
        assert!(message.contains("図から消える"), "{source:?}: {message}");
    }
    // 見出しと下の段落が 1 つの段落になると入れ替わるので、見出しを次の行へ分けて、どれも残す
    let source = "# R\n- # n [a`](u) #k:[tag](v)\n  [old`](u) [new`](u)\n";
    let written = applied(source, &add_key(source));
    let rest = source.replace("- # n", "-\n  # n");
    assert!(written.ends_with(&rest), "{written:?}");
    for body in [
        // タグへ移るリンクのない段落は、入れ替わっても今までどおり通る
        "- n #k:v #m:`\n  [new](u)` [old](u)`",
        // どのリンクも、もとの所に残る
        "- [n](u) ![i](u) #k:[tag](u)\n  [b](u) ![i](u)\n  [c](u)",
        "- n #k:[PR 12](u)\n[lazy](u) と ![i](p)\n  - 子 [d](u) #k:[e](u)\n    [f](u)",
        "1. n [r] #k:[PR 12](u)\n   <https://a.b> [r]\n\n[r]: /r",
        "- [ ] 日本 [n](u) #k:[PR 12](u)\n      [b](u)",
        "- n #k:[PR 12](u)\n\t[b](u)\t[c](u)",
    ] {
        let source = format!("# R\n{body}\n");
        for source in [source.replace('\n', "\r\n"), source] {
            let written = applied(&source, &add_key(&source));
            assert!(written.ends_with(&source), "{source:?}: {written:?}");
        }
    }
}

#[test]
fn links_left_in_the_text_may_move_with_their_line() {
    // キーを足すときに、行の頭や字下げを書き直すか、行の頭を字に読む文書。リンクの前の字が変わっても、同じ所のリンク
    for source in [
        "- # n [a](u) #k:[t](u)\n  [b](u)\n",
        "# R\n- > n [a](u) #k:[t](u)\n  > [b](u)\n",
        "# R\n- - n [a](u) #k:[t](u)\n    [b](u)\n",
        "# R\n- <b>n</b> [a](u) #k:[t](u)\n  [b](u)\n",
        "# R\n- ```\n  c\n  ```\n- n [a](u) #k:[t](u)\n  [b](u)\n",
    ] {
        let written = applied(source, &add_key(source));
        assert_eq!(drawn_links(&written), ["a", "b"], "{written:?}");
        assert_eq!(hrefs(&written), ["u"], "{written:?}");
        let nodes = parse_document(&written).nodes.into_iter();
        let tags: Vec<_> = nodes.flat_map(|node| node.tags).collect();
        assert_eq!(tags.len(), 1, "{written:?}");
        assert_eq!(tags[0].values, ["t"], "{written:?}");
    }
}

// 図の字の中の、押せるリンクの表示の文字 (文書の順)
fn drawn_links(source: &str) -> Vec<String> {
    let nodes = parse_document(source).nodes;
    let html: String = nodes.iter().map(|node| node.html.as_str()).collect();
    let link = Regex::new(r"(?s)<!--.*?-->|<a\s[^>]*>(.*?)</a>").expect("固定の正規表現");
    let labels = link.captures_iter(&html).filter_map(|found| found.get(1));
    labels.map(|label| label.as_str().to_string()).collect()
}

#[test]
fn html_links_left_in_the_text_stay_where_they_were() {
    // キーを足すと、下の行のコードの範囲が変わり、HTML で書いたリンクや画像が消えるか、入れ替わるか、新しくできる
    for (body, lost) in [
        (
            "- n #k:[a](u) #m:`\n  <a href=\"v\">new</a>` <a href=\"v\">old</a>`",
            Some("3 行目のリンク"),
        ),
        (
            "- n #k:[a](u) #m:`\n  <img src=\"v\">` <IMG src=\"v\">`",
            Some("3 行目の画像"),
        ),
        (
            "- n #k:[a](u) #m:`\n  z` <a href=\"v\">old</a>`",
            Some("3 行目のリンク"),
        ),
        ("- n #k:[a](u) #m:`\n  <a href=\"v\">new</a>` z`", None),
        (
            "- n #k:[a](u) #m:`\n  z\n  <a\n  href=\"v\">new</a>` <a\n  href=\"v\">old</a>`",
            Some("5 行目のリンク"),
        ),
        // Markdown のリンクと HTML のリンクの組
        (
            "- n #k:[a](u) #m:`\n  [new](v)` <a href=\"v\">old</a>`",
            Some("3 行目のリンク"),
        ),
        (
            "## n #k:[a](u)\n\n- m #k:[a](u) #m:`\n  z` <a href=\"v\">old</a>`",
            Some("5 行目のリンク"),
        ),
    ] {
        let source = format!("# R\n{body}\n");
        for source in [source.replace('\n', "\r\n"), source] {
            let message = message_of(&add_key(&source)).to_string();
            assert_eq!(
                message.contains("図から消える"),
                lost.is_some(),
                "{source:?}: {message}"
            );
            assert!(
                message.contains(lost.unwrap_or("")),
                "{source:?}: {message}"
            );
        }
    }
}

#[test]
fn html_that_stays_does_not_keep_the_key_from_being_added() {
    // (本文、キーを足したあとの図の、押せるリンク)
    let cases: [(&str, &[&str]); 14] = [
        (
            "- n #k:[a](u)\n  y <a href=\"v\">x</a> <img src=\"v\">",
            &["x"],
        ),
        ("- n #k:[a](u)\n  y <a\n  href=\"v\">x</a>", &["x"]),
        (
            "- n #k:[a](u)\n  `<a href=\"v\">` <a href=\"v\">x</a>",
            &["x"],
        ),
        ("- n #k:[a](u)\n  \0<a href=\"v\">x</a>", &["x"]),
        (
            "1. n #k:[a](u)\n<a href=\"v\">x</a>\n   - 子 #k:[a](u)\n     <a href=\"v\">y</a>",
            &["x", "y"],
        ),
        ("- # n #k:[a](u)\n  y <a href=\"v\">x</a>", &["x"]),
        ("- > n #k:[a](u)\n  > y <a href=\"v\">x</a>", &["x"]),
        // 見出しの下の HTML のブロックは、段落の続きになってもリンクのまま
        ("- # n #k:[a](u)\n  <a href=\"v\">\n  x</a>", &["<br>\nx"]),
        (
            "- # n #k:[a](u)\n  <div>\n  <!-- <a href=\"v\"> -->\n  <a href=\"v\">x</a></div>",
            &["x"],
        ),
        // 1 行目の HTML は、キーのある文書では字
        ("- n #k:[a](u) #j:\"<a href=v>old</a>\"", &[]),
        ("- n <a href=\"v\">x</a> #k:[a](u)", &[]),
        ("## n <img src=\"v\"> #k:[a](u)", &[]),
        // ほかの HTML は見ない
        (
            "- n #k:[a](u) #m:`\n  z` <b>x</b> <abbr>y</abbr> <a-b>z</a-b>`",
            &[],
        ),
        // タグへ移るリンクのない段落では、HTML を見ない
        (
            "- n #k:a #m:`\n  <a href=\"v\">new</a>` <a href=\"v\">old</a>`",
            &["new"],
        ),
    ];
    for (body, expected) in cases {
        let source = format!("# R\n{body}\n");
        let written = applied(&source, &add_key(&source));
        assert!(written.ends_with(&source), "{source:?}: {written:?}");
        assert_eq!(drawn_links(&written), expected, "{written:?}");
    }
    // 見出しの字のコードが下の HTML のブロックまで届くので、見出しを次の行へ分けて、リンクを残す
    let source = "# R\n- # n ` #k:[a](u)\n  <a href=\"v\">\n  x` y</a>\n";
    let written = applied(source, &add_key(source));
    let rest = source.replace("- # n", "-\n  # n");
    assert!(written.ends_with(&rest), "{written:?}");
}

#[test]
fn reading_many_html_links_does_not_take_the_square_of_the_time() {
    let link = r#"<a href="v">x</a>"#;
    for source in [
        format!("# R\n\n<div>{}</div>\n", link.repeat(100_000)),
        format!("# R\n\n<!-- {}\n", format!("{link} <!-- ").repeat(100_000)),
        format!(
            "# R\n\n<div>\n{}</div>\n",
            format!("{link}\n").repeat(100_000)
        ),
    ] {
        let start = Instant::now();
        assert!(!parse_document(&source).nodes.is_empty());
        let taken = start.elapsed();
        assert!(
            taken < Duration::from_secs(20),
            "{:?}: {taken:?}",
            &source[..20]
        );
    }
    let row = format!("- {link} #k:[a](u)\n");
    let source = format!("{}\n# R\n- z\n", row.repeat(20_000));
    let start = Instant::now();
    applied(&source, &add_key(&source));
    let taken = start.elapsed();
    assert!(
        taken < Duration::from_secs(20),
        "見出しより前の項目: {taken:?}"
    );
}

#[test]
fn without_a_link_that_becomes_a_tag_only_the_destinations_are_compared() {
    // 8ac1ee6 と同じく、リンクと画像の違いも場所も見ない。行き先の並びが変われば断る
    for body in [
        "- n #k:v #m:`\n  [new](u)` ![old](u)`",
        "- n #k:v #m:`\n  ![new](u)` [old](u)`",
        "- n #k #m:`\n  ![new](u)` [old](u)`",
    ] {
        let source = format!("# R\n{body}\n");
        let written = applied(&source, &add_key(&source));
        assert!(written.ends_with(&source), "{source:?}: {written:?}");
    }
    let source = "# R\n- n #k:v #m:`\n  [new](u)` ![old](w)`\n";
    assert!(message_of(&add_key(source)).contains("3 行目の画像"));
}

#[test]
fn adding_the_key_finds_the_links_beside_a_nul() {
    let nuls = "\0".repeat(8);
    // (原文、足したあとのタグのリンク、字に残るリンク)
    let cases: [(String, usize, &[&str]); 4] = [
        ("# R\n- n\0 #k:[PR 12](u)\n".to_string(), 1, &[]),
        // NUL の付いた値は印に読まないので、名前のリンクのまま
        ("# R\n- n #k:[PR 12](u)\0\n- z\n".to_string(), 0, &["PR 12"]),
        (
            "# R\n- \0[n](u)\0 #k:[PR 12](u)\n  \0[b](u)\n".to_string(),
            1,
            &["n", "b"],
        ),
        (
            format!("# R\n- 日{nuls} ![i](u) #k:[a](u),[b](u)\n"),
            2,
            &[],
        ),
    ];
    for (source, tagged, left) in cases {
        let written = applied(&source, &add_key(&source));
        assert!(written.ends_with(&source), "{source:?}: {written:?}");
        assert_eq!(hrefs(&written).len(), tagged, "{written:?}");
        assert_eq!(drawn_links(&written), left, "{written:?}");
    }
    let source = format!("# R\n- n{nuls} #k:\"[x](u)\" #m:` #l:[other`](u)\n");
    let message = message_of(&add_key(&source)).to_string();
    assert!(message.contains("2 行目のリンク"), "{message}");
}

#[test]
fn adding_the_key_goes_through_when_every_link_reaches_a_tag() {
    for source in [
        "# R\n- n #k:[a](u)\n",
        "# R\n- #k:[a](u)\n- z\n",
        "# R #k:[a](u)\n",
        "- n #k:[a](u)\n",
        "# R\n- [n](u) #k:[a](u),[b](u) #j:[c](u)\n",
        "# R\n- ![i](u) #k:[a](u)\n",
        // 最初の見出しより前の項目は、図に出ないまま
        "- n #k:[a](u)\n\n# R\n- z\n",
        // 印だけで消える項目に、リンクはない
        "# R\n- #k:a\n",
    ] {
        let written = applied(source, &add_key(source));
        assert!(written.ends_with(source), "{source:?}: {written:?}");
    }
}

#[test]
fn every_operation_that_adds_the_key_goes_through_with_a_link_in_the_name() {
    let source = "# R\n\n- n #k:[PR 12](/1)\n- z\n";
    let [n, z] = [2, 3].map(|id| target(source, id));
    for op in [
        json!({ "kind": "defineGroup" }),
        json!({ "kind": "groupNodes", "nodes": [n, z] }),
        json!({ "kind": "setTag", "nodes": [n, z], "key": "m", "value": "v", "replaceKey": null }),
        json!({ "kind": "toggleTag", "nodes": [z], "key": "m", "value": "v" }),
        json!({ "kind": "addRelation", "from": n, "to": z }),
        json!({ "kind": "joinIntoNew", "sources": [n, z], "label": "x" }),
    ] {
        let written = applied(source, &run(source, op.clone()));
        assert!(written.contains("- n #k:[PR 12](/1)"), "{op}: {written:?}");
        assert_eq!(hrefs(&written), ["/1"], "{op}");
    }
}
