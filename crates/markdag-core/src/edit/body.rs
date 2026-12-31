// 原文なし。
// 本文を書き換える操作。名前の変更 (renameNode) は 1 行目の本文だけを差し替え、行頭、末尾の印、行末の \r を残す (どのノードも名前を空にはできない)。
// 行を持たないルートの名前は frontmatter の title なので、title を書き換える (なければ足し、frontmatter がなければ作る)。
// 子と兄弟の追加 (addChild、addSibling) は、並ぶノードの形で 1 行を親か自分のブロックの最後の空でない行のあとに足し、
// 兄弟を上に足す操作 (addSiblingBefore) は自分と同じ形 (番号付きは同じ番号) で自分の 1 行目の前に足し、行の読み方を保つ空行をはさむ。
// 削除 (deleteNodes) はノードのブロックを配下ごと消して重なった空行を詰める。
// 付け替え (moveNode) はブロックを切り出し、移す先の最後の子の形で書き直して足す。どれも書き換えたあとの原文を解析し直し、
// ねらいと違う形に読まれれば断る。子と兄弟の追加 (兄弟は上と下)、削除、付け替え (もとの親と移す先) では、兄弟が増えたか減った親の
// 直下の番号付きの項目の原文の番号を、書き換える前の始まりの番号から数え直す (振り直し。足すときと移す先は足したあとに、
// 消すときと切り出すときは外す前に当てる)。末尾に足すときも、原文の番号がずれたリストは全体を図の番号にそろえる。
// 本文を書き換えたあと、frontmatter の参照の追随 (名前の変更、削除) と守り (読み方が変わって
// 指せなくなった参照の書き直し) を当てる (書き方は参照の書き直しの側が決める)。
use std::collections::HashSet;
use std::sync::Arc;

use super::blocks::{FirstLine, ParsedSource, is_titled_root, start_line, title_label};
use super::collisions::Collisions;
use super::cutting::{Cut, cut_nodes, is_bare_marker, needs_blank_before_bare_marker};
use super::first_line::{
    Rewrite, above_block, definitions_end, interrupts_paragraph, label_of, opened_with, renamed,
    starts_apart, starts_with_block, with_heading_name,
};
use super::frontmatter::{markdag_notes, with_title, yaml_value};
use super::items::{ItemId, ItemPlace, Leaving};
use super::lines::{LinePlan, carriage_of, is_blank};
use super::names::{added_line, name_line, normalize_label};
use super::raised_html::ways_on_one_line;
use super::refs::{Follow, Guard, has_relations, rewrite_references};
use super::renumber::{Renumbering, aligned, renumber_lines, renumbered_lists};
use super::shape::{
    Indentation, LineShape, MovedLines, Side, Spacing, after_marks, blank_lines_around, inner_line,
    moved_lines, nested_in_blank, nested_shape, new_list_shape, next_shape, next_to_blank,
    same_number_list, sibling_shape,
};
use super::verify::{
    Correspondence, Expectation, Placed, PlacedNode, comparable_name, keeps_structure, map_line,
    target_of,
};
use super::{STALE_NODE, STRUCTURE_CHANGED, is_misread, refused, unchanged};
use crate::model::util::{JsValue, to_u32};
use crate::parse::{BlockTag, LeafKind, WrittenKind, written_body};
use crate::types::{
    EditReasonCode, EditRename, EditSelection, EditSourceResult, NodeKind, NodeTarget, OutlineNode,
};

/// 本文の書き換え (書き換えたあとの原文がねらいどおりに読まれることを確かめたもの)。frontmatter の参照の追随と守りを当てる前
pub(super) struct BodyEdit<'a> {
    /// 書き換える前の原文の行に対する、書き換えたあとの行の列
    pub(super) plan: LinePlan<'a>,
    /// 書き換えたあとの原文
    pub(super) text: String,
    /// 書き換える前のノードから書き換えたあとのノードへの対応
    pub(super) correspondence: Correspondence,
    /// 選ぶノード (書き換えたあとの原文の id)
    pub(super) selected: u32,
    /// 選ぶノードの名前の入力を開くか
    pub(super) rename: bool,
    /// 参照に求めること (名前の変更の追随、削除の追随、付け替えで消す線)
    pub(super) follow: Follow,
}

/// 本文の書き換えに、frontmatter の参照の追随と守りを当てた結果。断られた本文の書き換えはその結果のまま
pub(super) fn finish(
    before: &ParsedSource<'_>,
    edit: Result<BodyEdit<'_>, EditSourceResult>,
) -> EditSourceResult {
    let edit = match edit {
        Ok(edit) => edit,
        Err(result) => return result,
    };
    let after = ParsedSource::read(&edit.text);
    let guard = Guard {
        before,
        correspondence: &edit.correspondence,
        follow: &edit.follow,
    };
    let (splices, selected, notes) = match rewrite_references(&after, Some(guard), None) {
        Err(reason) => return EditSourceResult::Refused { reason },
        Ok(None) => (
            edit.plan.splices(),
            after.node(edit.selected).map(target_of),
            Vec::new(),
        ),
        Ok(Some(rewritten)) => {
            let last = ParsedSource::read(&rewritten.text);
            let selected = rewritten
                .correspondence
                .new_id(edit.selected)
                .and_then(|id| last.node(id))
                .map(target_of);
            (
                edit.plan.then(&rewritten.plan).splices(),
                selected,
                rewritten.notes,
            )
        }
    };
    let Some(selected) = selected else {
        return refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
    };
    EditSourceResult::Edited {
        splices,
        select: EditSelection::Nodes {
            nodes: vec![selected.clone()],
        },
        rename: edit.rename.then_some(EditRename::Node { node: selected }),
        notes,
        tag: None,
    }
}

// 名前の変更で原文を変えない理由の文 (初めの値のまま決めたときと、書き換えても行が同じとき)
const SAME_NAME: &str = "名前が今と同じです";
// 名前を空にする変更を断る理由の文 (GUI の通知にそのまま出るので、理由を書きすぎない)
const EMPTY_NAME: &str = "名前を空にできません";

pub(super) fn rename_node(source: &str, target: &NodeTarget, label: &str) -> EditSourceResult {
    let before = ParsedSource::read(source);
    if let Some(node) = before.find(target)
        && is_titled_root(&before, node)
    {
        return rename_title(source, &before, node, label);
    }
    finish(&before, rename_edit(&before, target, label))
}

/// 見出しから始まる項目の、見出しの印を残した名前の変更。すぐ下の行が、名前の続きに読まれない
pub(super) fn rename_heading_item(
    source: &str,
    target: &NodeTarget,
    label: &str,
) -> EditSourceResult {
    let before = ParsedSource::read(source);
    let edit = before
        .find(target)
        .and_then(|node| {
            let first = before.first_line(node)?;
            let rewrite = with_heading_name(&before, node, &first, &normalize_label(label))?;
            Some(renamed_with(&before, node, &rewrite, false))
        })
        .unwrap_or_else(|| Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED)));
    finish(&before, edit)
}

