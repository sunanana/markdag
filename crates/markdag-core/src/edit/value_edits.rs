// frontmatter の値の書き直しと削除の列と、一覧の末尾への書き足しを、原文に続けて当てる。
// 1 件ごとに当てる形 (位置の木を作り、1 か所を書き換え、原文の全体を組み直す) を、件数の分だけくり返すと、件数と原文の長さの
// 積の手間がかかる。後ろの行から前の行へ進む間は、書き換えた行より前の行の字も番号も変わらないので、
// 同じ位置の木で引いた答えが、1 件ごとに作り直したときと同じになる。その間の書き換えは行の一覧にためて、まとめて 1 回で当てる。
// まとめるのは、行の中で閉じる書き換え (1 行の項目を 1 つの値に書き直すもの、項目の行だけを消して一覧に項目が残るもの) だけ。
// ほかの書き換え、断られる書き換え、後ろへ進む書き換えは、そこまでを原文に当ててから 1 件ずつ当てる。
// 別名のある frontmatter では、行を消すと残った別名の指す先が変わり、途中の原文だけが読めなくなることがあるので、まとめない。
// まとめて当てた結果が YAML として読めなければ、その区間を始めから 1 件ずつ当て直す (断る理由を 1 件ずつのときと同じにする)
use super::frontmatter::{ListAppend, remove_value_in, rewrite_value, rewritten_item};
use super::lines::LinePlan;
use crate::model::locator::{BlockShape, FrontmatterBlock, FrontmatterLocator};
use crate::types::{EditReason, PathStep};

/// 値 1 つの書き換え
pub(super) struct ValueEdit<'e> {
    /// 値の道すじ
    pub(super) path: &'e [PathStep],
    pub(super) change: ValueChange<'e>,
}

pub(super) enum ValueChange<'e> {
    /// 値を、この値の並びに書き直す
    Replace(&'e [String]),
    /// 値を消す。空になる一覧と写像のキーも、道すじの最初の keep 段を残して消す
    Remove { keep: usize },
}

/// 書き換えた原文と、もとの原文の行に対する行の列
pub(super) struct Applied<'a> {
    pub(super) plan: LinePlan<'a>,
    pub(super) text: String,
}

impl<'a> Applied<'a> {
    /// edits を順に当てる。locator はこの原文の位置の木 (作ってあれば)。断る書き換えがあれば、その理由
    pub(super) fn with_values(
        mut self,
        mut locator: Option<FrontmatterLocator>,
        edits: &[ValueEdit<'_>],
    ) -> Result<Applied<'a>, EditReason> {
        let mut rest = edits;
        while let Some((edit, others)) = rest.split_first() {
            let tree = locator
                .take()
                .unwrap_or_else(|| FrontmatterLocator::new(Some(&self.text)));
            let run = if others.is_empty() {
                Run::default()
            } else {
                Run::gather(&self.text, &tree, rest)
            };
            if run.count < 2 {
                self = self.with_value(&tree, edit)?;
                rest = others;
                continue;
            }
            let (together, later) = rest.split_at(run.count);
            let next = self.with_run(run);
            let tree = FrontmatterLocator::new(Some(&next.text));
            if tree.syntax_errors().is_empty() {
                self = next;
                locator = Some(tree);
            } else {
                for edit in together {
                    let tree = FrontmatterLocator::new(Some(&self.text));
                    self = self.with_value(&tree, edit)?;
                }
            }
            rest = later;
        }
        Ok(self)
    }

    /// 道すじの一覧の末尾に、値を順に足す。足せない形なら断る理由。
    /// 足した項目は一覧の最後の行になり、次の項目はそのすぐあとに入るので、足す所を 1 回決めて続けて書く。
    /// 読めなくなる書き方の一覧では、書き換えと同じく 1 件ずつ足し直す
    pub(super) fn with_appended(
        mut self,
        path: &[&str],
        values: &[&str],
    ) -> Result<Applied<'a>, EditReason> {
        let together = self.with_items(path, values)?;
        if values.len() < 2
            || FrontmatterLocator::new(Some(&together.text))
                .syntax_errors()
                .is_empty()
        {
            return Ok(together);
        }
        for value in values {
            self = self.with_items(path, &[value])?;
        }
        Ok(self)
    }

    fn with_items(&self, path: &[&str], values: &[&str]) -> Result<Applied<'a>, EditReason> {
        let append = ListAppend::prepare(&self.text, path)?;
        let lines: Vec<&str> = self.text.split('\n').collect();
        let mut step = LinePlan::new(&lines);
        append.apply_all(&mut step, values);
        Ok(self.with_step(&step))
    }

    // 1 件だけ当てる
    fn with_value(
        &self,
        locator: &FrontmatterLocator,
        edit: &ValueEdit<'_>,
    ) -> Result<Applied<'a>, EditReason> {
        let lines: Vec<&str> = self.text.split('\n').collect();
        let mut step = LinePlan::new(&lines);
        match edit.change {
            ValueChange::Replace(values) => {
                rewrite_value(&self.text, locator, &mut step, edit.path, values)?;
            }
            ValueChange::Remove { keep } => {
                remove_value_in(&self.text, locator, &mut step, edit.path, keep)?;
            }
        }
        Ok(self.with_step(&step))
    }

    // ためた書き換えをまとめて当てる
    fn with_run(&self, run: Run) -> Applied<'a> {
        let lines: Vec<&str> = self.text.split('\n').collect();
        let mut step = LinePlan::new(&lines);
        for (at, line) in run.rewritten {
            step.rewrite(at, line);
        }
        let mut removed = vec![false; lines.len()];
        for (first, last) in run.removed {
            if let Some(flags) = removed.get_mut(first..=last) {
                flags.fill(true);
            }
        }
        step.remove_marked(&removed);
        self.with_step(&step)
    }

    fn with_step(&self, step: &LinePlan<'_>) -> Applied<'a> {
        Applied {
            plan: self.plan.then(step),
            text: step.text(),
        }
    }
}

