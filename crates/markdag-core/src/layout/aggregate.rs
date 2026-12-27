// join の線の集約。組が 1 つでもあれば、direction を書かない図も
// 向きつきの経路で並べる。
// 1 つの join の行から同じ行き先へ入る、見えていて配置から外していない線が 2 本以上あれば 1 つの組にする。
// 組の行き先の配置上の親を元の項目たちの共通の親に替え、chain で書いたときと同じ配置上の親子にする
// (行き先が入れ子の見出しでも替える。ただし上の見出しも join の行き先なら、その見出しの下に残す)。
// 行き先の兄弟の方向の位置は、行き先へ入る組の共通の親たちの共通の祖先 (錨) にそろえる。
// 集約点を置く枠と、集約点のいる範囲は、枠と範囲の木ができたあとで埋める。
use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

use crate::layout::frames::{Frame, FrameBlocks};
use crate::layout::layout_tree::LayoutTree;
use crate::layout::member_sets::Holders;
use crate::layout::project::{VisibleEdgeKind, VisibleGraph};
use crate::layout::range_tables::RangeTables;
use crate::layout::ranges::RangeTree;
use crate::types::{Direction, LayoutInput};

#[derive(Debug, Clone, PartialEq)]
pub struct JoinAggregate {
    /// 描く側と選択で使うキー (`aggregate:<origin>>target`)
    pub key: String,
    /// join の行の最初の relation の添字 (input.relations)
    pub origin: usize,
    pub target: u32,
    /// 元の項目 (代表ノード)。ドキュメントの順
    pub sources: Vec<u32>,
    /// graph.edges の添字。sources と同じ順
    pub edges: Vec<usize>,
    /// sources の Markdown の木での最も近い共通の祖先 (祖先は自身を含む)
    pub common_parent: u32,
    /// 集約点を置く枠 (frames の添字)。sources を全部含み target を含まない、箱にしたいちばん外の枠
    pub frame: Option<usize>,
    /// 集約点のいる範囲 (RangeTree.ranges の添字)
    pub point_range: usize,
    /// 行き先の兄弟の方向の位置をそろえる錨。行き先へ入る組のうち配置上の親を替える条件に当たる組の
    /// 共通の親たちの、Markdown の木での最も近い共通の祖先。当たる組がなければ None。同じ行き先の組はどれも同じ値
    pub anchor: Option<u32>,
}

/// 配置を終えた集約 (境界に出す形)。key から frame までは JoinAggregate と同じ値
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacedAggregate {
    pub key: String,
    pub target: u32,
    pub sources: Vec<u32>,
    /// 結果の edges の添字
    pub edges: Vec<usize>,
    pub common_parent: u32,
    /// 集約点を置く枠 (frames の添字)。ない組は JSON から省く
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<usize>,
    /// 集約点のいる範囲の向き (元の項目から集約点までの線の向き)
    pub inner: Direction,
    /// 集約点から行き先への 1 本の向き。frame があれば frame と行き先を含むいちばん内側の範囲の向き、
    /// なければ集約点のいる範囲の向き
    pub outer: Direction,
    #[serde(with = "crate::model::util::js_f64::pair")]
    pub point: [f64; 2],
    /// 集約点から行き先の入る点まで (両端を含む)。inner と outer が同じか frame がなければ 2 点、
    /// 違えば枠の外の gutter を通る 4 点
    #[serde(with = "crate::model::util::js_f64::pair_list")]
    pub route: Vec<[f64; 2]>,
}

// join の行 1 つと行き先 1 つの束: (最初の relation の添字, [(元の項目, 線の添字)])
type Bundle = (usize, Vec<(u32, usize)>);

/// 集約の組を作る。project の直後の graph で呼ぶ。frame と anchor は None、point_range は 0 のまま返す
pub fn join_aggregates(input: &LayoutInput, graph: &VisibleGraph) -> Vec<JoinAggregate> {
    let mut grouped: IndexMap<(&str, u32), Bundle> = IndexMap::new();
    for (index, edge) in graph.edges.iter().enumerate() {
        if edge.kind != VisibleEdgeKind::Join || edge.excluded_from_layout {
            continue;
        }
        // 2 つの行の relation を持つ線は、添字の小さい relation の行に入れる (member_relation_indexes は昇順)
        let Some(&first) = edge.member_relation_indexes.first() else {
            continue;
        };
        let Some(relation) = input.relations.get(first) else {
            continue;
        };
        let entry = grouped
            .entry((relation.origin.as_str(), edge.target))
            .or_insert((first, Vec::new()));
        entry.0 = entry.0.min(first);
        entry.1.push((edge.source, index));
    }
    if grouped.is_empty() {
        return Vec::new();
    }
    let position: IndexMap<u32, usize> = graph
        .nodes
        .iter()
        .enumerate()
        .map(|(index, node)| (node.id, index))
        .collect();
    let tree_parent = tree_parents(graph);
    let mut aggregates: Vec<JoinAggregate> = grouped
        .into_iter()
        .filter(|(_, (_, members))| members.len() >= 2)
        .map(|((_, target), (origin, mut members))| {
            members.sort_by_key(|(source, _)| position.get(source).copied().unwrap_or(usize::MAX));
            let sources: Vec<u32> = members.iter().map(|(source, _)| *source).collect();
            let edges: Vec<usize> = members.iter().map(|(_, edge)| *edge).collect();
            let common_parent = common_ancestor(&tree_parent, &sources, graph.root_id);
            JoinAggregate {
                key: format!("aggregate:{origin}>{target}"),
                origin,
                target,
                sources,
                edges,
                common_parent,
                frame: None,
                point_range: 0,
                anchor: None,
            }
        })
        .collect();
    aggregates.sort_by_key(|aggregate| aggregate.origin);
    aggregates
}

