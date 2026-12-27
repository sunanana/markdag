// ノードごとの変化と、消えたノードと動いたノードの元の場所。
// 元の原因だけを変化にし、つられて変わった所 (番号のずれ、親から受け継いだ所属、枝ごと動いた配下) は変化にしない。
// 元の場所は後の図の中の場所で表し、前に同じ親の下で並んでいた順のまま読めるように置く。
use std::collections::{HashMap, HashSet};

use indexmap::{IndexMap, IndexSet};

use super::Reading;
use super::content::{Content, Token, content_diff, line_diff, tokens_of};
use super::pairing::Pairing;
use super::sequence::{Work, longest_increasing};
use super::types::{
    ChangeKind, ChangeRef, ChangeStatus, DetailsDiff, DiffSummary, FromTo, GroupsChange,
    IconChange, MoveKind, NodeDiff, NodeMove, NodeRef, NodeSide, NodeStatus, Place, RemovedNode,
    SetChange, Side, Surface, TagChange,
};
use crate::model::util::to_u32;
use crate::types::{IconDef, IconKind, OutlineNode};

#[derive(Debug, Default)]
pub(super) struct NodeChanges {
    pub(super) nodes: Vec<NodeDiff>,
    pub(super) removed: Vec<RemovedNode>,
    pub(super) matches: Vec<(u32, u32)>,
    /// ノードの件数だけを入れたもの
    pub(super) summary: DiffSummary,
}

pub(super) fn compare_nodes(
    base: &Reading<'_>,
    next: &Reading<'_>,
    pairing: &Pairing,
    work: &mut Work,
) -> NodeChanges {
    let moves = moves_of(base, next, pairing);
    let ghosts = Ghosts::place(base, next, pairing, &moves);
    let place = |spot: Spot| Place {
        parent: spot.parent.map(|node| node_ref(base, next, node)),
        after: spot.after.map(|node| node_ref(base, next, node)),
    };
    let mut changes = NodeChanges::default();
    for (at, matched) in pairing.base_of.iter().enumerate() {
        let mut node = plain_node(next, at);
        let Some(before) = *matched else {
            node.status = NodeStatus::Added;
            node.counted = next.counted(at);
            changes.summary.added += u32::from(node.counted);
            changes.nodes.push(node);
            continue;
        };
        changes.matches.push((id_of(before), id_of(at)));
        node.base_id = Some(id_of(before));
        node.matched = pairing.reasons[at];
        Pair {
            base,
            next,
            before,
            after: at,
        }
        .compare(&mut node, work);
        if let Some(kind) = moves[before] {
            node.status = NodeStatus::Moved;
            node.moved = Some(NodeMove {
                kind,
                from: place(ghosts.spots[&before]),
                to: place(ghosts.drawn.spot_of(at)),
            });
            changes.summary.moved += 1;
        } else if node.changes.is_empty() {
            continue;
        } else {
            changes.summary.changed += 1;
        }
        changes.nodes.push(node);
    }
    for (at, matched) in pairing.next_of.iter().enumerate() {
        if matched.is_some() {
            continue;
        }
        let node = &base.read.parsed.nodes[at];
        let counted = base.counted(at);
        changes.summary.removed += u32::from(counted);
        changes.removed.push(RemovedNode {
            base_id: id_of(at),
            line: line_of(node),
            label: base.label(at),
            kind: base.read.kind_of(node),
            counted,
            at: place(ghosts.spots[&at]),
        });
    }
    changes
}

fn id_of(at: usize) -> u32 {
    to_u32(at + 1)
}

fn line_of(node: &OutlineNode) -> Option<u32> {
    node.lines.as_ref().map(|lines| lines.start + 1)
}

/// ノードを指すもの。1 行目の文字も持つ
pub(super) fn node_ref(base: &Reading<'_>, next: &Reading<'_>, node: NodeSide) -> NodeRef {
    let reading = match node.side {
        Side::Base => base,
        Side::Next => next,
    };
    NodeRef {
        side: node.side,
        id: node.id,
        label: reading.label(node.id as usize - 1),
    }
}

impl Reading<'_> {
    // 1 行目の文字。名前のないノードは空
    fn label(&self, at: usize) -> String {
        let name = &self.tree.entries[at].shape.name;
        match name.nameless {
            Some(_) => String::new(),
            None => name.text.clone(),
        }
    }

    // 足した・消えたノードとして件数に入れるか。名前のない入れ物は、図に文字が出ないので入れない
    fn counted(&self, at: usize) -> bool {
        let entry = &self.tree.entries[at];
        !entry.container || entry.shape.name.nameless.is_none()
    }

    // alias の指すもの。定義と、相対パスのロゴなら SVG の文字
    fn icon(&self, alias: &str) -> (Option<&IconDef>, Option<&String>) {
        let definition = self.model.icons.aliases.get(alias);
        let logo = (definition.filter(|definition| definition.kind == IconKind::Path)).and_then(
            |definition| {
                let logos = self.input.logos.as_ref()?;
                logos.get(&definition.ref_text)
            },
        );
        (definition, logo)
    }

    // タグのキーそのもの (value が None) か、タグの値に付くロゴの alias。表にない alias は描かれないので、ないとみなす
    fn tag_icon(&self, key: &str, value: Option<&str>) -> Option<&str> {
        let definition = self.model.tag_keys.iter().find(|def| def.key == key)?;
        let alias = match value {
            None => definition.icon.as_ref(),
            Some(value) => definition.icons.get(value),
        }?;
        let known = self.model.icons.aliases.contains_key(alias);
        known.then_some(alias.as_str())
    }
}

fn plain_node(next: &Reading<'_>, at: usize) -> NodeDiff {
    let node = &next.read.parsed.nodes[at];
    NodeDiff {
        id: id_of(at),
        base_id: None,
        line: line_of(node),
        label: next.label(at),
        kind: next.read.kind_of(node),
        counted: true,
        status: NodeStatus::Changed,
        matched: None,
        changes: Vec::new(),
        node_kind: None,
        content: None,
        format: None,
        details: None,
        tags: None,
        task: None,
        milestone: None,
        groups: None,
        ref_id: None,
        icons: None,
        fold: None,
        moved: None,
    }
}

// ---- 組になった 2 つの違い ----

struct Pair<'r, 'i> {
    base: &'r Reading<'i>,
    next: &'r Reading<'i>,
    before: usize,
    after: usize,
}

fn from_to<T: PartialEq>(from: T, to: T) -> Option<FromTo<T>> {
    (from != to).then_some(FromTo { from, to })
}

// 並びの違い。added は後の順、removed は前の順
fn set_change<'s>(
    base: impl Iterator<Item = &'s String>,
    next: impl Iterator<Item = &'s String>,
) -> SetChange {
    let (base, next): (IndexSet<&String>, IndexSet<&String>) = (base.collect(), next.collect());
    SetChange {
        added: next.difference(&base).map(|name| (*name).clone()).collect(),
        removed: base.difference(&next).map(|name| (*name).clone()).collect(),
    }
}

impl Pair<'_, '_> {
    fn nodes(&self) -> (&OutlineNode, &OutlineNode) {
        (
            &self.base.read.parsed.nodes[self.before],
            &self.next.read.parsed.nodes[self.after],
        )
    }

