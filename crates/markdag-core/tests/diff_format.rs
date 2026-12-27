// 差分の文字の出力。行の形を 1 つずつ、書いたとおりの文字で確かめる。
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use indexmap::IndexMap;
use markdag_core::diff::format::{format_diff, report};
use markdag_core::diff::types::{ContentPart, CountedDiff, DiffInput, Enclosure, Op, Side};
use markdag_core::diff::visible::{initial_visibility, visible_diff};
use markdag_core::diff::{Comparison, compare};
use markdag_core::model::util::JsValue;
use markdag_core::types::{OutlineNode, ParsedDocument};
use serde_json::{Value, json};
use unicode_normalization::UnicodeNormalization;

const M: &str = "---\nmarkdag: {}\n---\n";

fn input(source: &str) -> DiffInput {
    DiffInput {
        source: source.to_string(),
        ..DiffInput::default()
    }
}

fn text_of(comparison: &Comparison) -> String {
    let visibility = initial_visibility(&comparison.next);
    format_diff(
        comparison,
        &visible_diff(&CountedDiff::from(&comparison.diff), &visibility),
    )
}

fn written(base: &str, next: &str) -> String {
    text_of(&compare(&input(base), &input(next)))
}

// 件数の 2 行を除いた残り
fn body(text: &str) -> String {
    text.lines().skip(2).collect::<Vec<_>>().join("\n")
}

fn changes(base: &str, next: &str) -> String {
    body(&written(base, next))
}

fn styled(settings: &str, body: &str) -> String {
    let settings: String = settings
        .lines()
        .map(|line| format!("    {line}\n"))
        .collect();
    format!("---\nmarkdag:\n    direction: LR\n{settings}---\n{body}")
}

