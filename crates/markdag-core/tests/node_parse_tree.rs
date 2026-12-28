// Markdown の構造からノードの木を組む決まりを、公開の parse_document と build_model だけで確かめる。
// - 見出しの下に書いたリスト、小見出し、表、コード、画像は、書いた順に全部その見出しの子になる
// - 子を持ち、自分の中身が空の項目と見出しは図に出ず、子が親に直接つながる。印か fold を持つ見出しは残る
// - 子も中身もない項目と見出しは、親のただ 1 つの子なら出ず、兄弟があれば名前のないノードになる
// - 項目の中身は、入れ子のリストのほかの直下のブロックの全部 (子のリストより後ろのものも)
// どれも markdag のキーの有無で変わらない。
use std::fs;
use std::path::Path;

use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{Diagnostic, OutlineNode, TaskState};
use serde_json::Value;

const KEYED: &str = "---\nmarkdag: {}\n---\n";
const TABLE: &str = "| 列 |\n| --- |\n| 値 |\n";
const CODE: &str = "```\nコード\n```\n";
const IMAGE: &str = "![絵](a.png)\n";

// 要素のタグを除き、空白の並びを 1 つにした文字
fn text_of(html: &str) -> String {
    let mut text = String::new();
    let mut inside = false;
    for c in html.chars() {
        match c {
            '<' => inside = true,
            '>' if inside => {
                inside = false;
                text.push(' ');
            }
            _ if !inside => text.push(c),
            _ => {}
        }
    }
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn describe(node: &OutlineNode) -> String {
    let mut line = "  ".repeat(node.depth as usize - 1);
    line.push_str(match node.task.as_ref().map(|task| task.state) {
        Some(TaskState::Todo) => "[ ] ",
        Some(TaskState::Doing) => "[/] ",
        Some(TaskState::Done) => "[x] ",
        Some(TaskState::Canceled) => "[-] ",
        None => "",
    });
    let kinds = [("<table", "(表)"), ("<pre", "(コード)"), ("<img", "(画像)")];
    let kind = kinds
        .iter()
        .find(|(tag, _)| node.html.starts_with(tag))
        .map(|(_, name)| *name);
    line.push_str(match kind {
        Some(kind) => kind,
        None if node.ref_text.is_empty() => "(なし)",
        None => &node.ref_text,
    });
    for group in &node.groups {
        line.push_str(&format!(" %{group}"));
    }
    for tag in &node.tags {
        line.push_str(&format!(" #{}", tag.key));
    }
    if let Some(id) = &node.ref_id {
        line.push_str(&format!(" ${id}"));
    }
    if node.fold_hint > 0.0 {
        line.push_str(" fold");
    }
    if let Some(details) = &node.details {
        line.push_str(&format!(" > {}", text_of(details)));
    }
    line
}

// 木を、深さを字下げで表した行の並びにする
fn tree(source: &str) -> Vec<String> {
    parse_document(source).nodes.iter().map(describe).collect()
}

fn both(body: &str) -> [String; 2] {
    [format!("{KEYED}{body}"), body.to_string()]
}

// markdag のキーの有無によらず、同じ木に読まれること
#[track_caller]
fn reads_as(body: &str, expected: &[&str]) {
    for source in both(body) {
        assert_eq!(tree(&source), expected, "{source}");
    }
}

fn keyed(body: &str) -> Vec<String> {
    tree(&format!("{KEYED}{body}"))
}

fn node_named(source: &str, name: &str) -> OutlineNode {
    parse_document(source)
        .nodes
        .into_iter()
        .find(|node| node.ref_text == name)
        .unwrap_or_else(|| panic!("{name:?} のノードがある: {source}"))
}

fn unapplied_marks(source: &str) -> Vec<Diagnostic> {
    let parsed = parse_document(source);
    build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    )
    .diagnostics
    .into_iter()
    .filter(|item| item.code == "mark-not-applied")
    .collect()
}

// ---- 読み方の表 ----

