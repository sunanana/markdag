// ノードの名前と $id から、ノードを引く索引。参照を 1 件解決するたびに全部のノードを見ないために、ノードの並びごとに 1 回作る。
// 引いた結果はどれもノードの並びの順。見つからない参照の候補を探す表は、そういう参照が初めて出たときに作る
use std::cell::{OnceCell, RefCell};
use std::collections::{HashMap, HashSet};
use std::ops::Range;

use crate::model::nearest::Candidates;
use crate::parse::nameless_content;
use crate::types::OutlineNode;

pub(crate) struct ReferenceIndex<'a> {
    nodes: &'a [OutlineNode],
    // 名前 (1 行目の文字) → ノードの添字。名前が空のノードも空の名前で入れる
    names: HashMap<&'a str, Vec<usize>>,
    ref_ids: HashMap<&'a str, Vec<usize>>,
    // ノードごとの、配下のノードの終わりの添字 (subtree_ends)
    ends: OnceCell<Option<Vec<usize>>>,
    // 祖先の区間の字 → 合うノードの配下の大きさの合計。区間が 2 つ以上ある参照で、どれで絞るかを決めるのに使う
    inside: RefCell<HashMap<String, usize>>,
    // 全部のノードの添字を、名前の順に並べたもの
    sorted: OnceCell<Vec<usize>>,
    near_names: OnceCell<Candidates>,
    nameless: RefCell<Nameless>,
    // 参照に書く形 (`$` つき) の候補
    near_ref_ids: OnceCell<Candidates>,
}

// 名前のないノードの、内容の最初の行の文字。HTML を読むので、要る所までしか読まず、同じノードは 2 度読まない
#[derive(Default)]
struct Nameless {
    // 並びの順に、読んだ所まで
    read: Vec<String>,
    // 全部を読み終えたあとの、read の添字を字の順に並べたもの
    sorted: Option<Vec<usize>>,
}

impl<'a> ReferenceIndex<'a> {
    pub(crate) fn new(nodes: &'a [OutlineNode]) -> ReferenceIndex<'a> {
        let mut names: HashMap<&str, Vec<usize>> = HashMap::with_capacity(nodes.len());
        let mut ref_ids: HashMap<&str, Vec<usize>> = HashMap::new();
        for (index, node) in nodes.iter().enumerate() {
            names.entry(&node.ref_text).or_default().push(index);
            if let Some(ref_id) = &node.ref_id {
                ref_ids.entry(ref_id).or_default().push(index);
            }
        }
        ReferenceIndex {
            nodes,
            names,
            ref_ids,
            ends: OnceCell::new(),
            inside: RefCell::new(HashMap::new()),
            sorted: OnceCell::new(),
            near_names: OnceCell::new(),
            nameless: RefCell::default(),
            near_ref_ids: OnceCell::new(),
        }
    }

    /// 名前がちょうど name のノード。空の name では、名前のないノード
    pub(crate) fn named(&self, name: &str) -> impl Iterator<Item = &'a OutlineNode> + use<'a, '_> {
        self.nodes_at(self.names.get(name))
    }

