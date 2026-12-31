// BOM (U+FEFF) で始まり、1 行目がリストの項目か見出しの文書で、行を足す・消す・移す操作 (addChild、addSibling、addSiblingBefore、
// deleteNodes、moveNode) が、BOM のない同じ文書と同じに通ることのテスト。
// - 書き換えたあとの原文は「BOM + BOM のない文書での結果」。選ぶノードと名前の入力を開くノード、知らせも同じ
// - 書き換えで 1 行目に上がった行の頭に、もともと U+FEFF があっても、減らさない
// 公開の edit_source と parse_document だけを使う。操作の相手は、操作を当てる原文の解析の id と refText で指す。
// 関数名は `cargo test -p markdag-core edit_` で選ばれるよう edit_ で始める
use markdag_core::edit::edit_source;
use markdag_core::parse::parse_document;
use markdag_core::types::{
    EditNote, EditOp, EditReasonCode, EditRename, EditSelection, EditSourceResult, LineSplice,
    NodeTarget, OutlineNode,
};

// ---- 入出力の補助 ----

const BOM: char = '\u{FEFF}';
const NEW: &str = "新しいノード";
const TASK_MARKS: [&str; 5] = ["[ ]", "[/]", "[x]", "[X]", "[-]"];

/// ノードの id と refText
type Named = (u32, String);

/// 書き換えた結果を、原文の全体と相手のノードで見る形
#[derive(Debug, Clone, PartialEq)]
struct Edited {
    text: String,
    select: Vec<Named>,
    rename: Option<Named>,
    notes: Vec<EditNote>,
    splices: Vec<LineSplice>,
}

#[derive(Debug, Clone, PartialEq)]
enum Outcome {
    Edited(Edited),
    Unchanged(Option<EditReasonCode>),
    Refused(EditReasonCode),
}

fn named(target: &NodeTarget) -> Named {
    (target.id as u32, target.ref_text.clone())
}

// 包みの継ぎ足しの写し: splices を後ろから原文の行に当てる
fn applied(source: &str, splices: &[LineSplice]) -> String {
    let mut lines: Vec<String> = source.split('\n').map(str::to_string).collect();
    for splice in splices.iter().rev() {
        let start = splice.start as usize;
        let end = start + splice.delete_count as usize;
        lines.splice(start..end, splice.lines.clone());
    }
    lines.join("\n")
}

fn outcome(source: &str, op: &EditOp) -> Outcome {
    match edit_source(source, op) {
        EditSourceResult::Edited {
            splices,
            select,
            rename,
            notes,
            tag: _,
        } => Outcome::Edited(Edited {
            text: applied(source, &splices),
            select: match &select {
                EditSelection::Nodes { nodes } => nodes.iter().map(named).collect(),
                EditSelection::Empty => Vec::new(),
                other => panic!("この操作はノードを選ぶ: {other:?}"),
            },
            rename: rename.map(|rename| match rename {
                EditRename::Node { node } => named(&node),
                EditRename::Group { id } => panic!("この操作はグループの名前を開かない: {id}"),
            }),
            notes,
            splices,
        }),
        EditSourceResult::Unchanged { reason } => {
            Outcome::Unchanged(reason.map(|reason| reason.code))
        }
        EditSourceResult::Refused { reason } => Outcome::Refused(reason.code),
    }
}

fn edited(source: &str, op: &EditOp) -> Edited {
    match outcome(source, op) {
        Outcome::Edited(edited) => edited,
        other => panic!("書き換えるはず: {source:?} {op:?}: {other:?}"),
    }
}

fn nodes_of(source: &str) -> Vec<OutlineNode> {
    parse_document(source).nodes
}

fn name_of(source: &str, id: u32) -> String {
    nodes_of(source)
        .into_iter()
        .find(|node| node.id == id)
        .unwrap_or_else(|| panic!("id {id} のノードがある: {source:?}"))
        .ref_text
}