// まとめて当てる書き換え。行はどれも、当てる前の原文の行の添字
#[derive(Default)]
struct Run {
    // まとめた件数 (渡した列の頭から)
    count: usize,
    rewritten: Vec<(usize, String)>,
    // 消す行の範囲 (両端を含む)
    removed: Vec<(usize, usize)>,
}

impl Run {
    // edits の頭から、まとめて当てられるだけを集める。locator は text の位置の木
    fn gather(text: &str, locator: &FrontmatterLocator, edits: &[ValueEdit<'_>]) -> Run {
        let mut run = Run::default();
        if locator.has_alias() || !locator.syntax_errors().is_empty() {
            return run;
        }
        let lines: Vec<&str> = text.split('\n').collect();
        // いちばん前の書き換えた行。次の書き換えの行は、これより前になければならない
        let mut upper = usize::MAX;
        // 一覧の道すじと、そこから消した項目の数
        let mut emptied: Vec<(&[PathStep], usize)> = Vec::new();
        for edit in edits {
            let Some((PathStep::Index(_), list)) = edit.path.split_last() else {
                break;
            };
            if locator.within_flow(edit.path) {
                break;
            }
            let Some(block) = locator
                .block_head(edit.path)
                .filter(|block| block.shape == BlockShape::Scalar)
            else {
                break;
            };
            let (first, last) = (block.first_line as usize, block.last_line as usize);
            if last >= upper {
                break;
            }
            match edit.change {
                ValueChange::Replace(values) => {
                    let [value] = values else { break };
                    let Some(written) = rewritten_item(locator, &lines, edit.path, &block, value)
                    else {
                        break;
                    };
                    run.rewritten.push(written);
                }
                ValueChange::Remove { .. } => {
                    if !starts_at_dash(&lines, &block) {
                        break;
                    }
                    let at = emptied
                        .iter()
                        .position(|(other, _)| *other == list)
                        .unwrap_or_else(|| {
                            emptied.push((list, 0));
                            emptied.len() - 1
                        });
                    // 項目がなくなる一覧は、上のキーも消すので、まとめない
                    let Some((_, gone)) = emptied
                        .get_mut(at)
                        .filter(|(_, gone)| gone + 1 < locator.item_count(list))
                    else {
                        break;
                    };
                    *gone += 1;
                    run.removed.push((first, last));
                }
            }
            upper = first;
            run.count += 1;
        }
        run
    }
}

// 項目の最初の行が「- 」の行か。「-」だけの行のあとに値がある項目は、値の行を消しても「-」の行が項目として残る
fn starts_at_dash(lines: &[&str], block: &FrontmatterBlock) -> bool {
    lines
        .get(block.first_line as usize)
        .and_then(|line| line.trim_start_matches(' ').strip_prefix('-'))
        .is_some_and(|rest| rest.starts_with([' ', '\t']))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn depends(index: usize) -> Vec<PathStep> {
        let key = |name: &str| PathStep::Key(name.to_string());
        vec![
            key("markdag"),
            key("relations"),
            key("depends"),
            PathStep::Index(index),
        ]
    }

    fn started<'a>(text: &str, lines: &'a [&'a str]) -> Applied<'a> {
        Applied {
            plan: LinePlan::new(lines),
            text: text.to_string(),
        }
    }

    // items (行頭からの字のまま) を depends の一覧に持つ原文
    fn source(items: &[&str]) -> String {
        format!(
            "---\nmarkdag:\n    relations:\n        depends:\n{}\n    direction: TB\n---\n# R\n",
            items.join("\n")
        )
    }

    // まとめた件数と、まとめて当てた結果。1 件ずつ当てた結果 (断る理由と、差し替えの区切りを含む) と同じであることを確かめる
    fn applied(text: &str, changes: &[(usize, Option<&str>)]) -> (usize, Option<String>) {
        let paths: Vec<Vec<PathStep>> = changes.iter().map(|(index, _)| depends(*index)).collect();
        let values: Vec<Vec<String>> = changes
            .iter()
            .map(|(_, value)| value.iter().map(ToString::to_string).collect())
            .collect();
        let edits: Vec<ValueEdit<'_>> = changes
            .iter()
            .zip(&paths)
            .zip(&values)
            .map(|(((_, value), path), values)| ValueEdit {
                path,
                change: match value {
                    Some(_) => ValueChange::Replace(values),
                    None => ValueChange::Remove { keep: 1 },
                },
            })
            .collect();
        let lines: Vec<&str> = text.split('\n').collect();
        let together = started(text, &lines).with_values(None, &edits);
        let one_by_one = edits
            .iter()
            .try_fold(started(text, &lines), |applied, edit| {
                let locator = FrontmatterLocator::new(Some(&applied.text));
                applied.with_value(&locator, edit)
            });
        let parts = |result: Result<Applied<'_>, EditReason>| {
            result.map(|applied| (applied.plan.splices(), applied.text))
        };
        let (together, one_by_one) = (parts(together), parts(one_by_one));
        assert_eq!(together, one_by_one, "{text}");
        let count = Run::gather(text, &FrontmatterLocator::new(Some(text)), &edits).count;
        (count, together.ok().map(|(_, text)| text))
    }

    #[test]
    fn edit_values_from_the_last_line_up_are_applied_together() {
        let text = source(&[
            "            - a --> b # 覚え書き",
            "            # 項目の間",
            "            - \"c --> d\"",
            "",
            "            - e --> f",
            "            - g --> h",
        ]);
        let (count, result) = applied(
            &text,
            &[
                (3, None),
                (2, Some("e: x --> f")),
                (1, None),
                (0, Some("z --> b")),
            ],
        );
        assert_eq!(count, 4);
        assert_eq!(
            result.as_deref(),
            Some(
                source(&[
                    "            - z --> b # 覚え書き",
                    "            # 項目の間",
                    "",
                    "            - \"e: x --> f\"",
                ])
                .as_str()
            )
        );
    }

    #[test]
    fn edit_values_stop_before_an_edit_that_reaches_outside_its_lines() {
        let plain = "            - a --> b";
        // 一覧が空になる削除は、上のキーも消す
        let (count, result) = applied(
            &source(&[plain, plain, plain]),
            &[(2, None), (1, None), (0, None)],
        );
        assert_eq!(count, 2);
        assert_eq!(
            result.as_deref(),
            Some("---\nmarkdag:\n    direction: TB\n---\n# R\n")
        );
        // 「-」だけの行のあとの値は、値の行を消しても項目が残る
        let (count, _) = applied(
            &source(&[plain, "            -\n              c --> d", plain]),
            &[(2, None), (1, None), (0, None)],
        );
        assert_eq!(count, 1);
        // 複数行の値は、項目の行ごと書き直す
        let (count, _) = applied(
            &source(&[
                plain,
                "            - >-\n              c\n              --> d",
                plain,
            ]),
            &[(2, Some("x --> y")), (1, Some("x --> d")), (0, None)],
        );
        assert_eq!(count, 1);
        // 後ろの行へ戻る書き換え
        let (count, _) = applied(
            &source(&[plain, plain, plain]),
            &[(1, Some("x")), (2, None)],
        );
        assert_eq!(count, 1);
    }

    #[test]
    fn edit_values_are_applied_one_by_one_with_aliases_flow_lists_and_syntax_errors() {
        let aliased = source(&[
            "            - &k a --> b",
            "            - *k",
            "            - c --> d",
        ]);
        assert_eq!(applied(&aliased, &[(2, None), (0, None)]).0, 0);
        let flow = "---\nmarkdag:\n    relations:\n        depends: [a --> b, c --> d]\n---\n# R\n";
        assert_eq!(applied(flow, &[(1, None), (0, None)]), (0, None));
        let broken = source(&[
            "            - a --> b",
            "            - \"c",
            "            - d",
        ]);
        assert_eq!(applied(&broken, &[(2, None), (0, None)]), (0, None));
    }

    #[test]
    fn edit_values_appended_together_match_appending_one_by_one() {
        for items in [
            &["            - a --> b"][..],
            &["            - &k a --> b"],
            &["            - &k \"a --> b\""],
            &["            - |-", "                a --> b", ""],
            &["        - a --> b"],
            &[],
        ] {
            let text = source(items);
            let lines: Vec<&str> = text.split('\n').collect();
            let path = ["markdag", "relations", "depends"];
            let values = ["x --> y", "p: q --> r", "s --> t"];
            let parts = |result: Result<Applied<'_>, EditReason>| {
                result.map(|applied| (applied.plan.splices(), applied.text))
            };
            let together = parts(started(&text, &lines).with_appended(&path, &values));
            let one_by_one = parts(
                values
                    .iter()
                    .try_fold(started(&text, &lines), |applied, value| {
                        applied.with_items(&path, &[value])
                    }),
            );
            assert_eq!(together, one_by_one, "{text}");
        }
    }
}