    /// 名前がちょうど name のノードのうち、祖先の区間 ancestors に合う祖先を全部持ちうるもの。
    /// 区間はちょうど同じ名前に合う。strict でなければ、同じ名前のノードがどこにもない区間は、その字で始まる名前に合う。
    /// どの区間もその順に祖先に合うかは、呼ぶ側が確かめる
    pub(crate) fn named_under<'s>(
        &'s self,
        name: &str,
        ancestors: &[String],
        strict: bool,
    ) -> impl Iterator<Item = &'a OutlineNode> + use<'a, 's> {
        let nodes = self.nodes;
        let found = self.exactly(name);
        self.regions_under(ancestors, strict, found.len())
            .into_iter()
            .flat_map(move |region| {
                let start = found.partition_point(|&index| index < region.start);
                let end = found.partition_point(|&index| index < region.end);
                found.get(start..end).unwrap_or_default()
            })
            .filter_map(move |&index| nodes.get(index))
    }

    /// 名前が prefix で始まるノードのうち、祖先の区間 ancestors に合う祖先を全部持ちうるもの (named_under の strict でない側と同じ)
    pub(crate) fn starting_with_under(
        &self,
        prefix: &str,
        ancestors: &[String],
    ) -> impl Iterator<Item = &'a OutlineNode> + use<'a> {
        let nodes = self.nodes;
        let found = self.starting(prefix);
        let regions = self.regions_under(ancestors, false, found.len());
        let inside: usize = regions.iter().map(ExactSizeIterator::len).sum();
        // 祖先の配下から名前の合うものを選ぶのと、名前の合うものを全部返すのと、少ないほうを調べる
        let indexes: Vec<usize> = if inside < found.len() {
            regions
                .into_iter()
                .flatten()
                .filter(|&index| self.name(index).starts_with(prefix))
                .collect()
        } else {
            let mut indexes = found.to_vec();
            indexes.sort_unstable();
            indexes
        };
        indexes
            .into_iter()
            .filter_map(move |index| nodes.get(index))
    }

    // 祖先の区間のうち、合うノードの配下の合計がいちばん少ないものの配下 (ノードの添字の範囲、重なりなく昇順)。
    // 合うノードが limit より少ない区間がないか、並びから配下が決まらなければ、絞らずに全部
    fn regions_under(&self, ancestors: &[String], strict: bool, limit: usize) -> Vec<Range<usize>> {
        let around = |ancestor: &String| {
            if strict || self.has_name(ancestor) {
                self.exactly(ancestor)
            } else {
                self.starting(ancestor)
            }
        };
        // 合うノードのない区間が 1 つでもあれば、祖先を全部持つノードはない
        if ancestors.iter().any(|ancestor| around(ancestor).is_empty()) {
            return Vec::new();
        }
        let few = |ancestor: &&String| around(ancestor).len() < limit;
        let mut choices = ancestors.iter().filter(few).peekable();
        let ends = choices.peek().and_then(|_| {
            self.ends
                .get_or_init(|| subtree_ends(self.nodes))
                .as_deref()
        });
        let fewest = ends.and_then(|ends| {
            if let [_] = ancestors {
                return choices.next();
            }
            choices.min_by_key(|ancestor| {
                let mut inside = self.inside.borrow_mut();
                if let Some(&inside) = inside.get(ancestor.as_str()) {
                    return inside;
                }
                let sizes = around(ancestor).iter().map(|&index| ends[index] - index);
                *inside.entry(ancestor.to_string()).or_insert(sizes.sum())
            })
        });
        let (Some(around), Some(ends)) = (fewest.map(around), ends) else {
            return std::iter::once(0..self.nodes.len()).collect();
        };
        let mut around = around.to_vec();
        around.sort_unstable();
        let mut regions: Vec<Range<usize>> = Vec::with_capacity(around.len());
        for ancestor in around {
            // 合う祖先が入れ子なら、内側の配下は外側に入っている
            if regions.last().is_none_or(|last| last.end <= ancestor) {
                regions.push(ancestor + 1..ends[ancestor]);
            }
        }
        regions
    }

    fn name(&self, index: usize) -> &'a str {
        self.nodes
            .get(index)
            .map_or("", |node| node.ref_text.as_str())
    }

    // 名前がちょうど name のノードの添字 (昇順)
    fn exactly(&self, name: &str) -> &[usize] {
        self.names.get(name).map_or(&[], Vec::as_slice)
    }

    // 名前が prefix で始まるノードの添字 (名前の順)
    fn starting(&self, prefix: &str) -> &[usize] {
        let name = |index: usize| self.name(index);
        let sorted = self
            .sorted
            .get_or_init(|| text_order(self.nodes.len(), &name));
        starting_in(sorted, prefix, &name)
    }

    /// 名前のないノードに、内容の最初の行の文字が prefix で始まるものがあるか
    pub(crate) fn has_nameless_starting(&self, prefix: &str) -> bool {
        let Nameless { read, sorted } = &mut *self.nameless.borrow_mut();
        if read.len() == self.exactly("").len() {
            let text = |index: usize| read[index].as_str();
            let sorted = sorted.get_or_insert_with(|| text_order(read.len(), &text));
            return !starting_in(sorted, prefix, &text).is_empty();
        }
        if read.iter().any(|content| content.starts_with(prefix)) {
            return true;
        }
        for node in self.named("").skip(read.len()) {
            let content = nameless_content(&node.html);
            let is_found = content.starts_with(prefix);
            read.push(content);
            if is_found {
                return true;
            }
        }
        false
    }

    pub(crate) fn has_name(&self, name: &str) -> bool {
        self.names.contains_key(name)
    }

    /// ref_id は `$` を除いた字
    pub(crate) fn with_ref_id(
        &self,
        ref_id: &str,
    ) -> impl Iterator<Item = &'a OutlineNode> + use<'a, '_> {
        self.nodes_at(self.ref_ids.get(ref_id))
    }

    /// $id が ref_id (`$` を除いた字) のノードの数
    pub(crate) fn count_ref_id(&self, ref_id: &str) -> usize {
        self.ref_ids.get(ref_id).map_or(0, Vec::len)
    }

    fn nodes_at<'s>(
        &'s self,
        indexes: Option<&'s Vec<usize>>,
    ) -> impl Iterator<Item = &'a OutlineNode> + use<'a, 's> {
        let nodes = self.nodes;
        indexes
            .into_iter()
            .flatten()
            .filter_map(move |&index| nodes.get(index))
    }

    pub(crate) fn closest_name(&self, name: &str) -> Option<String> {
        self.near_names
            .get_or_init(|| {
                let first = |index: usize, node: &OutlineNode| {
                    self.names
                        .get(node.ref_text.as_str())
                        .and_then(|indexes| indexes.first())
                        == Some(&index)
                };
                let nodes = self.nodes.iter().enumerate();
                nodes
                    .filter(|(index, node)| first(*index, node))
                    .map(|(_, node)| node.ref_text.as_str())
                    .collect()
            })
            .closest(name)
    }

    /// reference は `$` つきの字。返す候補も `$` つき
    pub(crate) fn closest_ref_id(&self, reference: &str) -> Option<String> {
        self.near_ref_ids
            .get_or_init(|| {
                let ref_ids = self.nodes.iter().filter_map(|node| node.ref_id.as_ref());
                ref_ids.map(|id| format!("${id}")).collect()
            })
            .closest(reference)
    }
}

