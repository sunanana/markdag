// 配置上の親子を、id を引かずにたどる表。合流の行き先の付け替えと、そのあとの集約の判定で、祖先を何度もたどるときに使う
use std::cell::{Cell, RefCell};

use indexmap::IndexMap;

use super::quick_map::QuickMap;
use crate::layout::project::VisibleGraph;

// この数までの祖先は、近道を作らずに 1 つずつたどる。ふつうの図の深さなら、これで決まる
const NEAR: usize = 16;

/// どのメソッドにも、作ったときと同じ layout_parent を渡す。親を替えるときは set_parent を通す
pub(super) struct LayoutTree {
    // layout_parent の添字ごとの、親の添字 (親が layout_parent のキーでなければ内側が None)。
    // 初めてたどったときに引いて覚える。小さい図では、たどらない所のほうが多い
    above: Vec<Cell<Option<Option<usize>>>>,
    shortcuts: RefCell<Shortcuts>,
}

// 深い木で、祖先を飛び飛びにたどる近道。NEAR より遠い祖先を調べたノードと、その祖先だけが持つ
#[derive(Default)]
struct Shortcuts {
    // layout_parent の添字ごと。初めて要るときに広げる
    of: Vec<Option<Shortcut>>,
    // 近道を持つ子。親が替わった子が残ることもあるが、近道を余分に捨てるだけで、答えは変わらない
    children: Vec<Vec<usize>>,
    // 閉路に入るノードに当たったか
    is_looped: bool,
}

#[derive(Clone, Copy)]
struct Shortcut {
    // いちばん上のキーからの段数
    depth: usize,
    // 離れた祖先の添字。いちばん上では自身。親と、親の近道の先から決めるので、
    // どの深さの祖先へも、深さの対数の回数で着く
    far: usize,
}

impl LayoutTree {
    pub fn new(layout_parent: &IndexMap<u32, u32>) -> Self {
        LayoutTree {
            above: vec![Cell::new(None); layout_parent.len()],
            shortcuts: RefCell::default(),
        }
    }

    pub fn set_parent(&mut self, layout_parent: &mut IndexMap<u32, u32>, id: u32, parent: u32) {
        let (at, _) = layout_parent.insert_full(id, parent);
        if at < self.above.len() {
            self.above[at].set(None);
            self.shortcuts.get_mut().forget(at);
        } else {
            // 増えたキーが、キーでなかった親のことがある
            *self = LayoutTree::new(layout_parent);
        }
    }

    fn above(&self, layout_parent: &IndexMap<u32, u32>, at: usize) -> Option<usize> {
        if let Some(above) = self.above[at].get() {
            return above;
        }
        let above = layout_parent.get_index_of(&layout_parent[at]);
        self.above[at].set(Some(above));
        above
    }

    /// id が ancestor 自身か、親をたどって ancestor に届くか。壊れた入力の閉路でも終わるよう、表の大きさまでで止める
    pub fn is_descendant(
        &self,
        layout_parent: &IndexMap<u32, u32>,
        id: u32,
        ancestor: u32,
    ) -> bool {
        if id == ancestor {
            return true;
        }
        let Some(from) = layout_parent.get_index_of(&id) else {
            return false;
        };
        let chain = std::iter::successors(Some(from), |&at| self.above(layout_parent, at));
        let mut chain = chain.take(self.above.len());
        for at in chain.by_ref().take(NEAR) {
            if layout_parent[at] == ancestor {
                return true;
            }
        }
        let Some(next) = chain.next() else {
            return false;
        };
        self.is_far_descendant(layout_parent, next, ancestor)
            .unwrap_or_else(|| {
                layout_parent[next] == ancestor || chain.any(|at| layout_parent[at] == ancestor)
            })
    }

    // is_descendant を近道で決める。id の添字は at で、id が ancestor 自身でないことは確かめてある。
    // 閉路に入って決められなければ None
    fn is_far_descendant(
        &self,
        layout_parent: &IndexMap<u32, u32>,
        at: usize,
        ancestor: u32,
    ) -> Option<bool> {
        let mut shortcuts = self.shortcuts.borrow_mut();
        let from = self.shortcut(&mut shortcuts, layout_parent, at)?;
        let wanted = match layout_parent.get_index_of(&ancestor) {
            // 閉路に入るノードは、閉路に入らないノードの祖先にならない
            Some(wanted) => match self.shortcut(&mut shortcuts, layout_parent, wanted) {
                Some(found) if found.depth < from.depth => Some((wanted, found.depth)),
                _ => return Some(false),
            },
            // キーでない祖先は、いちばん上のキーの親だけ
            None => None,
        };
        let depth = wanted.map_or(0, |(_, depth)| depth);
        let (mut at, mut found) = (at, from);
        while found.depth > depth {
            let far = shortcuts.of[found.far]?;
            (at, found) = if far.depth >= depth {
                (found.far, far)
            } else {
                let above = self.above(layout_parent, at)?;
                (above, shortcuts.of[above]?)
            };
        }
        Some(wanted.map_or(layout_parent[at] == ancestor, |(wanted, _)| at == wanted))
    }

