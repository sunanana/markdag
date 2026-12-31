// 原文なし。
// 原文の書き換え (GUI 編集の操作) と、読むだけの問い合わせ (inspect_node)。原文と操作を受けて、書き換えた行 (行の差し替えの列) と
// 書き換えたあとに選ぶものを返すか、変えない理由か断る理由を返す。原文の全体は返さず、包みが原文の行に継ぎ足す
// (書き換えない行の字を原文のまま保つ)。書き換えたあとの原文を解析し直し、ねらいと違う形に読まれる書き換えは断る。
// 本文の書き換えと、frontmatter の書き換え (位置の木で行を探して足す、消す、書き直す) と、両方にまたがるグループの書き換え
// (本文の %印と markdag.groups の定義)、詳細とタグの書き換え (markdag キーのない文書には markdag: を足す)、タスクの記号の付け外しを受け持つ。
// 本文を書き換えたときは、frontmatter の参照を追って書き直す (名前の変更と削除の追随、読み方が変わって指せなくなった参照の守り)。
// 文書の先頭の BOM は、入り口で外して操作を当て、書き換えたあとの 1 行目の頭に戻す (操作の側は BOM を知らない)。
// 原文の書き方の都合では断らず、書き直して通す: 単独の \r は文書の改行にそろえてから操作を当て、frontmatter の書き方
// (フロー形式、| や > の値) か本文の書き方 (項目の外なのに字下げの深い中身など) で操作が断ったときは、その所を書き直した原文で操作をやり直す。それでも通らなければ、操作の結果を別の形で書く。
// 書き直しは操作の書き換えと 1 つの差し替えの列にまとめ、操作が書き換えないとき (変えない、断る) は書き直しも返さない。
// 操作の失敗は戻り値の status で返し、誤り (境界の封筒の error) にはしない。DOM も JS も知らない。
pub(crate) mod blocks;
mod body;
mod collisions;
mod cutting;
mod details;
mod first_line;
mod frontmatter;
mod groups;
mod headings;
mod items;
mod keyed;
mod left_definitions;
mod line_changes;
mod lines;
mod marked_line;
mod names;
mod patch;
mod raised_html;
mod reading_memo;
mod ready_for_key;
mod refs;
mod relations;
mod renumber;
mod reshape;
mod restyle;
mod settle;
mod shape;
mod tags;
mod tasks;
mod title_html;
mod titled;
mod value_edits;
mod verify;

use std::collections::HashSet;

use self::lines::LinePlan;
use crate::parse::split_bom;
use crate::types::{
    EditOp, EditReason, EditReasonCode, EditSourceResult, InspectNodeResult, LineSplice, LostLink,
    NodeTarget,
};

/// 原文に操作を当てる。書き換えたら行の差し替えの列と選び直すもの、そうでなければ変えない理由か断る理由
pub fn edit_source(source: &str, op: &EditOp) -> EditSourceResult {
    let _remembering = reading_memo::remember();
    let (bom, text) = split_bom(source);
    let result = match lines::aligned_line_endings(text) {
        Some((aligned, lines)) => with_splices_before(text, &aligned, restyling(&lines, op)),
        None => restyling(text, op),
    };
    if bom.is_empty() {
        result
    } else {
        keeping_bom(source, result)
    }
}

// 先頭の BOM を外した原文の行に当てる差し替えの列を、source の行に当てる列にする。1 行目に触れる書き換えなら、
// 新しい 1 行目の頭に BOM を付ける
fn keeping_bom(source: &str, result: EditSourceResult) -> EditSourceResult {
    let (bom, text) = split_bom(source);
    let restored = |splices: Vec<LineSplice>| {
        if splices.first().is_none_or(|splice| splice.start > 0) {
            return splices;
        }
        let (written, bare): (Vec<&str>, Vec<&str>) =
            (source.split('\n').collect(), text.split('\n').collect());
        let mut plan = LinePlan::new(&written);
        plan.rewrite(0, bare.first().copied().unwrap_or_default().to_string());
        let mut plan = plan.then(&LinePlan::from_splices(&bare, &splices));
        match plan.line(0).map(|first| format!("{bom}{first}")) {
            Some(first) => plan.rewrite(0, first),
            None => plan.insert(0, vec![bom.to_string()]),
        }
        plan.splices()
    };
    match result {
        EditSourceResult::Edited {
            splices,
            select,
            rename,
            notes,
            tag,
        } => EditSourceResult::Edited {
            splices: restored(splices),
            select,
            rename,
            notes,
            tag,
        },
        other => other,
    }
}

