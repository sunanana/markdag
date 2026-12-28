// 行末の印 (%グループ、#タグ、$id) を取り除くと項目の印だけが残る行に、本文を読む間だけ置く仮の中身。
// 何も置かないと、直前の段落が `-` を下線とする見出しになり、空行をはさんだ子は項目から外れる。
// ふつうは、その行だけで終わる空のコメントを置く。すぐ下の行が段落の続きとして読まれる文字なら、コメントでは項目から外れるので、
// 本文に出てこない 1 字を置く。どちらも、最後に読んだ木から除くので、名前、内容、位置のどれにも出ない。
use std::sync::LazyLock;

use comrak::Arena;
use comrak::nodes::{AstNode, NodeValue};
use regex::Regex;

use super::definitions::definition_lines;
use super::outline::{node_items, parse_body};

const COMMENT: &str = "<!---->";

// 段落に割り込む項目の書き始め。続きの文字を読む範囲を、ここで切る
static ITEM_START: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[ \t]*(?:[-*+]|[0-9]+[.)])(?:[ \t]|$)").expect("固定の正規表現")
});

#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    Comment,
    Letter(char),
}

/// 仮の中身を置いた行
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Filler {
    /// 本文の行の添字
    line: usize,
    kind: Kind,
}

/// 本文 (改行をそろえたもの) の marks の行に、仮の中身を置く
pub(super) fn fill(body: &str, marks: &[usize]) -> (String, Vec<Filler>) {
    if marks.is_empty() {
        return (body.to_string(), Vec::new());
    }
    let mut lines: Vec<String> = body.split('\n').map(str::to_string).collect();
    let letter = ('\u{e000}'..='\u{f8ff}').find(|&letter| !body.contains(letter));
    let mut fillers = Vec::with_capacity(marks.len());
    for &line in marks {
        let kind = letter
            .filter(|_| goes_on_as_text(lines.get(line + 1..).unwrap_or_default()))
            .map_or(Kind::Comment, Kind::Letter);
        let Some(text) = lines.get_mut(line) else {
            continue;
        };
        text.push(' ');
        match kind {
            Kind::Comment => text.push_str(COMMENT),
            Kind::Letter(letter) => text.push(letter),
        }
        fillers.push(Filler { line, kind });
    }
    (lines.join("\n"), fillers)
}

/// 仮の中身を置いた行か (line は本文の行の添字。fillers は行の順)
pub(super) fn is_filled(fillers: &[Filler], line: usize) -> bool {
    fillers
        .binary_search_by_key(&line, |filler| filler.line)
        .is_ok()
}

/// 項目の中身にならなかった仮の中身 (段落の続き、コード、HTML のブロックの中の行に置いたもの) を本文から除く。
/// 1 つでも除いたら true で、呼ぶ側が読み直す
pub(super) fn drop_strays<'a>(
    document: &'a AstNode<'a>,
    text: &mut String,
    fillers: &mut Vec<Filler>,
) -> bool {
    if fillers.is_empty() {
        return false;
    }
    let found = filled_blocks(document, fillers);
    if found.iter().all(Option::is_some) {
        return false;
    }
    let mut lines: Vec<&str> = text.split('\n').collect();
    let mut kept = Vec::with_capacity(fillers.len());
    for (filler, block) in std::mem::take(fillers).into_iter().zip(found) {
        if block.is_some() {
            kept.push(filler);
        } else if let Some(line) = lines.get_mut(filler.line) {
            *line = without_filler(line, filler.kind);
        }
    }
    *text = lines.join("\n");
    *fillers = kept;
    true
}

/// 仮の中身を木から除く。続きの文字がある段落は、次の行から始まる段落になる
pub(super) fn clear<'a>(document: &'a AstNode<'a>, text: &str, fillers: &[Filler]) {
    if fillers.is_empty() {
        return;
    }
    let lines: Vec<&str> = text.split('\n').collect();
    for (filler, block) in fillers.iter().zip(filled_blocks(document, fillers)) {
        let Some(block) = block else {
            continue;
        };
        if filler.kind == Kind::Comment {
            block.detach();
            continue;
        }
        if let Some(letter) = block.first_child() {
            letter.detach();
        }
        if let Some(line_break) = block.first_child().filter(|node| {
            matches!(
                node.data().value,
                NodeValue::SoftBreak | NodeValue::LineBreak
            )
        }) {
            line_break.detach();
        }
        if block.first_child().is_none() {
            block.detach();
            continue;
        }
        let next = lines.get(filler.line + 1).copied().unwrap_or_default();
        let indent = next.len() - next.trim_start_matches([' ', '\t']).len();
        let start = &mut block.data_mut().sourcepos.start;
        start.line += 1;
        start.column = indent + 1;
    }
}

