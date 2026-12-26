// BOM (U+FEFF) で始まり、1 行目がリストの項目か見出しの文書で、行を足す・消す・移す操作 (addChild、addSibling、addSiblingBefore、
// deleteNodes、moveNode) が、BOM のない同じ文書と同じに通ることのテスト。
// - 書き換えたあとの原文は、先頭の BOM を 1 つまで除けば、BOM のない文書での結果と同じ。選ぶノードと名前の入力を開くノードも同じノード
// - BOM は 1 行目の頭に 1 つだけ残る。例外は次の 2 つ
//   - 新しく 1 行目になる行がタスクで、BOM を残すとタスクと読まれないときは、BOM を外して書き、知らせ bom-removed を添える
//   - 本文にもともと U+FEFF が 2 つ以上続く行が 1 行目に上がったときは、数を減らさずにそのまま残す (減らすと図の形が変わる)
// - 対象にしない文書 (BOM のすぐあとに frontmatter がある、BOM が 2 つ以上続く、1 行目が項目でも見出しでもない) の挙動は変えない
// 公開の edit_source と parse_document だけを使う。操作の相手は、操作を当てる原文の解析の id と refText で指す
// (1 行目にタスクの記号がある文書では、BOM の有無で refText が違う)。
// 関数名は `cargo test -p markdag-core edit_` で選ばれるよう edit_ で始める
use markdag_core::edit::edit_source;
use markdag_core::parse::parse_document;
use markdag_core::types::{
    EditNote, EditNoteCode, EditOp, EditReasonCode, EditRename, EditSelection, EditSourceResult,
    LineSplice, NodeTarget, OutlineNode,
};

// ---- 入出力の補助 ----

const BOM: char = '\u{FEFF}';
const NEW: &str = "新しいノード";
const BOM_REMOVED: &str = "タスクの記号は文書の先頭の BOM (U+FEFF) のすぐあとでは読まれないので、文書の先頭の BOM を外しました";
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

fn without_one_bom(text: &str) -> &str {
    text.strip_prefix(BOM).unwrap_or(text)
}