#[test]
fn the_example_reads_as_planned() {
    assert_eq!(
        written(
            include_str!("fixtures/diff/before.md"),
            include_str!("fixtures/diff/after.md")
        ),
        "\
追加 1 / 削除 1 / 変更 3 / 移動 0 / 線 +0 -0 / frontmatter 0
表示中の差分 5 件 / 隠れている差分 0 件
変更 #4 ボタンを作る (6 行目)
    タスク: doing → done
変更 #6 (旧 #7) 確認の処理を作る (10 行目)
    タスク: todo → doing
追加 #7 失敗を記録する (11 行目)
変更 #9 スマホでテストする (15 行目)
    名前: {+スマホで+}テストする
削除 (旧 #5) 色を決める (前の 7 行目)"
    );
}

#[test]
fn no_difference_is_one_line() {
    assert_eq!(written("# R\n\n- a\n", "# R\n\n- a\n"), "差分はありません");
    assert_eq!(
        written("# R\n\n- a\n", "# R\n\n* a\n"),
        "差分はありません (原文の文字は違いますが、図と設定に関わる所は同じです)"
    );
}

#[test]
fn every_kind_of_change_has_its_line() {
    let of = |settings: &str, base: &str, next: &str| {
        changes(&styled(settings, base), &styled(settings, next))
    };
    let one = |settings: &str, base: &str, next: &str| -> String {
        let text = of(settings, base, next);
        let (_, rest) = text.split_once('\n').expect("変化の行がある");
        rest.to_string()
    };
    assert_eq!(
        one(
            "",
            "# R\n\n- a\n  > 残る\n  > 前の行\n",
            "# R\n\n- a\n  > 残る\n  > 後の行\n"
        ),
        "    詳細:\n        - 前の行\n        + 後の行"
    );
    assert_eq!(
        one(
            "",
            "# R\n\n- a #urgent #estimate:2h\n",
            "# R\n\n- a #owner:alice #estimate:3h\n"
        ),
        "    タグ: +#owner:alice、-#urgent、#estimate:{+3h+}[-2h-]"
    );
    assert_eq!(
        one("", "# R\n\n- a #k:\"x y\",b\n", "# R\n\n- a #k:b,c\n"),
        "    タグ: #k:{+c+}[-\"x y\"-]"
    );
    assert_eq!(
        one("", "# R\n\n- a %api\n", "# R\n\n- a %ui\n"),
        "    グループ: +ui、-api"
    );
    assert_eq!(
        one("", "# R\n\n- a\n", "# R\n\n- **a**\n"),
        "    マイルストーン: なし → あり"
    );
    assert_eq!(
        one("", "# R\n\n- a $a\n", "# R\n\n- a $b\n"),
        "    $id: a → b"
    );
    assert_eq!(
        one("", "# R\n\n- a\n", "# R\n\n- a $b\n"),
        "    $id: なし → b"
    );
    assert_eq!(
        one("", "# R\n\n- 設計 $d\n", "# R\n\n## 設計 $d\n"),
        "    種類: 項目 → 見出し"
    );
    assert_eq!(
        one(
            "",
            "# R\n\n## a\n\n- x\n",
            "# R\n\n## a <!-- markdag: fold -->\n\n- x\n"
        ),
        "    折りたたみ: なし → このノード"
    );
    assert_eq!(
        one(
            "",
            "# R\n\n## a <!-- markdag: fold -->\n\n- x\n",
            "# R\n\n## a <!-- markdag: foldAll -->\n\n- x\n"
        ),
        "    折りたたみ: このノード → 配下もすべて"
    );
    assert_eq!(
        one("", "# R\n\n- **設計** する\n", "# R\n\n- *設計* する\n"),
        "    飾り: <strong>設計</strong> する → <em>設計</em> する"
    );
    assert_eq!(
        one("", "# R\n\n- a\n", "# R\n\n- [-] a\n"),
        "    タスク: なし → canceled"
    );
}

#[test]
fn logos_are_named_by_their_alias() {
    let with = |body: &str, svg: &str| DiffInput {
        logos: Some(
            [("./own.svg".to_string(), svg.to_string())]
                .into_iter()
                .collect(),
        ),
        ..input(&styled(
            "icons:\n  gh: logos:github\n  own: ./own.svg\ntags:\n  keys:\n    state: { type: string, icons: { ok: own } }",
            body,
        ))
    };
    let of = |base: &DiffInput, next: &DiffInput| body(&text_of(&compare(base, next)));
    let logo = "外のファイル logo ./own.svg の中身が変わった";
    assert_eq!(
        of(
            &with("# R\n\n- a :own: #state:ok\n", "<svg/>"),
            &with("# R\n\n- a :own: #state:ok\n", "<svg id='x'/>")
        ),
        format!(
            "変更 #2 a (13 行目)\n    ロゴ: own の絵が変わった\n    タグのロゴ: own の絵が変わった\n{logo}"
        )
    );
    let drawn = of(
        &with("# R\n\n- a :own:\n", "<svg/>"),
        &with("# R\n\n- a :own: :gh:\n", "<svg id='x'/>"),
    );
    assert!(
        drawn.contains("\n    ロゴ: +gh、own の絵が変わった\n"),
        "{drawn}"
    );
    let details = of(
        &with("# R\n\n- a\n  > x :own:\n", "<svg/>"),
        &with("# R\n\n- a\n  > x :own:\n", "<svg id='x'/>"),
    );
    assert!(
        details.contains("\n    詳細のロゴ: own の絵が変わった\n"),
        "{details}"
    );
}

#[test]
fn a_moved_node_names_both_places() {
    let base = "# R\n\n## 画面を作る\n\n- 確認する\n- a\n- b\n\n## 公開する\n\n- c\n- d\n";
    let next = "# R\n\n## 画面を作る\n\n- a\n- b\n\n## 公開する\n\n- c\n- d\n- 確認する\n";
    assert_eq!(
        changes(base, next),
        "移動 #8 (旧 #3) 確認する (12 行目)\n    場所: 「画面を作る」の下 → 「公開する」の下"
    );
    // 同じ親の中の並べ替えは、直前の兄弟で書く
    let sorted = "# R\n\n## 画面を作る\n\n- a\n- b\n- 確認する\n\n## 公開する\n\n- c\n- d\n";
    assert_eq!(
        changes(base, sorted),
        "移動 #5 (旧 #3) 確認する (7 行目)\n    場所: 「画面を作る」の先頭 → 「b」の後ろ"
    );
    // 親がリストの入れ物なら、その上の見出しで書く
    let listed = "# R\n\n## A\n\n- a\n- b\n\n1. x\n2. y\n\n## B\n\n- m の話\n- c\n";
    let into = "# R\n\n## A\n\n- a\n- b\n- m の話\n\n1. x\n2. y\n\n## B\n\n- c\n";
    let text = changes(listed, into);
    assert!(text.ends_with("    場所: 「B」の下 → 「A」の下"), "{text}");
    let top = changes("- a\n- b\n  - 確認する\n", "- a\n- b\n- 確認する\n");
    assert!(top.ends_with("    場所: 「b」の下 → 一番上"), "{top}");
}

#[test]
fn longer_content_shows_only_the_lines_that_changed() {
    let base =
        "# R\n\n- 題 $t\n\n  続きの文\n\n  ```js\n  let a = 1;\n  let b = 2;\n  same();\n  ```\n";
    let next = "# R\n\n- 新しい題 $t\n\n  続きの文\n\n  ```ts\n  let a = 1;\n  let b = 3;\n  added();\n  same();\n  ```\n";
    assert_eq!(
        changes(&styled("", base), &styled("", next)),
        "\
変更 #2 新しい題 (7 行目)
    名前: {+新しい+}題
    中身:
        コードの言語: js → ts
        …
        let b = [-2-]{+3+};
        {+added();+}"
    );
    let table = |cell: &str| format!("# R\n\n| a | b |\n| - | - |\n| 1 | {cell} |\n| 3 | 4 |\n");
    assert_eq!(
        changes(&table("2"), &table("5")),
        "変更 #2 a b 1 5 3 4 (3 行目)\n    中身:\n        1 | [-2-]{+5+}"
    );
    // 切れ目だけの違いは、印を付ける文字がない
    let broken = changes("# R\n\n- a\n  b\n", "# R\n\n- a\n\n  b\n");
    assert!(
        broken.ends_with("    中身: 改行や段落の切れ目だけが違う"),
        "{broken}"
    );
}

// 空の行だけの詳細を足したとき・消したときも、行の増減が見える
#[test]
fn empty_details_are_written_as_an_empty_line() {
    let without = format!("{M}# R\n\n- 仕様\n");
    let with = format!("{without}  >\n");
    let line = "変更 #2 仕様 (6 行目)\n    詳細:\n        ";
    assert_eq!(changes(&without, &with), format!("{line}+"));
    assert_eq!(changes(&with, &without), format!("{line}-"));
}

// 表の、中身の題の下 (題と同じ行に書くものは、その文字だけ)
fn table_change(base: &str, next: &str) -> Vec<String> {
    let text = changes(&format!("# R\n\n{base}"), &format!("# R\n\n{next}"));
    let lines: Vec<&str> = text.lines().skip(1).collect();
    match lines[..] {
        ["    中身:", ref rows @ ..] => (rows.iter())
            .map(|row| row.strip_prefix("        ").expect("字下げ").to_string())
            .collect(),
        [one] => vec![one.strip_prefix("    中身: ").expect("中身").to_string()],
        _ => panic!("{text}"),
    }
}

fn table(columns: &[&str], rows: &[&[&str]]) -> String {
    let line = |cells: &[&str]| format!("| {} |\n", cells.join(" | "));
    let rows: String = rows.iter().map(|row| line(row)).collect();
    let rule = vec!["---"; columns.len()];
    format!("{}{}{rows}", line(columns), line(&rule))
}

// 文字のあるセルが別の列へ動いた行は、前の行と後の行を別々に書く
#[test]
fn a_row_with_a_moved_cell_is_written_twice() {
    let week = ["月曜", "火曜", "水曜"];
    let cases: [(&[&str], &[&str], &[&str]); 7] = [
        (
            &["検証する", ""],
            &["", "検証する"],
            &["- 検証する | ", "+  | 検証する"],
        ),
        // 文字も変わったもの。短い文字は、中身の差分ではセルの中身の入れ替わりになる
        (
            &["検証する", ""],
            &["", "検証した"],
            &["- 検証する | ", "+  | 検証した"],
        ),
        (
            &["画面の入力を検証する", "", ""],
            &["", "画面の入力を検証した", ""],
            &[
                "- 画面の入力を検証する |  | ",
                "+  | 画面の入力を検証した | ",
            ],
        ),
        (
            &["甲", "検証する", ""],
            &["甲", "", "検証した"],
            &["- 甲 | 検証する | ", "+ 甲 |  | 検証した"],
        ),
        // 前の列が消えて、後ろのセルが詰まったもの
        (
            &["1", "2", "3"],
            &["2", "3", "4"],
            &["- 1 | 2 | 3", "+ 2 | 3 | 4"],
        ),
        // セルの文字を 2 つに分けたもの
        (
            &["画面の入力 確認の記録", ""],
            &["画面の入力", "確認の記録"],
            &["- 画面の入力 確認の記録 | ", "+ 画面の入力 | 確認の記録"],
        ),
        // 文字のほかのもの
        (
            &["![図](a.png)", ""],
            &["", "![図](a.png)"],
            &["- ![図](a.png) | ", "+  | ![図](a.png)"],
        ),
    ];
    for (base, next, expected) in cases {
        let columns = &week[..base.len()];
        let around: &[&str] = &["前", "前", "前"][..base.len()];
        let written = |row: &[&str]| table(columns, &[around, row, around]);
        assert_eq!(
            table_change(&written(base), &written(next)),
            expected,
            "{base:?}"
        );
    }
}

// セルの中の縦棒は、列の区切りと見分けられるように、逆斜線を付けて書く
#[test]
fn bars_inside_cells_are_written_with_a_backslash() {
    let columns = ["入力", "出力"];
    let cases: [(&[&str], &[&str], &[&str]); 5] = [
        (
            &["string \\| number", "null"],
            &["string", "number \\| null"],
            &["- string \\| number | null", "+ string | number \\| null"],
        ),
        (
            &["string \\| number", "null"],
            &["string \\| number", "undefined"],
            &["string \\| number | [-null-]{+undefined+}"],
        ),
        (
            &["甲 \\| 乙", "null"],
            &["丙 \\|\\| 丁", "null"],
            &["[-甲-]{+丙+} \\|{+\\|+} [-乙-]{+丁+} | null"],
        ),
        (
            &["`a \\| b`", ""],
            &["", "`a \\| b`"],
            &["- a \\| b | ", "+  | a \\| b"],
        ),
        (
            &["![甲\\|乙](a.png)", "1"],
            &["![甲\\|乙](a.png)", "2"],
            &["![甲\\|乙](a.png) | [-1-]{+2+}"],
        ),
    ];
    for (base, next, expected) in cases {
        let of = |row: &[&str]| table(&columns, &[row]);
        assert_eq!(table_change(&of(base), &of(next)), expected, "{next:?}");
    }
    // 表でない所の縦棒は、そのまま
    let of = |end: &str| format!("- x\n\n  string | {end}\n");
    assert_eq!(
        table_change(&of("null"), &of("undefined")),
        ["string | [-null-]{+undefined+}"]
    );
}

// 文字のなくなった列と入った列のどれかが似ていれば、列の順が入れ替わっていても、前の行と後の行を別々に書く
#[test]
fn cells_that_cross_or_move_beside_a_removed_one_are_written_twice() {
    let columns = ["月", "火", "水", "木"];
    let cases: [(&[&str], &[&str], &[&str]); 5] = [
        (
            &["Auth", "Build", "", ""],
            &["", "", "BuildV2", "AuthV2"],
            &["- Auth | Build |  | ", "+  |  | BuildV2 | AuthV2"],
        ),
        (
            &["調査", "検証", ""],
            &["", "", "検証"],
            &["- 調査 | 検証 | ", "+  |  | 検証"],
        ),
        (
            &["検証", "", ""],
            &["", "調査", "検証"],
            &["- 検証 |  | ", "+  | 調査 | 検証"],
        ),
        // 似た組が 1 つもなければ、1 行のまま
        (
            &["調査", "設計", "", ""],
            &["", "", "公開", "監視"],
            &["[-調査-] | [-設計-] | {+公開+} | {+監視+}"],
        ),
        (
            &["甲", "乙", "丙", "丁"],
            &["乙", "甲", "丙", "丁"],
            &["[-甲-]{+乙+} | [-乙-]{+甲+} | 丙 | 丁"],
        ),
    ];
    for (base, next, expected) in cases {
        let columns = &columns[..base.len()];
        let around = &["朝会", "設計", "実装", "確認"][..base.len()];
        let of = |row: &[&str]| table(columns, &[around, row]);
        assert_eq!(table_change(&of(base), &of(next)), expected, "{next:?}");
    }
}

// 長いセルが並ぶ、列の多い行でも、列の組の数だけ文字を数え直さない
#[test]
fn many_columns_of_long_cells_are_written_quickly() {
    const COLUMNS: usize = 200;
    // 列ごとに違う文字だけでできた、似たものが 1 つもないセル
    let cell = |at: usize| -> String {
        let letters = (0..1_000u32).map(|step| 0x4e00 + at as u32 * 100 + step % 100);
        letters.filter_map(char::from_u32).collect()
    };
    let names: Vec<String> = (0..COLUMNS).map(|at| format!("c{at}")).collect();
    let names: Vec<&str> = names.iter().map(String::as_str).collect();
    let row = |filled: std::ops::Range<usize>, from: usize| -> String {
        let cells = (0..COLUMNS).map(|at| {
            let text = filled.contains(&at).then(|| cell(from + at));
            text.unwrap_or_default()
        });
        cells.collect::<Vec<_>>().join(" | ")
    };
    let half = COLUMNS / 2;
    let document = |row: String| {
        let table = format!("{}| {row} |\n", table(&names, &[]));
        let lines = table.lines().map(|line| format!("  {line}\n"));
        format!("# R\n\n- 表\n\n{}", lines.collect::<String>())
    };
    let (base, next) = (document(row(0..half, 0)), document(row(half..COLUMNS, 0)));
    // 列の組ごとに数え直すと、書く時間が比べる時間の何倍にもなる。ほかのプログラムで混んでいても同じように延びる 2 つの時間を
    // 比べ、片方だけが待たされたときのために、3 回まで測る
    let quick = (0..3).any(|_| {
        let started = std::time::Instant::now();
        let comparison = compare(&input(&base), &input(&next));
        let compared = started.elapsed();
        let started = std::time::Instant::now();
        let text = text_of(&comparison);
        assert_eq!(text.matches("[-").count(), half);
        assert_eq!(text.matches("{+").count(), half);
        started.elapsed() < compared * 2
    });
    assert!(quick);
}

// 変わった行と次の変わった行の間に、変わっていない行があれば、印の行を 1 つはさむ
#[test]
fn unchanged_lines_between_changes_leave_a_mark() {
    let item = |body: &str| {
        let lines = body.lines().map(|line| format!("  {line}\n"));
        format!("- 仕様\n{}", lines.collect::<String>())
    };
    let details = |lines: &[&str]| -> String {
        let lines = lines.iter().map(|line| format!("  > {line}\n"));
        format!("- 仕様\n{}", lines.collect::<String>())
    };
    let code = |lines: &[&str]| item(&format!("\n~~~sh\n{}\n~~~", lines.join("\n")));
    let paragraphs = |lines: &[&str]| item(&format!("\n{}", lines.join("\n\n")));
    let one = |lines: &[&str]| lines.iter().map(|line| line.to_string()).collect();
    let cases: Vec<(String, String, Vec<String>)> = vec![
        (
            details(&["- 一つ目", "- 二つ目", "- 三つ目"]),
            details(&["- 二つ目", "- 一つ目", "- 三つ目"]),
            one(&["- - 一つ目", "…", "+ - 一つ目"]),
        ),
        // 頭と終わりには入れない。間が何行でも 1 つ
        (
            details(&["頭", "甲", "a", "", "b", "乙", "終わり"]),
            details(&["頭", "丙", "a", "", "b", "丁", "終わり"]),
            one(&["- 甲", "+ 丙", "…", "- 乙", "+ 丁"]),
        ),
        (
            details(&["甲", "", "乙"]),
            details(&["", "乙", "甲"]),
            one(&["- 甲", "…", "+ 甲"]),
        ),
        (
            code(&["npm ci", "npm test"]),
            code(&["npm test", "npm ci"]),
            one(&["[-npm ci-]", "…", "{+npm ci+}"]),
        ),
        // 空の行も、変わっていない行
        (
            code(&["cd app", "", "exit"]),
            code(&["ls app", "", "quit"]),
            one(&["[-cd-]{+ls+} app", "…", "[-exit-]{+quit+}"]),
        ),
        (
            paragraphs(&["甲の話です", "間の話", "乙の話です"]),
            paragraphs(&["丙の話です", "間の話", "丁の話です"]),
            one(&["[-甲-]{+丙+}の話です", "…", "[-乙-]{+丁+}の話です"]),
        ),
        // <br> が 2 つ続く所の、文字のない行
        (
            "- x\n\n  Open old page<br><br>Close old page\n".to_string(),
            "- x\n\n  Open new page<br><br>Close new page\n".to_string(),
            one(&["Open [-old-]{+new+} page", "…", "Close [-old-]{+new+} page"]),
        ),
        (
            "- 手順\n  旧版<br><br>旧版\n".to_string(),
            "- 手順\n  新版<br><br>新版\n".to_string(),
            one(&["[-旧-]{+新+}版", "…", "[-旧-]{+新+}版"]),
        ),
        // 1 つの <br> と、足した <br> の間には、変わっていない行がない
        (
            "- 手順\n  旧版<br>旧版\n".to_string(),
            "- 手順\n  新版<br>新版\n".to_string(),
            one(&["[-旧-]{+新+}版", "[-旧-]{+新+}版"]),
        ),
        (
            "- 手順\n  Open old page<br>Close old page\n".to_string(),
            "- 手順\n  Open new page<br><br>Close new page\n".to_string(),
            one(&["Open [-old-]{+new+} page", "Close [-old-]{+new+} page"]),
        ),
        // 続いて変わった行の間には入れない
        (
            code(&["a 1", "b 1", "c"]),
            code(&["a 2", "b 2", "c"]),
            one(&["a [-1-]{+2+}", "b [-1-]{+2+}"]),
        ),
    ];
    for (base, next, expected) in cases {
        let text = changes(&format!("{M}# R\n\n{base}"), &format!("{M}# R\n\n{next}"));
        let lines = text.lines().skip(2);
        let lines: Vec<&str> = lines.map(|line| line.trim_start()).collect();
        assert_eq!(lines, expected, "{text}");
    }
    // 表の行。前の行と後の行を別々に書いた所と、文字のない行も同じ
    let rows = |column: &str, rows: [&str; 3]| {
        let rows: String = rows.iter().map(|row| format!("{row}\n")).collect();
        format!("{column}\n{rows}")
    };
    let two = "| 月曜の午前の予定 | 火曜の午後の予定 |\n| --- | --- |";
    assert_eq!(
        table_change(
            &rows(two, ["| 甲の話 | |", "| 間 | 間 |", "| 乙の話 | 1 |"]),
            &rows(two, ["| | 甲の話 |", "| 間 | 間 |", "| 乙の話 | 2 |"])
        ),
        ["- 甲の話 | ", "+  | 甲の話", "…", "乙の話 | [-1-]{+2+}"]
    );
    let single = "| 月曜の午前の予定 |\n| --- |";
    assert_eq!(
        table_change(
            &rows(single, ["| 甲の話 |", "| |", "| 乙の話 |"]),
            &rows(single, ["| 丙の話 |", "| |", "| 丁の話 |"])
        ),
        ["[-甲-]{+丙+}の話", "…", "[-乙-]{+丁+}の話"]
    );
}

// 行のないコードブロックを足したことと消したことが見分けられる
#[test]
fn empty_code_blocks_are_named() {
    let without = "- 仕様\n".to_string();
    let with = |language: &str, line: &str| format!("- 仕様\n\n  ~~~{language}\n{line}  ~~~\n");
    for (language, name) in [
        ("js", "空のコードブロック (js)"),
        ("", "空のコードブロック"),
    ] {
        let code = with(language, "");
        assert_eq!(table_change(&without, &code), [format!("+ {name}")]);
        assert_eq!(table_change(&code, &without), [format!("- {name}")]);
    }
    assert_eq!(
        table_change(&with("js", ""), &with("ts", "")),
        ["コードの言語: js → ts"]
    );
    assert_eq!(
        table_change(&with("", ""), &with("ts", "")),
        ["コードの言語: なし → ts"]
    );
    // 行が入ったもの
    assert_eq!(
        table_change(&with("js", ""), &with("js", "  run();\n")),
        ["{+run();+}"]
    );
    // 変わっていない空のコードブロックも、間にある行として数える
    let around = |first: &str, last: &str| {
        format!("- 仕様\n\n  {first}の話です\n\n  ~~~js\n  ~~~\n\n  {last}の話です\n")
    };
    assert_eq!(
        table_change(&around("甲", "乙"), &around("丙", "丁")),
        ["[-甲-]{+丙+}の話です", "…", "[-乙-]{+丁+}の話です"]
    );
}

#[test]
fn columns_and_rows_of_a_table_that_come_and_go() {
    let two = ["月曜", "火曜"];
    let plain = table(&two, &[&["検証する", "甲"], &["公開", "乙"]]);
    let cases: [(String, &[&str]); 13] = [
        // 値だけが変わった行と、行の追加・削除は、1 行の中に印を付ける。行の入れ替えは、動いた行の追加と削除になる
        (
            table(&two, &[&["検証した", "甲"], &["公開", "乙"]]),
            &["検証[-する-]{+した+} | 甲"],
        ),
        (
            table(&two, &[&["検証する", ""], &["公開", "乙"]]),
            &["検証する | [-甲-]"],
        ),
        (
            table(
                &two,
                &[&["検証する", "甲"], &["中止", "丙"], &["公開", "乙"]],
            ),
            &["{+中止+} | {+丙+}"],
        ),
        (table(&two, &[&["公開", "乙"]]), &["[-検証する-] | [-甲-]"]),
        (
            table(&two, &[&["公開", "乙"], &["検証する", "甲"]]),
            &["{+公開+} | {+乙+}", "…", "[-公開-] | [-乙-]"],
        ),
        // 最後の列
        (
            table(
                &["月曜", "火曜", "水曜"],
                &[&["検証する", "甲", ""], &["公開", "乙", ""]],
            ),
            &["月曜 | 火曜 | {+水曜+}"],
        ),
        (
            table(
                &["月曜", "火曜", "水曜"],
                &[&["検証する", "甲", ""], &["公開", "乙", "丙"]],
            ),
            &["月曜 | 火曜 | {+水曜+}", "…", "公開 | 乙 | {+丙+}"],
        ),
        (
            table(&["月曜"], &[&["検証する"], &["公開"]]),
            &["月曜 | [-火曜-]", "検証する | [-甲-]", "公開 | [-乙-]"],
        ),
        // 頭の列を足すと、ほかのセルは次の列へ動く
        (
            table(
                &["", "月曜", "火曜"],
                &[&["", "検証する", "甲"], &["", "公開", "乙"]],
            ),
            &[
                "- 月曜 | 火曜",
                "+  | 月曜 | 火曜",
                "- 検証する | 甲",
                "+  | 検証する | 甲",
                "- 公開 | 乙",
                "+  | 公開 | 乙",
            ],
        ),
        // 空のセルだけの増減
        (
            table(
                &["月曜", "火曜", ""],
                &[&["検証する", "甲", ""], &["公開", "乙", ""]],
            ),
            &["空のセルだけが違う"],
        ),
        (
            table(&two, &[&["検証する", "甲"], &["", ""], &["公開", "乙"]]),
            &["+ 空の行"],
        ),
        // 切れ目だけの違い
        (
            table(&two, &[&["検証<br>する", "甲"], &["公開", "乙"]]),
            &["改行や段落の切れ目だけが違う"],
        ),
        // セルの中の改行のあとでも、列の区切りは消えない
        (
            table(&two, &[&["検証<br>する", "丙"], &["公開", "乙"]]),
            &["検証 する | [-甲-]{+丙+}"],
        ),
    ];
    for (next, expected) in cases {
        assert_eq!(table_change(&plain, &next), expected, "{next}");
    }
    // 2 つの行の文字を 1 つの行にまとめたものと、分けたもの
    let apart = table(&two, &[&["検証する", ""], &["", "甲"]]);
    let joined = table(&two, &[&["検証する", "甲"]]);
    let (first, second, both) = ("検証する | ", " | 甲", "検証する | 甲");
    assert_eq!(
        table_change(&apart, &joined),
        [
            format!("- {first}"),
            format!("- {second}"),
            format!("+ {both}")
        ]
    );
    assert_eq!(
        table_change(&joined, &apart),
        [
            format!("- {both}"),
            format!("+ {first}"),
            format!("+ {second}")
        ]
    );
    // 表をやめて段落にしたもの
    let item = |body: &str| format!("- x\n\n{body}");
    assert_eq!(
        table_change(
            &item("  | 甲 | 乙 |\n  | --- | --- |\n"),
            &item("  甲\n\n  乙\n")
        ),
        ["- 甲 | 乙", "+ 甲", "+ 乙"]
    );
}

// 文字のない行の増減は、ほかの行が変わっていても、いなくても、その場所に書く
#[test]
fn blank_rows_that_come_and_go_are_written() {
    let results = |rows: &[&[&str]]| table(&["名前", "結果"], rows);
    let tasks = |rows: &[&[&str]]| table(&["項目", "担当"], rows);
    let single = |rows: &[&[&str]]| table(&["月曜の午前の予定"], rows);
    let cases: Vec<(String, String, Vec<&str>)> = vec![
        (
            results(&[&["login", "OK"], &["logout", "OK"]]),
            results(&[&["login", "NG"], &["", ""], &["logout", "NG"]]),
            vec!["login | [-OK-]{+NG+}", "+ 空の行", "logout | [-OK-]{+NG+}"],
        ),
        (
            results(&[&["login", "NG"], &["", ""], &["logout", "NG"]]),
            results(&[&["login", "OK"], &["logout", "OK"]]),
            vec!["login | [-NG-]{+OK+}", "- 空の行", "logout | [-NG-]{+OK+}"],
        ),
        (
            tasks(&[&["設計", "山田"], &["検証", "田中"]]),
            tasks(&[&["再設計", "山田"], &["", ""], &["検証", "田中"]]),
            vec!["{+再+}設計 | 山田", "+ 空の行"],
        ),
        (
            tasks(&[&["再設計", "山田"], &["", ""], &["検証", "田中"]]),
            tasks(&[&["設計", "山田"], &["検証", "田中"]]),
            vec!["[-再-]設計 | 山田", "- 空の行"],
        ),
        // 空の行だけの増減と、動いたもの
        (
            tasks(&[&["設計", "山田"], &["", ""], &["検証", "田中"]]),
            tasks(&[&["設計", "山田"], &["検証", "田中"]]),
            vec!["- 空の行"],
        ),
        (
            tasks(&[&["設計", "山田"], &["", ""], &["検証", "田中"]]),
            tasks(&[&["設計", "山田"], &["検証", "田中"], &["", ""]]),
            vec!["- 空の行", "…", "+ 空の行"],
        ),
        // 1 列の表
        (
            single(&[&["設計"], &["検証"]]),
            single(&[&["設計"], &[""], &["検証"]]),
            vec!["+ 空の行"],
        ),
        (
            single(&[&["login OK"], &["logout OK"]]),
            single(&[&["login NG"], &[""], &["logout NG"]]),
            vec!["login [-OK-]{+NG+}", "+ 空の行", "logout [-OK-]{+NG+}"],
        ),
        (
            single(&[&["login NG"], &[""], &["logout NG"]]),
            single(&[&["login OK"], &["logout OK"]]),
            vec!["login [-NG-]{+OK+}", "- 空の行", "logout [-NG-]{+OK+}"],
        ),
        // 空の行のすぐ次の行の頭も変わったもの
        (
            single(&[&["甲の話"], &["乙の話"]]),
            single(&[&["丙の話"], &[""], &["丁の話"]]),
            vec!["[-甲-]{+丙+}の話", "+ 空の行", "[-乙-]{+丁+}の話"],
        ),
    ];
    for (base, next, expected) in cases {
        assert_eq!(table_change(&base, &next), expected, "{next}");
    }
}

// 表に行を足して、その隣の行のセルも書き換えたら、残したセルのある行どうしを、同じ列のセルごとに比べて書く
#[test]
fn a_row_added_beside_a_rewritten_one_stands_alone() {
    let columns = ["担当", "作業"];
    let one: &[&[&str]] = &[&["佐藤", "本番へ反映"]];
    let two: &[&[&str]] = &[&["鈴木", "事前点検"], &["田中", "本番へ反映"]];
    let (one, two) = (table(&columns, one), table(&columns, two));
    assert_eq!(
        table_change(&one, &two),
        ["{+鈴木+} | {+事前点検+}", "[-佐藤-]{+田中+} | 本番へ反映"]
    );
    assert_eq!(
        table_change(&two, &one),
        ["[-鈴木-] | [-事前点検-]", "[-田中-]{+佐藤+} | 本番へ反映"]
    );
}

// 行の多い表で、離れた行のリンクの順も変えたとき、消したリンクだけに印が付く
#[test]
fn a_removed_link_is_marked_whatever_happens_far_below() {
    let columns = ["内容", "担当", "環境", "操作", "備考"];
    let of = |first: &str, last: &str| {
        let row = |at: usize, links: &str| {
            [&format!("手順{at}"), "佐藤", "検証環境", "確認", links].map(str::to_string)
        };
        let middle = (2..12).map(|at| row(at, &format!("[詳しく]({}.md)", at - 1)));
        let rows: Vec<[String; 5]> = [row(1, first)]
            .into_iter()
            .chain(middle)
            .chain([row(12, last)])
            .collect();
        let rows: Vec<Vec<&str>> = (rows.iter())
            .map(|row| row.iter().map(String::as_str).collect())
            .collect();
        let rows: Vec<&[&str]> = rows.iter().map(Vec::as_slice).collect();
        table(&columns, &rows)
    };
    let both = of(
        "[詳しく](api.md) / [詳しく](ui.md)",
        "[詳しく](ops.md) / [詳しく](doc.md)",
    );
    let one = of("[詳しく](ui.md)", "[詳しく](doc.md) / [詳しく](ops.md)");
    let row = "手順1 | 佐藤 | 検証環境 | 確認 | ";
    assert_eq!(
        table_change(&both, &one),
        [format!("{row}[-詳しく / -]詳しく")]
    );
    assert_eq!(
        table_change(&one, &both),
        [format!("{row}{{+詳しく / +}}詳しく")]
    );
}

// 行を足して、その次の行の頭も書き換えたら、足した行と書き換えた行を分けて書く
#[test]
fn a_line_added_before_a_rewritten_one_stands_alone() {
    let lines = |lines: &[&str], open: &str, close: &str| -> String {
        let lines = lines.iter().map(|line| format!("{open}{line}{close}"));
        lines.collect()
    };
    let (before, after) = (
        ["甲", "新版を終了する"],
        ["甲", "詳しく", "確認", "旧版を終了する"],
    );
    for (head, open, close) in [
        ("- 手順 $a\n", "  ", "\n"),
        ("- 手順 $a\n\n", "  ", "\n\n"),
        ("- 手順 $a\n\n", "  - ", "\n"),
        ("- 手順 $a\n\n  | 作業 |\n  | --- |\n", "  | ", " |\n"),
        (
            "- 手順 $a\n\n  | 担当 | 作業 |\n  | --- | --- |\n",
            "  | | ",
            " |\n",
        ),
    ] {
        let of = |items: &[&str]| format!("{M}# R\n\n{head}{}", lines(items, open, close));
        // 項目は子のノードになるので、詳細の中の項目で見る
        let of = |items: &[&str]| match open {
            "  - " => of(items).replace("  - ", "  > - "),
            _ => of(items),
        };
        let content = |base: &str, next: &str| -> Vec<String> {
            let comparison = compare(&input(base), &input(next));
            let node = comparison.diff.nodes.first().expect("変わったノード");
            let details = node.details.as_ref().map(|details| &details.content);
            let parts = &details.or(node.content.as_ref()).expect("中身の差分").parts;
            let mut lines = vec![String::new()];
            for part in parts {
                let line = lines.last_mut().expect("行がある");
                match part {
                    ContentPart::Text { op, text } => line.push_str(&match op {
                        Op::Equal => text.clone(),
                        Op::Insert => format!("{{+{text}+}}"),
                        Op::Delete => format!("[-{text}-]"),
                    }),
                    _ => lines.push(String::new()),
                }
            }
            lines.retain(|line| line.contains(['[', '{']));
            lines
        };
        let (base, next) = (of(&before), of(&after));
        let expected = ["{+詳しく+}", "{+確認+}", "[-新-]{+旧+}版を終了する"];
        let turned = ["[-詳しく-]", "[-確認-]", "[-旧-]{+新+}版を終了する"];
        assert_eq!(content(&base, &next), expected);
        assert_eq!(content(&next, &base), turned);
        if open != "  - " {
            let cell = if open == "  | | " { " | " } else { "" };
            let with = |lines: [&str; 3]| lines.map(|line| format!("        {cell}{line}"));
            assert!(changes(&base, &next).ends_with(&with(expected).join("\n")));
            assert!(changes(&next, &base).ends_with(&with(turned).join("\n")));
        }
    }
}

// 出力の行 1 つが表す、前の行と後の行。読み方が 2 つあれば両方 (文字のない行に書き足したのか、行を足したのかは、出力からは分からない)
type RowChange = Vec<(Option<Vec<String>>, Option<Vec<String>>)>;

// 出力の行のとおりに、前の行の並びを後の行の並びに書き換えられるか。… は変わっていない行が 1 つ以上あること。
// 頭と終わりの変わっていない行は、出力に出ない
fn rows_follow(
    base: &[Vec<String>],
    next: &[Vec<String>],
    changes: &[Option<RowChange>],
    skip: bool,
) -> bool {
    if skip && !base.is_empty() && base.first() == next.first() {
        let (base, next) = (&base[1..], &next[1..]);
        // 変わっていない行のあとは、もう 1 つ続くか、次の変わった行
        if rows_follow(base, next, changes, true) {
            return true;
        }
    }
    match changes.split_first() {
        None => base == next,
        Some((None, rest)) => {
            let same = !base.is_empty() && base.first() == next.first();
            same && rows_follow(&base[1..], &next[1..], rest, true)
        }
        Some((Some(readings), rest)) => readings.iter().any(|(before, after)| {
            let without = |rows: &[Vec<String>], own: &Option<Vec<String>>| match own {
                None => Some(rows.to_vec()),
                Some(own) => (rows.first() == Some(own)).then(|| rows[1..].to_vec()),
            };
            match (without(base, before), without(next, after)) {
                (Some(base), Some(next)) => rows_follow(&base, &next, rest, false),
                _ => false,
            }
        }),
    }
}

// でたらめな表どうしで、出力の行のとおりに前の表を書き換えると、文字のない行と、変わっていない行のある所まで、後の表になる
#[test]
fn rows_read_back_from_the_text() {
    const WORDS: [&str; 8] = [
        "",
        "",
        "",
        "甲",
        "乙",
        "検証する",
        "検証した",
        "画面の入力を直す",
    ];
    let mut state = 11u64;
    let mut random = move |limit: usize| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) as usize % limit
    };
    // 終わりの空のセルを除いた行
    fn trimmed<'c>(cells: impl Iterator<Item = &'c str>) -> Vec<String> {
        let mut cells: Vec<String> = cells.map(|cell| cell.trim().to_string()).collect();
        while cells.last().is_some_and(String::is_empty) {
            cells.pop();
        }
        cells
    }
    let mut twice = 0;
    for _ in 0..900 {
        let mut rows = |columns: usize| -> Vec<Vec<&str>> {
            let count = random(3) + 1;
            let row = |_| (0..columns).map(|_| WORDS[random(WORDS.len())]).collect();
            (0..count).map(row).collect()
        };
        let (base, next) = (rows(3), rows(3));
        let document = |rows: &[Vec<&str>]| {
            let rows: Vec<&[&str]> = rows.iter().map(Vec::as_slice).collect();
            // 見出しの行が長いので、ほかの行が全部違っても、同じ表のまま比べられる
            table(
                &["月曜の午前の予定", "火曜の午後の予定", "水曜の夜の予定"],
                &rows,
            )
        };
        if document(&base) == document(&next) {
            continue;
        }
        let cells = |rows: &[Vec<&str>]| -> Vec<Vec<String>> {
            let rows = rows.iter().map(|row| trimmed(row.iter().copied()));
            rows.collect()
        };
        let (base_cells, next_cells) = (cells(&base), cells(&next));
        let written = table_change(&document(&base), &document(&next));
        let about = format!("{base_cells:?} {next_cells:?} {written:?}");
        assert_ne!(base_cells, next_cells, "{about}");
        let changes: Vec<Option<RowChange>> = (written.iter())
            .map(|line| {
                let row = |text: &str| match text {
                    "空の行" => Vec::new(),
                    text => trimmed(text.split(" | ")),
                };
                if line == "…" {
                    None
                } else if let Some(text) = line.strip_prefix("- ") {
                    twice += 1;
                    Some(vec![(Some(row(text)), None)])
                } else if let Some(text) = line.strip_prefix("+ ") {
                    Some(vec![(None, Some(row(text)))])
                } else {
                    let sides = [Side::Base, Side::Next].map(|side| row(&read_side(line, side)));
                    let [before, after] = sides.map(|row| {
                        let blank = row.is_empty();
                        let own = std::iter::once(Some(row));
                        own.chain(blank.then_some(None)).collect::<Vec<_>>()
                    });
                    let both = before.into_iter().flat_map(|before| {
                        let after = after.iter().cloned();
                        after.map(move |after| (before.clone(), after))
                    });
                    Some(both.collect())
                }
            })
            .collect();
        assert!(
            rows_follow(&base_cells, &next_cells, &changes, true),
            "{about}"
        );
    }
    assert!(twice > 100, "{twice}");
}