// 行を持たないルートの名前の変更: frontmatter の title を書き換える (なければ足し、frontmatter がなければ作る)。
// 名前の決め方はほかのノードと同じ (名前の入力の初めの値 (原文の title の文字) のまま決めたら変えない、空の名前は断る)。
// ルートを名前で指す参照は名前の変更と同じく追随する。
// frontmatter を作ったときは、そのことを知らせに足す
fn rename_title(
    source: &str,
    before: &ParsedSource<'_>,
    node: &OutlineNode,
    label: &str,
) -> EditSourceResult {
    let name = normalize_label(label);
    if name == title_label(before, node) {
        return unchanged(EditReasonCode::SameName, SAME_NAME);
    }
    if name.is_empty() {
        return refused(EditReasonCode::EmptyName, EMPTY_NAME);
    }
    let (plan, added) = match with_title(source, &before.lines, &yaml_value(&name)) {
        Ok(written) => written,
        Err(reason) => return EditSourceResult::Refused { reason },
    };
    let expectation = Expectation {
        renamed: Some(node.id),
        ..Expectation::default()
    };
    let (text, correspondence) = match verified(before, &plan, &expectation) {
        Ok(verified) => verified,
        Err(result) => return result,
    };
    // 書いた title が、決めた名前の文字列として読まれること (YAML の書き方の誤りを書き換えにしない)。図の名前は title を
    // 見出しや項目の 1 行目と同じ読み方 (空白を詰め、タグを外し、文字参照を戻す) で読んだものなので、決めた名前とは比べない
    let written = matches!(
        &ParsedSource::read(&text).parsed.frontmatter,
        JsValue::Object(map) if map.get("title") == Some(&JsValue::String(name.clone()))
    );
    let Some(selected) = correspondence.new_id(node.id).filter(|_| written) else {
        return refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
    };
    let edit = BodyEdit {
        plan,
        text,
        correspondence,
        selected,
        rename: false,
        follow: Follow {
            renamed: Some(node.id),
            ..Follow::default()
        },
    };
    match finish(before, Ok(edit)) {
        EditSourceResult::Edited {
            splices,
            select,
            rename,
            notes,
            tag,
        } => EditSourceResult::Edited {
            splices,
            select,
            rename,
            notes: [markdag_notes(&added, 0), notes].concat(),
            tag,
        },
        other => other,
    }
}

fn rename_edit<'a>(
    before: &'a ParsedSource<'a>,
    target: &NodeTarget,
    label: &str,
) -> Result<BodyEdit<'a>, EditSourceResult> {
    let Some(node) = before.find(target) else {
        return Err(refused(EditReasonCode::StaleNode, STALE_NODE));
    };
    let kind = before.kind_of(node);
    if kind == NodeKind::Block {
        return Err(refused(
            EditReasonCode::BlockNode,
            "表、コード、画像のノードは名前を持たないので、名前を変えられません",
        ));
    }
    let Some(first) = before.first_line(node) else {
        return Err(refused(
            EditReasonCode::NoSourceLine,
            "このノードは原文に名前の行を持たないので、名前を変えられません",
        ));
    };
    let name = normalize_label(label);
    // 名前の入力の初めの値のまま決めたときは、逃がしを当て直さず、どの文書でも原文を変えない
    if name == normalize_label(&label_of(before, node)) {
        return Err(unchanged(EditReasonCode::SameName, SAME_NAME));
    }
    // どのノードも名前を空にできない (今の名前が空のノードを空のまま決めたときは、上で原文を変えない)
    if name.is_empty() {
        return Err(refused(EditReasonCode::EmptyName, EMPTY_NAME));
    }
    let mut result = Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED));
    for (rewrite, keeps_block) in ways_to_name(before, node, &first, &name) {
        result = renamed_with(before, node, &rewrite, keeps_block);
        let is_misread = matches!(
            &result,
            Err(EditSourceResult::Refused { reason }) if reason.code == EditReasonCode::StructureChanged
        );
        if !is_misread {
            break;
        }
    }
    result
}

// 名前を name にする書き換えを、試す順に並べたもの。真なら、印の行から始まるブロックを名前の下に残す
fn ways_to_name(
    before: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
    name: &str,
) -> Vec<(Rewrite, bool)> {
    let above = [false, true]
        .into_iter()
        .filter_map(|blank| above_block(before, node, name, blank))
        .map(|rewrite| (rewrite, true));
    if !starts_with_block(before, node) {
        let Some(tight) = with_name(before, node, first, name) else {
            return Vec::new();
        };
        // 印だけの行のすぐ下から始まる中身は、名前の続きに読まれるなら、空行で分ける
        let head = before.head_of(node);
        let is_bare = first.body.is_empty() && !head.holds_item && head.name_line.is_none();
        let apart = (is_bare && tight.lines.len() == 1).then(|| {
            let mut apart = tight.clone();
            apart.lines.push(first.carriage.to_string());
            apart
        });
        // 印の行の参照の定義から続く下線の見出しは、名前でないなら、間に書いた名前の下に残る
        let mut leaves = before.leaves.iter();
        let keeps_heading = leaves
            .any(|leaf| leaf.lines.start == first.index && leaf.kind == LeafKind::Heading)
            && definitions_end(before, node, first).is_some()
            && comparable_name(before, node).is_empty();
        let ways = std::iter::once(tight).chain(apart);
        let ways = ways.map(|rewrite| (rewrite, keeps_heading));
        // 1 行目を替えると下の行の読まれ方が変わる引用は、全部を名前の下に残す
        let is_quote = head.name_line.is_none() && first.body.starts_with('>');
        return ways.chain(above.filter(|_| is_quote)).collect();
    }
    let opening = opened_with(before, node, first, name).map(|rewrite| (rewrite, false));
    opening.into_iter().chain(above).collect()
}

fn renamed_with<'a>(
    before: &'a ParsedSource<'a>,
    node: &OutlineNode,
    rewrite: &Rewrite,
    keeps_block: bool,
) -> Result<BodyEdit<'a>, EditSourceResult> {
    let mut plan = LinePlan::new(&before.lines);
    rewrite.apply(&mut plan);
    if plan.splices().is_empty() {
        return Err(unchanged(EditReasonCode::SameName, SAME_NAME));
    }
    let expectation = Expectation {
        renamed: Some(node.id),
        keeps_block,
        starts: if before.head_of(node).holds_item {
            starts_apart(before, node, rewrite, &plan)
        } else {
            Vec::new()
        },
        ..Expectation::default()
    };
    let (text, correspondence) = verified(before, &plan, &expectation)?;
    let Some(selected) = correspondence.new_id(node.id) else {
        return Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED));
    };
    Ok(BodyEdit {
        plan,
        text,
        correspondence,
        selected,
        rename: false,
        follow: Follow {
            renamed: Some(node.id),
            ..Follow::default()
        },
    })
}

