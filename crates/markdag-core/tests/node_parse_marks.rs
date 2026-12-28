// 行の終わりの印 (%グループ、#タグ、$id) を、読んだ木で項目か見出しが始まる行からだけ取ることを、公開の関数だけで確かめる。
// コード、HTML のブロック、段落の続きに読まれる行は、行の頭が項目や見出しの形でも、1 字も変えない。
use markdag_core::parse::parse_document;
use markdag_core::types::OutlineNode;

const KEYED: &str = "---\nmarkdag: {}\n---\n";

fn nodes(body: &str) -> Vec<OutlineNode> {
    parse_document(&format!("{KEYED}{body}")).nodes
}

fn marks(node: &OutlineNode) -> Vec<String> {
    (node.groups.iter().map(|name| format!("%{name}")))
        .chain(node.tags.iter().map(|tag| format!("#{}", tag.key)))
        .chain(node.ref_id.iter().map(|id| format!("${id}")))
        .collect()
}

// コードの字 (読んだ順)
fn codes(nodes: &[OutlineNode]) -> Vec<String> {
    let html: String = nodes.iter().map(|node| node.html.as_str()).collect();
    html.split("<code")
        .skip(1)
        .filter_map(|rest| rest.split_once('>')?.1.split("</code>").next())
        .map(str::to_string)
        .collect()
}

#[test]
fn marks_in_code_stay_as_they_are_written() {
    for (body, code) in [
        (
            "# R\n    ~~~\n    - text %g\n    ~~~",
            "~~~\n- text %g\n~~~\n",
        ),
        ("# R\n\n    - text %g\n", "- text %g\n"),
        (
            "# R\n\n    - text %g\n    - 1. b #k:v $x\n",
            "- text %g\n- 1. b #k:v $x\n",
        ),
        (
            "# H\n\n100. Item\n     ~~~\n    - sample #tag\n",
            "- sample #tag\n",
        ),
        ("# R\n- A\n\n      - text %g\n- B\n", "- text %g\n"),
        ("# R\n```\n- text %g\n# x #t\n```\n", "- text %g\n# x #t\n"),
        ("# R\n- A\n  ```\n  - text $x\n  ```\n", "- text $x\n"),
        ("# R\n\n    - %g\n", "- %g\n"),
    ] {
        let nodes = nodes(body);
        assert!(nodes.iter().all(|node| marks(node).is_empty()), "{body:?}");
        let last = codes(&nodes).pop();
        assert_eq!(last.as_deref(), Some(code), "{body:?}");
    }
}

#[test]
fn marks_in_html_and_in_running_text_stay_as_they_are_written() {
    for (body, text) in [
        ("# R\n- A\n  <div>\n  - x %g\n  </div>\n", "- x %g"),
        ("# R\n- A\n  2. x %g\n", "2. x %g"),
        ("# R\n- A\n\n  B\n  7. x #k\n", "7. x #k"),
        ("# R\n- A\n  <!--\n  - x %g\n  -->\n", "- x %g"),
    ] {
        let nodes = nodes(body);
        assert!(nodes.iter().all(|node| marks(node).is_empty()), "{body:?}");
        assert!(
            nodes.iter().any(|node| node.html.contains(text)),
            "{body:?}"
        );
    }
}

#[test]
fn marks_of_items_and_headings_are_read_next_to_code() {
    for (body, name, expected) in [
        ("# R\n\n    - text %g\n\n- A %h\n", "A", "%h"),
        ("# R\n\n    - text %g\n\n## S #k\n", "S", "#k"),
        ("# R\n- A %h\n\n      - text %g\n", "A", "%h"),
        ("# R\n- A\n  ~~~\n  - text %g\n- B $x\n", "B", "$x"),
        ("# R\n- A\n  2. x %g\n- B $x\n", "B", "$x"),
        ("# R\n- %g\n\n      - text %h\n", "", "%g"),
        // 印の字がコメントの閉じを兼ねる
        ("# R\n- A\n  <!-- c\n  - x #k-->\n- B $x\n", "B", "$x"),
    ] {
        let nodes = nodes(body);
        let node = nodes.iter().skip(1).find(|node| node.ref_text == name);
        let node = node.unwrap_or_else(|| panic!("ノードがある: {body:?} {nodes:?}"));
        assert_eq!(marks(node), [expected], "{body:?}");
    }
}
