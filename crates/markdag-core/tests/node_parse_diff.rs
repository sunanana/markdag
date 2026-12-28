// 差分の計算が、解析の読み方に沿って比べることを、公開の compare と文字の出力だけで確かめる。
// - 番号、空行、詳細の置き場所、項目の包みなど、図のノードが変わらない書き方の違いは変化にしない
// - 見出しの下に並ぶリスト、表、小見出しは 1 つの兄弟の並びで、動いた・足した・消えたものだけが変化になる
// どれも markdag のキーの有無で変わらない (詳細だけは、キーのあるドキュメントで詳細として比べる)。
use markdag_core::diff::format::report;
use markdag_core::diff::types::{DiffInput, DiffSummary, DocumentDiff, MoveKind};
use markdag_core::diff::{Comparison, compare};

const KEYED: &str = "---\nmarkdag: {}\n---\n";
const TABLE: &str = "| 列 |\n| --- |\n| 値 |\n";

fn input(source: &str) -> DiffInput {
    DiffInput {
        source: source.to_string(),
        ..DiffInput::default()
    }
}

fn compared(base: &str, next: &str) -> Comparison {
    compare(&input(base), &input(next))
}

fn both(base: &str, next: &str) -> [(String, String); 2] {
    ["", KEYED].map(|head| (format!("{head}{base}"), format!("{head}{next}")))
}

// 変化の一覧。足した (+)、消えた (-)、動いた (↪ 別の親、↕ 並べ替え)、中身が変わった (~ と変わった所)
fn changes_of(diff: &DocumentDiff) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for node in diff.nodes.iter().filter(|node| node.counted) {
        let label = &node.label;
        if node.base_id.is_none() {
            lines.push(format!("+ {label}"));
            continue;
        }
        match node.moved.as_ref().map(|moved| moved.kind) {
            Some(MoveKind::Reparent) => lines.push(format!("↪ {label}")),
            Some(MoveKind::Reorder) => lines.push(format!("↕ {label}")),
            None => {}
        }
        let parts = [
            (node.content.is_some(), "中身"),
            (node.details.is_some(), "詳細"),
            (node.task.is_some(), "タスク"),
            (node.node_kind.is_some(), "種類"),
            (node.format.is_some(), "飾り"),
            (node.milestone.is_some(), "マイルストーン"),
        ];
        let parts: Vec<&str> = (parts.iter().filter(|part| part.0))
            .map(|part| part.1)
            .collect();
        if !parts.is_empty() {
            lines.push(format!("~ {label} {}", parts.join("・")));
        }
    }
    let removed = diff.removed.iter().filter(|node| node.counted);
    lines.extend(removed.map(|node| format!("- {}", node.label)));
    lines
}

fn changes(base: &str, next: &str) -> Vec<String> {
    changes_of(&compared(base, next).diff)
}

#[track_caller]
fn assert_changes(base: &str, next: &str, expected: &[&str]) {
    for (base, next) in both(base, next) {
        assert_eq!(changes(&base, &next), expected, "{base:?} → {next:?}");
    }
}

// どちら向きに比べても、図に出る変化がない
#[track_caller]
fn assert_same(base: &str, next: &str) {
    for (base, next) in both(base, next) {
        for (base, next) in [(&base, &next), (&next, &base)] {
            let diff = compared(base, next).diff;
            assert_eq!(diff.summary, DiffSummary::default(), "{base:?} → {next:?}");
            assert_eq!((diff.nodes, diff.removed), (Vec::new(), Vec::new()));
            assert_eq!(
                report(&input(base), &input(next), false),
                "差分はありません (原文の文字は違いますが、図と設定に関わる所は同じです)"
            );
        }
    }
}

#[test]
fn numbered_items_with_blank_lines_only_move() {
    for gap in ["\n", "\n\n"] {
        let list = |names: &[&str]| {
            let items = names.iter().enumerate();
            let items: Vec<String> = items
                .map(|(at, name)| format!("{}. {name}", at + 1))
                .collect();
            format!("# R\n\n{}\n", items.join(gap))
        };
        // 番号だけが変わる
        assert_changes(&list(&["a", "b", "c"]), &list(&["c", "a", "b"]), &["↕ c"]);
        assert_changes(
            &list(&["a", "b", "c"]),
            &list(&["n", "a", "b", "c"]),
            &["+ n"],
        );
        assert_changes(&list(&["a", "b", "c"]), &list(&["b", "c"]), &["- a"]);
        assert_changes(
            &list(&["[x] a", "[ ] b", "[/] c"]),
            &list(&["[/] c", "[x] a", "[ ] b"]),
            &["↕ c"],
        );
        // チェックだけが変わる
        assert_changes(
            &list(&["[ ] a", "b", "[/] c"]),
            &list(&["[x] a", "[-] b", "c"]),
            &["~ a タスク", "~ b タスク", "~ c タスク"],
        );
        assert_changes(
            &list(&["a **強**", "b"]),
            &list(&["a 強", "b"]),
            &["~ a 強 飾り"],
        );
    }
}

