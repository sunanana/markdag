// 付け替えの前と後で、図に描かれる relations の線と、式に書いてある線を見比べて、知らせを作る。
// 知らせは、消すつもりだった線ではなく、書き換えたあとの原文を読み直した結果から出す。範囲の記号の付いた項の中身や、読める参照は、
// 付け替えだけで替わるので、消した線がない付け替えでも、図に出なくなる線と増える線がある。
// ノードは、前にもいたものは前の id で、後にだけいるもの (隣が抜けて図に出てきた、名前のない見出しなど) は後の id で見分ける。
use std::collections::{HashMap, HashSet};

use indexmap::{IndexMap, IndexSet};

use super::blocks::ParsedSource;
use super::verify::target_of;
use crate::types::{
    EditLine, EditNote, EditNoteCode, EditNoteLines, LayoutInputRelation, NodeTarget, RelationKind,
};

/// 前と後の図を通したノード
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum LineEnd {
    /// 前の図にいたノード (前の id)
    Known(u32),
    /// 後の図にだけいるノード (後の id)
    Appeared(u32),
}

/// 始点と終点
pub(super) type Line = (LineEnd, LineEnd);

/// 前の図の id で書いた線
pub(super) fn known((source, target): (u32, u32)) -> Line {
    (LineEnd::Known(source), LineEnd::Known(target))
}

/// 後の図の id で書いた線。old_ids は、後の id から前の id への対応
pub(super) fn after_move((source, target): (u32, u32), old_ids: &HashMap<u32, u32>) -> Line {
    let end = |id: u32| {
        let old = old_ids.get(&id).copied();
        old.map_or(LineEnd::Appeared(id), LineEnd::Known)
    };
    (end(source), end(target))
}

/// 図 1 つの線 (どちらも書いてある順)
pub(super) struct Lines {
    pub(super) drawn: IndexMap<Line, RelationKind>,
    /// 全体が読める式を広げた線。描かれない線 (輪、重なり、自分への線) も入る
    pub(super) written: IndexSet<Line>,
}

impl Lines {
    pub(super) fn new(
        relations: &[LayoutInputRelation],
        line_of: impl Fn((u32, u32)) -> Line,
        written: IndexSet<Line>,
    ) -> Self {
        let relations = relations.iter();
        let drawn = relations.map(|line| (line_of((line.source, line.target)), line.kind));
        Lines {
            drawn: drawn.collect(),
            written,
        }
    }
}

/// 付け替えが式に行ったこと
pub(super) struct Rewriting {
    /// 消す線が輪になるか。false なら、新しい親子の線と重なる
    pub(super) is_loop: bool,
    /// 消すと決めた線
    pub(super) chosen: HashSet<Line>,
    /// 1 つ以上の式から切った線 (抜いた段の前後の線も入る)
    pub(super) cut: HashSet<Line>,
    /// 段を抜いた前後をつないだ線
    pub(super) joined: IndexSet<Line>,
    /// 付け替えで式の全体が読めなくなり、書いてあるのに図に出なくなった線
    pub(super) unreadable: IndexSet<Line>,
}

/// 見比べた結果の知らせ (消した線とつないだ線、図に出ない線、増えた線の順)
pub(super) fn line_notes(
    before: (&ParsedSource<'_>, &Lines),
    after: (&ParsedSource<'_>, &Lines),
    rewriting: &Rewriting,
) -> Vec<EditNote> {
    let (before_read, before) = before;
    let (after_read, after) = after;
    let remaining: IndexSet<Line> = after
        .written
        .iter()
        .chain(&rewriting.unreadable)
        .copied()
        .collect();
    let removed: Vec<Line> = before
        .drawn
        .keys()
        .filter(|line| !after.drawn.contains_key(*line))
        .filter(|line| {
            let is_cut = rewriting.cut.contains(*line);
            is_cut || (rewriting.chosen.contains(*line) && !remaining.contains(*line))
        })
        .copied()
        .collect();
    let joined: Vec<Line> = rewriting
        .joined
        .iter()
        .filter(|line| after.drawn.contains_key(*line))
        .copied()
        .collect();
    // 前から書いてあるのに描かれていなかった線は、知らせない
    let is_undrawn = |line: &Line| {
        remaining.contains(line)
            && !after.drawn.contains_key(line)
            && (before.drawn.contains_key(line) || !before.written.contains(line))
    };
    let others = remaining
        .iter()
        .filter(|line| !before.drawn.contains_key(*line));
    let undrawn: Vec<Line> = before
        .drawn
        .keys()
        .chain(others)
        .filter(|line| is_undrawn(line))
        .copied()
        .collect();
    let added: Vec<Line> = after
        .drawn
        .keys()
        .filter(|line| !before.written.contains(*line) && !rewriting.joined.contains(*line))
        .copied()
        .collect();

    let target = |end: LineEnd| -> NodeTarget {
        let (node, id) = match end {
            LineEnd::Known(id) => (before_read.node(id), id),
            LineEnd::Appeared(id) => (after_read.node(id), id),
        };
        node.map_or_else(
            || NodeTarget {
                id: f64::from(id),
                ref_text: String::new(),
            },
            target_of,
        )
    };
    // 「線」に続けて書く字。2 本までは線を並べ、3 本からは数で書く
    let listed = |lines: &[Line]| -> String {
        if lines.len() > 2 {
            return format!(" {} 本", lines.len());
        }
        let name = |end: LineEnd| {
            let NodeTarget { id, ref_text } = target(end);
            if ref_text.is_empty() {
                format!("#{id}")
            } else {
                ref_text
            }
        };
        let lines = lines.iter();
        lines
            .map(|(source, to)| format!("「{} --> {}」", name(*source), name(*to)))
            .collect()
    };
    let note = |code: EditNoteCode, lines: &[Line], message: String| EditNote {
        code,
        count: u32::try_from(lines.len()).unwrap_or(u32::MAX),
        message,
        lines: None,
    };
    let mut notes = Vec::new();
    if !removed.is_empty() || !joined.is_empty() {
        let reason = if rewriting.is_loop {
            "輪になるので"
        } else {
            "親子の線と重なるので"
        };
        let message = match (removed.is_empty(), joined.is_empty()) {
            (false, true) => format!("{reason}、線{}を消しました", listed(&removed)),
            (true, _) => format!("線{}をつなぎました", listed(&joined)),
            (false, false) => {
                let counted = if joined.len() > 2 { "線" } else { "" };
                format!(
                    "{reason}、線{}を消し、{counted}{}をつなぎました",
                    listed(&removed),
                    listed(&joined)
                )
            }
        };
        let with_ends = |lines: &[Line], kinds: &IndexMap<Line, RelationKind>| -> Vec<EditLine> {
            let lines = lines.iter();
            lines
                .filter_map(|line| {
                    Some(EditLine {
                        kind: *kinds.get(line)?,
                        source: target(line.0),
                        target: target(line.1),
                    })
                })
                .collect()
        };
        notes.push(EditNote {
            lines: Some(EditNoteLines {
                removed: with_ends(&removed, &before.drawn),
                joined: with_ends(&joined, &after.drawn),
            }),
            ..note(EditNoteCode::RelationsRemoved, &removed, message)
        });
    }
    if !undrawn.is_empty() {
        let message = format!("Markdown に残る線{}は図に出ません", listed(&undrawn));
        notes.push(note(EditNoteCode::RelationsUndrawn, &undrawn, message));
    }
    if !added.is_empty() {
        let message = format!("線{}が増えました", listed(&added));
        notes.push(note(EditNoteCode::RelationsAdded, &added, message));
    }
    notes
}
