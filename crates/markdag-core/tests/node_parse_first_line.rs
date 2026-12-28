// markdag のキーのある文書の、項目の 1 行目から始まるブロックの読み方を、公開の関数だけで確かめる。
// - 1 行目のブロックの書き始め (字下げのコード、見出し、引用、囲みのコード、区切り線、HTML、表) は、書いたままの文字にして、警告を 1 件出す
// - 入れ子のリストと、リンクの参照の定義は、ブロックに数えない
// - キーのない文書は、Markdown のとおりに読み、警告を出さない
use markdag_core::edit::inspect_node;
use markdag_core::parse::{body_diagnostics, parse_document};
use markdag_core::types::{NodeTarget, OutlineNode};

const KEYED: &str = "---\nmarkdag: {}\n---\n";

fn nodes_of(source: &str) -> Vec<OutlineNode> {
    parse_document(source).nodes
}

fn names(source: &str) -> Vec<String> {
    nodes_of(source)
        .into_iter()
        .map(|node| node.ref_text)
        .collect()
}

// block-on-first-line の (行, 桁, 長さ)
fn warned(source: &str) -> Vec<(u32, u32, u32)> {
    body_diagnostics(source)
        .into_iter()
        .filter(|diagnostic| diagnostic.code == "block-on-first-line")
        .filter_map(|diagnostic| diagnostic.at)
        .map(|at| (at.line, at.column, at.length))
        .collect()
}

fn can_toggle(source: &str, node: &OutlineNode) -> bool {
    let target = NodeTarget {
        id: f64::from(node.id),
        ref_text: node.ref_text.clone(),
    };
    inspect_node(source, &target)
        .expect("ノードがある")
        .can_toggle_task
}

#[test]
fn every_indented_code_on_the_first_line_is_read_as_text() {
    // 印のあとの空白が 5 桁以上になる書き方。タブは 4 の倍数の桁まで進む
    for (item, column) in [
        ("-     A", 7),
        ("-\t\tA", 4),
        ("-    \tA", 7),
        ("-  \t\tA", 6),
        ("- \t\tA", 5),
        ("1.    \tA", 8),
        ("10)     A", 9),
        ("  -    \tA", 9),
        ("- -     A", 9),
        ("- 1.    \tA", 10),
    ] {
        let keyed = format!("{KEYED}# R\n\n{item}\n- z\n");
        let node = &nodes_of(&keyed)[1];
        let name = node.ref_text.trim_start_matches(|c: char| c != 'A');
        assert_eq!(name, "A", "{keyed:?}");
        assert!(!node.html.contains("<pre"), "{keyed:?} {}", node.html);
        assert_eq!(warned(&keyed), [(6, column, 1)], "{keyed:?}");
        assert!(!can_toggle(&keyed, node), "{keyed:?}");

        let plain = format!("# R\n\n{item}\n- z\n");
        let node = &nodes_of(&plain)[1];
        assert!(node.html.contains("<pre"), "{plain:?} {}", node.html);
        assert_eq!(warned(&plain), [], "{plain:?}");
    }
    // 5 桁に届かない空白は、ふつうの名前
    for item in ["-    A", "-\tA", "- \tA", "-  \tA", "1. \tA"] {
        let keyed = format!("{KEYED}# R\n\n{item}\n");
        assert_eq!(warned(&keyed), [], "{keyed:?}");
        assert!(can_toggle(&keyed, &nodes_of(&keyed)[1]), "{keyed:?}");
    }
}

#[test]
fn blocks_on_the_first_line_are_warned_but_nested_lists_are_not() {
    let blocks = [
        ("# h", 3),
        ("> q", 3),
        ("```", 3),
        ("~~~ js", 6),
        ("***", 3),
        ("<div>a</div>", 12),
        ("| a |\n  | - |", 5),
        ("a | b\n  :- | -", 5),
        ("a\n  | - |", 1),
        ("a\n  :-:|", 1),
    ];
    for (block, length) in blocks {
        for (marker, column) in [("- ", 3), ("- - ", 5), ("- 1. ", 6), ("* + - ", 7)] {
            let indented = block.replace("\n  ", &format!("\n{}", " ".repeat(column - 1)));
            let source = format!("{KEYED}# R\n\n{marker}{indented}\n");
            let column = u32::try_from(column).expect("小さい数");
            assert_eq!(warned(&source), [(6, column, length)], "{source:?}");
        }
    }
    for item in [
        "- - A",
        "- 1. A",
        "1. - A",
        "- - - A",
        "- * A\n  * B",
        "- - [ ] A",
    ] {
        let source = format!("{KEYED}# R\n\n{item}\n");
        assert_eq!(warned(&source), [], "{source:?}");
    }
}

#[test]
fn definitions_are_not_blocks_on_the_first_line() {
    for head in [KEYED, ""] {
        let source = format!("{head}# R\n\n- [x]: http://a\n- [字][x]\n");
        let nodes = nodes_of(&source);
        assert_eq!(names(&source), ["R", "", "字"], "{source:?}");
        assert_eq!(nodes[1].html, "", "{source:?}");
        assert!(nodes[2].html.contains("href=\"http://a\""), "{source:?}");
        assert!(!can_toggle(&source, &nodes[1]), "{source:?}");
        assert_eq!(warned(&source), [], "{source:?}");
    }
}

#[test]
fn html_on_the_first_line_takes_the_lines_up_to_the_blank() {
    let item = "- <div>a</div>\n  > 詳細\n- z\n";
    let plain = format!("# R\n\n{item}");
    let node = &nodes_of(&plain)[1];
    assert_eq!(node.html, "\n<div>a</div>\n&gt; 詳細".replace("&gt;", ">"));
    assert!(!can_toggle(&plain, node));
    assert_eq!(warned(&plain), []);

    let keyed = format!("{KEYED}# R\n\n{item}");
    let node = &nodes_of(&keyed)[1];
    assert_eq!(node.ref_text, "<div>a</div>");
    assert!(node.html.contains("<blockquote"), "{}", node.html);
    assert!(!can_toggle(&keyed, node));
    assert_eq!(warned(&keyed), [(6, 3, 12)]);
}

// 単独の \r も改行として読む
#[test]
fn blocks_after_a_lone_carriage_return_are_warned() {
    let source = format!("{KEYED}# R\n\n- a\r- # h\r-    \tA\n");
    assert_eq!(names(&source), ["R", "a", "# h", "A"]);
    assert_eq!(warned(&source).len(), 2, "{:?}", warned(&source));
}