    fn compare(&self, node: &mut NodeDiff, work: &mut Work) {
        let (before, after) = self.nodes();
        let add = |changes: &mut Vec<ChangeRef>, kind: ChangeKind, surface: Surface| {
            changes.push(ChangeRef { kind, surface });
        };
        let changes = &mut node.changes;
        let container = self.next.tree.entries[self.after].container;
        // 見出しの段数と、入れ物の種類の違いは見ない
        if !container {
            let kinds = (
                self.base.read.kind_of(before),
                self.next.read.kind_of(after),
            );
            node.node_kind = from_to(kinds.0, kinds.1);
            if node.node_kind.is_some() {
                add(changes, ChangeKind::NodeKind, Surface::None);
            }
        }
        let shapes = (
            &self.base.tree.entries[self.before].shape,
            &self.next.tree.entries[self.after].shape,
        );
        node.milestone = from_to(before.milestone, after.milestone);
        if shapes.0.body != shapes.1.body {
            let contents = (Content::of(&shapes.0.body), Content::of(&shapes.1.body));
            if contents.0.tokens != contents.1.tokens {
                node.content = Some(content_diff(&contents.0, &contents.1, work));
                add(changes, ChangeKind::Content, Surface::Node);
            } else if !only_the_milestone_differs(before, after, &shapes.0.body, &shapes.1.body) {
                node.format = from_to(shapes.0.body.clone(), shapes.1.body.clone());
                add(changes, ChangeKind::Format, Surface::Node);
            }
        }
        if shapes.0.details != shapes.1.details {
            node.details = Some(self.details(
                shapes.0.details.as_deref().unwrap_or_default(),
                shapes.1.details.as_deref().unwrap_or_default(),
                work,
            ));
            add(changes, ChangeKind::Details, Surface::Details);
        }
        let tags = tag_changes(before, after);
        if !tags.is_empty() {
            node.tags = Some(tags);
            add(changes, ChangeKind::Tag, Surface::Tags);
        }
        let state = |node: &OutlineNode| node.task.as_ref().map(|task| task.state);
        node.task = from_to(state(before), state(after));
        if node.task.is_some() {
            add(changes, ChangeKind::Task, Surface::Node);
        }
        if node.milestone.is_some() {
            add(changes, ChangeKind::Milestone, Surface::Node);
        }
        let groups = self.groups();
        if !groups.own.is_empty() {
            let surface = if groups.effective.is_empty() {
                Surface::None
            } else {
                Surface::Node
            };
            add(changes, ChangeKind::Group, surface);
        }
        node.ref_id = from_to(before.ref_id.clone(), after.ref_id.clone());
        if node.ref_id.is_some() {
            add(changes, ChangeKind::RefId, Surface::None);
        }
        let icons = self.icons();
        for icon in &icons {
            add(changes, ChangeKind::Icon, icon.surface);
        }
        node.icons = Some(icons).filter(|icons| !icons.is_empty());
        node.fold = from_to(before.fold_hint as u8, after.fold_hint as u8);
        if node.fold.is_some() {
            add(changes, ChangeKind::Fold, Surface::None);
        }
        // 受け継いだ分だけの違いは変化にしない。動いたか、ほかの変化があって差分に入るノードには書いておく
        node.groups =
            Some(groups).filter(|groups| !groups.own.is_empty() || !groups.effective.is_empty());
    }

    fn details(&self, base_html: &str, next_html: &str, work: &mut Work) -> DetailsDiff {
        let texts = (
            self.base.details_of(self.before),
            self.next.details_of(self.after),
        );
        let contents = (Content::of(base_html), Content::of(next_html));
        let format = if contents.0.tokens == contents.1.tokens {
            from_to(base_html.to_string(), next_html.to_string())
        } else {
            None
        };
        DetailsDiff {
            lines: line_diff(
                &lines_of(texts.0.as_deref()),
                &lines_of(texts.1.as_deref()),
                work,
            ),
            content: content_diff(&contents.0, &contents.1, work),
            format,
        }
    }

    fn groups(&self) -> GroupsChange {
        let (before, after) = (id_of(self.before), id_of(self.after));
        let (base, next) = (self.base, self.next);
        GroupsChange {
            own: set_change(
                base.own_groups.get(&before).into_iter().flatten(),
                next.own_groups.get(&after).into_iter().flatten(),
            ),
            effective: set_change(
                base.model.groups_of.get(&before).into_iter().flatten(),
                next.model.groups_of.get(&after).into_iter().flatten(),
            ),
        }
    }

    fn icons(&self) -> Vec<IconChange> {
        let (base, next) = (
            &self.base.tree.entries[self.before].shape,
            &self.next.tree.entries[self.after].shape,
        );
        let details = (
            base.details.as_deref().unwrap_or_default(),
            next.details.as_deref().unwrap_or_default(),
        );
        [
            self.icons_in(Surface::Node, &base.body, &next.body),
            self.icons_in(Surface::Details, details.0, details.1),
            self.icons_of_tags(),
        ]
        .into_iter()
        .filter(|icons| {
            !(icons.added.is_empty() && icons.removed.is_empty() && icons.redefined.is_empty())
        })
        .collect()
    }

    // 本体か詳細の :alias: の、数の増減と、両方にあるものの絵の変化
    fn icons_in(&self, surface: Surface, base_html: &str, next_html: &str) -> IconChange {
        let (base, next) = (aliases_in(base_html), aliases_in(next_html));
        let count = |aliases: &IndexMap<String, usize>, alias: &String| {
            aliases.get(alias).copied().unwrap_or(0)
        };
        let more = |many: &IndexMap<String, usize>, few: &IndexMap<String, usize>| {
            (many.iter())
                .filter(|(alias, number)| **number > count(few, alias))
                .map(|(alias, _)| alias.clone())
                .collect()
        };
        IconChange {
            surface,
            added: more(&next, &base),
            removed: more(&base, &next),
            redefined: (next.keys())
                .filter(|alias| base.contains_key(*alias) && self.redrawn(alias))
                .cloned()
                .collect(),
        }
    }

    // 前と後の両方にある同じタグに付くロゴの変化。タグの増減につられたものは入れない
    fn icons_of_tags(&self) -> IconChange {
        let (before, after) = self.nodes();
        let (base_tags, next_tags) = (tags_of(before), tags_of(after));
        let (mut added, mut removed, mut redefined) =
            (IndexSet::new(), IndexSet::new(), IndexSet::new());
        for (key, next_values) in &next_tags {
            let Some(base_values) = base_tags.get(key) else {
                continue;
            };
            let kept = next_values.intersection(base_values).copied().map(Some);
            for value in std::iter::once(None).chain(kept) {
                let icons = (
                    self.base.tag_icon(key, value),
                    self.next.tag_icon(key, value),
                );
                if icons.0 != icons.1 {
                    removed.extend(icons.0);
                    added.extend(icons.1);
                } else if let Some(alias) = icons.1.filter(|alias| self.redrawn(alias)) {
                    redefined.insert(alias);
                }
            }
        }
        let names = |aliases: IndexSet<&str>| aliases.into_iter().map(str::to_string).collect();
        IconChange {
            surface: Surface::Tags,
            added: names(added),
            removed: names(removed),
            redefined: names(redefined),
        }
    }

    // alias の定義か、その SVG が変わったか。SVG は、前と後の両方で渡されたときだけ比べる
    fn redrawn(&self, alias: &str) -> bool {
        let ((base, base_logo), (next, next_logo)) = (self.base.icon(alias), self.next.icon(alias));
        base != next || matches!((base_logo, next_logo), (Some(base), Some(next)) if base != next)
    }
}

// 詳細の原文の行。詳細がなければ空で、中身のない詳細は空の行が 1 つ
fn lines_of(text: Option<&str>) -> Vec<&str> {
    text.map_or(Vec::new(), |text| text.split('\n').collect())
}

// 1 行目の全体を囲む太字 (マイルストーンの印) だけが違うか
fn only_the_milestone_differs(
    before: &OutlineNode,
    after: &OutlineNode,
    base_body: &str,
    next_body: &str,
) -> bool {
    match (before.milestone, after.milestone) {
        (false, true) => without_first_strong(next_body).as_deref() == Some(base_body),
        (true, false) => without_first_strong(base_body).as_deref() == Some(next_body),
        _ => false,
    }
}

// 頭の <strong> と、それを閉じるタグを外したもの
fn without_first_strong(body: &str) -> Option<String> {
    const OPEN: &str = "<strong>";
    const CLOSE: &str = "</strong>";
    let inside = body.strip_prefix(OPEN)?;
    let mut depth = 1;
    let mut from = 0;
    loop {
        let close = from + inside[from..].find(CLOSE)?;
        depth += inside[from..close].matches(OPEN).count();
        depth -= 1;
        if depth == 0 {
            let rest = &inside[close + CLOSE.len()..];
            return Some(format!("{}{rest}", &inside[..close]));
        }
        from = close + CLOSE.len();
    }
}

fn aliases_in(html: &str) -> IndexMap<String, usize> {
    let mut aliases = IndexMap::new();
    if html.contains(crate::parse::ICON_CLASS) {
        for token in tokens_of(html) {
            if let Token::Icon(alias) = token {
                *aliases.entry(alias).or_default() += 1;
            }
        }
    }
    aliases
}

fn tags_of(node: &OutlineNode) -> IndexMap<&str, IndexSet<&str>> {
    let mut tags: IndexMap<&str, IndexSet<&str>> = IndexMap::new();
    for tag in &node.tags {
        let values = tags.entry(tag.key.as_str()).or_default();
        values.extend(tag.values.iter().map(String::as_str));
    }
    tags
}

fn tag_changes(before: &OutlineNode, after: &OutlineNode) -> Vec<TagChange> {
    let (base, next) = (tags_of(before), tags_of(after));
    let without = |values: &IndexSet<&str>, others: Option<&IndexSet<&str>>| -> Vec<String> {
        (values.iter())
            .filter(|value| !others.is_some_and(|others| others.contains(*value)))
            .map(|value| (*value).to_string())
            .collect()
    };
    let mut changes = Vec::new();
    for (key, values) in &next {
        let others = base.get(key);
        let change = TagChange {
            key: (*key).to_string(),
            status: match others {
                Some(_) => ChangeStatus::Changed,
                None => ChangeStatus::Added,
            },
            added: without(values, others),
            removed: others.map_or_else(Vec::new, |others| without(others, Some(values))),
        };
        if others.is_none() || !change.added.is_empty() || !change.removed.is_empty() {
            changes.push(change);
        }
    }
    for (key, values) in &base {
        if !next.contains_key(key) {
            changes.push(TagChange {
                key: (*key).to_string(),
                status: ChangeStatus::Removed,
                added: Vec::new(),
                removed: without(values, None),
            });
        }
    }
    changes
}

