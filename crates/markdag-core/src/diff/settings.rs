// ドキュメントの単位の比較。線、frontmatter の値、解決したあとの定義 (グループ、タグのキー、ロゴの alias)、
// 原文が指す外のファイル、診断を、前と後で突き合わせる。線の端点はノードの組で読み替える。
use std::collections::HashMap;

use indexmap::{IndexMap, IndexSet};

use super::Reading;
use super::nodes::node_ref;
use super::pairing::Pairing;
use super::sequence::{Interner, Work, common_subsequence};
use super::types::{
    ChangeStatus, DefinitionDiffs, DiagnosticDiffs, ExternalChange, ExternalKind, KeyedChange,
    KeyedChanges, NodeRef, NodeSide, OrderChange, RelationChange, RelationDiffs, RelationRef, Side,
    ValueChange, ValueStep,
};
use crate::model::icon_uses::document_icon_defs;
use crate::model::util::JsValue;
use crate::model::util::to_u32;
use crate::native::to_js_value;
use crate::types::{Diagnostic, IconKind, LayoutInputRelation};

// ---- 線 ----

pub(super) fn compare_relations(
    base: &Reading<'_>,
    next: &Reading<'_>,
    pairing: &Pairing,
) -> RelationDiffs {
    // 前の線の端点。残っていれば後のノード、消えていれば前のノード
    let end = |id: u32| -> NodeSide {
        match pairing.next_of[id as usize - 1] {
            Some(at) => NodeSide {
                side: Side::Next,
                id: to_u32(at + 1),
            },
            None => NodeSide {
                side: Side::Base,
                id,
            },
        }
    };
    let stays = |id: u32| NodeSide {
        side: Side::Next,
        id,
    };
    let node = |side: NodeSide| -> NodeRef { node_ref(base, next, side) };
    // 同じ向きの線は 1 本しか作られないので、端点の組で引ける
    let mut before: IndexMap<(NodeSide, NodeSide), (usize, &LayoutInputRelation)> =
        (base.model.relations.iter().enumerate())
            .map(|(index, line)| ((end(line.source), end(line.target)), (index, line)))
            .collect();
    let mut changes = RelationDiffs::default();
    for (index, line) in next.model.relations.iter().enumerate() {
        let ends = (stays(line.source), stays(line.target));
        match before.get_mut(&ends) {
            None => changes.added.push(RelationRef {
                index: to_u32(index),
                kind: line.kind,
                source: node(ends.0),
                target: node(ends.1),
            }),
            Some((_, old)) if old.kind == line.kind => changes.unchanged += 1,
            Some((_, old)) => changes.changed.push(RelationChange {
                index: to_u32(index),
                source: node(ends.0),
                target: node(ends.1),
                from: old.kind,
                to: line.kind,
            }),
        }
        before.swap_remove(&ends);
    }
    changes.removed = before
        .into_iter()
        .map(|((source, target), (index, line))| RelationRef {
            index: to_u32(index),
            kind: line.kind,
            source: node(source),
            target: node(target),
        })
        .collect();
    changes.removed.sort_unstable_by_key(|line| line.index);
    changes
}

// ---- frontmatter ----

/// 違う所だけを、キーをたどった道すじと値で並べる。キーは後の順で、消えたキーはそのあとに前の順
pub(super) fn compare_values(base: &JsValue, next: &JsValue, work: &mut Work) -> Vec<ValueChange> {
    let mut changes = Vec::new();
    compare_at(base, next, &mut Vec::new(), work, &mut changes);
    changes
}

fn compare_at(
    base: &JsValue,
    next: &JsValue,
    path: &mut Vec<ValueStep>,
    work: &mut Work,
    changes: &mut Vec<ValueChange>,
) {
    match (base, next) {
        (JsValue::Object(from), JsValue::Object(to)) => {
            for (key, value) in to {
                path.push(ValueStep::Key(key.clone()));
                match from.get(key) {
                    Some(old) => compare_at(old, value, path, work, changes),
                    None => changes.push(added(path, value)),
                }
                path.pop();
            }
            for (key, value) in from {
                if !to.contains_key(key) {
                    path.push(ValueStep::Key(key.clone()));
                    changes.push(removed(path, value));
                    path.pop();
                }
            }
        }
        (JsValue::Array(from), JsValue::Array(to)) => {
            compare_lists(from, to, path, work, changes);
        }
        _ if same_value(base, next) => {}
        _ => changes.push(ValueChange {
            path: path.clone(),
            from: Some(base.clone()),
            to: Some(next.clone()),
        }),
    }
}