fn target(source: &str, id: u32) -> NodeTarget {
    NodeTarget {
        id: f64::from(id),
        ref_text: name_of(source, id),
    }
}

fn add_child(source: &str, parent: u32) -> EditOp {
    EditOp::AddChild {
        parent: target(source, parent),
        label: NEW.to_string(),
    }
}

fn add_sibling(source: &str, node: u32) -> EditOp {
    EditOp::AddSibling {
        node: target(source, node),
        label: NEW.to_string(),
    }
}

fn add_sibling_before(source: &str, node: u32) -> EditOp {
    EditOp::AddSiblingBefore {
        node: target(source, node),
        label: NEW.to_string(),
    }
}

fn delete(source: &str, nodes: &[u32]) -> EditOp {
    EditOp::DeleteNodes {
        nodes: nodes.iter().map(|&id| target(source, id)).collect(),
    }
}

fn move_to(source: &str, node: u32, parent: u32) -> EditOp {
    EditOp::MoveNode {
        node: target(source, node),
        parent: target(source, parent),
    }
}

fn with_bom(source: &str) -> String {
    format!("{BOM}{source}")
}

/// 名前とタスクの状態を除いたノードの形: id、親、行の範囲
type NodeShape = (u32, Option<u32>, Option<(u32, u32)>);

fn shape_of(source: &str) -> Vec<NodeShape> {
    nodes_of(source)
        .into_iter()
        .map(|node| {
            let lines = node.lines.map(|lines| (lines.start, lines.end));
            (node.id, node.parent, lines)
        })
        .collect()
}

fn ids(nodes: &[Named]) -> Vec<u32> {
    nodes.iter().map(|(id, _)| *id).collect()
}

/// BOM のある文書での結果 (bommed) が、BOM のない同じ文書での結果 (plain) と合わない所。
/// replaced は、もとの 1 行目が 1 行目でなくなる (消す、移す、上に足す) か。同じ字の別の行が上がるときも真
fn mismatch(source: &str, plain: &Outcome, bommed: &Outcome, replaced: bool) -> Option<String> {
    let (plain, bommed) = match (plain, bommed) {
        (Outcome::Edited(plain), Outcome::Edited(bommed)) => (plain, bommed),
        (plain, bommed) if plain == bommed => return None,
        (Outcome::Edited(_), other) => return Some(format!("通るはずが {other:?}")),
        (plain, bommed) => return Some(format!("{plain:?} のはずが {bommed:?}")),
    };
    let expected = Edited {
        text: with_bom(&plain.text),
        splices: bommed.splices.clone(),
        ..plain.clone()
    };
    if *bommed != expected {
        return Some(format!("{expected:?} のはずが {bommed:?}"));
    }
    for (id, name) in bommed.select.iter().chain(&bommed.rename) {
        let read = name_of(&bommed.text, *id);
        if *name != read {
            return Some(format!(
                "返した refText {name:?} が、返した原文の解析 {read:?} と違う"
            ));
        }
    }
    // 残る 1 行目の字が変わらなければ、差し替えに入れない (包みが原文の字のまま残す)
    if !replaced
        && bommed.text.split('\n').next() == source.split('\n').next()
        && let Some(splice) = bommed
            .splices
            .iter()
            .find(|splice| splice.start == 0 && splice.delete_count > 0)
    {
        return Some(format!("変わらない 1 行目を差し替えている: {splice:?}"));
    }
    None
}