fn leading_boms(text: &str) -> usize {
    text.chars().take_while(|&c| c == BOM).count()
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

fn bom_removed() -> EditNote {
    EditNote {
        code: EditNoteCode::BomRemoved,
        count: 1,
        message: BOM_REMOVED.to_string(),
    }
}

/// 書き換えが 1 行目にするはずのこと
#[derive(Clone, Copy)]
struct FirstLine {
    /// もとの 1 行目が 1 行目でなくなる (消す、移す、上に足す)。同じ字の別の行が上がるときも真
    replaced: bool,
    /// BOM を外して書く
    bom_removed: bool,
}

/// BOM のある文書での結果 (bommed) が、BOM のない同じ文書での結果 (plain) と合わない所
fn mismatch(source: &str, plain: &Outcome, bommed: &Outcome, first: FirstLine) -> Option<String> {
    let (plain, bommed) = match (plain, bommed) {
        (Outcome::Edited(plain), Outcome::Edited(bommed)) => (plain, bommed),
        (plain, bommed) if plain == bommed => return None,
        (Outcome::Edited(_), other) => return Some(format!("通るはずが {other:?}")),
        (plain, bommed) => return Some(format!("{plain:?} のはずが {bommed:?}")),
    };
    let text = &bommed.text;
    if without_one_bom(text) != without_one_bom(&plain.text) {
        return Some(format!("原文が {:?} のはずが {text:?}", plain.text));
    }
    let boms = usize::from(!first.bom_removed);
    if leading_boms(text) != boms {
        return Some(format!("先頭の BOM は {boms} つのはず: {text:?}"));
    }
    let mut notes = plain.notes.clone();
    if first.bom_removed {
        notes.push(bom_removed());
    }
    if bommed.notes != notes {
        return Some(format!("知らせが {notes:?} のはずが {:?}", bommed.notes));
    }
    if ids(&bommed.select) != ids(&plain.select) {
        return Some(format!(
            "選ぶノードが {:?} のはずが {:?}",
            plain.select, bommed.select
        ));
    }
    let renames = |edited: &Edited| edited.rename.as_ref().map(|(id, _)| *id);
    if renames(bommed) != renames(plain) {
        return Some(format!(
            "名前の入力を開くノードが {:?} のはずが {:?}",
            plain.rename, bommed.rename
        ));
    }
    for (id, name) in bommed.select.iter().chain(&bommed.rename) {
        let read = name_of(text, *id);
        if *name != read {
            return Some(format!(
                "返した refText {name:?} が、返した原文の解析 {read:?} と違う"
            ));
        }
    }
    // 残る 1 行目の字が変わらなければ、差し替えに入れない (包みが原文の字のまま残す)
    if !first.replaced
        && text.split('\n').next() == source.split('\n').next()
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

/// 文書ごとに全部の操作を BOM の有無で当てて比べる。新しい 1 行目がタスクになるときだけ、BOM を外して書くはず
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
            let bom_removed = replaced
                && matches!(&plain, Outcome::Edited(plain)
                if nodes_of(&plain.text).iter().any(|node| {
                    node.task.as_ref().is_some_and(|task| task.line == 0)
                }));
            let first = FirstLine {
                replaced,
                bom_removed,
            };
            checked += 1;
            passed += usize::from(matches!(plain, Outcome::Edited(_)));
            let result = outcome(&bommed, &bommed_op);
            if let Some(reason) = mismatch(&bommed, &plain, &result, first) {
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

// ---- 新しい 1 行目がタスク: BOM を外して書く ----

#[test]
fn edit_bom_is_removed_when_a_task_becomes_the_first_line() {
    let first = FirstLine {
        replaced: true,
        bom_removed: true,
    };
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
            if let Some(reason) = mismatch(&bommed, &plain, &outcome(&bommed, &op(&bommed)), first)
            {
                failures.push(format!("{mark} の {name}: {reason}"));
            }
        }
    }
    assert_no_failures(&failures, checked);
}

#[test]
fn edit_bom_every_op_on_tasks_removes_the_bom_only_when_a_task_becomes_the_first_line() {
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

// ---- 1 行目がタスクのまま変わらない: BOM は残る ----

#[test]
fn edit_bom_stays_when_the_task_on_the_first_line_stays() {
    let first = FirstLine {
        replaced: false,
        bom_removed: false,
    };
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
            // 選ぶノードが 1 行目のノードになる (BOM のある原文では、記号が名前に出る形がある)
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
            if let Some(reason) = mismatch(&bommed, &plain, &outcome(&bommed, &op(&bommed)), first)
            {
                failures.push(format!("{mark} の {name}: {reason}"));
            }
        }
    }
    assert_no_failures(&failures, checked);
}

// ---- 対象にしない文書: 挙動を変えない ----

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
fn edit_bom_before_frontmatter_leaves_the_unread_settings_alone() {
    // BOM のせいで frontmatter は読まれていない (設定ではなく本文の字)。消したノードを指す行にも触らない
    let source =
        "\u{FEFF}---\nmarkdag:\n    relations:\n        depends: a --> b\n---\n# R\n- a\n- b\n";
    assert_outcomes(
        source,
        vec![(
            "a を消す",
            delete(source, &[2]),
            select_only(
                "\u{FEFF}---\nmarkdag:\n    relations:\n        depends: a --> b\n---\n# R\n- b\n",
                1,
                "R",
            ),
        )],
    );
}