    // at の近道。なければ、近道を持つ祖先か、いちばん上まで上がってから、上から順に作る。閉路に入るなら None
    fn shortcut(
        &self,
        shortcuts: &mut Shortcuts,
        layout_parent: &IndexMap<u32, u32>,
        at: usize,
    ) -> Option<Shortcut> {
        let count = self.above.len();
        if shortcuts.of.is_empty() {
            shortcuts.of.resize(count, None);
            shortcuts.children.resize(count, Vec::new());
        }
        let mut path: Vec<usize> = Vec::new();
        let mut next = Some(at);
        while let Some(at) = next.filter(|&at| shortcuts.of[at].is_none()) {
            if path.len() == count {
                shortcuts.is_looped = true;
                return None;
            }
            path.push(at);
            next = self.above(layout_parent, at);
        }
        let mut parent = next;
        while let Some(at) = path.pop() {
            let shortcut = match parent.and_then(|parent| Some((parent, shortcuts.of[parent]?))) {
                None => Shortcut { depth: 0, far: at },
                Some((parent, above)) => {
                    shortcuts.children[parent].push(at);
                    let far = shortcuts.of[above.far]?;
                    let farther = shortcuts.of[far.far]?;
                    // 親の近道と、その先の近道が同じ長さなら、2 つをつなぐ
                    let is_even = above.depth - far.depth == far.depth - farther.depth;
                    Shortcut {
                        depth: above.depth + 1,
                        far: if is_even { far.far } else { parent },
                    }
                }
            };
            shortcuts.of[at] = Some(shortcut);
            parent = Some(at);
        }
        shortcuts.of[at]
    }
}

impl Shortcuts {
    // at の親が替わる前に、at と、その下のノードの近道を捨てる
    fn forget(&mut self, at: usize) {
        if self.is_looped {
            *self = Shortcuts::default();
        }
        let mut pending = vec![at];
        while let Some(at) = pending.pop() {
            if self
                .of
                .get_mut(at)
                .is_some_and(|found| found.take().is_some())
            {
                pending.append(&mut self.children[at]);
            }
        }
    }
}

/// ノードの、自身と祖先の値の最大。引いた所だけを決めて覚える
pub(super) struct LargestAbove<'a> {
    layout_parent: &'a IndexMap<u32, u32>,
    tree: LayoutTree,
    // layout_parent の添字ごとの答え。閉路に入るノードは決まらないので NaN
    known: Vec<Cell<Option<f64>>>,
}

impl<'a> LargestAbove<'a> {
    pub fn new(layout_parent: &'a IndexMap<u32, u32>) -> Self {
        LargestAbove {
            layout_parent,
            tree: LayoutTree::new(layout_parent),
            known: vec![Cell::new(None); layout_parent.len()],
        }
    }

    /// value はノードの値 (なければ負の無限大)。どの呼び出しにも同じものを渡す。閉路に入るノードは決まらないので None
    pub fn of(&self, id: u32, value: impl Fn(u32) -> f64) -> Option<f64> {
        let Some(mut at) = self.layout_parent.get_index_of(&id) else {
            return Some(value(id));
        };
        let mut path: Vec<usize> = Vec::new();
        let mut largest = loop {
            if let Some(known) = self.known[at].get() {
                break known;
            }
            if path.len() == self.known.len() {
                break f64::NAN;
            }
            path.push(at);
            match self.tree.above(self.layout_parent, at) {
                Some(above) => at = above,
                None => break value(self.layout_parent[at]),
            }
        };
        while let Some(at) = path.pop() {
            if !largest.is_nan()
                && let Some((&id, _)) = self.layout_parent.get_index(at)
            {
                largest = largest.max(value(id));
            }
            self.known[at].set(Some(largest));
        }
        (!largest.is_nan()).then_some(largest)
    }
}

/// ルートからの先行順での、ノードごとの配下の範囲。兄弟は配置上の子の並びの順
pub(super) struct SubtreeSpans(QuickMap<u32, [usize; 2]>);

