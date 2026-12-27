// 差分のうち、今の図に見えている分と隠れている分。閉じた枝の中と、詳細・タグの見せ方で隠れた分を数える。
// 開閉と見せ方の状態は受け取るだけで持たない。図を最初に描いたときの状態は、描画と同じルールでドキュメントから作れる。
use std::collections::{BTreeMap, HashMap, HashSet};

use super::ComparedDocument;
use super::types::{
    ChangeRef, ChangeStatus, ClosedBranch, CountedDiff, CountedRelations, DiffVisibility,
    NodeParent, NodeSide, NodeStatus, ParentPlace, Side, Surface, VisibleDiff, VisibleNode,
    VisibleRelation,
};
use crate::model::util::{JsValue, to_u32};
use crate::types::{DimDisplayMode, DisplayMode, OutlineNode, TagDisplayMode};

// ---- 最初の状態 ----

/// 図を最初に描いたときの、開閉と見せ方
pub fn initial_visibility(document: &ComparedDocument) -> DiffVisibility {
    let nodes = &document.parsed.nodes;
    let ids_of = |hides: &dyn Fn(&OutlineNode) -> bool| -> Vec<u32> {
        let hidden = nodes.iter().filter(|node| hides(node));
        hidden.map(|node| node.id).collect()
    };
    DiffVisibility {
        nodes: (nodes.iter())
            .map(|node| NodeParent {
                id: node.id,
                parent: node.parent,
            })
            .collect(),
        folded: initially_folded(document),
        details_hidden: ids_of(&|node| !shows_details(document, node)),
        tags_hidden: ids_of(&|node| !shows_tags(document, node)),
    }
}

fn initially_folded(document: &ComparedDocument) -> Vec<u32> {
    let nodes = &document.parsed.nodes;
    let level = expand_level(&document.parsed.frontmatter);
    let parents: HashSet<u32> = nodes.iter().filter_map(|node| node.parent).collect();
    // 配下まで閉じる印の付いたノードと、その配下
    let mut whole: HashSet<u32> = HashSet::new();
    let mut folded = Vec::new();
    for node in nodes {
        let inherited = node.parent.is_some_and(|parent| whole.contains(&parent));
        if inherited || node.fold_hint == 2.0 {
            whole.insert(node.id);
        }
        let deep = level.is_some_and(|level| f64::from(node.depth) >= level);
        if parents.contains(&node.id) && (inherited || deep || node.fold_hint > 0.0) {
            folded.push(node.id);
        }
    }
    folded
}

// 最初に開いておく深さ。整数でないか負なら、深さでは閉じない
fn expand_level(frontmatter: &JsValue) -> Option<f64> {
    let entry = |value: &'_ JsValue, key: &str| match value {
        JsValue::Object(entries) => entries.get(key).cloned(),
        _ => None,
    };
    match entry(&entry(frontmatter, "markdag")?, "initialExpandLevel")? {
        JsValue::Number(level) if level.fract() == 0.0 && level >= 0.0 => Some(level),
        _ => None,
    }
}

fn dimmed(document: &ComparedDocument, node: &OutlineNode) -> bool {
    let states = &document.model.task_dim.states;
    (node.task.as_ref()).is_some_and(|task| states.contains(&task.state))
}

fn shows_details(document: &ComparedDocument, node: &OutlineNode) -> bool {
    let keeps = document.model.task_dim.details == DimDisplayMode::Keep || !dimmed(document, node);
    keeps && document.model.details_mode == Some(DisplayMode::Always)
}

// hover と click のタグは吹き出しに入るが、詳細をノードの中に出しているノードでは、タグもノードの中に出る
fn shows_tags(document: &ComparedDocument, node: &OutlineNode) -> bool {
    let whole = document.model.tag_display;
    let mode = match document.model.task_dim.tags {
        _ if whole == TagDisplayMode::Never || !dimmed(document, node) => whole,
        DimDisplayMode::Keep => whole,
        DimDisplayMode::Hover => TagDisplayMode::Hover,
        DimDisplayMode::Click => TagDisplayMode::Click,
        DimDisplayMode::Never => TagDisplayMode::Never,
    };
    match mode {
        TagDisplayMode::Always => true,
        TagDisplayMode::Never => false,
        TagDisplayMode::Hover | TagDisplayMode::Click => shows_details(document, node),
    }
}

// ---- 見えている差分 ----