#[test]
fn tree_nameless_outer_item_is_not_a_node() {
    reads_as(
        "# 計画\n\n- 1. 設計\n  2. 実装\n",
        &["計画", "  1. 設計", "  2. 実装"],
    );
    reads_as(
        "# 計画\n\n- 前\n- 1. 設計\n  2. 実装\n- 後\n",
        &["計画", "  前", "  1. 設計", "  2. 実装", "  後"],
    );
    reads_as(
        "# 計画\n\n- 1. 設計\n- 2. 実装\n",
        &["計画", "  1. 設計", "  2. 実装"],
    );
    reads_as("# 計画\n\n- - 設計\n", &["計画", "  設計"]);
    reads_as(
        "# 計画\n\n1. - 設計\n   - 実装\n",
        &["計画", "  設計", "  実装"],
    );
    reads_as("# 計画\n\n-\n  1. 設計\n", &["計画", "  1. 設計"]);
    reads_as("# 計画\n\n- - - 設計\n", &["計画", "  設計"]);
}

#[test]
fn tree_task_in_a_nested_list_on_the_first_line() {
    reads_as("# 計画\n\n- 1. [ ] 設計\n", &["計画", "  [ ] 1. 設計"]);
}

#[test]
fn tree_number_after_a_task_mark_is_text() {
    reads_as("# 計画\n\n- [ ] 1. 設計\n", &["計画", "  [ ] 1. 設計"]);
}

#[test]
fn tree_heading_keeps_every_child_in_the_written_order() {
    reads_as(
        &format!("# 計画\n\n- A\n- B\n\n{TABLE}\n{CODE}\n{IMAGE}\n1. C\n"),
        &[
            "計画",
            "  A",
            "  B",
            "  (表)",
            "  (コード)",
            "  (画像)",
            "  1. C",
        ],
    );
    reads_as(
        &format!("# 計画\n\n- A\n\n{TABLE}\n## 小見出し\n\n- B\n"),
        &["計画", "  A", "  (表)", "  小見出し", "    B"],
    );
    reads_as(
        "# 計画\n\n### 詳細\n\n## 設計\n",
        &["計画", "  詳細", "  設計"],
    );
    reads_as(
        "# 計画\n\n- A\n- B\n\n1. C\n2. D\n",
        &["計画", "  A", "  B", "  1. C", "  2. D"],
    );
}

#[test]
fn tree_deeper_heading_before_a_shallower_one_stays() {
    reads_as(
        "## 前書き\n\n- A\n\n# 計画\n\n- B\n",
        &["(なし)", "  前書き", "    A", "  計画", "    B"],
    );
    assert_eq!(
        tree("---\ntitle: 題\n---\n## 前書き\n\n# 計画\n"),
        ["題", "  前書き", "  計画"]
    );
}

#[test]
fn tree_blocks_after_a_nested_list_belong_to_the_item() {
    let body = "# 計画\n\n- 親\n\n  - 子\n\n  追記\n\n  | 列 |\n  | --- |\n  | 値 |\n\n  ```\n  コード\n  ```\n\n  ![絵](a.png)\n\n  - 孫でない子\n";
    reads_as(body, &["計画", "  親", "    子", "    孫でない子"]);
    for source in both(body) {
        let html = node_named(&source, "親").html;
        let places: Vec<Option<usize>> = ["親", "追記", "<table", "<pre", "<img"]
            .iter()
            .map(|part| html.find(part))
            .collect();
        assert!(places.iter().all(Option::is_some), "{html}");
        assert!(places.is_sorted(), "{html}");
        assert!(!html.contains('子'), "{html}");
    }
}

#[test]
fn tree_quote_after_a_nested_list_is_a_detail_only_with_the_key() {
    let body = "# 計画\n\n- 親\n\n  > 前\n\n  - 子\n\n  > 後\n";
    assert_eq!(keyed(body), ["計画", "  親 > 前 後", "    子"]);
    assert_eq!(tree(body), ["計画", "  親", "    子"]);
    assert_eq!(text_of(&node_named(body, "親").html), "親 前 後");
}

// 空行のないリストでは段落のタグを書かないので、間のリストを除くと 2 つの段落の字がつながる
#[test]
fn tree_paragraph_after_a_nested_list_starts_its_own_line() {
    let body = "# 計画\n\n- 親\n  - ```\n    x\n    ```\n  追記\n";
    for source in both(body) {
        let node = node_named(&source, "親");
        assert_eq!(text_of(&node.html), "親 追記", "{}", node.html);
        assert!(node.html.contains("<p"), "{}", node.html);
    }
}

