// タグの値のリンク ([表示](URL "題") の形と、値そのものが URL の形) と、リンクの混ざった印の並びの読み方を、解析の公開の入口で確かめる。
// 題のリンクと同じ読み方になること、リンクに読めない形が前と同じ字のままになること、長い行でも時間が字の数に比例することを見る。
use std::time::{Duration, Instant};

use markdag_core::parse::parse_document;
use markdag_core::types::OutlineNode;
use serde_json::{Value, json};

const HEAD: &str = "---\nmarkdag:\n---\n";

fn nodes(source: &str) -> Vec<OutlineNode> {
    parse_document(source).nodes
}

// ルートの下に 1 行だけ書いた文書の、その行のノード
fn node_of(line: &str) -> OutlineNode {
    nodes(&format!("{HEAD}# R\n{line}\n"))
        .into_iter()
        .nth(1)
        .unwrap_or_else(|| panic!("ノードになるはず: {line:?}"))
}

fn json_of(value: &impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("JSON に書ける")
}

// (値の並び, リンクの並び)。タグは 1 つだけのはず
fn read(value: &str) -> (Value, Value) {
    let node = node_of(&format!("- 題 #k:{value}"));
    assert_eq!(node.html, "題", "{value:?}");
    let tags = json_of(&node.tags);
    assert_eq!(tags.as_array().map(Vec::len), Some(1), "{value:?}: {tags}");
    assert_eq!(tags[0]["key"], "k", "{value:?}");
    (tags[0]["values"].clone(), links_of(&tags[0]))
}

fn links_of(tag: &Value) -> Value {
    tag.get("links").cloned().unwrap_or_else(|| json!([]))
}

fn link(index: u32, href: &str, written: &str) -> Value {
    json!({ "index": index, "href": href, "written": written })
}

fn titled(index: u32, href: &str, title: &str, written: &str) -> Value {
    json!({ "index": index, "href": href, "title": title, "written": written })
}