// 操作を当てる。文書の形が変わるために断るなら、同じ操作を別の書き方で当てる。候補が増えるほど遅くなるので、コメントで分けるなどの
// まれにしか要らない書き方は、ふだんの直しで通らないときだけ試す
fn restyling(source: &str, op: &EditOp) -> EditSourceResult {
    if let Some(unchanged) = details::same_unshown_details(source, op) {
        return unchanged;
    }
    let result = restyling_with(source, op, &apply, false);
    if !is_misread(&result) {
        return result;
    }
    let ways: [(&Run, bool); 3] = [
        (&apply_otherwise, false),
        (&apply, true),
        (&apply_apart, false),
    ];
    let mut others = ways
        .into_iter()
        .map(|(run, has_comments)| restyling_with(source, op, run, has_comments));
    let is_accepted = |other: &EditSourceResult| !matches!(other, EditSourceResult::Refused { .. });
    let with_quote_below = || {
        let (splices, text) = ready_for_key::with_own_quote_below(source, op)?;
        let result = restyling_with(&text, op, &apply, false);
        Some(with_splices_before(source, &splices, result)).filter(is_accepted)
    };
    let other = others.find(is_accepted).or_else(with_quote_below);
    other.unwrap_or(result)
}

// 原文に操作を当てる関数
type Run = dyn Fn(&str, &EditOp) -> EditSourceResult;

fn is_misread(result: &EditSourceResult) -> bool {
    matches!(
        result,
        EditSourceResult::Refused { reason } if reason.code == EditReasonCode::StructureChanged
    )
}

// 操作を run で当て、frontmatter か本文の書き方の都合で断ったら、その所を書き直した原文でやり直す。書き直しても進まなくなれば止める
fn restyling_with(source: &str, op: &EditOp, run: &Run, has_comments: bool) -> EditSourceResult {
    let ready = ready_for_key::ready_for_key(source, op);
    let (mut before, mut text) = ready.unwrap_or_else(|| (Vec::new(), source.to_string()));
    let mut result = run(&text, op);
    let mut seen: HashSet<String> = HashSet::new();
    while seen.insert(text.clone()) {
        let EditSourceResult::Refused { reason } = &result else {
            break;
        };
        if let Some((splices, restyled)) = restyle::restyled(&text, reason) {
            before = lines::composed(source, &before, &splices);
            text = restyled;
            result = run(&text, op);
        } else if is_misread(&result)
            && let Some(settled) = settle::settled(&text, op, run, has_comments)
        {
            before = lines::composed(source, &before, &settled.splices);
            text = settled.text;
            result = settled.result;
        } else {
            break;
        }
    }
    with_splices_before(source, &before, result)
}

// 書き換えた結果の差し替えの列 (before を当てたあとの原文に対するもの) の前に before を重ね、source に当てる列にする。
// 断った理由の行も、source での行にする
pub(super) fn with_splices_before(
    source: &str,
    before: &[LineSplice],
    result: EditSourceResult,
) -> EditSourceResult {
    match result {
        EditSourceResult::Edited {
            splices,
            select,
            rename,
            notes,
            tag,
        } => EditSourceResult::Edited {
            splices: lines::composed(source, before, &splices),
            select,
            rename,
            notes,
            tag,
        },
        EditSourceResult::Refused { reason } if !before.is_empty() => EditSourceResult::Refused {
            reason: match reason.lost {
                Some(lost) => {
                    let olds = keyed::old_lines(before, source.split('\n').count());
                    let line = olds.get(lost.line as usize).copied();
                    frontmatter::link_lost(LostLink {
                        line: line.unwrap_or(lost.line),
                        ..lost
                    })
                }
                None => reason,
            },
        },
        other => other,
    }
}