#[test]
fn nodes_without_a_name_show_their_first_characters() {
    let table = "| 列 | 値 |\n| - | - |\n| とても長い中身を持つ表のセルなので途中で切れる | 2 |\n";
    let text = changes("# R\n\n## a\n", &format!("# R\n\n## a\n\n{table}"));
    assert_eq!(
        text,
        "追加 #3 列 値 とても長い中身を持つ表のセルなので途中で… (5 行目)"
    );
    // 名前のない入れ物は件数に入らないので、行も出さない
    let listed = changes(
        "# R\n\n## a\n\n- x\n- y\n",
        "# R\n\n## a\n\n- x\n- y\n\n1. z\n2. w\n",
    );
    assert_eq!(listed, "追加 #7 z (8 行目)\n追加 #8 w (9 行目)");
    let empty = changes("# R\n\n- a\n", "# R\n\n- a\n-\n");
    assert_eq!(empty, "追加 #3 (名前なし) (4 行目)");
    // 題をなくしたリストだけのドキュメントは、ルートが名前のない入れ物になる
    let titled = changes("---\ntitle: 手順\n---\n- a\n- b\n", "- a\n- b\n");
    assert!(titled.starts_with("変更 #1 「a」のリスト"), "{titled}");
    // 線の端の入れ物は、中の最初の項目で呼ぶ
    let lines = |to: &str| {
        styled(
            &format!("relations:\n  depends:\n    - A/** --> {to}"),
            "# R\n\n## A\n\n- x\n- y\n\n1. z\n2. w\n\n## B\n\n## C\n",
        )
    };
    let text = changes(&lines("B"), &lines("C"));
    assert!(
        text.contains("\n線 + 「x」のリスト → 「C」 (depends)\n"),
        "{text}"
    );
}