fn bare(index: u32, href: &str) -> Value {
    json!({ "index": index, "href": href })
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

// ---- 依頼の表 ----

#[test]
fn tag_links_read_the_six_forms() {
    let cases = [
        (
            "#tagid:[1281@mbp](ter://tagid/1281)",
            "tagid",
            json!(["1281@mbp"]),
            json!([link(0, "ter://tagid/1281", "[1281@mbp](ter://tagid/1281)")]),
        ),
        (
            "#pr:[PR 12](https://example.com/12)",
            "pr",
            json!(["PR 12"]),
            json!([link(
                0,
                "https://example.com/12",
                "[PR 12](https://example.com/12)"
            )]),
        ),
        (
            "#pr:https://example.com/12",
            "pr",
            json!(["https://example.com/12"]),
            json!([bare(0, "https://example.com/12")]),
        ),
        (
            "#tagid:ter://tagid/1281",
            "tagid",
            json!(["ter://tagid/1281"]),
            json!([bare(0, "ter://tagid/1281")]),
        ),
        (
            "#owner:[alice](https://a.b/x),bob",
            "owner",
            json!(["alice", "bob"]),
            json!([link(0, "https://a.b/x", "[alice](https://a.b/x)")]),
        ),
        ("#tagid:46@sub1", "tagid", json!(["46@sub1"]), json!([])),
        ("#note:todo:fix", "note", json!(["todo:fix"]), json!([])),
        (
            "#at:2026-12-30T17:45",
            "at",
            json!(["2026-12-30T17:45"]),
            json!([]),
        ),
    ];
    for (mark, key, values, links) in cases {
        let node = node_of(&format!("- 題 {mark}"));
        assert_eq!(node.html, "題", "{mark}");
        assert_eq!(node.ref_text, "題", "{mark}");
        let tags = json_of(&node.tags);
        assert_eq!(tags.as_array().map(Vec::len), Some(1), "{mark}");
        assert_eq!(tags[0]["key"], key, "{mark}");
        assert_eq!(tags[0]["values"], values, "{mark}");
        assert_eq!(links_of(&tags[0]), links, "{mark}");
        // 位置は印の全体。項目の行は frontmatter の 3 行と見出しの次
        assert_eq!(
            tags[0]["at"],
            json!({ "line": 5, "column": 5, "length": mark.chars().count() }),
            "{mark}"
        );
        // リンクがなければ欄を出さない
        assert_eq!(tags[0].get("links").is_some(), links != json!([]), "{mark}");
    }
}

// ---- リンクの形の読み方 ----

#[test]
fn tag_links_read_brackets_escapes_and_titles_like_markdown() {
    for (value, text, href, title) in [
        ("[a](https://a.b/x_(y))", "a", "https://a.b/x_(y)", None),
        ("[a](https://a.b/((x)))", "a", "https://a.b/((x))", None),
        ("[a [b] c](u)", "a [b] c", "u", None),
        (r"[a \] b](u)", "a ] b", "u", None),
        (r"[a\*b](u\)v)", "a*b", "u)v", None),
        ("[a](<u v,w>)", "a", "u%20v,w", None),
        ("[a](<u)v>)", "a", "u)v", None),
        ("[a](u \"t\")", "a", "u", Some("t")),
        ("[a](u 't, \"x\"')", "a", "u", Some("t, \"x\"")),
        ("[a](u (t v))", "a", "u", Some("t v")),
        ("[a](u \"\")", "a", "u", None),
        ("[a, b](https://a.b/x,y)", "a, b", "https://a.b/x,y", None),
        ("[ PR 12 ](u)", " PR 12 ", "u", None),
        ("[a &amp; b](u?x=1&amp;y=2)", "a & b", "u?x=1&y=2", None),
        (r"[a \&amp; b](u)", "a &amp; b", "u", None),
        ("[日本語 😀](https://例え.jp/道)", "日本語 😀", "", None),
        ("[a](b)", "a", "b", None),
        ("[**a** `b]` c](u)", "**a** `b]` c", "u", None),
        (
            "[``PR `]` 12``](https://a.b)",
            "``PR `]` 12``",
            "https://a.b",
            None,
        ),
        ("[a<b c=\"]\">d](u)", "a<b c=\"]\">d", "u", None),
        ("[a $x]$ b](u)", "a $x]$ b", "u", None),
        ("[![i](v) a](u)", "![i](v) a", "u", None),
        (
            "[a](data:image/png;base64,AA)",
            "a",
            "data:image/png;base64,AA",
            None,
        ),
    ] {
        let (values, links) = read(value);
        assert_eq!(values, json!([text]), "{value:?}");
        assert_eq!(links[0]["written"], value, "{value:?}");
        assert_eq!(links[0]["index"], 0, "{value:?}");
        assert_eq!(
            links[0].get("title").cloned(),
            title.map(|title| json!(title)),
            "{value:?}"
        );
        // 題のリンクの href と同じ字になる
        let plain = &nodes(&format!("- a {value}\n"))[0].html;
        let expected = format!("href=\"{}\"", escaped(links[0]["href"].as_str().unwrap()));
        assert!(plain.contains(&expected), "{value:?}: {plain}");
        if !href.is_empty() {
            assert_eq!(links[0]["href"], href, "{value:?}");
        }
    }
}

#[test]
fn tag_links_leave_other_forms_as_written() {
    // 空白のない形は、書いたとおりの値 1 つになる
    for value in [
        "[](https://a.b)",
        "[a]()",
        "[a](<>)",
        "[a](javascript:alert(1))",
        "[a](JavaScript:x)",
        "[a](vbscript:x)",
        "[a](data:text/html;base64)",
        "[a](file:///etc/hosts)",
        "[a](u)tail",
        "[a](b)tail)",
        "[a](u",
        "[a",
        "[a]",
        "[a][b]",
        "[a[b](u)](v)",
        "![a](u)",
        "todo:fix",
        "2026-12-30T17:45",
        "46@sub1",
        "https://",
        "mailto:",
        "://a.b",
        "1a://b",
        "file:///etc/hosts",
        "file://a",
    ] {
        assert_eq!(read(value), (json!([value]), json!([])), "{value:?}");
    }
    // 囲んだ値の中は、書いたとおりの字
    for (value, text) in [
        ("\"[a](https://a.b)\"", "[a](https://a.b)"),
        ("\"https://a.b を見る\"", "https://a.b を見る"),
        ("\" https://a.b\"", " https://a.b"),
    ] {
        assert_eq!(read(value), (json!([text]), json!([])), "{value:?}");
    }
    // 空白のある形は印にならず、題に残る
    for value in ["[ ](https://a.b)", "[&nbsp; ](u)", "[a b](javascript:x)"] {
        let node = node_of(&format!("- 題 #k:{value}"));
        assert_eq!(json_of(&node.tags), json!([]), "{value:?}");
        assert!(node.html.starts_with("題 #k:"), "{value:?}: {}", node.html);
    }
    // リンクの中に別のリンクを持つ形は、解析器がリンクに読むときも読まない
    let node = node_of("- 題 #k:[a [x](u) [y] b](v)");
    assert_eq!(json_of(&node.tags), json!([]));
}

#[test]
fn tag_links_read_url_shaped_values() {
    for (value, text, href) in [
        ("https://a.b", "https://a.b", "https://a.b"),
        ("\"https://a.b/c,d\"", "https://a.b/c,d", "https://a.b/c,d"),
        ("HTTP://A.b/ü", "HTTP://A.b/ü", "HTTP://A.b/%C3%BC"),
        ("mailto:a@b.c", "mailto:a@b.c", "mailto:a@b.c"),
        ("x-y.z+1://q", "x-y.z+1://q", "x-y.z+1://q"),
    ] {
        assert_eq!(
            read(value),
            (json!([text]), json!([bare(0, href)])),
            "{value:?}"
        );
    }
    assert_eq!(
        read("a,https://a.b,,[c](d),\"\",ter://x"),
        (
            json!(["a", "https://a.b", "c", "", "ter://x"]),
            json!([
                bare(1, "https://a.b"),
                link(2, "d", "[c](d)"),
                bare(4, "ter://x")
            ])
        )
    );
}

#[test]
fn tag_links_stay_as_before_while_a_link_is_typed() {
    let whole = "[PR 12](https://example.com/12)";
    for end in 1..whole.len() {
        let typed = &whole[..end];
        let node = node_of(&format!("- 題 #pr:{typed}"));
        // 空白を打ったあとは、閉じるまで印にならない
        if typed.trim_end().contains(' ') {
            assert_eq!(json_of(&node.tags), json!([]), "{typed:?}");
            assert_eq!(node.html, format!("題 #pr:{typed}"), "{typed:?}");
        } else {
            let tags = json_of(&node.tags);
            assert_eq!(tags[0]["values"], json!([typed.trim_end()]), "{typed:?}");
            assert_eq!(links_of(&tags[0]), json!([]), "{typed:?}");
            assert_eq!(node.html, "題", "{typed:?}");
        }
    }
    let tags = json_of(&node_of(&format!("- 題 #pr:{whole}")).tags);
    assert_eq!(tags[0]["values"], json!(["PR 12"]));
}

// ---- 印の並び ----

#[test]
fn tag_links_mix_with_other_marks() {
    let node = node_of("- 題 %g #a:x #pr:[PR 12](https://a.b/12) $n1 #b:\"p q\",[r s](t)  ");
    assert_eq!(node.html, "題");
    assert_eq!(node.groups, ["g"]);
    assert_eq!(node.ref_id.as_deref(), Some("n1"));
    let tags = json_of(&node.tags);
    let read: Vec<(Value, Value, Value)> = tags
        .as_array()
        .expect("配列")
        .iter()
        .map(|tag| (tag["key"].clone(), tag["values"].clone(), links_of(tag)))
        .collect();
    assert_eq!(
        read,
        [
            (json!("a"), json!(["x"]), json!([])),
            (
                json!("pr"),
                json!(["PR 12"]),
                json!([link(0, "https://a.b/12", "[PR 12](https://a.b/12)")])
            ),
            (
                json!("b"),
                json!(["p q", "r s"]),
                json!([link(1, "t", "[r s](t)")])
            ),
        ]
    );
    // 桁と長さは文字で数える
    assert_eq!(
        tags[1]["at"],
        json!({ "line": 5, "column": 13, "length": 27 })
    );
}

#[test]
fn tag_links_stop_at_numbers_and_the_second_id() {
    let node = node_of("- 題 #123 #k:[a b](u)");
    assert_eq!(node.html, "題 #123");
    assert_eq!(json_of(&node.tags)[0]["values"], json!(["a b"]));
    // 数字だけの名前の手前にあるリンクは、印に読まれない
    let node = node_of("- 題 #k:[a](u) #12 %g");
    assert_eq!(node.html, "題 #k:<a href=\"u\">a</a> #12");
    assert_eq!(node.groups, ["g"]);
    assert_eq!(json_of(&node.tags), json!([]));
    let node = node_of("- 題 $a #k:[a b](u) $b");
    assert_eq!(node.html, "題 $a");
    assert_eq!(node.ref_id.as_deref(), Some("b"));
    assert_eq!(json_of(&node.tags)[0]["values"], json!(["a b"]));
    let node = node_of("- 題 #k:[a b](u) $a $b");
    assert_eq!(node.html, "題 #k:<a href=\"u\">a b</a> $a");
}

#[test]
fn tag_links_join_values_of_a_repeated_key() {
    let tags = json_of(&node_of("- 題 #k:a,[b](u) #j:x #k:[c d](v),https://a.b").tags);
    assert_eq!(tags.as_array().map(Vec::len), Some(2));
    assert_eq!(tags[0]["values"], json!(["a", "b", "c d", "https://a.b"]));
    assert_eq!(
        links_of(&tags[0]),
        json!([
            link(1, "u", "[b](u)"),
            link(2, "v", "[c d](v)"),
            bare(3, "https://a.b")
        ])
    );
}

#[test]
fn tag_links_read_every_kind_of_mark_line() {
    let mark = "#pr:[PR 12](https://a.b \"t\")";
    let expected = json!([titled(0, "https://a.b", "t", "[PR 12](https://a.b \"t\")")]);
    for line in [
        format!("## 題 {mark}"),
        format!("- 題 {mark}"),
        format!("- [ ] 題 {mark}"),
        format!("- [/] 題 {mark}"),
        format!("* 題 {mark}\t "),
        format!("- 題 {mark}\r"),
        format!("- 題\t{mark}"),
    ] {
        let node = node_of(&line);
        assert_eq!(node.ref_text, "題", "{line:?}");
        let tags = json_of(&node.tags);
        assert_eq!(tags[0]["values"], json!(["PR 12"]), "{line:?}");
        assert_eq!(links_of(&tags[0]), expected, "{line:?}");
    }
    let node = node_of(&format!("1. 題 {mark}"));
    assert_eq!(node.ref_text, "1. 題");
    assert_eq!(links_of(&json_of(&node.tags)[0]), expected);
    // 行頭に引用の印のある行は、前と同じく印を読まない
    let source = format!("{HEAD}# R\n- a\n  > - 題 {mark}\n");
    assert!(nodes(&source).iter().all(|node| node.tags.is_empty()));
    // markdag のキーのない文書では、印を読まない
    assert!(
        nodes(&format!("- 題 {mark}\n"))
            .iter()
            .all(|node| node.tags.is_empty())
    );
}

#[test]
fn tag_links_keep_links_of_the_title() {
    let node = node_of("- 題 [a](https://a.b) #k:v");
    assert_eq!(node.html, "題 <a href=\"https://a.b\">a</a>");
    assert_eq!(json_of(&node.tags)[0]["values"], json!(["v"]));
    let node = node_of("- 題 [a](https://a.b) #k:[c d](e)");
    assert_eq!(node.html, "題 <a href=\"https://a.b\">a</a>");
    assert_eq!(json_of(&node.tags)[0]["values"], json!(["c d"]));
    // 題のリンクの表示の中の印の字は、印にならない
    let node = node_of("- 題 [a #k:v b](u)");
    assert_eq!(node.html, "題 <a href=\"u\">a #k:v b</a>");
}

#[test]
fn tag_links_read_the_same_whatever_is_written_around() {
    let expected = (json!(["PR 12"]), json!([link(0, "u", "[PR 12](u)")]));
    for before in [
        "題",
        "題 `",
        "題 ``",
        "題 [",
        "題 ![",
        "題 <a b=\"",
        "題 <",
        "題 $x",
        "題 $$",
        "題 [a](",
        "題 [a](<",
        "題 #a:`",
        "題 #a:[",
        "題 #a:[x",
        "題 #a:$b",
        "題 #a:<b",
        "題 `a` #b:`c",
        "題 #a:x`,`y",
        "題 %g`",
    ] {
        for after in [
            "",
            " #z:`",
            " #z:]",
            " #z:x)",
            " #z:$q$",
            " #z:\">\"",
            " %g",
        ] {
            let line = format!("- {before} #pr:[PR 12](u){after}");
            let tags = json_of(&node_of(&line).tags);
            let found = tags
                .as_array()
                .expect("配列")
                .iter()
                .find(|tag| tag["key"] == "pr")
                .unwrap_or_else(|| panic!("タグになるはず: {line:?} {tags}"));
            assert_eq!(
                (found["values"].clone(), links_of(found)),
                expected,
                "{line:?}"
            );
        }
    }
    // 隣の値と組になる字
    assert_eq!(
        read("[`x](u),y`](v)"),
        (
            json!(["`x](u),y`"]),
            json!([link(0, "v", "[`x](u),y`](v)")])
        )
    );
    assert_eq!(
        read("[a](u),[b](v)"),
        (
            json!(["a", "b"]),
            json!([link(0, "u", "[a](u)"), link(1, "v", "[b](v)")])
        )
    );
    assert_eq!(
        read("[a`b](u),c`d"),
        (json!(["a`b", "c`d"]), json!([link(0, "u", "[a`b](u)")]))
    );
    assert_eq!(
        read("x`,[a b](u),`y"),
        (
            json!(["x`", "a b", "`y"]),
            json!([link(1, "u", "[a b](u)")])
        )
    );
}

#[test]
fn tag_links_choose_the_leftmost_reading() {
    let node = node_of("- N #k:[A #t:B](url)");
    assert_eq!(node.html, "N");
    let tags = json_of(&node.tags);
    assert_eq!(tags.as_array().map(Vec::len), Some(1));
    assert_eq!(tags[0]["values"], json!(["A #t:B"]));
    // 左から読めない所があれば、その右から
    let node = node_of("- N #k:[A note #t:[B c](url)");
    assert_eq!(node.html, "N #k:[A note");
    assert_eq!(json_of(&node.tags)[0]["values"], json!(["B c"]));
    // リンクとして読むと行末まで届かないときは、囲まない値に戻す
    let node = node_of("- N #k:[a](b),c\"d #t:[B c](u)");
    assert_eq!(json_of(&node.tags)[0]["key"], "t");
    assert_eq!(node.tags.len(), 1);
}

// ---- 題のリンクとの突き合わせ ----

struct Random(u64);

impl Random {
    fn below(&mut self, limit: usize) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        usize::try_from(self.0 >> 33).unwrap_or(0) % limit
    }

    fn text(&mut self, letters: &[&str], most: usize) -> String {
        (0..self.below(most + 1))
            .map(|_| letters[self.below(letters.len())])
            .collect()
    }
}

