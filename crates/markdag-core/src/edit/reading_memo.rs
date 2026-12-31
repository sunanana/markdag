// 1 回の書き換えの間だけ効く、解析の結果の控え。
// 1 回の書き換えは、同じ文字の原文を何度も読む (操作を当てる側、参照を追う側、書き換えたあとの確かめる側が、それぞれ原文だけを
// 受け取って読むため)。そこで、読んだ原文の文字と解析の結果の組を覚えておき、同じ文字なら前の結果を分け合う。
// 違う文字でも、本文が同じで frontmatter の値だけが違う原文 (参照の書き直しのあとなど) は、本文を読み直さずに前の結果を使う。
// 控えが効くのは、始めてから、始めた側が持つ印を手放すまで。途中で戻っても panic しても、手放すときに空になるので、
// 次の書き換えにも、控えを始めない読むだけの問い合わせにも残らない。始めていないときは毎回解析し、何も覚えない。
// 覚えるのは、最近使った RECENT 個だけ。リストごとに違う原文の全体を読む書き換えで、読んだ原文を全部持ち続けないため
use std::cell::RefCell;
use std::sync::Arc;

use crate::parse::{
    Beside, BlockTag, DetailSource, Known, Leaf, ParseWithBlockTagsResult, SetAsideNode, Wrapper,
    WrittenHead, parse_beside, parse_with_block_tags,
};
use crate::types::{LineRange, ParsedDocument};

/// 覚えておく原文の数
const RECENT: usize = 4;

/// 解析の結果。同じ文字の原文を読んだ相手と分け合うので、書き換えない
#[derive(Clone)]
#[cfg_attr(test, derive(Debug, PartialEq))]
pub(super) struct Reading {
    pub(super) parsed: Arc<ParsedDocument>,
    pub(super) tags: Arc<Vec<Option<BlockTag>>>,
    pub(super) list_numbers: Arc<Vec<Option<u64>>>,
    pub(super) lists: Arc<Vec<Option<u32>>>,
    pub(super) quotes: Arc<Vec<Option<DetailSource>>>,
    pub(super) editable_quotes: Arc<Vec<Vec<LineRange>>>,
    pub(super) heads: Arc<Vec<WrittenHead>>,
    pub(super) wrapper_of: Arc<Vec<Option<u32>>>,
    pub(super) wrappers: Arc<Vec<Wrapper>>,
    pub(super) before_heading: Arc<Vec<SetAsideNode>>,
    pub(super) leaves: Arc<Vec<Leaf>>,
}

#[derive(Default)]
struct Memo {
    // 原文の文字と解析の結果。最後に使ったものが末尾
    recent: Vec<(String, Reading)>,
}

thread_local! {
    // 控えが始まっていなければ None
    static MEMO: RefCell<Option<Memo>> = const { RefCell::new(None) };
}

/// 控えが効いている間の印。手放すと控えが空になる
#[must_use = "手放した所で控えが終わる"]
pub(super) struct Remembering(());

impl Drop for Remembering {
    fn drop(&mut self) {
        MEMO.set(None);
    }
}

/// 控えを始める
pub(super) fn remember() -> Remembering {
    MEMO.set(Some(Memo::default()));
    Remembering(())
}

/// 原文の解析の結果。控えに同じ文字の原文があれば、その結果を分け合う
pub(super) fn read(source: &str) -> Reading {
    if let Some(reading) = recall(source) {
        return reading;
    }
    // 控えを借りたままにしないように、解析は控えの外で行う
    let reading = read_beside(source).unwrap_or_else(|| read_whole(source));
    #[cfg(test)]
    tests::count_parse(source);
    MEMO.with_borrow_mut(|memo| {
        if let Some(memo) = memo {
            if memo.recent.len() >= RECENT {
                memo.recent.remove(0);
            }
            memo.recent.push((source.to_string(), reading.clone()));
            #[cfg(test)]
            tests::count_held(memo.recent.len());
        }
    });
    reading
}

fn read_whole(source: &str) -> Reading {
    let ParseWithBlockTagsResult {
        parsed,
        tags,
        list_numbers,
        lists,
        quotes,
        editable_quotes,
        heads,
        wrapper_of,
        wrappers,
        before_heading,
        leaves,
    } = parse_with_block_tags(source);
    Reading {
        parsed: Arc::new(parsed),
        tags: Arc::new(tags),
        list_numbers: Arc::new(list_numbers),
        lists: Arc::new(lists),
        quotes: Arc::new(quotes),
        editable_quotes: Arc::new(editable_quotes),
        heads: Arc::new(heads),
        wrapper_of: Arc::new(wrapper_of),
        wrappers: Arc::new(wrappers),
        before_heading: Arc::new(before_heading),
        leaves: Arc::new(leaves),
    }
}