#[test]
fn blank_lines_between_items_change_nothing() {
    for (tight, loose) in [
        ("1. a\n2. b\n", "1. a\n\n2. b\n"),
        ("1. a\n2. b\n", "1.  a\n\n2.  b\n"),
        ("7) [ ] a\n8) [x] b\n", "7) [ ] a\n\n8) [x] b\n"),
        ("- [/] a\n- b\n", "- [/] a\n\n- b\n"),
        ("1. a\n   - b\n2. c\n", "1. a\n\n   - b\n\n2. c\n"),
        (
            "1. a\n   ```\n   x\n   ```\n",
            "1. a\n\n   ```\n   x\n   ```\n",
        ),
        ("1.\n   a\n2. b\n", "1. a\n\n2. b\n"),
    ] {
        assert_same(&format!("# R\n\n{tight}"), &format!("# R\n\n{loose}"));
    }
}

// 名前が番号だけになる項目は、名前のないノードとして中身で組にする
#[test]
fn numbered_items_without_a_name_are_paired_by_their_content() {
    for block in ["![図](a.png)", "```\n   x\n   ```"] {
        for gap in ["", "\n"] {
            let base = format!("# R\n\n1. a\n{gap}2. {block}\n{gap}3. c\n");
            let next = format!("# R\n\n1. {block}\n{gap}2. a\n{gap}3. c\n");
            let diff = compared(&base, &next).diff;
            let summary = (diff.summary.moved, diff.summary.added, diff.summary.changed);
            assert_eq!(summary, (1, 0, 0), "{base:?}");
        }
    }
    for block in ["# h", "> q"] {
        let base = format!("# R\n\n1. a\n2. {block}\n3. c\n");
        let next = format!("# R\n\n1. {block}\n2. a\n3. c\n");
        let summary = compared(&base, &next).diff.summary;
        assert_eq!((summary.moved, summary.added, summary.changed), (1, 0, 0));
    }
}

#[test]
fn details_below_the_children_are_compared_as_details() {
    let base = format!("{KEYED}# R\n\n- a\n  > d\n\n  - b\n- c\n");
    let next = |details: &str| format!("{KEYED}# R\n\n- a\n\n  - b\n\n  > {details}\n- c\n");
    assert_eq!(changes(&base, &next("d")), Vec::<String>::new());
    assert_eq!(changes(&next("d"), &base), Vec::<String>::new());
    assert_eq!(changes(&base, &next("e")), ["~ a 詳細"]);
    assert_eq!(changes(&next("d"), &next("e")), ["~ a 詳細"]);
    let without = format!("{KEYED}# R\n\n- a\n\n  - b\n- c\n");
    assert_eq!(changes(&without, &next("d")), ["~ a 詳細"]);
}

// 中の項目を書いた行の外側の項目は図に出ないので、書いても外しても変わらない
#[test]
fn items_that_are_not_drawn_are_not_compared() {
    assert_same("# R\n\n- 1. A\n", "# R\n\n1. A\n");
    assert_same("# R\n\n- - a\n- b\n", "# R\n\n- a\n- b\n");
    assert_same("# R\n\n- - - a\n    - b\n", "# R\n\n- a\n- b\n");
    // 外側の番号は書き直しても変わらず、中の番号だけが名前になる
    assert_same("# R\n\n1. 1. A\n2. 1. B\n", "# R\n\n- 1. A\n- 1. B\n");
    // 効いていない印も図に出ない
    let marked = format!("{KEYED}# R\n\n- z\n- %g\n  - a\n");
    let plain = format!("{KEYED}# R\n\n- z\n- a\n");
    assert_eq!(changes(&marked, &plain), Vec::<String>::new());
    assert_eq!(changes(&plain, &marked), Vec::<String>::new());
}

#[test]
fn an_inner_list_between_the_items_of_an_outer_list_moves_with_them() {
    let base = "# R\n\n1. A\n2. - B\n3. C\n";
    assert_changes(base, "# R\n\n1. C\n2. A\n3. - B\n", &["↕ C"]);
    assert_changes(base, "# R\n\n1. - B\n2. A\n3. C\n", &["↕ A"]);
    assert_changes(base, "# R\n\n1. A\n2. C\n", &["- B"]);
    assert_changes(base, "# R\n\n1. A\n2. - B\n   - N\n3. C\n", &["+ N"]);
    // 同じ名前の兄弟の後ろどうしの並べ替えは、親の下で初めて出た順に数えたリストの番号で書き分ける
    let place = |base: &str, next: &str| {
        let (base, next) = (format!("# R\n\n{base}"), format!("# R\n\n{next}"));
        report(&input(&base), &input(&next), false)
    };
    let text = place(
        "1. A\n2. M\n3. - A\n   - x\n4. C\n",
        "1. A\n2. x\n3. M\n4. - A\n5. C\n",
    );
    let lists = "「A」の後ろ (2 番目のリスト) → 「A」の後ろ (1 番目のリスト)";
    assert!(text.contains(lists), "{text}");
    // 間に別のリストがあっても、続きは同じリスト。場所はノードの番号で書き分ける
    let text = place("1. A\n2. - B\n3. A\n4. x\n", "1. A\n2. x\n3. - B\n4. A\n");
    let numbers = "「A」(旧 #4) の後ろ → 「A」(#2) の後ろ";
    assert!(text.contains(numbers), "{text}");
}