fn assert_no_failures(failures: &[String], checked: usize) {
    assert!(
        failures.is_empty(),
        "{checked} 件のうち {} 件が合わない:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

// ---- 1 つ目の項目の編集 ----

/// (操作の名前, 原文に当てる操作, BOM のない文書での期待, 選ぶノードの id, 足す操作か)
type FirstItemCase = (&'static str, fn(&str) -> EditOp, &'static str, u32, bool);

// 番号付きの 3 項目。1 (容器) / 2 a / 3 b / 4 c
const NUMBERED: &str = "1. a\n2. b\n3. c\n";
const NUMBERED_CASES: [FirstItemCase; 6] = [
    (
        "1 つ目を消す",
        |s| delete(s, &[2]),
        "1. b\n2. c\n",
        1,
        false,
    ),
    (
        "1 つ目の下に兄弟を足す",
        |s| add_sibling(s, 2),
        "1. a\n2. 新しいノード\n3. b\n4. c\n",
        3,
        true,
    ),
    (
        "1 つ目の上に兄弟を足す",
        |s| add_sibling_before(s, 2),
        "1. 新しいノード\n2. a\n3. b\n4. c\n",
        2,
        true,
    ),
    (
        "1 つ目に子を足す",
        |s| add_child(s, 2),
        "1. a\n    - 新しいノード\n2. b\n3. c\n",
        3,
        true,
    ),
    (
        "2 つ目を 1 つ目の子へ移す",
        |s| move_to(s, 3, 2),
        "1. a\n    - b\n2. c\n",
        3,
        false,
    ),
    (
        "1 つ目を 2 つ目の子へ移す",
        |s| move_to(s, 2, 3),
        "1. b\n    - a\n2. c\n",
        3,
        false,
    ),
];

// 箇条の 3 項目。1 (容器) / 2 a / 3 b / 4 c
const BULLETS: &str = "- a\n- b\n- c\n";
const BULLET_CASES: [FirstItemCase; 6] = [
    ("1 つ目を消す", |s| delete(s, &[2]), "- b\n- c\n", 1, false),
    (
        "1 つ目の下に兄弟を足す",
        |s| add_sibling(s, 2),
        "- a\n- 新しいノード\n- b\n- c\n",
        3,
        true,
    ),
    (
        "1 つ目の上に兄弟を足す",
        |s| add_sibling_before(s, 2),
        "- 新しいノード\n- a\n- b\n- c\n",
        2,
        true,
    ),
    (
        "1 つ目に子を足す",
        |s| add_child(s, 2),
        "- a\n    - 新しいノード\n- b\n- c\n",
        3,
        true,
    ),
    (
        "2 つ目を 1 つ目の子へ移す",
        |s| move_to(s, 3, 2),
        "- a\n    - b\n- c\n",
        3,
        false,
    ),
    (
        "1 つ目を 2 つ目の子へ移す",
        |s| move_to(s, 2, 3),
        "- b\n    - a\n- c\n",
        3,
        false,
    ),
];

fn assert_first_item_cases(source: &str, cases: &[FirstItemCase]) {
    let bommed = with_bom(source);
    let seen = |edited: Edited| (edited.text, edited.select, edited.rename, edited.notes);
    let mut failures = Vec::new();
    for &(name, op, after, chosen, adds) in cases {
        let chosen = (chosen, name_of(after, chosen));
        let expected = |text: String| {
            (
                text,
                vec![chosen.clone()],
                adds.then(|| chosen.clone()),
                Vec::new(),
            )
        };
        assert_eq!(
            seen(edited(source, &op(source))),
            expected(after.to_string()),
            "BOM のない文書での {name}"
        );
        match outcome(&bommed, &op(&bommed)) {
            Outcome::Edited(result) => {
                let (result, expected) = (seen(result), expected(with_bom(after)));
                if result != expected {
                    failures.push(format!("{name}: {expected:?} のはずが {result:?}"));
                }
            }
            other => failures.push(format!("{name}: 通るはずが {other:?}")),
        }
    }
    assert_no_failures(&failures, cases.len());
}

#[test]
fn edit_bom_numbered_list_edits_the_first_item_like_the_list_without_a_bom() {
    assert_first_item_cases(NUMBERED, &NUMBERED_CASES);
}

#[test]
fn edit_bom_bullet_list_edits_the_first_item_like_the_list_without_a_bom() {
    assert_first_item_cases(BULLETS, &BULLET_CASES);
}

// ---- BOM のない文書との突き合わせ ----

/// 5 つの操作を全部のノードに当てる組: 足すのは 1 つずつ、消すのは 1 つと 2 つの組、移すのは相手との全部の組。
/// 真偽は、もとの 1 行目が 1 行目でなくなるはずの操作か (BOM のない文書で通るとき)
fn all_ops(source: &str) -> Vec<(String, EditOp, bool)> {
    let nodes = nodes_of(source);
    let all: Vec<u32> = nodes.iter().map(|node| node.id).collect();
    // 容器の行は最初の項目の行から始まるので、1 行目のノードは、1 行目から始まるいちばん内側のノード。
    // 親のないノード (ルート) は除く (兄弟を上に足しても子になり、消すのと移すのは断るので、1 行目は残る)
    let first = nodes
        .iter()
        .rfind(|node| node.lines.as_ref().is_some_and(|lines| lines.start == 0))
        .filter(|node| node.parent.is_some())
        .map(|node| node.id);
    let is_first = |id: u32| Some(id) == first;
    let mut ops = Vec::new();
    for &id in &all {
        ops.push((format!("{id} に子"), add_child(source, id), false));
        ops.push((format!("{id} の下"), add_sibling(source, id), false));
        ops.push((
            format!("{id} の上"),
            add_sibling_before(source, id),
            is_first(id),
        ));
        ops.push((format!("{id} を消す"), delete(source, &[id]), is_first(id)));
        for &other in all.iter().filter(|&&other| other > id) {
            ops.push((
                format!("{id} と {other} を消す"),
                delete(source, &[id, other]),
                is_first(id) || is_first(other),
            ));
        }
        for &parent in &all {
            ops.push((
                format!("{id} を {parent} の子へ"),
                move_to(source, id, parent),
                is_first(id),
            ));
        }
    }
    ops
}

/// 文書ごとに全部の操作を BOM の有無で当てて比べる
fn assert_same_as_without_bom(sources: &[&str]) {
    let mut failures = Vec::new();
    let mut checked = 0;
    let mut passed = 0;
    for &source in sources {
        let bommed = with_bom(source);
        assert_eq!(
            shape_of(source),
            shape_of(&bommed),
            "BOM の有無で木の形は変わらない: {source:?}"
        );
        for ((name, op, replaced), (_, bommed_op, _)) in
            all_ops(source).into_iter().zip(all_ops(&bommed))
        {
            let plain = outcome(source, &op);
            checked += 1;
            passed += usize::from(matches!(plain, Outcome::Edited(_)));
            let result = outcome(&bommed, &bommed_op);
            if let Some(reason) = mismatch(&bommed, &plain, &result, replaced) {
                failures.push(format!("{source:?} の {name}: {reason}"));
            }
        }
    }
    assert!(
        passed * 2 > checked,
        "例が操作を断らせてばかりいないこと: {checked} 件のうち {passed} 件が通る"
    );
    assert_no_failures(&failures, checked);
}

#[test]
fn edit_bom_every_op_on_lists_matches_the_document_without_a_bom() {
    assert_same_as_without_bom(&[
        "1. a\n2. b\n3. c\n",
        "3) a\n4) b\n5) c\n",
        "- a\n- b\n- c\n",
        "* a\n* b\n* c\n",
        // 全部同じ番号
        "1. a\n1. b\n1. c\n",
        // 1 つ目を消すと、同じ字の別の行が 1 行目に上がる
        "- a\n- a\n- c\n",
        // 入れ子 (空白とタブ。3 桁の字下げで入る子)
        "- a\n    - a1\n    - a2\n- b\n    - b1\n",
        "1. a\n    1. a1\n    2. a2\n2. b\n",
        "- a\n\t- a1\n\t- a2\n- b\n",
        "9. a\n   - k\n10. b\n",
        // 字下げのある 1 行目
        "  - a\n  - b\n  - c\n",
        " 1. a\n 2. b\n 3. c\n",
        // 詳細と続きの段落のある 1 つ目
        "- a\n    > 詳細\n\n    続きの段落\n- b\n- c\n",
        "1. a\n    > 詳細\n2. b\n3. c\n",
        // 空の項目
        "-\n- b\n- c\n",
        "1. a\n2.\n3. c\n",
        // 項目が 1 つ (改行で終わる、終わらない)
        "- a\n",
        "- a",
        "1. a\n",
        "1. a",
        // 項目の間の空行
        "- a\n\n- b\n\n- c\n",
        "1. a\n\n2. b\n\n3. c\n",
        // CRLF
        "1. a\r\n2. b\r\n3. c\r\n",
        "- a\r\n    - a1\r\n- b\r\n- c",
    ]);
}

#[test]
fn edit_bom_every_op_on_headings_matches_the_document_without_a_bom() {
    assert_same_as_without_bom(&[
        "# A\n# B\n# C\n",
        "# A\n\n- x\n- y\n\n# B\n\n# C\n",
        "A\n===\n\nB\n===\n\nC\n===\n",
        " # A\n # B\n # C\n",
    ]);
}

// ---- 新しい 1 行目がタスク ----

#[test]
fn edit_bom_stays_when_a_task_becomes_the_first_line() {
    let mut failures = Vec::new();
    let mut checked = 0;
    for mark in TASK_MARKS {
        // (操作の名前, BOM のない原文, 当てる操作, BOM のない文書での期待)。1 (容器) / 2 a / 3 b / 4 c
        let second = format!("- a\n- {mark} b\n- c\n");
        let numbered = format!("1. a\n2. {mark} b\n3. c\n");
        let task_first = format!("- {mark} a\n- b\n- c\n");
        type TaskCase = (&'static str, String, fn(&str) -> EditOp, String);
        let cases: [TaskCase; 5] = [
            (
                "1 つ目を消す",
                second.clone(),
                |s| delete(s, &[2]),
                format!("- {mark} b\n- c\n"),
            ),
            (
                "1 つ目を 2 つ目の子へ移す",
                second,
                |s| move_to(s, 2, 3),
                format!("- {mark} b\n    - a\n- c\n"),
            ),
            (
                "番号付きの 1 つ目を消す",
                numbered.clone(),
                |s| delete(s, &[2]),
                format!("1. {mark} b\n2. c\n"),
            ),
            (
                "番号付きの 1 つ目を 3 つ目の子へ移す",
                numbered,
                |s| move_to(s, 2, 4),
                format!("1. {mark} b\n2. c\n    - a\n"),
            ),
            (
                "タスクの 1 つ目の上に兄弟を足す",
                task_first,
                |s| add_sibling_before(s, 2),
                format!("- [ ] {NEW}\n- {mark} a\n- b\n- c\n"),
            ),
        ];
        for (name, source, op, expected) in cases {
            let plain = outcome(&source, &op(&source));
            assert!(
                matches!(&plain, Outcome::Edited(plain) if plain.text == expected),
                "BOM のない文書での {mark} の {name}: {plain:?}"
            );
            let bommed = with_bom(&source);
            checked += 1;
            if let Some(reason) = mismatch(&bommed, &plain, &outcome(&bommed, &op(&bommed)), true) {
                failures.push(format!("{mark} の {name}: {reason}"));
            }
        }
    }
    assert_no_failures(&failures, checked);
}

#[test]
fn edit_bom_every_op_on_tasks_matches_the_document_without_a_bom() {
    assert_same_as_without_bom(&[
        "- [ ] a\n- [/] b\n- [x] c\n- [X] d\n- [-] e\n",
        "- [/] a\n    - [ ] a1\n- b\n- [-] c\n",
        // 1 行目のタスクがルートになる (上に足しても子になり、1 行目は残る)
        "- [/] a",
        "1. [X] a\n2. b\n3. [x] c\n",
        "- a\n    - [ ] a1\n- [ ] b\n- c\n",
        "# A\n# [ ] B\n# C\n",
        "# [/] A\n# B\n# C\n",
    ]);
}

// ---- 1 行目がタスクのまま変わらない ----

#[test]
fn edit_bom_stays_when_the_task_on_the_first_line_stays() {
    let mut failures = Vec::new();
    let mut checked = 0;
    for mark in TASK_MARKS {
        // 1 (容器) / 2 a / 3 b / 4 c
        let flat = format!("- {mark} a\n- b\n- c\n");
        // 1 (容器) / 2 a / 3 k / 4 b / 5 c
        let nested = format!("- {mark} a\n    - k\n- b\n- c\n");
        type StayCase = (&'static str, String, fn(&str) -> EditOp, String, u32);
        let cases: [StayCase; 5] = [
            (
                "1 つ目に子を足す",
                flat.clone(),
                |s| add_child(s, 2),
                format!("- {mark} a\n    - {NEW}\n- b\n- c\n"),
                3,
            ),
            (
                "1 つ目の下に兄弟を足す",
                flat.clone(),
                |s| add_sibling(s, 2),
                format!("- {mark} a\n- [ ] {NEW}\n- b\n- c\n"),
                3,
            ),
            (
                "2 つ目を消す",
                flat.clone(),
                |s| delete(s, &[3]),
                format!("- {mark} a\n- c\n"),
                1,
            ),
            (
                "2 つ目を 1 つ目の子へ移す",
                flat,
                |s| move_to(s, 3, 2),
                format!("- {mark} a\n    - b\n- c\n"),
                3,
            ),
            // 選ぶノードが 1 行目のノードになる
            (
                "1 つ目の子を消す",
                nested,
                |s| delete(s, &[3]),
                format!("- {mark} a\n- b\n- c\n"),
                2,
            ),
        ];
        for (name, source, op, expected, chosen) in cases {
            let plain = outcome(&source, &op(&source));
            assert!(
                matches!(&plain, Outcome::Edited(plain)
                    if plain.text == expected && ids(&plain.select) == [chosen]),
                "BOM のない文書での {mark} の {name}: {plain:?}"
            );
            let bommed = with_bom(&source);
            checked += 1;
            if let Some(reason) = mismatch(&bommed, &plain, &outcome(&bommed, &op(&bommed)), false)
            {
                failures.push(format!("{mark} の {name}: {reason}"));
            }
        }
    }
    assert_no_failures(&failures, checked);
}

// ---- BOM のあとが frontmatter、段落、空行の文書と、BOM が 2 つ続く文書 ----

fn select_only(text: &str, id: u32, name: &str) -> Outcome {
    kept(text, id, name, false)
}

fn select_and_rename(text: &str, id: u32) -> Outcome {
    kept(text, id, NEW, true)
}

// 知らせのない書き換え (差し替えの列は比べない)
fn kept(text: &str, id: u32, name: &str, adds: bool) -> Outcome {
    let chosen = (id, name.to_string());
    Outcome::Edited(Edited {
        text: text.to_string(),
        select: vec![chosen.clone()],
        rename: adds.then_some(chosen),
        notes: Vec::new(),
        splices: Vec::new(),
    })
}

fn assert_outcomes(source: &str, cases: Vec<(&str, EditOp, Outcome)>) {
    for (name, op, expected) in cases {
        let result = match outcome(source, &op) {
            Outcome::Edited(edited) => Outcome::Edited(Edited {
                splices: Vec::new(),
                ..edited
            }),
            other => other,
        };
        assert_eq!(result, expected, "{source:?} の {name}");
    }
}

#[test]
fn edit_bom_before_frontmatter_follows_the_settings() {
    // BOM のあとの frontmatter も設定として読む。消したノードを指す行も消える
    let list = "# R\n- a\n- b\n";
    let settings = "---\nmarkdag:\n    relations:\n        depends: a --> b\n---\n";
    let source = format!("{settings}{list}");
    let plain = outcome(&source, &delete(&source, &[2]));
    assert!(
        matches!(&plain, Outcome::Edited(plain)
            if !plain.text.contains("a --> b") && plain.notes.len() == 1),
        "BOM のない文書での a を消す: {plain:?}"
    );
    let bommed = with_bom(&source);
    let result = outcome(&bommed, &delete(&bommed, &[2]));
    assert_eq!(mismatch(&bommed, &plain, &result, false), None);
}

#[test]
fn edit_bom_before_empty_frontmatter_fences_stays() {
    // 1 (容器) / 2 a / 3 b / 4 c
    let source = "\u{FEFF}---\n---\n- a\n- b\n- c\n";
    assert_outcomes(
        source,
        vec![
            (
                "a に子",
                add_child(source, 2),
                select_and_rename("\u{FEFF}---\n---\n- a\n    - 新しいノード\n- b\n- c\n", 3),
            ),
            (
                "a の下",
                add_sibling(source, 2),
                select_and_rename("\u{FEFF}---\n---\n- a\n- 新しいノード\n- b\n- c\n", 3),
            ),
            (
                "a の上",
                add_sibling_before(source, 2),
                select_and_rename("\u{FEFF}---\n---\n- 新しいノード\n- a\n- b\n- c\n", 2),
            ),
            (
                "a を消す",
                delete(source, &[2]),
                select_only("\u{FEFF}---\n---\n- b\n- c\n", 1, ""),
            ),
            (
                "a を b の子へ",
                move_to(source, 2, 3),
                select_only("\u{FEFF}---\n---\n- b\n    - a\n- c\n", 3, "a"),
            ),
            (
                "b を a の子へ",
                move_to(source, 3, 2),
                select_only("\u{FEFF}---\n---\n- a\n    - b\n- c\n", 3, "b"),
            ),
        ],
    );
}

#[test]
fn edit_bom_written_twice_stays() {
    // 1 (容器) / 2 A / 3 B / 4 C
    let source = "\u{FEFF}\u{FEFF}A\n===\n# B\n# C\n";
    assert_outcomes(
        source,
        vec![
            (
                "A を消す",
                delete(source, &[2]),
                select_only("\u{FEFF}\u{FEFF}# B\n# C\n", 1, ""),
            ),
            (
                "A の上",
                add_sibling_before(source, 2),
                select_and_rename("\u{FEFF}\u{FEFF}# 新しいノード\n\nA\n===\n# B\n# C\n", 2),
            ),
        ],
    );
}

#[test]
fn edit_bom_on_a_line_that_is_neither_item_nor_heading_stays() {
    // BOM だけの文書
    let source = "\u{FEFF}";
    assert_outcomes(
        source,
        vec![(
            "ルートに子",
            add_child(source, 1),
            select_and_rename("\u{FEFF}- 新しいノード\n", 1),
        )],
    );

    // BOM だけの行か段落のあとに続くリスト。1 (容器) / 2 a / 3 b
    for head in ["\u{FEFF}\n", "\u{FEFF}段落\n\n"] {
        let source = &format!("{head}- a\n- b\n");
        let after = |list: &str| format!("{head}{list}");
        assert_outcomes(
            source,
            vec![
                (
                    "a に子",
                    add_child(source, 2),
                    select_and_rename(&after("- a\n    - 新しいノード\n- b\n"), 3),
                ),
                (
                    "a の下",
                    add_sibling(source, 2),
                    select_and_rename(&after("- a\n- 新しいノード\n- b\n"), 3),
                ),
                (
                    "a の上",
                    add_sibling_before(source, 2),
                    select_and_rename(&after("- 新しいノード\n- a\n- b\n"), 2),
                ),
                (
                    "a を消す",
                    delete(source, &[2]),
                    // 残った 1 つがルートになる
                    select_only(&after("- b\n"), 1, "b"),
                ),
                (
                    "a を b の子へ",
                    move_to(source, 2, 3),
                    select_only(&after("- b\n    - a\n"), 2, "a"),
                ),
            ],
        );
    }
}

#[test]
fn edit_bom_with_a_stale_ref_text_is_refused_as_stale() {
    let refused = |source: &str, stale: NodeTarget, other: u32| {
        let label = NEW.to_string();
        let ops = [
            EditOp::AddChild {
                parent: stale.clone(),
                label: label.clone(),
            },
            EditOp::AddSibling {
                node: stale.clone(),
                label: label.clone(),
            },
            EditOp::AddSiblingBefore {
                node: stale.clone(),
                label,
            },
            EditOp::DeleteNodes {
                nodes: vec![target(source, other), stale.clone()],
            },
            EditOp::MoveNode {
                node: stale.clone(),
                parent: target(source, other),
            },
            EditOp::MoveNode {
                node: target(source, other),
                parent: stale,
            },
        ];
        for op in ops {
            assert_eq!(
                outcome(source, &op),
                Outcome::Refused(EditReasonCode::StaleNode),
                "{source:?}: {op:?}"
            );
        }
    };
    let stale = |id: f64, ref_text: &str| NodeTarget {
        id,
        ref_text: ref_text.to_string(),
    };
    refused("\u{FEFF}- a\n- b\n- c\n", stale(2.0, "古い名前"), 3);
    refused("\u{FEFF}- a\n- b\n- c\n", stale(9.0, "a"), 3);
    // BOM のすぐあとのタスクの記号は名前に入らない
    let source = "\u{FEFF}- [/] a\n- b\n- c\n";
    assert_eq!(name_of(source, 2), "a");
    refused(source, stale(2.0, "[/] a"), 3);
}

// ---- 本文の U+FEFF が 1 行目に上がる ----

#[test]
fn edit_bom_in_the_body_that_reaches_the_first_line_is_not_shortened() {
    for (source, after) in [
        // 1 (ルート) / 2 a / 3 b / 4 c / 5 d
        (
            "- a\n  ---\n\u{FEFF}x\n\n- b\n+ c\n+ d\n",
            "\u{FEFF}x\n\n- b\n+ c\n+ d\n",
        ),
        // 1 (ルート) / 2 A / 3 B / 4 C / 5 D
        (
            "# A\n\u{FEFF}B\n===\n# C\n# D\n",
            "\u{FEFF}B\n===\n# C\n# D\n",
        ),
    ] {
        let plain = outcome(source, &delete(source, &[2]));
        assert!(
            matches!(&plain, Outcome::Edited(plain) if plain.text == after && plain.notes.is_empty()),
            "{source:?}: {plain:?}"
        );
        let bommed = with_bom(source);
        let result = outcome(&bommed, &delete(&bommed, &[2]));
        assert_eq!(mismatch(&bommed, &plain, &result, true), None, "{source:?}");
        // 続けて消すと、上がっていた行の U+FEFF は、文書の先頭の BOM として残る
        let again = edited(&with_bom(after), &delete(&with_bom(after), &[2]));
        let plain_again = edited(after, &delete(after, &[2]));
        assert_eq!(again.text, with_bom(&plain_again.text), "{source:?}");
    }
}

#[test]
fn edit_bom_in_the_body_that_would_become_a_mark_stays_below_a_blank_line() {
    // 段落の行が 1 行目に上がると項目に読まれるので、空行を残して段落のままにする
    for run in ["\u{FEFF}", "\u{FEFF}\u{FEFF}"] {
        let source = format!("- a\n  ---\n{run}- b\n\n- c\n+ d\n");
        for source in [source.clone(), with_bom(&source)] {
            let bom = source.strip_suffix(source.trim_start_matches('\u{FEFF}'));
            let written = edited(&source, &delete(&source, &[2])).text;
            let expected = format!("{}\n{run}- b\n\n- c\n+ d\n", bom.unwrap_or_default());
            assert_eq!(written, expected, "{source:?}");
        }
    }
}