// 控えの中に本文の同じ原文があれば、その本文の結果を使ったもの
fn read_beside(source: &str) -> Option<Reading> {
    let reading = MEMO.with_borrow(|memo| {
        let recent = memo.as_ref()?.recent.iter().rev();
        recent.into_iter().find_map(|(text, known)| {
            let beside = Known {
                parsed: &known.parsed,
                quotes: &known.quotes,
                editable_quotes: &known.editable_quotes,
                heads: &known.heads,
                wrappers: &known.wrappers,
                before_heading: &known.before_heading,
                leaves: &known.leaves,
            };
            let Beside {
                parsed,
                quotes,
                editable_quotes,
                heads,
                wrappers,
                before_heading,
                leaves,
            } = parse_beside(source, text, beside)?;
            Some(Reading {
                parsed: Arc::new(parsed),
                quotes: Arc::new(quotes),
                editable_quotes: Arc::new(editable_quotes),
                heads: Arc::new(heads),
                wrappers: Arc::new(wrappers),
                before_heading: Arc::new(before_heading),
                leaves: Arc::new(leaves),
                ..known.clone()
            })
        })
    })?;
    #[cfg(test)]
    tests::check_beside(source, &reading);
    Some(reading)
}

fn recall(source: &str) -> Option<Reading> {
    MEMO.with_borrow_mut(|memo| {
        let recent = &mut memo.as_mut()?.recent;
        // 文字列の比較は長さを先に比べる
        let index = recent.iter().rposition(|(text, _)| text == source)?;
        let found = recent.remove(index);
        let reading = found.1.clone();
        recent.push(found);
        Some(reading)
    })
}

#[cfg(test)]
mod tests {
    use indexmap::IndexMap;
    use serde::Deserialize;

    use super::*;
    use crate::edit::{edit_source, inspect_node};
    use crate::types::{EditOp, EditSourceResult, NodeTarget};

    #[derive(Default)]
    struct Counts {
        parsed: Vec<String>,
        held: usize,
        // 本文を読み直さなかった数
        beside: usize,
    }

    thread_local! {
        static COUNTS: RefCell<Counts> = RefCell::default();
    }

    pub(super) fn count_parse(source: &str) {
        COUNTS.with_borrow_mut(|counts| counts.parsed.push(source.to_string()));
    }

    // 本文を読み直さなかった結果が、全部を読んだ結果と同じこと。この crate の書き換えの試験の全部で確かめる
    pub(super) fn check_beside(source: &str, reading: &Reading) {
        assert_eq!(*reading, read_whole(source), "{source:?}");
        COUNTS.with_borrow_mut(|counts| counts.beside += 1);
    }

    pub(super) fn count_held(held: usize) {
        COUNTS.with_borrow_mut(|counts| counts.held = counts.held.max(held));
    }

    // 操作を当てた結果と、解析した原文の一覧と、覚えていた数の最大
    fn counted(source: &str, op: &EditOp) -> (EditSourceResult, Vec<String>, usize) {
        COUNTS.take();
        let result = edit_source(source, op);
        let counts = COUNTS.take();
        (result, counts.parsed, counts.held)
    }

    fn distinct(parsed: &[String]) -> usize {
        let mut sorted: Vec<&String> = parsed.iter().collect();
        sorted.sort_unstable();
        sorted.dedup();
        sorted.len()
    }

    fn is_empty() -> bool {
        MEMO.with_borrow(Option::is_none)
    }

    #[derive(Deserialize)]
    struct NamedOp {
        name: String,
        op: EditOp,
    }

    const DOCUMENT: &str = include_str!("../../tests/fixtures/core_speed/operations.md");

    fn operations() -> Vec<NamedOp> {
        serde_json::from_str(include_str!(
            "../../tests/fixtures/core_speed/operations.json"
        ))
        .expect("操作の一覧が読める")
    }

    // 書き方の違う文書 (フロー形式の frontmatter、単独の \r、BOM、番号付きのリスト) と、それに当てる操作
    #[derive(Deserialize)]
    struct Edits {
        documents: IndexMap<String, String>,
        cases: Vec<Case>,
    }

    #[derive(Deserialize)]
    struct Case {
        document: String,
        op: EditOp,
    }

    fn edits() -> Edits {
        serde_json::from_str(include_str!("../../tests/fixtures/core_speed/edits.json"))
            .expect("書き換えの一覧が読める")
    }

    fn target(id: u32, ref_text: &str) -> NodeTarget {
        NodeTarget {
            id: f64::from(id),
            ref_text: ref_text.to_string(),
        }
    }

    fn rename(id: u32, ref_text: &str) -> EditOp {
        EditOp::RenameNode {
            node: target(id, ref_text),
            label: "新しい名前".to_string(),
        }
    }

