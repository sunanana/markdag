// 原文なし。
// 原文に書いた項目の単位。図のノードの項目も、図に出ない包みと空の項目も、同じ 1 つの項目として引く (リストの番号は包みも 1 件に数え、
// 1 行に並ぶ印の外側は包みのこともあるため)。項目は、行と、その行の何番目の印かで指せる (書き換えて読み直しても変わらない指し方)。
use std::collections::{HashMap, HashSet};
use std::ops::Range;

use super::blocks::{ParsedSource, start_line};
use crate::parse::{Marker, Wrapper};
use crate::types::{NodeKind, OutlineNode};

/// 項目か見出しが何か: 図のノード (id) か、図に出ない包みか空の子 (並びの添字)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(super) enum ItemId {
    Node(u32),
    Wrapper(u32),
}

/// 原文に書いた項目
#[derive(Debug, Clone)]
pub(super) struct WrittenItem {
    pub(super) id: ItemId,
    pub(super) marker: Marker,
    /// 入っている Markdown のリスト
    pub(super) list: u32,
    /// 図が数えた番号。番号付きのリストの項目だけが持つ
    pub(super) number: Option<u64>,
    /// 1 行目から、最後の空でない行の次まで
    pub(super) lines: Range<u32>,
}

/// 行と、その行に並ぶ項目の印の何番目か
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct ItemPlace {
    pub(super) line: u32,
    pub(super) order: usize,
}

impl ParsedSource<'_> {
    pub(super) fn item(&self, id: ItemId) -> Option<WrittenItem> {
        let (marker, list, number, range) = match id {
            ItemId::Node(id) => {
                let node = self.node(id)?;
                (
                    self.head_of(node).marker,
                    self.list_of(node),
                    self.list_number(node),
                    node.lines.as_ref(),
                )
            }
            ItemId::Wrapper(index) => {
                let wrapper = self.wrappers.get(index as usize)?;
                (
                    wrapper.marker,
                    wrapper.list,
                    wrapper.number,
                    wrapper.lines.as_ref(),
                )
            }
        };
        let range = range?;
        Some(WrittenItem {
            id,
            marker: marker?,
            list: list?,
            number,
            lines: range.start..self.filled_end(range.start, range.end),
        })
    }

    /// リストの項目 (包みを含む。文書の順)
    pub(super) fn list_items(&self, list: u32) -> Vec<WrittenItem> {
        let lists = self.items_by_list.get_or_init(|| {
            let nodes = self.parsed.nodes.iter().map(|node| ItemId::Node(node.id));
            let wrappers = (0..).take(self.wrappers.len()).map(ItemId::Wrapper);
            let mut lists: HashMap<u32, Vec<ItemId>> = HashMap::new();
            for item in in_order(nodes.chain(wrappers).filter_map(|id| self.item(id))) {
                lists.entry(item.list).or_default().push(item.id);
            }
            lists
        });
        lists
            .get(&list)
            .into_iter()
            .flatten()
            .filter_map(|id| self.item(*id))
            .collect()
    }

    /// 行に印を並べる項目 (外側から)。ノードも包みも文書の順に並ぶので、行で探せる
    pub(super) fn items_on_line(&self, line: u32) -> Vec<WrittenItem> {
        let nodes = self
            .nodes_from(line)
            .take_while(|node| start_line(node) == Some(line))
            .map(|node| ItemId::Node(node.id));
        let start = self
            .wrappers
            .partition_point(|wrapper| wrapper_line(wrapper).is_none_or(|start| start < line));
        let wrappers = (0..)
            .zip(self.wrappers.iter())
            .skip(start)
            .take_while(|(_, wrapper)| wrapper_line(wrapper) == Some(line))
            .map(|(index, _)| ItemId::Wrapper(index));
        in_order(nodes.chain(wrappers).filter_map(|id| self.item(id)))
    }

    /// line かその下の行から始まるノード
    pub(super) fn nodes_from(&self, line: u32) -> impl Iterator<Item = &OutlineNode> {
        let start = self
            .parsed
            .nodes
            .partition_point(|node| start_line(node).is_none_or(|start| start < line));
        self.parsed.nodes.iter().skip(start)
    }

    /// lines の行から始まる項目があるか
    pub(super) fn has_items(&self, lines: Range<u32>) -> bool {
        let is_within = |line: Option<u32>| line.is_some_and(|line| lines.contains(&line));
        self.nodes_from(lines.start)
            .take_while(|node| is_within(start_line(node)))
            .any(|node| self.kind_of(node) == NodeKind::Item)
            || self
                .wrappers
                .iter()
                .any(|wrapper| wrapper.marker.is_some() && is_within(wrapper_line(wrapper)))
    }

    pub(super) fn place_of(&self, item: &WrittenItem) -> ItemPlace {
        let line = item.marker.line;
        ItemPlace {
            line,
            order: self
                .items_on_line(line)
                .iter()
                .filter(|other| other.marker.start < item.marker.start)
                .count(),
        }
    }

    pub(super) fn item_at(&self, place: ItemPlace) -> Option<WrittenItem> {
        self.items_on_line(place.line).into_iter().nth(place.order)
    }

    /// 行 (書き換えて読み直しても変わらない指し方では、項目は印の順も) で指したノード。図に出ないものは None
    pub(super) fn node_at(&self, line: u32, order: Option<usize>) -> Option<&OutlineNode> {
        match order {
            Some(order) => match self.item_at(ItemPlace { line, order })?.id {
                ItemId::Node(id) => self.node(id),
                ItemId::Wrapper(_) => None,
            },
            None => self
                .nodes_from(line)
                .next()
                .filter(|node| start_line(node) == Some(line)),
        }
    }

    /// 項目のノードの、1 行目に並ぶ印の何番目か。項目でなければ None
    pub(super) fn order_of(&self, node: &OutlineNode) -> Option<usize> {
        self.item(ItemId::Node(node.id))
            .map(|item| self.place_of(&item).order)
    }

    pub(super) fn wrapper_of(&self, node: u32) -> Option<u32> {
        let index = (node as usize).checked_sub(1)?;
        self.wrapper_of.get(index).copied().flatten()
    }

    /// 包みとその外側に続く包み (内側から)
    pub(super) fn wrappers_around(&self, wrapper: Option<u32>) -> impl Iterator<Item = u32> + '_ {
        std::iter::successors(wrapper, |index| self.wrappers.get(*index as usize)?.parent)
    }

    /// すぐ外側の項目。外側が見出しか文書なら None
    pub(super) fn holder_of(&self, id: ItemId) -> Option<ItemId> {
        let (wrapper, parent) = match id {
            ItemId::Node(id) => (self.wrapper_of(id), self.node(id)?.parent),
            ItemId::Wrapper(index) => {
                let wrapper = self.wrappers.get(index as usize)?;
                (wrapper.parent, wrapper.node)
            }
        };
        if let Some(index) = wrapper {
            return self
                .wrappers
                .get(index as usize)?
                .marker
                .map(|_| ItemId::Wrapper(index));
        }
        let parent = self.node(parent?)?;
        (self.kind_of(parent) == NodeKind::Item).then_some(ItemId::Node(parent.id))
    }
}

