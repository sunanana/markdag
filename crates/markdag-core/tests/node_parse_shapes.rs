// 編集の書き直しが、文書のいろいろな形で、断らずに通り、触らない所の読み方を変えないことを、書き換えたあとの原文で確かめる。
// - コードで始まる項目は、キーを足しても名前を書いても、コードのまま残る
// - 参照の定義は、リンクが使う限り、書いてあった項目や詳細がなくなっても効き続ける
// - 書き直すのは、名前や印を書くと読み方が変わる所だけ
use markdag_core::edit::{edit_source, inspect_node};
use markdag_core::parse::parse_document;
use markdag_core::types::OutlineNode;
use serde_json::{Value, json};

const KEYED: &str = "---\nmarkdag: {}\n---\n";

fn keyed(body: &str) -> String {
    format!("{KEYED}{body}")
}

// キーを足したあとの原文
fn with_key(body: &str) -> String {
    format!("---\nmarkdag:\n---\n\n{body}")
}

fn nodes(source: &str) -> Vec<OutlineNode> {
    parse_document(source).nodes
}

#[track_caller]
fn target(source: &str, id: usize) -> Value {
    let nodes = nodes(source);
    let node = nodes.get(id - 1).expect("ノード");
    json!({ "id": id, "refText": node.ref_text })
}