#[test]
fn edit_bom_before_empty_frontmatter_fences_keeps_the_current_results() {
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
fn edit_bom_written_twice_keeps_the_current_results() {
    // 1 (容器) / 2 A / 3 B / 4 C
    let source = "\u{FEFF}\u{FEFF}A\n===\n# B\n# C\n";
    assert_outcomes(
        source,
        vec![
            (
                "A を消す",
                delete(source, &[2]),
                select_only("# B\n# C\n", 1, ""),
            ),
            (
                "A の上",
                add_sibling_before(source, 2),
                select_and_rename("\u{FEFF}# 新しいノード\n\n\u{FEFF}A\n===\n# B\n# C\n", 2),
            ),
        ],
    );
}

#[test]
fn edit_bom_on_a_line_that_is_neither_item_nor_heading_keeps_the_current_results() {
    // BOM だけの文書
    let source = "\u{FEFF}";
    assert_outcomes(
        source,
        vec![(
            "ルートに子",
            add_child(source, 1),
            select_and_rename("\u{FEFF}\n- 新しいノード", 1),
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
                    Outcome::Refused(EditReasonCode::StructureChanged),
                ),
                (
                    "a を b の子へ",
                    move_to(source, 2, 3),
                    Outcome::Refused(EditReasonCode::StructureChanged),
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
    // 図が読んでいるのは BOM のある原文なので、BOM のない文書での名前は古い指定
    let source = "\u{FEFF}- [/] a\n- b\n- c\n";
    assert_eq!(name_of(source, 2), "[/] a");
    refused(source, stale(2.0, "a"), 3);
}

// ---- BOM を外すのは、新しい 1 行目がタスクのときだけ ----

#[test]
fn edit_bom_stays_when_only_a_later_name_is_read_differently() {
    // 新しい 1 行目はバッククォートを含むフェンス風の行 (段落)。BOM が前にあるかで、後ろの項目の名前の読まれ方だけが変わる
    let rest = "```x`\n\n- [X] b\n+ c\n";
    let after = with_bom(rest);
    assert_eq!(shape_of(rest), shape_of(&after));
    assert_ne!(name_of(rest, 2), name_of(&after, 2), "例の前提");

    let source = format!("\u{FEFF}- a\n  ~~~\n  ~~~\n{rest}");
    let result = edited(&source, &delete(&source, &[2]));
    assert_eq!(result.text, after);
    assert_eq!(result.notes, []);
    assert_eq!(result.select, [(1, String::new())]);
}

// ---- 本文の U+FEFF が 1 行目に上がる ----

#[test]
fn edit_bom_in_the_body_that_reaches_the_first_line_is_used_as_the_bom() {
    // 1 (ルート) / 2 a / 3 b / 4 c
    let source = "\u{FEFF}- a\n  ---\n\u{FEFF}x\n\n- b\n+ c\n";
    let result = edited(source, &delete(source, &[2]));
    assert_eq!(result.text, "\u{FEFF}x\n\n- b\n+ c\n");
    assert_eq!(result.notes, []);

    // 続けて消しても、先頭の BOM は 1 つのまま。1 (ルート) / 2 A / 3 B / 4 C / 5 D
    let source = "\u{FEFF}# A\n\u{FEFF}B\n===\n# C\n# D\n";
    let result = edited(source, &delete(source, &[2]));
    assert_eq!(result.text, "\u{FEFF}B\n===\n# C\n# D\n");
    assert_eq!(result.notes, []);
    let source = result.text;
    let result = edited(&source, &delete(&source, &[2]));
    assert_eq!(result.text, "\u{FEFF}# C\n# D\n", "続けて B を消す");
    assert_eq!(result.notes, []);
}

#[test]
fn edit_bom_run_in_the_body_that_reaches_the_first_line_is_not_shortened() {
    // 本文に 2 つ続く U+FEFF を減らすと、段落の行が項目に読まれて図の形が変わる。1 (ルート) / 2 a / 3 c / 4 d
    let source = "\u{FEFF}- a\n  ---\n\u{FEFF}\u{FEFF}- b\n\n- c\n+ d\n";
    let result = edited(source, &delete(source, &[2]));
    assert_eq!(result.text, "\u{FEFF}\u{FEFF}- b\n\n- c\n+ d\n");
    assert_eq!(result.notes, []);
    let rest: Vec<(Option<u32>, String)> = nodes_of(&result.text)
        .into_iter()
        .map(|node| (node.parent, node.ref_text))
        .collect();
    assert_eq!(
        rest,
        [
            (None, String::new()),
            (Some(1), "c".to_string()),
            (Some(1), "d".to_string())
        ]
    );
}