    #[test]
    fn edit_memo_parses_each_text_once() {
        let operations = operations();
        assert!(operations.len() >= 26);
        for NamedOp { name, op } in operations {
            let (_, parsed, _) = counted(DOCUMENT, &op);
            assert!(!parsed.is_empty(), "{name}");
            assert_eq!(parsed.len(), distinct(&parsed), "{name}");
        }
        let edits = edits();
        for Case { document, op } in &edits.cases {
            let (_, parsed, held) = counted(&edits.documents[document], op);
            assert!(!parsed.is_empty(), "{document}: {op:?}");
            assert_eq!(parsed.len(), distinct(&parsed), "{document}: {op:?}");
            assert!(held <= RECENT, "{document}: {op:?}");
        }
    }

    // 名前の変更は、参照を書き直したあとの原文の本文を読み直さない。本文が変わる所は読む
    #[test]
    fn edit_memo_reads_only_the_frontmatter_when_the_body_is_the_same() {
        let source = "---\nmarkdag:\n    branches:\n        - a\n---\n# R\n\n- a\n- b\n";
        for (op, parsed, beside) in [(rename(2, "a"), 3, 1), (rename(3, "b"), 2, 0)] {
            COUNTS.take();
            let result = edit_source(source, &op);
            assert!(matches!(result, EditSourceResult::Edited { .. }));
            let counts = COUNTS.take();
            assert_eq!(
                (counts.parsed.len(), counts.beside),
                (parsed, beside),
                "{op:?}"
            );
        }
    }

    #[test]
    fn edit_memo_holds_only_recent_texts() {
        let lists: String = (0..12)
            .map(|index| format!("## L{index}\n\n1. a{index}\n2. b{index}\n3. c{index}\n\n"))
            .collect();
        let source = format!("---\nmarkdag: {{}}\n---\n# R\n\n{lists}");
        // 見出しと項目 3 つで、リストごとに 4 つずつ id が進む
        let nodes = (0..12)
            .map(|index| target(index * 4 + 3, &format!("1. a{index}")))
            .collect();
        let (result, parsed, held) = counted(&source, &EditOp::DeleteNodes { nodes });
        assert!(matches!(result, EditSourceResult::Edited { .. }));
        assert!(distinct(&parsed) > 12, "{}", distinct(&parsed));
        assert_eq!(held, RECENT);
        assert!(is_empty());
    }

    #[test]
    fn edit_memo_is_empty_after_every_way_out() {
        let source = "# R\n\n- a\n- b\n";
        let edited = edit_source(source, &rename(2, "a"));
        assert!(matches!(edited, EditSourceResult::Edited { .. }));
        assert!(is_empty());
        let refused = edit_source(source, &rename(9, "a"));
        assert!(matches!(refused, EditSourceResult::Refused { .. }));
        assert!(is_empty());
        let unchanged = edit_source(
            source,
            &EditOp::RemoveTag {
                nodes: vec![target(2, "a")],
                key: "担当".to_string(),
                tag: None,
            },
        );
        assert!(matches!(unchanged, EditSourceResult::Unchanged { .. }));
        assert!(is_empty());

        let panicked = std::panic::catch_unwind(|| {
            let _remembering = remember();
            read("# R\n");
            assert!(!is_empty());
            std::panic::resume_unwind(Box::new(()));
        });
        assert!(panicked.is_err());
        assert!(is_empty());
    }

    #[test]
    fn edit_memo_is_off_outside_an_edit() {
        COUNTS.take();
        let source = "# R\n\n- a\n";
        for _ in 0..2 {
            assert!(inspect_node(source, &target(2, "a")).is_some());
        }
        let counts = COUNTS.take();
        assert_eq!((counts.parsed.len(), distinct(&counts.parsed)), (2, 1));
        assert_eq!(counts.held, 0);
        assert!(is_empty());
    }

    #[test]
    fn edit_memo_does_not_mix_documents() {
        let first = "# R\n\n- a\n- b\n";
        // 長さと名前が同じで、b の位置だけが違う
        let second = "# R\n\n- b\n- a\n";
        assert_eq!(first.len(), second.len());
        let alone = [
            edit_source(first, &rename(2, "a")),
            edit_source(second, &rename(3, "a")),
        ];
        assert_ne!(alone[0], alone[1]);
        for _ in 0..3 {
            assert_eq!(edit_source(first, &rename(2, "a")), alone[0]);
            assert_eq!(edit_source(second, &rename(3, "a")), alone[1]);
            let stale = edit_source(second, &rename(2, "a"));
            assert!(matches!(stale, EditSourceResult::Refused { .. }));
        }
        let _remembering = remember();
        assert_eq!(read(first).parsed.nodes[1].ref_text, "a");
        assert_eq!(read(second).parsed.nodes[1].ref_text, "b");
        assert_eq!(read(first).parsed.nodes[1].ref_text, "a");
    }
}