// ---- 図に出さない包み ----

#[derive(Debug, Clone, Copy, PartialEq)]
enum Mark {
    None,
    Group,
    Fold,
}

impl Mark {
    fn written(self) -> &'static str {
        match self {
            Mark::None => "",
            Mark::Group => " %g",
            Mark::Fold => " <!-- markdag: fold -->",
        }
    }

    fn shown(self) -> &'static str {
        match self {
            Mark::None => "",
            Mark::Group => " %g",
            Mark::Fold => " fold",
        }
    }
}

// 図のノード (名前と子)。期待する木を、書いた形から決まりどおりに組むのに使う
#[derive(Debug, Clone)]
struct Shape {
    name: String,
    children: Vec<Shape>,
}

fn leaf(name: &str) -> Shape {
    Shape {
        name: name.to_string(),
        children: Vec::new(),
    }
}

fn lines_of(shape: &Shape, depth: usize, out: &mut Vec<String>) {
    out.push(format!("{}{}", "  ".repeat(depth), shape.name));
    for child in &shape.children {
        lines_of(child, depth + 1, out);
    }
}

// 最上位のノードが 1 つならそれがルート、ほかは名前のないルートの下に並べる
fn rooted(mut top: Vec<Shape>) -> Vec<String> {
    let root = if top.len() == 1 {
        top.remove(0)
    } else {
        Shape {
            name: "(なし)".to_string(),
            children: top,
        }
    };
    let mut out = Vec::new();
    lines_of(&root, 0, &mut out);
    out
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Sibling {
    None,
    Before,
    After,
}

// 調べるノードが親の下でどう出るか。解析の実装とは別に、決まりの文から書いたもの
fn expected_top(
    heading: bool,
    mark: Mark,
    children: usize,
    sibling: Sibling,
    under_title: bool,
) -> (Vec<Shape>, usize) {
    let kids: Vec<Shape> = ["A", "B"]
        .iter()
        .take(children)
        .map(|name| leaf(name))
        .collect();
    let marked = mark != Mark::None;
    let own = Shape {
        name: format!("(なし){}", mark.shown()),
        children: kids.clone(),
    };
    let alone = sibling == Sibling::None;
    let (shown, unapplied) = if heading && marked {
        (vec![own], 0)
    } else if children > 0 {
        (kids, usize::from(marked))
    } else if alone && under_title {
        (Vec::new(), usize::from(marked))
    } else {
        (vec![own], 0)
    };
    let mut top = shown;
    match sibling {
        Sibling::None => {}
        Sibling::Before => top.insert(0, leaf("S")),
        Sibling::After => top.push(leaf("S")),
    }
    if under_title {
        top = vec![Shape {
            name: "R".to_string(),
            children: top,
        }];
    }
    (top, unapplied)
}

#[test]
fn tree_empty_items_and_headings_follow_one_rule() {
    let mut checked = 0;
    for under_title in [true, false] {
        for sibling in [Sibling::None, Sibling::Before, Sibling::After] {
            for mark in [Mark::None, Mark::Group, Mark::Fold] {
                for children in 0..=2 {
                    // (見出しか, 子が小見出しか)
                    for (heading, by_headings) in [(false, false), (true, false), (true, true)] {
                        let mut body = String::new();
                        if under_title {
                            body.push_str("# R\n\n");
                        }
                        let beside = if heading { "## S\n" } else { "- S\n" };
                        if sibling == Sibling::Before {
                            body.push_str(beside);
                        }
                        body.push_str(if heading { "##" } else { "-" });
                        body.push_str(mark.written());
                        body.push('\n');
                        for name in ["A", "B"].iter().take(children) {
                            let lead = match (heading, by_headings) {
                                (false, _) => "  - ",
                                (true, false) => "- ",
                                (true, true) => "### ",
                            };
                            body.push_str(&format!("{lead}{name}\n"));
                        }
                        if sibling == Sibling::After {
                            body.push_str(beside);
                        }
                        let source = format!("{KEYED}{body}");
                        let (top, unapplied) =
                            expected_top(heading, mark, children, sibling, under_title);
                        assert_eq!(tree(&source), rooted(top), "{source}");
                        assert_eq!(unapplied_marks(&source).len(), unapplied, "{source}");
                        checked += 1;
                    }
                }
            }
        }
    }
    assert_eq!(checked, 162);
}

#[test]
fn tree_comments_and_definitions_are_not_content() {
    // キーのある文書は、項目の 1 行目に書いたコメントを文字として読む
    assert_eq!(
        tree("# R\n\n- <!-- メモ -->\n  - A\n- B\n"),
        ["R", "  A", "  B"]
    );
    reads_as(
        "# R\n\n-\n  <!-- メモ -->\n  - A\n- B\n",
        &["R", "  A", "  B"],
    );
    let body = "# R\n\n- [x]: /here\n  - A\n- [他][x]\n";
    reads_as(body, &["R", "  A", "  他"]);
    for source in both(body) {
        let html = node_named(&source, "他").html;
        assert!(html.contains("href=\"/here\""), "{html}");
    }
    // コメントのあとに字があれば中身
    assert_eq!(tree("# R\n\n- <!-- メモ --> 字\n  - A\n- B\n").len(), 4);
}

#[test]
fn tree_outer_item_with_its_own_content_stays() {
    let body = "# R\n\n- 1. 設計\n\n  続き\n- B\n";
    reads_as(body, &["R", "  (なし)", "    1. 設計", "  B"]);
    for source in both(body) {
        let outer = &parse_document(&source).nodes[1];
        assert_eq!(text_of(&outer.html), "続き");
    }
    let table = "# R\n\n- - A\n\n  | 列 |\n  | --- |\n  | 値 |\n- B\n";
    for source in both(table) {
        let nodes = parse_document(&source).nodes;
        assert_eq!(nodes.len(), 4, "{source}");
        assert_eq!(nodes[2].parent, Some(nodes[1].id));
        assert!(nodes[1].html.contains("<table"), "{}", nodes[1].html);
    }
}

// ---- 印の持ち主 ----

#[test]
fn tree_marks_belong_to_the_deepest_item_of_the_line() {
    assert_eq!(
        keyed("# R\n\n- 1. 設計 %g #k:v $x\n  2. 実装\n"),
        ["R", "  1. 設計 %g #k $x", "  2. 実装"]
    );
    assert_eq!(
        keyed("# R\n\n- 1. 設計 %g $x\n\n  続き\n"),
        ["R", "  (なし)", "    1. 設計 %g $x"]
    );
    reads_as(
        "# R\n\n- 1. 設計 <!-- markdag: fold -->\n     - A\n- B\n",
        &["R", "  1. 設計 fold", "    A", "  B"],
    );
}

#[test]
fn tree_line_with_marks_only_does_not_change_its_neighbors() {
    // 直前の段落が下線の見出しにならない
    let after_text = format!("{KEYED}# R\n\n前文\n- %g\n  - A\n");
    assert_eq!(tree(&after_text), ["R", "  A"]);
    assert_eq!(unapplied_marks(&after_text).len(), 1);

    // 字下げのない続きの行は項目の名前になり、印が効く
    let lazy = format!("{KEYED}# R\n\n- %g\n続き\n  - A\n");
    assert_eq!(tree(&lazy), ["R", "  続き %g", "    A"]);
    assert_eq!(unapplied_marks(&lazy).len(), 0);
    let node = node_named(&lazy, "続き");
    assert_eq!(text_of(&node.html), "続き");

    // 空行をはさんだ子
    let apart = format!("{KEYED}# R\n\n- %g\n\n  - A\n");
    assert_eq!(tree(&apart), ["R", "  A"]);
    assert_eq!(unapplied_marks(&apart).len(), 1);

    // 番号の項目、入れ子の項目
    let numbered = format!("{KEYED}# R\n\n1. %g\n   - A\n2. B\n");
    assert_eq!(tree(&numbered), ["R", "  A", "  2. B"]);
    assert_eq!(unapplied_marks(&numbered).len(), 1);
    let nested = format!("{KEYED}# R\n\n- - %g\n\n    - A\n- B\n");
    assert_eq!(tree(&nested), ["R", "  A", "  B"]);
    assert_eq!(unapplied_marks(&nested).len(), 1);
}

#[test]
fn tree_line_with_marks_only_above_a_definition() {
    for (above, literal) in [
        ("", ""),
        ("前文\n", ""),
        ("", "- # h\n"),
        ("前文\n", "- # h\n"),
    ] {
        let source =
            format!("{KEYED}# R\n\n{above}- %g\n  [x]: /here\n  - A\n- [他][x]\n{literal}");
        let mut expected = vec!["R", "  A", "  他"];
        if !literal.is_empty() {
            expected.push("  # h");
        }
        assert_eq!(tree(&source), expected, "{source}");
        assert_eq!(unapplied_marks(&source).len(), 1, "{source}");
        let html = node_named(&source, "他").html;
        assert!(html.contains("href=\"/here\""), "{html}");

        // 定義に字下げがなければ、項目はそこで終わる。子がなく、兄弟があるので残る
        let source = format!("{KEYED}# R\n\n{above}- %g\n[x]: /here\n\n- [他][x]\n{literal}");
        let mut expected = vec!["R", "  (なし) %g", "  他"];
        if !literal.is_empty() {
            expected.push("  # h");
        }
        assert_eq!(tree(&source), expected, "{source}");
        assert_eq!(unapplied_marks(&source).len(), 0, "{source}");
        let html = node_named(&source, "他").html;
        assert!(html.contains("href=\"/here\""), "{html}");
    }
}

// 仮の中身が、書き出しと桁に出ない
#[test]
fn tree_line_with_marks_only_leaves_no_trace() {
    let bodies = [
        "# R\n\n- %g\n- A\n",
        "# R\n\n- %g\n続き\n  - A\n",
        "# R\n\n- %g\n\n  段落\n\n  - A\n",
        "# R\n\n- %g\n  > 詳細\n- A\n",
        "# R\n\n段落\n    - %g\n\n- A\n",
        "# R\n\n    - %g\n\n- A\n",
        "# R\n\n- <div>x</div>\n  - %g\n    - A\n",
    ];
    for body in bodies {
        for node in parse_document(&format!("{KEYED}{body}")).nodes {
            let written = format!("{}{}", node.html, node.details.unwrap_or_default());
            assert!(!written.contains("<!--"), "{body}: {written}");
            assert!(
                !written.contains(|c: char| ('\u{e000}'..='\u{f8ff}').contains(&c)),
                "{body}: {written}"
            );
        }
    }
    let source = format!("{KEYED}# R\n\n- %g\n続き\n  - A\n");
    let html = node_named(&source, "続き").html;
    assert!(!html.starts_with("<br"), "{html}");
}

#[test]
fn tree_item_with_only_an_id() {
    let id = |body: &str| (tree(body), unapplied_marks(body).len());
    let document = |head: &str, body: &str| format!("---\n{head}markdag: {{}}\n---\n{body}");
    let lines = |texts: &[&str]| {
        texts
            .iter()
            .map(|text| (*text).to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(id(&document("", "- $x\n")), (lines(&["(なし) $x"]), 0));
    assert_eq!(
        id(&document("title: 題\n", "- $x\n")),
        (lines(&["題 $x"]), 0)
    );
    for title in ["", "title: 題\n"] {
        assert_eq!(id(&document(title, "# R\n\n- $x\n")), (lines(&["R"]), 1));
        assert_eq!(
            id(&document(title, "# R\n\n- $x\n- A\n")),
            (lines(&["R", "  (なし) $x", "  A"]), 0)
        );
    }
    assert_eq!(
        id(&document("", "- $x\n- A\n")),
        (lines(&["(なし)", "  (なし) $x", "  A"]), 0)
    );
    assert_eq!(
        id(&document("title: 題\n", "- $x\n- A\n")),
        (lines(&["題", "  (なし) $x", "  A"]), 0)
    );
    // キーのない文書では印でなく文字
    assert_eq!(tree("# R\n\n- $x\n"), ["R", "  $x"]);
}

#[test]
fn tree_unapplied_marks_are_reported_where_they_are_written() {
    let source = format!("{KEYED}# R\n\n- B\n- %g  $x\n  - A\n");
    let found = unapplied_marks(&source);
    assert_eq!(found.len(), 1);
    let at = found[0].at.clone().expect("位置がある");
    assert_eq!((at.line, at.column, at.length), (7, 3, 6));
    assert!(found[0].message.contains("%g  $x"), "{}", found[0].message);
}

// ---- ルートと、最初の見出しより前 ----

#[test]
fn tree_root_of_a_document_with_only_a_list() {
    let titled = |body: &str| tree(&format!("---\ntitle: 題\n---\n{body}"));
    assert_eq!(tree(""), ["(なし)"]);
    assert_eq!(titled(""), ["題"]);
    assert_eq!(tree("- A\n"), ["A"]);
    assert_eq!(titled("- A\n"), ["A"]);
    assert_eq!(tree("- A\n- B\n"), ["(なし)", "  A", "  B"]);
    assert_eq!(titled("- A\n- B\n"), ["題", "  A", "  B"]);
    // 包みを除いてから数える
    assert_eq!(tree("- 1. A\n"), ["1. A"]);
    assert_eq!(titled("- 1. A\n  2. B\n"), ["題", "  1. A", "  2. B"]);
    assert_eq!(titled("-\n"), ["題"]);
}

// 名前のないルートの内容が詳細だけでも、題は名前としてラベルに出る
#[test]
fn tree_title_names_a_root_that_has_only_details() {
    let label = |body: &str| {
        let source = format!("---\ntitle: 題\nmarkdag: {{}}\n---\n{body}");
        let root = parse_document(&source).nodes.swap_remove(0);
        assert_eq!(root.ref_text, "題", "{source:?}");
        (root.html, root.details)
    };
    let quote = |start: usize| {
        let lines = format!("data-lines=\"{},{}\"", start, start + 1);
        let details = format!("<p {lines}>q</p>");
        let html =
            format!("題\n<blockquote {lines} class=\"mdag-details\">\n{details}\n</blockquote>");
        (html, Some(details))
    };
    assert_eq!(label("# %g\n\n- a\n"), ("題".to_string(), None));
    assert_eq!(label("# %g\n> q\n\n- a\n"), quote(5));
    assert_eq!(label("## $x\n\n> q\n\n### A\n"), quote(6));
    assert_eq!(label("- %g\n  > q\n\n  - a\n"), quote(5));
    assert_eq!(label("-\n  - a\n\n  > q\n"), quote(7));
    // 内容がほかにあれば足さない
    let (html, _) = label("# ![i](x.png)\n> q\n");
    assert!(html.starts_with("<img "), "{html}");
}

#[test]
fn tree_blocks_before_the_first_heading_are_not_shown() {
    for block in ["- A\n- B\n", TABLE, CODE, IMAGE, "- 1. A\n"] {
        reads_as(&format!("{block}\n# R\n\n- C\n"), &["R", "  C"]);
        reads_as(
            &format!("{block}\n## P\n\n## Q\n"),
            &["(なし)", "  P", "  Q"],
        );
    }
}

// 閉じていない引用符などで読めない frontmatter は、閉じの --- が下線になって見出しに読まれる。
// 書いている途中の YAML で図の形が変わらないよう、あとに文書の題があれば図に出さない
#[test]
fn tree_unreadable_frontmatter_above_a_title_is_not_shown() {
    let broken = "---\nmarkdag:\n    groups: \"x\n---\n";
    assert_eq!(tree(&format!("{broken}# R\n\n- A\n")), ["R", "  A"]);
    assert_eq!(
        tree(&format!("{broken}## P\n\n# R\n")),
        ["(なし)", "  P", "  R"]
    );
    // 題のない文書では、0.16.0 と同じく見出しとして出る
    assert_eq!(tree(&format!("{broken}## P\n")).len(), 3);
    // 読めた frontmatter のあとに書いた下線の見出しは、ふつうの見出し
    assert_eq!(
        tree("---\ntitle: 題\n---\n前書き\n---\n\n# R\n"),
        ["題", "  前書き", "  R"]
    );
}

#[test]
fn tree_every_pair_of_blocks_without_a_heading() {
    let blocks = [
        ("- A\n", "A"),
        ("1. A\n", "1. A"),
        (TABLE, "(表)"),
        (CODE, "(コード)"),
        (IMAGE, "(画像)"),
    ];
    for (first, first_name) in blocks {
        for (second, second_name) in blocks {
            // 区切りの字が違う番号のリストは、続けて書いても別のリスト
            let second = second.replace("1.", "1)");
            reads_as(
                &format!("{first}\n{second}"),
                &[
                    "(なし)",
                    &format!("  {first_name}"),
                    &format!("  {second_name}"),
                ],
            );
        }
        reads_as(first, &[first_name]);
    }
}

#[test]
fn tree_numbered_items_with_a_blank_line_between_keep_their_names() {
    reads_as("1. A\n\n1. B\n", &["(なし)", "  1. A", "  2. B"]);
}

// 見出しの下と項目の中で、2 つずつ並べた全部の組。図に出さないと決めたもののほかは、書いた字が必ず図のどこかに出る
#[test]
fn tree_every_pair_of_blocks_is_shown_somewhere() {
    let blocks = |word: &str| {
        [
            ("リスト", format!("- {word}\n")),
            ("番号", format!("1. {word}\n")),
            ("表", format!("| {word} |\n| --- |\n| 値 |\n")),
            ("コード", format!("```\n{word}\n```\n")),
            ("画像", format!("![{word}](a.png)\n")),
            ("見出し", format!("## {word}\n")),
            ("段落", format!("{word}\n")),
            ("引用", format!("> {word}\n")),
        ]
    };
    for (first_kind, first) in blocks("いち") {
        for (second_kind, second) in blocks("に") {
            for keyed in [true, false] {
                let head = if keyed { KEYED } else { "" };
                let source = format!("{head}# R\n\n{first}\n{second}");
                let shown = shown_text(&source);
                let hidden = |kind: &str, right_below: bool| {
                    kind == "段落" || kind == "引用" && !(keyed && right_below)
                };
                let below_heading = matches!(first_kind, "見出し" | "引用");
                assert_eq!(
                    shown.contains("いち"),
                    !hidden(first_kind, true),
                    "{source}"
                );
                assert_eq!(
                    shown.contains('に'),
                    !hidden(second_kind, below_heading),
                    "{source}"
                );

                let inside = format!("\n{first}\n{second}").replace('\n', "\n  ");
                let source = format!("{head}# R\n\n- 親\n{inside}");
                let shown = shown_text(&source);
                assert!(shown.contains("いち"), "{source}");
                assert!(shown.contains('に'), "{source}");
            }
        }
    }
}

fn shown_text(source: &str) -> String {
    parse_document(source)
        .nodes
        .iter()
        .map(|node| format!("{}{}", node.html, node.details.as_deref().unwrap_or("")))
        .collect()
}

// 照合の文書の木の形と印が、期待の値と同じ。名前と中身の書き出しは、期待の値が前の実装の形を残しているので比べない
#[test]
fn tree_corpus_documents_have_the_expected_shape() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files: Vec<_> = fs::read_dir(root.join("tests/fixtures/judge/expected"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    files.sort();
    assert_eq!(files.len(), 57);
    let mut different = Vec::new();
    for file in files {
        let name = file.file_stem().unwrap().to_str().unwrap();
        let source =
            fs::read_to_string(root.join(format!("../../testdata/judge/corpus/{name}.md")))
                .unwrap();
        let expected: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        let actual = serde_json::to_value(parse_document(&source)).unwrap();
        let shape = |nodes: &Value| -> Vec<Value> {
            let kept = [
                "id",
                "parent",
                "depth",
                "lines",
                "task",
                "refId",
                "groups",
                "tags",
                "milestone",
                "foldHint",
            ];
            nodes
                .as_array()
                .unwrap()
                .iter()
                .map(|node| kept.iter().map(|&field| node[field].clone()).collect())
                .map(comparable)
                .collect()
        };
        if shape(&expected["parsed"]["nodes"]) != shape(&actual["nodes"]) {
            different.push(name.to_string());
        }
    }
    assert_eq!(different, Vec::<String>::new());
}

// 整数と小数の書き分け (0 と 0.0) を同じとみなす形
fn comparable(value: Value) -> Value {
    match value {
        Value::Number(number) => number.as_f64().map_or(Value::Null, Value::from),
        Value::Array(items) => items.into_iter().map(comparable).collect(),
        Value::Object(entries) => entries
            .into_iter()
            .map(|(key, value)| (key, comparable(value)))
            .collect::<serde_json::Map<_, _>>()
            .into(),
        other => other,
    }
}
