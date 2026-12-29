// markdag キーのない文書の、見出しのすぐ下の引用を、その見出しの詳細として編集する。
// - 詳細の原文 (inspect_node の details) と、setDetails が置き換える行は、同じ本文に markdag キーのある文書と同じ
// - 読んだ詳細のまま書くと、原文は変わらない (キーのある文書では書き直す、怠惰な続きの行と、前後の空の引用の行も)
// - 外すだけなら markdag: を足さず、ほかの所も書き直さない
// - 図は変わらない (キーのない文書の引用は、図に出ない)
// 項目の引用の扱いは、見出しと違って、キーのない文書でも前からキーのある文書と同じに読む。
// 関数名は `cargo test -p markdag-core edit_` で選ばれるよう edit_ で始める
use markdag_core::edit::{edit_source, inspect_node};
use markdag_core::parse::parse_document;
use markdag_core::types::{EditOp, NodeTarget, OutlineNode};
use serde_json::{Value, json};

type Target<'a> = (u32, &'a str);

const PLAN: Target = (2, "計画");
// frontmatter のない文書に markdag: を足した書き換えの note
const KEY_ADDED: [&str; 2] = ["frontmatter-added", "markdag-added"];

// markdag: を足した文書 (frontmatter のない文書に足した形)
fn keyed(body: &str) -> String {
    format!("---\nmarkdag:\n---\n\n{body}")
}

fn node_of(source: &str, (id, ref_text): Target) -> OutlineNode {
    let mut nodes = parse_document(source).nodes.into_iter();
    nodes
        .find(|node| node.id == id && node.ref_text == ref_text)
        .unwrap_or_else(|| panic!("id {id} の「{ref_text}」がある: {source:?}"))
}

fn names_of(source: &str) -> Vec<(u32, Option<u32>, String)> {
    let nodes = parse_document(source).nodes.into_iter();
    nodes
        .map(|node| (node.id, node.parent, node.ref_text))
        .collect()
}

fn details_of(source: &str, target: Target) -> Option<String> {
    let node = node_of(source, target);
    let target = NodeTarget {
        id: f64::from(node.id),
        ref_text: node.ref_text,
    };
    inspect_node(source, &target).expect("ノードがある").details
}

// 図に出る詳細の字
fn shown_details(source: &str, target: Target) -> Option<String> {
    let html = node_of(source, target).details?;
    let parts = html.split('<');
    Some(
        parts
            .filter_map(|part| part.split_once('>'))
            .map(|(_, text)| text)
            .collect(),
    )
}

fn set_details(source: &str, (id, ref_text): Target, text: &str) -> Value {
    node_of(source, (id, ref_text));
    let op =
        json!({ "kind": "setDetails", "node": { "id": id, "refText": ref_text }, "text": text });
    let op: EditOp = serde_json::from_value(op).expect("EditOp の JSON");
    serde_json::to_value(edit_source(source, &op)).expect("結果は JSON にできる")
}

// 書き換えたあとの原文。splices を後ろから原文の行 (split('\n')) に当てて \n でつなぐ
#[track_caller]
fn applied(source: &str, result: &Value) -> String {
    assert_eq!(result["status"], "edited", "{source:?} {result}");
    let mut lines: Vec<String> = source.split('\n').map(str::to_string).collect();
    for splice in result["splices"]
        .as_array()
        .expect("splices は配列")
        .iter()
        .rev()
    {
        let start = splice["start"].as_u64().expect("start は数") as usize;
        let count = splice["deleteCount"].as_u64().expect("deleteCount は数") as usize;
        let written = splice["lines"].as_array().expect("lines は配列").iter();
        let written = written.map(|line| line.as_str().expect("行は文字列").to_string());
        lines.splice(start..start + count, written.collect::<Vec<_>>());
    }
    lines.join("\n")
}