// 操作。相手は、図の上から数えた番号
enum Op {
    Rename(usize, &'static str),
    Tag(usize),
    Details(usize, &'static str),
    Delete(usize),
    Child(usize),
    Sibling(usize),
    Move(usize, usize),
    Task(usize),
    Group(usize),
    Relate(usize, usize),
}
use Op::{Child, Delete, Details, Group, Move, Relate, Rename, Sibling, Tag, Task};

#[track_caller]
fn json_of(source: &str, op: &Op) -> Value {
    let node = |id: usize| target(source, id);
    match *op {
        Rename(id, label) => json!({ "kind": "renameNode", "node": node(id), "label": label }),
        Tag(id) => json!({ "kind": "setTag", "nodes": [node(id)], "key": "k", "value": null }),
        Details(id, text) => json!({ "kind": "setDetails", "node": node(id), "text": text }),
        Delete(id) => json!({ "kind": "deleteNodes", "nodes": [node(id)] }),
        Child(id) => json!({ "kind": "addChild", "parent": node(id), "label": "New" }),
        Sibling(id) => json!({ "kind": "addSibling", "node": node(id), "label": "New" }),
        Move(id, parent) => {
            json!({ "kind": "moveNode", "node": node(id), "parent": node(parent) })
        }
        Task(id) => json!({ "kind": "toggleTaskMark", "nodes": [node(id)] }),
        Group(id) => json!({ "kind": "groupNodes", "nodes": [node(id)] }),
        Relate(from, to) => {
            json!({ "kind": "addRelation", "from": node(from), "to": node(to) })
        }
    }
}

fn result_of(source: &str, op: &Value) -> Value {
    let op = serde_json::from_value(op.clone()).expect("EditOp の JSON");
    serde_json::to_value(edit_source(source, &op)).expect("JSON にできる")
}

// 書き換えたあとの原文。差し替えは 1 つの列なので、取り消し 1 回で戻る
#[track_caller]
fn run(source: &str, op: &Value) -> String {
    let result = result_of(source, op);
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

#[track_caller]
fn edited(source: &str, op: &Op) -> String {
    run(source, &json_of(source, op))
}

#[track_caller]
fn assert_edits(source: &str, op: &Op, expected: &str) {
    assert_eq!(edited(source, op), expected, "{source:?}");
}

// 名前の入力の初めの値
#[track_caller]
fn label(source: &str, id: usize) -> String {
    let target = serde_json::from_value(target(source, id)).expect("NodeTarget の JSON");
    inspect_node(source, &target).expect("ノード").label
}

#[track_caller]
fn can_mark(source: &str, id: usize) -> bool {
    let target = serde_json::from_value(target(source, id)).expect("NodeTarget の JSON");
    inspect_node(source, &target).expect("ノード").can_mark
}

fn between(nodes: &[OutlineNode], open: &str, close: &str) -> Vec<String> {
    let html: String = nodes.iter().map(|node| node.html.as_str()).collect();
    html.split(open)
        .skip(1)
        .filter_map(|rest| rest.split(close).next())
        .map(str::to_string)
        .collect()
}

// コードの字 (末尾の改行も)
fn codes(source: &str) -> Vec<String> {
    between(&nodes(source), "<code", "</code>")
        .iter()
        .filter_map(|code| Some(code.split_once('>')?.1.to_string()))
        .collect()
}

fn links(source: &str) -> Vec<String> {
    between(&nodes(source), " href=\"", "\"")
}

#[test]
fn code_that_starts_an_item_survives_adding_and_clearing_details() {
    let code = "- child\n&gt; IMPORTANT\n";
    let cases = [
        (
            "# R\n-\t~~~\n    - child\n    > IMPORTANT\n    ~~~\n- B",
            "# R\n-\n    ~~~\n    - child\n    > IMPORTANT\n    ~~~\n",
        ),
        (
            "# R\n- - - - ~~~\n        - child\n        > IMPORTANT\n        ~~~\n- B",
            "# R\n-\n  -\n    -\n      -\n        ~~~\n        - child\n        > IMPORTANT\n        ~~~\n",
        ),
    ];
    for (source, split) in cases {
        let count = nodes(source).len();
        assert_eq!(codes(source), [code], "{source:?}");
        let added = edited(source, &Details(2, "first"));
        assert!(added.starts_with(&with_key(split)), "{added:?}");
        let cleared = edited(&added, &Details(2, ""));
        assert_eq!(cleared, with_key(&format!("{split}\n- B")));
        for text in [added, cleared] {
            assert_eq!(codes(&text), [code], "{text:?}");
            assert_eq!(nodes(&text).len(), count, "{text:?}");
        }
    }
}

#[test]
fn adding_the_key_keeps_code_items_as_code() {
    let split = "-\n  ```\n  c\n  ```\n";
    for (source, op, expected) in [
        (
            "# R\n- ```\n  c\n  ```\n- A\n",
            Tag(3),
            format!("# R\n{split}- A #k\n"),
        ),
        (
            "- ```\n  c\n  ```\n  - A\n",
            Tag(2),
            format!("{split}  - A #k\n"),
        ),
        (
            "- ```\n  c\n  ```\n  - A\n",
            Details(2, "d"),
            format!("{split}  - A\n    > d\n"),
        ),
        // 離れた所の、番号付きの項目と字下げのコード
        (
            "# R\n- A\n\n1. ```\n   c\n   ```\n",
            Tag(2),
            "# R\n- A #k\n\n1.\n   ```\n   c\n   ```\n".to_string(),
        ),
    ] {
        let before = codes(source);
        let written = edited(source, &op);
        assert_eq!(written, with_key(&expected), "{source:?}");
        assert_eq!(codes(&written), before, "{source:?}");
    }
}

#[test]
fn adding_the_key_next_to_heading_and_quote_items_passes() {
    for (source, op, expected) in [
        ("# R\n- # A\n    2. B", Tag(3), "# R\n-\n  # A\n    2. B #k"),
        ("- > A\n    2. B\n", Tag(2), "- > A\n\n    2. B #k\n"),
    ] {
        let names = |source: &str| nodes(source).len();
        let written = edited(source, &op);
        assert_eq!(written, with_key(expected));
        assert_eq!(names(&written), names(source));
    }
}

// 最初の見出しより前に書いた項目は図に出ないが、コードが文字に変わると、下の見出しまで飲み込む
#[test]
fn adding_the_key_keeps_code_items_above_the_first_heading() {
    let below = "A\n===\n- B\n";
    let cases = [
        ("- ~~~\n  c\n", "-\n  ~~~\n  c\n"),
        ("- - ~~~\n    c\n", "- -\n    ~~~\n    c\n"),
        (
            "- - - - ~~~\n        c\n",
            "-\n  -\n    -\n      -\n        ~~~\n        c\n",
        ),
        (
            "1. - 12) ~~~\n         c\n",
            "1. - 12)\n         ~~~\n         c\n",
        ),
    ];
    for (code, expected) in cases {
        let source = format!("{code}{below}");
        let expected = with_key(&format!("{expected}A\n===\n- B #k\n"));
        assert_edits(&source, &Tag(2), &expected);
        assert_eq!(nodes(&expected).len(), 2, "{source:?}");
    }
}

// 見出し、表、HTML から始まる項目は、キーを足すと文字に変わってよい。下の別の行まで続きに読まれるときは、次の行に書いて分ける
#[test]
fn adding_the_key_does_not_swallow_the_lines_below_a_block_item() {
    let cases = [
        (
            "# R\n- # H\nA\n===\n- B\n",
            5,
            "# R\n-\n  # H\nA\n===\n- B #k\n",
        ),
        (
            "# R\n- > # q\nA\n===\n- B\n",
            5,
            "# R\n- > # q\n\nA\n===\n- B #k\n",
        ),
        (
            "# R\n- # H\n[r]: /u\n- [A][r]\n",
            3,
            "# R\n-\n  # H\n[r]: /u\n- [A][r] #k\n",
        ),
        (
            "# R\n- | a |\n  | - |\n[r]: /u\n- [A][r]\n",
            3,
            "# R\n-\n  | a |\n  | - |\n[r]: /u\n- [A][r] #k\n",
        ),
        // 巻き込むものがなければ、そのまま
        ("# R\n- # H\n  - C\n- B\n", 4, "# R\n- # H\n  - C\n- B #k\n"),
    ];
    for (source, id, expected) in cases {
        let expected = with_key(expected);
        assert_edits(source, &Tag(id), &expected);
        assert_eq!(nodes(&expected).len(), nodes(source).len(), "{source:?}");
        assert_eq!(links(&expected), links(source), "{source:?}");
    }
}

#[test]
fn a_code_line_above_a_heading_stays_below_the_new_name() {
    assert_edits(
        "# R\n-     code\n\n## B\n",
        &Rename(2, "new"),
        "# R\n- new\n\n      code\n\n## B\n",
    );
}

#[test]
fn code_keeps_its_text_when_its_node_is_moved() {
    // 囲みの字下げがタブで、桁がずれる
    let source = "# B\n*\n\tt\n  -\n\n\t~~~\n\t  c\n2. d\n# C\n- * D\n";
    let moved = edited(source, &Move(2, 6));
    assert_eq!(codes(&moved), ["   c\n"], "{moved:?}");
    // 空白だけの行も、コードの字
    let source = "- A\n- B\n  ```\n     \n  ```\n";
    let moved = edited(source, &Move(3, 2));
    assert_eq!(moved, "- A\n    - B\n      ```\n         \n      ```\n");
    assert_eq!(codes(&moved), codes(source));
    // 深いので閉じの印に読まれていない行は、囲みを長くして残す
    let source = "# R\n## A\n - ~~~\n\t\t~~~\n";
    let moved = edited(source, &Move(3, 1));
    assert_eq!(codes(&moved), codes(source), "{moved:?}");
}

// 同じ名前の定義の先と後が入れ替わるときは、リンク先を決めている定義の写しを、文書の始めに書く
#[test]
fn moving_a_quote_with_a_definition_of_the_same_name_keeps_the_links() {
    let source = "# R\n- A\n\n[r]: /1\n\n## C\n- [D][r]\n> [r]: /2\n";
    let moved = edited(source, &Move(3, 2));
    assert_eq!(links(source), ["/1"]);
    assert_eq!(links(&moved), ["/1"], "{moved:?}");
}

#[test]
fn deleting_the_only_child_of_an_item_with_a_definition_keeps_the_text_below() {
    assert_edits(
        "# R\n- [r]: /u\n  - B\n\n\n  D\n",
        &Delete(3),
        "# R\n- [r]: /u\n\n  D\n",
    );
}

#[test]
fn a_heading_that_ends_with_mark_shaped_text_keeps_it_as_an_item() {
    // 字下げのある見出しの行の終わりの `%g` は、名前の字
    let source = keyed("# R\n- A\n\n ## D %g\n");
    let moved = edited(&source, &Move(3, 2));
    assert_eq!(moved, keyed("# R\n- A\n    - D \\%g\n"));
}

#[test]
fn links_in_a_block_that_becomes_the_root_keep_their_definition() {
    let source = keyed("- [r]: /one\n  A\n\n|a|\n|-|\n|[x][r]|");
    let written = edited(&source, &Delete(2));
    assert_eq!(written, keyed("[r]: /one\n\n|a|\n|-|\n|[x][r]|"));
    assert_eq!(links(&written), ["/one"]);
}

#[test]
fn moving_a_heading_below_another_definition_of_the_same_name_keeps_its_links() {
    let source = keyed("# R\n## A\n[r]: /one\n\n|a|\n|-|\n|[x][r]|\n\n## P\n[r]: /two\n\n- Q");
    let written = edited(&source, &Move(2, 5));
    assert_eq!(
        written,
        keyed(
            "# R\n[r]: /one\n\n## P\n[r]: /two\n\n- Q\n    - A\n\n      |a|\n      |-|\n      |[x][r]|"
        )
    );
    assert_eq!(links(&written), ["/one"]);
    let source = keyed("# R\n## [A][r]\n[r]: /one\n\n## P\n[r]: /two\n\n- Q");
    let written = edited(&source, &Move(2, 4));
    assert_eq!(
        written,
        keyed("# R\n[r]: /one\n\n## P\n[r]: /two\n\n- Q\n    - [A][r]")
    );
    assert_eq!(links(&written), ["/one"]);
}

// 動かすブロックの中の同じ名前の定義は一緒に動くので、元の所に写しを残さない
#[test]
fn definitions_inside_the_moved_block_are_not_left_behind() {
    let source = "# R\n- B\n## C\n[D][r]\n\n> [r]: /x\n> E\n- [r]: /y\n";
    let expected =
        "# R\n- B\n    - C\n      [D][r]\n\n      > [r]: /x\n      > E\n      - [r]: /y\n";
    let written = edited(source, &Move(3, 2));
    assert_eq!(written, expected);
    assert_eq!(links(&written), ["/x"]);
}

// 続きの行の先頭に空白がある定義の形の字は、文字に読まれる。桁がそろう所へ動かしても文字のまま
#[test]
fn text_shaped_like_a_definition_stays_text_when_moved() {
    for (source, op, expected) in [
        (
            "- > A\n1. B\n\n   [q]: /uC\n [r]: /uD",
            Move(3, 2),
            "- > A\n    - B\n\n      [q]: /uC\n      [r]\\: /uD",
        ),
        (
            "- > A\n1. B\n\n   [q]: /uC\n[r]: /uD\n- [E][r]\n",
            Move(3, 2),
            "- > A\n    - B\n\n      [q]: /uC\n      [r]: /uD\n- [E][r]\n",
        ),
    ] {
        let before = links(source);
        let written = edited(source, &op);
        assert_eq!(written, expected);
        assert_eq!(links(&written), before, "{written:?}");
    }
}

#[test]
fn code_keeps_its_trailing_blank_lines_when_a_child_is_added() {
    let source = "# H\n- A\n  ~~~\n  code\n\n";
    let written = edited(source, &Child(2));
    assert_eq!(written, "# H\n- A\n  ~~~\n  code\n\n  ~~~\n    - New\n");
    assert_eq!(codes(source), ["code\n\n"]);
    assert_eq!(codes(&written), ["code\n\n"]);
}

#[test]
fn definitions_used_by_text_outside_the_diagram_stay() {
    assert_edits(
        "# R\n- [r]: /one\n  [s]: /two\n  A\n- [B][r]\n\nhidden [T][s]",
        &Delete(2),
        "# R\n[r]: /one\n[s]: /two\n\n- [B][r]\n\nhidden [T][s]",
    );
}

#[test]
fn definition_names_are_compared_as_markdown_does() {
    // 逃がした `]`
    let written = edited("# H\n- [a\\]:b]: /one\n  A\n\n- [L][a\\]:b]\n", &Delete(2));
    assert_eq!(written, "# H\n[a\\]:b]: /one\n\n- [L][a\\]:b]\n");
    assert_eq!(links(&written), ["/one"]);
    // `ß` と `SS`
    let source = keyed(
        "# H\n\n- [Straße]: /first\n  A\n\n- [STRASSE]: /second\n  B\n\n- [Other][strasse]\n",
    );
    let written = edited(&source, &Move(2, 3));
    assert_eq!(
        written,
        keyed(
            "# H\n\n[Straße]: /first\n\n- [STRASSE]: /second\n  B\n    - A\n\n- [Other][strasse]\n"
        )
    );
    assert_eq!(links(&written), ["/first"]);
}

#[test]
fn an_item_with_only_a_definition_can_be_renamed_above_another_one() {
    assert_edits(
        &keyed("# R\n- [r]: /one\n- [s]: /two\n- [B][r] [C][s]"),
        &Rename(2, "New"),
        &keyed("# R\n- [r]: /one\n  New\n- [s]: /two\n- [B][r] [C][s]"),
    );
    // 定義から続く下線の見出しは、名前なので替わる。その下の子は残る
    for (body, expected) in [
        ("- [r]: /one\n  2. B\n  ===", "- [r]: /one\n  New"),
        ("- [r]: /one\n  -\n  -", "- [r]: /one\n  New"),
        ("- [r]: /one\n\t\t[S]\n\t-", "- [r]: /one\n  New"),
        (
            "- [r]: /one\n  B\n  ===\n  - C",
            "- [r]: /one\n  New\n  - C",
        ),
    ] {
        assert_edits(&keyed(body), &Rename(1, "New"), &keyed(expected));
    }
}

#[test]
fn definitions_in_details_stay_below_them_while_they_are_used() {
    let source = keyed("# R\n- A\n  > [r]: /old\n  > text\n- [B][r]");
    for (text, expected) in [
        ("X", "# R\n- A\n    > X\n\n  [r]: /old\n- [B][r]"),
        ("", "# R\n- A\n\n  [r]: /old\n- [B][r]"),
    ] {
        let written = edited(&source, &Details(2, text));
        assert_eq!(written, keyed(expected));
        assert_eq!(links(&written), ["/old"]);
    }
    // 定義の下の深い行は、定義を外したあとも引用の字のまま
    assert_edits(
        &keyed("- [A][r]\n  > [r]: /old\n      > text"),
        &Details(1, "X"),
        &keyed("- [A][r]\n    > X\n\n  [r]: /old"),
    );
    // 後ろに同じ名前の定義があっても、先に読まれる所に残す
    assert_edits(
        &keyed("- [A][r]\n  > [r]: /old\n  - [r]: /new\n  > text"),
        &Details(1, "X"),
        &keyed("- [A][r]\n    > X\n\n  [r]: /old\n\n  - [r]: /new"),
    );
    assert_edits(
        &keyed("- [A][r]\n  > [r]: /old\n  - [r]: /new\n  > [r]: /last\n  > text"),
        &Details(1, "X"),
        &keyed("- [A][r]\n    > X\n\n  [r]: /old\n\n  - [r]: /new"),
    );
    // 2 行にまたがる定義の下の深い行
    assert_edits(
        &keyed("# R\n- [A][r]\n  > q\n  >\n  > [r]:\n  > /old\n      > text\n- B"),
        &Details(2, "X"),
        &keyed("# R\n- [A][r]\n    > X\n\n  [r]:\n  /old\n- B"),
    );
}

// 字下げのない行がすぐ下に続く、印だけの行
#[test]
fn an_empty_item_can_be_named_and_tagged_above_unindented_blocks() {
    for (block, tag_needs_blank) in [
        ("N1", true),
        ("|a|\n|-|", false),
        ("![a](z.png)", true),
        ("[a](b)", true),
    ] {
        let source = keyed(&format!("# R\n- A\n-\n{block}\n"));
        assert_edits(
            &source,
            &Rename(3, "New"),
            &keyed(&format!("# R\n- A\n- New\n\n{block}\n")),
        );
        let blank = if tag_needs_blank { "\n" } else { "" };
        assert_edits(
            &source,
            &Tag(3),
            &keyed(&format!("# R\n- A\n- #k\n{blank}{block}\n")),
        );
    }
}

#[test]
fn shapes_that_passed_before_the_change_still_pass() {
    // 引用が字下げのない行へ続く。その行までが詳細
    let source = "# R\n- > N1\nN2\n";
    assert_edits(
        source,
        &Details(2, "d"),
        &with_key("# R\n- > N1\n    > d\n"),
    );
    assert_edits(source, &Details(2, ""), &with_key("# R\n- > N1\n"));
    for (source, op, expected) in [
        (
            "# R\n-\n    <div>N1</div>\n",
            Rename(2, "New"),
            "# R\n- New\n    <div>N1</div>\n",
        ),
        // 文書の終わりに空行が 1 つ多い
        (
            "# R\n- # A\n  [q]: /u\n\n",
            Child(1),
            "# R\n- # A\n  [q]: /u\n- New\n\n",
        ),
        (
            "# R\n-\n  [r]: /u\n\n",
            Sibling(1),
            "# R\n-\n  [r]: /u\n- New\n\n",
        ),
        (
            "# R\n\n[r]: /u\n[B][q]\n-",
            Rename(2, "New"),
            "# R\n\n[r]: /u\nNew\n-",
        ),
    ] {
        assert_edits(source, &op, expected);
    }
}

#[test]
fn names_of_outer_items_and_heading_items_can_be_changed() {
    assert_edits(
        "# R\n- 1. A\n  <div>B</div>\n",
        &Rename(2, "New"),
        "# R\n- New\n  1. A\n  <div>B</div>\n",
    );
    assert_edits(
        "# R\n- # A\n| B | b |\n| - | - |\n",
        &Rename(2, "New"),
        "# R\n- New\n\n| B | b |\n| - | - |\n",
    );
}

#[test]
fn renaming_an_item_that_starts_with_a_block_writes_the_name_above_it() {
    for block in [
        "```\n  c\n  ```",
        "```\n  - A\n  ```",
        "| a | b |\n  | - | - |",
        "<div>\n  x\n  </div>",
    ] {
        let source = format!("# R\n- {block}\n- B\n");
        let written = edited(&source, &Rename(2, "New"));
        assert_eq!(written, format!("# R\n- New\n  {block}\n- B\n"));
        assert_eq!(codes(&written), codes(&source));
        assert_eq!(nodes(&written).len(), 3);
    }
    // 同じ種類のブロックの始まりの形なら、1 行目だけを替える
    assert_edits(
        "# R\n- ```js\n  c\n  ```\n- B\n",
        &Rename(2, "```ts"),
        "# R\n- ```ts\n  c\n  ```\n- B\n",
    );
}

// 選んだ数だけ書き直す所がある
#[test]
fn many_empty_items_can_be_tagged_at_once() {
    for count in [17, 1_000] {
        let mut body = "# H\n\n".to_string();
        let mut expected = body.clone();
        for index in 0..count {
            body.push_str(&format!("- A{index}\n-\n\n  Keep{index}\n\n"));
            expected.push_str(&format!("- A{index}\n- #k\n\nKeep{index}\n\n"));
        }
        let source = keyed(&format!("{body}- End\n"));
        let empty: Vec<Value> = nodes(&source)
            .iter()
            .filter(|node| node.ref_text.is_empty())
            .map(|node| json!({ "id": node.id, "refText": "" }))
            .collect();
        assert_eq!(empty.len(), count);
        let op = json!({ "kind": "setTag", "nodes": empty, "key": "k", "value": null });
        assert_eq!(run(&source, &op), keyed(&format!("{expected}- End\n")));
    }
}

#[test]
fn a_name_with_html_on_the_second_line_can_become_a_task() {
    for (tag, mark) in [
        ("em", "*"),
        ("i", "*"),
        ("strong", "**"),
        ("b", "**"),
        ("del", "~~"),
        ("s", "~~"),
        ("code", "`"),
    ] {
        let source = keyed(&format!("# R\n-\n  A <{tag}>text</{tag}>\n- Q"));
        let checked = keyed(&format!("# R\n- [ ] A {mark}text{mark}\n- Q"));
        assert_edits(&source, &Task(2), &checked);
        assert_edits(
            &checked,
            &Task(2),
            &keyed(&format!("# R\n- A {mark}text{mark}\n- Q")),
        );
    }
    let checked = keyed("# R\n- [ ] A\n  <u>text</u>\n- Q");
    assert_edits(&keyed("# R\n-\n  A <u>text</u>\n- Q"), &Task(2), &checked);
    assert_edits(&checked, &Task(2), &keyed("# R\n- A\n  <u>text</u>\n- Q"));
}

// 手で 2 行に書いたタスクは、印を外しても行をつながず、付け直すと元の原文に戻る
#[test]
fn a_task_with_html_on_the_second_line_comes_back_when_marked_again() {
    for key in ["", KEYED] {
        for html in ["<u>text</u>", "<em>text</em>"] {
            let checked = format!("{key}# R\n- [ ] A\n  {html}\n- Q");
            let cleared = format!("{key}# R\n- A\n  {html}\n- Q");
            assert_edits(&checked, &Task(2), &cleared);
            assert_edits(&cleared, &Task(2), &checked);
        }
    }
}

// HTML の前に字がなければ、行を分ける所がない
#[test]
fn a_name_that_starts_with_html_on_the_second_line_cannot_become_a_task() {
    let source = keyed("# R\n-\n  <u>A</u> text\n- Q");
    let node = target(&source, 2);
    let facts = inspect_node(
        &source,
        &serde_json::from_value(node).expect("NodeTarget の JSON"),
    )
    .expect("操作の相手");
    assert!(!facts.can_toggle_task);
    let result = result_of(&source, &json_of(&source, &Task(2)));
    assert_eq!(result["status"], "refused", "{result}");
}

#[test]
fn a_title_above_an_item_with_only_a_definition_takes_children() {
    for (item, written) in [
        ("- [r]: /url\n", "- [r]: /url\n  Plan\n    - New\n"),
        // 2 つ目の定義は、1 つ目と続けたまま残す
        (
            "- [r]: /url\n  [s]: /url\n\n",
            "- [r]: /url\n  [s]: /url\n  Plan\n    - New\n\n",
        ),
        (
            "- [r]: /url\n\t\t[s]: /url\n\n",
            "- [r]: /url\n\t\t[s]: /url\n  Plan\n    - New\n\n",
        ),
        // 名前の所のコメントは、題のあとに残す
        (
            "- [r]: /url\n      <!-- c -->\n",
            "- [r]: /url\n      Plan <!-- c -->\n    - New\n",
        ),
        ("- <!-- c -->\n", "- Plan <!-- c -->\n    - New\n"),
        // 項目の外にある段落は、外のまま
        (
            "- [r]: /url\n\n\n  hidden\n",
            "- [r]: /url\n  Plan\n    - New\n\n<!-- -->\n\n\n  hidden\n",
        ),
    ] {
        let front = "---\ntitle: Plan\n---\n";
        let expected = format!("{front}{written}");
        assert_edits(&format!("{front}{item}"), &Child(1), &expected);
        assert_edits(&format!("{front}{item}"), &Sibling(1), &expected);
    }
}

// 題が名前のルートの詳細を外すと、外側の項目は空になり、中の印だけの項目がルートになる
#[test]
fn details_of_a_titled_root_can_be_removed_above_a_bare_mark() {
    for (body, expected) in [
        ("-\n  > A\n  - %g", "-\n  - %g"),
        ("-\n  - %g\n  > A", "-\n  - %g"),
    ] {
        let front = "---\nmarkdag: {}\ntitle: T\n---\n";
        let source = format!("{front}{body}");
        assert_edits(&source, &Details(1, ""), &format!("{front}{expected}"));
        let after = nodes(&format!("{front}{expected}"));
        assert_eq!(after.len(), 1);
        assert_eq!(
            (after[0].ref_text.as_str(), after[0].groups.len()),
            ("T", 1)
        );
    }
}

// 図に出ていなかった段落は、題を空の項目に書いても、ルートの中身にならない
#[test]
fn a_title_written_into_an_empty_item_does_not_take_the_text_below_it() {
    let source = "---\ntitle: Plan\n---\n-\nhidden\n";
    let written = edited(source, &Child(1));
    assert_eq!(
        written,
        "---\ntitle: Plan\n---\n- Plan\n    - New\n\nhidden\n"
    );
    assert_eq!(nodes(&written)[0].html, "Plan");
}

#[test]
fn items_with_a_definition_below_a_blank_line_can_be_deleted() {
    assert_edits("# R\n- A #k:v\n\n    [r]: /u\n", &Delete(2), "# R\n");
    assert_edits(
        "# R\n- P\n- A #k:v\n\n    [r]: /u\n- Q\n",
        &Delete(3),
        "# R\n- P\n- Q\n",
    );
    assert_edits(
        "# R\n- P\n- A #k:v\n\n    [r]: /u\n- [Q][r]\n",
        &Delete(3),
        "# R\n- P\n\n[r]: /u\n\n- [Q][r]\n",
    );
}

// 参照の定義のすぐ下に深く書いたコメントは、段落の続きとして読まれる。コメントだけの段落は、空行があってもなくても中身に数えない
#[test]
fn a_comment_below_a_definition_is_no_content_with_and_without_blank_lines() {
    let source = "# R\n- - A\n  -     B\n  [r]: /uC\n      <!-- D -->";
    let names = |source: &str| -> Vec<String> {
        nodes(source)
            .into_iter()
            .map(|node| node.ref_text)
            .collect()
    };
    assert_eq!(names(source), ["R", "A", "B"]);
    assert_eq!(names(&format!("{source}\n\n- C")), ["R", "A", "B", "C"]);
    assert_edits(
        source,
        &Delete(3),
        "# R\n- - A\n\n  [r]: /uC\n      <!-- D -->",
    );
    for op in [Child(1), Child(3), Sibling(3), Details(3, "X")] {
        let written = edited(source, &op);
        assert_eq!(codes(&written), ["B\n"], "{written:?}");
    }
}

// 同じ種類の直しを 2 か所に当てるとき、片方だけが読み方を変えるなら、もう片方だけを当てる
#[test]
fn a_rewrite_that_would_change_one_place_is_still_used_in_the_other() {
    // `## A` は字下げを外せるが、`## B %g` は、外すと印が読まれる
    assert_edits(
        &keyed("# R\n  ## A\n-\n-\n   ## B %g"),
        &Move(4, 1),
        &keyed("# R\n\n-\n   ## B %g\n\n## A\n-"),
    );
}

// 図に出ない外側の項目は、消す相手に選ばれていないので、その行の定義は、使われていなくても残る
#[test]
fn a_definition_of_an_outer_item_stays_when_its_child_is_deleted() {
    for source in [
        "# R\n- [r]: /unused\n  - A\n- B".to_string(),
        keyed("# R\n- [r]: /unused\n  - A\n- B"),
        keyed("# R\n- [r]: /unused %g\n  - A\n- B"),
    ] {
        let written = edited(&source, &Delete(2));
        assert!(
            written.ends_with("# R\n\n[r]: /unused\n\n- B"),
            "{source:?} {written:?}"
        );
    }
    // 消す項目の中の定義は、だれも使っていなければ一緒に消える
    assert_edits(
        "# R\n- X\n  - [r]: /unused\n    A\n- B",
        &Delete(3),
        "# R\n- X\n- B",
    );
}

#[test]
fn only_the_block_that_would_be_taken_in_is_rewritten() {
    assert_edits(
        "# R\n- A\n-\n\n   本文\n\n   ## S\n\n    code\n\n- B",
        &Rename(3, "N"),
        "# R\n- A\n- N\n\n本文\n\n   ## S\n\n    code\n\n- B",
    );
    assert_edits(
        &keyed("# H\n- A\n-\n\n  Keep\n\n  > Leave this\n\n- B\n"),
        &Sibling(3),
        &keyed("# H\n- A\n-\n- New\n\nKeep\n\n  > Leave this\n\n- B\n"),
    );
}

#[test]
fn a_title_written_as_a_heading_reads_the_same() {
    for (front, heading, name) in [
        ("title: \"Plan <!-- markdag: fold -->\"", "Plan", "Plan"),
        (
            "markdag: {}\ntitle: \"Plan (&copy;)\"",
            "Plan (&copy;)",
            "Plan (©)",
        ),
    ] {
        let source = format!("---\n{front}\n---\n");
        let before = nodes(&source);
        let written = edited(&source, &Child(1));
        assert_eq!(
            written,
            format!("---\n{front}\n---\n# {heading}\n\n## New\n")
        );
        let after = nodes(&written);
        assert!((after[0].fold_hint - before[0].fold_hint).abs() < f64::EPSILON);
        assert_eq!(after[0].html.replace("&copy;", "©"), name);
    }
}

// 詳細の引用が、閉じのない囲みを終わらせているとき、外す前に囲みを閉じる
#[test]
fn details_that_end_an_open_fence_can_be_removed() {
    for (body, expected) in [
        (
            "-\n  - [ ] A\n    ```\n  - ~~~\n  > B\n  2. C",
            "-\n  - [ ] A\n    ```\n  -\n    ~~~\n    ~~~\n\n  2. C",
        ),
        (
            "- [A][r]\n\n  | - |\n\t1. B\n\t- ~~~\n  > [r]: /c\n  - [D][r]",
            "- [A][r]\n\n  | - |\n\t1. B\n\n\t-\n      ~~~\n      ~~~\n\n  [r]: /c\n\n  - [D][r]",
        ),
    ] {
        assert_edits(body, &Details(1, ""), &with_key(expected));
        assert_eq!(codes(&with_key(expected)), codes(body), "{body:?}");
        assert_eq!(links(&with_key(expected)), links(body), "{body:?}");
    }
}

// 2 行以上に書いたインラインのコードは、項目の印や # のあとでは囲みに読まれるので、1 行につなぐ
#[test]
fn inline_code_over_lines_stays_inline_code_when_moved() {
    for (body, op, expected) in [
        (
            "# R\n- A\n\n[q]: /u\n\t```\nc\n\t```\n-\n\n- [B][q]",
            Move(3, 2),
            "# R\n- A\n    - ``` c ```\n\n      [q]: /u\n\n      - [B][q]",
        ),
        (
            "# R\n[q]: /u\n    ```\n    ```\n===\n- [B][q]",
            Move(3, 2),
            "# R\n\n## ``` ```\n\n[q]: /u\n\n- [B][q]",
        ),
    ] {
        assert_edits(body, &op, expected);
        assert_eq!(codes(expected), codes(body), "{body:?}");
        assert_eq!(links(expected), ["/u"], "{body:?}");
    }
}

// 下線の見出しの上の定義を、動かした見出しと、その詳細の間に書かない
#[test]
fn a_definition_above_a_moved_heading_does_not_come_between_it_and_its_details() {
    let source = keyed("## A\n[r]: /u\n\t===\n-\n> C\n\n[B][r]");
    let expected = keyed("## A\n\n### ===\n> C\n\n[r]: /u\n\n[B][r]");
    assert_edits(&source, &Move(3, 2), &expected);
    let details = nodes(&expected)[1].details.clone();
    assert!(details.is_some_and(|details| details.contains(">C<")));
}

// 字下げなしで続けた行の頭のタブは、見え方に関わらない
#[test]
fn a_name_that_continues_with_a_tab_can_become_a_task() {
    assert_edits(
        "   - [r]: /u\n\t[R]: /x\n    ```",
        &Task(1),
        "   - [ ] [R]: /x\n    ```\n\n     [r]: /u",
    );
}

// 印だけの項目に字下げなしで続く行が、キーを足すと項目の外の見出しに読まれるなら、下線の形の字を逃がす
#[test]
fn adding_the_key_keeps_the_lines_that_continue_a_bare_mark() {
    for (below, target) in [("- - -\n-", 3), ("- B", 3)] {
        let body = format!("- %g\nA\n===\n{below}");
        let expected = with_key(&format!("- %g\nA\n\\===\n{below} #k"));
        assert_edits(&body, &Tag(target), &expected);
        let after = nodes(&expected);
        assert_eq!(after.len(), 3);
        assert_eq!(
            (after[1].ref_text.as_str(), after[1].groups.len()),
            ("A", 1)
        );
    }
}

// 見出しを項目に書き直すとき、2 行の名前が表に読まれず、定義だけの中身が空行で項目の外に出ない
#[test]
fn a_heading_written_as_an_item_keeps_its_lines() {
    assert_edits(
        "# R\n-\n| A | b |\n    | - | - |\n===",
        &Move(3, 2),
        "# R\n-\n- | A | b |\n      | - | - |",
    );
    assert_edits(
        "## A\n9. B\n##\n[r]: /u\n\n\n[q]: /v",
        &Move(4, 2),
        "## A\n9. B\n10.\n    [r]: /u\n\n    [q]: /v",
    );
    assert_edits(
        "## A\n-\tB\n##\n  [r]: /u",
        &Move(4, 2),
        "## A\n-\tB\n-\n    [r]: /u",
    );
    assert_edits(
        "# R\n- A\n\n[r]: /u\n    <div>B</div>\n-",
        &Move(3, 2),
        "# R\n- A\n    - <div>B</div>\n\n      [r]: /u",
    );
}

// 見出しを別の段に書き直すとき、下線では書けない字を 1 行につなぎ、印の形の字を落とさない
#[test]
fn a_heading_with_a_definition_above_keeps_its_text_at_another_level() {
    assert_edits(
        "# R\n[r]: /u\n\t<div>B</div>\nC\n===",
        &Move(3, 2),
        "# R\n\n## <div>B</div> C\n\n[r]: /u",
    );
    assert_edits(
        &keyed("## C\n[r]: /u\n\t- B #k:v\n-"),
        &Move(3, 2),
        &keyed("## C\n\n### \\- B \\#k:v\n\n[r]: /u"),
    );
}

// 項目を足す所のすぐ下の、字下げのある見出しが、足した項目の中身に読まれない
#[test]
fn an_indented_heading_below_an_added_item_stays_outside_of_it() {
    assert_edits(
        "# R\ntext\n\n  ## B\n## D\n- ~~~\n  ~~~",
        &Move(4, 1),
        "# R\ntext\n\n- ~~~\n  ~~~\n\n## B\n## D",
    );
}

// 下の行が、短くした名前と合わせて表に読まれないよう、区切りの行の形の字を逃がす
#[test]
fn a_shorter_name_does_not_turn_the_lines_below_into_a_table() {
    let source = "   - [r]: /u\n    - | B |\n     | - |\n     | C | b |\n     | - | - |";
    let expected = edited(source, &Rename(1, "X"));
    assert!(!nodes(&expected)[0].html.contains("<table"), "{expected:?}");
    assert_eq!(nodes(&expected)[0].ref_text, "X");
}

// 参照の定義だけの項目は、空行が 2 つ続くと終わる。そのあとの字下げのコードは囲みを始めない
#[test]
fn marks_below_a_definition_and_an_indented_code_are_read() {
    let source = keyed("- [r]: /u\n\n\n\t~~~\n  - B %g");
    let nodes = nodes(&source);
    assert_eq!(nodes[3].ref_text, "B");
    assert_eq!(nodes[3].groups, ["g"]);
    assert_eq!(codes(&source), ["~~~\n"]);
}

// 題がコメントだけの文書では、書いた見出しが、子ができても図に残るように、コメントを文字で書く
#[test]
fn a_title_that_is_only_a_comment_takes_children() {
    for key in ["", "markdag: {}\n"] {
        let front = format!("---\n{key}title: \"<!-- x -->\"\n---\n");
        assert_edits(
            &front,
            &Child(1),
            &format!("{front}# \\<!-- x -->\n\n## New\n"),
        );
    }
}

// 印だけの行の下に 4 桁以上深く書いた行は、キーを足すと字下げのコードに読まれるので、浅く書いて文字のまま残す
#[test]
fn adding_the_key_keeps_deep_lines_below_a_bare_mark_as_text() {
    let code = "  ```\n```\n```\n- C";
    for (op, added) in [(Tag(4), " #k"), (Details(4, "x"), "\n    > x")] {
        assert_edits(
            &format!("- %g\n      - A\nB\n{code}"),
            &op,
            &with_key(&format!("- %g\n  \\- A\nB\n{code}{added}")),
        );
    }
    for (deep, written, name) in [
        ("      # A", "  \\# A", "# A"),
        ("      1. A\n      - B", "  1\\. A\n      - B", "1. A"),
        ("\t\t- A", "  \\- A", "- A"),
        ("      A", "  A", "A"),
    ] {
        let expected = with_key(&format!("- %g\n{written}\n- C #k"));
        assert_edits(&format!("- %g\n{deep}\n- C"), &Tag(3), &expected);
        let after = nodes(&expected);
        assert_eq!(after[1].ref_text, name);
        assert_eq!(after[1].groups, ["g"]);
        assert_eq!(codes(&expected), Vec::<String>::new());
    }
}

// 閉じのない囲みのコードの、終わりにあるタブだけの行も、動かした先で同じ字に読まれる
#[test]
fn blank_lines_with_tabs_at_the_end_of_an_open_fence_are_moved() {
    let source = "   - <u>A</u>\n- [r]: /vB\nC\n  - > D\n\t-     E\n\t\t```\n\t\t\n  - F";
    let expected = edited(source, &Move(3, 2));
    assert_eq!(codes(source), ["E\n", " \n"]);
    assert_eq!(codes(&expected), codes(source));
    let after = nodes(&expected);
    let parents: Vec<Option<u32>> = after.iter().map(|node| node.parent).collect();
    assert_eq!(parents, [None, Some(1), Some(2), Some(3), Some(2)]);
}

// 3 段目より深い見出しは 1 行でしか書けず、キーのある文書の 1 行目では HTML が文字に読まれるので、2 行目に HTML のある見出しは項目で書く
#[test]
fn a_heading_with_html_on_the_second_line_becomes_an_item_below_a_deep_heading() {
    for (above, name, below, written) in [
        ("### A", "[B][q]", "    <div>C</div>\n-", "<div>C</div>"),
        ("## A", "[SS]", "    <!-- B -->\n===", "<!-- B -->"),
        ("## A", "cB", "    - <u>C</u>\n===", "- <u>C</u>"),
    ] {
        assert_edits(
            &keyed(&format!("{above}\n{name}\n{below}")),
            &Move(3, 2),
            &keyed(&format!("{above}\n- {name}\n      {written}")),
        );
    }
    // 1 行につないでも見え方の変わらない見出しは、見出しのまま
    assert_edits(
        &keyed("## A\nB\nC\n==="),
        &Move(3, 2),
        &keyed("## A\n\n### B C"),
    );
}

// 見出しから始まる項目の名前を文字にすると、すぐ下の行が名前の続きに読まれるときは、見出しのまま替える
#[test]
fn an_item_that_starts_with_a_heading_keeps_it_above_text_of_the_outer_item() {
    for (name, written) in [
        ("New", "New"),
        ("> x", "\\> x"),
        ("x #", "x \\#"),
        ("<b>x</b>", "<b>x</b>"),
    ] {
        assert_edits(
            "-\n  ##\n  - # A\n  B",
            &Rename(2, name),
            &format!("-\n  ##\n  - # {written}\n  B"),
        );
    }
}

// 名前がこの字で始まるノードの、リンクと画像の行き先
fn destinations_of(source: &str, name: &str) -> Vec<String> {
    let found = nodes(source);
    let node = found.iter().find(|node| node.html.contains(name));
    let own = node.map(std::slice::from_ref);
    let own = own.unwrap_or_default();
    [
        between(own, " href=\"", "\""),
        between(own, " src=\"", "\""),
    ]
    .concat()
}

// 名前がこの字で始まるノードの、親の名前
#[track_caller]
fn parent_of(source: &str, name: &str) -> String {
    let found = nodes(source);
    let node = found.iter().find(|node| node.ref_text == name);
    let parent = node.expect(source).parent.expect(source);
    found[parent as usize - 1].ref_text.clone()
}

fn tag_or_details(id: usize) -> [Op; 2] {
    [Tag(id), Details(id, "x")]
}

// キーを足すと、項目の 1 行目の引用は字に、印だけの項目の下の字は項目の中身になる。リンクの行き先を決めている定義がなくなったり、
// 新しい定義ができたりしないよう、先に書き直す
#[test]
fn adding_the_key_keeps_where_links_go() {
    let cases = [
        (
            "# R\n- > [r]: /one\n- Q\n- [B][r]\n\n[r]: /two",
            3,
            "B",
            "/one",
        ),
        ("# R\n- > [r]: /one\n- Q\n- [B][r]\n", 3, "B", "/one"),
        ("# R\n- > [r]: /one\n  > x\n- Q\n- [B][r]\n", 3, "B", "/one"),
        ("- Q\n1. > [r]: /one\n2. ![B][r]\n", 2, "B", "/one"),
        (
            "# H\n- Target\n- #z\n    [x]: /foo\n\n[x]: /safe\n\n- [L][x]\n",
            2,
            "L",
            "/safe",
        ),
        ("# H\n- Target\n- #z\n    [x]: /foo\n- [L][x]\n", 2, "L", ""),
    ];
    for (source, id, name, destination) in cases {
        let expected: Vec<&str> = [destination]
            .into_iter()
            .filter(|d| !d.is_empty())
            .collect();
        assert_eq!(destinations_of(source, name), expected, "{source:?}");
        for op in tag_or_details(id) {
            let written = edited(source, &op);
            assert_eq!(destinations_of(&written, name), expected, "{written:?}");
        }
    }
}

// 印だけの行の下の深い行は、直せるものだけを浅く書く
#[test]
fn adding_the_key_keeps_every_deep_line_below_bare_marks_as_text() {
    let cases = [
        (
            "# R\n- %g\n      <div>Q</div>\n- %h\n      [X](/docs)\n- Z",
            4,
        ),
        ("---\ntitle: T\n---\n# R\n> N1\n\n   - #t\n    -\tN2\n", 1),
        ("- %h\n      [N1](/d)\n   N2\n   ---\n  - ![N3](z.png)", 2),
    ];
    for (source, id) in cases {
        for op in tag_or_details(id) {
            let written = edited(source, &op);
            assert_eq!(codes(&written), Vec::<String>::new(), "{written:?}");
            assert_eq!(links(&written), links(source), "{written:?}");
        }
    }
}

// 引用の続きの行は、引用が字になると、表の始まりに読まれることがある
#[test]
fn adding_the_key_does_not_start_a_table_below_a_quote() {
    let source = "# R\n\n- > A\n   | B | b |\n   | - | - |\nC\n  - D\n";
    for op in tag_or_details(3) {
        let written = edited(source, &op);
        assert!(
            !nodes(&written)
                .iter()
                .any(|node| node.html.contains("<table"))
        );
        assert!(nodes(&written).iter().any(|node| node.html.contains('C')));
        assert!(parent_of(&written, "D").contains('A'), "{written:?}");
    }
    let written = edited("# R\n\n  - > A\n    | B | b |\n    | - | - |\nC\n", &Tag(2));
    assert!(
        !nodes(&written)
            .iter()
            .any(|node| node.html.contains("<table"))
    );
}

// 印だけの行の下の、参照の定義の形の字は、キーを足しても定義に読まれずに残る
#[test]
fn adding_the_key_keeps_text_shaped_like_a_definition() {
    for (source, id) in [
        ("# R\n\n- %g\n    [r]: /uN1\nN2\n---\n", 1),
        ("- \\[ ] N1\n- %g\n    [r]: /uN2\n    N3\n\n", 2),
        ("- > [r]: /uA\n- %g\n      [r]: /uB", 2),
        ("# R\n\n1) A\n- > [r]: /uB\n- %g\n[r]: /uC", 2),
        ("- > [r]: /uA\n- %g\n[r]: /uB\n-", 4),
    ] {
        let last = |source: &str| -> Vec<String> {
            let texts = nodes(source).into_iter().map(|node| node.ref_text);
            texts
                .filter(|text| text.contains("r]:") || text.contains("r:"))
                .collect()
        };
        for op in tag_or_details(id) {
            let written = edited(source, &op);
            assert_eq!(last(&written).len(), 1, "{written:?}");
            assert_eq!(links(&written), links(source), "{written:?}");
        }
    }
}

// 1 か所に 2 つの直しが要る形と、行をまたぐインラインのコード、HTML のすぐ下の字
#[test]
fn adding_the_key_rewrites_every_line_below_a_bare_mark_that_would_change() {
    for (source, id) in [
        ("- %g\n\t\t```\n      ```\n2. A", 3),
        ("- %g\n\t\t```\n\t\t```\n\n\t\t- # A\n- B", 3),
        ("- %g\n\t\t===\n- C", 3),
        ("- %g\n      <!-- A -->\n\t\t===\n- C", 3),
        ("- %g\n      <div>A</div>\n      [x](/u)\n- B", 3),
        ("   - %g\n\t> A\n\t\t- | B |\n\t\t  | - |\n    cC", 3),
        ("- | A |\n  | - |\n  ===\n- # B\n- C", 4),
    ] {
        for op in tag_or_details(id) {
            let written = edited(source, &op);
            assert_eq!(codes(&written), codes(source), "{written:?}");
            assert_eq!(links(&written), links(source), "{written:?}");
            let tables = |source: &str| {
                let nodes = nodes(source);
                let found = nodes.iter().filter(|node| node.html.contains("<table"));
                found.count()
            };
            assert_eq!(tables(&written), tables(source), "{written:?}");
        }
    }
}

// 引用で始まる項目に名前を付けても、使われている定義は、名前の下の引用に残る
#[test]
fn renaming_a_quote_item_keeps_the_definitions_in_use() {
    assert_edits(
        "# R\n- > [r]: /url\n  >\n  > ![X][r]\n\n[r]: /other\n- Q",
        &Rename(2, "New"),
        "# R\n- New\n  > [r]: /url\n  >\n  > ![X][r]\n\n[r]: /other\n- Q",
    );
    assert_edits(
        "- [A][r]\n- > [r]: /b\n",
        &Rename(3, "New"),
        "- [A][r]\n- New\n  > [r]: /b\n",
    );
    // 使われていない定義と、名前だった 1 行目は替わる
    assert_edits(
        "# R\n- > [r]: /url\n- Q",
        &Rename(2, "New"),
        "# R\n- New\n- Q",
    );
    assert_edits(
        "# R\n- > A ![X](/a)\n  > B ![Y](/b)\n- Q",
        &Rename(2, "New"),
        "# R\n- New\n  > B ![Y](/b)\n- Q",
    );
}

// 字下げのコードで始まる項目に名前を付けると、コードを残して上に名前の行を書く
#[test]
fn renaming_an_item_that_starts_with_indented_code_keeps_the_code() {
    assert_edits(
        "# H\n-     one\n      two\n\n- B\n",
        &Rename(2, "New"),
        "# H\n- New\n\n      one\n      two\n\n- B\n",
    );
    assert_edits(
        "# H\n1.      one\n2. B\n",
        &Rename(2, "New"),
        "# H\n1. New\n\n        one\n2. B\n",
    );
}

fn can_toggle(source: &str, id: usize) -> bool {
    let target = serde_json::from_value(target(source, id)).expect("NodeTarget の JSON");
    let facts = inspect_node(source, &target).expect(source);
    facts.can_toggle_task
}

// 次の行から始まる名前の HTML は、読んだ字と見え方が同じになる Markdown に書いて、印の行へ上げる
#[test]
fn a_task_mark_writes_html_as_markdown_that_reads_the_same() {
    for (html, written) in [
        ("A<code> a </code>B", "A`  a  `B"),
        ("A<code> a</code>B", "A` a`B"),
        ("<code>&lt;X&gt;</code>", "`<X>`"),
        ("<code>&#96;a&#96;</code>", "`` `a` ``"),
        ("<em>x</em><em>y</em>", "*x*_y_"),
        ("<em>x</em><em>y</em><i>z</i>", "*x*_y_*z*"),
        ("<b>x</b><b>y</b> z", "**x**__y__ z"),
        ("<b><i>x</i></b> z", "**_x_** z"),
        ("<s>x</s><s>y</s>", "~~xy~~"),
        ("<b> x </b>y", "**x** y"),
    ] {
        let source = keyed(&format!("# R\n-\n  {html}\n- Q"));
        assert!(can_toggle(&source, 2), "{source:?}");
        assert_edits(
            &source,
            &Task(2),
            &keyed(&format!("# R\n- [ ] {written}\n- Q")),
        );
    }
    // コードの中の飾りは Markdown では書けないので、その手前で行を分ける
    assert_edits(
        &keyed("# R\n-\n  A <code>a *b*</code>\n- Q"),
        &Task(2),
        &keyed("# R\n- [ ] A\n  <code>a *b*</code>\n- Q"),
    );
}

// チェックの付け外しで、マイルストーンにならない
#[test]
fn a_task_mark_does_not_make_a_milestone() {
    let is_milestone = |source: &str| nodes(source)[1].milestone;
    for (html, written) in [
        ("<b>Task</b>", "**Ta**__sk__"),
        ("<b>My task</b>", "**My** **task**"),
        ("<b>設計書</b>", "**設**__計書__"),
        ("<b>My <i>x</i></b>", "**My** **_x_**"),
        ("<b>A &amp; B: c</b>", "**A &amp;** **B: c**"),
        ("<b>ｶﾞｶﾞ</b>", "**ｶﾞ**__ｶﾞ__"),
        // 記号も、分ける所に使える
        ("<b>C++</b>", "**C**__++__"),
        ("<b>A/B</b>", "**A**__/B__"),
        ("<b>A-B</b>", "**A**__-B__"),
        ("<b>+1</b>", "**+**__1__"),
        ("<b>1.5</b>", "**1**__.5__"),
        ("<b>「A」</b>", "**「**__A」__"),
    ] {
        let source = keyed(&format!("# R\n-\n  {html}\n- B"));
        assert!(!is_milestone(&source));
        let checked = keyed(&format!("# R\n- [ ] {written}\n- B"));
        assert_edits(&source, &Task(2), &checked);
        assert!(!is_milestone(&checked));
        let unchecked = keyed(&format!("# R\n- {written}\n- B"));
        assert_edits(&checked, &Task(2), &unchecked);
        assert!(!is_milestone(&unchecked));
    }
    // もとからマイルストーンなら、そのまま
    let source = keyed("# R\n-\n  <strong>Task</strong>\n- B");
    assert!(is_milestone(&source));
    let checked = keyed("# R\n- [ ] **Task**\n- B");
    assert_edits(&source, &Task(2), &checked);
    assert!(is_milestone(&checked));
    for html in ["<b>A</b>", "<b>+</b>", "<b>กำ</b>"] {
        let source = keyed(&format!("# R\n-\n  {html}\n- B"));
        assert!(!can_toggle(&source, 2), "{source:?}");
        assert_eq!(
            result_of(&source, &json_of(&source, &Task(2)))["reason"]["code"],
            "marker-line"
        );
    }
}

// いくつかを選んだときは、付けられない名前を飛ばして、ほかに付ける
#[test]
fn names_that_cannot_become_a_task_are_skipped() {
    let html = "<em>_*</em>";
    let source = keyed(&format!("# R\n-\n  {html}\n- B\n-\n  <b>C</b>\n"));
    assert!(!can_toggle(&source, 2) && can_toggle(&source, 3) && !can_toggle(&source, 4));
    let targets = [2, 3, 4].map(|id| target(&source, id));
    let op = json!({ "kind": "toggleTaskMark", "nodes": targets });
    let expected = keyed(&format!("# R\n-\n  {html}\n- [ ] B\n-\n  <b>C</b>\n"));
    assert_eq!(run(&source, &op), expected);
}

// 題に Markdown の記号があっても、逃がして空の項目や見出しに書く
#[test]
fn a_title_with_marks_is_written_into_an_empty_item_or_heading() {
    let front = "---\ntitle: \"**Plan** &amp; <u>x</u>\"\n---\n";
    for (body, written) in [
        ("-\n", "- \\*\\*Plan\\*\\* &amp; <u>x</u>\n    - New\n"),
        (
            "- [r]: /one\n",
            "- [r]: /one\n  \\*\\*Plan\\*\\* &amp; <u>x</u>\n    - New\n",
        ),
        ("#\n", "# \\*\\*Plan\\*\\* &amp; <u>x</u>\n\n## New\n"),
    ] {
        let expected = format!("{front}{written}");
        assert_edits(&format!("{front}{body}"), &Child(1), &expected);
        assert_edits(&format!("{front}{body}"), &Sibling(1), &expected);
    }
}

// 見えない字だけの名前は題に替わって出ていて、詳細を書いても同じ
#[test]
fn details_of_a_root_with_an_invisible_name_can_be_written() {
    assert_edits(
        "---\ntitle: T\n---\n&nbsp;\n-\n",
        &Details(1, "x"),
        "---\ntitle: T\nmarkdag:\n---\n&nbsp;\n-\n> x\n",
    );
    assert_edits(
        &keyed("## &nbsp;\n").replace("markdag", "title: T\nmarkdag"),
        &Details(1, "x"),
        &keyed("## &nbsp;\n> x\n").replace("markdag", "title: T\nmarkdag"),
    );
}

// 題を見出しに書くと名前が変わるなら、題を指していた参照も書き換える
#[test]
fn references_follow_a_title_written_as_a_heading() {
    let front = |members: &str| {
        format!(
            "---\ntitle: \"Plan (&copy;)\"\nmarkdag:\n    groups:\n        g:\n            members:{members}\n---\n"
        )
    };
    let listed = |name: &str| front(&format!("\n                - {name}"));
    let expected = format!("{}# Plan (&copy;)\n\n## New\n", listed("Plan (©)"));
    for source in [listed("Plan (&copy;)"), front(" ['\"Plan (&copy;)\"']")] {
        assert_edits(&source, &Child(1), &expected);
    }
}

// 名前が次の行から始まる項目を見出しに書き直すとき、名前の HTML は Markdown に直す。直せないものは、最初の見出しより前に項目で置く
#[test]
fn an_item_with_html_on_the_second_line_moves_below_a_heading() {
    for (source, id, expected) in [
        (
            "# R\n## A\n-\n  B <b>x</b>\n",
            3,
            "# R\n## A\n\n## B **x**\n",
        ),
        (
            "# R\nA\n---\n-\n  B <code> a </code>\n",
            3,
            "# R\nA\n---\n\n## B `  a  `\n",
        ),
        (
            "# R\n## A\n-\n  <b>Bold</b>\n  - C\n",
            3,
            "# R\n## A\n\n## **Bo**__ld__\n- C\n",
        ),
        // 1 字の太字は、直すとマイルストーンになる
        (
            "# R\n## A\n-\n  <b>B</b>\n",
            3,
            "# R\n\n-\n  <b>B</b>\n\n## A\n",
        ),
        (
            "# R\n## A\n-\n  B <u>x</u>\n",
            3,
            "# R\n\n-\n  B <u>x</u>\n\n## A\n",
        ),
    ] {
        let source = keyed(source);
        let written = edited(&source, &Move(id, 1));
        assert_eq!(written, keyed(expected), "{source:?}");
        assert!(nodes(&written).iter().all(|node| !node.milestone));
        assert_eq!(nodes(&written).len(), nodes(&source).len());
    }
}

// `[ ]` だけの項目と見出しはタスクでない。後ろに印を書くと記号に読まれるので、逃がして字のまま残す
#[test]
fn marks_after_a_bare_box_keep_it_as_text() {
    let bodies = [
        ("- [ ]\n- Q\n", "- \\[ ]"),
        ("1. [x]\n2. Q\n", "1. \\[x]"),
        ("## [ ]\n\n## Q\n", "## \\[ ]"),
        ("- [ ]\n  2. A\n- Q\n", "- \\[ ]"),
        ("- [ ]\n  A\n  ---\n- Q\n", "- \\[ ]"),
    ];
    // 図に出る字。原文の行の番号は、キーを足した分だけずれる
    let text = |source: &str| -> Option<String> {
        let html = nodes(source)[1].html.clone();
        Some(html.split_once("[")?.1.to_string())
    };
    for (body, name) in bodies {
        for source in [format!("# R\n\n{body}"), keyed(&format!("# R\n\n{body}"))] {
            assert!(nodes(&source)[1].task.is_none());
            for (op, mark) in [(Tag(2), "#k"), (Group(2), "%group1")] {
                let written = edited(&source, &op);
                assert!(
                    written.contains(&format!("\n{name} {mark}\n")),
                    "{source:?} -> {written:?}"
                );
                assert!(nodes(&written)[1].task.is_none(), "{written:?}");
                assert_eq!(text(&written), text(&source));
            }
        }
    }
    // 項目の中の見出しでは、印のあとの記号は初めから絵に読まれている
    assert_edits(
        &keyed("# R\n- [x] #t\nA\n  ---\n"),
        &Tag(2),
        &keyed("# R\n- [x] #t #k\nA\n  ---\n"),
    );
    // 同じ名前のノードを参照で指すとき
    let source = keyed("# R\n\n- [ ]\n- [ ]\n- Q\n");
    let written = edited(&source, &Relate(4, 2));
    assert!(written.contains("\n- \\[ ] $n1\n- [ ]\n"), "{written:?}");
    assert!(nodes(&written).iter().all(|node| node.task.is_none()));
}

// 名前のないタスク (記号のすぐあとに印が続く) に名前を付けると、記号が残る。入力の初めの値は空
#[test]
fn a_nameless_task_takes_a_name_and_keeps_the_mark() {
    for (body, expected) in [
        ("- [ ] #tag\n- B", "- [ ] New #tag\n- B"),
        ("- [x] #t\n", "- [x] New #t\n"),
        ("- [x] #t\n  A\n", "- [x] New #t\n  A\n"),
        ("## [/] %g\n", "## [/] New %g\n"),
    ] {
        let source = keyed(&format!("# R\n{body}"));
        assert_eq!(label(&source, 2), "", "{source:?}");
        assert_edits(
            &source,
            &Rename(2, "New"),
            &keyed(&format!("# R\n{expected}")),
        );
        assert_eq!(
            nodes(&source)[1].task.as_ref().map(|task| task.state),
            nodes(&keyed(&format!("# R\n{expected}")))[1]
                .task
                .as_ref()
                .map(|task| task.state)
        );
    }
}

// 名前のないタスクのチェックを外すと、記号を字で残す。下の行はそのまま
#[test]
fn unmarking_a_nameless_task_keeps_the_mark_as_text() {
    for (source, expected) in [
        (keyed("# R\n- [x] #t\n"), keyed("# R\n- \\[x] #t\n")),
        (
            keyed("# R\n- [x] #t\n  A\n"),
            keyed("# R\n- \\[x] #t\n  A\n"),
        ),
        (
            keyed("# R\n1. [x] #t\n   A\n"),
            keyed("# R\n1. \\[x] #t\n   A\n"),
        ),
        ("# R\n- [x] \n  A\n".into(), "# R\n- \\[x]\n  A\n".into()),
    ] {
        assert_edits(&source, &Task(2), &expected);
        assert!(nodes(&expected)[1].task.is_none());
    }
}

// 参照の定義のすぐ下の下線の見出しに印を書くと、定義を残して見出しの行だけを書き直す
#[test]
fn a_heading_below_definitions_takes_marks() {
    let body = "# R\n\n[r]: /url\nA\n---\n- [B][r]";
    for (source, front) in [
        (body.to_string(), "---\nmarkdag:\n---\n\n".to_string()),
        (keyed(body), KEYED.to_string()),
    ] {
        assert!(can_mark(&source, 2), "{source:?}");
        let written = edited(&source, &Tag(2));
        assert_eq!(
            written,
            format!("{front}# R\n\n[r]: /url\n## A #k\n- [B][r]")
        );
        assert_eq!(links(&written), links(&source));
        let grouped = edited(&source, &Group(2));
        assert!(grouped.ends_with("# R\n\n[r]: /url\n## A %group1\n- [B][r]"));
    }
    // 名前の行が 4 桁以上深くても、見出しの字は印に読まれないまま
    let deep = keyed("# R\n[r]: /url\n    A $i\n-\n");
    assert!(can_mark(&deep, 2));
    assert_edits(&deep, &Tag(2), &keyed("# R\n[r]: /url\n## A \\$i #k\n"));
    // リストの印の形の字から始まる名前でも、入力欄の初めの値は名前と同じ
    let listed = keyed("# R\n[r]: /url\n    - A $i\n-\n");
    assert_eq!(nodes(&listed)[1].ref_text, "- A $i");
    assert_eq!(label(&listed, 2), "- A $i");
    assert!(can_mark(&listed, 2));
    assert_edits(
        &listed,
        &Tag(2),
        &keyed("# R\n[r]: /url\n## \\- A \\$i #k\n"),
    );
    // 同じ名前のノードを参照で指すとき
    let twice = keyed("# R\n\n[r]: /url\nA\n---\n\n## A\n\n## [Q][r]\n");
    let written = edited(&twice, &Relate(4, 2));
    assert!(
        written.contains("\n[r]: /url\n## A $n1\n\n## A\n"),
        "{written:?}"
    );
}

// 引用の中の定義の下に、`>` を省いた字が続いていても、キーを足したあとのリンクの行き先は変わらない
#[test]
fn definitions_in_a_quote_with_a_lazy_line_stay_in_use() {
    for (source, op, expected) in [
        (
            "- > [r]: /a\nB\n- C\n- ![D][r]",
            Tag(4),
            "-\n  > [r]: /a\nB\n- C\n- ![D][r] #k",
        ),
        (
            "[A][q]\n- > [r]: /a\n[q]: /b",
            Details(1, "x"),
            "[A][q]\n\n-\n  > x\n\n  [q]: /b",
        ),
        // 引用に残るもう 1 つの定義は、`>` を書き足して引用に残す
        (
            "- > [r]: /a\n[q]: /b\n  - ![C][r]",
            Details(1, "x"),
            "-\n  > x\n\n  [r]: /a\n\n  - ![C][r]",
        ),
        // キーを足すと字になる引用の `[r]` が指すものも、残すものに数える
        (
            "   - > [r]: /a\n    ##\n10. B\n- > [r]: /c",
            Details(2, "x"),
            "   -\n     > x\n\n     [r]: /a\n10. B\n- > [r]: /c",
        ),
        // 詳細を書く項目の引用と、キーを足すと `[r]` がリンクになる別の引用を、両方とも次の行へ移す
        (
            "- > [r]: /a\n![B](z.png)\n***\n- > [r]: /c\n  [r]: /d\n",
            Details(3, "x"),
            "-\n  > [r]: /a\n![B](z.png)\n***\n\n-\n  > x\n",
        ),
        // 1 つの段落に、定義の形の行が 2 つある
        (
            "- $i\n[q]: /a\n    - %g\n[r]: /b\n\n-\n",
            Tag(4),
            "- $i\n[q]\\: /a\n    - %g\n[r]\\: /b\n\n- #k\n",
        ),
        // 引用から外すと下の字の読まれ方が変わるときは、引用の中のものを残して写しを書く
        (
            "> ![A][r]\n   - > [r]: /a\n    <!-- B -->",
            Details(1, "x"),
            "> ![A][r]\n\n   -\n     > x\n\n     [r]: /a",
        ),
        // 1 つずつ移しても減らないときは、定義のある引用をまとめて移す
        (
            " - > [r]: /a\n- > [r]: /b\nC\n> ![D][r]",
            Tag(3),
            " -\n   > [r]: /a\n- #k\n  > [r]: /b\nC\n> ![D][r]",
        ),
    ] {
        assert_edits(source, &op, &with_key(expected));
    }
}

// HTML の中の字が、キーを足すと参照の定義に読まれるなら、HTML を次の行へ移して、ほかの所の `[r]` を字のまま残す
#[test]
fn html_that_would_define_a_reference_stays_html() {
    assert_edits(
        "# R\n- - A\n- <div>B</div>\n  - [r]: /a\n\n  > ![C][r]\n",
        &Tag(1),
        &with_key("# R #k\n- - A\n-\n  <div>B</div>\n  - [r]: /a\n\n  > ![C][r]\n"),
    );
}

// 文の中のコードが 2 行にわたり、字下げが変わって間の空白の数だけが変わる項目も動かせる
#[test]
fn an_item_with_inline_code_across_lines_can_be_moved() {
    let source = "1) A\n  1. B\n    ```\n    ```";
    let written = edited(source, &Move(3, 2));
    assert_eq!(written, "1) A\n    - B\n          ```\n          ```");
    let last = nodes(&written).pop().expect("動かした項目");
    assert_eq!(parent_of(&written, &last.ref_text), "1. A");
    let source = "   + A\n    ```\nc\n    ```\n- B";
    assert!(edited(source, &Move(2, 3)).starts_with("- B\n    - A\n"));
}

// 印だけになる行の下の、2 行以上にわたるコードは、読んだ字のとおり 1 行に書く
#[test]
fn inline_code_below_a_bare_mark_keeps_its_spaces() {
    assert_edits(
        "# R\n   - %g\n    ```\nc\n    ```\n",
        &Tag(1),
        &with_key("# R #k\n   - %g\n     ``` c     ```\n"),
    );
}

// 上に移した HTML の続きだった項目が、下の段落を取り込まない
#[test]
fn html_over_an_item_keeps_the_paragraph_below_in_place() {
    assert_edits(
        "- A\n- <div>B</div>\n  - - C\n\n    D\n",
        &Tag(2),
        &with_key("- A #k\n-\n  <div>B</div>\n  - - C\n\n    D\n"),
    );
}

// 空行をはさむと名前の段落の読まれ方が変わる項目では、印だけの行との間をコメントで分ける
#[test]
fn a_bare_marker_is_parted_with_a_comment_when_a_blank_line_changes_a_name() {
    let source = "- ***\n  A\n  - ```\n    c\n    ```\n";
    assert_edits(
        source,
        &Tag(1),
        &with_key("- *** #k\n  A\n  <!-- -->\n  -\n    ```\n    c\n    ```\n"),
    );
    // 1 行だけの字下げのコード (文書の終わりに改行がない形も)
    for end in ["\n", ""] {
        assert_edits(
            &format!("- A\n- ***\n  B\n  -     c{end}"),
            &Tag(2),
            &with_key(&format!(
                "- A #k\n- ***\n  B\n  <!-- -->\n  -\n        c{end}"
            )),
        );
    }
    let source = "# R\n- Q\n  - ![A](z.png)\n    -\n    B\n  -\n";
    let written = edited(source, &Move(3, 1));
    assert_eq!(
        written,
        "# R\n- Q\n  <!-- -->\n  -\n- ![A](z.png)\n  -\n  B\n"
    );
}

// 名前の下に続く外側の項目の字が、新しい名前の続きに読まれず、空行をはさむと外側の名前の読まれ方が変わるときは、コメントで分ける
#[test]
fn text_of_the_outer_item_is_parted_with_a_comment() {
    assert_edits(
        "- ***\n  - <div>B</div>\n  [C][q]\n",
        &Rename(2, "New"),
        "- ***\n  - New\n  <!-- -->\n  [C][q]\n",
    );
}

// 空行のあるリストに加えると名前の読まれ方が変わる項目は、印の違う別のリストにして動かす
#[test]
fn an_item_named_below_a_break_moves_into_its_own_list() {
    assert_edits(
        "# R\n- A\n\n  - ***\n    B\n  * C\n",
        &Move(3, 1),
        "# R\n- A\n\n  * C\n+ ***\n  B\n",
    );
}

// 2 行以上の数式から始まる項目の名前は、数式を残して、上に書く
#[test]
fn a_name_is_written_above_math_that_starts_the_item() {
    for front in ["", KEYED] {
        let source = format!("{front}- A\n- $$\n  x\n  $$\n- B\n");
        assert_edits(
            &source,
            &Rename(3, "New"),
            &format!("{front}- A\n- New\n\n  $$\n  x\n  $$\n- B\n"),
        );
    }
    assert_edits("- A\n- $$x$$\n", &Rename(3, "New"), "- A\n- New\n");
}

// 名前のないタスクを見出しに書き直すとき、記号を残す
#[test]
fn a_nameless_task_keeps_its_mark_as_a_heading() {
    assert_edits(
        &keyed("# R\nA\n---\n- [x] #t\n## C\n"),
        &Move(3, 1),
        &keyed("# R\nA\n---\n## C\n\n## [x] #t\n"),
    );
    // 印のあとがタブの項目に並べるとき、子の字下げを、記号の始まる桁に合わせる
    assert_edits(
        &keyed("# R\n- [x] #t\n  - A\n## B\n-\tC\n"),
        &Move(2, 4),
        &keyed("# R\n## B\n-\tC\n-\t[x] #t\n    - A\n"),
    );
    assert_edits(
        &keyed("# R\n-\t[x] #t\n"),
        &Child(2),
        &keyed("# R\n-\t[x] #t\n    - New\n"),
    );
}

fn milestones(source: &str) -> Vec<bool> {
    nodes(source).iter().map(|node| node.milestone).collect()
}

// 名前の 1 行目の全体が 1 つの太字の項目は、リストに空行があってもなくても、同じようにマイルストーンになる
#[test]
fn bold_items_are_milestones_with_and_without_blank_lines() {
    for (item, is_milestone) in [
        ("- **A**\n", true),
        ("- **A**\n  B\n", true),
        ("- **A**\n    - C\n", true),
        ("- **A**\n  > D\n", true),
        ("- [ ] **A**\n", true),
        ("- [x] **A**\n    - C\n", true),
        ("- **A** #k:v\n", true),
        ("- **A** <!-- markdag: fold -->\n", true),
        ("-\n  **A**\n", true),
        ("- [r]: /u\n  **A**\n", true),
        ("- **A** B\n", false),
        ("- **A** **B**\n", false),
        ("- **A** <!-- B -->\n", false),
        // 名前の行の下に、ブロックが続いても変わらない
        ("- **A**\n  ```\n  B\n  ```\n", true),
        ("- **A**\n  | a |\n  | - |\n", true),
        ("- **A**\n  <div>B</div>\n", true),
        ("- **A**\n  # B\n", true),
        ("- **A**\n  ***\n", true),
        ("- **A**\n\n  ~~~\n  B\n  ~~~\n", true),
        ("- **A**\n\n  <div>B</div>\n", true),
        ("- [x] **A**\n  # B\n", true),
        // 名前が空なら、下の段落が太字でもならない
        ("- ![foo](x)\n\n  **B**\n", false),
        ("- [ ] ![foo](x)\n\n  **B**\n", false),
        ("- - C\n\n  **B**\n", false),
        ("- 2. C\n\n  **B**\n", false),
        ("-\n  - C\n\n  **B**\n", false),
        ("- ***\n\n  **B**\n", false),
        ("- > C\n\n  **B**\n", false),
        ("-\n  > C\n\n  **B**\n", false),
        ("- &nbsp;\n\n  **B**\n", false),
        ("1. **A**\n   # B\n", false),
        ("- *A*\n", false),
        ("1. **A**\n", false),
        ("1. [ ] **A**\n", false),
        ("1. **A**\n    - C\n", false),
    ] {
        let next = if item.starts_with('1') { "2. " } else { "- " };
        for blank in ["", "\n"] {
            let body = format!("# R\n\n{item}{blank}{next}Q\n");
            assert_eq!(milestones(&keyed(&body))[1], is_milestone, "{body:?}");
            assert!(!milestones(&body)[1], "{body:?}");
        }
    }
    // 子のブロックの下の段落も、続きの行と同じに数える。詳細を書いても変わらない
    let source = keyed("# R\n- **A**\n  - ```\n    c\n    ```\n  B\n");
    assert!(milestones(&source)[1]);
    assert!(milestones(&edited(&source, &Details(2, "D")))[1]);
    // 空行をはさんだ段落は、続きの行と同じに数える
    let source = keyed("# R\n\n- **A**\n\n  B\n- **C**\n");
    assert_eq!(milestones(&source), [false, true, true]);
}

// 操作でリストに空行が入っても外れても、触っていない項目のマイルストーンは変わらない
#[test]
fn edits_keep_the_milestones_of_other_items() {
    for (body, op) in [
        ("# R\n- **A**\n- [r]: /one\n  B\n- [C][r]", Task(3)),
        ("# R\n\n- **A**\n- B\n\n  [r]: /u\n", Child(3)),
        ("# R\n\n- **A**\n- B\n  <div>C</div>\n", Child(3)),
        ("# R\n\n- **A**\n-\n  B\n", Move(3, 2)),
    ] {
        let source = keyed(body);
        assert!(milestones(&source)[1], "{body:?}");
        let written = edited(&source, &op);
        let found = nodes(&written);
        let node = found.iter().find(|node| node.ref_text == "A");
        assert!(node.expect("A").milestone, "{body:?} -> {written:?}");
    }
}

// 相手の番号と、題を持つ JSON の操作
#[track_caller]
fn op_of(source: &str, kind: &str, ids: &[usize]) -> Value {
    let targets: Vec<Value> = ids.iter().map(|&id| target(source, id)).collect();
    match kind {
        "removeTag" => json!({ "kind": kind, "nodes": targets, "key": "t" }),
        "ungroup" => json!({ "kind": kind, "group": "g" }),
        _ => json!({ "kind": kind, "nodes": targets }),
    }
}

fn reason_of(source: &str, op: &Value) -> Value {
    result_of(source, op)["reason"]["code"].clone()
}

// 図での読まれ方: 親、名前、マイルストーンか、タスクの状態
fn outline(source: &str) -> Vec<(Option<u32>, String, bool, bool)> {
    let read = nodes(source);
    let row = |node: &OutlineNode| {
        let task = node.task.is_some();
        (node.parent, node.ref_text.clone(), node.milestone, task)
    };
    read.iter().map(row).collect()
}

// 選んだ項目のうち、付けられると示した項目だけで、付けるか外すかを決める
#[test]
fn several_task_marks_follow_the_items_that_can_take_one() {
    let bold = keyed("# R\n-\n  **A** <u>1</u>\n- [x] Task");
    assert!(!can_toggle(&bold, 2) && can_toggle(&bold, 3));
    assert_eq!(
        run(&bold, &op_of(&bold, "toggleTaskMark", &[2, 3])),
        keyed("# R\n-\n  **A** <u>1</u>\n- Task")
    );
    assert_eq!(
        reason_of(&bold, &op_of(&bold, "toggleTaskMark", &[2])),
        "marker-line"
    );
    // 太字を 2 つに分ければ、マイルストーンにならずに付けられる
    let apart = keyed("# R\n-\n  **AB** <u>1</u>\n- [x] Task");
    assert!(can_toggle(&apart, 2));
    let written = run(&apart, &op_of(&apart, "toggleTaskMark", &[2, 3]));
    assert_eq!(
        written,
        keyed("# R\n- [ ] **A**__B__\n  <u>1</u>\n- [x] Task")
    );
    assert!(!nodes(&written)[1].milestone);
}

// キーのない文書で、参照の定義のすぐ下から始まる名前の HTML は、キーを足しても HTML のまま
#[test]
fn html_below_definitions_stays_html_with_the_key() {
    for item in [
        "- [r]: /one\n  <a href=\"/x\">LINK</a>",
        "- [q]: /q\n  [r]: /one\n  <b>B</b>",
        "- [r]: /one \"t\"\n  <b>B</b>",
        "1. [r]: /one\n   <b>B</b>",
        "- [r]: /one\n  A <b>B</b>",
    ] {
        let source = format!("# R\n{item}\n- [Z][r]");
        let before = nodes(&source);
        for op in [Tag(3), Group(3)] {
            let written = edited(&source, &op);
            let after = nodes(&written);
            assert!(written.contains(&format!("\n{item}\n")), "{written:?}");
            assert_eq!(after[1].html, before[1].html, "{written:?}");
            assert_eq!(links(&written), links(&source), "{written:?}");
        }
    }
}

// 題だけの文書に子を足すとき、題の HTML は、同じに見える Markdown の見出しに書く
#[test]
fn a_title_with_html_becomes_a_heading_that_looks_the_same() {
    for (title, heading) in [
        ("<a href=\"/x\">title</a>", "# [title](/x)"),
        ("<a href=\"/x\" title=\"t\">A</a>", "# [A](/x \"t\")"),
        ("<strong>Bold</strong>", "# **Bold**"),
        ("<b>Bold</b>", "# **Bo**__ld__"),
        ("<strong>A <em>b</em></strong>", "# **A _b_**"),
        ("<a href=\"/x\"><b>A</b></a>", "# [**A**](/x)"),
        ("<img src=\"x.png\" alt=\"a\">", "# ![a](x.png)"),
        ("<i>A</i>", "# *A*"),
        ("<del>A</del>", "# ~~A~~"),
        ("<s>A</s>", "# ~~A~~"),
        ("<code>a`b</code>", "# ``a`b``"),
        ("<code>a&lt;b</code>", "# `a<b`"),
        ("A<br>B", "A\\\nB\n==="),
        ("1. A<br/>- B", "1\\. A\\\n\\- B\n==="),
        // Markdown に同じ見え方のない書き方は、字だけを書く
        ("<kbd>A</kbd>", "# A"),
        ("<b>A</b>", "# A"),
    ] {
        let source = format!("---\nmarkdag: {{}}\ntitle: {title}\n---\n");
        let written = edited(&source, &Child(1));
        assert_eq!(written, format!("{source}{heading}\n\n## New\n"));
        let (before, after) = (nodes(&source), nodes(&written));
        assert_eq!(after.len(), 2, "{written:?}");
        assert_eq!(after[0].ref_text, before[0].ref_text, "{written:?}");
        assert_eq!(after[0].milestone, before[0].milestone, "{written:?}");
        assert_eq!(links(&written), links(&source));
    }
}

// 題に Markdown で書けない飾りや属性があっても、落とすのはそれだけで、字、行、リンク、画像、マイルストーンかどうかは残す
#[test]
fn a_title_loses_only_the_html_markdown_can_not_write() {
    for (title, heading) in [
        ("A<br><u>B</u>", "A\\\nB\n==="),
        ("A<br><br><small>B</small>", "A\\\n\\\nB\n==="),
        ("<b>AB</b><br>C", "**A**__B__\\\nC\n==="),
        ("<b>A</b><br>C", "A\\\nC\n==="),
        ("<b>AB<br>CD</b>", "**A**__B__\\\n**CD**\n==="),
        ("<b>A</b><br><b>BC</b> <i>D</i>", "A\\\n**BC** *D*\n==="),
        ("<a href=\"/x\">F</a> <u>I</u>", "# [F](/x) I"),
        ("<a href=\"/x\" target=\"_blank\">G</a>", "# [G](/x)"),
        (
            "<a data-href=\"/y\" href=\"/x\" title=\"a>b\" hidden>G</a> <u>I</u>",
            "# [G](/x \"a>b\") I",
        ),
        ("<img src=\"x.png\" width=\"20\"> 名前", "# ![](x.png) 名前"),
        (
            "<img hidden width=20 src=x.png alt=a><br>名前",
            "![a](x.png)\\\n名前\n===",
        ),
        ("<strong>D</strong><br><u>I</u>", "**D**\\\nI\n==="),
        ("<strong style=\"color:red\">D</strong>", "# **D**"),
        ("<b> A </b>", "# A"),
        ("A <!-- c --> <u>B</u>", "# A B"),
        ("<u><strong>D</strong></u>", "# D"),
        ("<b><i>ST</i></b>", "# *ST*"),
        ("<b><i>x</b>y</i> <a href=\"/x\">F</a>", "# **x**y [F](/x)"),
        ("<b>「あ」</b>い <a href=\"/x\">F</a>", "# 「あ」い [F](/x)"),
        (
            "<b>A</b><br>い<b>「あ」</b>う <i>B</i>",
            "A\\\nい「あ」う *B*\n===",
        ),
        ("<code>a <u>b</u></code> <kbd>c</kbd>", "# `a b` c"),
        ("<code>a <a href=\"/x\">b</a></code>", "# a [b](/x)"),
        (
            "<svg><path d=\"M0\"/></svg>*A* <a href=\"/x\">F</a>",
            "# \\*A\\* [F](/x)",
        ),
    ] {
        let source = format!("---\nmarkdag: {{}}\ntitle: '{title}'\n---\n");
        let written = edited(&source, &Child(1));
        assert_eq!(written, format!("{source}{heading}\n\n## New\n"), "{title}");
        let (before, after) = (nodes(&source), nodes(&written));
        assert_eq!(after.len(), 2, "{written:?}");
        assert_eq!(after[0].ref_text, before[0].ref_text, "{written:?}");
        assert_eq!(after[0].milestone, before[0].milestone, "{written:?}");
        assert_eq!(
            after[0].html.matches("<br").count(),
            before[0].html.matches("<br").count()
        );
    }
    // 印だけの項目がルートなら、2 行目からは次の行に書く。番号付きの項目は、番号だけが出ていても、題が名前
    for (title, body, expected) in [
        ("A<br><u>B</u>", "- #t\n", "- A #t\n  B\n    - New\n"),
        (
            "<a href=\"/x\">F</a> <u>I</u>",
            "- #t\n",
            "- [F](/x) I #t\n    - New\n",
        ),
        ("AB", "1. #t\n", "1. AB #t\n    - New\n"),
        ("A<br><u>B</u>", "3) #t\n", "3) A #t\n   B\n    - New\n"),
    ] {
        let front = format!("---\nmarkdag: {{}}\ntitle: '{title}'\n---\n");
        let source = format!("{front}{body}");
        assert_edits(&source, &Child(1), &format!("{front}{expected}"));
    }
}

// チェックを外しても、名前は変わらない。空の名前が下の行の字や引用に替わらない
#[test]
fn unmarking_keeps_an_empty_name() {
    for (source, expected) in [
        (
            "# R\n- [ ] <img src=\"x\">\n  > text\n- Z",
            "# R\n- <img src=\"x\">\n\n  > text\n- Z",
        ),
        // 印を外すと図から消える見出しと、下の行が名前になる項目は、記号を字で残す
        ("# R\n## [ ] <!--x-->\n- Z", "# R\n## \\[ ] <!--x-->\n- Z"),
        (
            "# R\n- [ ] <img src=\"x\">\n  **text**\n- Z",
            "# R\n- \\[ ] <img src=\"x\">\n  **text**\n- Z",
        ),
        ("# R\n- [ ] <!--x-->\n- Z", "# R\n- <!--x-->\n- Z"),
    ] {
        assert!(can_toggle(source, 2), "{source:?}");
        assert_edits(source, &Task(2), expected);
        let after = nodes(expected);
        assert_eq!(after.len(), nodes(source).len());
        assert!(after[1].task.is_none() && !after[1].milestone);
    }
    let comment = keyed("# R\n## [ ] <!-- c -->\n- C");
    assert_edits(&comment, &Task(2), &keyed("# R\n## <!-- c -->\n- C"));
}

// 名前のない番号付きのタスクも外せて、記号は字で残る
#[test]
fn a_nameless_numbered_task_can_be_unmarked() {
    for (body, expected) in [
        ("1. [x] #tag\n2. Z", "1. \\[x] #tag\n2. Z"),
        ("1. [x] %g\n2. Z", "1. \\[x] %g\n2. Z"),
        ("1. [x] $i\n2. Z", "1. \\[x] $i\n2. Z"),
        ("1. [x] #t %g\n2. Z", "1. \\[x] #t %g\n2. Z"),
        ("1. [ ] \n2. Z", "1. \\[ ]\n2. Z"),
        ("1. [x]   \n2. Z", "1. \\[x]\n2. Z"),
        ("1. [-] \n2. Z", "1. \\[-]\n2. Z"),
        ("- 1. [ ] \n- P", "- 1. \\[ ]\n- P"),
    ] {
        let source = keyed(&format!("# R\n{body}"));
        assert!(can_toggle(&source, 2), "{source:?}");
        assert_edits(&source, &Task(2), &keyed(&format!("# R\n{expected}")));
    }
    // 記号のあとがタブでも、同じ
    for (source, expected) in [
        (
            "# R\n- [-]\t<!-- c -->\n  B\n- Z",
            "# R\n- \\[-]\t<!-- c -->\n  B\n- Z",
        ),
        (
            "# R\n1. [ ]\t<!-- c -->\n   B\n\n2. Z",
            "# R\n1. \\[ ]\t<!-- c -->\n   B\n\n2. Z",
        ),
        (
            "# R\n## [-]\t<!-- c -->\n- C\n## Z",
            "# R\n## \\[-]\t<!-- c -->\n- C\n## Z",
        ),
        (
            "---\nmarkdag: {}\n---\n# R\n1. [-]\t<!-- markdag: fold -->\n   B\n2. Z",
            "---\nmarkdag: {}\n---\n# R\n1. \\[-]\t<!-- markdag: fold -->\n   B\n2. Z",
        ),
    ] {
        assert!(can_toggle(source, 2), "{source:?}");
        assert_edits(source, &Task(2), expected);
    }
    let source = keyed("# R\n1. [x] #tag\n2. [x] Task");
    assert_eq!(
        run(&source, &op_of(&source, "toggleTaskMark", &[2, 3])),
        keyed("# R\n1. \\[x] #tag\n2. Task")
    );
}

// 名前のないタスクは、記号のあとの空白がなくなると字に読まれるので、印を外しても動かしても空白を残す
#[test]
fn a_nameless_task_stays_a_task_without_its_marks() {
    for (body, kind, expected) in [
        ("- [x] #t\n- Z", "removeTag", "- [x] \n- Z"),
        ("1. [x] #t\n2. Z", "removeTag", "1. [x] \n2. Z"),
        ("## [x] #t\n- C", "removeTag", "## [x] \n- C"),
        ("- [x] #t\t\r\n- Z", "removeTag", "- [x] \r\n- Z"),
        ("- [x] %g\n- Z", "ungroup", "- [x] \n- Z"),
        // 字とリンクの `[x]` には、空白を足さない
        ("- \\[x] #t\n- Z", "removeTag", "- \\[x]\n- Z"),
        (
            "- [x][] #t\n- Z\n\n[x]: /u",
            "removeTag",
            "- [x][]\n- Z\n\n[x]: /u",
        ),
    ] {
        let source = keyed(&format!("# R\n{body}"));
        let written = run(&source, &op_of(&source, kind, &[2]));
        assert_eq!(written, keyed(&format!("# R\n{expected}")));
        assert_eq!(outline(&written), outline(&source));
    }
    for (source, op, expected) in [
        ("# R\n- [ ] \n- P", Move(2, 3), "# R\n- P\n    - [ ] "),
        ("# R\n- P\n- [ ] ", Move(3, 2), "# R\n- P\n    - [ ] "),
        (
            "# R\n- P\n## [x] \n- C",
            Move(3, 2),
            "# R\n- P\n    - [x] \n      - C",
        ),
    ] {
        for (source, expected) in [
            (source.to_string(), expected.to_string()),
            (keyed(source), keyed(expected)),
        ] {
            assert_edits(&source, &op, &expected);
            assert!(nodes(&expected)[2].task.is_some());
        }
    }
    // 参照の定義のすぐ下の、下線の見出しのタスク
    assert_edits(
        &keyed("# R\n\n[r]: /url\n[x] \n---\n- [B][r]"),
        &Tag(2),
        &keyed("# R\n\n[r]: /url\n## [x] #k\n- [B][r]"),
    );
}

// タスクの記号や定義の形の字がリンクなら、リンクのまま残る形で書く
#[test]
fn links_shaped_like_a_box_or_a_definition_stay_links() {
    for (name, body) in [("[x]", "- [x]"), ("[X]", "- [X]")] {
        let source = keyed(&format!("# R\n{body}\n- Z\n\n[x]: /one"));
        for (op, mark) in [(Tag(2), "#k"), (Group(2), "%group1")] {
            let written = edited(&source, &op);
            assert!(
                written.contains(&format!("\n- {name}[] {mark}\n")),
                "{written:?}"
            );
            assert_eq!(links(&written), ["/one"], "{written:?}");
            assert!(nodes(&written)[1].task.is_none(), "{written:?}");
        }
    }
    for front in ["", KEYED] {
        assert_edits(
            &format!("{front}# R\n- [ ] [api]: Review\n- Z\n\n[api]: /url"),
            &Task(2),
            &format!("{front}# R\n- [api]\\: Review\n- Z\n\n[api]: /url"),
        );
        assert_edits(
            &format!("{front}# R\n- [ ] [api]: Review\n- Z"),
            &Task(2),
            &format!("{front}# R\n- \\[api]: Review\n- Z"),
        );
    }
}

// 印のあとにタブや空白が続く、字下げのコードと名前のない項目
#[test]
fn tabs_and_spaces_after_a_marker_keep_their_width() {
    for (source, op, expected) in [
        (
            "# R\n-\t\tfoo\n- Z",
            Rename(2, "New"),
            "# R\n- New\n\n        foo\n- Z".to_string(),
        ),
        (
            "# R\n1.\t\tfoo\n2. Z",
            Rename(2, "New"),
            "# R\n1. New\n\n        foo\n2. Z".to_string(),
        ),
        (
            "# R\n-     \tfoo\n- Z",
            Rename(2, "New"),
            "# R\n- New\n\n      \tfoo\n- Z".to_string(),
        ),
        (
            "# R\n-\t\n      B\n- Z",
            Rename(2, "New"),
            "# R\n- New\n\n      B\n- Z".to_string(),
        ),
        (
            "# R\n-\t\tfoo\n- Z",
            Tag(3),
            with_key("# R\n-\n        foo\n- Z #k"),
        ),
        (
            "# R\n-     \tfoo\n- Z",
            Tag(3),
            with_key("# R\n-\n      \tfoo\n- Z #k"),
        ),
    ] {
        let written = edited(source, &op);
        assert_eq!(written, expected, "{source:?}");
        assert_eq!(codes(&written), codes(source), "{written:?}");
    }
    assert_edits("# R\n-     \n- Z", &Rename(2, "New"), "# R\n- New\n- Z");
    // 項目の外のコードは、名前を書いた項目の中に入らない
    let source = "# R\n-     \n\n      x\n- Z";
    let written = edited(source, &Rename(2, "New"));
    assert_eq!(written, "# R\n- New\n\n```\n  x\n```\n- Z");
    assert_eq!(codes(&written), codes(source));
}

// 印の行のすぐ下から、字下げを省いて書いた表も、キーを足して表のまま残る
#[test]
fn adding_the_key_keeps_a_table_with_a_lazy_head() {
    for head in ["| A |", "A"] {
        let source = format!("# R\n- %g\n{head}\n  |-|\n  |v|\n- Z");
        let expected = with_key(&format!("# R\n- %g\n  {head}\n  |-|\n  |v|\n- Z #k"));
        assert_edits(&source, &Tag(3), &expected);
        for text in [source, expected] {
            assert!(nodes(&text)[1].html.contains("<td>v</td>"), "{text:?}");
        }
    }
}

// 詳細の中のリストに書いた参照の定義も、詳細を替えたり消したりしたあとに効き続ける
#[test]
fn definitions_in_a_list_of_the_details_stay_in_use() {
    for quote in [
        "  > - [r]: /one\n",
        "  > 1. [r]: /one\n",
        "  > - - [r]: /one\n",
        "  > - a\n  > - [r]: /one\n",
        "  > - [r]: /one\n  >\n  >   x\n",
    ] {
        let source = keyed(&format!("# R\n- A\n{quote}- [L][r]"));
        assert_edits(
            &source,
            &Details(2, "New"),
            &keyed("# R\n- A\n    > New\n\n  [r]: /one\n- [L][r]"),
        );
        assert_edits(
            &source,
            &Details(2, ""),
            &keyed("# R\n- A\n\n  [r]: /one\n- [L][r]"),
        );
    }
    let source = keyed("# R\n## A\n> - [r]: /one\n\n## [L][r]");
    assert_edits(
        &source,
        &Details(2, "New"),
        &keyed("# R\n## A\n> New\n\n[r]: /one\n\n## [L][r]"),
    );
    assert_edits(
        &source,
        &Details(2, ""),
        &keyed("# R\n## A\n\n[r]: /one\n\n## [L][r]"),
    );
}

// 参照の定義のすぐ下の下線の見出しが名前の項目は、名前の変更でその字が替わり、下線の行がなくなる
#[test]
fn a_heading_named_below_a_definition_is_replaced_by_the_new_name() {
    for (heading, name, expected) in [
        ("A\n  ---", "A", "New"),
        ("A\n  ===", "A", "New"),
        ("[ ] A\n  ---", "[ ] A", "New"),
        ("<b>C</b>\n  ---", "<b>C</b>", "New"),
        ("A\n  B\n  ---", "A", "New\n  B"),
        ("A\n  ===\n  B", "A", "New\n\n  B"),
        ("A\n  ---\n  - C", "A", "New\n  - C"),
    ] {
        for front in ["", KEYED] {
            let source = format!("{front}# R\n- [r]: /u\n  {heading}\n- [Z][r]");
            let written = format!("{front}# R\n- [r]: /u\n  {expected}\n- [Z][r]");
            assert_eq!(label(&source, 2), name, "{source:?}");
            assert_edits(&source, &Rename(2, "New"), &written);
            assert_eq!(links(&written), ["/u"]);
            // 入力の初めの値のまま決めたら、変えない
            let same = json!({ "kind": "renameNode", "node": target(&source, 2), "label": name });
            assert_eq!(reason_of(&source, &same), "same-name", "{source:?}");
        }
    }
}

// 名前の変更でブロックを残すのは、ブロックとして読まれるとき (キーのない文書) だけ。キーのある文書では、1 行目は名前の字なので替わる
#[test]
fn renaming_keeps_a_block_only_where_it_is_read_as_one() {
    for (item, kept, replaced) in [
        (
            "- ~~~js\n  x\n  ~~~",
            "- New\n  ~~~js\n  x\n  ~~~",
            "- New\n  x\n  ~~~",
        ),
        ("-     print(1)", "- New\n\n      print(1)", "-     New"),
        (
            "- | a | b |\n  | - | - |\n  | 1 | 2 |",
            "- New\n  | a | b |\n  | - | - |\n  | 1 | 2 |",
            "- New\n  | - | - |\n  | 1 | 2 |",
        ),
        (
            "- <div>\n  B\n  </div>",
            "- New\n  <div>\n  B\n  </div>",
            "- New\n  B\n  </div>",
        ),
    ] {
        assert_edits(
            &format!("# R\n{item}\n- Z"),
            &Rename(2, "New"),
            &format!("# R\n{kept}\n- Z"),
        );
        assert_edits(
            &keyed(&format!("# R\n{item}\n- Z")),
            &Rename(2, "New"),
            &keyed(&format!("# R\n{replaced}\n- Z")),
        );
    }
}

// 印だけの行の最後の印を外しても、空行をはさんだ中身が項目から外れない
#[test]
fn removing_the_last_mark_keeps_the_content_below_a_blank_line() {
    for (item, kind, expected) in [
        ("- #t\n\n  P", "removeTag", "-\n  P"),
        ("- #t\n\n\n  P", "removeTag", "-\n  P"),
        ("1. #t\n\n   P", "removeTag", "1.\n   P"),
        ("- #t\n\n  > 注", "removeTag", "-\n  > 注"),
        ("- #t\n\n  P\n\n  - C", "removeTag", "-\n  P\n\n  - C"),
        (
            "- #t\n\n  ```\n  c\n  ```",
            "removeTag",
            "-\n  ```\n  c\n  ```",
        ),
        ("- #t %h\n\n  P", "removeTag", "- %h\n\n  P"),
        ("- %g\n\n  P", "ungroup", "-\n  P"),
        ("- 1. %g\n  B", "ungroup", "- 1.\n     B"),
        ("- %g\n\n  P\n- %g\n\n  Q", "ungroup", "-\n  P\n-\n  Q"),
    ] {
        let source = keyed(&format!("# R\n{item}\n- Z"));
        let written = run(&source, &op_of(&source, kind, &[2]));
        assert_eq!(written, keyed(&format!("# R\n{expected}\n- Z")));
        assert_eq!(outline(&written), outline(&source));
    }
}

// 印だけの行の下の空白だけの行は、字下げがずれると項目を終わらせるので、動かすときに詰める。印だけの項目の中身の桁は、印のあとの
// 空白の幅によらず印の 1 つあと
#[test]
fn an_item_with_a_line_of_spaces_below_its_marker_moves_with_its_content() {
    for (body, op, expected) in [
        ("-\n  \n  B\n- Z\n", Move(2, 3), "- Z\n\n    -\n      B\n"),
        ("-\t\n  B\n- Z\n", Move(2, 3), "- Z\n\n    -\n      B\n"),
        (
            "-\t\n      B\n- Z\n",
            Move(2, 3),
            "- Z\n\n    -\n          B\n",
        ),
        (
            "- A\n  - C\n  -\n    \n    B\n- Z\n",
            Move(2, 5),
            "- Z\n  - A\n    - C\n    -\n      B\n",
        ),
    ] {
        for front in ["", KEYED] {
            assert_edits(
                &format!("{front}# R\n{body}"),
                &op,
                &format!("{front}# R\n{expected}"),
            );
        }
    }
}