fn added(path: &[ValueStep], value: &JsValue) -> ValueChange {
    ValueChange {
        path: path.to_vec(),
        from: None,
        to: Some(value.clone()),
    }
}

fn removed(path: &[ValueStep], value: &JsValue) -> ValueChange {
    ValueChange {
        path: path.to_vec(),
        from: Some(value.clone()),
        to: None,
    }
}

fn compare_lists(
    base: &[JsValue],
    next: &[JsValue],
    path: &mut Vec<ValueStep>,
    work: &mut Work,
    changes: &mut Vec<ValueChange>,
) {
    let mut interner = Interner::new();
    let mut ids = |items: &[JsValue]| -> Vec<u32> {
        items
            .iter()
            .map(|item| interner.id(written(item)))
            .collect()
    };
    let (base_ids, next_ids) = (ids(base), ids(next));
    let pairs = common_subsequence(&base_ids, &next_ids, work)
        .unwrap_or_else(|| ends(&base_ids, &next_ids));
    let mut at = |index: usize, change: fn(&[ValueStep], &JsValue) -> ValueChange, value| {
        path.push(ValueStep::Index(to_u32(index)));
        changes.push(change(path, value));
        path.pop();
    };
    let (mut base_from, mut next_from) = (0, 0);
    for (base_to, next_to) in pairs.into_iter().chain([(base.len(), next.len())]) {
        for (order, value) in base[base_from..base_to].iter().enumerate() {
            at(base_from + order, removed, value);
        }
        for (order, value) in next[next_from..next_to].iter().enumerate() {
            at(next_from + order, added, value);
        }
        (base_from, next_from) = (base_to + 1, next_to + 1);
    }
}

// 頭と終わりの同じ所だけの組 (並びが大きすぎて比べられないとき)
fn ends(base: &[u32], next: &[u32]) -> Vec<(usize, usize)> {
    let same = |(left, right): &(&u32, &u32)| left == right;
    let head = base.iter().zip(next).take_while(same).count();
    let tails = base[head..].iter().rev().zip(next[head..].iter().rev());
    let tail = tails.take_while(same).count();
    let from = (base.len() - tail, next.len() - tail);
    (0..head)
        .map(|at| (at, at))
        .chain((0..tail).map(|at| (from.0 + at, from.1 + at)))
        .collect()
}

// 同じ値か。キーの順は見ず、数でない数 (NaN) どうしは同じとみなす
fn same_value(base: &JsValue, next: &JsValue) -> bool {
    match (base, next) {
        (JsValue::Number(from), JsValue::Number(to)) => {
            from == to || (from.is_nan() && to.is_nan())
        }
        (JsValue::Array(from), JsValue::Array(to)) => {
            from.len() == to.len() && from.iter().zip(to).all(|(from, to)| same_value(from, to))
        }
        (JsValue::Object(from), JsValue::Object(to)) => {
            from.len() == to.len()
                && (from.iter())
                    .all(|(key, value)| to.get(key).is_some_and(|other| same_value(value, other)))
        }
        _ => base == next,
    }
}

// same_value が真になる値どうしだけが同じになる文字
fn written(value: &JsValue) -> String {
    match value {
        JsValue::Number(number) if number.is_nan() => "NaN".to_string(),
        // 0 と -0 は同じ
        JsValue::Number(number) => format!("{:?}", number + 0.0),
        JsValue::String(text) => format!("{text:?}"),
        JsValue::Array(items) => {
            let items: Vec<String> = items.iter().map(written).collect();
            format!("[{}]", items.join(","))
        }
        JsValue::Object(entries) => {
            let mut entries: Vec<String> = (entries.iter())
                .map(|(key, value)| format!("{key:?}:{}", written(value)))
                .collect();
            entries.sort_unstable();
            format!("{{{}}}", entries.join(","))
        }
        JsValue::Null | JsValue::Undefined | JsValue::Bool(_) => format!("{value:?}"),
    }
}

