// タグの値のリンクの差分。データ (NodeDiff の tags と changes) と、一覧の文字の両方を確かめる。
use markdag_core::diff::compare;
use markdag_core::diff::format::format_diff;
use markdag_core::diff::types::{CountedDiff, DiffInput};
use markdag_core::diff::visible::{initial_visibility, visible_diff};
use serde_json::{Value, json};

fn input(head: &str, marks: &str) -> DiffInput {
    DiffInput {
        source: format!("---\nmarkdag:{head}\n---\n# R\n\n- a {marks}\n"),
        ..DiffInput::default()
    }
}

// 印だけが違う 2 つの文書を比べた、データと一覧の文字
fn compared(base: &str, next: &str) -> (Value, String) {
    let comparison = compare(&input("", base), &input("", next));
    let visible = visible_diff(
        &CountedDiff::from(&comparison.diff),
        &initial_visibility(&comparison.next),
    );
    let diff = serde_json::to_value(&comparison.diff).expect("JSON にできる");
    (diff, format_diff(&comparison, &visible))
}

// 変わったノードの変化の種類とタグの変化。変わっていなければ None
fn tags_of(base: &str, next: &str) -> Option<(Value, Value)> {
    let (diff, _) = compared(base, next);
    let nodes = diff["nodes"].as_array().expect("並び");
    assert!(nodes.len() <= 1, "{base} → {next}");
    let node = nodes.first()?;
    assert_eq!(node["match"], "exact", "{base} → {next}");
    Some((node["changes"].clone(), node["tags"].clone()))
}

// 一覧の文字の、件数とノードの行を除いた残り
fn listed(base: &str, next: &str) -> Vec<String> {
    let (_, text) = compared(base, next);
    (text.lines().skip(3))
        .map(|line| line.trim_start().to_string())
        .collect()
}

fn kind(kind: &str) -> Value {
    json!([{ "kind": kind, "surface": "tags" }])
}

fn to(href: &str) -> Value {
    json!({ "href": href })
}

fn link(value: &str, from: Value, to: Value) -> Value {
    json!({ "value": value, "from": from, "to": to })
}

// 値の増減のない、キー 1 つの変化
fn only_links(key: &str, links: Value) -> Value {
    json!([{ "key": key, "status": "changed", "added": [], "removed": [], "links": links }])
}

const NULL: Value = Value::Null;

#[test]
fn a_change_of_the_link_alone_is_a_tag_link_change() {
    for (base, next, key, links) in [
        // 移る先
        (
            "#tagid:[1281](ter://tagid/1281)",
            "#tagid:[1281](ter://tagid/1282)",
            "tagid",
            json!([link("1281", to("ter://tagid/1281"), to("ter://tagid/1282"))]),
        ),
        // 付いた、外れた
        (
            "#k:a",
            "#k:[a](https://a.b)",
            "k",
            json!([link("a", NULL, to("https://a.b"))]),
        ),
        (
            "#k:[a](https://a.b)",
            "#k:a",
            "k",
            json!([link("a", to("https://a.b"), NULL)]),
        ),
        // 題だけ
        (
            "#k:[a](u \"x\")",
            "#k:[a](u \"y\")",
            "k",
            json!([link(
                "a",
                json!({ "href": "u", "title": "x" }),
                json!({ "href": "u", "title": "y" })
            )]),
        ),
        (
            "#k:[a](u)",
            "#k:[a](u \"y\")",
            "k",
            json!([link("a", to("u"), json!({ "href": "u", "title": "y" }))]),
        ),
        // 複数の値の 1 つだけ
        (
            "#k:[a](u),b,[c](v)",
            "#k:[a](u),b,[c](w)",
            "k",
            json!([link("c", to("v"), to("w"))]),
        ),
        // URL をそのまま書いた値も、リンクとして比べる
        (
            "#k:https://a.b",
            "#k:[https://a.b](https://c.d)",
            "k",
            json!([link("https://a.b", to("https://a.b"), to("https://c.d"))]),
        ),
    ] {
        assert_eq!(
            tags_of(base, next),
            Some((kind("tag-link"), only_links(key, links))),
            "{base} → {next}"
        );
    }
}