/// ノードの名前 (空でない) を name にした書き換え。first はノードの 1 行目
pub(super) fn with_name(
    before: &ParsedSource<'_>,
    node: &OutlineNode,
    first: &FirstLine<'_>,
    name: &str,
) -> Option<Rewrite> {
    let heading = before.kind_of(node) == NodeKind::Heading;
    let head = before.head_of(node);
    let on_marker_line = !head.holds_item
        && head.name_line.is_none_or(|line| line == first.index)
        && definitions_end(before, node, first).is_none();
    if on_marker_line {
        let mut rewrite = Rewrite::line(first, name_line(first, name, heading));
        // 段落でなかった行が段落になるので、割り込めない子か、参照の定義がすぐ下にあれば、名前の続きに読まれないよう空行をはさむ
        let next = first.index + 1;
        let below = before.lines.get(next as usize).map(|line| line.trim());
        let joins = below.is_some_and(|below| {
            (before.has_items(next..next + 1) && !interrupts_paragraph(below))
                || (below.starts_with('[') && before.definitions_end_at(next).is_some())
        });
        if head.name_line.is_none()
            && node.lines.as_ref().is_some_and(|lines| lines.end > next)
            && joins
        {
            rewrite.lines.push(first.carriage.to_string());
        }
        Some(rewrite)
    } else {
        renamed(before, node, first, name)
    }
}

// 書き換えたあとの原文と、確かめを通った対応。ねらいと違う形に読まれれば structure-changed
fn verified(
    before: &ParsedSource<'_>,
    plan: &LinePlan<'_>,
    expectation: &Expectation,
) -> Result<(String, Correspondence), EditSourceResult> {
    let text = plan.text();
    let correspondence = {
        let after = ParsedSource::read(&text);
        keeps_structure(before, &after, &plan.splices(), expectation)
    };
    match correspondence {
        Some(correspondence) => Ok((text, correspondence)),
        None => Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED)),
    }
}

/// 子は親のブロックのあとに、最後の子の形 (子がいなければ子のないときの形) で足す
pub(super) fn add_child(source: &str, target: &NodeTarget, label: &str) -> EditSourceResult {
    let before = ParsedSource::read(source);
    let Some(node) = before.find(target) else {
        return refused(EditReasonCode::StaleNode, STALE_NODE);
    };
    finish(&before, child_edit(source, &before, node, label))
}

/// source (before はその解析) の node の子を足す本文の書き換え。番号付きのリストなら、足したあとの兄弟の番号を振り直す
/// (原文の番号がずれたリストは、前の項目も図の番号に書き直す)。参照の追随と守りは当てない (呼び出し側が当てる)
fn child_edit<'a>(
    source: &str,
    before: &'a ParsedSource<'a>,
    node: &OutlineNode,
    label: &str,
) -> Result<BodyEdit<'a>, EditSourceResult> {
    let placement = child_placement(before, node, &Indentation::of(before))?;
    let list = placement.list;
    let edit = insert(source, before, placement, label)?;
    let lists = renumbered_after(before, list, &edit);
    Ok(renumbered(edit, &lists))
}

/// 兄弟は自分のブロックのあとに自分と同じ形で足す。親のない (ルートの) 兄弟は子として足す
pub(super) fn add_sibling(source: &str, target: &NodeTarget, label: &str) -> EditSourceResult {
    let before = ParsedSource::read(source);
    let Some(node) = before.find(target) else {
        return refused(EditReasonCode::StaleNode, STALE_NODE);
    };
    finish(
        &before,
        sibling_edit(source, &before, node, label, Side::After),
    )
}

/// 兄弟を自分の 1 行目の前に自分と同じ形 (番号付きは同じ番号) で足す。親のない (ルートの) 兄弟は、下に足すときと同じく子として足す
pub(super) fn add_sibling_before(
    source: &str,
    target: &NodeTarget,
    label: &str,
) -> EditSourceResult {
    let before = ParsedSource::read(source);
    let Some(node) = before.find(target) else {
        return refused(EditReasonCode::StaleNode, STALE_NODE);
    };
    finish(
        &before,
        sibling_edit(source, &before, node, label, Side::Before),
    )
}

/// source (before はその解析) の node の兄弟を side に足す本文の書き換え。番号付きのリストなら、足したあとの兄弟の番号を振り直す。
/// 参照の追随と守りは当てない (呼び出し側が当てる)
pub(super) fn sibling_edit<'a>(
    source: &str,
    before: &'a ParsedSource<'a>,
    node: &OutlineNode,
    label: &str,
    side: Side,
) -> Result<BodyEdit<'a>, EditSourceResult> {
    let placement = sibling_placement(before, node, side)?;
    let list = placement.list;
    let edit = insert(source, before, placement, label)?;
    let lists = renumbered_after(before, list, &edit);
    Ok(renumbered(edit, &lists))
}

// 項目を足したリスト list (read の番号) の、足したあとの振り直し。リストの書き方と始まりの番号は足す前の read で見る
// (全部同じ番号のリストは振り直さない)。足した項目が、別のリストの始まりに読まれたときは振り直さない
fn renumbered_after(
    read: &ParsedSource<'_>,
    list: Option<u32>,
    edit: &BodyEdit<'_>,
) -> Vec<Renumbering> {
    let Some(list) = list.filter(|list| !same_number_list(read, *list)) else {
        return Vec::new();
    };
    let items = read.list_items(list);
    let after = ParsedSource::read(&edit.text);
    let written = edit
        .correspondence
        .placed
        .and_then(|id| after.item(ItemId::Node(id)));
    match (items.first().and_then(|first| first.number), written) {
        (Some(start), Some(written)) if after.list_items(written.list).len() > items.len() => {
            vec![Renumbering {
                item: after.place_of(&written),
                start,
            }]
        }
        _ => Vec::new(),
    }
}

// 兄弟の形と位置: 自分と同じ形で、After は自分のブロックのあと、Before は自分の 1 行目の前。親のない (ルートの) 兄弟は子の形と位置
fn sibling_placement(
    before: &ParsedSource<'_>,
    node: &OutlineNode,
    side: Side,
) -> Result<Placement, EditSourceResult> {
    if node.parent.is_none() {
        return child_placement(before, node, &Indentation::of(before));
    }
    match before.kind_of(node) {
        NodeKind::Block => {
            return Err(refused(
                EditReasonCode::BlockNode,
                "表、コード、画像のノードは行の形を持たないので、兄弟を足せません",
            ));
        }
        NodeKind::Heading | NodeKind::Item | NodeKind::Root => {}
    }
    let at = match side {
        Side::After => Some(before.block_end(node)),
        Side::Before => start_line(node),
    };
    let (Some(shape), Some(at)) = (sibling_shape(before, node, side), at) else {
        return Err(refused(
            EditReasonCode::NoSourceLine,
            "このノードは原文に自分の行を持たないので、兄弟を足せません",
        ));
    };
    let shares_line = before
        .first_line(node)
        .is_some_and(|first| !first.outer.is_empty());
    Ok(Placement {
        spacing: shape.spacing(),
        shape,
        at,
        parent: node.parent.unwrap_or(node.id),
        list: before.list_of(node),
        // 外側の印のある行の前に足すと、足した行が外側の印を受け取る
        taken_from: (side == Side::Before && shares_line).then_some(node.id),
    })
}

// 書く行の置き方
struct Placement {
    shape: LineShape,
    spacing: Spacing,
    // 書く位置 (書き換える前の行の添字)
    at: u32,
    // 書いたノードの親 (書き換える前の id)
    parent: u32,
    // 書いた項目が加わるリスト (書き換える前の番号)。新しいリストを始めるなら None
    list: Option<u32>,
    // 書く行が、すぐ次の行になるこのノードの行から、外側の印を受け取る
    taken_from: Option<u32>,
}