#[test]
fn closed_branches_say_what_is_inside() {
    let base = "# R\n\n## 設計 <!-- markdag: fold -->\n\n- [ ] a\n- [ ] b\n- c\n\n## B\n";
    let next = "# R\n\n## 設計 <!-- markdag: fold -->\n\n- [x] a\n- [x] b\n- c\n- n\n\n## B\n";
    let text = written(base, next);
    assert!(
        text.contains("\n表示中の差分 0 件 / 隠れている差分 3 件\n"),
        "{text}"
    );
    assert!(
        text.ends_with("\n閉じた枝の中: #2 設計 に 変更 2 / 追加 1"),
        "{text}"
    );
}

#[test]
fn lines_of_the_document_come_after_the_nodes() {
    let body_of = "# R\n\n- a $a\n- b $b\n- c $c\n- d $d\n";
    let base = styled(
        "relations:\n  depends:\n    - $c --> $d\n  chain:\n    - $b --> $c",
        body_of,
    );
    let next = styled(
        "relations:\n  depends:\n    - $a --> $b\n  chain:\n    - $c --> $d",
        body_of,
    );
    let text = written(&base, &next);
    assert!(
        text.starts_with("追加 0 / 削除 0 / 変更 0 / 移動 0 / 線 +1 -1 / frontmatter "),
        "{text}"
    );
    let lines: Vec<&str> = text.lines().filter(|line| line.starts_with('線')).collect();
    assert_eq!(
        lines,
        [
            "線 + 「a」 → 「b」 (depends)",
            "線 - 「b」 → 「c」 (chain)",
            "線の種類 「c」 → 「d」: depends → chain"
        ]
    );
    assert!(
        text.contains("\nfrontmatter markdag.relations.depends"),
        "{text}"
    );
}

// 端点と同じ名前のノードがほかにもあれば、見分けられるまで上の名前を足し、番号を添える。足した線と種類の変わった線は後の、
// 消した線は前のドキュメントの、名前と番号で書く
#[test]
fn lines_between_nodes_with_the_same_name_are_told_apart() {
    let of = |lines: &str, body: &str| styled(&format!("relations:\n  {lines}"), body);
    let relation_lines = |base: &str, next: &str| -> Vec<String> {
        let text = written(base, next);
        let lines = text.lines().filter(|line| line.starts_with('線'));
        lines.map(str::to_string).collect()
    };
    let twice = |first: &str, second: &str| {
        format!("# リリース\n\n## 本日\n\n- {first}\n\n## 翌日\n\n- {second}\n\n## 公開\n")
    };
    let (before, after) = (
        twice("検証 $api", "検証 $ui"),
        twice("検証 $ui", "検証 $api"),
    );
    let from = |end: &str, kind: &str| format!("{kind}:\n    - {end} --> 公開");
    // 端のノードだけが入れ替わり、線の書き方は同じ
    for (end, name, id) in [
        ("本日/検証", "本日 / 検証", 3),
        ("翌日/検証", "翌日 / 検証", 5),
    ] {
        let line = from(end, "depends");
        assert_eq!(
            relation_lines(&of(&line, &before), &of(&line, &after)),
            [
                format!("線 + 「{name}」(#{id}) → 「公開」 (depends)"),
                format!("線 - 「{name}」(旧 #{id}) → 「公開」 (depends)"),
            ]
        );
    }
    // 線の出発だけを替えた。番号は前と後のそれぞれのもの
    let shifted = before.replace("## 本日\n", "## 準備\n\n## 本日\n");
    assert_eq!(
        relation_lines(
            &of(&from("本日/検証", "depends"), &before),
            &of(&from("翌日/検証", "depends"), &shifted)
        ),
        [
            "線 + 「翌日 / 検証」(#6) → 「公開」 (depends)",
            "線 - 「本日 / 検証」(旧 #3) → 「公開」 (depends)",
        ]
    );
    assert_eq!(
        relation_lines(
            &of(&from("本日/検証", "depends"), &before),
            &of(&from("本日/検証", "chain"), &shifted)
        ),
        ["線の種類 「本日 / 検証」(#4) → 「公開」: depends → chain"]
    );

    // 上の名前を足しても見分けられないときは、番号だけで見分ける。見分けるのに役立つ所までは足す
    let twins = "# R\n\n## A\n\n- 確認\n    - 検証 $a\n    - 検証 $b\n\n## B\n\n- 確認\n    - 検証 $c\n\n## 公開\n";
    let line = |end: &str| of(&from(end, "depends"), twins);
    assert_eq!(
        relation_lines(&line("$a"), &line("$b")),
        [
            "線 + 「A / 確認 / 検証」(#5) → 「公開」 (depends)",
            "線 - 「A / 確認 / 検証」(旧 #4) → 「公開」 (depends)",
        ]
    );
    let only_twins = "# R\n\n- 検証 $a\n- 検証 $b\n- 公開\n";
    let line = |end: &str| of(&from(end, "depends"), only_twins);
    assert_eq!(
        relation_lines(&line("$a"), &line("$b")),
        [
            "線 + 「検証」(#3) → 「公開」 (depends)",
            "線 - 「検証」(旧 #2) → 「公開」 (depends)",
        ]
    );

    // 名前のない一番上のリストも、端点になる
    let lists = "- 準備 $a\n- 確認\n\n<!-- -->\n\n1. 準備 $b\n2. 公開 $c\n";
    let line = |end: &str| of(&format!("depends:\n    - {end} --> $c"), lists);
    let text = relation_lines(&line("$a"), &line("$b"));
    assert!(text[0].starts_with("線 + 「準備」(#"), "{text:?}");
    assert!(text[1].starts_with("線 - 「準備」(旧 #"), "{text:?}");

    // 端のノードを消した線と、改名した線は、前のドキュメントの名前。前のドキュメントに同じ名前があったかだけを見る
    let gone = "# リリース\n\n## 翌日\n\n- 検証 $ui\n\n## 公開\n";
    assert_eq!(
        relation_lines(
            &of(&from("$api", "depends"), &before),
            &styled("tags: {}", gone)
        ),
        ["線 - 「本日 / 検証」(旧 #3) → 「公開」 (depends)"]
    );
    let renamed = twice("点検 $api", "検証 $ui");
    assert_eq!(
        relation_lines(
            &of(&from("$api", "depends"), &before),
            &styled("tags: {}", &renamed)
        ),
        ["線 - 「本日 / 検証」(旧 #3) → 「公開」 (depends)"]
    );
    assert_eq!(
        relation_lines(
            &of(&from("$api", "depends"), &renamed),
            &styled("tags: {}", &before)
        ),
        ["線 - 「点検」 → 「公開」 (depends)"]
    );
}

