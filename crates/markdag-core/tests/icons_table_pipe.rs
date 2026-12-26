// テーブルのセルに `\|` (文字として書いた縦棒) があるときの、ロゴの印 (`:alias:`) の読み取りと診断の位置のテスト。
// 解析は、セルの中の `\|` の `\` を落としたあとの桁を返す。原文の桁に戻せているかを、公開の関数の出力 (HTML と icon-unknown) で見る。
// 期待する桁は手で数えず、原文の行の中で `:alias:` が書かれた位置から出す。
use indexmap::IndexMap;
use markdag_core::native::diagnose;
use markdag_core::parse::parse_document;

const ICONS_HEAD: &str = "---\nmarkdag:\n    icons:\n        gh: simple-icons:github\n---\n";
const PLAIN_HEAD: &str = "---\nmarkdag:\n    tags: {}\n---\n";

// (alias, 行, 桁, 長さ)
type Mark = (String, u32, u32, u32);

fn html_of(source: &str) -> String {
    parse_document(source)
        .nodes
        .iter()
        .map(|node| node.html.as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

fn cells_of(source: &str) -> Vec<String> {
    html_of(source)
        .split("<td>")
        .skip(1)
        .filter_map(|rest| rest.split("</td>").next())
        .map(str::to_string)
        .collect()
}

fn unknown_marks(source: &str) -> Vec<Mark> {
    diagnose(source, IndexMap::new())
        .into_iter()
        .filter(|item| item.code == "icon-unknown")
        .map(|item| {
            let at = item.at.expect("印の位置");
            let alias = item
                .message
                .split(':')
                .nth(1)
                .expect("印の名前")
                .to_string();
            (alias, at.line, at.column, at.length)
        })
        .collect()
}

// 原文に書いた `:alias:` の位置。同じ名前は 1 つの原文に 1 度だけ書く
fn written_marks(source: &str, aliases: &[&str]) -> Vec<Mark> {
    aliases
        .iter()
        .map(|alias| {
            let mark = format!(":{alias}:");
            assert_eq!(source.matches(&mark).count(), 1, "{mark} は 1 度だけ書く");
            let (index, line) = source
                .lines()
                .enumerate()
                .find(|(_, line)| line.contains(&mark))
                .expect("印のある行");
            let before = line.split(&mark).next().expect("印の前");
            (
                (*alias).to_string(),
                u32::try_from(index + 1).expect("行"),
                u32::try_from(before.chars().count() + 1).expect("桁"),
                u32::try_from(mark.chars().count()).expect("長さ"),
            )
        })
        .collect()
}

// `{alias}` を印の要素に置き換える
fn with_marks(expected: &str, aliases: &[&str]) -> String {
    aliases.iter().fold(expected.to_string(), |html, alias| {
        html.replace(
            &format!("{{{alias}}}"),
            &format!("<span class=\"mdag-icon\" data-icon=\"{alias}\">:{alias}:</span>"),
        )
    })
}

// 2 列目にセルを置いた表
fn table_with(head: &str, cell: &str) -> String {
    format!("{head}\n# R\n\n- 表\n\n    | a | b |\n    | --- | --- |\n    | x | {cell} |\n")
}

fn check_cell(cell: &str, expected: &str, aliases: &[&str]) {
    let source = table_with(ICONS_HEAD, cell);
    let cells = cells_of(&source);
    assert_eq!(
        cells,
        ["x".to_string(), with_marks(expected, aliases)],
        "{cell}"
    );
    assert_eq!(
        unknown_marks(&source),
        written_marks(&source, aliases),
        "{cell}"
    );
}

// ---- `\|` のあとの印 ----

#[test]
fn icons_table_pipe_reads_every_mark_in_the_reported_example() {
    let source = concat!(
        "---\n",
        "markdag:\n",
        "    icons:\n",
        "        gh: simple-icons:github\n",
        "---\n",
        "\n",
        "# ルート\n",
        "- 表\n",
        "\n",
        "    | a | c |\n",
        "    | --- | --- |\n",
        "    | :gh: 前 | x |\n",
        "    | p | q :gq: \\| r :gr: |\n",
    );
    assert_eq!(
        cells_of(source),
        [
            with_marks("{gh} 前", &["gh"]),
            "x".to_string(),
            "p".to_string(),
            with_marks("q {gq} | r {gr}", &["gq", "gr"]),
        ]
    );
    assert_eq!(
        unknown_marks(source),
        [("gq".to_string(), 13, 13, 4), ("gr".to_string(), 13, 23, 4)]
    );
}

#[test]
fn icons_table_pipe_at_the_start_of_the_cell() {
    check_cell(r"\| :gr:", "| {gr}", &["gr"]);
    check_cell(r"\| :gr: 後", "| {gr} 後", &["gr"]);
}

#[test]
fn icons_table_pipe_twice_with_multibyte_characters() {
    check_cell(r"あ \| い \| :gr: x", "あ | い | {gr} x", &["gr"]);
    check_cell(r"あ \| い \| :gr:", "あ | い | {gr}", &["gr"]);
    check_cell(
        r"あ \| :gq: い \| :gr: 後",
        "あ | {gq} い | {gr} 後",
        &["gq", "gr"],
    );
}

#[test]
fn icons_table_pipe_before_and_after_strong() {
    check_cell(
        r"a \| **:gr: b** \| :gq:",
        "a | <strong>{gr} b</strong> | {gq}",
        &["gr", "gq"],
    );
}

#[test]
fn icons_table_pipe_inside_code() {
    check_cell(r"`a \| b` :gr:", "<code>a | b</code> {gr}", &["gr"]);
}

#[test]
fn icons_table_pipe_inside_link_text() {
    check_cell(
        r"a \| [b \| :gr:](u) c",
        "a | <a href=\"u\">b | {gr}</a> c",
        &["gr"],
    );
}

#[test]
fn icons_table_pipe_starts_the_text_node() {
    check_cell(r"**b**\|:gr:", "<strong>b</strong>|{gr}", &["gr"]);
}

#[test]
fn icons_table_pipe_after_an_escaped_backslash() {
    check_cell(r"a \\\| :gr:", r"a \| {gr}", &["gr"]);
}

#[test]
fn icons_table_pipe_repeated_without_a_gap() {
    check_cell(r"\|\|:gr:", "||{gr}", &["gr"]);
    check_cell(r"\|\|\|:gr:\|\|:gq:", "|||{gr}||{gq}", &["gr", "gq"]);
}

// `\|` とほかの記法が交互に続くセル。ずれは `\|` の数だけ積み重なるので、後ろの印ほど大きく外れる
#[test]
fn icons_table_pipe_alternating_with_other_marks_many_times() {
    let names: Vec<String> = (0..200).map(|index| format!("m{index}")).collect();
    let aliases: Vec<&str> = names.iter().map(String::as_str).collect();
    let cell: Vec<String> = names
        .iter()
        .map(|name| format!(r"\| *あ* :{name}:"))
        .collect();
    let expected: Vec<String> = names
        .iter()
        .map(|name| format!("| <em>あ</em> {{{name}}}"))
        .collect();
    let source = table_with(ICONS_HEAD, &cell.join(" "));
    // セルが長いので、違いは最初の 1 つだけを出す
    let found = unknown_marks(&source);
    let written = written_marks(&source, &aliases);
    let differs = (0..found.len().max(written.len())).find(|&at| found.get(at) != written.get(at));
    assert_eq!(
        differs.map(|at| (found.get(at), written.get(at))),
        None,
        "左が結果、右が原文の位置"
    );
    assert!(
        cells_of(&source).last() == Some(&with_marks(&expected.join(" "), &aliases)),
        "セルの HTML が違う"
    );
}

// ---- 表の中の場所 ----

// ROW の行だけを差し替えて、同じ行の 2 つの印の位置を見る
fn check_place(source: &str) {
    let html = html_of(source);
    let aliases = ["gq", "gr"];
    for alias in aliases {
        assert!(
            html.contains(&with_marks(&format!("{{{alias}}}"), &aliases)),
            "{source}\n{html}"
        );
    }
    assert_eq!(
        unknown_marks(source),
        written_marks(source, &aliases),
        "{source}"
    );
}

#[test]
fn icons_table_pipe_in_the_heading_row() {
    check_place(&format!(
        "{ICONS_HEAD}\n# R\n\n- 表\n\n    | \\| :gq: 前 | あ \\| :gr: |\n    | --- | --- |\n    | x | y |\n"
    ));
}

#[test]
fn icons_table_pipe_in_the_first_column() {
    check_place(&format!(
        "{ICONS_HEAD}\n# R\n\n- 表\n\n    | a | b |\n    | --- | --- |\n    | あ \\| :gq: \\| :gr: 後 | y |\n"
    ));
}

#[test]
fn icons_table_pipe_in_a_row_without_the_leading_pipe() {
    check_place(&format!(
        "{ICONS_HEAD}\n# R\n\n- 表\n\n    a | b\n    --- | ---\n    あ \\| :gq: | \\| :gr: 後\n"
    ));
}

#[test]
fn icons_table_pipe_in_a_row_with_another_indent() {
    for indent in ["", " ", "   "] {
        check_place(&format!(
            "{ICONS_HEAD}\n# R\n\n段落\n\n  | a | b |\n  | --- | --- |\n{indent}| あ \\| :gq: | \\| :gr: 後 |\n"
        ));
    }
}

#[test]
fn icons_table_pipe_in_a_quote() {
    check_place(&format!(
        "{ICONS_HEAD}\n# R\n\n- 項目\n    > | a | b |\n    > | --- | --- |\n    >  | あ \\| :gq: | \\| :gr: 後 |\n"
    ));
}

// `\` で終わるセルの `\` は `\|` ではない。前の列の `\|` も、次の列の桁には効かない
#[test]
fn icons_table_pipe_after_a_cell_that_ends_with_a_backslash() {
    check_place(&format!(
        "{ICONS_HEAD}\n# R\n\n- 表\n\n    | a | b |\n    | --- | --- |\n    | \\| :gq: \\ | あ \\| :gr: |\n"
    ));
}

// ---- 変わらないこと ----

#[test]
fn icons_table_pipe_unchanged_escaped_backslash_before_a_pipe() {
    check_cell(r"\\| :gr:", r"\| {gr}", &["gr"]);
}

#[test]
fn icons_table_pipe_unchanged_cell_next_to_one_with_a_pipe() {
    let source = format!(
        "{ICONS_HEAD}\n# R\n\n- 表\n\n    | a | b | c |\n    | --- | --- | --- |\n    | あ :gq: | p \\| q | い :gr: 後 |\n"
    );
    assert_eq!(
        cells_of(&source),
        [
            with_marks("あ {gq}", &["gq"]),
            "p | q".to_string(),
            with_marks("い {gr} 後", &["gr"]),
        ]
    );
    assert_eq!(
        unknown_marks(&source),
        written_marks(&source, &["gq", "gr"])
    );
}

#[test]
fn icons_table_pipe_unchanged_escaped_colon_and_char_reference() {
    check_cell(r"a \|\:gh:", "a |:gh:", &[]);
    check_cell(r"a \|&#58;gh:", "a |:gh:", &[]);
}

#[test]
fn icons_table_pipe_unchanged_outside_a_table() {
    let source = format!("{ICONS_HEAD}\n# R\n\n- あ \\| :gq: \\| :gr: 後\n");
    assert!(html_of(&source).contains(&with_marks("あ | {gq} | {gr} 後", &["gq", "gr"])));
    assert_eq!(
        unknown_marks(&source),
        written_marks(&source, &["gq", "gr"])
    );
}

#[test]
fn icons_table_pipe_unchanged_without_icons() {
    for (cell, expected) in [
        (r"q :gq: \| r :gr:", "q :gq: | r :gr:"),
        (r"\| :gr: 後", "| :gr: 後"),
        (r"`a \| b` :gr:", "<code>a | b</code> :gr:"),
    ] {
        let source = table_with(PLAIN_HEAD, cell);
        assert_eq!(cells_of(&source), ["x", expected], "{cell}");
        assert_eq!(unknown_marks(&source), [], "{cell}");
    }
}