#[test]
fn a_different_way_of_writing_the_same_link_is_no_change() {
    for (base, next) in [
        ("#k:[a](u)", "#k:[a](u)"),
        ("#k:[a](u \"x\")", "#k:[a](<u> 'x')"),
        ("#k:[a](u),[b](v)", "#k:[b](v),[a](u)"),
        ("#k:https://a.b", "#k:[https://a.b](https://a.b)"),
        ("#k:[a](u) #m:[a](v)", "#m:[a](v) #k:[a](u)"),
        ("#k:[a](u),[b](v)", "#k:[a](u) #k:[b](v)"),
    ] {
        assert_eq!(tags_of(base, next), None, "{base} → {next}");
    }
}

#[test]
fn a_change_of_values_is_a_tag_change_with_or_without_links() {
    // 値の増減とリンクの違いが、同じキーにある
    assert_eq!(
        tags_of("#k:[a](u),b", "#k:[a](v),c"),
        Some((
            kind("tag"),
            json!([{
                "key": "k", "status": "changed", "added": ["c"], "removed": ["b"],
                "links": [link("a", to("u"), to("v"))],
            }])
        ))
    );
    // 別のキーにある
    assert_eq!(
        tags_of("#k:[a](u) #m:x", "#k:[a](v) #m:y"),
        Some((
            kind("tag"),
            json!([
                { "key": "k", "status": "changed", "added": [], "removed": [], "links": [link("a", to("u"), to("v"))] },
                { "key": "m", "status": "changed", "added": ["y"], "removed": ["x"] },
            ])
        ))
    );
    // 片方にしかない値とキーのリンクは、links に入れない
    for (base, next, tags) in [
        (
            "#k:[a](u)",
            "#k:[b](u)",
            json!([{ "key": "k", "status": "changed", "added": ["b"], "removed": ["a"] }]),
        ),
        (
            "",
            "#k:[a](u)",
            json!([{ "key": "k", "status": "added", "added": ["a"], "removed": [] }]),
        ),
        (
            "#k:[a](u)",
            "",
            json!([{ "key": "k", "status": "removed", "added": [], "removed": ["a"] }]),
        ),
        (
            "#m:[a](u)",
            "#m:[a](u) #k",
            json!([{ "key": "k", "status": "added", "added": [], "removed": [] }]),
        ),
        (
            "#k:[a](u)",
            "#k",
            json!([{ "key": "k", "status": "changed", "added": [], "removed": ["a"] }]),
        ),
    ] {
        assert_eq!(
            tags_of(base, next),
            Some((kind("tag"), tags)),
            "{base} → {next}"
        );
    }
}