const LETTERS: &[&str] = &[
    "[", "]", "(", ")", "\\", "<", ">", "\"", "'", " ", ",", "#", ":", "a", "b", "é", "&amp;", "[",
    "]", "(", ")", "a", "c", "d",
];

// 題の全体が "a " とリンク 1 つなら、その (href, title, 文字)。どれも HTML の字のまま
fn whole_link(html: &str) -> Option<(String, String, String)> {
    let rest = html.strip_prefix("a <a href=\"")?.strip_suffix("</a>")?;
    let (href, rest) = rest.split_once('"')?;
    let (title, text) = match rest.strip_prefix(" title=\"") {
        Some(titled) => titled.split_once("\">")?,
        None => ("", rest.strip_prefix('>')?),
    };
    // 飾りと、別のリンクを持つもの、リンクがほかにあるものは除く
    (!text.contains('<')).then(|| (href.to_string(), title.to_string(), text.to_string()))
}

#[test]
fn tag_links_agree_with_links_of_the_title() {
    let mut random = Random(29);
    let (mut links, mut others) = (0, 0);
    for _ in 0..30_000 {
        let text = random.text(LETTERS, 6);
        let url = random.text(LETTERS, 6);
        let title = match random.below(4) {
            0 => format!(" \"{}\"", random.text(LETTERS, 4)),
            1 => format!(" ({})", random.text(LETTERS, 4)),
            _ => String::new(),
        };
        let value = format!("[{text}]({url}{title})");
        // markdag のキーのない文書では、題の中の印の字も題に残る
        let plain = nodes(&format!("- a {value}\n"));
        let plain = plain.first().expect("ノードが 1 つ");
        let tags = json_of(&node_of(&format!("- a #k:{value}")).tags);
        let found = tags
            .as_array()
            .expect("配列")
            .iter()
            .find(|tag| links_of(tag)[0]["written"] == json!(value));
        match whole_link(&plain.html) {
            Some((href, title, text)) if !href.is_empty() && !text.trim().is_empty() => {
                let tag = found.unwrap_or_else(|| panic!("リンクになるはず: {value:?} {tags}"));
                let read = &links_of(tag)[0];
                assert_eq!(escaped(read["href"].as_str().unwrap()), href, "{value:?}");
                assert_eq!(
                    escaped(read["title"].as_str().unwrap_or_default()),
                    title,
                    "{value:?}"
                );
                assert_eq!(
                    escaped(tag["values"][0].as_str().unwrap()),
                    text,
                    "{value:?}"
                );
                links += 1;
            }
            _ => {
                // 飾り (生の HTML) のある題は、文字を比べられない。リンクに読むこと自体は同じ
                if found.is_some() {
                    assert!(plain.html.starts_with("a <a href=\""), "{value:?}");
                }
                others += 1;
            }
        }
    }
    assert!(
        links > 2_000 && others > 2_000,
        "リンク {links}、ほか {others}"
    );
}

