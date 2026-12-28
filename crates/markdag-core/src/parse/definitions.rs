// 段落の頭に書いた、リンクの参照の定義 (`[x]: /url "題"`) が占める行。
// 読んだ木では、定義は段落から取り除かれるが、段落の始まりは定義の行のままなので、字の残る最初の行をここで数える。
// 名前、URL、題はそれぞれ行をまたげるので、行を足しながら読んで、何も残らない所までを定義とする。
use std::borrow::Cow;

use comrak::Arena;
use comrak::nodes::{AstNode, NodeValue};

use super::line_starts::{containers_of, read_text};
use super::outline::parse_body;

// 名前の終わりから URL までに、題のほかにまたぎうる行の数
const LINES_TO_URL: usize = 3;

/// 段落の字が残る最初の行 (sourcepos と同じ 1 始まり)。lines は読んだ本文の行
pub(super) fn text_line<'a>(paragraph: &'a AstNode<'a>, lines: &[&str]) -> usize {
    let position = paragraph.data().sourcepos;
    let start = position.start.line;
    let first = lines
        .get(start.saturating_sub(1))
        .and_then(|line| line.get(position.start.column.saturating_sub(1)..))
        .unwrap_or_default();
    if !first.starts_with('[') || is_above_table(paragraph) {
        return start;
    }
    let containers = containers_of(paragraph);
    let below = lines.get(start..position.end.line).unwrap_or_default();
    let below: Vec<Cow<'_, str>> = below
        .iter()
        .map(|line| read_text(line, &containers))
        .collect();
    let read = std::iter::once(first).chain(below.iter().map(AsRef::as_ref));
    let read: Vec<&str> = read.map(trim_end).collect();
    let count = count_lines(&read);
    // 全部の行が定義なら、段落は木に残らない
    if count == read.len() {
        start
    } else {
        start + count
    }
}

/// すぐ下の行から表が続く段落か。表の見出しの行はもとは段落の最後の行で、残りの行だけを、読んだ字のまま段落にする。
/// ここの参照の定義は取り除かれず、文字で残る
pub(super) fn is_above_table<'a>(paragraph: &'a AstNode<'a>) -> bool {
    paragraph.next_sibling().is_some_and(|next| {
        let table = next.data();
        matches!(table.value, NodeValue::Table(_))
            && table.sourcepos.start.line == paragraph.data().sourcepos.end.line + 1
    })
}

/// 表と、その上に続く段落の行を、原文の行に直す。定義のすぐ下に `-` か `=` だけの行があると、解析器は定義を段落から先に取り除くので、
/// 続く表の見出しの行までが、定義の行の数だけ上へずれている。表の終わりと本体の行は正しい
pub(super) fn lower_tables<'a>(document: &'a AstNode<'a>) {
    let tables = document
        .descendants()
        .filter(|node| matches!(node.data().value, NodeValue::Table(_)));
    for table in tables {
        let mut rows = table.children();
        let head = rows.next();
        let head_line = match rows.next() {
            Some(row) => row.data().sourcepos.start.line.saturating_sub(2),
            None => table.data().sourcepos.end.line.saturating_sub(1),
        };
        let start = table.data().sourcepos.start.line;
        let dropped = head_line.saturating_sub(start);
        if dropped == 0 {
            continue;
        }
        table.data_mut().sourcepos.start.line = head_line;
        let paragraph = table
            .previous_sibling()
            .filter(|above| above.data().sourcepos.end.line + 1 == start);
        for node in [head, paragraph]
            .into_iter()
            .flatten()
            .flat_map(AstNode::descendants)
        {
            let position = &mut node.data_mut().sourcepos;
            position.start.line += dropped;
            position.end.line += dropped;
        }
    }
}

/// 段落の行の並びの頭にある、参照の定義の行の数。引用の中の段落なら、続きの行の `>` を付けたままでよい
pub(crate) fn definition_lines(lines: &[&str]) -> usize {
    let lines: Vec<&str> = lines
        .iter()
        .map(|line| trim_end(line.trim_start_matches([' ', '\t', '>'])))
        .collect();
    count_lines(&lines)
}

fn count_lines(lines: &[&str]) -> usize {
    definition_counts(lines).into_iter().sum()
}

/// 行の並びの頭に続く参照の定義の、1 つずつの行の数
pub(super) fn definition_counts(lines: &[&str]) -> Vec<usize> {
    let mut from = 0;
    let mut counts = Vec::new();
    while let Some(count) = lines.get(from..).and_then(first_definition) {
        counts.push(count);
        from += count;
    }
    counts
}

fn first_definition(lines: &[&str]) -> Option<usize> {
    if !lines.first()?.starts_with('[') {
        return None;
    }
    let named = lines.iter().position(|line| line.contains("]:"))?;
    let mut found = None;
    for (index, line) in lines.iter().enumerate().skip(named) {
        // 題の終わりか、題のない定義の終わりになりうる行だけを読む
        let may_end = index <= named + LINES_TO_URL || line.ends_with(['"', '\'', ')']);
        if may_end && is_definitions(lines.get(..=index).unwrap_or_default()) {
            found = Some(index + 1);
            // 次の行が題でなければ、ここで終わり
            if !lines
                .get(index + 1)
                .is_some_and(|next| next.starts_with(['"', '\'', '(']))
            {
                break;
            }
        }
    }
    found
}

fn trim_end(line: &str) -> &str {
    line.trim_end_matches([' ', '\t'])
}

// 定義だけの行は、読んだ木に何も残さない。`<>` で囲んだ URL は、あとに字 (改行) がないと定義に読まれない。
// 2 行目からは、段落の続きに書ける字ならどれでもありうる (`===` も URL になる) ので、ブロックに読まれない深さに下げて読む
fn is_definitions(lines: &[&str]) -> bool {
    let arena = Arena::new();
    parse_body(&arena, &format!("{}\n", lines.join("\n    ")))
        .first_child()
        .is_none()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn definition_lines_are_counted_over_lines() {
        for (text, count) in [
            ("設計", 0),
            ("[x] 設計", 0),
            ("[x]: /here", 1),
            ("[x]: /here\n設計", 1),
            ("[x]: /here\n\"題\"\n設計", 2),
            ("[x]:\n/here\n設計", 2),
            ("[x]:\n/here\n\"題\"\n設計", 3),
            ("[x]: /here \"題の\n続き\n終わり\"\n設計", 3),
            ("[x]: /here\n\"題で\nない\n設計", 1),
            ("[x]: /a\n[y]: /b\n設計", 2),
            ("[x]: /a\n[y] 設計", 1),
            ("[x]: /a b\n設計", 0),
            ("[x]: /a\n文 [z](/u\n\"t\")", 1),
            ("[x]: /a\n> [y]: /b\n> 設計", 2),
            ("[x]: <u>\n設計", 1),
            ("[x]:\n<u>\n設計", 2),
            ("[x]:\n===\n設計", 2),
            ("[x]:\n---\n[y]:\n#z\n設計", 4),
            ("[x]:\n- a\n設計", 0),
            ("[x]: /u\n===", 1),
        ] {
            let lines: Vec<&str> = text.split('\n').collect();
            assert_eq!(definition_lines(&lines), count, "{text:?}");
        }
    }
}