// ---- 動いたか ----

// 前のノードごとの、動き方 (動いていないか、消えたか、入れ物なら None)
fn moves_of(base: &Reading<'_>, next: &Reading<'_>, pairing: &Pairing) -> Vec<Option<MoveKind>> {
    let mut moves = vec![None; base.tree.entries.len()];
    let mut stayed: HashMap<Option<usize>, Vec<(usize, usize)>> = HashMap::new();
    for (at, entry) in base.tree.entries.iter().enumerate() {
        let Some(after) = pairing.next_of[at].filter(|_| !entry.container) else {
            continue;
        };
        let same_parent = match (entry.parent, next.tree.entries[after].parent) {
            (None, None) => true,
            (Some(parent), Some(now)) => pairing.next_of[parent] == Some(now),
            _ => false,
        };
        if same_parent {
            stayed.entry(entry.parent).or_default().push((at, after));
        } else {
            moves[at] = Some(MoveKind::Reparent);
        }
    }
    // 同じ親の中では、後の順でも増えていく最長の並びを残ったものとし、外れたものだけを動いたとする
    for siblings in stayed.into_values() {
        let orders: Vec<usize> = siblings.iter().map(|pair| pair.1).collect();
        let mut kept = longest_increasing(&orders).into_iter().peekable();
        for (order, (at, _)) in siblings.into_iter().enumerate() {
            if kept.next_if_eq(&order).is_none() {
                moves[at] = Some(MoveKind::Reorder);
            }
        }
    }
    moves
}

// ---- 残像の場所 ----

// 後の図の中の場所。親と、直前の兄弟
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct Spot {
    parent: Option<NodeSide>,
    after: Option<NodeSide>,
}

fn side_of(side: Side, at: usize) -> NodeSide {
    NodeSide {
        side,
        id: id_of(at),
    }
}

// 後の図の木 (入れ物も含む)
struct Drawn {
    parents: Vec<Option<usize>>,
    // 同じ親の、1 つ前の兄弟
    previous: Vec<Option<usize>>,
}

impl Drawn {
    fn of(next: &Reading<'_>) -> Self {
        let parents: Vec<Option<usize>> = (next.tree.entries.iter())
            .map(|entry| entry.drawn_parent)
            .collect();
        let mut last: HashMap<Option<usize>, usize> = HashMap::new();
        let previous = (parents.iter().enumerate())
            .map(|(at, parent)| last.insert(*parent, at))
            .collect();
        Drawn { parents, previous }
    }

    // 今ある場所 (そのノードのすぐ手前)
    fn spot_of(&self, at: usize) -> Spot {
        Spot {
            parent: self.parents[at].map(|parent| side_of(Side::Next, parent)),
            after: self.previous[at].map(|previous| side_of(Side::Next, previous)),
        }
    }

    fn just_after(&self, at: usize) -> Spot {
        Spot {
            after: Some(side_of(Side::Next, at)),
            ..self.spot_of(at)
        }
    }

    // parent の直接の子のうち、at が入っているもの (at 自身のこともある)
    fn direct_child(&self, parent: Option<usize>, mut at: usize) -> usize {
        while self.parents[at] != parent {
            let Some(up) = self.parents[at] else {
                break;
            };
            at = up;
        }
        at
    }

    // before と after の両方が入っている一番内側のノードの直接の子のうち、before が入っているもの (before 自身のこともある)
    fn last_apart(&self, before: usize, after: usize) -> usize {
        if self.parents[before] == self.parents[after] {
            return before;
        }
        let above = |at: usize| std::iter::successors(Some(at), |&at| self.parents[at]);
        let around_after: HashSet<usize> = above(after).collect();
        above(before)
            .take_while(|at| !around_after.contains(at))
            .last()
            .unwrap_or(before)
    }
}

// 残像から見て一番近い、残った兄弟 (組になっていて、動いていないもの)
#[derive(Clone, Copy)]
struct Landmark {
    after: usize,
    // 残像とその間の残像が全部、残った兄弟と同じ所に続いていたか
    joined: bool,
}

// 前の Markdown で続いていた所。同じリストの項目どうしか、間にリストの項目のない、項目でないものどうしが同じになる
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Stretch {
    List(u32),
    Plain(usize),
}

// 残像ごとの場所
struct Ghosts {
    // 前のノードの添字ごと
    spots: HashMap<usize, Spot>,
    // 同じ場所に最後に置いた残像 (次の残像はその後ろに続ける)
    last: HashMap<Spot, NodeSide>,
    drawn: Drawn,
}

impl Ghosts {
    fn place(
        base: &Reading<'_>,
        next: &Reading<'_>,
        pairing: &Pairing,
        moves: &[Option<MoveKind>],
    ) -> Self {
        let entries = &base.tree.entries;
        let mut ghosts = Ghosts {
            spots: HashMap::new(),
            last: HashMap::new(),
            drawn: Drawn::of(next),
        };
        // 行を持たないルートの残像。題を出していたものは、最上位の並びの先頭に入れる
        if pairing.next_of[0].is_none() && entries[0].container {
            let top = Spot {
                parent: None,
                after: None,
            };
            if base.counted(0) {
                ghosts.put(0, top);
            } else {
                ghosts.spots.insert(0, top);
            }
        }
        for parent in std::iter::once(None).chain((0..entries.len()).map(Some)) {
            let children = base.tree.children(parent);
            if children.is_empty() {
                continue;
            }
            let stretches = stretches_of(base, children);
            let kept: Vec<Option<usize>> = (children.iter())
                .map(|&at| pairing.next_of[at].filter(|_| moves[at].is_none()))
                .collect();
            let family = Family::new(next, pairing, parent, &kept, &stretches);
            for (order, &at) in children.iter().enumerate() {
                // 消えた入れ物は、その最初の項目の手前に置く。線の端点のための場所なので、残像の並びには入れない。
                // 入れ物の中に入れ物が続くときは、外の入れ物も同じ場所になる
                let mut around = base.tree.container_of(at);
                while let Some(list) = around {
                    if pairing.next_of[list].is_none() && !ghosts.spots.contains_key(&list) {
                        let spot = family.outside_lists(&ghosts.drawn, order);
                        ghosts.spots.insert(list, spot);
                    }
                    around = base.tree.container_of(list);
                }
                if kept[order].is_none() {
                    let spot = family.spot(&ghosts.drawn, order);
                    ghosts.put(at, spot);
                }
            }
        }
        // 中に項目が 1 つもない入れ物は、後の親の先頭に置く
        for (at, entry) in entries.iter().enumerate() {
            if entry.container && pairing.next_of[at].is_none() && !ghosts.spots.contains_key(&at) {
                let spot = Spot {
                    parent: later_parent(next, pairing, entry.parent).1,
                    after: None,
                };
                ghosts.spots.insert(at, spot);
            }
        }
        ghosts
    }

    fn put(&mut self, at: usize, spot: Spot) {
        let ghost = side_of(Side::Base, at);
        let after = self.last.insert(spot, ghost);
        self.spots.insert(
            at,
            Spot {
                after: after.or(spot.after),
                ..spot
            },
        );
    }
}

fn stretches_of(base: &Reading<'_>, children: &[usize]) -> Vec<Stretch> {
    let mut lists_seen = 0;
    children
        .iter()
        .map(|&at| match base.tree.entries[at].list {
            Some(list) => {
                lists_seen += 1;
                Stretch::List(list)
            }
            None => Stretch::Plain(lists_seen),
        })
        .collect()
}

// 前の親 (None は「一番上」) の、後の親。残像でないときの後のノードの添字と、残像も含めたもの
fn later_parent(
    next: &Reading<'_>,
    pairing: &Pairing,
    base_parent: Option<usize>,
) -> (Option<usize>, Option<NodeSide>) {
    let drawn = match base_parent {
        None => next.tree.entries[0].container.then_some(0),
        Some(at) => pairing.next_of[at],
    };
    let parent = match (drawn, base_parent) {
        (Some(at), _) => Some(side_of(Side::Next, at)),
        (None, Some(at)) => Some(side_of(Side::Base, at)),
        (None, None) => None,
    };
    (drawn, parent)
}