#[test]
fn values_that_look_the_same_are_paired_in_order() {
    for (base, next, links) in [
        // 片方だけを変える
        (
            "#pr:[PR](a),[PR](b)",
            "#pr:[PR](a),[PR](c)",
            json!([link("PR", to("b"), to("c"))]),
        ),
        // 入れ替えると、2 件の変化
        (
            "#pr:[PR](a),[PR](b)",
            "#pr:[PR](b),[PR](a)",
            json!([link("PR", to("a"), to("b")), link("PR", to("b"), to("a"))]),
        ),
        // 数が違うときは、同じリンクどうしを先に除く
        (
            "#pr:[PR](a),[PR](b)",
            "#pr:[PR](b)",
            json!([link("PR", to("a"), NULL)]),
        ),
        (
            "#pr:[PR](b)",
            "#pr:[PR](a),[PR](b)",
            json!([link("PR", NULL, to("a"))]),
        ),
        (
            "#pr:[PR](a),[PR](b),[PR](c)",
            "#pr:[PR](d),[PR](c)",
            json!([link("PR", to("a"), to("d")), link("PR", to("b"), NULL)]),
        ),
        // 同じリンクが 2 つあったときに除くのは、1 つずつ
        (
            "#pr:[PR](a),[PR](a)",
            "#pr:[PR](a)",
            json!([link("PR", to("a"), NULL)]),
        ),
        // 題が違えば、同じリンクではない
        (
            "#pr:[PR](a \"x\"),[PR](a)",
            "#pr:[PR](a)",
            json!([link("PR", json!({ "href": "a", "title": "x" }), NULL)]),
        ),
        // リンクのない値も、同じ表示なら組にする
        (
            "#pr:PR,[PR](a)",
            "#pr:[PR](b)",
            json!([link("PR", NULL, to("b")), link("PR", to("a"), NULL)]),
        ),
        // 余ったものがリンクのない値なら、入れない
        (
            "#pr:[PR](a),PR",
            "#pr:[PR](b)",
            json!([link("PR", to("a"), to("b"))]),
        ),
        // 同じキーを 2 回書いたものは、合わせて並べる
        (
            "#pr:[PR](a) #pr:[PR](b)",
            "#pr:[PR](a),[PR](c)",
            json!([link("PR", to("b"), to("c"))]),
        ),
        // 値ごとに、後の原文で始めに出た順
        (
            "#pr:[x](a),[y](a),[x](b)",
            "#pr:[y](c),[x](c),[x](d)",
            json!([
                link("y", to("a"), to("c")),
                link("x", to("a"), to("c")),
                link("x", to("b"), to("d")),
            ]),
        ),
    ] {
        assert_eq!(
            tags_of(base, next),
            Some((kind("tag-link"), only_links("pr", links))),
            "{base} → {next}"
        );
    }
    // 増えたのがリンクのない同じ値だけなら、変化ではない
    for (base, next) in [
        ("#pr:PR", "#pr:PR,PR"),
        ("#pr:[PR](a),PR", "#pr:[PR](a)"),
        ("#pr:[PR](a)", "#pr:PR,[PR](a)"),
    ] {
        assert_eq!(tags_of(base, next), None, "{base} → {next}");
    }
}

#[test]
fn the_list_shows_the_key_the_value_and_both_links() {
    for (base, next, lines) in [
        (
            "#tagid:[1281](ter://tagid/1281)",
            "#tagid:[1281](ter://tagid/1282)",
            &["タグのリンク: #tagid:1281 ter://tagid/1281 → ter://tagid/1282"] as &[&str],
        ),
        (
            "#k:a,[b](v)",
            "#k:[a](u),b",
            &["タグのリンク: #k:a なし → u、#k:b v → なし"],
        ),
        // 題は、違うときだけ書く
        (
            "#k:[a](u \"x\")",
            "#k:[a](v \"x\")",
            &["タグのリンク: #k:a u → v"],
        ),
        (
            "#k:[a](u)",
            "#k:[a](u '\"題\"')",
            &["タグのリンク: #k:a u → u \"\\\"題\\\"\""],
        ),
        (
            "#k:[a](u \"x\")",
            "#k:a",
            &["タグのリンク: #k:a u \"x\" → なし"],
        ),
        // 値は、値の切れ目が見える書き方
        (
            "#pr:[PR 12](u),[a, b](u)",
            "#pr:[PR 12](v),[a, b](v)",
            &["タグのリンク: #pr:\"PR 12\" u → v、#pr:\"a, b\" u → v"],
        ),
        // 値の増減は、リンクの行に分けて書く
        (
            "#k:[a](u),b #m:[c](u)",
            "#k:[a](v),d #m:[c](v)",
            &[
                "タグ: #k:{+d+}[-b-]",
                "タグのリンク: #k:a u → v、#m:c u → v",
            ],
        ),
        // 足した値のリンクは書かない
        ("#k", "#k:[a](u)", &["タグ: #k:{+a+}"]),
    ] {
        assert_eq!(listed(base, next), lines, "{base} → {next}");
    }
}