#[test]
fn settings_are_written_with_their_path() {
    let of = |base: &str, next: &str| {
        changes(&styled(base, "# R\n\n- a\n"), &styled(next, "# R\n\n- a\n"))
    };
    assert_eq!(
        of("", "legend:\n  position: top-left"),
        "frontmatter markdag.legend: なし → {\"position\":\"top-left\"}"
    );
    let inserted = of("branches: [a, b]", "branches: [a, c, b]");
    assert_eq!(
        inserted.lines().next(),
        Some("frontmatter markdag.branches[1]: なし → \"c\"")
    );
    let page = |value: &str| format!("---\n{value}\n---\n# R\n");
    assert_eq!(
        changes(&page("x: 1"), &page("x: .nan")),
        "frontmatter x: 1 → .nan"
    );
    // JSON で書けない数は、YAML の書き方のまま出す。並びと写像の中でも同じ
    assert_eq!(
        changes(&page("x: .nan"), &page("x: .inf")),
        "frontmatter x: .nan → .inf"
    );
    assert_eq!(
        changes(
            &page("y: 1"),
            &page("y: 1\nx: [1, -.inf, { a: .nan, 'b c': '.inf' }]")
        ),
        "frontmatter x: なし → [1,-.inf,{\"a\":.nan,\"b c\":\".inf\"}]"
    );
    let json = report(&input(&page("x: .nan")), &input(&page("x: .inf")), true);
    assert!(
        json.contains(r#""frontmatter":[{"path":["x"],"from":null,"to":null}]"#),
        "{json}"
    );
    assert_eq!(
        changes(&page("a.b: 1"), &page("a.b: ''")),
        "frontmatter [\"a.b\"]: 1 → \"\""
    );
    let groups = |order: &str| of("groups:\n  ui: {}\n  api: {}", order);
    assert_eq!(
        groups("groups:\n  api: {}\n  ui: {}"),
        "グループの定義の順: ui、api → api、ui"
    );
}

#[test]
fn external_files_and_diagnostics_have_their_lines() {
    let source = styled("types:\n  $ref: ./types.yaml", "# R\n\n- a\n");
    let with = |types: Value| {
        let types: IndexMap<String, JsValue> =
            serde_json::from_value(json!({ "./types.yaml": types })).expect("読める");
        DiffInput {
            types: Some(types),
            ..input(&source)
        }
    };
    let text = text_of(&compare(
        &with(json!({ "a": { "type": "string" } })),
        &with(json!({ "a": { "type": "integer" } })),
    ));
    assert_eq!(
        body(&text),
        "外のファイル types ./types.yaml の中身が変わった"
    );

    let broken = styled("relations:\n  depends:\n    - a --> 無い", "# R\n\n- a\n");
    let fixed = styled("relations:\n  depends:\n    - a --> b", "# R\n\n- a\n- b\n");
    let text = changes(&fixed, &broken);
    let added: Vec<&str> = text
        .lines()
        .filter(|line| line.starts_with("診断 + "))
        .collect();
    assert_eq!(added.len(), 1, "{text}");
    assert!(added[0].starts_with("診断 + error ["), "{text}");
    let resolved = changes(&broken, &fixed);
    assert!(resolved.contains("\n診断 - error ["), "{resolved}");
}

#[test]
fn a_rough_comparison_is_told_at_the_end() {
    let mut comparison = compare(&input("# R\n\n- a\n"), &input("# R\n\n- a\n- b\n"));
    comparison.diff.limited = true;
    let text = text_of(&comparison);
    let last = "大きいので、一部を粗く比べました (動いた・変わったが、削除と追加になっていることなどがあります)";
    assert_eq!(text.lines().last(), Some(last));
    assert!(!text.ends_with('\n'));
}

#[test]
fn only_unnamed_lists_changing_is_told() {
    const ONLY_LISTS: &str = "差分はありません (リストの分け方だけが違います)";
    // 1 つの番号付きのリストを、書き方の違う 2 つに分けた
    let (one, two) = (
        "# R\n\n## A\n\n1. a\n2. b\n3. c\n4. d\n",
        "# R\n\n## A\n\n1. a\n2. b\n\n3) c\n4) d\n",
    );
    assert_eq!(written(one, two), ONLY_LISTS);
    assert_eq!(written(two, one), ONLY_LISTS);
    // 項目が 1 つのリストを、隣のリストとつないだものと、分けたもの。名前のない入れ物の数は変わらない
    let single = "# R\n\n- Lint\n- Compile\n\n1. Publish\n\n- Notify\n- Log\n";
    let joined = "# R\n\n- Lint\n- Compile\n\n+ Publish\n+ Notify\n+ Log\n";
    for above in ["", M] {
        let (single, joined) = (format!("{above}{single}"), format!("{above}{joined}"));
        assert_eq!(written(&single, &joined), ONLY_LISTS);
        assert_eq!(written(&joined, &single), ONLY_LISTS);
        // リストの印だけを変えたものは、図では同じ
        assert_eq!(
            written(&joined, &joined.replace("+ ", "* ")),
            "差分はありません (原文の文字は違いますが、図と設定に関わる所は同じです)"
        );
    }
    // ほかに違いがあれば、入れ物のことは書かない
    let more = written(one, &two.replace("d\n", "e\n"));
    assert!(more.starts_with("追加 "), "{more}");
    assert!(!more.contains("リスト"), "{more}");
}

#[test]
fn groups_are_written_only_when_the_node_itself_changed_them() {
    let of = |base: &str, next: &str| changes(&styled("", base), &styled("", next));
    assert_eq!(
        of("# R %a\n- [ ] foo\n", "# R %b\n- [x] foo\n"),
        "変更 #1 R (5 行目)\n    グループ: +b、-a\n変更 #2 foo (6 行目)\n    タスク: todo → done"
    );
}

#[test]
fn a_link_in_the_details_shows_where_it_went() {
    let of = |target: &str| styled("", &format!("# R\n> [abc][go]\n\n[go]: {target}\n"));
    assert_eq!(
        changes(&of("/old"), &of("/new")),
        "変更 #1 R (5 行目)\n    詳細の飾り: <a href=\"/old\">abc</a> → <a href=\"/new\">abc</a>"
    );
    // 原文の行が違えば、その行も書く
    let marked = |text: &str| styled("", &format!("# R\n> {text}\n"));
    assert_eq!(
        changes(&marked("**a**"), &marked("*a*")),
        "変更 #1 R (5 行目)\n    詳細:\n        - **a**\n        + *a*\n    \
         詳細の飾り: <strong>a</strong> → <em>a</em>"
    );
    // 段落でなくなったことは、タグで分かる
    let heading = changes(&marked("a"), &marked("## a"));
    assert!(
        heading.ends_with("\n    詳細の飾り: <p>a</p> → <h2>a</h2>"),
        "{heading}"
    );
}

fn samples() -> Vec<String> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut pending = vec![root.join("docs/examples"), root.join("testdata")];
    let mut found = Vec::new();
    while let Some(directory) = pending.pop() {
        for entry in std::fs::read_dir(directory).expect("ディレクトリを読める") {
            let path = entry.expect("項目を読める").path();
            if path.is_dir() {
                pending.push(path);
            } else if path.extension().is_some_and(|extension| extension == "md") {
                found.push(path);
            }
        }
    }
    found.sort();
    found
        .iter()
        .map(|path| std::fs::read_to_string(path).expect("読める"))
        .collect()
}

// どのドキュメントどうしでも、1 件の違いが 1 行になり、空の行はない
#[test]
fn every_counted_difference_has_one_line() {
    let samples = samples();
    for (base, next) in samples.iter().zip(samples.iter().skip(1)) {
        let comparison = compare(&input(base), &input(next));
        let text = text_of(&comparison);
        let count = |title: &str| text.lines().filter(|line| line.starts_with(title)).count();
        let summary = &comparison.diff.summary;
        assert_eq!(count("追加 #"), summary.added as usize, "{text}");
        assert_eq!(count("削除 (旧 #"), summary.removed as usize, "{text}");
        assert_eq!(count("変更 #"), summary.changed as usize, "{text}");
        assert_eq!(count("移動 #"), summary.moved as usize, "{text}");
        assert_eq!(
            count("frontmatter "),
            summary.frontmatter as usize,
            "{text}"
        );
        assert_eq!(count("線 +"), summary.relations_added as usize, "{text}");
        assert_eq!(count("線 -"), summary.relations_removed as usize, "{text}");
        assert!(text.lines().all(|line| !line.trim().is_empty()), "{text}");
    }
}

// 名前の終わりが前と後でずれたとき、間の文字は、名前の行と中身の行の両方に出る
#[test]
fn text_that_leaves_or_joins_the_name_is_written_in_both_lines() {
    let of = |base: &str, next: &str| -> Vec<String> {
        let text = changes(&format!("{M}# R\n\n{base}"), &format!("{M}# R\n\n{next}"));
        let lines = text.lines().skip(1).map(|line| line.trim_start());
        lines.map(str::to_string).collect()
    };
    let one = |lines: &[&str]| -> Vec<String> { lines.iter().map(|it| it.to_string()).collect() };
    let (whole, split) = (
        "- 本番環境の動作を確認する\n",
        "- 本番環境の確認\n  動作を確認する\n",
    );
    assert_eq!(
        of(whole, split),
        one(&[
            "名前: 本番環境の[-動作を-]確認[-する-]",
            "中身:",
            "{+動作を確認する+}"
        ])
    );
    assert_eq!(
        of(split, whole),
        one(&[
            "名前: 本番環境の{+動作を+}確認{+する+}",
            "中身:",
            "[-動作を確認する-]"
        ])
    );
    let (whole, split) = (
        "- 設計を見直す。期限は金曜\n",
        "- 設計を見直す。\n  期限は金曜\n",
    );
    assert_eq!(
        of(whole, split),
        one(&[
            "名前: 設計を見直す。[-期限は金曜-]",
            "中身:",
            "{+期限は金曜+}"
        ])
    );
    // 続きの行のあとに、変わっていない行と変わった行がある
    assert_eq!(
        of(
            "- 設計を見直す 期限は金曜\n  担当は山田\n  確認は田中\n",
            "- 設計を見直す\n  期限は金曜\n  担当は山田\n  確認は鈴木\n"
        ),
        one(&[
            "名前: 設計を見直す[- 期限は金曜-]",
            "中身:",
            "{+期限は金曜+}",
            "…",
            "確認は[-田中-]{+鈴木+}"
        ])
    );
    // 名前とは別の段落
    assert_eq!(
        of(
            "- 設計を見直す\n\n  期限は金曜\n",
            "- 設計を見直す期限は金曜\n"
        ),
        one(&[
            "名前: 設計を見直す{+期限は金曜+}",
            "中身:",
            "[-期限は金曜-]"
        ])
    );
    // 名前の終わりがずれていなければ、段落の文字は名前の行に入らない
    assert_eq!(
        of("- 設計\n\n  期限は金曜\n", "- 再設計\n\n  期限は月曜\n"),
        one(&["名前: {+再+}設計", "中身:", "期限は[-金-]{+月+}曜"])
    );
    assert_eq!(
        of("- 設計\n  期限\n", "- 設計\n\n  期限\n"),
        one(&["中身: 改行や段落の切れ目だけが違う"])
    );
    // 画像と数式も、名前の行の文字
    assert_eq!(
        of("- 構成 ![図](a.png)\n", "- 構成\n  ![図](a.png)\n"),
        one(&[
            "名前: 構成[- -][-![図](a.png)-]",
            "中身:",
            "{+![図](a.png)+}"
        ])
    );
    assert_eq!(
        of("- 誤差 $x$\n", "- 誤差\n  $x$\n"),
        one(&["名前: 誤差[- -][-$x$-]", "中身:", "{+$x$+}"])
    );
    // コードの前に名前を書き足したもの
    assert_eq!(
        of(
            "-\n  ~~~sh\n  npm ci\n  ~~~\n",
            "- npm ci の準備\n\n  ~~~sh\n  npm ci\n  ~~~\n"
        ),
        one(&["名前: {+npm ci の準備+}"])
    );
    // 名前の終わりから、続きの行の頭へ語を移したもの
    let (before, after) = (
        "- リリース前に設計を確認。担当は $a\n  田中。\n",
        "- リリース前に設計を確認。 $a\n  担当は山田。\n",
    );
    assert_eq!(
        of(before, after),
        one(&[
            "名前: リリース前に設計を確認。[-担当は-]",
            "中身:",
            "{+担当は山+}田[-中-]。"
        ])
    );
    assert_eq!(
        of(after, before),
        one(&[
            "名前: リリース前に設計を確認。{+担当は+}",
            "中身:",
            "[-担当は山-]田{+中+}。"
        ])
    );
    // 名前を付けたか外しただけなら、触っていない中身は出ない
    for (without, with, name) in [
        (
            "- [ ] $deploy\n\n  本番環境を確認する。\n",
            "- [ ] リリース準備 $deploy\n\n  本番環境を確認する。\n",
            "リリース準備",
        ),
        (
            "-\n  ~~~sh\n  npm ci\n  ~~~\n",
            "- npm ci の準備\n\n  ~~~sh\n  npm ci\n  ~~~\n",
            "npm ci の準備",
        ),
    ] {
        assert_eq!(of(without, with), [format!("名前: {{+{name}+}}")]);
        assert_eq!(of(with, without), [format!("名前: [-{name}-]")]);
    }
    assert_eq!(
        of(
            "- [ ] $deploy\n\n  本番環境を確認する。\n",
            "- [ ] リリース準備 $deploy\n\n  本番環境を点検する。\n"
        ),
        one(&[
            "名前: {+リリース準備+}",
            "中身:",
            "本番環境を[-確認-]{+点検+}する。"
        ])
    );
    let logo = |body: &str| styled("icons:\n  gh: ./gh.svg", &format!("# R\n\n{body}"));
    let text = changes(&logo("- 公開 :gh:\n"), &logo("- 公開\n  :gh:\n"));
    assert!(
        text.ends_with("\n    名前: 公開[- -][-:gh:-]\n    中身:\n        {+:gh:+}"),
        "{text}"
    );
}