// 子の形と位置。足す操作と付け替えが使う
// - 最後の子が見出しか項目なら、その子にそろえて、その子のブロックのすぐあと (親がそのあとに自分の段落を持っていても、同じリストを延ばす)。
//   図に出ていない空の子がただ 1 つあるときも同じ
// - 最後の子が表、コード、画像なら、ほかの子の最後の項目と同じ種類の印で、親のブロックのあとに新しいリストを始める。項目がなければ子のないときの形
// - 子がいなければ、見出しは 1 段下の見出し (6 段ならリスト)、項目は入れ子の項目、行を持たないルートは本文の末尾の項目
fn child_placement(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    indentation: &Indentation,
) -> Result<Placement, EditSourceResult> {
    let changed = || refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
    if read.kind_of(node) == NodeKind::Block {
        return Err(refused(
            EditReasonCode::BlockNode,
            "表、コード、画像のノードは子を持てないので、子を足せません",
        ));
    }
    let placed = |shape: LineShape, at: u32, list: Option<u32>| Placement {
        spacing: shape.spacing(),
        shape,
        at,
        parent: node.id,
        list,
        taken_from: None,
    };
    if let Some(index) = read.blank_child(node) {
        return blank_sibling(read, index)
            .map(|(shape, at, list)| placed(shape, at, list))
            .ok_or_else(changed);
    }
    let last = read.last_child(node);
    if let Some(last) = last.filter(|last| read.kind_of(last) != NodeKind::Block) {
        let shape = next_shape(read, last).ok_or_else(changed)?;
        return Ok(placed(shape, read.block_end(last), read.list_of(last)));
    }
    let after_block = last.and_then(|_| list_after_block(read, node));
    let shape = match (after_block, read.tag_of(node)) {
        (Some(shape), _) => shape,
        (None, Some(BlockTag::Heading(level))) => heading_or_item(level + 1),
        (None, Some(BlockTag::Li)) => nested_shape(read, node, indentation).ok_or_else(changed)?,
        (None, _) => LineShape::bullet(),
    };
    let spacing = if last.is_some() && !shape.is_heading() {
        Spacing::NewList(shape.content_column())
    } else {
        shape.spacing()
    };
    Ok(Placement {
        spacing,
        ..placed(shape, read.block_end(node), None)
    })
}

// level の段の見出し。6 段を超えるなら項目
fn heading_or_item(level: u8) -> LineShape {
    if level <= 6 {
        LineShape::Heading { level, task: false }
    } else {
        LineShape::bullet()
    }
}

// 表、コード、画像のあとに始める、node の子の最後の項目と同じ種類の印のリスト。項目の子がなければ None
fn list_after_block(read: &ParsedSource<'_>, node: &OutlineNode) -> Option<LineShape> {
    let item = read
        .children(node)
        .filter(|child| read.kind_of(child) == NodeKind::Item)
        .last()?;
    new_list_shape(read, item)
}

// 図に出ていない空の子 (包みの並びの添字) の次に並べる形と位置と、加わるリスト
fn blank_sibling(read: &ParsedSource<'_>, index: u32) -> Option<(LineShape, u32, Option<u32>)> {
    let end = read.wrapper_end(index)?;
    let wrapper = read.wrappers.get(index as usize)?;
    match wrapper.level {
        Some(level) => Some((heading_or_item(level), end, None)),
        None => {
            let item = read.item(ItemId::Wrapper(index))?;
            Some((next_to_blank(read, &item)?, end, wrapper.list))
        }
    }
}

// 足す行 (と前後にはさむ空行) を差し込み、書き換えたあとの原文がねらいどおりに読まれれば、足したノードを選んで名前の入力を開く
fn insert<'a>(
    source: &str,
    before: &'a ParsedSource<'a>,
    placement: Placement,
    label: &str,
) -> Result<BodyEdit<'a>, EditSourceResult> {
    let Placement {
        shape,
        spacing,
        at,
        parent,
        list,
        taken_from,
    } = placement;
    let carriage = carriage_of(source);
    let text = added_line(&shape.lead(), &normalize_label(label), shape.is_heading());
    let mut plan = LinePlan::new(&before.lines);
    let line = insert_lines(
        &mut plan,
        at as usize,
        vec![format!("{text}{carriage}")],
        &spacing,
        starts_list(before, list, at),
        carriage,
    );
    let mut starts = Vec::new();
    if let Some(node) = taken_from.and_then(|id| before.node(id))
        && let Some(text) = inner_line(before, node)
    {
        plan.rewrite(line as usize + 1, text);
        let inner = before.item(ItemId::Node(node.id));
        starts = before
            .items_on_line(at)
            .iter()
            .filter(|item| {
                inner
                    .as_ref()
                    .is_some_and(|inner| item.marker.start < inner.marker.start)
            })
            .filter_map(|item| match item.id {
                ItemId::Node(id) => Some((id, line)),
                ItemId::Wrapper(_) => None,
            })
            .collect();
    }
    let expectation = Expectation {
        placed: Some(Placed {
            line,
            count: 1,
            start: shape.marker_start(),
            parent,
            node: PlacedNode::Added { task: shape.task() },
        }),
        starts,
        ..Expectation::default()
    };
    let (text, correspondence) = verified(before, &plan, &expectation)?;
    let Some(selected) = correspondence.placed else {
        return Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED));
    };
    Ok(BodyEdit {
        plan,
        text,
        correspondence,
        selected,
        rename: true,
        follow: Follow::default(),
    })
}

// at の行の前に書く項目が、リストの最初の項目になるか (list は加わるリスト。なければ新しいリスト)
fn starts_list(read: &ParsedSource<'_>, list: Option<u32>, at: u32) -> bool {
    list.is_none_or(|list| {
        read.list_items(list)
            .first()
            .is_none_or(|first| first.marker.line >= at)
    })
}

// 書く行 (行末の \r を含む) を行の列の at の位置に差し込み、前後に空行をはさむ。改行で終わらない文書の末尾では、
// 書く最後の行の \r を外し、CRLF の文書なら前の最後の行に \r を足す (改行で終わらない形を保ち、単独の \r を作らない)。
// 新しいリストの最初の項目 (starts_list) を印だけの行で書くときも、前の段落が下線の見出しに読まれないよう前に空行をはさむ。
// 戻り値は書いた最初の行 (はさんだ空行のあと) の位置
fn insert_lines(
    plan: &mut LinePlan<'_>,
    at: usize,
    mut written: Vec<String>,
    spacing: &Spacing,
    starts_list: bool,
    carriage: &str,
) -> u32 {
    let previous = at.checked_sub(1).and_then(|previous| plan.line(previous));
    let (blank_before, blank_after) = blank_lines_around(spacing, previous, plan.line(at));
    let blank_before = blank_before
        || (starts_list
            && written.first().is_some_and(|line| is_bare_marker(line))
            && needs_blank_before_bare_marker(previous));
    let previous = previous.map(str::to_string);
    if blank_before {
        written.insert(0, carriage.to_string());
    }
    if blank_after {
        written.push(carriage.to_string());
    }
    if at == plan.len()
        && let Some(previous) = previous
    {
        if let Some(last) = written.last_mut()
            && last.ends_with('\r')
        {
            last.pop();
        }
        if !carriage.is_empty() {
            plan.rewrite(at - 1, format!("{previous}{carriage}"));
        }
    }
    plan.insert(at, written);
    let is_continued = !blank_before && continues_html(plan, at);
    if is_continued {
        plan.insert(at, vec![carriage.to_string()]);
    }
    to_u32(at + usize::from(blank_before || is_continued))
}

