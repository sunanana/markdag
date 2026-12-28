// 原文なし。
// 番号付きのリストの番号の振り直し。兄弟が増えたか減ったリストの項目の原文の番号を、書き換える前の始まりの番号から数えた番号
// (図の名前の頭の番号と同じ数え方) に書き直す行の列を作る。先頭を消すか外へ移しても、始まりの番号は書き換える前のまま。
// リストは親ごとではなく Markdown のリストごとに数え、図に出ない包みの項目も 1 件に数える。
// 全部同じ番号で書いたリスト (「1. 1. 1.」のように番号を表示に任せる書き方) は振り直さない (足す項目も同じ番号で書くので、
// どの操作のあとも同じ番号のまま。足す項目の番号は行頭の形の側が決める)。
// 足すときは足したあとの原文に当て、消すか外へ移すときは外す前の原文に (外す項目を数えずに) 当てる。外してから振り直すと、
// 外したあとの原文が別の形に読まれることがあるため (入れ子の番号付きのリストの先頭を外すと、2. から始まる続きは段落を割り込めない)。
// 番号の字の書き直しと、桁が増えたときの子の字下げは行頭の形の側が受け持つ。書き換えたあとの確かめと参照の追随は呼ぶ側
use std::collections::BTreeSet;

use super::blocks::ParsedSource;
use super::items::{ItemPlace, Leaving};
use super::lines::LinePlan;
use super::shape::{Indentation, renumbered_lines, same_number_list, written_number};

/// 振り直すリスト: そこに入っている項目 1 つの場所と、書き換える前の始まりの番号 (最初の項目の数えた番号)。
/// リストの番号は読み直すたびに変わるので、項目の場所で指す
#[derive(Debug, Clone, Copy)]
pub(super) struct Renumbering {
    pub(super) item: ItemPlace,
    pub(super) start: u64,
}

/// 項目が増えたか減ったリストのうち、番号付きで、全部同じ番号ではないものを、文書の順に重なりなく並べたもの。
/// リストの書き方と始まりの番号は書き換える前の原文で見る (消して項目が 1 つになっても、先頭を消すか外へ移しても同じ)
pub(super) fn renumbered_lists(
    before: &ParsedSource<'_>,
    lists: impl IntoIterator<Item = u32>,
) -> Vec<Renumbering> {
    let lists: BTreeSet<u32> = lists.into_iter().collect();
    lists
        .into_iter()
        .filter(|list| !same_number_list(before, *list))
        .filter_map(|list| {
            let items = before.list_items(list);
            let first = items.first()?;
            Some(Renumbering {
                item: before.place_of(first),
                start: first.number?,
            })
        })
        .collect()
}

/// read の lists の項目の番号を書き直した行の列と、書き直したあとの原文。leaving (このあと外す項目) は数えない。
/// リストごとに 1 段ずつ当て、前の段で字下げをずらした原文で次の段を数える (入れ子のリストが 2 つあるとき)。
/// 書き直すものがなければ None
pub(super) fn renumber_lines<'a>(
    read: &'a ParsedSource<'_>,
    lists: &[Renumbering],
    leaving: Option<&Leaving>,
) -> Option<(LinePlan<'a>, String)> {
    let mut plan = LinePlan::new(&read.lines);
    let mut text: Option<String> = None;
    for list in lists {
        let next = {
            let reread;
            let current = match text.as_deref() {
                Some(text) => {
                    reread = ParsedSource::read(text);
                    &reread
                }
                None => read,
            };
            let Some(stage) = renumbering(current, list, leaving) else {
                continue;
            };
            plan = plan.then(&stage);
            stage.text()
        };
        text = Some(next);
    }
    text.map(|text| (plan, text))
}

/// read のリストの項目の、書いた番号が数えた番号とそろっているか (振り直した結果の確かめ)
pub(super) fn aligned(read: &ParsedSource<'_>, lists: impl IntoIterator<Item = u32>) -> bool {
    lists.into_iter().all(|list| {
        read.list_items(list)
            .iter()
            .all(|item| written_number(read, item) == item.number)
    })
}

// read のリストの項目のうち、書いた番号が、始まりの番号から leaving を除いて数えた番号と違うものの番号を書き直した行の列。
// 書き直すものがなければ None
fn renumbering<'r>(
    read: &'r ParsedSource<'_>,
    renumbering: &Renumbering,
    leaving: Option<&Leaving>,
) -> Option<LinePlan<'r>> {
    let list = read.item_at(renumbering.item)?.list;
    let items = read.list_items(list);
    let wrong: Vec<_> = items
        .iter()
        .filter(|item| leaving.is_none_or(|leaving| !leaving.has(item.id)))
        .zip(renumbering.start..)
        .filter(|(item, wanted)| {
            written_number(read, item).is_some_and(|written| written != *wanted)
        })
        .collect();
    // 字下げの書き方は文書の全部の項目から決まるので、書き直す項目があるときだけ求める
    if wrong.is_empty() {
        return None;
    }
    let indentation = Indentation::of(read);
    let mut plan = LinePlan::new(&read.lines);
    let mut changed = false;
    for (item, wanted) in wrong {
        let Some(lines) = renumbered_lines(read, item, wanted, &indentation) else {
            continue;
        };
        for (at, line) in (item.marker.line as usize..).zip(lines) {
            plan.rewrite(at, line);
        }
        changed = true;
    }
    changed.then_some(plan)
}