#[track_caller]
fn assert_written(source: &str, target: Target, text: &str, expected: &str, notes: &[&str]) {
    let result = set_details(source, target, text);
    assert_eq!(applied(source, &result), expected, "{source:?} {text:?}");
    let selected = json!([{ "id": target.0, "refText": target.1 }]);
    assert_eq!(result["select"]["nodes"], selected, "{source:?} {text:?}");
    let codes: Vec<&str> = (result["notes"].as_array().into_iter().flatten())
        .filter_map(|note| note["code"].as_str())
        .collect();
    assert_eq!(codes, notes, "{source:?} {text:?}");
    assert_eq!(names_of(expected), names_of(source), "{expected:?}");
}

#[track_caller]
fn assert_unchanged(source: &str, target: Target, text: &str) {
    let result = set_details(source, target, text);
    assert_eq!(
        result["status"], "unchanged",
        "{source:?} {text:?} {result}"
    );
    assert_eq!(result["reason"]["code"], "nothing-to-change", "{result}");
}

// (見出し「計画」と引用, 詳細の原文, 「新」に書き換えたあと, 外したあと)
const QUOTES: &[(&str, &str, &str, &str)] = &[
    (
        "## 計画\n\n> 引用\n\n- a\n",
        "引用",
        "## 計画\n\n> 新\n\n- a\n",
        "## 計画\n\n- a\n",
    ),
    // 見出しとの間に空行がない
    (
        "## 計画\n> 引用\n\n- a\n",
        "引用",
        "## 計画\n> 新\n\n- a\n",
        "## 計画\n\n- a\n",
    ),
    // 見出しの書き方
    (
        "計画\n---\n\n> 引用\n\n- a\n",
        "引用",
        "計画\n---\n\n> 新\n\n- a\n",
        "計画\n---\n\n- a\n",
    ),
    (
        "## 計画 ##\n\n> 引用\n\n- a\n",
        "引用",
        "## 計画 ##\n\n> 新\n\n- a\n",
        "## 計画 ##\n\n- a\n",
    ),
    (
        "## [ ] 計画\n\n> 引用\n\n- a\n",
        "引用",
        "## [ ] 計画\n\n> 新\n\n- a\n",
        "## [ ] 計画\n\n- a\n",
    ),
    // 続けて書いた引用は、全部で 1 つの詳細
    (
        "## 計画\n\n> 一\n\n> 二\n>\n> 三\n\n- a\n",
        "一\n二\n\n三",
        "## 計画\n\n> 新\n\n- a\n",
        "## 計画\n\n- a\n",
    ),
    // ほかのもののあとの引用は、詳細ではない
    (
        "## 計画\n\n> 一\n\n段落\n\n> 二\n\n- a\n",
        "一",
        "## 計画\n\n> 新\n\n段落\n\n> 二\n\n- a\n",
        "## 計画\n\n段落\n\n> 二\n\n- a\n",
    ),
    // 怠惰な続きの行は引用の中、段落でない引用のすぐ下の行は外
    (
        "## 計画\n\n> 一\n  続き\n\n- a\n",
        "一\n続き",
        "## 計画\n\n> 新\n\n- a\n",
        "## 計画\n\n- a\n",
    ),
    (
        "## 計画\n\n> # 一\n本文\n\n- a\n",
        "# 一",
        "## 計画\n\n> 新\n\n本文\n\n- a\n",
        "## 計画\n\n本文\n\n- a\n",
    ),
    (
        "## 計画\n\n> 引用\n- a\n",
        "引用",
        "## 計画\n\n> 新\n- a\n",
        "## 計画\n\n- a\n",
    ),
    // 引用の中身
    (
        "## 計画\n\n> [!NOTE]\n> 注意\n\n- a\n",
        "[!NOTE]\n注意",
        "## 計画\n\n> 新\n\n- a\n",
        "## 計画\n\n- a\n",
    ),
    (
        "## 計画\n\n> ```js\n> x > 1\n> ```\n\n- a\n",
        "```js\nx > 1\n```",
        "## 計画\n\n> 新\n\n- a\n",
        "## 計画\n\n- a\n",
    ),
    (
        "## 計画\n\n> - 一\n>     - 二\n\n- a\n",
        "- 一\n    - 二",
        "## 計画\n\n> 新\n\n- a\n",
        "## 計画\n\n- a\n",
    ),
    (
        "## 計画\n\n> 外\n> > 中\n\n- a\n",
        "外\n> 中",
        "## 計画\n\n> 新\n\n- a\n",
        "## 計画\n\n- a\n",
    ),
    (
        "## 計画\n\n>\n> 引用\n>\n\n- a\n",
        "\n引用\n",
        "## 計画\n\n> 新\n\n- a\n",
        "## 計画\n\n- a\n",
    ),
    // 参照の定義は、引用のほかで使っていれば残る
    (
        "## 計画\n\n> [r] を見る\n>\n> [r]: /url\n\n- a\n",
        "[r] を見る\n\n[r]: /url",
        "## 計画\n\n> 新\n\n- a\n",
        "## 計画\n\n- a\n",
    ),
    (
        "## 計画\n\n> 字\n>\n> [r]: /url\n\n- a [r]\n",
        "字\n\n[r]: /url",
        "## 計画\n\n> 新\n\n[r]: /url\n\n- a [r]\n",
        "## 計画\n\n[r]: /url\n\n- a [r]\n",
    ),
];

