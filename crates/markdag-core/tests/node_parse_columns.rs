// 解析器が字や行を取り除いて読む所で、原文の位置がずれないことを、公開の関数の出力 (HTML、名前、診断の位置) だけで確かめる。
// - 表のセルと、表のすぐ上に続く段落の `\|`
// - リンクの参照の定義のすぐ下の文字
// - 文字として出すために書き換えて読む、項目の 1 行目のブロックの書き始め
// 期待する桁は手で数えず、原文の行の中で `:alias:` を書いた位置から出す。
use indexmap::IndexMap;
use markdag_core::native::diagnose;
use markdag_core::parse::parse_document;
use markdag_core::types::Diagnostic;

const ICONS: &str = "---\nmarkdag:\n    icons:\n        gh: simple-icons:github\n---\n\n";
const NO_ICONS: &str = "---\nmarkdag:\n    tags: {}\n---\n\n";

// 印の要素を {alias} に縮め、行の範囲の属性を取った HTML
fn plain(html: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    while let Some((before, after)) = rest.split_once("<span class=\"mdag-icon\" data-icon=\"") {
        let (alias, after) = after.split_once("\">").expect("印の始まり");
        let (_, after) = after.split_once("</span>").expect("印の終わり");
        out.push_str(&format!("{before}{{{alias}}}"));
        rest = after;
    }
    out.push_str(rest);
    let mut kept = String::new();
    let mut rest = out.as_str();
    while let Some((before, after)) = rest.split_once(" data-lines=\"") {
        kept.push_str(before);
        rest = after.split_once('"').map_or("", |(_, after)| after);
    }
    kept.push_str(rest);
    kept
}

fn html_of(source: &str) -> String {
    let nodes = parse_document(source).nodes;
    let html = nodes.iter().map(|node| plain(&node.html));
    html.collect::<Vec<_>>().join("\n")
}

fn names_of(source: &str) -> Vec<String> {
    let nodes = parse_document(source).nodes;
    nodes.into_iter().map(|node| node.ref_text).collect()
}

fn found(source: &str, code: &str) -> Vec<Diagnostic> {
    let all = diagnose(source, IndexMap::new());
    all.into_iter().filter(|item| item.code == code).collect()
}

// icon-unknown の (行, 桁, その位置に書いてある字)
fn unknown(source: &str) -> Vec<(u32, u32, String)> {
    let lines: Vec<&str> = source.split('\n').collect();
    found(source, "icon-unknown")
        .iter()
        .map(|item| {
            let at = item.at.as_ref().expect("位置がある");
            let line = lines.get(at.line as usize - 1).copied().unwrap_or_default();
            let text = line.chars().skip(at.column as usize - 1);
            (at.line, at.column, text.take(at.length as usize).collect())
        })
        .collect()
}

// 原文に書いた、定義のない `:zN:` の全部。どれも印になり、警告がその位置を指す
#[track_caller]
fn assert_every_icon_is_found(source: &str) {
    let mut written = Vec::new();
    for (index, line) in source.split('\n').enumerate() {
        for (byte, _) in line.match_indices(":z") {
            let end = line[byte + 1..].find(':').expect("閉じの :") + byte + 2;
            let column = line[..byte].chars().count() as u32 + 1;
            written.push((index as u32 + 1, column, line[byte..end].to_string()));
        }
    }
    assert!(!written.is_empty(), "{source}");
    assert_eq!(unknown(source), written, "{source}\n{}", html_of(source));
}

// ---- 表のすぐ上の段落 ----

#[test]
fn text_right_above_a_table_reads_the_same_as_text_apart_from_it() {
    let table = |indent: &str| {
        ["| a | b |", "| --- | --- |", "| x | y |"]
            .map(|row| format!("{indent}{row}\n"))
            .concat()
    };
    type Place = fn(&str, &str, &dyn Fn(&str) -> String) -> String;
    let places: [Place; 4] = [
        |text, gap, table| format!("# R\n\n- {text}\n{gap}{}", table("  ")),
        |text, gap, table| format!("# R\n\n- 項目\n\n    {text}\n{gap}{}", table("    ")),
        |text, gap, table| format!("# R\n\n## 見出し\n\n{text}\n{gap}{}", table("")),
        |text, gap, table| {
            let gap = if gap.is_empty() { "" } else { "    >\n" };
            format!("# R\n\n- 項目\n    > {text}\n{gap}{}", table("    > "))
        },
    ];
    for place in places {
        for text in [
            r"案 A \| B :za:",
            r"案 A \| **B** :za: 後",
            r"案 A | B :za:",
            r"\| \| **い** \|:za:\| あ \\\| :zb:",
            r"案 \\| :za: \| :zb:",
            r"案 \| [手順](file:///a.txt) を見る :za:",
            r"案 \| ![b](javascript:x) <javascript:y> :za:",
        ] {
            for head in [ICONS, NO_ICONS] {
                let near = format!("{head}{}", place(text, "", &table));
                let far = format!("{head}{}", place(text, "\n", &table));
                let above = |source: &str| {
                    let html = html_of(source);
                    // 空行をはさんだ項目は <p> で包まれる
                    let html = html.split("<table>").next().unwrap_or_default();
                    html.replace("<p>", "")
                        .replace("</p>", "")
                        .replace('\n', "")
                };
                assert_eq!(above(&near), above(&far), "{near}");
                assert_eq!(names_of(&near)[1], names_of(&far)[1], "{near}");
            }
            assert_every_icon_is_found(&format!("{ICONS}{}", place(text, "", &table)));
        }
    }
}