// 操作を、受け取った原文の行にそのまま当てる
fn apply(source: &str, op: &EditOp) -> EditSourceResult {
    match op {
        EditOp::AddChild { parent, label } => body::add_child(source, parent, label),
        EditOp::AddSibling { node, label } => body::add_sibling(source, node, label),
        EditOp::AddSiblingBefore { node, label } => body::add_sibling_before(source, node, label),
        EditOp::RenameNode { node, label } => body::rename_node(source, node, label),
        EditOp::DeleteNodes { nodes } => body::delete_nodes(source, nodes),
        EditOp::MoveNode { node, parent } => body::move_node(source, node, parent),
        EditOp::SetDetails { node, text } => details::set_details(source, node, text),
        EditOp::SetTag {
            nodes,
            key,
            value,
            replace_key,
            replace,
            input,
        } => {
            let wanted = tags::WantedTag {
                key,
                value: value.as_deref(),
                replace_key: replace_key.as_deref(),
                replace: replace.as_ref(),
                input: *input,
            };
            tags::set_tag(source, nodes, &wanted)
        }
        EditOp::RemoveTag { nodes, key, tag } => match tag {
            Some(tag) => tags::remove_value(source, nodes, tag),
            None => tags::remove_tag(source, nodes, key),
        },
        EditOp::ToggleTag {
            nodes,
            key,
            value,
            exact,
            written,
        } => {
            let pressed = tags::PressedTag {
                key,
                value: value.as_deref(),
                exact: *exact,
                written: written.as_deref(),
            };
            tags::toggle_tag(source, nodes, &pressed)
        }
        EditOp::ToggleTaskMark { nodes } => tasks::toggle_task_mark(source, nodes),
        EditOp::AddRelation { from, to } => relations::add_relation(source, from, to),
        EditOp::JoinInto { sources, target } => relations::join_into(source, sources, target),
        EditOp::JoinIntoNew { sources, label } => relations::join_into_new(source, sources, label),
        EditOp::GroupNodes { nodes } => groups::group_nodes(source, nodes),
        EditOp::AddToGroup { group, nodes } => groups::add_to_group(source, group, nodes),
        EditOp::DefineGroup => groups::define_group(source),
        EditOp::RenameGroup { group, label } => groups::rename_group(source, group, label),
        EditOp::SetGroupColor { group, color } => groups::set_group_color(source, group, color),
        EditOp::SetGroupBoundary { group, boundary } => {
            groups::set_group_boundary(source, group, *boundary)
        }
        EditOp::SetGroupDirection { group, direction } => {
            groups::set_group_direction(source, group, *direction)
        }
        EditOp::SetDirection { direction } => frontmatter::set_direction(source, *direction),
        EditOp::Ungroup { group } => groups::ungroup(source, group),
    }
}

// ふつうの書き方では文書の形が変わる操作の、別の書き方。なければ断る
fn apply_otherwise(source: &str, op: &EditOp) -> EditSourceResult {
    match op {
        EditOp::RenameNode { node, label } => body::rename_heading_item(source, node, label),
        EditOp::MoveNode { node, parent } => body::move_as_item(source, node, parent),
        _ => refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED),
    }
}

// 移す先のリストに加えると名前の段落の読まれ方が変わる項目の、また別の書き方。なければ断る
fn apply_apart(source: &str, op: &EditOp) -> EditSourceResult {
    match op {
        EditOp::MoveNode { node, parent } => body::move_to_own_list(source, node, parent),
        _ => refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED),
    }
}

/// ノードの種類、名前の入力の初めの値、詳細の原文と、そのノードにできる操作。
/// id のノードがないか refText が違えば None (古い id で別のノードのことを返さない)
pub fn inspect_node(source: &str, node: &NodeTarget) -> Option<InspectNodeResult> {
    let (_, source) = split_bom(source);
    // 単独の \r のある文書は、書き換えと同じく改行をそろえた原文で読む (ノードは変わらない)
    match lines::aligned_line_endings(source) {
        Some((_, text)) => blocks::inspect(&text, node),
        None => blocks::inspect(source, node),
    }
}

// どの操作でも同じ断る理由の文
const STALE_NODE: &str = "図と原文が合っておらず、そのノードが原文に見つからないので書き換えません (描き直してからやり直してください)";
const STRUCTURE_CHANGED: &str =
    "書き換えると文書の形 (ノードの数、親子、種類) が変わって読まれるので、書き換えません";

fn reason(code: EditReasonCode, message: &str) -> EditReason {
    EditReason {
        code,
        message: message.to_string(),
        path: None,
        lost: None,
    }
}

fn refused(code: EditReasonCode, message: &str) -> EditSourceResult {
    EditSourceResult::Refused {
        reason: reason(code, message),
    }
}

fn unchanged(code: EditReasonCode, message: &str) -> EditSourceResult {
    EditSourceResult::Unchanged {
        reason: Some(reason(code, message)),
    }
}