// 見えているノードごとの、Markdown の木の親
fn tree_parents(graph: &VisibleGraph) -> IndexMap<u32, Option<u32>> {
    graph
        .nodes
        .iter()
        .map(|node| (node.id, node.tree_parent))
        .collect()
}

// Markdown の木の祖先の鎖 (自身を先頭に、ルートへ向かって)。壊れた入力の閉路でも終わるよう、同じノードは 1 度だけ
fn ancestors(tree_parent: &IndexMap<u32, Option<u32>>, id: u32) -> Vec<u32> {
    let mut chain = vec![id];
    let mut seen: HashSet<u32> = HashSet::from([id]);
    let mut current = id;
    while let Some(Some(parent)) = tree_parent.get(&current) {
        if !seen.insert(*parent) {
            break;
        }
        chain.push(*parent);
        current = *parent;
    }
    chain
}

// sources の最も近い共通の祖先 (祖先は自身を含む)。見つからなければルート
fn common_ancestor(tree_parent: &IndexMap<u32, Option<u32>>, sources: &[u32], root: u32) -> u32 {
    let Some((&first, rest)) = sources.split_first() else {
        return root;
    };
    let others: Vec<HashSet<u32>> = rest
        .iter()
        .map(|&id| ancestors(tree_parent, id).into_iter().collect())
        .collect();
    ancestors(tree_parent, first)
        .into_iter()
        .find(|candidate| others.iter().all(|set| set.contains(candidate)))
        .unwrap_or(root)
}

/// 集約の行き先の配置上の親を共通の親に替える。
/// 行き先がトップレベルでも入れ子の見出しでも替える。同じ行き先の組が 2 つ以上なら origin のいちばん小さい組だけ。
/// 共通の親がルート、行き先そのもの、行き先の配置上の子孫 (閉路になる) のときは替えない
pub fn place_after_common_parent(graph: &mut VisibleGraph, aggregates: &[JoinAggregate]) {
    place_after_common_parent_unless(graph, aggregates, |_, _, _| false);
}

/// place_after_common_parent と同じ付け替えを、行き先ごとに origin の順で行う。
/// breaks(替える前の graph, 行き先, 替える先の親) が真の行き先は替えずに Markdown の親のまま残す。
/// 上の見出しも join の行き先なら、行き先はその見出しと一緒に動くので替えずに残す (替えると見出しと横に並ぶ)。
/// 元の項目がその見出しより先に並ぶときだけは替える。先に並ぶかは見出しを動かしたあとでないと決まらないので、
/// 上に行き先の見出しを持つ行き先は、持たない行き先のあとに外側から順に決める。
/// 判定には先に替えた行き先の付け替えを入れた graph を渡す。残した行き先を返す (assign_anchors に渡す)
pub fn place_after_common_parent_unless(
    graph: &mut VisibleGraph,
    aggregates: &[JoinAggregate],
    mut breaks: impl FnMut(&VisibleGraph, u32, u32) -> bool,
) -> HashSet<u32> {
    let mut decided: HashSet<u32> = HashSet::new();
    let mut stayed: HashSet<u32> = HashSet::new();
    let joined = joined_headings(graph, aggregates);
    let mut tree = LayoutTree::new(&graph.layout_parent);
    for aggregate in outside_first(aggregates, &joined) {
        if !decided.insert(aggregate.target) {
            continue;
        }
        if !moves_target(graph, &tree, aggregate) {
            continue;
        }
        let follows_heading = joined[&aggregate.target].iter().any(|&heading| {
            !tree.is_descendant(&graph.layout_parent, aggregate.common_parent, heading)
        });
        if follows_heading {
            stayed.insert(aggregate.target);
            continue;
        }
        let unchanged =
            graph.layout_parent.get(&aggregate.target) == Some(&aggregate.common_parent);
        if !unchanged && breaks(graph, aggregate.target, aggregate.common_parent) {
            stayed.insert(aggregate.target);
            continue;
        }
        tree.set_parent(
            &mut graph.layout_parent,
            aggregate.target,
            aggregate.common_parent,
        );
    }
    stayed
}