// at の行が、上の行から続く HTML のブロックの中に読まれるか
fn continues_html(plan: &LinePlan<'_>, at: usize) -> bool {
    let above = (0..at).rev().map_while(|above| plan.line(above));
    let mut above = above.take_while(|line| !is_blank(line));
    above.any(|line| after_marks(line).starts_with('<'))
        && written_body(&plan.text()).blocks.iter().any(|block| {
            block.kind == WrittenKind::Html
                && block.lines.start < to_u32(at)
                && to_u32(at) < block.lines.end
        })
}

// 足したあとの本文の書き換え edit に、lists の番号の振り直しを重ねたもの。振り直した原文が、
// 振り直す前と違う形に読まれるか、番号が図とそろわないとき (入れ子の字下げの珍しい形など) は、振り直さずに edit のまま返す。
// 振り直さなかったことは知らせない (足すときも外すときも同じ。まれな形のために知らせを増やさない)
fn renumbered<'a>(edit: BodyEdit<'a>, lists: &[Renumbering]) -> BodyEdit<'a> {
    let Some((plan, text, ids)) = renumber_stages(&edit, lists) else {
        return edit;
    };
    BodyEdit {
        plan,
        text,
        correspondence: edit.correspondence.then(&ids),
        selected: ids.selectable(edit.selected).unwrap_or(edit.selected),
        rename: edit.rename,
        follow: edit.follow,
    }
}

// edit の原文に振り直しを当てた結果: 書き換える前の原文に当てる行の列、振り直したあとの原文、振り直す前から後への対応。
// 書き直すものがないか、確かめが通らなければ None
fn renumber_stages<'a>(
    edit: &BodyEdit<'a>,
    lists: &[Renumbering],
) -> Option<(LinePlan<'a>, String, Correspondence)> {
    let start = ParsedSource::read(&edit.text);
    let (stages, text) = renumber_lines(&start, lists, None)?;
    let after = ParsedSource::read(&text);
    let ids = keeps_structure(&start, &after, &stages.splices(), &Expectation::default())?;
    let renumbered = lists
        .iter()
        .filter_map(|list| after.item_at(list.item))
        .map(|item| item.list);
    aligned(&after, renumbered).then(|| (edit.plan.then(&stages), text, ids))
}

// before から removed のノードを外した (carries なら、外したブロックは step が別の所に書く) 原文で step (外したあとに続ける書き換えと、その確かめ) を行った結果。残るリストの番号は、
// 外す項目を数えずに、外す前の原文で先に振り直しておく。振り直して外した原文で step が通らないか、番号が図とそろわないときは、
// 振り直さずに外す (足すときの振り直しと同じく知らせない)
fn after_cut<'a>(
    before: &'a ParsedSource<'a>,
    removed: &[u32],
    carries: bool,
    carriage: &str,
    step: impl Fn(&CutSource<'a>) -> Result<BodyEdit<'a>, EditSourceResult>,
) -> Result<BodyEdit<'a>, EditSourceResult> {
    let leaving = Leaving::of(before, removed);
    let shortened: HashSet<u32> = removed
        .iter()
        .map(|id| ItemId::Node(*id))
        .chain(leaving.wrappers(before).map(ItemId::Wrapper))
        .filter_map(|id| before.item(id))
        .map(|item| item.list)
        .collect();
    let lists = renumbered_lists(before, shortened.iter().copied());
    if let Some((renumbering, text)) = renumber_lines(before, &lists, Some(&leaving)) {
        let renumbered = ParsedSource::read(&text);
        // 残る項目のノードと、入っていたリスト
        let remaining = before.parsed.nodes.iter().filter(|node| {
            !leaving.has(ItemId::Node(node.id))
                && before
                    .list_of(node)
                    .is_some_and(|list| shortened.contains(&list))
        });
        if renumbered.parsed.nodes.len() == before.parsed.nodes.len()
            && let Some(cut) = cut_nodes(&renumbered, removed, carries, carriage)
            && let Ok(edit) = step(&CutSource::new(&renumbering, cut))
        {
            let after = ParsedSource::read(&edit.text);
            let lists: HashSet<u32> = remaining
                .filter_map(|node| edit.correspondence.new_id(node.id))
                .filter_map(|id| after.list_of(after.node(id)?))
                .collect();
            if aligned(&after, lists) {
                return Ok(edit);
            }
        }
    }
    let Some(cut) = cut_nodes(before, removed, carries, carriage) else {
        return Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED));
    };
    step(&CutSource::new(&LinePlan::new(&before.lines), cut))
}

// ノードを外したあとの原文
struct CutSource<'a> {
    plan: LinePlan<'a>,
    text: String,
    // 1 行目の行が変わった、残るノードと、外したあとの行
    starts: Vec<(u32, u32)>,
    // 行の中の印の順がずれた、残るノードと、前に並ぶ印が増えた数
    shifts: Vec<(u32, isize)>,
    named: Vec<u32>,
}

impl<'a> CutSource<'a> {
    // cut は、before を当てたあとの原文の行に対するもの
    fn new(before: &LinePlan<'a>, cut: Cut<'_>) -> Self {
        CutSource {
            plan: before.then(&cut.plan),
            text: cut.plan.text(),
            starts: cut.starts,
            shifts: cut.shifts,
            named: cut.named,
        }
    }

    // 書き換える前のノードの 1 行目が、外したあとの何行目か
    fn start_of(&self, node: &OutlineNode) -> Option<u32> {
        self.starts
            .iter()
            .find(|(id, _)| *id == node.id)
            .map(|(_, line)| *line)
            .or_else(|| map_line(&self.plan.splices(), start_line(node)?))
    }

    // 書き換える前の項目のノードが、外したあとの行の何番目の印か
    fn order_of(&self, before: &ParsedSource<'_>, node: &OutlineNode) -> Option<usize> {
        let shift = self.shifts.iter().find(|(id, _)| *id == node.id);
        before
            .order_of(node)?
            .checked_add_signed(shift.map_or(0, |(_, count)| *count))
    }
}