fn wrapper_line(wrapper: &Wrapper) -> Option<u32> {
    wrapper.lines.as_ref().map(|lines| lines.start)
}

fn in_order(items: impl Iterator<Item = WrittenItem>) -> Vec<WrittenItem> {
    let mut items: Vec<WrittenItem> = items.collect();
    items.sort_by_key(|item| (item.marker.line, item.marker.start));
    items
}

/// 消すか切り出すノードと、その配下と、一緒になくなる包み (中の子が 1 つも残らなくなるものと、消すノードの中のもの)
pub(super) struct Leaving {
    nodes: HashSet<u32>,
    wrappers: Vec<bool>,
}

impl Leaving {
    pub(super) fn of(read: &ParsedSource<'_>, nodes: &[u32]) -> Self {
        let chosen: HashSet<u32> = nodes.iter().copied().collect();
        let mut gone: HashSet<u32> = HashSet::with_capacity(nodes.len());
        // 包みごとの、中に残るノードと、なくなるノードがあるか
        let mut stays = vec![false; read.wrappers.len()];
        let mut empties = vec![false; read.wrappers.len()];
        // 先行順なので、親が先に決まる
        for node in &read.parsed.nodes {
            let leaves = chosen.contains(&node.id)
                || node.parent.is_some_and(|parent| gone.contains(&parent));
            if leaves {
                gone.insert(node.id);
            }
            let marks = if leaves { &mut empties } else { &mut stays };
            for index in read.wrappers_around(read.wrapper_of(node.id)) {
                if let Some(mark) = marks.get_mut(index as usize) {
                    *mark = true;
                }
            }
        }
        let wrappers = (read.wrappers.iter().zip(stays).zip(empties))
            .map(|((wrapper, stays), empties)| {
                let holder_leaves = wrapper.node.is_some_and(|node| gone.contains(&node));
                holder_leaves || (empties && !stays)
            })
            .collect();
        Leaving {
            nodes: gone,
            wrappers,
        }
    }

    pub(super) fn has(&self, id: ItemId) -> bool {
        match id {
            ItemId::Node(id) => self.nodes.contains(&id),
            ItemId::Wrapper(index) => self.wrappers.get(index as usize).copied().unwrap_or(false),
        }
    }

    /// なくなる包みのうち、消すノードの中にあるもの (ノードのブロックと一緒に消える) を除いたもの
    pub(super) fn wrappers<'r>(
        &'r self,
        read: &'r ParsedSource<'_>,
    ) -> impl Iterator<Item = u32> + 'r {
        (0..)
            .zip(&self.wrappers)
            .filter(|(_, leaves)| **leaves)
            .map(|(index, _)| index)
            .filter(|index| {
                read.wrappers
                    .get(*index as usize)
                    .and_then(|wrapper| wrapper.node)
                    .is_none_or(|holder| !self.nodes.contains(&holder))
            })
    }
}