// 名前の終わりがずれていても、名前の行と中身の行の書き方は、ずれていないときと同じ
#[test]
fn a_shifted_end_of_the_name_does_not_move_the_marks() {
    let link = |text: &str, to: &str| format!("[{text}]({to}.md)");
    let table = |rows: &[[&str; 2]]| -> String {
        let rows = [["項目", "仕様"], ["---", "---"]].iter().chain(rows);
        rows.map(|[left, right]| format!("  | {left} | {right} |\n"))
            .collect()
    };
    let (dashed, api, ui) = (
        link("Pre-check", "api"),
        link("Precheck", "api"),
        link("Precheck", "ui"),
    );
    let paragraphs = |lines: &[&str]| lines.join("\n\n  ");
    let (to_api, to_ui) = (link("詳しく", "api"), link("詳しく", "ui"));
    let cases: [(String, String, &[&str]); 3] = [
        (
            "- 本番環境を確認する $a\n".to_string(),
            "- 検証環境を確認する $a\n  本番環境を確認する\n".to_string(),
            &[
                "名前: [-本番-]{+検証+}環境を確認する",
                "中身:",
                "{+本番環境を確認する+}",
            ],
        ),
        (
            paragraphs(&[
                "- 本番を展開する 事前に $a",
                "監視を確認する",
                &to_api,
                &to_ui,
                "旧版を終了する\n",
            ]),
            paragraphs(&[
                "- 本番を展開する $a",
                "事前に監視を確認する",
                &to_ui,
                "新版を終了する\n",
            ]),
            &[
                "名前: 本番を展開する[- 事前に-]",
                "中身:",
                "{+事前に+}監視を確認する",
                "[-詳しく-]",
                "…",
                "[-旧-]{+新+}版を終了する",
            ],
        ),
        (
            "- 本番環境の仕様\n\n".to_string()
                + &table(&[["確認", &dashed], ["確認", &ui], ["確認", "完了"]]),
            "- 本番環境\n  仕様\n\n".to_string() + &table(&[["確認", &api], ["確認", &ui]]),
            &[
                "名前: 本番環境[-の仕様-]",
                "中身:",
                "{+仕様+}",
                "…",
                "確認 | [-Pre-check-]{+Precheck+}",
                "…",
                "[-確認-] | [-完了-]",
            ],
        ),
    ];
    for (base, next, expected) in cases {
        let of = |base: &str, next: &str| -> Vec<String> {
            let text = changes(&format!("{M}# R\n\n{base}"), &format!("{M}# R\n\n{next}"));
            let lines = text.lines().skip(1).map(|line| line.trim_start());
            lines.map(str::to_string).collect()
        };
        assert_eq!(of(&base, &next), expected);
        // 逆向きは、消えたと足したが入れ替わる (続いた変化は、どちらの向きでも消えたものが先)
        let turned: Vec<String> = expected.iter().map(|line| turned(line)).collect();
        assert_eq!(of(&next, &base), turned);
    }
}

// 消えたと足したを入れ替えた行
fn turned(line: &str) -> String {
    let mut out = line.replace("[-", "<").replace("-]", ">");
    out = out.replace("{+", "[-").replace("+}", "-]");
    out = out.replace('<', "{+").replace('>', "+}");
    // 足した、消えたの順になった所を直す
    while let Some((before, from)) = out.split_once("+}[-") {
        let (head, added) = before.rsplit_once("{+").expect("印の始まり");
        let (gone, tail) = from.split_once("-]").expect("印の終わり");
        out = format!("{head}[-{gone}-]{{+{added}+}}{tail}");
    }
    out
}

// 名前の終わりの語を次の行へ移しただけなら、中身の行の消えた所と足した所は、移さないときと同じ行に付く
#[test]
fn marks_in_the_content_do_not_depend_on_the_end_of_the_name() {
    let mut state = 29u64;
    let mut random = move |limit: usize| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) as usize % limit
    };
    let mut count = 0;
    for round in 0..600 {
        let mut item = || match random(5) {
            0 => ["旧版を終了する", "新版を終了する", "担当は山田"][random(3)].to_string(),
            _ => format!("[詳しく]({}.md)", random(4)),
        };
        let base: Vec<String> = (0..5).map(|_| item()).collect();
        let mut next = base.clone();
        let new = item();
        next.remove(random(next.len()));
        if random(2) == 0 {
            next.insert(random(next.len() + 1), new);
        }
        let document = |name: &str, items: &[String]| -> String {
            let items: String = match round % 3 {
                0 => items.iter().map(|item| format!("\n  {item}\n")).collect(),
                1 => {
                    let rows = items.iter().map(|item| format!("  | 確認 | {item} |\n"));
                    "\n  | 項目 | 仕様 |\n  | --- | --- |\n".to_string() + &rows.collect::<String>()
                }
                _ => items.iter().map(|item| format!("  {item}  \n")).collect(),
            };
            let gap = if round % 3 == 2 { "" } else { "\n" };
            // 最後の改行の印は、行の終わりに空白が続くので外す
            let body = format!(
                "{name}{gap}  監視を確認する{}\n{items}",
                ["", "", "  "][round % 3]
            );
            format!("{M}# R\n\n{}\n", body.trim_end())
        };
        let content = |base: &str, next: &str| -> Vec<String> {
            let text = changes(base, next);
            let lines = text.lines().skip_while(|line| *line != "    中身:").skip(1);
            lines.map(|line| line.trim_start().to_string()).collect()
        };
        let plain = content(
            &document("- 展開する $a\n", &base),
            &document("- 展開する $a\n", &next),
        );
        let gap = if round % 3 == 2 { "  \n" } else { "\n\n" };
        let moved = document(&format!("- 展開する $a\n{}  事前に{gap}", &gap[2..]), &next);
        let shifted = content(&document("- 展開する 事前に $a\n", &base), &moved);
        let mut expected = vec!["{+事前に+}".to_string()];
        if !plain.is_empty() {
            expected.push("…".to_string());
        }
        expected.extend(plain);
        assert_eq!(shifted, expected, "{moved}");
        count += usize::from(expected.len() > 1);
    }
    assert!(count > 400, "{count}");
}

// 印を付けた文字の、side の側だけを読んだもの
fn read_side(text: &str, side: Side) -> String {
    let (inserted, deleted) = (("{+", "+}"), ("[-", "-]"));
    let (drop, keep) = match side {
        Side::Base => (inserted, deleted),
        Side::Next => (deleted, inserted),
    };
    let mut out = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once(drop.0) {
        out.push_str(before);
        rest = after.split_once(drop.1).expect("印の終わり").1;
    }
    (out + rest).replace(keep.0, "").replace(keep.1, "")
}

// 空白のほかの文字
fn letters(text: &str) -> Vec<char> {
    let text: String = text.nfc().collect();
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

// 差分の並びの、side の側だけの行。表は 1 行を 1 つの行にし、セルの区切りは入れない。
// 文字と切れ目と表のほかのものか、表の中の表があれば None
fn lines_of_side(parts: &[ContentPart], side: Side) -> Option<Vec<Vec<char>>> {
    let other = match side {
        Side::Base => Op::Insert,
        Side::Next => Op::Delete,
    };
    let mut lines = vec![String::new()];
    let mut in_row = false;
    for part in parts {
        match part {
            ContentPart::Text { op, text } if *op != other => lines.last_mut()?.push_str(text),
            ContentPart::Open {
                op,
                of: Enclosure::Row,
            } if *op != other => {
                if std::mem::replace(&mut in_row, true) {
                    return None;
                }
                lines.push(String::new());
            }
            ContentPart::Close {
                op,
                of: Enclosure::Row,
            } if *op != other => {
                in_row = false;
                lines.push(String::new());
            }
            ContentPart::Break { .. } | ContentPart::Open { .. } | ContentPart::Close { .. }
                if in_row => {}
            ContentPart::Break { op }
            | ContentPart::Open { op, .. }
            | ContentPart::Close { op, .. }
                if *op != other =>
            {
                lines.push(String::new());
            }
            ContentPart::Text { .. }
            | ContentPart::Break { .. }
            | ContentPart::Open { .. }
            | ContentPart::Close { .. } => {}
            _ => return None,
        }
    }
    let lines = lines.iter().map(|line| letters(line));
    Some(lines.filter(|line| !line.is_empty()).collect())
}

// 出力の中身の 1 行の、前と後の文字。セルの区切りは外す
fn letters_of_line(line: &str) -> (Vec<char>, Vec<char>) {
    let is_marked = ["[-", "{+"].iter().any(|mark| line.contains(mark));
    let read = |text: &str| -> Vec<char> {
        const BAR: &str = "\u{0}";
        let text = text.replace("\\|", BAR).replace('|', "");
        letters(&text.replace(BAR, "|"))
    };
    // 前の行と後の行を別々に書いた表の行と、文字のない行には、印の代わりに頭の - か + がある
    match line.split_once(' ') {
        Some(("-" | "+", "空の行")) if !is_marked => (Vec::new(), Vec::new()),
        Some(("-", row)) if !is_marked => (read(row), Vec::new()),
        Some(("+", row)) if !is_marked => (Vec::new(), read(row)),
        _ => (
            read(&read_side(line, Side::Base)),
            read(&read_side(line, Side::Next)),
        ),
    }
}

// 出力の行のとおりに、前の文字を後の文字に書き換えられるか。… (None) は変わっていない文字が 1 つ以上あること。
// 頭と終わりの変わっていない文字は、出力に出ない
fn letters_follow(
    base: &[char],
    next: &[char],
    changes: &[Option<(Vec<char>, Vec<char>)>],
    skip: bool,
) -> bool {
    let same = !base.is_empty() && base.first() == next.first();
    if skip && same && letters_follow(&base[1..], &next[1..], changes, true) {
        return true;
    }
    match changes.split_first() {
        None => base == next,
        Some((None, rest)) => same && letters_follow(&base[1..], &next[1..], rest, true),
        Some((Some((before, after)), rest)) => {
            match (
                base.strip_prefix(&before[..]),
                next.strip_prefix(&after[..]),
            ) {
                (Some(base), Some(next)) => {
                    letters_follow(base, next, rest, false) || rest.is_empty() && base == next
                }
                _ => false,
            }
        }
    }
}

// 名前の行から前だけと後だけを読むと、前と後のノードの名前 (名前がなければ空) になり、中身の行も同じように、
// 前と後の、名前を除いた残りになること。名前の行がなければ、名前は変わっていないこと。確かめた名前の行の数を返す
fn assert_names_read_back(base: &str, next: &str) -> usize {
    let comparison = compare(&input(base), &input(next));
    let text = text_of(&comparison);
    let mut lines = text.lines().peekable();
    let mut count = 0;
    let nodes = comparison.diff.nodes.iter();
    for node in nodes.filter(|node| node.counted && node.content.is_some()) {
        let head = format!("変更 #{}", node.id);
        let is_head = |line: &str| {
            let rest = line
                .strip_prefix(&head)
                .or_else(|| line.strip_prefix(&format!("移動 #{}", node.id)));
            rest.is_some_and(|rest| rest.starts_with(' '))
        };
        lines.find(|line| is_head(line)).expect("ノードの行がある");
        let (mut name, mut rest, mut in_rest) = (None, Vec::new(), false);
        while let Some(line) = lines.next_if(|line| line.starts_with("    ")) {
            name = name.or(line.strip_prefix("    名前: "));
            match line.strip_prefix("        ") {
                Some(line) if in_rest => rest.push(line),
                _ => in_rest = line == "    中身:",
            }
        }
        let before = &comparison.base.parsed.nodes[node.base_id.expect("組がある") as usize - 1];
        let after = &comparison.next.parsed.nodes[node.id as usize - 1];
        // 解析の名前には、画像とロゴが入らず、数式の記号もない。印と同じ文字のある名前と、原文に書いた HTML も読み戻せない
        let plain = |node: &OutlineNode| {
            let marks = [
                "<img", "<svg", "mdag-", "[-", "{+", "-]", "+}", "&lt;", "<div", "<p>", "<pre",
            ];
            // タスクの記号の絵のあと
            let html = match node.html.split_once("</svg>") {
                Some((_, after)) if node.task.is_some() => after,
                _ => &node.html,
            };
            !marks.iter().any(|mark| html.contains(mark))
        };
        if !plain(before) || !plain(after) {
            continue;
        }
        // 項目の番号とタスクの記号は、比べる名前には入らない
        let names = |node: &OutlineNode| -> [Vec<char>; 2] {
            let whole = node.ref_text.trim_start();
            let number = whole.trim_start_matches(|c: char| c.is_ascii_digit());
            let mut own = number.strip_prefix('.').unwrap_or(whole).trim_start();
            // 絵にならなかったタスクの記号は、解析の名前に文字のまま残る
            let in_text = node.task.is_some() && !node.html.contains("</svg>");
            for mark in ["[ ]", "[x]", "[/]", "[-]"] {
                own = own.strip_prefix(mark).filter(|_| in_text).unwrap_or(own);
            }
            [letters(whole), letters(own)]
        };
        let own = [names(before), names(after)];
        match name {
            Some(name) => {
                for (own, side) in own.iter().zip([Side::Base, Side::Next]) {
                    let read = letters(&read_side(name, side));
                    assert!(own.contains(&read), "{name}: {text}");
                }
                count += 1;
            }
            None => assert_eq!(own[0][1], own[1][1], "{text}"),
        }
        let parts = &node.content.as_ref().expect("中身の差分がある").parts;
        let sides = [Side::Base, Side::Next].map(|side| lines_of_side(parts, side));
        let [Some(mut before), Some(mut after)] = sides else {
            continue;
        };
        for (lines, own) in [&mut before, &mut after].into_iter().zip(&own) {
            if !own[1].is_empty() {
                lines.remove(0);
            }
        }
        let rest: Vec<_> = (rest.iter())
            .map(|line| (*line != "…").then(|| letters_of_line(line)))
            .collect();
        assert!(
            letters_follow(&before.concat(), &after.concat(), &rest, true),
            "{before:?}\n{after:?}\n{text}"
        );
    }
    count
}

// 名前のあるものとないもの、名前から中身へ、中身から名前へ語が移ったもの、表のあるものを混ぜた、でたらめな項目
#[test]
fn names_that_come_and_go_read_back_from_the_text() {
    const WORDS: [&str; 7] = ["設計を", "確認。", "担当は", "山田", "田中", "期限", "a"];
    let mut state = 23u64;
    let mut random = move |limit: usize| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (state >> 33) as usize % limit
    };
    let mut count = 0;
    for _ in 0..800 {
        let words: Vec<&str> = (0..random(7) + 1).map(|_| WORDS[random(7)]).collect();
        let tables = [random(4), random(4)];
        let mut item = |words: &[&str], table: usize| -> String {
            // $id があるので、どんなに違っても組になる
            let mut text = "- [ ] ".to_string();
            let named = random(4) > 0;
            let mut id = match (named, random(2)) {
                (true, _) => " $a",
                (false, 0) => "$a\n  ",
                (false, _) => "$a\n\n  ",
            };
            for (at, word) in words.iter().enumerate() {
                if at == 0 && !named {
                    text.push_str(std::mem::take(&mut id));
                }
                let mut word = *word;
                if random(6) == 0 {
                    word = WORDS[random(7)];
                }
                text.push_str(word);
                let gap = ["", "", "\n  ", "\n\n  "][random(4)];
                if !gap.is_empty() && at + 1 < words.len() {
                    text.push_str(std::mem::take(&mut id));
                    text.push_str(gap);
                }
            }
            text.push_str(id);
            // 中身の終わりの表
            if table > 0 {
                text.push_str("\n\n  | 項目 | 仕様 |\n  | --- | --- |");
            }
            for _ in 0..table {
                let cell = |at: usize| match at {
                    0 => String::new(),
                    1..=3 => format!("[詳しく]({at}.md)"),
                    _ => WORDS[at - 4].to_string(),
                };
                let (left, right) = (cell(random(11)), cell(random(11)));
                text.push_str(&format!("\n  | {left} | {right} |"));
            }
            format!("{M}# R\n\n{text}\n")
        };
        let (base, next) = (item(&words, tables[0]), item(&words, tables[1]));
        count += assert_names_read_back(&base, &next);
    }
    assert!(count > 400, "{count}");
}