// 上にいる行き先の見出し (joined) の少ない順、同じなら origin の順
fn outside_first<'a>(
    aggregates: &'a [JoinAggregate],
    joined: &IndexMap<u32, Vec<u32>>,
) -> Vec<&'a JoinAggregate> {
    let mut ordered: Vec<&JoinAggregate> = aggregates.iter().collect();
    ordered.sort_by_key(|aggregate| (joined[&aggregate.target].len(), aggregate.origin));
    ordered
}

// 集約の行き先ごとの、上の見出し (Markdown の木の祖先) のうち join の行き先でもあるもの。
// 見出しへの線は 1 本でもよい (集約の組にならなくても、見出しは元の項目の先に置かれる)
fn joined_headings(graph: &VisibleGraph, aggregates: &[JoinAggregate]) -> IndexMap<u32, Vec<u32>> {
    let targets: HashSet<u32> = graph
        .edges
        .iter()
        .filter(|edge| edge.kind == VisibleEdgeKind::Join && !edge.excluded_from_layout)
        .map(|edge| edge.target)
        .collect();
    let tree_parent = tree_parents(graph);
    aggregates
        .iter()
        .map(|aggregate| {
            let headings = ancestors(&tree_parent, aggregate.target)
                .into_iter()
                .skip(1)
                .filter(|id| targets.contains(id))
                .collect();
            (aggregate.target, headings)
        })
        .collect()
}

// 組が配置上の親を替える条件に当たるか (行き先と共通の親がルートでも同じでもなく、閉路にならない)
fn moves_target(graph: &VisibleGraph, tree: &LayoutTree, aggregate: &JoinAggregate) -> bool {
    let (target, parent) = (aggregate.target, aggregate.common_parent);
    target != graph.root_id
        && parent != graph.root_id
        && parent != target
        && graph.layout_parent.contains_key(&target)
        && !tree.is_descendant(&graph.layout_parent, parent, target)
}

/// 行き先ごとの錨を埋める。place_after_common_parent のあとの graph で呼ぶ。
/// 行き先へ入る組のうち条件に当たる組の共通の親たちの、Markdown の木での最も近い共通の祖先 (ルートでもよい)。
/// stayed (place_after_common_parent_unless で替えずに残した行き先) は錨を持たない
pub fn assign_anchors(
    graph: &VisibleGraph,
    aggregates: &mut [JoinAggregate],
    stayed: &HashSet<u32>,
) {
    let tree_parent = tree_parents(graph);
    let tree = LayoutTree::new(&graph.layout_parent);
    let mut parents: IndexMap<u32, Vec<u32>> = IndexMap::new();
    for aggregate in aggregates.iter() {
        if !stayed.contains(&aggregate.target) && moves_target(graph, &tree, aggregate) {
            parents
                .entry(aggregate.target)
                .or_default()
                .push(aggregate.common_parent);
        }
    }
    // 錨は行き先ごとに 1 つ。同じ行き先の組が多くても 1 回だけ求める
    let anchors: HashMap<u32, u32> = parents
        .into_iter()
        .map(|(target, mut list)| {
            let mut seen = HashSet::new();
            list.retain(|&parent| seen.insert(parent));
            (target, common_ancestor(&tree_parent, &list, graph.root_id))
        })
        .collect();
    for aggregate in aggregates.iter_mut() {
        aggregate.anchor = anchors.get(&aggregate.target).copied();
    }
}

/// 集約点を置く枠を埋める。
/// 箱にした描く枠のうち、sources を全部含み target を含まない、いちばん外の枠 (入れ子で外の枠ほど level が大きい)。なければ None。
/// 行き先が後戻り (PlacementTree.fallbacks) になる組も、ここでは枠を変えない
pub fn assign_aggregate_frames(
    aggregates: &mut [JoinAggregate],
    frames: &[Frame],
    blocks: &FrameBlocks,
) {
    if aggregates.is_empty() {
        return;
    }
    let holders = Holders::of_blocks(frames, blocks);
    for aggregate in aggregates.iter_mut() {
        aggregate.frame = holders
            .holding_all(&aggregate.sources)
            // 見えない枠は集約点の場所を持たない
            .filter(|&index| frames[index].drawn() && !holders.holds(index, aggregate.target))
            // 箱の集合は入れ子か交わらないので、候補は入れ子の鎖。level が最も大きいものがいちばん外 (同じなら frames の前)
            .min_by_key(|&index| (std::cmp::Reverse(frames[index].level), index));
    }
}

/// 集約点のいる範囲を埋める。frame があれば sources を全部含むいちばん内側の範囲、
/// なければ sources と target を全部含むいちばん内側の範囲
pub fn assign_point_ranges(aggregates: &mut [JoinAggregate], frames: &[Frame], ranges: &RangeTree) {
    if aggregates.is_empty() {
        return;
    }
    let holders = RangeTables::new(ranges).holders(frames);
    for aggregate in aggregates.iter_mut() {
        let mut ids = aggregate.sources.clone();
        if aggregate.frame.is_none() {
            ids.push(aggregate.target);
        }
        aggregate.point_range = match &holders {
            Some(holders) => holders.holding_all(&ids).next().unwrap_or(0),
            None => ranges.innermost_containing(frames, &ids),
        };
    }
}