// ---- 長い行 ----

fn long_lines(letters: usize) -> Vec<(&'static str, String)> {
    let fill = |unit: &str| unit.repeat(letters / unit.chars().count());
    vec![
        ("開きの角かっこ", format!(" #k:{}](u)", fill("["))),
        ("開きの丸かっこ", format!(" #k:[a]({}](u)", fill("("))),
        ("値ごとの角かっこ", format!(" #k:{}](u)", fill(",["))),
        ("タグごとの角かっこ", format!("{}](u)", fill(" #a:["))),
        ("閉じない山かっこ", format!(" #k:[x](<{}", fill("),x"))),
        ("山かっこの値", format!(" #k:{}", fill("[x](<,"))),
        ("逆引用符と角かっこ", format!(" #k:{}](u)", fill(",[`"))),
        ("逆引用符の中", format!(" #k:{}](u)", fill("`,[x](u),"))),
        ("長さの違う逆引用符", {
            let runs: String = (1..)
                .map(|run| format!(",[{}", "`".repeat(run % 60 + 1)))
                .scan(0, |length, unit| {
                    *length += unit.chars().count();
                    (*length <= letters).then_some(unit)
                })
                .collect();
            format!(" #k:{runs}](u)")
        }),
        ("属性の中", format!(" #k:{}](u)", fill(",<a b=\",[x\">"))),
        // どの値も、前に読んだものからは分からず、1 つずつ読み直す
        (
            "属性の中の閉じないリンク",
            format!(" #k:{}](u)", fill(",<a b=\",[x](\">")),
        ),
        (
            "属性の中のリンク",
            format!(" #k:{}](u)", fill(",<a b=\",[x](u),\">")),
        ),
        ("数式の中", format!(" #k:{}](u)", fill(",[$"))),
        (
            "リンクの並び",
            format!(" #k:{}[z](u)", fill("[a b](u v),[c](d),")),
        ),
        (
            "印のあとの普通の文",
            format!("{} 普通の文 [a](u) :[b](c) です", fill(" #x")),
        ),
        (
            "終わりだけが印でない",
            format!("{} #k:[a](u) です", fill(" #x:[a](u)")),
        ),
        ("コロンの並び", format!(" #k{} #k:[a b](u)", fill(":a"))),
        (
            "引用符の並び",
            format!(" #k:{} #k:[a b](u)", fill("\"a\",")),
        ),
    ]
}