#[test]
fn names_read_back_from_the_text() {
    let samples = samples();
    let count: usize = (samples.iter().enumerate().step_by(3))
        .map(|(at, base)| assert_names_read_back(base, &samples[(at * 31 + 7) % samples.len()]))
        .sum();
    assert!(count > 20, "{count}");
    // 項目の途中の切れ目を、空白にしたものと、空白を切れ目にしたもの
    let mut count = 0;
    for source in samples.iter().step_by(9) {
        let joined = source.replace("\n  ", " ");
        let split = source.replace("の", "の<br>");
        for edited in [joined, split] {
            count += assert_names_read_back(source, &edited);
            count += assert_names_read_back(&edited, source);
        }
    }
    assert!(count > 60, "{count}");
}

#[test]
#[ignore = "見本の全部の組を比べるので時間がかかる"]
fn names_read_back_from_the_text_in_every_pair() {
    let samples = samples();
    let (taken, count) = (AtomicUsize::new(0), AtomicUsize::new(0));
    std::thread::scope(|scope| {
        for _ in 0..std::thread::available_parallelism().map_or(1, usize::from) {
            scope.spawn(|| {
                while let Some(base) = samples.get(taken.fetch_add(1, Ordering::Relaxed)) {
                    for next in &samples {
                        let names = assert_names_read_back(base, next);
                        count.fetch_add(names, Ordering::Relaxed);
                    }
                }
            });
        }
    });
    println!("名前の行 {} 件", count.load(Ordering::Relaxed));
}

// 場所の行だけを取り出す
fn places(base: &str, next: &str) -> Vec<String> {
    let text = changes(base, next);
    (text.lines())
        .filter_map(|line| line.trim().strip_prefix("場所: "))
        .map(str::to_string)
        .collect()
}

#[test]
fn places_that_read_the_same_get_the_names_above_them() {
    let cases = [
        // 同じ名前の見出しの間
        (
            "## A\n### 検証\n- 確認\n## B\n### 検証\n",
            "## A\n### 検証\n## B\n### 検証\n- 確認\n",
            "「A / 検証」の先頭 → 「B / 検証」の先頭",
        ),
        // 直前の兄弟も同じ名前
        (
            "## A\n### 検証\n- x\n- 確認\n## B\n### 検証\n- x\n",
            "## A\n### 検証\n- x\n## B\n### 検証\n- x\n- 確認\n",
            "「A / 検証 / x」の後ろ → 「B / 検証 / x」の後ろ",
        ),
        // 片方だけ上の名前がある
        (
            "## 検証\n- 確認\n## B\n### 検証\n",
            "## 検証\n## B\n### 検証\n- 確認\n",
            "「R / 検証」の先頭 → 「B / 検証」の先頭",
        ),
        // 一番上まで同じ
        (
            "## 検証\n- 確認\n## 検証\n",
            "## 検証\n## 検証\n- 確認\n",
            "「検証」(旧 #2) の先頭 → 「検証」(#3) の先頭",
        ),
        (
            "- x\n- 確認\n- x\n- y\n- z\n",
            "- x\n- x\n- 確認\n- y\n- z\n",
            "「x」(旧 #2) の後ろ → 「x」(#3) の後ろ",
        ),
        // 名前のないリストの入れ物は、上の名前に数えない
        (
            "## A\n### 検証\n- 確認\n- a\n\n1. b\n2. c\n\n## B\n### 検証\n- d\n- e\n\n1. f\n2. g\n",
            "## A\n### 検証\n- a\n\n1. b\n2. c\n\n## B\n### 検証\n- 確認\n- d\n- e\n\n1. f\n2. g\n",
            "「A / 検証」の先頭 → 「B / 検証」の先頭",
        ),
        // 目印がリストの入れ物
        (
            "## A\n### 検証\n- a\n- b\n\n1. c\n2. d\n\n- 確認\n## B\n### 検証\n- a\n- b\n\n1. c\n2. d\n",
            "## A\n### 検証\n- a\n- b\n\n1. c\n2. d\n\n## B\n### 検証\n- a\n- b\n\n1. c\n2. d\n\n- 確認\n",
            "「A / 検証 / c」のリストの後ろ → 「B / 検証 / c」のリストの後ろ",
        ),
        // 違う文字になるなら、足さない
        (
            "## A\n### 検証\n- 確認\n## B\n### 検証\n- x\n",
            "## A\n### 検証\n## B\n### 検証\n- x\n- 確認\n",
            "「検証」の先頭 → 「x」の後ろ",
        ),
    ];
    for (base, next, expected) in cases {
        let document = |body: &str| format!("# R\n\n{body}");
        assert_eq!(
            places(&document(base), &document(next)),
            [expected],
            "{next}"
        );
    }
}

// 動く前の場所は、前のドキュメントの親と、すぐ前の兄弟で書く。後で足したものや、名前を変えたあとの文字は出ない
#[test]
fn the_place_before_comes_from_the_document_before() {
    let cases: [(&str, &str, &[&str]); 7] = [
        // 後で足した「確認」が、動く前の場所の近くにある
        (
            "- 公開\n- 設計\n- 実装\n",
            "- 確認\n- 設計\n- 実装\n- 確認\n- 公開\n",
            &["「R」の先頭 → 「確認」の後ろ"],
        ),
        (
            "- 公開\n- 設計\n- 実装\n",
            "- 確認\n- 設計\n- 実装\n- 公開\n",
            &["「R」の先頭 → 「実装」の後ろ"],
        ),
        // 同じ名前の見出しの下で、目印の項目が後で足されたもの
        (
            "## A\n### 検証\n- 公開\n- 設計\n## B\n### 検証\n- 目印\n",
            "## A\n### 検証\n- 目印\n- 設計\n## B\n### 検証\n- 目印\n- 公開\n",
            &["「検証」の先頭 → 「目印」の後ろ"],
        ),
        // すぐ前の兄弟も一緒に動いたもの
        (
            "- x\n- m\n- y\n- z\n",
            "- y\n- z\n- x\n- m\n",
            &[
                "「R」の先頭 → 「z」の後ろ",
                "「x」(旧 #2) の後ろ → 「x」(#4) の後ろ",
            ],
        ),
        // すぐ前の兄弟が消えたもの
        (
            "- 消える\n- m\n- y\n- z\n",
            "- y\n- z\n- m\n",
            &["「消える」の後ろ → 「z」の後ろ"],
        ),
        // すぐ前の兄弟の名前が変わったもの
        (
            "- 画面を作る\n- m\n- y\n- z\n",
            "- 画面を作った\n- y\n- z\n- m\n",
            &["「画面を作る」の後ろ → 「z」の後ろ"],
        ),
        // 親の名前が変わったもの
        (
            "## 画面を作る\n- m\n- y\n## B\n- z\n",
            "## 画面を作った\n- y\n## B\n- z\n- m\n",
            &["「画面を作る」の下 → 「B」の下"],
        ),
    ];
    for (base, next, expected) in cases {
        let document = |body: &str| format!("# R\n\n{body}");
        assert_eq!(places(&document(base), &document(next)), expected, "{next}");
    }
}