// order の兄弟から見て、隣の兄弟の側で一番近い残った兄弟。marks は、隣の兄弟から見た同じもの
fn beside(
    kept: &[Option<usize>],
    stretches: &[Stretch],
    marks: &[Option<Landmark>],
    order: usize,
    neighbor: usize,
) -> Option<Landmark> {
    let same = stretches[order] == stretches[neighbor];
    match kept[neighbor] {
        Some(after) => Some(Landmark {
            after,
            joined: same,
        }),
        None => marks[neighbor].map(|mark| Landmark {
            joined: mark.joined && same,
            ..mark
        }),
    }
}

// 前の 1 つの親の下の、残った兄弟と、後の親
struct Family {
    // 後の親 (前の親の組の相手。消えていればその残像)
    parent: Option<NodeSide>,
    // 後の親が残像でないときの、後のノードの添字
    drawn_parent: Option<usize>,
    // 兄弟の添字ごとの、手前 (自分を除く) と、あと (自分を含む) で一番近い残った兄弟
    earlier: Vec<Option<Landmark>>,
    later: Vec<Option<Landmark>>,
}

impl Family {
    fn new(
        next: &Reading<'_>,
        pairing: &Pairing,
        base_parent: Option<usize>,
        kept: &[Option<usize>],
        stretches: &[Stretch],
    ) -> Self {
        let (drawn_parent, parent) = later_parent(next, pairing, base_parent);
        let mut earlier = vec![None; kept.len()];
        for order in 1..kept.len() {
            earlier[order] = beside(kept, stretches, &earlier, order, order - 1);
        }
        let mut later = vec![None; kept.len()];
        for order in (0..kept.len()).rev() {
            later[order] = match kept[order] {
                Some(after) => Some(Landmark {
                    after,
                    joined: true,
                }),
                None if order + 1 < kept.len() => beside(kept, stretches, &later, order, order + 1),
                None => None,
            };
        }
        Family {
            parent,
            drawn_parent,
            earlier,
            later,
        }
    }

    // 残像の場所。残った兄弟から同じリストの残像だけで続いていれば、そのそばに置く。続いていなければ、手前とあとの
    // 残った兄弟のあいだ、片方しかなければリストの外に置く。間に別のリストの残像があるのにそばへ置くと、残像どうしの順が逆になる
    fn spot(&self, drawn: &Drawn, order: usize) -> Spot {
        let (earlier, later) = (self.earlier[order], self.later[order]);
        if let Some(mark) = earlier.filter(|mark| mark.joined) {
            return drawn.just_after(mark.after);
        }
        if let Some(mark) = later.filter(|mark| mark.joined) {
            return drawn.spot_of(mark.after);
        }
        if let (Some(before), Some(after)) = (earlier, later) {
            return drawn.just_after(drawn.last_apart(before.after, after.after));
        }
        self.outside_lists(drawn, order)
    }