/// ノードをブロックごと (配下ごと) 消す。配下に含まれるノードと重ねて渡したノードは除いて 1 回ずつ消し、
/// 消した所の前後で重なった空行を詰める。選ぶのは文書の順で最初に消したノードの親。ルートを含めば全体を断る
pub(super) fn delete_nodes(source: &str, targets: &[NodeTarget]) -> EditSourceResult {
    let before = ParsedSource::read(source);
    let mut nodes: Vec<&OutlineNode> = Vec::with_capacity(targets.len());
    for target in targets {
        let Some(node) = before.find(target) else {
            return refused(EditReasonCode::StaleNode, STALE_NODE);
        };
        nodes.push(node);
    }
    if nodes.is_empty() {
        return unchanged(
            EditReasonCode::NothingToChange,
            "消すノードが選ばれていません",
        );
    }
    if nodes.iter().any(|node| node.parent.is_none()) {
        return refused(
            EditReasonCode::Root,
            "ルートは消せないので、ルートを含む削除はしません",
        );
    }
    nodes.sort_by_key(|node| node.id);
    nodes.dedup_by_key(|node| node.id);
    // 選んだノードと、その配下 (先行順なので、親の印が先に決まる)。relations の項のうち、これを指す項を外す
    let selected_ids: HashSet<u32> = nodes.iter().map(|node| node.id).collect();
    let mut gone: HashSet<u32> = HashSet::with_capacity(nodes.len());
    for node in &before.parsed.nodes {
        let under = node.parent.is_some_and(|parent| gone.contains(&parent));
        if under || selected_ids.contains(&node.id) {
            gone.insert(node.id);
        }
    }
    // 配下に含まれるノードは、上のノードのブロックと一緒に消える
    let removed: Vec<&OutlineNode> = nodes
        .iter()
        .filter(|node| node.parent.is_none_or(|parent| !gone.contains(&parent)))
        .copied()
        .collect();
    if removed.iter().any(|node| node.lines.is_none()) {
        return refused(
            EditReasonCode::NoSourceLine,
            "このノードは原文に行を持たないので、消せません",
        );
    }
    let removed: Vec<u32> = removed.iter().map(|node| node.id).collect();
    // 選ぶのは、文書の順で最初に消したノードの親
    let parent = removed
        .first()
        .and_then(|first| before.node(*first)?.parent);
    let edit = after_cut(&before, &removed, false, carriage_of(source), |cut| {
        let expectation = Expectation {
            removed: removed.clone(),
            starts: cut.starts.clone(),
            named: cut.named.clone(),
            ..Expectation::default()
        };
        let (text, correspondence) = verified(&before, &cut.plan, &expectation)?;
        let selected = parent.and_then(|parent| correspondence.selectable(parent));
        let Some(selected) = selected else {
            return Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED));
        };
        Ok(BodyEdit {
            plan: cut
                .plan
                .then(&LinePlan::new(&text.split('\n').collect::<Vec<&str>>())),
            text,
            correspondence,
            selected,
            rename: false,
            follow: Follow {
                removed: gone.clone(),
                ..Follow::default()
            },
        })
    });
    finish(&before, edit)
}

/// ノードを配下ごと、移す先の最後の子に付け替える (表、コード、画像と、見出しに書けない中身を持つ項目は、小見出しのある見出しでは
/// 最初の小見出しの前)。ブロックを切り出し (削除と同じく空行を詰める)、切り出したあとの原文で
/// 移す先の子の形と位置を決めて、自分の形 (見出しの段か項目) で書き直して足す。選ぶのは動かしたノード
pub(super) fn move_node(
    source: &str,
    target: &NodeTarget,
    parent: &NodeTarget,
) -> EditSourceResult {
    moved(source, target, parent, Form::Usual)
}

/// 見出しで書けるノードを、移す先の見出しの下に、項目で書いて動かす。見出しの 1 行目に書いた HTML は字に読まれるので、名前の HTML を
/// 残せるのは、名前を 2 行目から書ける項目だけ
pub(super) fn move_as_item(
    source: &str,
    target: &NodeTarget,
    parent: &NodeTarget,
) -> EditSourceResult {
    moved(source, target, parent, Form::Item)
}

/// ノードを、移す先の子のリストに加えず、印の違う 1 つだけのリストで書いて動かす。空行のあるリストに加わると、項目の中の段落の
/// 読まれ方が変わる
pub(super) fn move_to_own_list(
    source: &str,
    target: &NodeTarget,
    parent: &NodeTarget,
) -> EditSourceResult {
    moved(source, target, parent, Form::OwnList)
}

fn moved(source: &str, target: &NodeTarget, parent: &NodeTarget, form: Form) -> EditSourceResult {
    let before = ParsedSource::read(source);
    let (Some(node), Some(parent)) = (before.find(target), before.find(parent)) else {
        return refused(EditReasonCode::StaleNode, STALE_NODE);
    };
    if node.parent.is_none() {
        return refused(EditReasonCode::Root, "ルートは動かせません");
    }
    let kind = before.kind_of(node);
    if before.is_within(parent, node.id) {
        return refused(
            EditReasonCode::MoveIntoSelf,
            "自分か自分の配下の下へは動かせません",
        );
    }
    if node.parent == Some(parent.id) {
        return unchanged(EditReasonCode::AlreadyChild, "すでにその親の子です");
    }
    let destination_kind = before.kind_of(parent);
    if destination_kind == NodeKind::Block {
        return refused(
            EditReasonCode::BlockNode,
            "表、コード、画像のノードは子を持てないので、その下へは動かせません",
        );
    }
    if kind == NodeKind::Block && destination_kind != NodeKind::Heading {
        return refused(
            EditReasonCode::BlockNode,
            "表、コード、画像のノードは見出しの下へだけ動かせます",
        );
    }
    if node.lines.is_none() {
        return refused(
            EditReasonCode::NoSourceLine,
            "このノードは原文に行を持たないので、動かせません",
        );
    }
    // 消す線は、書く形を替えて試しても同じ
    let collisions =
        has_relations(&before).then(|| Arc::new(Collisions::of(source, &before, node, parent)));
    // 切り出す: 削除と同じ規則で行を外す。もとのリストが番号付きなら、残った兄弟の番号を振り直す (全部同じ番号のリストは
    // 振り直さない。移す先の振り直しは足したあと)
    let run = |name: Option<&str>| {
        let written = Written { form, name };
        let edit = after_cut(&before, &[node.id], true, carriage_of(source), |cut| {
            placed_after_cut(source, &before, node, parent, cut, written)
        });
        let edit = edit.map(|edit| BodyEdit {
            follow: Follow {
                collisions: collisions.clone(),
                ..edit.follow
            },
            ..edit
        });
        finish(&before, edit)
    };
    let result = run(None);
    if form != Form::Usual || !is_misread(&result) {
        return result;
    }
    let names = names_without_html(&before, node);
    let mut others = names.iter().map(|name| run(Some(name.as_str())));
    others.find(|result| !is_misread(result)).unwrap_or(result)
}

// 名前が印の次の行から始まる項目の、見出しの 1 行目に書ける名前 (試す順)。markdag キーのある文書では、1 行目の HTML は字に読まれる
fn names_without_html(read: &ParsedSource<'_>, node: &OutlineNode) -> Vec<String> {
    let is_below = read.kind_of(node) == NodeKind::Item
        && read.parsed.extracted
        && read
            .first_line(node)
            .is_some_and(|first| first.body.is_empty());
    let written = read.written_name(node).filter(|_| is_below);
    written.map_or_else(Vec::new, |written| ways_on_one_line(written.body))
}

// 動かすノードを書く形
#[derive(Clone, Copy, PartialEq, Eq)]
enum Form {
    // 移す先の子と同じ形
    Usual,
    // 見出しで書ける移す先でも、項目
    Item,
    // 移す先の子のリストとは印の違う、別のリストの項目
    OwnList,
}

// 動かすノードの書き方
#[derive(Clone, Copy)]
struct Written<'n> {
    form: Form,
    // 見出しで書く項目の、印の次の行の名前に替えて書く名前
    name: Option<&'n str>,
}