#[test]
fn a_link_change_is_counted_where_the_tags_are() {
    for (display, count) in [
        ("always", "1 件 / 隠れている差分 0 件"),
        ("never", "0 件 / 隠れている差分 1 件"),
    ] {
        let head = format!("\n    tags:\n        display: {display}");
        let comparison = compare(&input(&head, "#k:[a](u)"), &input(&head, "#k:[a](v)"));
        let visible = visible_diff(
            &CountedDiff::from(&comparison.diff),
            &initial_visibility(&comparison.next),
        );
        let text = format_diff(&comparison, &visible);
        assert_eq!(
            text.lines().nth(1),
            Some(format!("表示中の差分 {count}").as_str()),
            "{display}"
        );
    }
}

// 名前もタグの表示も同じで、リンク先だけが違う兄弟は、題のリンクだけが違う兄弟と同じに見分ける
#[test]
fn same_named_siblings_are_told_apart_by_their_links() {
    let tagged = |links: &str| format!("- 完了 {links}");
    let titled = |url: &str| format!("- [完了]({url})");
    let forms = [
        [
            tagged("#pr:[PR](u)"),
            tagged("#pr:[PR](v)"),
            tagged("#pr:[PR](w)"),
        ],
        [
            tagged("#pr:[PR](u \"x\")"),
            tagged("#pr:[PR](u \"y\")"),
            tagged("#pr:[PR](u)"),
        ],
        [
            tagged("#pr:[PR](u)"),
            tagged("#pr:PR"),
            tagged("#pr:[PR](v)"),
        ],
        // 同じ表示の値が並ぶタグは、書いた順も見る
        [
            tagged("#pr:[PR](u),[PR](v)"),
            tagged("#pr:[PR](v),[PR](u)"),
            tagged("#pr:[PR](v),[PR](v)"),
        ],
        // リンクのない値も、同じ表示の値の中での順に数える
        [
            tagged("#pr:[PR](u),PR"),
            tagged("#pr:PR,[PR](u)"),
            tagged("#pr:[PR](v),PR"),
        ],
        [titled("u"), titled("v"), titled("w")],
    ];
    let of = |items: &[&String]| {
        let items: Vec<&str> = items.iter().map(|item| item.as_str()).collect();
        DiffInput {
            source: format!("---\nmarkdag:\n---\n# R\n\n{}\n", items.join("\n")),
            ..DiffInput::default()
        }
    };
    // 足した・変わったノードの (前の番号, 後の番号) と、消えたノードの前の番号
    let changes = |from: &[&String], to: &[&String]| {
        let diff = compare(&of(from), &of(to)).diff;
        let nodes: Vec<(Option<u32>, u32)> = diff
            .nodes
            .iter()
            .map(|node| (node.base_id, node.id))
            .collect();
        let removed: Vec<u32> = diff.removed.iter().map(|node| node.base_id).collect();
        assert!(diff.nodes.iter().all(|node| node.moved.is_none()));
        (nodes, removed)
    };
    for [a, b, c] in &forms {
        // 消した
        assert_eq!(changes(&[a, b], &[b]), (vec![], vec![2]), "{a} {b}");
        assert_eq!(changes(&[a, b], &[a]), (vec![], vec![3]), "{a} {b}");
        assert_eq!(changes(&[a, b, c], &[a, c]), (vec![], vec![3]), "{a} {b}");
        // 足した
        assert_eq!(changes(&[b], &[a, b]), (vec![(None, 2)], vec![]), "{a} {b}");
        assert_eq!(changes(&[a], &[a, b]), (vec![(None, 3)], vec![]), "{a} {b}");
        // リンクだけを変えた、入れ替えた
        assert_eq!(
            changes(&[a, b], &[a, c]),
            (vec![(Some(3), 3)], vec![]),
            "{a} {b}"
        );
        assert_eq!(
            changes(&[a, b], &[b, a]),
            (vec![(Some(2), 2), (Some(3), 3)], vec![]),
            "{a} {b}"
        );
    }
}
