// タスクの記号 (`[ ]`、`[/]`、`[x]`、`[X]`、`[-]` と、あとの空白かタブ) を、読んだ木から決める。
// 項目がタスクなのは、中身の最初のブロックが段落で、その字が項目の印と同じ行から、記号で始まるとき。見出しは、見出しの字が記号で始まるとき。
// 1 行目を文字に直して読み直すと、字下げのコードなどのブロックも段落になるので、項目は、初めて現れた読みで決め、あとの読みで変えない。
use std::collections::HashMap;

use comrak::nodes::{AstNode, NodeValue};
use indexmap::IndexMap;

use super::definitions::text_line;
use super::mark_lines::{self, Filler};
use super::outline::LineMarks;
use super::task::task_state_of;
use crate::model::util::to_u32;
use crate::types::{TaskMark, TaskState};

/// 原文に書いたタスクの記号
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct WrittenMark {
    /// 文書の全体での行の添字
    pub(crate) line: u32,
    /// `[` の位置 (行の中のバイト)
    pub(crate) start: u32,
    pub(crate) state: TaskState,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Item {
    mark: Option<WrittenMark>,
    takes_mark: bool,
}

/// 読んだ本文の、項目と見出しの記号
#[derive(Debug, Default)]
pub(super) struct TaskMarks {
    // 項目の始まり (sourcepos の行と桁) が鍵。1 行に項目が並んでも、桁で分かれる
    items: HashMap<(usize, usize), Item>,
    // 行末の印を取り除いた行 (本文の行の添字。昇順)。記号のあとの空白も一緒に取り除いてある
    trimmed: Vec<usize>,
    frontmatter_lines: usize,
}

impl TaskMarks {
    pub(super) fn new(marks: &IndexMap<usize, LineMarks>, frontmatter_lines: usize) -> Self {
        let mut trimmed: Vec<usize> = marks
            .keys()
            .filter_map(|line| line.checked_sub(frontmatter_lines))
            .collect();
        trimmed.sort_unstable();
        TaskMarks {
            items: HashMap::new(),
            trimmed,
            frontmatter_lines,
        }
    }

    /// 本文 (text) を読んだ木から、まだ決めていない項目の分を足す
    pub(super) fn add_items<'a>(
        &mut self,
        document: &'a AstNode<'a>,
        text: &str,
        fillers: &[Filler],
    ) {
        let lines: Vec<&str> = text.split('\n').collect();
        for item in document.descendants() {
            if !matches!(item.data().value, NodeValue::Item(_)) {
                continue;
            }
            let key = key_of(item);
            if !self.items.contains_key(&key) {
                let read = self.read_item(item, &lines, fillers);
                self.items.insert(key, read);
            }
        }
    }

    fn read_item<'a>(&self, item: &'a AstNode<'a>, lines: &[&str], fillers: &[Filler]) -> Item {
        let line = item.data().sourcepos.start.line;
        let filled = mark_lines::is_filled(fillers, line.saturating_sub(1));
        let first = item
            .children()
            .find(|child| !(filled && is_html_at(child, line)));
        let Some(first) = first.filter(|first| matches!(first.data().value, NodeValue::Paragraph))
        else {
            return Item::default();
        };
        let position = first.data().sourcepos.start;
        // 仮の中身に続きの字がある段落は、次の行から始まる
        let starts_here = position.line == line && !filled && text_line(first, lines) == line;
        Item {
            mark: starts_here
                .then(|| self.mark_at(lines, position.line, position.column.saturating_sub(1)))
                .flatten(),
            takes_mark: true,
        }
    }

    // 行 (1 始まり) の start (バイト) からの字が記号なら、その記号
    fn mark_at(&self, lines: &[&str], line: usize, start: usize) -> Option<WrittenMark> {
        let index = line.saturating_sub(1);
        let text = lines.get(index)?;
        let trimmed = self.trimmed.binary_search(&index).is_ok();
        Some(WrittenMark {
            line: to_u32(index + self.frontmatter_lines),
            start: to_u32(start),
            state: leading_mark(text.get(start..)?, trimmed)?,
        })
    }

    /// 項目に書いた記号
    pub(super) fn of_item<'a>(&self, item: &'a AstNode<'a>) -> Option<WrittenMark> {
        self.items.get(&key_of(item))?.mark
    }

    /// 項目が、1 行目に記号を持てるか (中身が段落から始まるか)
    pub(super) fn takes_mark<'a>(&self, item: &'a AstNode<'a>) -> bool {
        self.items
            .get(&key_of(item))
            .is_some_and(|item| item.takes_mark)
    }

    /// 見出しに書いた記号
    pub(super) fn of_heading<'a>(
        &self,
        heading: &'a AstNode<'a>,
        lines: &[&str],
    ) -> Option<WrittenMark> {
        let data = heading.data();
        let position = data.sourcepos.start;
        let setext = matches!(&data.value, NodeValue::Heading(heading) if heading.setext);
        // 下線の見出しの上に書いた参照の定義は、見出しの字でない
        let own = if setext {
            text_line(heading, lines)
        } else {
            position.line
        };
        let line = lines.get(own.saturating_sub(1))?;
        let from = if own == position.line {
            position.column.saturating_sub(1)
        } else {
            0
        };
        let text = line.get(from..)?;
        let spaces = [' ', '\t'];
        let mut head = text.trim_start_matches(spaces);
        if matches!(&data.value, NodeValue::Heading(heading) if !heading.setext) {
            head = head.trim_start_matches('#').trim_start_matches(spaces);
        }
        self.mark_at(lines, own, line.len() - head.len())
    }
}

fn key_of<'a>(item: &'a AstNode<'a>) -> (usize, usize) {
    let start = item.data().sourcepos.start;
    (start.line, start.column)
}

fn is_html_at<'a>(block: &'a AstNode<'a>, line: usize) -> bool {
    let data = block.data();
    matches!(data.value, NodeValue::HtmlBlock(_)) && data.sourcepos.start.line == line
}

/// 文字の頭の記号の状態。記号のあとに空白かタブが要る。trimmed は、その空白を行末の印と一緒に取り除いてある行か
fn leading_mark(text: &str, trimmed: bool) -> Option<TaskState> {
    let (mark, rest) = split_mark(text)?;
    let ends = rest.starts_with([' ', '\t']) || (trimmed && rest.is_empty());
    ends.then(|| task_state_of(mark))
}

/// 文字の頭の `[ ]` などと、そのあと
pub(super) fn split_mark(text: &str) -> Option<(TaskMark, &str)> {
    let inner = text.strip_prefix('[')?;
    let mark = match inner.chars().next()? {
        ' ' => TaskMark::Space,
        '/' => TaskMark::Slash,
        'x' | 'X' => TaskMark::X,
        '-' => TaskMark::Hyphen,
        _ => return None,
    };
    Some((mark, inner.get(1..)?.strip_prefix(']')?))
}