// 切り出したあとの原文での、移す先
#[derive(Clone, Copy)]
enum Destination<'p> {
    Node(&'p OutlineNode),
    // 空の項目か見出しで、ただ 1 つの兄弟を切り出したので図に出なくなったもの (包みの並びの添字)
    Blank(u32),
}

// 動かすノードを書く形と位置。表、コード、画像は行の形を持たない
struct MovePlacement {
    shape: Option<LineShape>,
    spacing: Spacing,
    at: u32,
    // 加わるリスト (切り出したあとの番号)
    list: Option<u32>,
}

impl MovePlacement {
    fn of(shape: LineShape, at: u32, list: Option<u32>) -> Self {
        MovePlacement {
            spacing: shape.spacing(),
            shape: Some(shape),
            at,
            list,
        }
    }
}

impl From<Placement> for MovePlacement {
    fn from(placement: Placement) -> Self {
        MovePlacement {
            shape: Some(placement.shape),
            spacing: placement.spacing,
            at: placement.at,
            list: placement.list,
        }
    }
}

// 移す先の行を、切り出したあとの原文で引き直したもの。原文の行と、その行の何番目の印かで追う (id は切り出しでずれ、
// 空の項目は図から消えることがあるため)
fn destination_after_cut<'p>(
    before: &ParsedSource<'_>,
    parent: &OutlineNode,
    cut: &CutSource<'_>,
    remaining: &'p ParsedSource<'_>,
) -> Option<Destination<'p>> {
    if parent.lines.is_none() {
        let root = remaining.node(1).filter(|root| root.lines.is_none());
        return root.map(Destination::Node);
    }
    let line = cut.start_of(parent)?;
    let order = cut.order_of(before, parent);
    if let Some(node) = remaining.node_at(line, order) {
        return Some(Destination::Node(node));
    }
    let index = match order {
        Some(order) => match remaining.item_at(ItemPlace { line, order })?.id {
            ItemId::Wrapper(index) => index,
            ItemId::Node(_) => return None,
        },
        None => match remaining.headings_from(line).next()?.id {
            ItemId::Wrapper(index) => index,
            ItemId::Node(_) => return None,
        },
    };
    let wrapper = remaining.wrappers.get(index as usize)?;
    let starts_here = wrapper.lines.as_ref().map(|lines| lines.start) == Some(line);
    (wrapper.blank && starts_here).then_some(Destination::Blank(index))
}

// 移す先 (切り出したあとの原文 remaining のもの) の子としての、node を書く形と位置
fn move_placement(
    before: &ParsedSource<'_>,
    node: &OutlineNode,
    remaining: &ParsedSource<'_>,
    destination: Destination<'_>,
    indentation: &Indentation,
) -> Result<MovePlacement, EditSourceResult> {
    let changed = || refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
    let kind = before.kind_of(node);
    if kind == NodeKind::Block {
        let at = match destination {
            Destination::Node(parent) => before_subheadings(remaining, parent),
            Destination::Blank(index) => remaining.wrapper_end(index).ok_or_else(changed)?,
        };
        return Ok(MovePlacement {
            shape: None,
            spacing: Spacing::Apart,
            at,
            list: None,
        });
    }
    let placement = match destination {
        Destination::Node(parent) => {
            // 表などを子に持つ見出しと、印か折りたたみの印だけの見出しは、項目に書き直すと図での形が変わるので、書ける限り見出しのまま
            if kind == NodeKind::Heading
                && keeps_heading(before, node)
                && let Some(shape) = last_heading_shape(remaining, parent)
            {
                return Ok(MovePlacement::of(shape, remaining.block_end(parent), None));
            }
            MovePlacement::from(child_placement(remaining, parent, indentation)?)
        }
        Destination::Blank(index) => {
            blank_placement(remaining, index, indentation).ok_or_else(changed)?
        }
    };
    let is_heading = placement.shape.as_ref().is_some_and(LineShape::is_heading);
    if kind != NodeKind::Item || !is_heading || !before.has_continuation(node) {
        return Ok(placement);
    }
    // 見出しに書けない中身を持つ項目は、項目のまま置く
    match destination {
        Destination::Node(parent) if remaining.kind_of(parent) == NodeKind::Heading => {
            item_before_subheadings(remaining, parent).ok_or_else(changed)
        }
        Destination::Blank(_) => Ok(MovePlacement::of(LineShape::bullet(), placement.at, None)),
        // 最上位に項目を書いても、前の見出しの子に読まれる
        Destination::Node(_) => Err(refused(
            EditReasonCode::HeadingDetails,
            "見出しで書くことになり、見出しは続きの段落を持てないので、この項目はその下へ動かせません",
        )),
    }
}

// 見出しか項目の node を、移す先の見出しの下に項目で書く形と位置
fn placed_as_item(
    before: &ParsedSource<'_>,
    node: &OutlineNode,
    remaining: &ParsedSource<'_>,
    destination: Destination<'_>,
) -> Option<MovePlacement> {
    if before.kind_of(node) == NodeKind::Block {
        return None;
    }
    match destination {
        Destination::Node(parent) if remaining.kind_of(parent) == NodeKind::Heading => {
            item_before_subheadings(remaining, parent)
        }
        Destination::Node(_) => None,
        Destination::Blank(index) => {
            remaining.wrappers.get(index as usize)?.level?;
            let at = remaining.wrapper_end(index)?;
            Some(MovePlacement::of(LineShape::bullet(), at, None))
        }
    }
}

// 図に出ていない空の項目か見出しの、ただ 1 つの子としての形と位置
fn blank_placement(
    read: &ParsedSource<'_>,
    index: u32,
    indentation: &Indentation,
) -> Option<MovePlacement> {
    let shape = match read.wrappers.get(index as usize)?.level {
        Some(level) => heading_or_item(level + 1),
        None => {
            let item = read.item(ItemId::Wrapper(index))?;
            nested_in_blank(read, &item, indentation)?
        }
    };
    Some(MovePlacement::of(shape, read.wrapper_end(index)?, None))
}

// 動かす見出しの部分木に、項目に書き直すと図での形が変わる見出し (表、コード、画像を子に持つものと、印か折りたたみの印だけのもの) があるか
fn keeps_heading(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    std::iter::once(node)
        .chain(read.descendants(node))
        .any(|node| match read.kind_of(node) {
            NodeKind::Block => true,
            NodeKind::Heading => {
                let head = read.head_of(node);
                head.hollow && !head.wraps
            }
            NodeKind::Item | NodeKind::Root => false,
        })
}

// 親の最後に置く小見出しの形 (最後の子が見出しならその段、ほかは 1 段下)。親が見出しか、見出しの並ぶルートでないか、6 段を超えるなら None
fn last_heading_shape(read: &ParsedSource<'_>, parent: &OutlineNode) -> Option<LineShape> {
    let own = match read.tag_of(parent) {
        Some(BlockTag::Heading(level)) => level,
        Some(_) => return None,
        None => 0,
    };
    let last = read.last_child(parent).and_then(|last| read.tag_of(last));
    let level = match last {
        Some(BlockTag::Heading(level)) => level,
        _ => own + 1,
    };
    (level <= 6).then_some(LineShape::Heading { level, task: false })
}