// 原文の改行と、文書の先頭の BOM
const WRITTEN: [(&str, &str); 4] = [
    ("\n", ""),
    ("\r\n", ""),
    ("\n", "\u{feff}"),
    ("\r\n", "\u{feff}"),
];

fn written_as((newline, bom): (&str, &str), text: &str) -> String {
    format!("{bom}{}", text.replace('\n', newline))
}

#[test]
fn edit_heading_quotes_are_the_details_of_the_heading_with_or_without_the_key() {
    for (body, details, replaced, removed) in QUOTES {
        for form in WRITTEN {
            let plain = |body: &str| written_as(form, &format!("# R\n\n{body}"));
            let marked = |body: &str| written_as(form, &keyed(&format!("# R\n\n{body}")));
            let (source, with_key) = (plain(body), marked(body));
            assert_eq!(
                details_of(&source, PLAN).as_deref(),
                Some(*details),
                "{source:?}"
            );
            assert_eq!(
                details_of(&with_key, PLAN).as_deref(),
                Some(*details),
                "{with_key:?}"
            );

            assert_written(&source, PLAN, "新", &marked(replaced), &KEY_ADDED);
            assert_written(&with_key, PLAN, "新", &marked(replaced), &[]);
            assert_eq!(
                shown_details(&marked(replaced), PLAN).as_deref(),
                Some("新")
            );

            assert_written(&source, PLAN, "", &plain(removed), &[]);
            assert_written(&with_key, PLAN, "", &marked(removed), &[]);
        }
    }
}

#[test]
fn edit_heading_quotes_written_as_they_are_leave_the_source_alone() {
    let bodies = QUOTES.iter().map(|(body, ..)| *body);
    // 空の引用だけなら、詳細は空の文字
    for body in bodies.chain([
        "## 計画\n\n>\n\n- a\n",
        "## 計画\n\n> 一\u{2028}二\n\n- a\n",
    ]) {
        for form in WRITTEN {
            let source = written_as(form, &format!("# R\n\n{body}"));
            let details = details_of(&source, PLAN).expect("詳細がある");
            assert_unchanged(&source, PLAN, &details);
            // 入力の改行の書き方と、前後の空の行は、詳細を変えない
            assert_unchanged(
                &source,
                PLAN,
                &format!("\n{}\r\n", details.replace('\n', "\r\n")),
            );
        }
    }
}

#[test]
fn edit_heading_quotes_stay_out_of_the_diagram_without_the_key() {
    for (body, _, _, removed) in QUOTES {
        let source = format!("# R\n\n{body}");
        assert_eq!(node_of(&source, PLAN).details, None, "{source:?}");
        assert_eq!(names_of(&source), names_of(&format!("# R\n\n{removed}")));
        let plan = node_of(&source, PLAN);
        assert!(!plan.html.contains("blockquote"), "{}", plan.html);
    }
}