// 仮の中身の行から始まるいちばん深い項目の、最初のブロックが仮の中身なら、そのブロック
fn filled_blocks<'a>(
    document: &'a AstNode<'a>,
    fillers: &[Filler],
) -> Vec<Option<&'a AstNode<'a>>> {
    let mut found: Vec<Option<&'a AstNode<'a>>> = vec![None; fillers.len()];
    // 項目も仮の中身も文書の順。同じ行の項目は、後ろのものほど深い
    let mut at = 0;
    for item in node_items(document) {
        let line = item.data().sourcepos.start.line.saturating_sub(1);
        while fillers.get(at).is_some_and(|filler| filler.line < line) {
            at += 1;
        }
        let Some(filler) = fillers.get(at).filter(|filler| filler.line == line) else {
            continue;
        };
        if let Some(slot) = found.get_mut(at) {
            *slot = item.first_child().filter(|first| is_filler(first, filler));
        }
    }
    found
}

fn is_filler<'a>(block: &'a AstNode<'a>, filler: &Filler) -> bool {
    let data = block.data();
    if data.sourcepos.start.line != filler.line + 1 {
        return false;
    }
    match (&data.value, filler.kind) {
        (NodeValue::HtmlBlock(html), Kind::Comment) => html.literal.trim_end() == COMMENT,
        (NodeValue::Paragraph | NodeValue::Heading(_), Kind::Letter(letter)) => {
            block.first_child().is_some_and(|first| {
                matches!(&first.data().value, NodeValue::Text(text) if text.starts_with(letter))
            })
        }
        _ => false,
    }
}

/// 仮の中身を除いた本文。行の数は変わらない
pub(super) fn without_fillers(text: String, fillers: &[Filler]) -> String {
    if fillers.is_empty() {
        return text;
    }
    let mut lines: Vec<&str> = text.split('\n').collect();
    for filler in fillers {
        if let Some(line) = lines.get_mut(filler.line) {
            *line = without_filler(line, filler.kind);
        }
    }
    lines.join("\n")
}

fn without_filler(line: &str, kind: Kind) -> &str {
    let bare = match kind {
        Kind::Comment => line.strip_suffix(COMMENT),
        Kind::Letter(letter) => line.strip_suffix(letter),
    };
    bare.and_then(|bare| bare.strip_suffix(' ')).unwrap_or(line)
}

// すぐ下の行が段落の文字か。参照の定義、表、下線の見出しは後ろの行まで見ないと分からないので、段落の終わりまでを読む
fn goes_on_as_text(below: &[String]) -> bool {
    let text: Vec<&str> = below
        .iter()
        .map(String::as_str)
        .take_while(|line| !line.trim_matches([' ', '\t']).is_empty() && !ITEM_START.is_match(line))
        .collect();
    if text.is_empty() {
        return false;
    }
    let arena = Arena::new();
    let is_paragraph = parse_body(&arena, &text.join("\n"))
        .first_child()
        .is_some_and(|first| matches!(first.data().value, NodeValue::Paragraph));
    is_paragraph && definition_lines(&text) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mark_lines_regexes_compile() {
        LazyLock::force(&ITEM_START);
    }

    fn filled(body: &str) -> String {
        fill(body, &[0]).0.replace('\u{e000}', "字")
    }

    #[test]
    fn mark_lines_put_a_letter_only_above_text() {
        assert_eq!(filled("-\n続き\n"), "- 字\n続き\n");
        assert_eq!(filled("- -\n続き\n  - A\n"), "- - 字\n続き\n  - A\n");
        for below in [
            "",
            "\n続き\n",
            "  - A\n",
            "[x]: /here\n",
            "[x]:\n/here\n続き\n",
            "[x\ny]: /here\n続き\n",
            "[x]: /here\n文 [z](/u\n\"t\")\n",
            "| 列 |\n| --- |\n",
            "見出し\n===\n",
            "---\n",
            "> 引用\n",
            "```\nコード\n```\n",
            "<div>\n</div>\n",
        ] {
            assert_eq!(
                filled(&format!("-\n{below}")),
                format!("- {COMMENT}\n{below}"),
                "{below:?}"
            );
        }
    }

    #[test]
    fn mark_lines_put_a_letter_that_the_body_does_not_have() {
        let (text, _) = fill("-\n続き \u{e000}\n", &[0]);
        assert_eq!(text, "- \u{e001}\n続き \u{e000}\n");
    }

    #[test]
    fn mark_lines_put_a_letter_above_text_that_only_looks_like_a_definition() {
        for below in ["[x] 続き\n", "[x](/u) と [y]: /here\n", "[x]:\n\n/here\n"] {
            assert_eq!(filled(&format!("-\n{below}")), format!("- 字\n{below}"));
        }
    }
}