fn time_of(line: &str) -> Duration {
    let source = format!("{HEAD}# R\n- 題{line}\n");
    let begun = Instant::now();
    assert_eq!(nodes(&source).len(), 2);
    begun.elapsed()
}

#[test]
fn tag_links_time_grows_with_the_length_of_the_line() {
    for ((name, short), (_, long)) in long_lines(10_000).into_iter().zip(long_lines(40_000)) {
        let once = (0..3).map(|_| time_of(&short)).min().expect("3 回");
        let four_times = time_of(&long);
        println!("{name}: {once:?} → {four_times:?}");
        // 最適化のないビルドと、ほかのテストと重なる分の余裕を見る。字の数の 2 乗なら 16 倍になる
        assert!(once < Duration::from_secs(4), "{name}: {once:?}");
        assert!(
            four_times < once * 8 + Duration::from_millis(100),
            "{name}: {once:?} → {four_times:?}"
        );
    }
}

#[test]
fn tag_links_read_a_link_after_a_long_line() {
    for (name, line) in long_lines(10_000) {
        let node = node_of(&format!("- 題{line} #pr:[PR 12](u)"));
        let tags = json_of(&node.tags);
        let last = tags
            .as_array()
            .and_then(|tags| tags.last())
            .unwrap_or_else(|| panic!("{name}: タグになるはず"));
        assert_eq!(last["key"], "pr", "{name}");
        assert_eq!(last["values"], json!(["PR 12"]), "{name}");
        assert_eq!(
            links_of(last),
            json!([link(0, "u", "[PR 12](u)")]),
            "{name}"
        );
    }
    let url = format!("https://a.b/{}", "x".repeat(5_000));
    let (values, links) = read(&format!("[a]({url})"));
    assert_eq!(values, json!(["a"]));
    assert_eq!(links[0]["href"], json!(url));
}
