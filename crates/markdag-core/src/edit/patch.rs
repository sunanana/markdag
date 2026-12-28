// 原文なし。
// 書き方の直し 1 つ分の、行の差し替え。直しは互いに関係しない所に当てるので、同じ原文に対する差し替えを重ねるか、
// 先に当てた差し替えの分だけ行の位置をずらして当てる。あとから 1 つだけ取り消せるよう、当てた順を入れ替えることもできる。
use std::collections::{BTreeMap, BTreeSet};

use crate::types::LineSplice;

/// 行を数える元の原文に対する、行ごとの書き直し
pub(super) struct Patch<'a> {
    lines: &'a [&'a str],
    // None は、行を外す
    rewritten: BTreeMap<u32, Option<String>>,
    // 行の前に足す行。行の数と同じ位置は、文書の終わり
    above: BTreeMap<u32, Vec<String>>,
}

impl<'a> Patch<'a> {
    pub(super) fn new(lines: &'a [&'a str]) -> Self {
        Patch {
            lines,
            rewritten: BTreeMap::new(),
            above: BTreeMap::new(),
        }
    }

    pub(super) fn rewrite(&mut self, at: u32, text: String) {
        if self.lines.get(at as usize) == Some(&text.as_str()) {
            self.rewritten.remove(&at);
        } else {
            self.rewritten.insert(at, Some(text));
        }
    }

    pub(super) fn remove(&mut self, at: u32) {
        self.rewritten.insert(at, None);
    }

    /// at の行の前に足す。同じ所に何度も足すと、足した順に並ぶ
    pub(super) fn insert(&mut self, at: u32, rows: impl IntoIterator<Item = String>) {
        self.above.entry(at).or_default().extend(rows);
    }

    /// 行の差し替えの列 (start の昇順、重ならない)。足すだけの差し替えと、行を書き直す差し替えは分ける
    pub(super) fn splices(self) -> Vec<LineSplice> {
        let Patch {
            mut rewritten,
            mut above,
            ..
        } = self;
        let touched: BTreeSet<u32> = (above.keys().copied())
            .chain(rewritten.keys().copied())
            .collect();
        let mut splices: Vec<LineSplice> = Vec::new();
        for at in touched {
            let rows = above.remove(&at).unwrap_or_default();
            if !rows.is_empty() {
                splices.push(LineSplice {
                    start: at,
                    delete_count: 0,
                    lines: rows,
                });
            }
            let Some(text) = rewritten.remove(&at) else {
                continue;
            };
            match splices.last_mut() {
                Some(last) if last.delete_count > 0 && last.start + last.delete_count == at => {
                    last.delete_count += 1;
                    last.lines.extend(text);
                }
                _ => splices.push(LineSplice {
                    start: at,
                    delete_count: 1,
                    lines: text.into_iter().collect(),
                }),
            }
        }
        splices
    }
}

fn grown(splice: &LineSplice) -> i64 {
    splice.lines.len() as i64 - i64::from(splice.delete_count)
}

fn moved(splice: &LineSplice, shift: i64) -> LineSplice {
    LineSplice {
        start: u32::try_from(i64::from(splice.start) + shift).unwrap_or(u32::MAX),
        ..splice.clone()
    }
}

/// 同じ原文に対する差し替えの列を 1 つに重ねたもの。同じ所に触れるものがあれば None
pub(super) fn merged<'p>(
    parts: impl IntoIterator<Item = &'p Vec<LineSplice>>,
) -> Option<Vec<LineSplice>> {
    let mut all: Vec<LineSplice> = parts.into_iter().flatten().cloned().collect();
    all.sort_by_key(|splice| (splice.start, splice.delete_count > 0));
    let is_apart = |pair: &[LineSplice]| match pair {
        [one, next] => {
            let end = one.start + one.delete_count;
            let both_insert = one.delete_count == 0 && next.delete_count == 0;
            end < next.start || (end == next.start && !both_insert)
        }
        _ => true,
    };
    all.windows(2).all(is_apart).then_some(all)
}

/// 同じ原文に対する差し替え splices を、over を当てたあとの原文に当てる形にしたもの。同じ所に触れるなら None
pub(super) fn after(splices: &[LineSplice], over: &[LineSplice]) -> Option<Vec<LineSplice>> {
    let mut found = Vec::with_capacity(splices.len());
    for splice in splices {
        let (start, end) = (splice.start, splice.start + splice.delete_count);
        let mut shift = 0;
        for other in over {
            let (from, to) = (other.start, other.start + other.delete_count);
            let both_insert = splice.delete_count == 0 && other.delete_count == 0;
            if to < start || (to == start && !both_insert) {
                shift += grown(other);
            } else if from < end || (from == end && both_insert) {
                return None;
            }
        }
        found.push(moved(splice, shift));
    }
    Some(found)
}