// ---- 定義 ----

pub(super) fn compare_definitions(base: &Reading<'_>, next: &Reading<'_>) -> DefinitionDiffs {
    let (from, to) = (&base.model, &next.model);
    let by_name = |def: &'_ crate::types::GroupDef| def.id.clone();
    let by_key = |def: &'_ crate::types::TagKeyDef| def.key.clone();
    DefinitionDiffs {
        groups: compare_keyed(
            from.groups.iter().map(|def| (by_name(def), def)),
            to.groups.iter().map(|def| (by_name(def), def)),
        ),
        tag_keys: compare_keyed(
            from.tag_keys.iter().map(|def| (by_key(def), def)),
            to.tag_keys.iter().map(|def| (by_key(def), def)),
        ),
        icon_aliases: compare_keyed(
            (from.icons.aliases.iter()).map(|(name, def)| (name.clone(), def)),
            (to.icons.aliases.iter()).map(|(name, def)| (name.clone(), def)),
        ),
        group_order: group_order(base, next),
    }
}

fn compare_keyed<'d, T: PartialEq + serde::Serialize + 'd>(
    base: impl Iterator<Item = (String, &'d T)>,
    next: impl Iterator<Item = (String, &'d T)>,
) -> KeyedChanges {
    let base: IndexMap<String, &T> = base.collect();
    let next: IndexMap<String, &T> = next.collect();
    let mut changes = KeyedChanges::default();
    for (key, to) in &next {
        match base.get(key) {
            None => changes.added.push(key.clone()),
            Some(from) if from == to => {}
            Some(from) => changes.changed.push(KeyedChange {
                key: key.clone(),
                from: to_js_value(*from),
                to: to_js_value(*to),
            }),
        }
    }
    let gone = base.keys().filter(|key| !next.contains_key(*key));
    changes.removed = gone.cloned().collect();
    changes
}

// 両方に定義のあるグループの順。定義の順は枠の内と外を決める (本文に書いただけのグループには枠がないので見ない)
fn group_order(base: &Reading<'_>, next: &Reading<'_>) -> Option<OrderChange> {
    let defined = |reading: &'_ Reading<'_>| -> IndexSet<String> {
        let groups = reading.model.groups.iter().filter(|group| group.defined);
        groups.map(|group| group.id.clone()).collect()
    };
    let (from, to) = (defined(base), defined(next));
    let shared = |own: &IndexSet<String>, other: &IndexSet<String>| -> Vec<String> {
        own.intersection(other).cloned().collect()
    };
    let (from, to) = (shared(&from, &to), shared(&to, &from));
    (from != to).then_some(OrderChange { from, to })
}

// ---- 外のファイル ----

pub(super) fn compare_external(base: &Reading<'_>, next: &Reading<'_>) -> Vec<ExternalChange> {
    let mut changes = Vec::new();
    let (from, to) = (base.input, next.input);
    for (kind, setting, before, after) in [
        (ExternalKind::Types, "types", &from.types, &to.types),
        (ExternalKind::Icons, "icons", &from.icons, &to.icons),
    ] {
        let differs = |name: &str| {
            let contents = (readable(before, name), readable(after, name));
            matches!(contents, (Some(from), Some(to)) if !same_value(from, to))
        };
        let names = (referenced(base, setting), referenced(next, setting));
        changes.extend(compare_files(kind, &names.0, &names.1, differs));
    }
    let differs = |path: &str| {
        let logo = |input: &'_ super::types::DiffInput| -> Option<String> {
            input.logos.as_ref()?.get(path).cloned()
        };
        matches!((logo(from), logo(to)), (Some(from), Some(to)) if from != to)
    };
    let paths = (logo_paths(base), logo_paths(next));
    changes.extend(compare_files(
        ExternalKind::Logo,
        &paths.0,
        &paths.1,
        differs,
    ));
    changes
}

// 呼び出し側が渡した、読めたファイルの中身 (読めなかったものは null か undefined で渡される)
fn readable<'v>(files: &'v Option<IndexMap<String, JsValue>>, name: &str) -> Option<&'v JsValue> {
    let content = files.as_ref()?.get(name)?;
    (!matches!(content, JsValue::Null | JsValue::Undefined)).then_some(content)
}