#[test]
fn lists_tables_and_headings_side_by_side_are_one_row_of_siblings() {
    let (list, numbered, small) = ("- a\n- b\n", "1. x\n2. y\n", "### S\n\n- s\n");
    let page = |parts: &[&str]| format!("# R\n\n## A\n\n{}\n## Z\n", parts.join("\n"));
    let base = page(&[list, TABLE, numbered, small]);
    for (next, expected) in [
        (page(&[list, numbered, small]), vec!["- "]),
        (page(&[list, TABLE, small]), vec!["- x", "- y"]),
        (page(&[list, TABLE, numbered]), vec!["- S", "- s"]),
        (page(&[TABLE, list, numbered, small]), vec!["↕ "]),
        (
            page(&[list, TABLE, "1. x\n2. n\n3. y\n", small]),
            vec!["+ n"],
        ),
        (
            page(&[list, TABLE, numbered, "```\nx\n```\n", small]),
            vec!["+ "],
        ),
        // 間の空行や、リストの分け方だけが違う
        (page(&["- a\n\n- b\n", TABLE, numbered, small]), vec![]),
    ] {
        assert_changes(&base, &next, &expected);
        // 逆向きは、足したものと消えたものが入れ替わる
        for (base, next) in both(&base, &next) {
            let (there, back) = (compared(&base, &next).diff, compared(&next, &base).diff);
            let counts = |diff: &DocumentDiff| {
                let summary = &diff.summary;
                (summary.added, summary.removed, summary.moved)
            };
            let (added, removed, moved) = counts(&there);
            assert_eq!(counts(&back), (removed, added, moved), "{next:?}");
        }
    }
    // 項目を隣のリストへ移しても、親は見出しのまま
    assert_changes(
        "# R\n\n- a\n- b\n\n1. x\n2. y\n",
        "# R\n\n- b\n\n1. x\n2. a\n3. y\n",
        &["↕ a"],
    );
    // 隣のリストとつないだだけなら、図は同じ
    assert_same("# R\n\n- a\n- b\n\n* c\n", "# R\n\n- a\n- b\n- c\n");
}

// 消えたノードの場所は、書いてあった順のまま、残った兄弟の間になる
#[test]
fn removed_nodes_of_different_lists_keep_their_place() {
    let base = "# R\n\n- a\n- p\n\n1. q\n2. r\n\n* s\n* b\n";
    let next = "# R\n\n- a\n- n\n- b\n";
    for (base, next) in both(base, next) {
        let diff = compared(&base, &next).diff;
        let after: Vec<String> = (diff.removed.iter())
            .map(|node| {
                let parent = node.at.parent.as_ref().map_or("", |node| &node.label);
                let after = node.at.after.as_ref().map_or("", |node| &node.label);
                format!("{} {parent}/{after}", node.label)
            })
            .collect();
        // s は b と同じリストなので b のすぐ手前、ほかは a のあと
        assert_eq!(after, ["p R/a", "q R/p", "r R/q", "s R/n"]);
    }
}

#[test]
fn a_byte_order_mark_changes_nothing() {
    for body in [
        "# R\n\n- a\n",
        "---\nmarkdag:\n    direction: LR\n---\n# R\n\n- a %g\n  > d\n",
        "---\r\nmarkdag: {}\r\n---\r\n# R\r\n\r\n- a\r\n",
        "---\nmarkdag: {}\n---\n# R\n\n- a\r- b\n  > d\n",
        "- [ ] a\r- b\n",
    ] {
        for mark in ["\u{feff}", "\u{feff}\u{feff}"] {
            let marked = format!("{mark}{body}");
            assert_eq!(changes(body, &marked), Vec::<String>::new(), "{body:?}");
            let diff = compared(body, &marked).diff;
            assert_eq!(diff.summary, DiffSummary::default(), "{body:?}");
            assert_eq!(diff.frontmatter, Vec::new(), "{body:?}");
            // 行の番号と、変わった行の中身も、マークのない文書と同じ
            let next = body.replace("- a", "- a2");
            let plain = compared(body, &next).diff;
            let both_marked = compared(&marked, &format!("{mark}{next}")).diff;
            assert_eq!(plain, both_marked, "{body:?}");
        }
    }
}