// 見出しの最初の小見出しの前 (小見出しがなければブロックの終わり) の、最後の空でない行の次の行
fn before_subheadings(read: &ParsedSource<'_>, parent: &OutlineNode) -> u32 {
    match (first_subheading(read, parent), start_line(parent)) {
        (Some(end), Some(start)) => read.filled_end(start, end),
        _ => read.block_end(parent),
    }
}

// 最初の小見出し (図に出ていない、ただ 1 つの空の子も) の行
fn first_subheading(read: &ParsedSource<'_>, parent: &OutlineNode) -> Option<u32> {
    let blank = read
        .blank_child(parent)
        .and_then(|index| read.wrappers.get(index as usize))
        .filter(|wrapper| wrapper.level.is_some());
    match blank {
        Some(wrapper) => wrapper.lines.as_ref().map(|lines| lines.start),
        None => read
            .children(parent)
            .find(|child| read.kind_of(child) == NodeKind::Heading)
            .and_then(start_line),
    }
}

// 見出し parent の最初の小見出しの前 (小見出しがなければ最後) に置く項目の形と位置。すぐ前の子が項目なら、そのリストの続き
fn item_before_subheadings(read: &ParsedSource<'_>, parent: &OutlineNode) -> Option<MovePlacement> {
    let subheading = first_subheading(read, parent);
    let last = read
        .children(parent)
        .take_while(|child| subheading.is_none() || start_line(child) < subheading)
        .last();
    if let Some(last) = last.filter(|last| read.kind_of(last) == NodeKind::Item) {
        let shape = next_shape(read, last)?;
        return Some(MovePlacement::of(
            shape,
            read.block_end(last),
            read.list_of(last),
        ));
    }
    let shape = list_after_block(read, parent).unwrap_or_else(LineShape::bullet);
    let at = before_subheadings(read, parent);
    let spacing = if last.is_some() || subheading.is_some() {
        Spacing::NewList(shape.content_column())
    } else {
        shape.spacing()
    };
    Some(MovePlacement {
        spacing,
        ..MovePlacement::of(shape, at, None)
    })
}

// 切り出したあとの原文 cut の、移す先 parent の子として、node のブロックを移す先の形で書き直して足した書き換え
fn placed_after_cut<'a>(
    source: &str,
    before: &'a ParsedSource<'a>,
    node: &OutlineNode,
    parent: &OutlineNode,
    cut: &CutSource<'a>,
    written: Written<'_>,
) -> Result<BodyEdit<'a>, EditSourceResult> {
    let changed = || refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
    let remaining = ParsedSource::read(&cut.text);
    let indentation = Indentation::of(before);
    let carriage = carriage_of(source);
    let destination = destination_after_cut(before, parent, cut, &remaining).ok_or_else(changed)?;
    let MovePlacement {
        shape,
        spacing,
        at,
        list,
    } = match written.form {
        Form::Usual => move_placement(before, node, &remaining, destination, &indentation)?,
        Form::Item => placed_as_item(before, node, &remaining, destination).ok_or_else(changed)?,
        Form::OwnList => {
            let placement = move_placement(before, node, &remaining, destination, &indentation)?;
            let shape = placement.shape.as_ref();
            MovePlacement {
                shape: Some(
                    shape
                        .and_then(LineShape::with_other_bullet)
                        .ok_or_else(changed)?,
                ),
                list: None,
                ..placement
            }
        }
    };
    let moved = moved_lines(
        before,
        node,
        shape.as_ref(),
        &indentation,
        carriage,
        written.name,
    );
    let MovedLines { lines, headings } = moved.ok_or_else(changed)?;
    let tag = match &shape {
        Some(shape) => shape.tag(),
        None => before.tag_of(node).ok_or_else(changed)?,
    };
    let count = u32::try_from(lines.len()).unwrap_or(u32::MAX);
    // 書き直したブロックを足し、書き換える前の原文から見て、ねらいどおりに読まれることを確かめる
    let mut plan = LinePlan::new(&remaining.lines);
    let line = insert_lines(
        &mut plan,
        at as usize,
        lines,
        &spacing,
        starts_list(&remaining, list, at),
        carriage,
    );
    let splices = plan.splices();
    let expectation = Expectation {
        removed: vec![node.id],
        placed: Some(Placed {
            line,
            count,
            start: shape.as_ref().and_then(LineShape::marker_start),
            parent: parent.id,
            node: PlacedNode::Moved {
                id: node.id,
                tag,
                numbered: shape.as_ref().is_some_and(LineShape::is_numbered),
                headings,
                raised: written.name.is_some(),
            },
        }),
        starts: cut
            .starts
            .iter()
            .filter_map(|(id, line)| Some((*id, map_line(&splices, *line)?)))
            .collect(),
        named: cut.named.clone(),
        ..Expectation::default()
    };
    // 原文に当てる行の列は、切り出し (と振り直し) と足すのを重ねたもの
    let plan = cut.plan.then(&plan);
    let (text, correspondence) = verified(before, &plan, &expectation)?;
    let selected = correspondence.selectable(node.id).ok_or_else(changed)?;
    let edit = BodyEdit {
        plan,
        text,
        correspondence,
        selected,
        rename: false,
        follow: Follow::default(),
    };
    // 移す先が番号付きのリストなら、足したあとの兄弟の番号を、子を足すときと同じく振り直す
    let lists = renumbered_after(&remaining, list, &edit);
    Ok(renumbered(edit, &lists))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edit::lines::apply_splices;

    const MD: &str = "---\nmarkdag:\n---\n";

    fn rename(source: &str, id: u32, ref_text: &str, label: &str) -> EditSourceResult {
        let target = NodeTarget {
            id: f64::from(id),
            ref_text: ref_text.to_string(),
        };
        rename_node(source, &target, label)
    }

    fn renamed(source: &str, id: u32, ref_text: &str, label: &str) -> String {
        match rename(source, id, ref_text, label) {
            EditSourceResult::Edited { splices, .. } => apply_splices(source, &splices),
            other => panic!("書き換えるはず: {other:?}"),
        }
    }

    fn refused_code(result: EditSourceResult) -> Option<EditReasonCode> {
        match result {
            EditSourceResult::Refused { reason } => Some(reason.code),
            _ => None,
        }
    }

    #[test]
    fn edit_rename_keeps_the_atx_closing_sequence_and_marks() {
        assert_eq!(renamed("# R\n## h ##\n", 2, "h", "x"), "# R\n## x ##\n");
        let source = format!("{MD}# R\n## h ## #k\n");
        assert_eq!(
            renamed(&source, 2, "h", "x"),
            format!("{MD}# R\n## x ## #k\n")
        );
    }

    #[test]
    fn edit_rename_fills_an_empty_item() {
        // 印で行が終わる空の項目は、印と名前の間に空白を置く
        assert_eq!(renamed("# R\n- a\n-\n", 3, "", "x"), "# R\n- a\n- x\n");
    }

    #[test]
    fn edit_rename_setext_headings_keep_the_underline() {
        assert_eq!(
            renamed("# R\n\n設計\n---\n- a\n", 2, "設計", "x"),
            "# R\n\nx\n---\n- a\n"
        );
        // どのノードも名前を空にできないので、下線の見出しも空の名前は empty-name で断る (D-030)
        assert_eq!(
            refused_code(rename("# R\n\n設計\n---\n- a\n", 2, "設計", "")),
            Some(EditReasonCode::EmptyName)
        );
    }
}