    // 後の親の直接の子の並びの中の場所 (残った兄弟の入っているリストの入れ物の、外)
    fn outside_lists(&self, drawn: &Drawn, order: usize) -> Spot {
        if let Some(mark) = self.earlier[order] {
            return drawn.just_after(drawn.direct_child(self.drawn_parent, mark.after));
        }
        if let Some(mark) = self.later[order] {
            return drawn.spot_of(drawn.direct_child(self.drawn_parent, mark.after));
        }
        Spot {
            parent: self.parent,
            after: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{HashMap, HashSet};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use serde_json::{Value, json};

    use super::*;
    use crate::diff::pairing::pair_nodes;
    use crate::diff::types::{
        ChangeKind, DiffInput, MoveKind, NodeRef, NodeSide, NodeStatus, Place, Side, Surface,
    };
    use crate::diff::{CONTENT_WORK, PAIRING_WORK};

    struct Compared<'i> {
        base: Arc<Reading<'i>>,
        next: Arc<Reading<'i>>,
        pairing: Pairing,
        changes: NodeChanges,
    }

    fn compared<'i>(base: &'i DiffInput, next: &'i DiffInput) -> Compared<'i> {
        let [base, next] = [base, next].map(|document| Arc::new(Reading::of(document)));
        compared_readings(base, next)
    }

    fn compared_readings<'i>(base: Arc<Reading<'i>>, next: Arc<Reading<'i>>) -> Compared<'i> {
        let pairing = pair_nodes(&base.tree, &next.tree, &mut Work::new(PAIRING_WORK));
        let changes = compare_nodes(&base, &next, &pairing, &mut Work::new(CONTENT_WORK));
        Compared {
            base,
            next,
            pairing,
            changes,
        }
    }

    fn input(source: &str) -> DiffInput {
        DiffInput {
            source: source.to_string(),
            ..DiffInput::default()
        }
    }

    fn markdag(body: &str) -> String {
        format!("---\nmarkdag:\n---\n{body}")
    }

    // 後のノードごとの変化。画面に出る場所が node のほかは @ のあとに書く。足したノードは +、動いたノードは ↪ を付ける
    fn changes_of(base: &DiffInput, next: &DiffInput) -> Vec<String> {
        let compared = compared(base, next);
        (compared.changes.nodes.iter())
            .map(|node| {
                let changes: Vec<String> = (node.changes.iter())
                    .map(|change| {
                        let kind = json!(change.kind).as_str().unwrap_or_default().to_string();
                        match change.surface {
                            Surface::Node => kind,
                            other => {
                                format!("{kind}@{}", json!(other).as_str().unwrap_or_default())
                            }
                        }
                    })
                    .collect();
                let mark = match (node.status, node.moved.as_ref().map(|moved| moved.kind)) {
                    (NodeStatus::Added, None) => "+",
                    (NodeStatus::Changed, None) => "",
                    (NodeStatus::Moved, Some(MoveKind::Reparent)) => "↪",
                    (NodeStatus::Moved, Some(MoveKind::Reorder)) => "↕",
                    other => panic!("{other:?}"),
                };
                format!("{mark}{} {}", node.label, changes.join(" "))
                    .trim()
                    .to_string()
            })
            .collect()
    }

    fn changes(base: &str, next: &str) -> Vec<String> {
        changes_of(&input(base), &input(next))
    }

    // 1 つだけ変わったノードの JSON
    fn only(base: &DiffInput, next: &DiffInput) -> Value {
        let compared = compared(base, next);
        assert_eq!(
            compared.changes.nodes.len(),
            1,
            "{:?}",
            compared.changes.nodes
        );
        serde_json::to_value(&compared.changes.nodes[0]).expect("JSON にできる")
    }

    // ---- 後の図に、残像を場所のとおりに差し込んだもの ----

    #[derive(Clone, Copy, PartialEq, Eq, Hash)]
    struct Spot {
        parent: Option<NodeSide>,
        after: Option<NodeSide>,
    }

    fn spot(place: &Place) -> Spot {
        Spot {
            parent: place.parent.as_ref().map(NodeRef::node),
            after: place.after.as_ref().map(NodeRef::node),
        }
    }

    struct Picture<'c, 'i> {
        compared: &'c Compared<'i>,
        ghosts: HashMap<Spot, NodeSide>,
    }

    impl<'c, 'i> Picture<'c, 'i> {
        // 同じ場所を持つ残像が 2 つないことも見る
        fn of(compared: &'c Compared<'i>) -> Self {
            let mut ghosts = HashMap::new();
            let removed = (compared.changes.removed.iter())
                .filter(|node| node.counted)
                .map(|node| (spot(&node.at), node.base_id));
            let moved = (compared.changes.nodes.iter())
                .filter_map(|node| Some((spot(&node.moved.as_ref()?.from), node.base_id?)));
            for (spot, id) in removed.chain(moved) {
                let ghost = NodeSide {
                    side: Side::Base,
                    id,
                };
                assert!(
                    ghosts.insert(spot, ghost).is_none(),
                    "同じ場所の残像が 2 つある"
                );
            }
            Picture { compared, ghosts }
        }

        fn drawn(&self, parent: Option<NodeSide>) -> Vec<NodeSide> {
            let entries = &self.compared.next.tree.entries;
            let mut real = (0..entries.len())
                .filter(|&at| match parent {
                    None => entries[at].drawn_parent.is_none(),
                    Some(NodeSide {
                        side: Side::Base, ..
                    }) => false,
                    Some(NodeSide { id, .. }) => entries[at].drawn_parent == Some(id as usize - 1),
                })
                .map(|at| NodeSide {
                    side: Side::Next,
                    id: at as u32 + 1,
                });
            let mut order = Vec::new();
            let mut after = None;
            loop {
                while let Some(ghost) = self.ghosts.get(&Spot { parent, after }) {
                    order.push(*ghost);
                    after = Some(*ghost);
                }
                let Some(node) = real.next() else {
                    return order;
                };
                order.push(node);
                after = Some(node);
            }
        }

        // 子は [ ]、入れ物は ( ) で囲む。消えたノードは -、動いたノードの元の場所は ~ を付ける
        fn text(&self, parent: Option<NodeSide>) -> String {
            let words: Vec<String> = (self.drawn(parent).into_iter())
                .map(|node| {
                    let inside = self.text(Some(node));
                    let at = node.id as usize - 1;
                    let (tree, mark) = match node.side {
                        Side::Next => (&self.compared.next.tree, ""),
                        Side::Base if self.compared.pairing.next_of[at].is_some() => {
                            (&self.compared.base.tree, "~")
                        }
                        Side::Base => (&self.compared.base.tree, "-"),
                    };
                    let entry = &tree.entries[at];
                    if entry.container {
                        return format!("{mark}{}({inside})", entry.shape.name.text);
                    }
                    let children = if inside.is_empty() {
                        String::new()
                    } else {
                        format!("[{inside}]")
                    };
                    format!("{mark}{}{children}", entry.shape.name.text)
                })
                .collect();
            words.join(" ")
        }

        // 入れ物を外した子の並び
        fn flat(&self, parent: Option<NodeSide>) -> Vec<NodeSide> {
            let mut order = Vec::new();
            for node in self.drawn(parent) {
                let container = node.side == Side::Next
                    && self.compared.next.tree.entries[node.id as usize - 1].container;
                if container {
                    order.extend(self.flat(Some(node)));
                } else {
                    order.push(node);
                }
            }
            order
        }
    }

    fn picture(base: &str, next: &str) -> String {
        let (base, next) = (input(base), input(next));
        let compared = compared(&base, &next);
        assert_reads_back(&compared);
        Picture::of(&compared).text(None)
    }

    // 残像の場所と件数の、いつも成り立つこと
    fn assert_reads_back(compared: &Compared<'_>) {
        let Compared {
            base,
            next,
            pairing,
            changes,
        } = compared;
        let count = |wanted: NodeStatus| {
            changes
                .nodes
                .iter()
                .filter(|node| node.status == wanted)
                .count()
        };
        assert_eq!(
            base.tree.entries.len(),
            changes.matches.len() + changes.removed.len()
        );
        assert_eq!(
            next.tree.entries.len(),
            changes.matches.len() + count(NodeStatus::Added)
        );
        assert!(changes.matches.is_sorted_by_key(|pair| pair.1));
        assert!(changes.nodes.is_sorted_by_key(|node| node.id));
        assert!(changes.removed.is_sorted_by_key(|node| node.base_id));
        let counted = |wanted: NodeStatus| {
            (changes.nodes.iter())
                .filter(|node| node.status == wanted && node.counted)
                .count() as u32
        };
        assert_eq!(changes.summary.added, counted(NodeStatus::Added));
        assert_eq!(changes.summary.changed, counted(NodeStatus::Changed));
        assert_eq!(changes.summary.moved, counted(NodeStatus::Moved));
        let removed = changes.removed.iter().filter(|node| node.counted).count();
        assert_eq!(changes.summary.removed, removed as u32);

        let picture = Picture::of(compared);
        // 全部の残像が、図のどこかに 1 回だけ出る
        let mut seen = HashSet::new();
        let mut pending = vec![None];
        while let Some(parent) = pending.pop() {
            for node in picture.drawn(parent) {
                assert!(seen.insert(node));
                pending.push(Some(node));
            }
        }
        for ghost in picture.ghosts.values() {
            assert!(seen.contains(ghost), "{ghost:?}");
        }
        // 件数に入れない入れ物の残像も、直前の兄弟は同じ親の子
        for node in changes.removed.iter().filter(|node| !node.counted) {
            if let Spot {
                parent,
                after: Some(after),
            } = spot(&node.at)
            {
                assert_eq!(after.side, Side::Next);
                let drawn = next.tree.entries[after.id as usize - 1].drawn_parent;
                let drawn = drawn.map(|at| side_of(Side::Next, at));
                assert_eq!(drawn, parent);
            }
        }
        // 前に同じ親の下にあったものは、前の順のまま読める
        let moved: HashSet<u32> = (changes.nodes.iter())
            .filter(|node| node.moved.is_some())
            .filter_map(|node| node.base_id)
            .collect();
        let parents = std::iter::once(None).chain((0..base.tree.entries.len()).map(Some));
        for parent in parents {
            let shown_parent = parent.map(|at| match pairing.next_of[at] {
                Some(after) => NodeSide {
                    side: Side::Next,
                    id: after as u32 + 1,
                },
                None => NodeSide {
                    side: Side::Base,
                    id: at as u32 + 1,
                },
            });
            let expected: Vec<NodeSide> = (base.tree.children(parent).iter())
                .map(|&at| match pairing.next_of[at] {
                    Some(after) if !moved.contains(&(at as u32 + 1)) => NodeSide {
                        side: Side::Next,
                        id: after as u32 + 1,
                    },
                    _ => NodeSide {
                        side: Side::Base,
                        id: at as u32 + 1,
                    },
                })
                .collect();
            let wanted: HashSet<NodeSide> = expected.iter().copied().collect();
            // 最上位は、題を出していたルートの残像と、後のルートの入れ物の中が続けて並ぶ
            let mut shown = picture.flat(shown_parent);
            shown.retain(|node| wanted.contains(node));
            assert_eq!(shown, expected, "{}", picture.text(None));
        }
    }

    // ---- 変化の種類 ----

    #[test]
    fn each_kind_of_change_is_reported_alone() {
        let document = |body: &str| {
            format!(
                "---\nmarkdag:\n    icons:\n        gh: logos:github\n        aws: logos:aws\n---\n# R\n\n- 前\n{body}\n- 後\n"
            )
        };
        for (base, next, expected) in [
            ("- a", "- a", ""),
            ("- a", "- a b", "a b content"),
            ("- a", "- a\n\n  続き", "a content"),
            ("- a b", "- a **b**", "a b format"),
            ("- [a](x)", "- [a](y)", "a format"),
            ("- a\n    > d", "- a\n    > e", "a details@details"),
            ("- a", "- a\n    > e", "a details@details"),
            ("- a\n    > d", "- a", "a details@details"),
            ("- a #k:v", "- a #k:w", "a tag@tags"),
            ("- a", "- a #k", "a tag@tags"),
            ("- [ ] a", "- [x] a", "a task"),
            ("- a", "- [ ] a", "a task"),
            ("- [/] a", "- a", "a task"),
            ("- a", "- **a**", "a milestone"),
            ("- **a**", "- a", "a milestone"),
            ("- a b", "- **a *b***", "a b format milestone"),
            ("- a %ui", "- a %api", "a group"),
            ("- a $p", "- a $q", "a ref-id@none"),
            ("- a", "- a $q", "a ref-id@none"),
            ("- a :gh:", "- a", "a content icon"),
            ("- a :gh:", "- a :aws:", "a content icon"),
            (
                "- a\n    > :gh:",
                "- a\n    > :aws:",
                "a details@details icon@details",
            ),
            ("- a", "- a <!-- markdag: fold -->", "a fold@none"),
            ("- a #k:v #m:w", "- a #m:w #k:v", ""),
            ("- a #k:v,w", "- a #k:w,v", ""),
            ("- a %ui %api", "- a %api %ui", ""),
            ("- a\n    > d", "- a\n\n    > d", ""),
        ] {
            let expected: Vec<&str> = [expected]
                .into_iter()
                .filter(|text| !text.is_empty())
                .collect();
            assert_eq!(
                changes(&document(base), &document(next)),
                expected,
                "{base} → {next}"
            );
        }
    }

    #[test]
    fn a_task_a_detail_or_a_number_alone_does_not_touch_the_content() {
        let forms: [fn(&str, &str) -> String; 4] = [
            |mark, detail| format!("- {mark}a{detail}\n- b\n"),
            |mark, detail| format!("1. {mark}a{detail}\n2. b\n"),
            |mark, detail| format!("- {mark}a{detail}\n\n- b\n"),
            |mark, detail| format!("## {mark}a{}\n\n## b\n", detail.replace("    ", "")),
        ];
        for form in forms {
            let document =
                |mark: &str, detail: &str| markdag(&format!("# R\n\n{}", form(mark, detail)));
            let marks = ["", "[ ] ", "[/] ", "[x] ", "[-] "];
            for (from, to) in marks.iter().flat_map(|from| marks.map(|to| (from, to))) {
                let expected: &[&str] = if *from == to { &[] } else { &["a task"] };
                assert_eq!(
                    changes(&document(from, ""), &document(to, "")),
                    expected,
                    "{from}→{to}"
                );
            }
            for mark in marks {
                assert_eq!(
                    changes(&document(mark, ""), &document(mark, "\n    > d")),
                    ["a details@details"]
                );
            }
        }
    }

    #[test]
    fn a_change_does_not_spread_to_other_nodes() {
        // 番号のずれ
        assert_eq!(
            changes(
                "# R\n\n1. a\n2. b\n3. c\n",
                "# R\n\n1. a\n2. n\n3. b\n4. c\n"
            ),
            ["+n"]
        );
        assert_eq!(
            changes(
                "# R\n\n1. a\n\n2. b\n\n3. c\n",
                "# R\n\n5. a\n\n6. b\n\n7. c\n"
            ),
            Vec::<String>::new()
        );
        // 親のグループ
        let grouped = |group: &str| markdag(&format!("# R\n\n## A %{group}\n\n- a\n    - b\n"));
        assert_eq!(changes(&grouped("ui"), &grouped("api")), ["A group"]);
        // グループの定義
        let defined = |color: &str| {
            format!(
                "---\nmarkdag:\n    groups:\n        ui:\n            label: {color}\n            color: '{color}'\n---\n# R\n\n- a %ui\n"
            )
        };
        assert_eq!(
            changes(&defined("#111111"), &defined("#222222")),
            Vec::<String>::new()
        );
        // 枝ごとの移動
        assert_eq!(
            changes(
                "# R\n\n## A\n\n- a\n    - b\n        - c\n- d\n\n## B\n\n- e\n",
                "# R\n\n## A\n\n- d\n\n## B\n\n- e\n- a\n    - b\n        - c\n"
            ),
            ["↪a"]
        );
        // 改行の種類、箇条書きの記号、字下げ
        assert_eq!(
            changes(
                "# R\n\n- a\n  - b\n    > d\n",
                "# R\r\n\r\n* a\r\n    * b\r\n        > d\r\n"
            ),
            Vec::<String>::new()
        );
        // 見出しの段数
        assert_eq!(
            changes("# R\n\n## A\n\n- a\n", "# R\n\n### A\n\n- a\n"),
            Vec::<String>::new()
        );
    }

    #[test]
    fn node_kinds_and_values() {
        let one = |base: &str, next: &str| {
            only(
                &input(&markdag(&format!("# R\n\n{base}\n"))),
                &input(&markdag(&format!("# R\n\n{next}\n"))),
            )
        };
        let node = one("- a $p", "## a $p");
        assert_eq!(node["nodeKind"], json!({ "from": "item", "to": "heading" }));
        assert_eq!(
            node["changes"],
            json!([{ "kind": "node-kind", "surface": "none" }])
        );
        assert_eq!(
            one("- [ ] a", "- [x] a"),
            json!({
                "id": 2, "baseId": 2, "line": 6, "label": "a", "kind": "item", "counted": true,
                "status": "changed", "match": "exact",
                "changes": [{ "kind": "task", "surface": "node" }],
                "task": { "from": "todo", "to": "done" },
            })
        );
        assert_eq!(
            one("- a", "- [ ] a")["task"],
            json!({ "from": null, "to": "todo" })
        );
        assert_eq!(
            one("- a", "- a $q")["refId"],
            json!({ "from": null, "to": "q" })
        );
        assert_eq!(
            one("- a", "- **a**")["milestone"],
            json!({ "from": false, "to": true })
        );
        assert_eq!(
            one(
                "- a <!-- markdag: fold -->",
                "- a <!-- markdag: foldAll -->"
            )["fold"],
            json!({ "from": 1, "to": 2 })
        );
        assert_eq!(
            one("- a b", "- a **b**")["format"],
            json!({ "from": "a b", "to": "a <strong>b</strong>" })
        );
        assert_eq!(
            one("- a #k:v,w #old #same:1", "- a #same:1 #k:w,x #new:y")["tags"],
            json!([
                { "key": "k", "status": "changed", "added": ["x"], "removed": ["v"] },
                { "key": "new", "status": "added", "added": ["y"], "removed": [] },
                { "key": "old", "status": "removed", "added": [], "removed": [] },
            ])
        );
        let details = one(
            "- a\n    > 一行目\n    > 二行目",
            "- a\n    > 一行目\n    > **三**行目",
        );
        assert_eq!(
            details["details"]["lines"],
            json!([
                { "op": "equal", "text": "一行目" },
                { "op": "delete", "text": "二行目" },
                { "op": "insert", "text": "**三**行目" },
            ])
        );
        assert_eq!(
            details["details"]["content"]["parts"],
            json!([
                { "kind": "open", "op": "equal", "of": "block" },
                { "kind": "text", "op": "equal", "text": "一行目" },
                { "kind": "break", "op": "equal" },
                { "kind": "text", "op": "delete", "text": "二" },
                { "kind": "text", "op": "insert", "text": "三" },
                { "kind": "text", "op": "equal", "text": "行目" },
                { "kind": "close", "op": "equal", "of": "block" },
            ])
        );
        // 前の \r だけの改行でも、詳細の行を取り違えない
        let carriage = one(
            "- z\r- a\n    > 一\n    > 二",
            "- z\n- a\n    > 一\n    > 三",
        );
        assert_eq!(
            carriage["details"]["lines"][1],
            json!({ "op": "delete", "text": "二" })
        );
        // 名前のないノードは、label を空にする
        assert_eq!(one("```\nx\ny\n```", "```\nx\nz\n```")["label"], json!(""));
    }

    #[test]
    fn groups_are_own_or_effective() {
        let members = |member: &str, body: &str| {
            input(&format!(
                "---\nmarkdag:\n    groups:\n        ui:\n            members: [{member}]\n---\n# R\n\n{body}"
            ))
        };
        let body = "## A\n\n- a\n\n## B\n\n- b\n";
        assert_eq!(
            changes_of(&members("A", body), &members("B", body)),
            ["A group", "B group"]
        );
        // 本文の %名前 を members に書き換えただけ
        assert_eq!(
            changes_of(
                &members("", "## A %ui\n\n- a\n"),
                &members("A", "## A\n\n- a\n")
            ),
            Vec::<String>::new()
        );
        // 親から受け継いでいるグループを、自分にも書いた
        let node = only(
            &input(&markdag("# R\n\n## A %ui\n\n- a\n")),
            &input(&markdag("# R\n\n## A %ui\n\n- a %ui\n")),
        );
        assert_eq!(
            node["changes"],
            json!([{ "kind": "group", "surface": "none" }])
        );
        assert_eq!(
            node["groups"],
            json!({
                "own": { "added": ["ui"], "removed": [] },
                "effective": { "added": [], "removed": [] },
            })
        );
        // ほかの理由で変わったノードには、受け継いだ分の変化も書く
        let (base, next) = (
            input(&markdag("# R\n\n## A %ui\n\n- [ ] a\n- b\n")),
            input(&markdag("# R\n\n## A %api\n\n- [x] a\n- b\n")),
        );
        let compared = compared(&base, &next);
        let node = serde_json::to_value(&compared.changes.nodes[1]).expect("JSON にできる");
        assert_eq!(
            node["changes"],
            json!([{ "kind": "task", "surface": "node" }])
        );
        assert_eq!(
            node["groups"],
            json!({
                "own": { "added": [], "removed": [] },
                "effective": { "added": ["api"], "removed": ["ui"] },
            })
        );
        assert_eq!(compared.changes.nodes.len(), 2);
    }

    #[test]
    fn icons_change_with_their_definition_and_their_file() {
        let document = |icons: &str, keys: &str, svg: &str| DiffInput {
            source: format!(
                "---\nmarkdag:\n    icons:\n        {icons}\n    tags:\n        keys:\n            cloud: {{ {keys} }}\n---\n# R\n\n- a :gh:\n    > :gh:\n- b #cloud:aws\n- c\n"
            ),
            logos: Some(
                [("./own.svg".to_string(), svg.to_string())]
                    .into_iter()
                    .collect(),
            ),
            ..DiffInput::default()
        };
        let base = document(
            "{ gh: logos:github, own: ./own.svg }",
            "icons: { aws: own }",
            "<svg/>",
        );
        assert_eq!(
            changes_of(
                &base,
                &document(
                    "{ gh: logos:git, own: ./own.svg }",
                    "icons: { aws: own }",
                    "<svg/>"
                )
            ),
            ["a icon icon@details"]
        );
        assert_eq!(
            changes_of(
                &base,
                &document(
                    "{ gh: logos:github, own: ./own.svg }",
                    "icons: { aws: own }",
                    "<svg></svg>"
                )
            ),
            ["b icon@tags"]
        );
        let icons = |next: &DiffInput| only(&base, next)["icons"].clone();
        // タグの値に付いていたロゴが、キーのほうに付いた。付く所ごとに比べる
        assert_eq!(
            icons(&document(
                "{ gh: logos:github, own: ./own.svg }",
                "icons: { aws: gh }, icon: own",
                "<svg/>"
            )),
            json!([{ "surface": "tags", "added": ["own", "gh"], "removed": ["own"], "redefined": [] }])
        );
        assert_eq!(
            icons(&document(
                "{ gh: logos:github, own: ./own.svg }",
                "icons: { aws: gh }",
                "<svg/>"
            )),
            json!([{ "surface": "tags", "added": ["gh"], "removed": ["own"], "redefined": [] }])
        );
        assert_eq!(
            icons(&document(
                "{ gh: logos:github, own: ./own.svg }",
                "icons: { aws: own }",
                "<svg id='x'/>"
            )),
            json!([{ "surface": "tags", "added": [], "removed": [], "redefined": ["own"] }])
        );
        // 片方の SVG が渡されていない (読めなかった) だけなら、変わったかは分からないので変化にしない
        let mut unread = document(
            "{ gh: logos:github, own: ./own.svg }",
            "icons: { aws: own }",
            "",
        );
        for logos in [None, Some(IndexMap::new())] {
            unread.logos = logos;
            assert_eq!(changes_of(&base, &unread), Vec::<String>::new());
            assert_eq!(changes_of(&unread, &base), Vec::<String>::new());
        }
        // 使っていない alias の定義は、ノードの変化にしない
        assert_eq!(
            changes_of(
                &base,
                &document(
                    "{ gh: logos:github, own: ./own.svg, x: logos:x }",
                    "icons: { aws: own }",
                    "<svg/>"
                )
            ),
            Vec::<String>::new()
        );
    }

    // ---- 場所 ----

    #[test]
    fn removed_nodes_stay_next_to_their_siblings() {
        assert_eq!(
            picture("# R\n\n- a\n- b\n- c\n- d\n", "# R\n\n- a\n- d\n"),
            "R[a -b -c d]"
        );
        assert_eq!(
            picture(
                "# R\n\n- a\n- b\n- c\n- d\n- e\n- f\n",
                "# R\n\n- a\n- b\n\n1. e\n2. f\n"
            ),
            "R[(a b -c -d) (e f)]"
        );
        assert_eq!(
            picture(
                "# R\n\n- a\n- b\n    - x\n    - y\n- c\n",
                "# R\n\n- a\n- c\n"
            ),
            "R[a -b[-x -y] c]"
        );
        assert_eq!(
            picture("# R\n\n- a\n- b\n    - x\n    - y\n", "# R\n\n- a\n- x\n"),
            "R[a -b[~x -y] x]"
        );
        assert_eq!(picture("# R\n\n- a\n- b\n", "# R\n\n- b\n"), "R[-a b]");
        let base = "# R\n\n## P\n\n- a\n- b\n- c\n\n## Q\n\n- d\n";
        assert_eq!(
            picture(base, "# R\n\n## P\n\n- c\n\n## Q\n\n- d\n- b\n"),
            "R[P[-a ~b c] Q[d b]]"
        );
        assert_eq!(
            picture(
                "# R\n\n## P\n\n- a\n- b\n\n## Q\n\n- d\n",
                "# R\n\n## P\n\n## Q\n\n- d\n- b\n"
            ),
            "R[P[-a ~b] Q[d b]]"
        );
        assert_eq!(picture("# A\n\n## x\n\n# B\n", "# B\n"), "-A[-x] B");
        assert_eq!(picture("# A\n\n- x\n", "- x\n"), "-A[~x] x");
        assert_eq!(picture("# A\n\n- x\n", ""), "(-A[-x])");
    }

    #[test]
    fn removed_items_stay_in_their_own_list() {
        let lists = |lists: &[(&str, &[&str])]| -> String {
            let mut body = "# R\n".to_string();
            for (mark, items) in lists {
                body.push('\n');
                for (at, item) in items.iter().enumerate() {
                    let mark = if *mark == "1." {
                        format!("{}.", at + 1)
                    } else {
                        (*mark).to_string()
                    };
                    body.push_str(&format!("{mark} {item}\n"));
                }
            }
            body
        };
        type Lists<'a> = &'a [(&'a str, &'a [&'a str])];
        let cases: &[(Lists<'_>, Lists<'_>, &str)] = &[
            // 番号付きの先頭だけが消えた
            (
                &[("-", &["a", "b"]), ("1.", &["x", "y", "z"])],
                &[("-", &["a", "b"]), ("1.", &["y", "z"])],
                "R[(a b) (-x y z)]",
            ),
            // 番号付きが丸ごと別のリストに替わった
            (
                &[("-", &["a", "b"]), ("1.", &["x", "y"])],
                &[("-", &["a", "b"]), ("1.", &["p", "q"])],
                "R[(a b) -x -y (p q)]",
            ),
            // 2 つのリストが 1 つになって途中が消えた
            (
                &[("-", &["a", "b"]), ("1.", &["x", "y"])],
                &[("-", &["a", "y"])],
                "R[a -b -x y]",
            ),
            (
                &[("-", &["a", "b", "c", "d"]), ("1.", &["x", "y", "z"])],
                &[("-", &["a", "b", "c", "d", "z"]), ("1.", &["u", "v"])],
                "R[(a b c d -x -y z) (u v)]",
            ),
            // 3 つのリストの真ん中が消えて前後が 1 つになった
            (
                &[("-", &["a", "b"]), ("1.", &["x", "y"]), ("-", &["c", "d"])],
                &[("-", &["a", "b", "c", "d"]), ("1.", &["u", "v"])],
                "R[(a b -x -y c d) (u v)]",
            ),
            (
                &[("-", &["a"]), ("1.", &["x", "y"]), ("-", &["z"])],
                &[("-", &["a", "b"]), ("1.", &["u", "v"])],
                "R[(a b) -x -y -z (u v)]",
            ),
            // 項目が 1 つずつのリスト
            (
                &[("-", &["a"]), ("1.", &["x"]), ("-", &["z"])],
                &[("-", &["a", "b"]), ("1.", &["u", "v"])],
                "R[(a b) -x -z (u v)]",
            ),
            (
                &[("-", &["a"]), ("1.", &["x"])],
                &[("-", &["a", "b"]), ("1.", &["u", "v"])],
                "R[(a b) -x (u v)]",
            ),
            // 2 つのリストの順を入れ替えた
            (
                &[("-", &["a", "b"]), ("1.", &["x", "y"])],
                &[("1.", &["x", "y"]), ("-", &["a", "b"])],
                "R[~a ~b (x y) (a b)]",
            ),
        ];
        for (base, next, expected) in cases {
            assert_eq!(picture(&lists(base), &lists(next)), *expected);
        }
        // リストごと別の親へ動いて 1 つ消えた
        assert_eq!(
            picture(
                "# R\n\n## P\n\n- a\n- b\n- c\n\n1. m\n2. n\n\n## Q\n",
                "# R\n\n## P\n\n1. m\n2. n\n\n## Q\n\n- a\n- c\n"
            ),
            "R[P[~a -b ~c m n] Q[a c]]"
        );
    }

    #[test]
    fn moves_say_where_from_and_where_to() {
        let (base, next) = (
            input("# R\n\n- a\n- b\n- c\n"),
            input("# R\n\n- c\n- a\n- b\n"),
        );
        let node = only(&base, &next);
        assert_eq!(
            node["move"],
            json!({
                "kind": "reorder",
                "from": {
                    "parent": { "side": "next", "id": 1, "label": "R" },
                    "after": { "side": "next", "id": 4, "label": "b" },
                },
                "to": { "parent": { "side": "next", "id": 1, "label": "R" }, "after": null },
            })
        );
        assert_eq!(
            (&node["status"], &node["changes"]),
            (&json!("moved"), &json!([]))
        );
        // 同じ名前で $id の違う兄弟を逆の順にする
        assert_eq!(
            changes(
                &markdag("# R\n\n- a $x\n- a $y\n- a $z\n"),
                &markdag("# R\n\n- a $z\n- a $y\n- a $x\n")
            ),
            ["↕a", "↕a"]
        );
        // 動いて中身も変わった
        assert_eq!(
            changes(
                "# R\n\n## A\n\n- [ ] a\n- b\n\n## B\n",
                "# R\n\n## A\n\n- b\n\n## B\n\n- [x] a\n"
            ),
            ["↪a task"]
        );
        // 移動先がリストの入れ物の中
        let (base, next) = (
            input("# R\n\n## A\n\n- a\n- b\n\n## B\n\n- p\n- q\n\n1. x\n2. y\n"),
            input("# R\n\n## A\n\n- b\n\n## B\n\n- p\n- a\n- q\n\n1. x\n2. y\n"),
        );
        assert_eq!(
            only(&base, &next)["move"]["to"],
            json!({
                "parent": { "side": "next", "id": 5, "label": "" },
                "after": { "side": "next", "id": 6, "label": "p" },
            })
        );
    }

    #[test]
    fn containers_count_only_when_they_have_a_text() {
        let titled = |body: &str| format!("---\ntitle: 題\n---\n{body}");
        let (one, two) = ("# A\n\n- a\n", "# A\n\n- a\n\n# B\n");
        let summary = |base: &str, next: &str| {
            let (base, next) = (input(base), input(next));
            let compared = compared(&base, &next);
            assert_reads_back(&compared);
            let DiffSummary {
                added,
                removed,
                changed,
                moved,
                ..
            } = compared.changes.summary;
            (added, removed, changed, moved)
        };
        assert_eq!(summary(&titled(one), &titled(two)), (2, 0, 0, 0));
        assert_eq!(changes(&titled(one), &titled(two)), ["+題", "+B"]);
        assert_eq!(summary(&titled(two), &titled(one)), (0, 2, 0, 0));
        assert_eq!(picture(&titled(two), &titled(one)), "-題() A[a] -B");
        assert_eq!(summary(one, two), (1, 0, 0, 0));
        assert_eq!(summary(two, one), (0, 1, 0, 0));
        assert_eq!(summary("", &titled("")), (0, 0, 1, 0));
        assert_eq!(summary(&titled(""), ""), (0, 0, 1, 0));

        // 名前のない入れ物は、場所だけを持つ
        let (base, next) = (
            input("# R\n\n- a\n- b\n\n1. x\n2. y\n"),
            input("# R\n\n- a\n- b\n\n```\nc\n```\n"),
        );
        let compared = compared(&base, &next);
        assert_reads_back(&compared);
        let removed = serde_json::to_value(&compared.changes.removed).expect("JSON にできる");
        let list = (removed.as_array().into_iter().flatten())
            .find(|node| node["kind"] == "list" && node["line"] == 6)
            .expect("消えた入れ物がある");
        assert_eq!(list["counted"], json!(false));
        assert_eq!(list["label"], json!(""));
        assert_eq!(
            list["at"]["parent"],
            json!({ "side": "next", "id": 1, "label": "R" })
        );
        assert!(compared.changes.nodes.iter().all(|node| {
            node.counted || (node.kind == crate::types::NodeKind::List && node.label.is_empty())
        }));
    }

    #[test]
    fn removed_nodes_carry_their_line_and_kind() {
        let (base, next) = (input("# R\n\n- a\n- b\n    - c\n"), input("# R\n\n- a\n"));
        let removed = serde_json::to_value(&compared(&base, &next).changes.removed);
        assert_eq!(
            removed.expect("JSON にできる"),
            json!([
                {
                    "baseId": 3, "line": 4, "label": "b", "kind": "item", "counted": true,
                    "at": {
                        "parent": { "side": "next", "id": 1, "label": "R" },
                        "after": { "side": "next", "id": 2, "label": "a" },
                    },
                },
                {
                    "baseId": 4, "line": 5, "label": "c", "kind": "item", "counted": true,
                    "at": { "parent": { "side": "base", "id": 3, "label": "b" }, "after": null },
                },
            ])
        );
    }

    #[test]
    fn the_example_counts_match_the_plan() {
        let directory =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/diff");
        let read =
            |name: &str| input(&std::fs::read_to_string(directory.join(name)).expect("読める"));
        let (base, next) = (read("before.md"), read("after.md"));
        let compared = compared(&base, &next);
        assert_reads_back(&compared);
        let DiffSummary {
            added,
            removed,
            changed,
            moved,
            ..
        } = compared.changes.summary;
        assert_eq!((added, removed, changed, moved), (1, 1, 3, 0));
    }

    fn numbers(seed: u64) -> impl FnMut(usize) -> usize {
        let mut state = seed;
        move |limit| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((state >> 33) as usize) % limit
        }
    }

    #[test]
    fn ghosts_read_back_in_the_order_before() {
        // リストと見出しの混ざったドキュメントの行を、消す・足す・入れ替える・書き換える
        let mut random = numbers(5);
        for round in 0..3000 {
            let len = random(14) + 2;
            let mut lines: Vec<String> = (0..len)
                .map(|at| {
                    let mark = ["## ", "- ", "- ", "    - ", "1. ", "1. ", "* ", "# "][random(8)];
                    let name = ["甲", "乙", "丙", "丁", "戊"][random(5)];
                    format!(
                        "{mark}{name}{}",
                        if round % 2 == 0 {
                            at.to_string()
                        } else {
                            String::new()
                        }
                    )
                })
                .collect();
            let title = ["", "---\ntitle: 題\n---\n"][random(2)];
            let base = input(&format!("{title}{}\n", lines.join("\n")));
            for _ in 0..=random(6) {
                let (at, to) = (random(lines.len()), random(lines.len()));
                match random(8) {
                    // リストを、記号を変えた所で 2 つに分ける
                    5 => {
                        for line in &mut lines[at..] {
                            *line = line.replacen("- ", "* ", 1);
                        }
                    }
                    // 続く行を、名前のない項目で包む
                    6 => {
                        let end = lines.len().min(at + 1 + random(3));
                        for line in &mut lines[at..end] {
                            line.insert_str(0, "  ");
                        }
                        lines.insert(at, "-".to_string());
                    }
                    // 名前のない項目の包みを外す
                    7 if lines.len() > 1 => {
                        let Some(wrap) = lines.iter().position(|line| line == "-") else {
                            continue;
                        };
                        lines.remove(wrap);
                        for line in &mut lines[wrap..] {
                            let Some(inside) = line.strip_prefix("  ") else {
                                break;
                            };
                            *line = inside.to_string();
                        }
                    }
                    0 | 1 if lines.len() > 1 => {
                        lines.remove(at);
                    }
                    2 => lines.insert(at, ["- 新", "1. 新", "## 新"][random(3)].to_string()),
                    3 => lines.swap(at, to),
                    _ => lines[at].push('x'),
                }
            }
            let next = input(&format!("{title}{}\n", lines.join("\n")));
            assert_reads_back(&compared(&base, &next));
        }
    }

    // 消えた項目が続き、間に別のリストの項目があっても、残像は前の順のまま並ぶ
    #[test]
    fn ghosts_from_different_lists_keep_their_order() {
        for (base, next, expected) in [
            (
                "- a\n-\n  - foo\n- b\n",
                "- a\n- d\n\n1. e\n2. f\n",
                "R[(a d) -foo -b (e f)]",
            ),
            (
                "- a\n- - inner-one\n  - inner-two\n- outer-gone\n- z\n\n1. e\n2. f\n",
                "- - a\n  - u\n- - z\n  - v\n\n1. e\n2. f\n",
                "R[((a u) -inner-one -inner-two (-outer-gone z v)) (e f)]",
            ),
        ] {
            let [base, next] = [base, next].map(|body| input(&format!("# R\n\n{body}")));
            let compared = compared(&base, &next);
            assert_eq!(Picture::of(&compared).text(None), expected);
            assert_reads_back(&compared);
        }
    }

    // リポジトリのドキュメントの全部の組。時間がかかるので、最適化したビルドで、名前を指定して実行する
    // (普段は、下のテストの、乱数で選んだ組だけを見る)
    #[test]
    #[ignore = "見本の全部の組を比べるので時間がかかる"]
    fn every_pair_of_sample_documents_reads_back() {
        let inputs: Vec<DiffInput> = crate::diff::samples::documents()
            .iter()
            .map(|source| input(source))
            .collect();
        let readings: Vec<Arc<Reading<'_>>> = (inputs.iter())
            .map(|document| Arc::new(Reading::of(document)))
            .collect();
        let taken = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..std::thread::available_parallelism().map_or(1, usize::from) {
                scope.spawn(|| {
                    while let Some(base) = readings.get(taken.fetch_add(1, Ordering::Relaxed)) {
                        for next in &readings {
                            assert_reads_back(&compared_readings(base.clone(), next.clone()));
                        }
                    }
                });
            }
        });
    }

    #[test]
    fn sample_documents_read_back_and_do_not_differ_from_themselves() {
        let inputs: Vec<DiffInput> = crate::diff::samples::documents()
            .iter()
            .map(|source| input(source))
            .collect();
        for document in &inputs {
            let same = compared(document, document);
            assert!(same.changes.nodes.is_empty(), "{:?}", same.changes.nodes);
            assert!(same.changes.removed.is_empty());
        }
        let mut random = numbers(9);
        for _ in 0..400 {
            let (base, next) = (&inputs[random(inputs.len())], &inputs[random(inputs.len())]);
            let compared = compared(base, next);
            assert_reads_back(&compared);
            // 変化のあるノードは、動いたか、変化を 1 つ以上持つ
            for node in &compared.changes.nodes {
                match node.status {
                    NodeStatus::Added => assert!(node.changes.is_empty() && node.base_id.is_none()),
                    NodeStatus::Moved => assert!(node.moved.is_some()),
                    NodeStatus::Changed => assert!(!node.changes.is_empty()),
                }
                assert!(node.changes.iter().all(|change| {
                    change.kind != ChangeKind::Content || node.content.is_some()
                }));
            }
        }
    }
}