// 行ごとに `\|` の数と字下げが違っても、どの行の印も読む
#[test]
fn every_line_right_above_a_table_keeps_its_own_columns() {
    for source in [
        "# R\n\n- 項目\n\n  あ \\| い :za:\n    う \\| え \\| :zb: お\n  か \\\\| :zc: \\| `p \\| q` :zd:\n  | a |\n  | - |\n",
        "# R\n\n- あ \\| :za:\n  い \\| \\| :zb:\n  | \\| :zc: | \\| b :zd: |\n  | - | - |\n  | \\| c | \\| \\| :ze: |\n",
        "# R\n\n> あ \\| :za:\n>   い \\| :zb:\n> | a |\n> | - |\n\n- 項目\n  > あ \\| :zc:\n  >   い \\| \\| :zd:\n  > | a |\n  > | - |\n",
    ] {
        let source = format!("{ICONS}{source}");
        // 見出しの下の引用は図に出ないので、項目の中の分だけを見る
        let source = source.replace("> あ \\| :za:\n>   い \\| :zb:\n> | a |\n> | - |\n\n", "");
        assert_every_icon_is_found(&source);
    }
}

// 名前が変わらないので、名前で指した線も残る
#[test]
fn a_name_right_above_a_table_is_found_by_relations() {
    let head = ICONS.replace(
        "---\n\n",
        "    relations:\n        chain:\n            - 案 A | B --> 次\n---\n\n",
    );
    for gap in ["", "\n"] {
        let source =
            format!("{head}# R\n\n- 案 A \\| B :gh:\n{gap}  | a | b |\n  | --- | --- |\n- 次\n");
        assert_eq!(names_of(&source), ["R", "案 A | B", "次"]);
        let codes: Vec<String> = diagnose(&source, IndexMap::new())
            .into_iter()
            .map(|item| item.code)
            .collect();
        assert!(codes.iter().all(|code| code != "ref-prefix"), "{codes:?}");
    }
}

// ---- 表のセル ----

fn table_with(head: &str, cell: &str) -> String {
    format!(
        "{head}# R\n\n- 表\n\n    | a | b |\n    | --- | --- |\n    | x | {cell} |\n     | {cell} | x |\n"
    )
}

// `\|` のあるセルは、同じ字を文字参照で書いたセルと同じに出る
#[test]
fn cells_with_an_escaped_pipe_read_like_cells_without_it() {
    for cell in [
        // 拒まれるリンク、画像、自動リンクの文字
        r"a \| [手順](file:///Users/me/a.txt) を見る",
        r"a \| [b](javascript:x) z",
        r"a \| \| [b](javascript:x) z",
        r"[b \| c](javascript:x) z",
        r"[b \| **c \| d**](javascript:x) \| z",
        r"[](javascript:x) \| ![](javascript:y) z",
        r"a \| <javascript:x> z",
        r"a \| ![b](javascript:x) z",
        // 端の全角の空白と NBSP
        "a \\| b\u{3000}",
        "あ \\| い\u{3000}",
        "\u{3000}あ \\| い",
        "a \\| \\| \\| b\u{3000}\u{3000}",
        "\u{3000}\\| b \\|\u{3000}",
        "a \\| b\u{a0}",
    ] {
        for head in [NO_ICONS, ICONS] {
            assert_eq!(
                html_of(&table_with(head, cell)),
                html_of(&table_with(head, &cell.replace(r"\|", "&#124;"))),
                "{cell}"
            );
        }
    }
    // 拒まれた URL の中の `\|` も、セルの字として `|` になる
    let html = html_of(&table_with(NO_ICONS, r"あ \| [b](javascript:x\|y\|z) 終"));
    assert!(
        html.contains("<td>あ | [b](javascript:x|y|z) 終</td>"),
        "{html}"
    );
}

// ---- 参照の定義 ----