/// 差分を、今の開閉と見せ方で、見えている分と隠れている分に分ける
pub fn visible_diff(diff: &CountedDiff, visibility: &DiffVisibility) -> VisibleDiff {
    let branches = Branches::of(diff, visibility);
    let details_hidden: HashSet<u32> = visibility.details_hidden.iter().copied().collect();
    let tags_hidden: HashSet<u32> = visibility.tags_hidden.iter().copied().collect();
    let mut closed: BTreeMap<u32, ClosedBranch> = BTreeMap::new();
    let mut visible = VisibleDiff::default();

    for node in &diff.nodes {
        if let Some(from) = node.moved.as_ref().map(|moved| &moved.from)
            && branches.holding(from).is_none()
        {
            visible.moved_from.extend(node.base_id);
        }
        let count = u32::from(node.counted);
        if let Some(branch) = branches.over(node.id) {
            let inside = closed.entry(branch).or_default();
            match node.status {
                NodeStatus::Added => inside.added += count,
                NodeStatus::Changed => inside.changed += count,
                NodeStatus::Moved => inside.moved += count,
            }
            visible.hidden += count;
            continue;
        }
        let is_shown = |change: &ChangeRef| match change.surface {
            Surface::Node => true,
            Surface::Details => !details_hidden.contains(&node.id),
            Surface::Tags => !tags_hidden.contains(&node.id),
            Surface::None => false,
        };
        let (shown, hidden): (Vec<ChangeRef>, Vec<ChangeRef>) =
            node.changes.iter().partition(|change| is_shown(change));
        if node.status == NodeStatus::Changed && shown.is_empty() {
            visible.hidden += count;
        } else {
            visible.visible += count;
        }
        visible.nodes.push(VisibleNode {
            id: node.id,
            shown,
            hidden,
        });
    }
    for node in &diff.removed {
        let count = u32::from(node.counted);
        match branches.ghosts.get(&node.base_id).copied().flatten() {
            Some(branch) => {
                closed.entry(branch).or_default().removed += count;
                visible.hidden += count;
            }
            None => {
                visible.removed.push(node.base_id);
                visible.visible += count;
            }
        }
    }
    visible.closed = (closed.into_iter())
        .map(|(id, inside)| ClosedBranch { id, ..inside })
        .filter(|inside| inside.added + inside.changed + inside.moved + inside.removed > 0)
        .collect();
    visible.relations = visible_relations(&diff.relations, &branches);
    visible
}

// 端点を図に出ているノードに読み替えた線。両端が同じになった線は図に出ない
fn visible_relations(relations: &CountedRelations, branches: &Branches) -> Vec<VisibleRelation> {
    let mut lines = Vec::new();
    for (status, ends) in [
        (ChangeStatus::Added, &relations.added),
        (ChangeStatus::Removed, &relations.removed),
        (ChangeStatus::Changed, &relations.changed),
    ] {
        for (index, line) in ends.iter().enumerate() {
            let source = branches.drawn_end(line.source);
            let target = branches.drawn_end(line.target);
            if source != target {
                lines.push(VisibleRelation {
                    status,
                    index: to_u32(index),
                    source,
                    target,
                });
            }
        }
    }
    lines
}

// 閉じた枝。隠れているノードと残像が、図に出ているどのノードの中に入っているか
struct Branches {
    /// 閉じているノード。後のドキュメントで子がなくなったノードも、閉じていれば残像を隠す
    folded: HashSet<u32>,
    /// 後のノードごとの、一番上の閉じた祖先。図に出ていれば None
    over: HashMap<u32, Option<u32>>,
    /// 消えたノードの残像ごとの、入っている閉じた枝。図に出ていれば None
    ghosts: HashMap<u32, Option<u32>>,
}

impl Branches {
    fn of(diff: &CountedDiff, visibility: &DiffVisibility) -> Self {
        let known: HashSet<u32> = visibility.nodes.iter().map(|node| node.id).collect();
        let parents: HashMap<u32, u32> = (visibility.nodes.iter())
            .filter_map(|node| Some((node.id, node.parent?)))
            .filter(|(_, parent)| known.contains(parent))
            .collect();
        let folded = visibility.folded.iter().copied();
        let folded: HashSet<u32> = folded.filter(|id| known.contains(id)).collect();
        let mut branches = Branches {
            over: closed_ancestors(&visibility.nodes, &parents, &folded),
            folded,
            ghosts: HashMap::new(),
        };
        // 残像の親の残像は、いつも自分より前にある
        for node in &diff.removed {
            let branch = branches.holding(&node.at);
            branches.ghosts.insert(node.base_id, branch);
        }
        branches
    }

    fn over(&self, id: u32) -> Option<u32> {
        self.over.get(&id).copied().flatten()
    }

    // その場所を隠している閉じた枝。図に出ている場所なら None
    fn holding(&self, place: &ParentPlace) -> Option<u32> {
        let parent = place.parent.as_ref()?;
        match parent.side {
            Side::Next => {
                (self.over(parent.id)).or(self.folded.contains(&parent.id).then_some(parent.id))
            }
            Side::Base => self.ghosts.get(&parent.id).copied().flatten(),
        }
    }

    // 線の端点を描く所。閉じた枝の中なら、その枝のノード
    fn drawn_end(&self, end: NodeSide) -> NodeSide {
        let branch = match end.side {
            Side::Next => self.over(end.id),
            Side::Base => self.ghosts.get(&end.id).copied().flatten(),
        };
        branch.map_or(end, |id| NodeSide {
            side: Side::Next,
            id,
        })
    }
}

// ノードごとの、一番上の閉じた祖先。ノードがどの順で渡されても、親が輪になっていても終わる
fn closed_ancestors(
    nodes: &[NodeParent],
    parents: &HashMap<u32, u32>,
    folded: &HashSet<u32>,
) -> HashMap<u32, Option<u32>> {
    let mut over: HashMap<u32, Option<u32>> = HashMap::with_capacity(nodes.len());
    for node in nodes {
        // まだ決まっていない祖先まで上り、上から順に決める
        let mut trail = Vec::new();
        let mut at = Some(node.id);
        while let Some(id) = at.filter(|id| !over.contains_key(id)) {
            // 決めたことにしておくと、輪に戻ってきたときに止まる
            over.insert(id, None);
            trail.push(id);
            at = parents.get(&id).copied();
        }
        for id in trail.into_iter().rev() {
            let branch = parents.get(&id).and_then(|parent| {
                let above = over.get(parent).copied().flatten();
                above.or(folded.contains(parent).then_some(*parent))
            });
            over.insert(id, branch);
        }
    }
    over
}