// markdag.types か markdag.icons の $ref に書いた文字 (1 つか、並び)
fn referenced(reading: &Reading<'_>, setting: &str) -> IndexSet<String> {
    let entry = |value: &'_ JsValue, key: &str| -> Option<JsValue> {
        match value {
            JsValue::Object(entries) => entries.get(key).cloned(),
            _ => None,
        }
    };
    let reference = entry(&reading.read.parsed.frontmatter, "markdag")
        .and_then(|markdag| entry(&markdag, setting))
        .and_then(|setting| entry(&setting, "$ref"));
    let items = match reference {
        Some(JsValue::Array(items)) => items,
        Some(one) => vec![one],
        None => Vec::new(),
    };
    items
        .into_iter()
        .filter_map(|item| match item {
            JsValue::String(name) => Some(name),
            _ => None,
        })
        .collect()
}

// 図で使っているロゴの、相対パス
fn logo_paths(reading: &Reading<'_>) -> IndexSet<String> {
    document_icon_defs(&reading.read.parsed.nodes, &reading.model)
        .into_iter()
        .filter(|def| def.kind == IconKind::Path)
        .map(|def| def.ref_text)
        .collect()
}

fn compare_files(
    kind: ExternalKind,
    base: &IndexSet<String>,
    next: &IndexSet<String>,
    differs: impl Fn(&str) -> bool,
) -> Vec<ExternalChange> {
    let change = |reference: &String, status: ChangeStatus| ExternalChange {
        kind,
        reference: reference.clone(),
        status,
    };
    let mut changes = Vec::new();
    for name in next {
        if !base.contains(name) {
            changes.push(change(name, ChangeStatus::Added));
        } else if differs(name) {
            changes.push(change(name, ChangeStatus::Changed));
        }
    }
    let gone = base.difference(next);
    changes.extend(gone.map(|name| change(name, ChangeStatus::Removed)));
    changes
}

// ---- 診断 ----

/// 重さ・コード・文が同じものを、位置によらず同じとみなす。同じものがいくつもあれば、増えた数だけ、減った数だけを出す
pub(super) fn compare_diagnostics(base: &[Diagnostic], next: &[Diagnostic]) -> DiagnosticDiffs {
    DiagnosticDiffs {
        added: beyond(next, base),
        resolved: beyond(base, next),
    }
}

// issues のうち、others の同じものの数を超える分
fn beyond(issues: &[Diagnostic], others: &[Diagnostic]) -> Vec<Diagnostic> {
    let key = |issue: &'_ Diagnostic| {
        let severity = issue.severity.as_str();
        (severity, issue.code.clone(), issue.message.clone())
    };
    let mut known: HashMap<_, usize> = HashMap::new();
    for issue in others {
        *known.entry(key(issue)).or_default() += 1;
    }
    let is_new = |issue: &&Diagnostic| match known.get_mut(&key(issue)) {
        Some(left) if *left > 0 => {
            *left -= 1;
            false
        }
        _ => true,
    };
    issues.iter().filter(is_new).cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_lists_are_replaced_between_their_common_ends() {
        let list = |name: &str| -> JsValue {
            let middle = (0..6000).map(|at| format!("{name}{}", at % 3000));
            let items = ["頭".to_string()]
                .into_iter()
                .chain(middle)
                .chain(["尾".to_string()]);
            JsValue::Array(items.map(JsValue::String).collect())
        };
        let mut work = Work::new(1000);
        let changes = compare_values(&list("a"), &list("b"), &mut work);
        // 同じものがないと分かれば、上限に当たらない
        assert!(!work.limited);
        assert_eq!(changes.len(), 12_000);
        let mut turned = list("a");
        if let JsValue::Array(items) = &mut turned {
            items[1..6001].reverse();
        }
        let changes = compare_values(&list("a"), &turned, &mut work);
        assert!(work.limited);
        assert_eq!(changes.len(), 12_000);
        assert_eq!(changes[0].path, [ValueStep::Index(1)]);
    }
}