#[test]
fn text_right_below_a_definition_keeps_its_columns() {
    for definition in [
        "[x]: <u>",
        "[x]:\n{}<https://e.com/a b> '題'",
        "[x]: /u",
        "[x]: /u\n{}\"題\"",
        "[x]:\n{}/u",
        "[x]: /u\n{}[y]: /v",
        "[x]: /u \"題\n{}二\"",
    ] {
        for text in [
            "文 :za: 後",
            "文 :za: [b](javascript:x) :zb:\n{}二 \\| :zc: <javascript:y> :zd:",
            "**文** [x] :za:\n{}  二 :zb:\n{}   三 ![b](file:///a) :zc:",
        ] {
            for (first, next) in [
                ("- 項目\n\n    ", "    "),
                ("- 項目\n    > ", "    > "),
                ("- 項目\n    >   ", "    >  "),
                ("1. 項目\n\n   - 子\n     > ", "     > "),
                ("- ", "  "),
                ("- ", "   "),
                ("-\t", "\t"),
            ] {
                let body = |between: &str| {
                    let text = format!("{definition}\n{between}{{}}{text}");
                    format!("# R\n\n{first}{}\n", text.replace("{}", next))
                };
                let near = format!("{ICONS}{}", body(""));
                assert_every_icon_is_found(&near);
                // 定義との間に空行をはさんだものと、同じ字になる
                let far = format!("{ICONS}{}", body(&format!("{}\n", next.trim_end())));
                let text = |source: &str| {
                    let html = html_of(source).replace("<p>", "").replace("</p>", "");
                    html.replace('\n', "")
                };
                if !first.trim_end().ends_with('-') {
                    assert_eq!(text(&near), text(&far), "{near}");
                }
            }
        }
    }
}

// 引用や項目の印を書かずに続けた行は、字下げの数え方が違う
#[test]
fn lines_that_continue_without_their_marks_keep_their_columns() {
    for body in [
        "- 項目\n  > [x]: /u\n 文 :za: 後\n  二 :zb: [b](javascript:x) 終 :zc:\n",
        "- 項目\n  > [x]: /u\n  > 文 :za: 後\n二 :zb: [b](javascript:x) 終 :zc:\n",
        "- 項目\n\n  > > [x]: /u\n  > 文 :za:\n  >   二 :zb:\n",
        "- 項目\n\n    [x]: /u\n 文 :za:\n  二 :zb:\n",
        // 空白を残して読まれる続きの行は、定義の形でも定義にならない
        "- 項目\n  > [x]: /u\n [y]: /v :za:\n  > 文 :zb: 後\n",
        // タブの途中から読む行
        "- 項目\n  > [x]: /u\n\t文 :za: 後\n  > 二 :zb: [b](javascript:x) 終 :zc:\n",
        "- 項目\n  > 頭\n\t文 :za: 後\n\t\t二 :zb: [b](javascript:x) 終 :zc:\n",
        "- 項目\n  > 頭\n\t文 \\| :za: 後\n  > | a |\n  > | - |\n",
    ] {
        let source = format!("{ICONS}# R\n\n{body}");
        assert_every_icon_is_found(&source);
        let html = html_of(&source);
        assert!(
            !body.contains("[b]") || html.contains("[b](javascript:x) 終"),
            "{html}"
        );
    }
}

#[test]
fn headings_below_a_definition_keep_their_columns() {
    for underline in ["===", "---"] {
        for mark in ["", "[ ] ", "[x] "] {
            let source = format!(
                "{ICONS}# R\n\n[x]: /u\n{mark}見 :za: 出\n**二** :zb: [b](javascript:x)\n{underline}\n"
            );
            assert_every_icon_is_found(&source);
            assert!(html_of(&source).contains("[b](javascript:x)"), "{source}");
        }
    }
}

// 定義のすぐ下の文字のさらにすぐ下に表があると、解析器は定義を取り除かず、文字のまま段落に残す
#[test]
fn a_definition_in_the_text_right_above_a_table_stays_as_text() {
    for (first, next) in [
        ("- 項目\n\n  ", "  "),
        ("- 項目\n  > ", "  > "),
        ("- ", "  "),
    ] {
        let source = format!(
            "{ICONS}# R\n\n{first}[x]: /u\n{next}文 \\| :za: [b](javascript:x)\n{next}| a |\n{next}| - |\n"
        );
        assert_every_icon_is_found(&source);
        let html = html_of(&source);
        assert!(
            html.contains("[x]: /u<br>\n文 | {za} [b](javascript:x)"),
            "{html}"
        );
    }
    let nodes = parse_document("# R\n\n- [x]: /u\n  文\n  | a |\n  | - |\n").nodes;
    assert_eq!(nodes[1].ref_text, "[x]: /u");
}