// count 個の文字の添字を、字の順に並べたもの
fn text_order<'t>(count: usize, text: &dyn Fn(usize) -> &'t str) -> Vec<usize> {
    let mut sorted: Vec<usize> = (0..count).collect();
    sorted.sort_unstable_by_key(|&index| text(index));
    sorted
}

// text_order の並びのうち、prefix で始まる文字の添字。同じ字で始まる文字は、字の順では 1 か所に続いて並ぶ
fn starting_in<'s, 't>(
    sorted: &'s [usize],
    prefix: &str,
    text: &dyn Fn(usize) -> &'t str,
) -> &'s [usize] {
    let start = sorted.partition_point(|&index| text(index) < prefix);
    let rest = sorted.get(start..).unwrap_or_default();
    let count = rest.partition_point(|&index| text(index).starts_with(prefix));
    rest.get(..count).unwrap_or_default()
}

// ノードの並びが先行順 (親が先で、配下がすぐ後ろに続いて並ぶ) なら、ノードごとの、配下の終わりの次の添字。
// 外から渡されたノードの並びは先行順とは限らないので、id の重なりや、前にいない親が 1 つでもあれば None
fn subtree_ends(nodes: &[OutlineNode]) -> Option<Vec<usize>> {
    let mut ends = vec![nodes.len(); nodes.len()];
    let mut ids: HashSet<u32> = HashSet::with_capacity(nodes.len());
    // いまのノードの祖先 (根の側から)
    let mut open: Vec<usize> = Vec::new();
    for (index, node) in nodes.iter().enumerate() {
        while let Some(&last) = open.last()
            && Some(nodes[last].id) != node.parent
        {
            ends[last] = index;
            open.pop();
        }
        let parent_is_missing = open.is_empty() && node.parent.is_some();
        if parent_is_missing || !ids.insert(node.id) {
            return None;
        }
        open.push(index);
    }
    Some(ends)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse::parse_document;

    // 名前のないノードの中身は、当たる所までしか読まない。続きは、次の参照が当たらなかったときに読む
    #[test]
    fn nameless_contents_are_read_only_as_far_as_needed() {
        let code: String = ["aa", "bb", "ab", "cc"]
            .map(|text| format!("```\n{text}\n```\n\n"))
            .concat();
        let parsed = parse_document(&format!("# R\n\n{code}"));
        let index = ReferenceIndex::new(&parsed.nodes);
        // (参照の字, 当たるか, そのあとまでに読んだ数)
        let steps = [
            ("a", true, 1),
            ("aa", true, 1),
            ("ab", true, 3),
            ("b", true, 3),
            ("x", false, 4),
            ("c", true, 4),
            ("ac", false, 4),
        ];
        for (prefix, found, read) in steps {
            assert_eq!(index.has_nameless_starting(prefix), found, "{prefix}");
            assert_eq!(index.nameless.borrow().read.len(), read, "{prefix}");
        }
    }
}