/// first のあとの原文に対する差し替え splices を、first を当てない原文に当てる形にしたもの。first が書いた所に触れるなら None
fn before(splices: &[LineSplice], first: &[LineSplice]) -> Option<Vec<LineSplice>> {
    let mut found = Vec::with_capacity(splices.len());
    for splice in splices {
        let (start, end) = (
            i64::from(splice.start),
            i64::from(splice.start + splice.delete_count),
        );
        let mut shift = 0;
        for other in first {
            // first を当てたあとの原文での、書いた行
            let from = i64::from(other.start) + shift;
            let to = from + other.lines.len() as i64;
            if to <= start {
                shift += grown(other);
            } else if from < end {
                return None;
            }
        }
        found.push(moved(splice, -shift));
    }
    Some(found)
}

/// 順に当てる差し替えの列 steps から、chosen (段の番号と、その段の部分の番号) を除いたもの。
/// 残る段が、除く段の書いた所に触れるなら None
pub(super) fn without(
    steps: &[Vec<Vec<LineSplice>>],
    chosen: impl Fn(usize, usize) -> bool,
) -> Option<Vec<Vec<Vec<LineSplice>>>> {
    let mut left: Vec<Vec<Vec<LineSplice>>> = steps.to_vec();
    for index in (0..steps.len()).rev() {
        let (gone, kept): (Vec<_>, Vec<_>) = (0..)
            .zip(left.get(index)?.iter().cloned())
            .partition(|(part, _)| chosen(index, *part));
        if gone.is_empty() {
            continue;
        }
        let parts = |parts: Vec<(usize, Vec<LineSplice>)>| -> Vec<Vec<LineSplice>> {
            parts.into_iter().map(|(_, part)| part).collect()
        };
        let (gone, kept) = (merged(&parts(gone))?, parts(kept));
        let mut gone = after(&gone, &merged(&kept)?)?;
        *left.get_mut(index)? = kept;
        for step in left.iter_mut().skip(index + 1) {
            let moved: Option<Vec<_>> = step.iter().map(|part| before(part, &gone)).collect();
            *step = moved?;
            gone = after(&gone, &merged(&*step)?)?;
        }
    }
    left.retain(|step| !step.is_empty());
    Some(left)
}

/// 差し替えの列を当てた行の並び
pub(super) fn applied(lines: &[&str], splices: &[LineSplice]) -> String {
    let mut out: Vec<&str> = Vec::with_capacity(lines.len() + splices.len());
    let mut next = 0;
    for splice in splices {
        let start = splice.start as usize;
        out.extend(lines.get(next..start).unwrap_or_default());
        out.extend(splice.lines.iter().map(String::as_str));
        next = start + splice.delete_count as usize;
    }
    out.extend(lines.get(next..).unwrap_or_default());
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn splice(start: u32, delete_count: u32, lines: &[&str]) -> LineSplice {
        LineSplice {
            start,
            delete_count,
            lines: lines.iter().map(|line| (*line).to_string()).collect(),
        }
    }

    fn text(source: &str, steps: &[Vec<Vec<LineSplice>>]) -> String {
        steps.iter().fold(source.to_string(), |text, step| {
            let lines: Vec<&str> = text.split('\n').collect();
            applied(&lines, &merged(step).expect("重ならない"))
        })
    }

    #[test]
    fn a_step_can_be_taken_back_when_later_steps_do_not_touch_it() {
        let source = "a\nb\nc\nd\ne";
        let steps = vec![
            vec![vec![splice(1, 0, &["x", "y"])], vec![splice(3, 1, &["D"])]],
            // b は 3 行目、e は 6 行目にある
            vec![
                vec![splice(3, 1, &["B"])],
                vec![splice(6, 1, &["E1", "E2"])],
            ],
        ];
        assert_eq!(text(source, &steps), "a\nx\ny\nB\nc\nD\nE1\nE2");
        let left = |chosen: &[(usize, usize)]| {
            let steps = without(&steps, |step, part| chosen.contains(&(step, part)));
            text(source, &steps.expect("取り消せる"))
        };
        assert_eq!(left(&[(0, 0)]), "a\nB\nc\nD\nE1\nE2");
        assert_eq!(left(&[(0, 1), (1, 0)]), "a\nx\ny\nb\nc\nd\nE1\nE2");
        assert_eq!(left(&[(0, 0), (0, 1), (1, 1)]), "a\nB\nc\nd\ne");
    }

    #[test]
    fn a_step_that_later_steps_write_over_cannot_be_taken_back() {
        let steps = vec![
            vec![vec![splice(1, 1, &["x", "y"])]],
            vec![vec![splice(2, 1, &["z"])]],
        ];
        assert_eq!(without(&steps, |step, _| step == 0), None);
    }

    #[test]
    fn a_patch_keeps_rows_added_above_apart_from_rewritten_lines() {
        let lines = ["a", "b", "c", "d"];
        let mut patch = Patch::new(&lines);
        patch.rewrite(1, "B".to_string());
        patch.rewrite(2, "C".to_string());
        patch.rewrite(3, "d".to_string());
        patch.insert(1, ["x".to_string()]);
        patch.insert(4, ["y".to_string()]);
        let splices = patch.splices();
        assert_eq!(
            splices,
            [
                splice(1, 0, &["x"]),
                splice(1, 2, &["B", "C"]),
                splice(4, 0, &["y"])
            ]
        );
        assert_eq!(applied(&lines, &splices), "a\nx\nB\nC\nd\ny");
    }
}