// 同じ親の下の別のリストへ動いたものは、何番目のリストかで見分ける
#[test]
fn a_move_to_another_list_of_the_same_parent_names_the_lists() {
    let from_first = |place: &str| format!("{place} (1 番目のリスト) → {place} (2 番目のリスト)");
    let to_first = |place: &str| format!("{place} (2 番目のリスト) → {place} (1 番目のリスト)");
    let (head, top, after) = ("「R」の先頭", "先頭", "「準備」の後ろ");
    let turned = (
        "- 準備\n- 確認\n\n1. 実装\n2. テスト\n",
        "1. 実装\n2. テスト\n\n- 準備\n- 確認\n",
    );
    let one = (
        "- Task\n- Alpha\n- Beta\n\n1. Gamma\n2. Delta\n",
        "- Alpha\n- Beta\n\n1. Task\n2. Gamma\n3. Delta\n",
    );
    let heading = "# R\n\n";
    let around = (
        "- x\n- z\n\n1. m\n2. y\n3. w\n\n- a\n- b\n",
        "- y\n- a\n\n1. m\n2. b\n3. w\n\n- x\n- z\n",
    );
    let same_last = (
        "- Lint\n- End\n\n1. Publish\n2. Test API\n3. Test UI\n\n- Notify\n- Log\n",
        "- Lint\n- Test API\n- Test UI\n- End\n\n+ Publish\n+ Notify\n+ Log\n",
    );
    let third = |place: &str| format!("{place} (1 番目のリスト) → {place} (3 番目のリスト)");
    let cases = [
        (heading, turned, vec![from_first(head), from_first(after)]),
        ("", turned, vec![from_first(top), from_first(after)]),
        (heading, one, vec![from_first(head)]),
        ("", one, vec![from_first(top)]),
        (heading, (one.1, one.0), vec![to_first(head)]),
        // 項目の下のリスト
        (
            "# R\n\n- 親\n",
            (
                "    - x\n    - a\n    - b\n\n    1. c\n    2. d\n",
                "    - a\n    - b\n\n    1. x\n    2. c\n    3. d\n",
            ),
            vec![from_first("「親」の先頭")],
        ),
        // 入れ子のリストと、別の見出しのリストは数えない
        (
            "# R\n\n## A\n\n- z\n\n1. z\n\n## B\n\n",
            (
                "- x\n- a\n    - n\n\n    1. n\n- b\n\n1. c\n2. d\n",
                "- a\n    - n\n\n    1. n\n- b\n\n1. x\n2. c\n3. d\n",
            ),
            vec![from_first("「B」の先頭")],
        ),
        // 項目が 1 つのリストも数える
        (
            heading,
            (
                "- x\n- a\n- b\n\n1. c\n\n- d\n- e\n",
                "- a\n- b\n\n1. c\n\n- x\n- d\n- e\n",
            ),
            vec!["「R」の先頭 (1 番目のリスト) → 「R」の先頭 (3 番目のリスト)".to_string()],
        ),
        // 同じリストの中の、同じ名前の兄弟の後ろどうしは番号
        (
            heading,
            ("- x\n- m\n- x\n- y\n- z\n", "- x\n- x\n- m\n- y\n- z\n"),
            vec!["「x」(旧 #2) の後ろ → 「x」(#3) の後ろ".to_string()],
        ),
        // 前も後も同じ番目のリストの先頭で、まわりの項目が入れ替わったものは、すぐ前のリストの最後の項目
        (
            heading,
            around,
            vec![
                "「R」の先頭 (2 番目のリスト、「z」の次) → 「R」の先頭 (2 番目のリスト、「a」の次)"
                    .to_string(),
                "「y」の後ろ → 「b」の後ろ".to_string(),
                third(head),
                third("「x」の後ろ"),
            ],
        ),
        (
            "",
            around,
            vec![
                "先頭 (2 番目のリスト、「z」の次) → 先頭 (2 番目のリスト、「a」の次)".to_string(),
                "「y」の後ろ → 「b」の後ろ".to_string(),
                third(top),
                third("「x」の後ろ"),
            ],
        ),
        // すぐ前のリストの最後の項目も同じ名前なら、何番目かと、入っているリストの番号
        (
            heading,
            (
                "- x\n- 確認\n\n1. m\n2. y\n3. 確認\n\n- a\n- b\n",
                "- x\n- 確認\n- y\n- 確認\n\n+ m\n+ a\n+ b\n",
            ),
            vec![
                "「R」の先頭 (2 番目のリスト、旧 #5) → 「R」の先頭 (2 番目のリスト、#7)"
                    .to_string(),
            ],
        ),
        (
            heading,
            same_last,
            vec![
                "「Lint」の後ろ → 「Test UI」の後ろ".to_string(),
                "「R」の先頭 (2 番目のリスト、旧 #5) → 「R」の先頭 (2 番目のリスト、#7)"
                    .to_string(),
            ],
        ),
        // 名前のある親がなければ、リストの番号だけ
        (
            "",
            same_last,
            vec![
                "「Lint」の後ろ → 「Test UI」の後ろ".to_string(),
                "リスト (旧 #5) の先頭 → リスト (#7) の先頭".to_string(),
            ],
        ),
        // リストが 1 つだけの側は、番号だけ
        (
            "",
            (
                "# A\n\n## 検証\n\n- m\n- a\n\n## 検証\n\n- d\n- e\n\n1. f\n2. g\n",
                "# A\n\n## 検証\n\n- a\n\n## 検証\n\n- m\n- d\n- e\n\n1. f\n2. g\n",
            ),
            vec!["「検証」(旧 #2) の先頭 → 「検証」の先頭 (1 番目のリスト、#5)".to_string()],
        ),
        // 違う親の下なら、上の名前か番号で見分ける
        (
            "",
            (
                "# A\n\n## 検証\n\n- m\n- a\n\n1. b\n2. c\n\n## 検証\n\n- d\n- e\n\n1. f\n2. g\n",
                "# A\n\n## 検証\n\n- a\n\n1. b\n2. c\n\n## 検証\n\n- d\n- e\n\n1. m\n2. f\n3. g\n",
            ),
            vec![
                "「検証」の先頭 (1 番目のリスト、旧 #3) → 「検証」の先頭 (2 番目のリスト、#11)"
                    .to_string(),
            ],
        ),
    ];
    for (above, (base, next), expected) in cases {
        let document = |body: &str| format!("{M}{above}{body}");
        assert_eq!(places(&document(base), &document(next)), expected, "{next}");
    }
}

// リストが 2 つ以上ある親の下では、先頭と書く側に、いつも何番目のリストかを添える
#[test]
fn the_head_of_one_of_several_lists_says_which_list() {
    let last = (
        "- 設計\n- テスト\n\n1. 本番公開\n2. 監視\n3. 確認\n",
        "- 設計\n- テスト\n\n1. 確認\n2. 本番公開\n3. 監視\n",
    );
    let cases = [
        (
            "# R\n\n",
            last,
            "「監視」の後ろ → 「R」の先頭 (2 番目のリスト)",
        ),
        ("", last, "「監視」の後ろ → 先頭 (2 番目のリスト)"),
        (
            "# R\n\n",
            (last.1, last.0),
            "「R」の先頭 (2 番目のリスト) → 「監視」の後ろ",
        ),
        // 項目が 1 つのリストの先頭
        (
            "# R\n\n",
            ("1. x\n\n- a\n- b\n- c\n", "- a\n- b\n- x\n- c\n"),
            "「R」の先頭 (1 番目のリスト) → 「b」の後ろ",
        ),
        (
            "# R\n\n",
            ("- a\n- b\n- x\n- c\n", "1. x\n\n- a\n- b\n- c\n"),
            "「b」の後ろ → 「R」の先頭 (1 番目のリスト)",
        ),
        // 片方のドキュメントにだけ、リストが 2 つある
        (
            "# R\n\n",
            ("- x\n- a\n- b\n", "- a\n- b\n\n1. x\n2. c\n"),
            "「R」の先頭 → 「R」の先頭 (2 番目のリスト)",
        ),
        // リストが 1 つだけなら添えない。別の見出しの下のリストは数えない
        (
            "# R\n\n## A\n\n- p\n- q\n\n1. r\n\n## B\n\n",
            ("- x\n- a\n- b\n", "- a\n- b\n- x\n"),
            "「B」の先頭 → 「b」の後ろ",
        ),
    ];
    for (above, (base, next), expected) in cases {
        let document = |body: &str| format!("{M}{above}{body}");
        assert_eq!(
            places(&document(base), &document(next)),
            [expected],
            "{next}"
        );
    }
    let (base, next) = SAME_LIST_ORDER;
    assert_eq!(
        places(base, next)[0],
        "「R」の先頭 (2 番目のリスト、「Compile」の次) → 「R」の先頭 (2 番目のリスト、「Test UI」の次)"
    );
}

// 前も後も 2 番目のリストの先頭にいて、その間に前のリストの項目が増えたもの
const SAME_LIST_ORDER: (&str, &str) = (
    "---\nmarkdag: {}\n---\n# R\n\n- Lint\n- Compile\n\n1. Publish\n2. Test API\n3. Test UI\n\n- Notify\n- Log\n",
    "---\nmarkdag: {}\n---\n# R\n\n- Lint\n- Compile\n- Test API\n- Test UI\n\n+ Publish\n+ Notify\n+ Log\n",
);

// 動いたノードの場所の行が、前は前のドキュメントの、後は後のドキュメントのノードで書かれ、前と後が違う文字になること。
// 確かめた行の数を返す
fn assert_places_name_their_own_document(base: &str, next: &str) -> usize {
    // そのノードの、同じ親のすぐ前の兄弟か、なければ親
    let near = |document: &ParsedDocument, id: u32| -> Option<u32> {
        let parent = document.nodes[id as usize - 1].parent;
        let siblings = document.nodes[..id as usize - 1].iter();
        (siblings.rev().find(|node| node.parent == parent)).map_or(parent, |node| Some(node.id))
    };
    let comparison = compare(&input(base), &input(next));
    let text = text_of(&comparison);
    let places = (text.lines()).filter_map(|line| line.strip_prefix("    場所: "));
    let moved = (comparison.diff.nodes.iter()).filter(|node| node.counted && node.moved.is_some());
    let (moved, places): (Vec<_>, Vec<_>) = (moved.collect(), places.collect());
    assert_eq!(moved.len(), places.len(), "{text}");
    for (node, place) in moved.iter().zip(&places) {
        let sides: Vec<&str> = place.split(" → ").collect();
        // 名前の中に矢印のあるもの
        let [before, after] = sides[..] else {
            continue;
        };
        assert_ne!(before, after, "{text}");
        let base_id = node.base_id.expect("前からある");
        let sides = [
            (before, &comparison.base.parsed, base_id),
            (after, &comparison.next.parsed, node.id),
        ];
        for (written, document, id) in sides {
            let numbered = (written.split_once('#'))
                .and_then(|(_, rest)| rest.split_once(')')?.0.parse::<u32>().ok());
            if let Some(numbered) = numbered {
                assert_eq!(near(document, id), Some(numbered), "{text}");
            }
            // 目印と、すぐ前のリストの最後の項目
            let names = written.split(" 番目のリスト、").filter_map(|part| {
                let (_, rest) = part.split_once('「')?;
                Some(rest.rsplit_once('」')?.0)
            });
            let names: Vec<&str> = names.collect();
            if names.is_empty() {
                assert!(written == "一番上" || written.starts_with("先頭"), "{text}");
            }
            for name in names {
                // 名前を途中で切ったものは、残した所だけを見る
                let own = name.rsplit(" / ").next().unwrap_or(name);
                let own = own.trim_end_matches('…');
                let known = |node: &OutlineNode| {
                    own == "(名前なし)" || node.ref_text.contains(own) || node.html.contains(own)
                };
                assert!(document.nodes.iter().any(known), "{own}: {text}");
            }
        }
    }
    places.len()
}

#[test]
fn places_name_the_nodes_of_their_own_document() {
    let samples = samples();
    // 見本ごとに、離れた所の見本を 1 つずつ
    let count: usize = (samples.iter().enumerate().step_by(3))
        .map(|(at, base)| {
            let next = &samples[(at * 31 + 7) % samples.len()];
            assert_places_name_their_own_document(base, next)
        })
        .sum();
    assert!(count > 0);
    let (base, next) = SAME_LIST_ORDER;
    for (base, next) in [(base, next), (next, base)] {
        assert!(assert_places_name_their_own_document(base, next) > 0);
    }
}

// 見本の全部の組。時間がかかるので、最適化したビルドで、名前を指定して実行する
#[test]
#[ignore = "見本の全部の組を比べるので時間がかかる"]
fn places_name_the_nodes_of_their_own_document_in_every_pair() {
    let mut samples = samples();
    samples.extend([SAME_LIST_ORDER.0, SAME_LIST_ORDER.1].map(str::to_string));
    let (taken, count) = (AtomicUsize::new(0), AtomicUsize::new(0));
    std::thread::scope(|scope| {
        for _ in 0..std::thread::available_parallelism().map_or(1, usize::from) {
            scope.spawn(|| {
                while let Some(base) = samples.get(taken.fetch_add(1, Ordering::Relaxed)) {
                    for next in &samples {
                        let places = assert_places_name_their_own_document(base, next);
                        count.fetch_add(places, Ordering::Relaxed);
                    }
                }
            });
        }
    });
    println!("場所の行 {} 件", count.load(Ordering::Relaxed));
}

// 上の名前が最後まで同じ、とても深い所どうしでも、番号で見分けられる
#[test]
fn places_deep_in_the_same_names_get_numbers() {
    let branch = |own: &str| -> String {
        let levels: String = (0..200)
            .map(|level| format!("{}- 段\n", "  ".repeat(level)))
            .collect();
        format!("{levels}{own}")
    };
    let item = format!("{}- 確認\n", "  ".repeat(200));
    let base = format!("# R\n\n{}{}", branch(&item), branch(""));
    let next = format!("# R\n\n{}{}", branch(""), branch(&item));
    assert_eq!(
        places(&base, &next),
        ["「段」(旧 #201) の先頭 → 「段」(#401) の先頭"]
    );
}
