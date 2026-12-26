// 原文なし。
// 行を足す・消す・移す操作で、文書の先頭の BOM (U+FEFF) を保つ。1 行目がリストの項目か見出しの文書では、BOM を外した原文に操作を当て、
// 書き換えたあとの 1 行目の頭に BOM を戻す。行頭の印と字下げの読み方が BOM のない同じ文書と同じになるので、書き換えの側は BOM を知らなくてよい。
// 解析の木 (ノードの数、親、行の範囲、要素の種類) は BOM の有無で変わらないので、ノードは id で対応させる。変わり得るのは名前 (refText) と
// タスクの状態だけなので、操作の相手は BOM のない側の名前に替えて渡し、選ぶノードは返す原文の名前にして返す。
// 解析は BOM のすぐあとのタスクの記号を読まないので、新しく 1 行目になる行がタスクで、BOM を戻すとタスクでなくなるときだけ、
// BOM を外して書き、そのことを知らせに足す。
// BOM を外すと読まれ方の変わる文書 (BOM のすぐあとに frontmatter がある、BOM が 2 つ以上続く) と、1 行目が項目でも見出しでもない文書は、
// 操作を原文のまま当てる。
use super::blocks::{BOM, ParsedSource};
use super::lines::LinePlan;
use super::tasks::BOM_REMOVED;
use super::verify::{map_line, target_of};
use super::{STRUCTURE_CHANGED, refused};
use crate::model::locator::FrontmatterLocator;
use crate::types::{
    EditNote, EditNoteCode, EditOp, EditReasonCode, EditRename, EditSelection, EditSourceResult,
    NodeKind, NodeTarget,
};

/// 先頭の BOM を外した原文に op を当て、書き換えたあとの 1 行目の頭に BOM を戻す。BOM のない原文にはそのまま当てる。
/// op のノードは source (BOM のある原文) の id と refText で指し、返す差し替えの列は source の行に、選ぶノードは書き換えたあとの原文に対するもの
pub(super) fn keeping_bom(
    source: &str,
    op: &EditOp,
    edit: impl Fn(&str, &EditOp) -> EditSourceResult,
) -> EditSourceResult {
    let Some(text) = source
        .strip_prefix(BOM)
        .filter(|text| !text.starts_with(BOM))
    else {
        return edit(source, op);
    };
    let original = ParsedSource::read(source);
    if !starts_with_item_or_heading(&original) || has_frontmatter(text) {
        return edit(source, op);
    }
    let unmarked = ParsedSource::read(text);
    if !same_tree(&original, &unmarked) {
        return edit(source, op);
    }
    let Some(op) = retargeted(op, &original, &unmarked) else {
        return edit(source, op);
    };
    let (splices, select, rename, mut notes) = match edit(text, &op) {
        EditSourceResult::Edited {
            splices,
            select,
            rename,
            notes,
        } => (splices, select, rename, notes),
        other => return other,
    };

    let mut stripped = LinePlan::new(&original.lines);
    stripped.rewrite(
        0,
        unmarked
            .lines
            .first()
            .copied()
            .unwrap_or_default()
            .to_string(),
    );
    let mut plan = stripped.then(&LinePlan::from_splices(&unmarked.lines, &splices));
    let without_bom = plan.text();
    let without_bom_splices = plan.splices();
    restore_bom(&mut plan);
    let with_bom = plan.text();

    let plain = ParsedSource::read(&without_bom);
    let marked = ParsedSource::read(&with_bom);
    let first_line_stays = map_line(&splices, 0) == Some(0);
    if !first_line_stays && first_line_is_task(&plain) && !first_line_is_task(&marked) {
        notes.push(EditNote {
            code: EditNoteCode::BomRemoved,
            count: 1,
            message: BOM_REMOVED.to_string(),
        });
        return EditSourceResult::Edited {
            splices: without_bom_splices,
            select,
            rename,
            notes,
        };
    }
    if !same_tree(&plain, &marked) {
        return refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
    }
    EditSourceResult::Edited {
        splices: plan.splices(),
        select: match select {
            EditSelection::Nodes { nodes } => EditSelection::Nodes {
                nodes: nodes
                    .into_iter()
                    .map(|node| named_in(&marked, node))
                    .collect(),
            },
            other => other,
        },
        rename: rename.map(|rename| match rename {
            EditRename::Node { node } => EditRename::Node {
                node: named_in(&marked, node),
            },
            other @ EditRename::Group { .. } => other,
        }),
        notes,
    }
}

fn starts_with_item_or_heading(read: &ParsedSource<'_>) -> bool {
    read.parsed.nodes.iter().any(|node| {
        matches!(read.kind_of(node), NodeKind::Item | NodeKind::Heading)
            && node.lines.as_ref().is_some_and(|lines| lines.start == 0)
    })
}

// BOM のせいで読まれていない frontmatter があるか。外して操作を当てると、読まれていない設定を参照の追随が書き換える
fn has_frontmatter(text: &str) -> bool {
    FrontmatterLocator::new(Some(text)).fence_lines().is_some()
}

// ノードの数、親、行の範囲、要素の種類が同じか (名前とタスクの状態は比べない)
fn same_tree(left: &ParsedSource<'_>, right: &ParsedSource<'_>) -> bool {
    let (lefts, rights) = (&left.parsed.nodes, &right.parsed.nodes);
    lefts.len() == rights.len()
        && lefts.iter().zip(rights).all(|(a, b)| {
            a.id == b.id
                && a.parent == b.parent
                && a.lines == b.lines
                && left.tag_of(a) == right.tag_of(b)
        })
}

fn first_line_is_task(read: &ParsedSource<'_>) -> bool {
    read.parsed
        .nodes
        .iter()
        .any(|node| node.task.as_ref().is_some_and(|task| task.line == 0))
}

// 行を足す・消す・移す操作の相手を、original で引いたノードから unmarked の同じ id のノードに替えたもの。
// 相手のどれかが original にないか、ほかの操作なら None
fn retargeted(
    op: &EditOp,
    original: &ParsedSource<'_>,
    unmarked: &ParsedSource<'_>,
) -> Option<EditOp> {
    let mut op = op.clone();
    let targets: Vec<&mut NodeTarget> = match &mut op {
        EditOp::AddChild { parent, .. } => vec![parent],
        EditOp::AddSibling { node, .. } | EditOp::AddSiblingBefore { node, .. } => vec![node],
        EditOp::DeleteNodes { nodes } => nodes.iter_mut().collect(),
        EditOp::MoveNode { node, parent } => vec![node, parent],
        _ => return None,
    };
    for target in targets {
        let id = original.find(target)?.id;
        *target = target_of(unmarked.node(id)?);
    }
    Some(op)
}

// 1 行目の頭に BOM を付ける。すでに U+FEFF で始まれば、足さずにそれを先頭の BOM として使う (BOM を足して 2 つ並べない)。
// 本文にもともと 2 つ以上続いていたものは減らさない (減らすと図の形が変わる)。行がなければ BOM だけの行を書く
fn restore_bom(plan: &mut LinePlan<'_>) {
    match plan.line(0) {
        None => plan.insert(0, vec![BOM.to_string()]),
        Some(first) if first.starts_with(BOM) => {}
        Some(first) => {
            let marked = format!("{BOM}{first}");
            plan.rewrite(0, marked);
        }
    }
}

// 同じ id のノードの、read での名前で指したもの
fn named_in(read: &ParsedSource<'_>, target: NodeTarget) -> NodeTarget {
    match read.node(target.id as u32) {
        Some(node) => target_of(node),
        None => target,
    }
}