#[test]
fn edit_heading_quotes_of_the_first_heading_and_with_a_frontmatter() {
    let plan = (1, "計画");
    let source = "# 計画\n\n> 概要の引用\n\n- a\n";
    assert_eq!(details_of(source, plan).as_deref(), Some("概要の引用"));
    let expected = keyed("# 計画\n\n> 新\n\n- a\n");
    assert_written(source, plan, "新", &expected, &KEY_ADDED);

    // markdag キーのない frontmatter
    let head = "---\ntitle: T\n---\n";
    let source = format!("{head}{source}");
    assert_eq!(details_of(&source, plan).as_deref(), Some("概要の引用"));
    let expected = "---\ntitle: T\nmarkdag:\n---\n# 計画\n\n> 新\n\n- a\n";
    assert_written(&source, plan, "新", expected, &["markdag-added"]);
    let expected = format!("{head}# 計画\n\n- a\n");
    assert_written(&source, plan, "", &expected, &[]);
    assert_unchanged(&source, plan, "概要の引用");
}

#[test]
fn edit_heading_quotes_below_something_else_are_not_the_details() {
    for between in ["段落", "- a", "***", "<!-- c -->", "```\nc\n```"] {
        let source = format!("# R\n\n## 計画\n\n{between}\n\n> 引用\n");
        assert_eq!(details_of(&source, PLAN), None, "{source:?}");
        assert_unchanged(&source, PLAN, "");
        let expected = keyed(&format!("# R\n\n## 計画\n> 新\n\n{between}\n\n> 引用\n"));
        let result = set_details(&source, PLAN, "新");
        assert_eq!(applied(&source, &result), expected);
    }
}

#[test]
fn edit_heading_quotes_of_the_other_headings_are_kept() {
    let source = "# R\n\n> 頭\n\n## 計画\n\n> 一\n\n## 実装\n\n> 二\n続き\n";
    let expected = keyed("# R\n\n> 頭\n\n## 計画\n\n> 新\n\n## 実装\n\n> 二\n続き\n");
    assert_written(source, PLAN, "新", &expected, &KEY_ADDED);
    for (target, details) in [((1, "R"), "頭"), ((3, "実装"), "二\n続き")] {
        assert_eq!(details_of(source, target).as_deref(), Some(details));
        assert_eq!(details_of(&expected, target).as_deref(), Some(details));
    }
    let expected = "# R\n\n> 頭\n\n## 計画\n\n## 実装\n\n> 二\n続き\n";
    assert_written(source, PLAN, "", expected, &[]);
}

#[test]
fn edit_heading_quotes_removed_without_the_key_leave_the_rest_as_written() {
    // markdag: を足すなら先に書き直す所 (項目の印の行から始まるコードと引用) も、足さなければ書き直さない
    let rest = "- ```js\n  x\n  ```\n- > 引用 [r]\n  >\n  > [r]: /url\n- a [r] #tag\n";
    let source = format!("# R\n\n## 計画\n\n> 引用\n\n{rest}");
    assert_written(&source, PLAN, "", &format!("# R\n\n## 計画\n\n{rest}"), &[]);
}

#[test]
fn edit_heading_quotes_do_not_change_how_the_quotes_of_items_are_edited() {
    let item = (2, "a");
    let source = "# R\n\n- a\n    > 一\n    続き\n- b\n";
    assert_eq!(details_of(source, item).as_deref(), Some("一\n続き"));
    for (text, quote) in [
        ("新", "    > 新\n"),
        ("一\n続き", "    > 一\n    > 続き\n"),
        ("", ""),
    ] {
        let expected = keyed(&format!("# R\n\n- a\n{quote}- b\n"));
        assert_written(source, item, text, &expected, &KEY_ADDED);
    }
}