// ---- 1 行目のブロックの書き始め ----

#[test]
fn icons_in_a_block_start_on_the_first_line_keep_their_columns() {
    for first in [
        "- :za: x",
        "- > :za: x",
        "- # :za: x",
        "- ## あ :za: x :zb:",
        "- * :za: x",
        "- 1. :za: x",
        "- *  * :za: x",
        "- ``` :za: x",
        "- ~~~~ :za: x",
        "-     :za: x",
        "-       あ :za: x",
        "- \t\t:za: x",
        "-\t\t あ :za: x",
        "-     \\# :za: x",
        "-     > :za: x",
        "- <div> :za:",
        "- > \\| :za: x \\\\ :zb:",
        "- あ | :za:\n  --- | ---\n  い | :zb:",
        "1. > :za: x",
        "- [ ] > :za:",
        "- - # :za: x\n  - ``` :zb:",
    ] {
        assert_every_icon_is_found(&format!("{ICONS}# R\n\n{first}\n"));
    }
}

// 名前がロゴか画像だけの項目のすぐ下に表やコードがあっても、その字は名前にならない
#[test]
fn names_of_only_a_logo_stay_empty_above_a_block() {
    for first in [":gh:", "![](https://e.com/a.png)"] {
        for block in ["  | a | b |\n  | --- | --- |\n", "  ```\n  code\n  ```\n"] {
            for gap in ["", "\n"] {
                let source = format!("{ICONS}# R\n\n- {first}\n{gap}{block}");
                assert_eq!(names_of(&source)[1], "", "{source}");
            }
        }
    }
}

// ---- 深すぎる入れ子 ----

#[test]
fn the_place_of_too_deep_nesting_does_not_shift() {
    let deep = format!("{}x{}", "![".repeat(520), "](u)".repeat(520));
    let distance = |body: &str| {
        let source = format!("{NO_ICONS}# R\n\n{body}\n");
        let lines: Vec<&str> = source.split('\n').collect();
        let (index, line) = (lines.iter().enumerate())
            .find(|(_, line)| line.contains("![!["))
            .expect("深い行");
        let items = found(&source, "nesting-too-deep");
        let at = items
            .first()
            .and_then(|item| item.at.as_ref())
            .expect("位置がある");
        assert_eq!(
            at.line as usize,
            index + 1,
            "{}",
            &body[..40.min(body.len())]
        );
        let start = line.split("![").next().unwrap_or_default().chars().count();
        at.column as usize - start
    };
    // 深さは入れ物 (項目、引用) も数えるので、同じ入れ物の中の、ずれない形と比べる
    let table = format!("| a | b |\n| - | - |\n| x | ab {deep} |");
    let item = format!("- {deep}");
    let quoted = format!("- 項目\n  > あ {deep}");
    for (body, straight) in [
        (
            format!("| a | b |\n| - | - |\n| x | a\\|\\|\\| {deep} |"),
            &table,
        ),
        (
            format!("| a | b |\n| - | - |\n   | x | あ {deep} |"),
            &table,
        ),
        (format!("| a \\| あ {deep} | b |\n| - | - |"), &table),
        (format!("あ \\| \\| {deep}\n| a | b |\n| - | - |"), &deep),
        (format!("あ\n  い \\| {deep}\n| a | b |\n| - | - |"), &deep),
        (format!("[x]: /u\nあ {deep}"), &deep),
        (format!("- 項目\n  > [x]: /u\n  >   あ {deep}"), &quoted),
        (format!("- 項目\n  > [x]: /u\n   あ {deep}"), &quoted),
        (format!("- > {deep}"), &item),
        (format!("-      {deep}"), &item),
    ] {
        let head: String = body.chars().take(40).collect();
        assert_eq!(distance(&body), distance(straight), "{head}");
    }
}

// 2 行にまたがる参照の定義や、折りたたみのコメントが前にあっても、警告はロゴの印の位置を指す
#[test]
fn icon_columns_after_a_definition_over_two_lines_or_a_fold_comment() {
    for (list, at) in [
        ("- [y]:\n===\n  Label :star:\n", (8, 9)),
        (
            "- [y]:\n  /x\n  Label :star: <!-- markdag: fold -->\n",
            (8, 9),
        ),
        ("1. Label <!-- markdag: fold --> :star:\n", (6, 33)),
        ("- a\n  b :star: <!-- markdag: fold --> %g\n", (7, 5)),
    ] {
        for gap in ["", "\n"] {
            let source =
                format!("---\nmarkdag:\n    icons: {{}}\n---\n# H\n{list}{gap}- [linked][y]\n");
            assert_eq!(
                unknown(&source),
                [(at.0, at.1, ":star:".to_string())],
                "{source}"
            );
        }
    }
}