impl SubtreeSpans {
    /// ルートから届かないノードや、2 度届くノード (同じ id のノードが 2 つあるとき) があれば None
    pub fn new(graph: &VisibleGraph, children_of: &IndexMap<u32, Vec<u32>>) -> Option<Self> {
        let children = |id: u32| children_of.get(&id).map_or(&[][..], Vec::as_slice);
        let mut spans: QuickMap<u32, [usize; 2]> = QuickMap::default();
        spans.reserve(graph.nodes.len());
        let mut pending: Vec<(u32, usize)> = vec![(graph.root_id, 0)];
        spans.insert(graph.root_id, [0, 0]);
        while let Some((id, next)) = pending.last_mut() {
            if let Some(&child) = children(*id).get(*next) {
                *next += 1;
                let start = spans.len();
                if spans.insert(child, [start, start]).is_some() {
                    return None;
                }
                pending.push((child, 0));
            } else {
                let end = spans.len();
                if let Some(span) = spans.get_mut(id) {
                    span[1] = end;
                }
                pending.pop();
            }
        }
        (spans.len() == graph.nodes.len()).then_some(SubtreeSpans(spans))
    }

    /// ids の配下を合わせた範囲。ids の根が 1 つの親の下で隣り合うときは、その根のどれかの配下と一致する
    pub fn around(&self, ids: &[u32]) -> [usize; 2] {
        ids.iter()
            .filter_map(|id| self.0.get(id))
            .fold([usize::MAX, 0], |[start, end], span| {
                [start.min(span[0]), end.max(span[1])]
            })
    }

    pub fn is_inside(&self, id: u32, [start, end]: [usize; 2]) -> bool {
        self.0
            .get(&id)
            .is_some_and(|span| (start..end).contains(&span[0]))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    // 自身と祖先 (近い順) と、閉路に入って終わったか
    fn chain(layout_parent: &IndexMap<u32, u32>, id: u32) -> (Vec<u32>, bool) {
        let mut seen: HashSet<u32> = HashSet::from([id]);
        let mut chain = vec![id];
        let mut at = id;
        while let Some(&parent) = layout_parent.get(&at) {
            if !seen.insert(parent) {
                return (chain, true);
            }
            chain.push(parent);
            at = parent;
        }
        (chain, false)
    }

    // 親を何度も替えながら、祖先を端からたどった答えと比べる。閉路と、親を持たないノードの下も混ぜる。
    // 近道を使うのは深い木だけなので、ほとんど 1 本に続く深い木も混ぜる
    #[test]
    fn layout_tree_agrees_with_walking_up() {
        let mut state = 20_261_227_u64;
        let mut below = |limit: u32| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((state >> 33) as u32) % limit
        };
        let (mut under, mut looped, mut far) = (0, 0, 0);
        for round in 0..6_000 {
            let is_deep = round % 3 == 0;
            let total = if is_deep {
                20 + below(120)
            } else {
                2 + below(14)
            };
            let mut layout_parent: IndexMap<u32, u32> = IndexMap::new();
            for id in 2..=total {
                match below(if is_deep { 200 } else { 12 }) {
                    0 => {}
                    1 => {
                        layout_parent.insert(id, 1 + below(total));
                    }
                    _ if is_deep => {
                        layout_parent.insert(id, id - 1 - below(id.min(3) - 1));
                    }
                    _ => {
                        layout_parent.insert(id, 1 + below(id - 1));
                    }
                }
            }
            let mut tree = LayoutTree::new(&layout_parent);
            for _ in 0..if is_deep { 12 } else { 4 } {
                let mut id = 1;
                for _ in 0..8 {
                    // 同じノードを続けて調べることも、替えながら調べることもある
                    if below(3) == 0 {
                        id = 1 + below(total);
                    }
                    // どのノードでもない id も調べる
                    let ancestor = 1 + below(total + 1);
                    let above = chain(&layout_parent, id).0;
                    let distance = above.iter().position(|&above| above == ancestor);
                    let found = tree.is_descendant(&layout_parent, id, ancestor);
                    assert_eq!(
                        found,
                        distance.is_some(),
                        "{layout_parent:?} {id} {ancestor}"
                    );
                    far += usize::from(distance.is_some_and(|distance| distance > NEAR));
                    under += usize::from(found && id != ancestor);
                }
                let largest = LargestAbove::new(&layout_parent);
                let value = |id: u32| match id % 3 {
                    0 => f64::NEG_INFINITY,
                    _ => f64::from(id * 7 % 11),
                };
                for _ in 0..6 {
                    let id = 1 + below(total);
                    let (above, is_looped) = chain(&layout_parent, id);
                    let expected = above.into_iter().map(value).reduce(f64::max);
                    let found = largest.of(id, value);
                    assert_eq!(
                        found,
                        expected.filter(|_| !is_looped),
                        "{layout_parent:?} {id}"
                    );
                    looped += usize::from(is_looped);
                }
                let (id, parent) = (2 + below(total - 1), 1 + below(total));
                tree.set_parent(&mut layout_parent, id, parent);
            }
        }
        assert!(
            under > 10_000 && looped > 3_000 && far > 5_000,
            "{under} と {looped} と {far}"
        );
    }
}
