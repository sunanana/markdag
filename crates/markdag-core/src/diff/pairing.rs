// 前と後のノードを組にする。$id、同じ親の中の同じもの、同じ親の中の似たもの、別の親へ動いたもの、同じ親の中に 1 つずつ残った表・コード・
// 画像、の順に決め、決めた組は取り消さない。
// 1 つのノードは 1 回だけ組になる。計算の量が上限を超えたら、同じもの探しは目印を使う粗い形にし、似たもの探しは残りをやめる。
use std::cmp::{Ordering, Reverse};
use std::collections::{BTreeMap, BinaryHeap, HashMap, HashSet};
use std::hash::Hash;
use std::ops::Range;

use super::sequence::{
    Holders, Interner, NamedId, Phrase, Scorer, Tally, Vocabulary, WordIndex, Work, bytes_of,
    common_names, counted, degree, longest_increasing,
};
use super::shape::{CompareTree, ContentKind, Entry, Marks, Name};
use super::types::MatchReason;
use crate::model::util::to_u32;

const TEXT_WEIGHT: f64 = 0.55;
const CHILD_WEIGHT: f64 = 0.30;
const POSITION_WEIGHT: f64 = 0.15;
// 同じ親の中で、似たものとみなす下限 (文字か、子のどちらか)
const SIMILAR_TEXT: f64 = 0.5;
const SIMILAR_CHILDREN: f64 = 0.5;
// 別の親へ動いた、似たものとみなす文字の下限
const MOVED_TEXT: f64 = 0.75;
// 入れ物どうしを組にする、中の項目の重なりの下限
const SHARED_ITEMS: f64 = 0.5;
// 入れ物どうしの重なりを数える計算の量の上限 (入れ物が深く続くときだけ効く)
const CONTAINER_WORK: u64 = 4_000_000;
// 似ている見込みを見積もらずに、全部の相手と比べる、相手の数
const FEW: usize = 4;
// 似たものの候補を 1 つ持って、取り出す計算の量
const CANDIDATE_COST: u64 = 4;
// 似ている見込みの見積もりに使ってよい、相手 1 つあたりの計算の量。見積もりは候補を減らして速くするためのものなので、
// 正しい点数を求めるのと同じくらいかかるなら、見積もらずに全部を候補にする
const ESTIMATE_WORK: u64 = 100;
// 候補の点数の上限を、この数の段に分けて持つ
const BOUND_STEPS: f64 = 4093.0;
// 候補の、後のノードの添字のビットの数
const NEXT_BITS: u32 = 20;

/// 組の一覧。添字は比べる木の entries と同じ
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Pairing {
    /// 前のノードごとの、後の相手 (消えたノードは None)
    pub(super) next_of: Vec<Option<usize>>,
    /// 後のノードごとの、前の相手 (足したノードは None)
    pub(super) base_of: Vec<Option<usize>>,
    /// 後のノードごとの、組にした理由
    pub(super) reasons: Vec<Option<MatchReason>>,
}

pub(super) fn pair_nodes(base: &CompareTree, next: &CompareTree, work: &mut Work) -> Pairing {
    let mut matcher = Matcher::new(base, next, work);
    matcher.pair_all();
    matcher.pairing
}

// 配下まで全部同じかを見分けるもの。子は番号の並びにする
#[derive(PartialEq, Eq, Hash)]
struct Whole<'t> {
    kind: ContentKind,
    name: &'t Name,
    body: &'t str,
    details: Option<&'t str>,
    marks: &'t Marks,
    children: Vec<u32>,
}

// 前か後の片方の木と、ノードごとに引くもの
struct Side<'t> {
    tree: &'t CompareTree,
    // 名前の番号と、配下まで含めた全部の番号
    ids: Vec<NamedId>,
    // 子の名前の番号 (小さい順)
    child_names: Vec<Vec<u32>>,
    // 兄弟の中の位置 (先頭が 0、終わりが 1)
    positions: Vec<f64>,
    // 比べる木での深さ (最上位が 0)
    depths: Vec<u32>,
    searched: Vec<Searched>,
}

// そのノードの、終わった似たもの探し。同じ探しに入った 2 つのノードがどちらも残っていれば、似ていないと分かっているので、
// ドキュメント全体では探し直さない。同じ親の中で文字の下限 (SIMILAR_TEXT) に届かなければ、ドキュメント全体の下限 (MOVED_TEXT) にも
// 届かないが、逆は言えないので、どちらで探したかを分けて覚える
#[derive(Debug, Clone, Copy, Default)]
struct Searched {
    // 同じ親の中で探した回の番号 (1 から。まだなら 0)
    siblings: u32,
    // ドキュメント全体で探したか
    document: bool,
}

impl Searched {
    fn with(self, other: Searched) -> bool {
        (self.siblings > 0 && self.siblings == other.siblings) || (self.document && other.document)
    }
}

impl<'t> Side<'t> {
    fn new(
        tree: &'t CompareTree,
        names: &mut Interner<&'t Name>,
        wholes: &mut Interner<Whole<'t>>,
    ) -> Self {
        let mut side = Side {
            tree,
            ids: vec![(0, 0); tree.entries.len()],
            child_names: vec![Vec::new(); tree.entries.len()],
            positions: vec![0.0; tree.entries.len()],
            depths: Vec::with_capacity(tree.entries.len()),
            searched: vec![Searched::default(); tree.entries.len()],
        };
        for entry in &tree.entries {
            let depth = entry.parent.map_or(0, |parent| side.depths[parent] + 1);
            side.depths.push(depth);
        }
        side.place(&tree.top);
        // 子は親より後ろにあるので、終わりから見ると子の番号が先に決まる
        for (at, entry) in tree.entries.iter().enumerate().rev() {
            let shape = &entry.shape;
            let whole = Whole {
                kind: shape.kind,
                name: &shape.name,
                body: &shape.body,
                details: shape.details.as_deref(),
                marks: &entry.marks,
                children: entry
                    .children
                    .iter()
                    .map(|&child| side.ids[child].1)
                    .collect(),
            };
            side.ids[at] = (names.id(&shape.name), wholes.id(whole));
            side.child_names[at] = entry
                .children
                .iter()
                .map(|&child| side.ids[child].0)
                .collect();
            side.child_names[at].sort_unstable();
            side.place(&entry.children);
        }
        side
    }

    fn place(&mut self, siblings: &[usize]) {
        let last = siblings.len().saturating_sub(1).max(1) as f64;
        for (order, &at) in siblings.iter().enumerate() {
            self.positions[at] = order as f64 / last;
        }
    }

    fn entry(&self, at: usize) -> &'t Entry {
        &self.tree.entries[at]
    }

    // 入れ物でないノード
    fn nodes(&self) -> impl Iterator<Item = usize> + use<'t> {
        let entries = &self.tree.entries;
        (0..entries.len()).filter(move |&at| !entries[at].container)
    }

    // ノードの名前を語に分けたもの。持てる大きさを超えるなら None
    fn phrases(
        &self,
        nodes: &[usize],
        words: &mut Vocabulary<'t>,
        work: &mut Work,
    ) -> Option<Vec<Phrase>> {
        (nodes.iter())
            .map(|&at| words.phrase(&self.entry(at).shape.name.text, work))
            .collect()
    }

    // その名前のノードがドキュメント全体で 1 つだけなら、そのノード
    fn only_named(&self, name: u32) -> Option<usize> {
        let mut named = self.nodes().filter(|&at| self.ids[at].0 == name);
        named.next().filter(|_| named.next().is_none())
    }
}

// 似たものを探す範囲
#[derive(Clone, Copy, PartialEq)]
enum Reach {
    Siblings,
    Document,
}

// 点数 (0 以上)。0 以上の小数は、ビットの並びを整数として比べても同じ順になる
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Score(u64);

impl Score {
    fn of(value: f64) -> Self {
        Score(value.max(0.0).to_bits())
    }

    fn value(self) -> f64 {
        f64::from_bits(self.0)
    }
}

// 似たものの候補 1 つ。数が多いので 32 ビットに詰める: 点数の上限 (実際より低くならないように切り上げた段) と、
// 後のノード (探している並びの中の添字。上のものほど大きい数にする)。先に見るものほど大きい
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Candidate(u32);

impl Candidate {
    const LAST: u32 = (1 << NEXT_BITS) - 1;

    fn new(most: Score, to: u32) -> Self {
        let steps = (most.value() * BOUND_STEPS) as u32 + 1;
        Candidate(steps << NEXT_BITS | (Self::LAST - to))
    }

    fn most(self) -> Score {
        Score::of(f64::from(self.0 >> NEXT_BITS) / BOUND_STEPS)
    }

    fn to(self) -> u32 {
        Self::LAST - (self.0 & Self::LAST)
    }
}

// 似たもの探しで次に見るもの。前のノード 1 つに 1 つだけ持つ。先に見るものほど大きい: 前の図で浅いもの、点数の高いもの、上のもの
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Turn {
    depth: Reverse<u32>,
    score: Score,
    // 前のノード (探している並びの中の添字)
    row: Reverse<u32>,
    // 残りの候補の中で一番よい、後のノード。None なら、まだ確かめていなくて、score は残りの候補の点数の上限
    to: Option<u32>,
}

// 似たもの探しの途中のもの
struct Search<'t> {
    left: Vec<usize>,
    right: Vec<usize>,
    reach: Reach,
    words: Vocabulary<'t>,
    base_phrases: Vec<Phrase>,
    next_phrases: Vec<Phrase>,
    scorer: Scorer,
    // right の名前の、番号 (Matcher の next_names) の範囲
    names: Range<u32>,
    // 前のノードごとの、まだ比べていない後のノードの数
    fresh: Vec<usize>,
    // 前のノードごとの、相手になっていない候補
    rows: Vec<BinaryHeap<Candidate>>,
    turns: BinaryHeap<Turn>,
    // 候補を確かめる間だけ、確かめ終えたものを置く所
    checked: Vec<Candidate>,
}

// 前のノード 1 つと似ている見込みのある、後のノードを探すもの
struct Finder {
    words: WordIndex,
    // 子の名前から、その子を持つ後のノードを引く
    parents: Holders,
    same_chars: Tally,
    same_children: Tally,
}

struct Matcher<'t, 'w> {
    base: Side<'t>,
    next: Side<'t>,
    // 後のノードごとの、違う名前に上から順に付けた番号 (Side の番号は前と共通なので、続きの番号にならない)
    next_names: Vec<u32>,
    pairing: Pairing,
    // 同じ親の中の似たもの探しの回数
    rounds: u32,
    // 組になったが、まだ子を比べていない親 (None は「一番上」)
    open: Vec<(Option<usize>, Option<usize>)>,
    // 似ている見込みの見積もりに使ってよい、相手 1 つあたりの計算の量
    estimate_work: u64,
    work: &'w mut Work,
}

impl<'t, 'w> Matcher<'t, 'w> {
    fn new(base: &'t CompareTree, next: &'t CompareTree, work: &'w mut Work) -> Self {
        let mut names = Interner::new();
        let mut wholes = Interner::new();
        let base_side = Side::new(base, &mut names, &mut wholes);
        let next_side = Side::new(next, &mut names, &mut wholes);
        let mut own = Interner::new();
        Matcher {
            next_names: next_side.ids.iter().map(|ids| own.id(ids.0)).collect(),
            base: base_side,
            next: next_side,
            rounds: 0,
            pairing: Pairing {
                next_of: vec![None; base.entries.len()],
                base_of: vec![None; next.entries.len()],
                reasons: vec![None; next.entries.len()],
            },
            open: vec![(None, None)],
            estimate_work: ESTIMATE_WORK,
            work,
        }
    }

    fn pair_all(&mut self) {
        self.pair_same_ids();
        self.pair_below();
        self.pair_moved();
        self.pair_last_blocks();
        self.pair_containers();
        self.work.forget();
    }

    fn pair(&mut self, base: usize, next: usize, reason: MatchReason) {
        self.pairing.next_of[base] = Some(next);
        self.pairing.base_of[next] = Some(base);
        self.pairing.reasons[next] = Some(reason);
        self.open.push((Some(base), Some(next)));
    }

    fn free_base(&self, nodes: impl IntoIterator<Item = usize>) -> Vec<usize> {
        let free = |at: &usize| self.pairing.next_of[*at].is_none();
        nodes.into_iter().filter(free).collect()
    }

    fn free_next(&self, nodes: impl IntoIterator<Item = usize>) -> Vec<usize> {
        let free = |at: &usize| self.pairing.base_of[*at].is_none();
        nodes.into_iter().filter(free).collect()
    }

    fn pair_same_ids(&mut self) {
        let ref_id = |side: &Side<'_>, at: usize| side.entry(at).marks.ref_id.clone();
        let pairs = only_pairs(
            self.base
                .nodes()
                .filter_map(|at| Some((ref_id(&self.base, at)?, at))),
            self.next
                .nodes()
                .filter_map(|at| Some((ref_id(&self.next, at)?, at))),
        );
        for (base, next) in pairs {
            self.pair(base, next, MatchReason::Id);
        }
    }

    fn pair_children(&mut self, base_parent: Option<usize>, next_parent: Option<usize>) {
        let base_children = self.base.tree.children(base_parent);
        let next_children = self.next.tree.children(next_parent);
        let left = self.free_base(base_children.iter().copied());
        let right = self.free_next(next_children.iter().copied());
        if left.is_empty() || right.is_empty() {
            return;
        }
        self.pair_same_names(&left, &right);
        let left = self.free_base(left);
        let right = self.free_next(right);
        let roots = base_parent.is_none() && base_children.len() == 1 && next_children.len() == 1;
        match (roots, &left[..], &right[..]) {
            // 図のルートは、書き換えて似ていなくなっても組にする
            (true, &[base], &[next]) => {
                if self.may_pair(base, next) && !self.root_went_below(base, next) {
                    self.pair(base, next, MatchReason::Similar);
                }
            }
            _ => {
                self.pair_similar_siblings(left, right);
            }
        }
    }

    fn pair_same_names(&mut self, left: &[usize], right: &[usize]) {
        let base: Vec<NamedId> = left.iter().map(|&at| self.base.ids[at]).collect();
        let next: Vec<NamedId> = right.iter().map(|&at| self.next.ids[at]).collect();
        let pairs = common_names(&base, &next, self.work)
            .unwrap_or_else(|| pairs_between_landmarks(&base, &next));
        for (from, to) in pairs {
            self.pair(left[from], right[to], MatchReason::Exact);
        }
        // 残りは並びが変わったもの。同じ名前がいくつもあれば、配下まで同じものを先に、あとは順に組にする
        for id_of in [|id: NamedId| id.1, |id: NamedId| id.0] {
            let mut waiting: HashMap<u32, Vec<usize>> = HashMap::new();
            for at in self.free_next(right.iter().copied()).into_iter().rev() {
                waiting
                    .entry(id_of(self.next.ids[at]))
                    .or_default()
                    .push(at);
            }
            for at in self.free_base(left.iter().copied()) {
                let same = waiting
                    .get_mut(&id_of(self.base.ids[at]))
                    .and_then(Vec::pop);
                if let Some(same) = same {
                    self.pair(at, same, MatchReason::Exact);
                }
            }
        }
    }

    // 名前のないノードは、種類が違えば名前や中身では組にしない
    fn may_pair(&self, base: usize, next: usize) -> bool {
        let (base, next) = (&self.base.entry(base).shape, &self.next.entry(next).shape);
        base.kind == next.kind || (base.name.nameless.is_none() && next.name.nameless.is_none())
    }

    // 最上位が 1 つどうしのとき、上に見出しを足した (か、上の見出しを消した) ために、ルートが下へ (下から) 動いたと読むか。
    // 同じ名前のノードが前にも後にも 1 つだけあって、その 2 つの子が、最上位どうしの子より離れていなければ、動いたと読む
    fn root_went_below(&self, base_root: usize, next_root: usize) -> bool {
        let children = |base, next| self.same_children(base, next).unwrap_or(1.0);
        let went = |name: u32| {
            let (Some(base), Some(next)) = (self.base.only_named(name), self.next.only_named(name))
            else {
                return false;
            };
            self.pairing.next_of[base].is_none()
                && self.pairing.base_of[next].is_none()
                && children(base, next) >= children(base_root, next_root)
        };
        went(self.base.ids[base_root].0) || went(self.next.ids[next_root].0)
    }

    // 子の一致 (名前が同じ子の数 × 2 ÷ 両方の子の数の合計)。どちらにも子がなければ None
    fn same_children(&self, base: usize, next: usize) -> Option<f64> {
        let same = same_count(&self.base.child_names[base], &self.next.child_names[next]);
        self.children_degree(base, next, same)
    }

    fn children_degree(&self, base: usize, next: usize, same: u32) -> Option<f64> {
        let total = self.base.child_names[base].len() + self.next.child_names[next].len();
        (total > 0).then(|| degree(same as usize, total))
    }

    // 組になったが、まだ子を比べていない親の子を、上から下へ、組ができなくなるまで比べる
    fn pair_below(&mut self) {
        while let Some((base_parent, next_parent)) = self.open.pop() {
            self.pair_children(base_parent, next_parent);
        }
    }

    // 別の親へ動いたものを、残り全体で比べて組にする。同じものがあるノードは同じものと、ないノードは似たものと組にする。
    // 前の図で浅いノードから順に見て、組ができるたびに先にその配下を比べる (動いた枝の中で書き換えたノードを、別の場所のコピーと
    // 組にしないためと、枝の頭の相手を、枝の中のノードが先に取らないため)
    fn pair_moved(&mut self) {
        let deepest = self.base.depths.iter().copied().max().unwrap_or(0);
        // 似ているかは組の決まり方で変わらないので、同じものの相手を取られたノードがなければ、似たものを 2 回は探さない
        let mut look_for_similar = true;
        loop {
            let same = self.moved_same();
            let held = self.work.held();
            let mut search = (look_for_similar.then(|| self.search_moved(&same))).flatten();
            let mut same = self.in_order_from_top(same).into_iter().peekable();
            let (mut found, mut robbed) = (false, false);
            for depth in 0..=deepest {
                while let Some((_, base, next)) = same.next_if(|&(due, _, _)| due <= depth) {
                    let base_free = self.pairing.next_of[base].is_none();
                    let next_free = self.pairing.base_of[next].is_none();
                    if base_free && next_free {
                        self.pair(base, next, MatchReason::Exact);
                        self.pair_below();
                        found = true;
                    } else {
                        robbed |= base_free || next_free;
                    }
                }
                let Some(search) = &mut search else {
                    continue;
                };
                while let Some((base, next)) = self.next_similar(search, depth) {
                    self.pair(base, next, MatchReason::Similar);
                    self.pair_below();
                    found = true;
                }
            }
            self.work.release(self.work.held() - held);
            if !found {
                break;
            }
            look_for_similar = robbed;
        }
    }

    // 残りのうち、配下まで同じものか、名前が同じものが、前と後に 1 つずつだけある組
    fn moved_same(&mut self) -> Vec<(usize, usize)> {
        let left = self.free_base(self.base.nodes());
        let right = self.free_next(self.next.nodes());
        if left.is_empty() || right.is_empty() {
            return Vec::new();
        }
        if !self.work.take((left.len() + right.len()) as u64) {
            return Vec::new();
        }
        let mut same = Vec::new();
        for id_of in [|id: NamedId| id.1, |id: NamedId| id.0] {
            same.extend(only_pairs(
                left.iter().map(|&at| (id_of(self.base.ids[at]), at)),
                right.iter().map(|&at| (id_of(self.next.ids[at]), at)),
            ));
        }
        // 名前が前と後に 1 つずつなら、配下まで同じ相手もそのノードなので、1 つのノードの相手は食い違わない
        same.sort_unstable();
        same.dedup();
        same
    }

    // 残りのうち、同じものの相手がない (same に入っていない) ノードどうしの、似たもの探しを始める
    fn search_moved(&mut self, same: &[(usize, usize)]) -> Option<Search<'t>> {
        let base_done: HashSet<usize> = same.iter().map(|pair| pair.0).collect();
        let next_done: HashSet<usize> = same.iter().map(|pair| pair.1).collect();
        let mut left = self.free_base(self.base.nodes());
        let mut right = self.free_next(self.next.nodes());
        left.retain(|at| !base_done.contains(at));
        right.retain(|at| !next_done.contains(at));
        let fresh = self.fresh_counts(&left, &right);
        left = (left.into_iter().zip(&fresh))
            .filter_map(|(at, &fresh)| (fresh > 0).then_some(at))
            .collect();
        let fresh = fresh.into_iter().filter(|&fresh| fresh > 0).collect();
        let search = self.start_search(left, right, Reach::Document, fresh)?;
        for &at in &search.left {
            self.base.searched[at].document = true;
        }
        for &at in &search.right {
            self.next.searched[at].document = true;
        }
        Some(search)
    }

    // ドキュメント全体で探すときの、前のノードごとの、まだ比べていない後のノードの数
    fn fresh_counts(&self, left: &[usize], right: &[usize]) -> Vec<usize> {
        // 同じ親の中で探した回 (0 は全部の回) ごとの、後のノードの数。真の側は、ドキュメント全体で探していないものだけの数
        let mut counts: HashMap<(u32, bool), usize> = HashMap::new();
        for &at in right {
            let searched = self.next.searched[at];
            for unsearched in [false, true] {
                if unsearched && searched.document {
                    continue;
                }
                *counts.entry((0, unsearched)).or_default() += 1;
                if searched.siblings > 0 {
                    *counts.entry((searched.siblings, unsearched)).or_default() += 1;
                }
            }
        }
        let count = |siblings: u32, unsearched: bool| {
            counts.get(&(siblings, unsearched)).copied().unwrap_or(0)
        };
        (left.iter().map(|&at| self.base.searched[at]))
            .map(|searched| match searched.siblings {
                0 => count(0, searched.document),
                round => count(0, searched.document) - count(round, searched.document),
            })
            .collect()
    }

    // 前の図で浅いノードから順に並べて、組にする深さを付ける。前でも後でも、祖先の組が先に来る
    // (前と後で上下が逆の組どうしは、前の順)。祖先を先にするために繰り上げた組の深さは、あとに続く組に合わせる
    fn in_order_from_top(&self, mut wanted: Vec<(usize, usize)>) -> Vec<(u32, usize, usize)> {
        let depth_of = |wanted: &(usize, usize)| self.base.depths[wanted.0];
        wanted.sort_unstable_by_key(|wanted| (depth_of(wanted), *wanted));
        let nearest_above =
            |side: &Side<'_>, end_of: fn(&(usize, usize)) -> usize| -> Vec<Option<usize>> {
                let mut own = vec![None; side.tree.entries.len()];
                for (order, wanted) in wanted.iter().enumerate() {
                    own[end_of(wanted)] = Some(order);
                }
                let mut above: Vec<Option<usize>> = Vec::with_capacity(own.len());
                for entry in &side.tree.entries {
                    // 親は子より前にある
                    above.push(
                        entry
                            .parent
                            .and_then(|parent| own[parent].or(above[parent])),
                    );
                }
                wanted.iter().map(|wanted| above[end_of(wanted)]).collect()
            };
        let above_base = nearest_above(&self.base, |wanted| wanted.0);
        let above_next = nearest_above(&self.next, |wanted| wanted.1);
        let mut seen = vec![false; wanted.len()];
        let mut listed = vec![false; wanted.len()];
        let mut ordered = Vec::with_capacity(wanted.len());
        for first in 0..wanted.len() {
            let mut waiting = vec![first];
            while let Some(&order) = waiting.last() {
                seen[order] = true;
                let above = [above_base[order], above_next[order]].into_iter().flatten();
                if let Some(earlier) = above.into_iter().find(|&above| !seen[above]) {
                    waiting.push(earlier);
                    continue;
                }
                waiting.pop();
                if !std::mem::replace(&mut listed[order], true) {
                    let (base, next) = wanted[order];
                    ordered.push((depth_of(&wanted[order]), base, next));
                }
            }
        }
        let mut due = u32::MAX;
        for (depth, _, _) in ordered.iter_mut().rev() {
            due = due.min(*depth);
            *depth = due;
        }
        ordered
    }

    // 同じ親の中の似たものを、点数の高い順に組にする
    fn pair_similar_siblings(&mut self, left: Vec<usize>, right: Vec<usize>) {
        self.rounds += 1;
        for &at in &left {
            self.base.searched[at].siblings = self.rounds;
        }
        for &at in &right {
            self.next.searched[at].siblings = self.rounds;
        }
        let held = self.work.held();
        let fresh = vec![right.len(); left.len()];
        if let Some(mut search) = self.start_search(left, right, Reach::Siblings, fresh) {
            while let Some((base, next)) = self.next_similar(&mut search, u32::MAX) {
                self.pair(base, next, MatchReason::Similar);
            }
        }
        self.work.release(self.work.held() - held);
    }

    // 似たものを探し始める。fresh は、前のノードごとの、まだ比べていない後のノードの数。相手がいないか、持てる大きさを超えれば None。
    // 探す間に持つものの大きさは work に足したままにするので、探し終えたら、始める前の大きさまで戻す
    fn start_search(
        &mut self,
        left: Vec<usize>,
        right: Vec<usize>,
        reach: Reach,
        fresh: Vec<usize>,
    ) -> Option<Search<'t>> {
        if left.is_empty() || right.is_empty() {
            return None;
        }
        if right.len() > Candidate::LAST as usize {
            self.work.limited = true;
            return None;
        }
        let mut words = Vocabulary::new();
        let base_phrases = self.base.phrases(&left, &mut words, self.work)?;
        let next_phrases = self.next.phrases(&right, &mut words, self.work)?;
        let bytes = bytes_of::<BinaryHeap<Candidate>>(left.len())
            + bytes_of::<usize>(left.len())
            + bytes_of::<Turn>(left.len())
            + bytes_of::<Candidate>(right.len());
        if !self.work.hold(bytes) {
            return None;
        }
        let scorer = Scorer::new(&base_phrases, &next_phrases, &words, self.work)?;
        let names = right.iter().map(|&at| self.next_names[at]);
        let names = names.clone().min()?..names.max()? + 1;
        let mut search = Search {
            rows: Vec::with_capacity(left.len()),
            turns: BinaryHeap::with_capacity(left.len()),
            checked: Vec::with_capacity(right.len()),
            left,
            right,
            reach,
            words,
            base_phrases,
            next_phrases,
            scorer,
            names,
            fresh,
        };
        // 途中で計算の量が足りなくなっても、そこまでに集めた候補の組は決められるようにする
        let aside = self.work.set_aside(4);
        self.find_candidates(&mut search);
        self.work.give_back(aside);
        Some(search)
    }

    // ドキュメント全体で探すときに、前に比べて、似ていないと分かっている組か
    fn known_unlike(&self, base: usize, next: usize, reach: Reach) -> bool {
        reach == Reach::Document && self.base.searched[base].with(self.next.searched[next])
    }

    // 前のノードごとの、似ている見込みのある後のノードと、点数の上限を集める。計算の量かメモリが足りなければ、残りの前のノードの候補は探さない
    fn find_candidates(&mut self, search: &mut Search<'t>) {
        let count = search.right.len();
        let held = self.work.held();
        // 相手が少ないか、見積もるためのものを持てなければ、見積もらずに全部を候補にする
        let mut finder = None;
        if self.estimate_work > 0 && search.fresh.iter().any(|&fresh| fresh > FEW) {
            finder = self.finder(search);
        }
        let mut found: Vec<Candidate> = Vec::new();
        if !self.work.room(&mut found, count, 1) {
            return;
        }
        // 集める間だけ持つものの大きさ
        let used = self.work.held() - held;
        for row in 0..search.left.len() {
            found.clear();
            let estimated = (finder.as_mut().filter(|_| search.fresh[row] > FEW))
                .and_then(|finder| self.likely(row, search, finder, &mut found));
            let Some(score) = estimated.or_else(|| self.every(row, search, &mut found)) else {
                break;
            };
            let mut own = Vec::new();
            let enough = self.work.take(found.len() as u64 * CANDIDATE_COST)
                && self.work.room(&mut own, found.len(), 1);
            if !enough {
                break;
            }
            own.extend_from_slice(&found);
            search.rows.push(BinaryHeap::from(own));
            if !found.is_empty() {
                search.turns.push(Turn {
                    depth: Reverse(self.base.depths[search.left[row]]),
                    score,
                    row: Reverse(to_u32(row)),
                    to: None,
                });
            }
        }
        self.work.release(used);
    }

    // 似ていないと名前の長さと子だけで言えるもののほかの全部を、候補として found に足し、点数の上限を返す。
    // 計算の量が足りなければ None
    fn every(
        &mut self,
        row: usize,
        search: &Search<'t>,
        found: &mut Vec<Candidate>,
    ) -> Option<Score> {
        let (base, own) = (search.left[row], search.base_phrases[row].len());
        let mut highest = Score::of(0.0);
        self.work.take(search.right.len() as u64).then_some(())?;
        for (to, &next) in search.right.iter().enumerate() {
            if self.known_unlike(base, next, search.reach) {
                continue;
            }
            self.take_children(base, next)?;
            let other = search.next_phrases[to].len();
            let text = degree(own.min(other), own + other);
            if let Some(most) = self.score(base, next, text, search.reach) {
                highest = highest.max(most);
                found.push(Candidate::new(most, to_u32(to)));
            }
        }
        Some(highest)
    }

    fn finder(&mut self, search: &Search<'t>) -> Option<Finder> {
        let count = search.right.len();
        let held = self.work.held();
        let finder = self.work.spare(u64::MAX, |work| {
            Some(Finder {
                words: WordIndex::new(&search.next_phrases, &search.words, work)?,
                parents: parents_by_child(&self.next, &search.right, work)?,
                same_chars: Tally::new(count, work)?,
                same_children: Tally::new(count, work)?,
            })
        });
        if finder.is_none() {
            self.work.release(self.work.held() - held);
        }
        finder
    }

    // 語と子の名前の重なりから、前のノード 1 つの候補を found に足し、点数の上限を返す。見積もりに計算がかかりすぎれば None
    fn likely(
        &mut self,
        row: usize,
        search: &Search<'t>,
        finder: &mut Finder,
        found: &mut Vec<Candidate>,
    ) -> Option<Score> {
        let (base, phrase) = (search.left[row], &search.base_phrases[row]);
        let Finder {
            words,
            parents,
            same_chars,
            same_children,
        } = finder;
        same_chars.clear();
        same_children.clear();
        let most = (self.estimate_work).saturating_mul(search.fresh[row] as u64);
        let enough = self.work.spare(most, |work| {
            words.estimate(phrase, &search.words, same_chars, work)
                && counted(&self.base.child_names[base])
                    .all(|child| parents.add_shared(child, 1, same_children, work))
        });
        enough.then_some(())?;
        // 同じ親の中では、文字が似ていなくても、子が似ていれば候補になる
        if search.reach == Reach::Siblings {
            (same_children.touched().iter()).for_each(|&to| same_chars.touch(to));
        }
        let mut highest = Score::of(0.0);
        found.extend(same_chars.touched().iter().filter_map(|&to| {
            let (next, other) = (search.right[to as usize], &search.next_phrases[to as usize]);
            if self.known_unlike(base, next, search.reach) {
                return None;
            }
            let blanks = phrase.separators.min(other.separators);
            let same = (same_chars.count(to) as usize).saturating_add(blanks);
            let text = degree(
                same.min(phrase.len()).min(other.len()),
                phrase.len() + other.len(),
            );
            let most = self.score_with(base, next, text, same_children.count(to), search.reach)?;
            highest = highest.max(most);
            Some(Candidate::new(most, to))
        }));
        Some(highest)
    }

    // 前の図で depth より深くないノードの、次に決まる似たものの組。1 つずつの組になるように、返した組は次を呼ぶ前に組にしておく。
    // 点数の上限の高い候補から順に、正しい点数を求めて決めるので、組にならない候補のほとんどは、語を 1 つずつ比べずに済む。
    // 計算の量が足りなくなったら、そのノードの残りの候補を見るのをやめる
    fn next_similar(&mut self, search: &mut Search<'t>, depth: u32) -> Option<(usize, usize)> {
        while search
            .turns
            .peek()
            .is_some_and(|turn| turn.depth.0 <= depth)
        {
            let turn = search.turns.pop()?;
            let row = turn.row.0 as usize;
            let base = search.left[row];
            let best = turn.to.map(|to| search.right[to as usize]);
            let pair = best.filter(|&next| self.pairing.base_of[next].is_none());
            let free = self.pairing.next_of[base].is_none();
            if free && pair.is_none() {
                // 相手を取られたときも、残りの候補の点数は、取られた相手の点数を超えない
                if let Some((score, to)) = self.best_of(search, row, turn.score) {
                    let to = Some(to);
                    search.turns.push(Turn { score, to, ..turn });
                    continue;
                }
            }
            let rest = std::mem::take(&mut search.rows[row]);
            self.work.drop_room(rest.into_vec());
            if let Some(next) = pair.filter(|_| free) {
                return Some((base, next));
            }
        }
        None
    }

    // 前のノードの、残りの候補の中で一番よい相手 (同じ点数なら上のもの) と点数。most は、残りの候補の点数の上限。
    // なければ、または計算の量が足りなければ None
    fn best_of(
        &mut self,
        search: &mut Search<'t>,
        row: usize,
        most: Score,
    ) -> Option<(Score, u32)> {
        search.checked.clear();
        let mut best: Option<(Score, Reverse<u32>)> = None;
        // 上限に届く相手が見つかれば、残りを見ない。同じ点数の候補は上のものから出てくる
        while best.is_none_or(|(score, _)| score < most) {
            let Some(&top) = search.rows[row].peek() else {
                break;
            };
            if best.is_some_and(|(score, _)| top.most() < score) {
                break;
            }
            search.rows[row].pop();
            if self.pairing.base_of[search.right[top.to() as usize]].is_some() {
                continue;
            }
            if let Some(score) = self.exact(search, row, top.to())? {
                best = best.max(Some((score, Reverse(top.to()))));
                search.checked.push(Candidate::new(score, top.to()));
            }
        }
        search.rows[row].extend(search.checked.drain(..));
        best.map(|(score, to)| (score, to.0))
    }

    // 正しい点数。似たものとみなせなければ、中の値が None。計算の量が足りなければ None
    fn exact(&mut self, search: &mut Search<'t>, row: usize, to: u32) -> Option<Option<Score>> {
        let to = to as usize;
        let (base, next) = (search.left[row], search.right[to]);
        let (phrase, other) = (&search.base_phrases[row], &search.next_phrases[to]);
        self.take_children(base, next)?;
        let (name, next_name) = (self.base.ids[base].0, self.next_names[next]);
        let same = if let Some(same) = self.work.known(name, next_name) {
            self.work.take(CANDIDATE_COST).then_some(same)?
        } else {
            let same = (search.scorer).same_chars(phrase, other, &search.words, self.work)?;
            (self.work).remember(name, next_name, &search.names, same);
            same
        };
        let text = degree(same, phrase.len() + other.len());
        Some(self.score(base, next, text, search.reach))
    }

    // 子の一致を求める分の計算の量を使う
    fn take_children(&mut self, base: usize, next: usize) -> Option<()> {
        let children = self.base.child_names[base].len() + self.next.child_names[next].len();
        self.work.take(children as u64).then_some(())
    }

    // 文字の似ている度合いが text のときの点数。似たものとみなせなければ None
    fn score(&self, base: usize, next: usize, text: f64, reach: Reach) -> Option<Score> {
        let same = same_count(&self.base.child_names[base], &self.next.child_names[next]);
        self.score_with(base, next, text, same, reach)
    }

    fn score_with(
        &self,
        base: usize,
        next: usize,
        text: f64,
        same_children: u32,
        reach: Reach,
    ) -> Option<Score> {
        if !self.may_pair(base, next) {
            return None;
        }
        let children = self.children_degree(base, next, same_children);
        let alike_children = children.is_some_and(|same| same >= SIMILAR_CHILDREN);
        let (alike, near) = match reach {
            Reach::Siblings => (
                text >= SIMILAR_TEXT || alike_children,
                1.0 - (self.base.positions[base] - self.next.positions[next]).abs(),
            ),
            Reach::Document => (
                text >= MOVED_TEXT && (children.is_none() || alike_children),
                0.0,
            ),
        };
        let (children, child_weight) = children.map_or((0.0, 0.0), |same| (same, CHILD_WEIGHT));
        let sum = text * TEXT_WEIGHT + children * child_weight + near * POSITION_WEIGHT;
        alike.then(|| Score::of(sum / (TEXT_WEIGHT + child_weight + POSITION_WEIGHT)))
    }

    // 組になった同じ親の下 (一番上を含む) に、同じ種類の表・コード・画像が、前も後も 1 つずつだけ残っていれば、似ていなくても
    // 組にする。大きく書き換えたときも、丸ごとの削除と追加でなく、行ごとの違いを出すため
    fn pair_last_blocks(&mut self) {
        let paired = (self.pairing.next_of.iter().enumerate())
            .filter_map(|(base, next)| next.map(|next| (Some(base), Some(next))));
        let parents: Vec<_> = std::iter::once((None, None)).chain(paired).collect();
        for (base_parent, next_parent) in parents {
            let left = self.free_base(self.base.tree.children(base_parent).iter().copied());
            let right = self.free_next(self.next.tree.children(next_parent).iter().copied());
            for kind in [ContentKind::Table, ContentKind::Code, ContentKind::Image] {
                let only = |side: &Side<'_>, nodes: &[usize]| {
                    let mut own = (nodes.iter()).filter(|&&at| side.entry(at).shape.kind == kind);
                    own.next().filter(|_| own.next().is_none()).copied()
                };
                if let (Some(base), Some(next)) =
                    (only(&self.base, &left), only(&self.next, &right))
                {
                    self.pair(base, next, MatchReason::Similar);
                }
            }
        }
    }

    // 入れ物どうしを組にする。ルートの入れ物はルートの入れ物と、リストの入れ物は中の項目の組が半分以上重なるものと
    fn pair_containers(&mut self) {
        let containers = |side: &Side<'_>| -> Vec<usize> {
            let entries = &side.tree.entries;
            (0..entries.len())
                .filter(|&at| entries[at].container)
                .collect()
        };
        let (base_containers, next_containers) = (containers(&self.base), containers(&self.next));
        let reason = |matcher: &Self, base: usize, next: usize| {
            if matcher.base.ids[base].0 == matcher.next.ids[next].0 {
                MatchReason::Exact
            } else {
                MatchReason::Similar
            }
        };
        // 図のルートは先頭のノード
        if let (Some(0), Some(0)) = (base_containers.first(), next_containers.first()) {
            let reason = reason(self, 0, 0);
            self.pair(0, 0, reason);
        }
        // 入れ物の中の入れ物の項目は、外の入れ物の項目にも数える。中の入れ物は外の入れ物より後ろにあるので、終わりから足していく
        let item_counts = |side: &Side<'_>| {
            let mut counts = vec![0; side.tree.entries.len()];
            for at in (0..counts.len()).rev() {
                if let Some(outer) = side.tree.container_of(at) {
                    counts[outer] += if side.entry(at).container {
                        counts[at]
                    } else {
                        1
                    };
                }
            }
            counts
        };
        let (base_counts, next_counts) = (item_counts(&self.base), item_counts(&self.next));
        // 前の入れ物ごとの、後の入れ物ごとの、組になった項目の数
        let mut shared: HashMap<usize, BTreeMap<usize, usize>> = HashMap::new();
        for at in self.base.nodes() {
            let next = self.pairing.next_of[at].and_then(|next| self.next.tree.container_of(next));
            if let (Some(base), Some(next)) = (self.base.tree.container_of(at), next) {
                *shared.entry(base).or_default().entry(next).or_default() += 1;
            }
        }
        let mut overlaps: Vec<(f64, usize, usize)> = Vec::new();
        let mut work = Work::new(CONTAINER_WORK);
        for &base in base_containers.iter().rev() {
            let Some(mut within) = shared.remove(&base) else {
                continue;
            };
            if !work.take(within.len() as u64) {
                break;
            }
            if let Some(outer) = self.base.tree.container_of(base) {
                let outer = shared.entry(outer).or_default();
                for (next, count) in &within {
                    *outer.entry(*next).or_default() += count;
                }
            }
            while let Some((next, count)) = within.pop_last() {
                if !work.take(1) {
                    break;
                }
                if let Some(outer) = self.next.tree.container_of(next) {
                    *within.entry(outer).or_default() += count;
                }
                let total = base_counts[base] + next_counts[next];
                let overlap = 2.0 * count as f64 / total as f64;
                if overlap >= SHARED_ITEMS {
                    overlaps.push((overlap, base, next));
                }
            }
        }
        self.work.limited |= work.limited;
        overlaps.sort_unstable_by(|a, b| {
            (b.0.total_cmp(&a.0)).then_with(|| (a.1, a.2).cmp(&(b.1, b.2)))
        });
        for (_, base, next) in overlaps {
            if self.pairing.next_of[base].is_none() && self.pairing.base_of[next].is_none() {
                let reason = reason(self, base, next);
                self.pair(base, next, reason);
            }
        }
    }
}

fn parents_by_child(next: &Side<'_>, right: &[usize], work: &mut Work) -> Option<Holders> {
    let names = |&at: &usize| &next.child_names[at];
    let most = right.iter().map(|at| names(at).len()).sum();
    let groups = right.iter().map(|at| counted(names(at)));
    Holders::new(groups, most, work)
}

// 小さい順に並んだ 2 つの番号の並びに、共通のものの個数
fn same_count(base: &[u32], next: &[u32]) -> u32 {
    let (mut same, mut left, mut right) = (0, 0, 0);
    while left < base.len() && right < next.len() {
        match base[left].cmp(&next[right]) {
            Ordering::Less => left += 1,
            Ordering::Greater => right += 1,
            Ordering::Equal => {
                same += 1;
                left += 1;
                right += 1;
            }
        }
    }
    same
}

// 前と後にそれぞれ 1 つだけある同じ鍵の組。前の順
fn only_pairs<K: Hash + Eq>(
    base: impl Iterator<Item = (K, usize)>,
    next: impl Iterator<Item = (K, usize)>,
) -> Vec<(usize, usize)> {
    // 鍵ごとの、前のノードと後のノード。2 つ目があれば外す
    let mut found: HashMap<K, (Option<usize>, Option<usize>, bool)> = HashMap::new();
    for (key, at) in base {
        let (first, _, repeated) = found.entry(key).or_default();
        *repeated |= first.replace(at).is_some();
    }
    for (key, at) in next {
        let (_, first, repeated) = found.entry(key).or_default();
        *repeated |= first.replace(at).is_some();
    }
    let mut pairs: Vec<(usize, usize)> = found
        .into_values()
        .filter_map(|(base, next, repeated)| Some((base?, next?)).filter(|_| !repeated))
        .collect();
    pairs.sort_unstable();
    pairs
}

// 同じ名前の兄弟が多すぎるときの、粗い組にし方。前と後に 1 つずつだけある同じものを、順の変わらない分だけ目印にし、
// 目印と目印の間は、同じ名前のものを順に組にする
fn pairs_between_landmarks(base: &[NamedId], next: &[NamedId]) -> Vec<(usize, usize)> {
    let mut only: Vec<(usize, usize)> = Vec::new();
    for id_of in [|id: &NamedId| id.1, |id: &NamedId| id.0] {
        only.extend(only_pairs(
            base.iter().enumerate().map(|(at, id)| (id_of(id), at)),
            next.iter().enumerate().map(|(at, id)| (id_of(id), at)),
        ));
    }
    only.sort_unstable();
    only.dedup();
    let orders: Vec<usize> = only.iter().map(|pair| pair.1).collect();
    let landmarks = longest_increasing(&orders).into_iter().map(|at| only[at]);
    let mut pairs = Vec::new();
    let (mut base_from, mut next_from) = (0, 0);
    for (base_to, next_to) in landmarks.chain([(base.len(), next.len())]) {
        let mut waiting: HashMap<u32, Vec<usize>> = HashMap::new();
        for at in (next_from..next_to).rev() {
            waiting.entry(next[at].0).or_default().push(at);
        }
        for (at, id) in base.iter().enumerate().take(base_to).skip(base_from) {
            if let Some(same) = waiting.get_mut(&id.0).and_then(Vec::pop) {
                pairs.push((at, same));
            }
        }
        if base_to < base.len() {
            pairs.push((base_to, next_to));
        }
        (base_from, next_from) = (base_to + 1, next_to + 1);
    }
    pairs
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff::sequence::split_words;
    use crate::edit::blocks::ParsedSource;
    use indexmap::IndexMap;

    fn tree(source: &str) -> CompareTree {
        CompareTree::of(&ParsedSource::read(source), &IndexMap::new())
    }

    fn paired(base: &CompareTree, next: &CompareTree) -> (Pairing, bool) {
        let mut work = Work::new(super::super::PAIRING_WORK);
        let pairing = pair_nodes(base, next, &mut work);
        assert_eq!(work.held(), 0);
        (pairing, work.limited)
    }

    fn label(tree: &CompareTree, at: usize) -> String {
        let entry = &tree.entries[at];
        match (entry.container, entry.shape.name.nameless) {
            (true, _) => format!("入れ物 {}", entry.shape.name.text)
                .trim_end()
                .to_string(),
            (false, Some(kind)) => format!("{kind:?} {}", entry.shape.name.text),
            (false, None) => entry.shape.name.text.clone(),
        }
    }

    // 足した (+)、消えた (-)、名前の違う組 (a → b)、親どうしが組でない組 (↪) を並べたもの。入れ物の行は頭に「入れ物」が付く
    fn outcome(base: &str, next: &str) -> Vec<String> {
        let (base, next) = (tree(base), tree(next));
        let (pairing, limited) = paired(&base, &next);
        assert!(!limited);
        let mut lines = Vec::new();
        for (at, matched) in pairing.next_of.iter().enumerate() {
            if matched.is_none() {
                lines.push(format!("- {}", label(&base, at)));
            }
        }
        for (at, matched) in pairing.base_of.iter().enumerate() {
            let Some(before) = *matched else {
                lines.push(format!("+ {}", label(&next, at)));
                continue;
            };
            let (from, to) = (label(&base, before), label(&next, at));
            if from != to {
                lines.push(format!("{from} → {to}"));
            }
            let parent = base.entries[before].parent;
            let kept = match (parent, next.entries[at].parent) {
                (None, None) => true,
                (Some(parent), Some(now)) => pairing.next_of[parent] == Some(now),
                _ => false,
            };
            if !kept && !next.entries[at].container {
                lines.push(format!("↪ {to}"));
            }
        }
        lines
    }

    fn markdag(body: &str) -> String {
        format!("---\nmarkdag:\n---\n{body}")
    }

    fn titled(body: &str) -> String {
        format!("---\ntitle: 題\nmarkdag:\n---\n{body}")
    }

    #[test]
    fn a_renamed_parent_keeps_its_children() {
        assert_eq!(
            outcome(
                "# R\n\n## 画面を作る\n\n- 入力欄\n- ボタン\n\n## 公開\n",
                "# R\n\n## 見た目を整える\n\n- 入力欄\n- ボタン\n\n## 公開\n"
            ),
            ["画面を作る → 見た目を整える"]
        );
        assert_eq!(
            outcome("# R\n\n## 設計\n\n- a\n", "# R\n\n## 設計する\n\n- b\n"),
            ["- a", "設計 → 設計する", "+ b"]
        );
    }

    #[test]
    fn the_same_id_pairs_first() {
        assert_eq!(
            outcome(
                &markdag("# R\n\n## A\n\n- 準備 $p\n\n## B\n"),
                &markdag("# R\n\n## A\n\n- 準備\n\n## B\n\n- 全然違う名前 $p\n")
            ),
            ["+ 準備", "準備 → 全然違う名前", "↪ 全然違う名前"]
        );
        // 2 回書いてある $id は使わない
        assert_eq!(
            outcome(
                &markdag("# R\n\n- a $p\n- b $p\n"),
                &markdag("# R\n\n- b $p\n- a\n")
            ),
            Vec::<String>::new()
        );
    }

    #[test]
    fn siblings_with_the_same_name() {
        let three = "# R\n\n- 確認\n    - a\n- 確認\n    - b\n- 確認\n    - c\n";
        assert_eq!(
            outcome(three, "# R\n\n- 確認\n    - a\n- 確認\n    - c\n"),
            ["- 確認", "- b"]
        );
        assert_eq!(
            outcome("# R\n\n- 確認\n    - a\n- 確認\n    - c\n", three),
            ["+ 確認", "+ b"]
        );
        assert_eq!(
            outcome(three, "# R\n\n- 確認\n    - b\n"),
            ["- 確認", "- a", "- 確認", "- c"]
        );
    }

    #[test]
    fn details_pick_the_right_one_of_the_same_name() {
        let section = |detail: &str| format!("## 確認\n\n> {detail}\n\n");
        let document = |details: &[&str]| {
            let sections: String = details.iter().map(|detail| section(detail)).collect();
            tree(&markdag(&format!("# R\n\n{sections}")))
        };
        let pairs = |base: &CompareTree, next: &CompareTree| paired(base, next).0.next_of;
        // 詳細だけを入れ替えたら、並びのまま組になる
        assert_eq!(
            pairs(&document(&["い", "ろ"]), &document(&["ろ", "い"])),
            [Some(0), Some(1), Some(2)]
        );
        // 真ん中を消す、真ん中だけを残す
        assert_eq!(
            pairs(&document(&["い", "ろ", "は"]), &document(&["い", "は"])),
            [Some(0), Some(1), None, Some(2)]
        );
        assert_eq!(
            pairs(&document(&["い", "ろ", "は"]), &document(&["ろ"])),
            [Some(0), None, Some(1), None]
        );
    }

    #[test]
    fn nodes_move_to_another_parent() {
        assert_eq!(
            outcome(
                "# R\n\n## A\n\n- 確認する\n    - x\n- a\n\n## B\n\n- b\n",
                "# R\n\n## A\n\n- a\n\n## B\n\n- b\n- 確認する\n    - x\n"
            ),
            ["↪ 確認する"]
        );
        // 改名しながらの移動は、十分に似ているときだけ
        assert_eq!(
            outcome(
                "# R\n\n## A\n\n- ログインの確認をする\n- a\n\n## B\n\n- b\n",
                "# R\n\n## A\n\n- a\n\n## B\n\n- b\n- ログインの再確認をする\n"
            ),
            [
                "ログインの確認をする → ログインの再確認をする",
                "↪ ログインの再確認をする"
            ]
        );
        assert_eq!(
            outcome(
                "# R\n\n## A\n\n- 確認する\n- a\n\n## B\n\n- b\n",
                "# R\n\n## A\n\n- a\n\n## B\n\n- b\n- 公開する\n"
            ),
            ["- 確認する", "+ 公開する"]
        );
    }

    #[test]
    fn a_rename_in_place_wins_over_a_move() {
        assert_eq!(
            outcome(
                "# R\n\n## A\n\n- 確認する\n\n## B\n\n- b\n",
                "# R\n\n## A\n\n- 再確認する\n\n## B\n\n- b\n- 確認する\n"
            ),
            ["確認する → 再確認する", "+ 確認する"]
        );
    }

    #[test]
    fn reordered_and_renumbered_siblings_stay_paired() {
        assert_eq!(
            outcome("# R\n\n- a\n- b\n- c\n", "# R\n\n- c\n- a\n- b\n"),
            Vec::<String>::new()
        );
        // 番号付きのリストの途中に足す。後ろの 1 つは同時に改名
        assert_eq!(
            outcome(
                "# R\n\n1. 設計\n2. 実装\n3. 確認\n",
                "# R\n\n1. 設計\n2. 相談\n3. 実装\n4. 確認する\n"
            ),
            ["+ 相談", "確認 → 確認する"]
        );
    }

    #[test]
    fn tables_and_code_pair_by_content() {
        assert_eq!(
            outcome(
                "# R\n\n## A\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
                "# R\n\n## A\n\n| a | b |\n| - | - |\n| 1 | 3 |\n"
            ),
            ["Table a b 1 2 → Table a b 1 3"]
        );
        // 種類が違えば、中身が同じでも組にしない
        for wrap in [markdag, titled] {
            assert_eq!(
                outcome(&wrap("```\nx\n```\n"), &wrap("| x |\n| - |\n")),
                ["- Code x", "+ Table x"]
            );
        }
        // 同じ $id なら、種類が違っても組にする ($id だけの見出しは解析がノードにしないので、画像だけの項目と見出しで見る)
        let image = |mark: &str, id: &str| markdag(&format!("# R\n\n{mark} ![図](a.png){id}\n"));
        assert_eq!(
            outcome(&image("-", " $p"), &image("##", " $p")),
            ["Item 図 a.png → Heading 図 a.png"]
        );
        assert_eq!(
            outcome(&image("-", ""), &image("##", "")),
            ["- Item 図 a.png", "+ Heading 図 a.png"]
        );
        // 番号と $id だけの項目が、名前を持つ見出しになった
        assert_eq!(
            outcome(&markdag("# R\n\n1. $p\n"), &markdag("# R\n\n## 準備 $p\n")),
            ["Item  → 準備"]
        );
    }

    // 組になった同じ親の下で、同じ種類の表・コード・画像が 1 つずつ残ったら、似ていなくても組にする
    #[test]
    fn the_only_table_code_or_image_left_pairs_without_being_alike() {
        const BEFORE: &str = "| 項目 | 決定 | 理由 |\n| --- | --- | --- |\n| 索引 | 毎晩作る | 書き込みが少ない |\n| 上限 | 100 件 | 画面に収まる |\n\n";
        const AFTER: &str = "| 項目 | 決定 | 理由 |\n| --- | --- | --- |\n| 上限 | 50 件 | 画面に収まる |\n| 索引 | 1 時間ごとに作る | 書き込みが増えた |\n| 並び | 新しい順 | |\n\n";
        let code = |lines: &[&str]| format!("~~~sh\n{}\n~~~\n\n", lines.join("\n"));
        let (short, long) = (
            code(&["npm ci", "npm test"]),
            code(&[
                "set -e",
                "make",
                "cargo fmt",
                "cargo build",
                "cargo doc",
                "ls",
            ]),
        );
        let (old, new) = ("![図](a.png)\n\n", "![画面](b/shot.webp)\n\n");
        // 見出し A の下の中身と、見出し B の下の中身
        let under = |a: &str, b: &str| format!("# R\n\n## A\n\n{a}## B\n\n{b}");
        let blocks = |tree: &CompareTree| -> Vec<usize> {
            let kinds = [ContentKind::Table, ContentKind::Code, ContentKind::Image];
            let all = 0..tree.entries.len();
            all.filter(|&at| kinds.contains(&tree.entries[at].shape.kind))
                .collect()
        };
        // 表・コード・画像の組 (それぞれのドキュメントの中で何番目か) と、消えたものと、足したもの
        type Outcome = (Vec<(usize, usize)>, Vec<usize>, Vec<usize>);
        let partners = |base: &str, next: &str| -> Outcome {
            let (base, next) = (tree(&markdag(base)), tree(&markdag(next)));
            let (pairing, limited) = paired(&base, &next);
            assert!(!limited);
            assert_consistent(&base, &next, &pairing);
            let (gone, came) = (blocks(&base), blocks(&next));
            let place = |to: usize| came.iter().position(|&at| at == to);
            let to = |at: usize| pairing.next_of[at].map(|to| place(to).expect("同じ種類どうし"));
            let pairs = gone.iter().enumerate();
            (
                pairs
                    .filter_map(|(at, &node)| Some((at, to(node)?)))
                    .collect(),
                (0..gone.len())
                    .filter(|&at| to(gone[at]).is_none())
                    .collect(),
                (0..came.len())
                    .filter(|&at| pairing.base_of[came[at]].is_none())
                    .collect(),
            )
        };
        for (before, after) in [(BEFORE, AFTER), (&short, &long), (old, new)] {
            for (before, after) in [(before, after), (after, before)] {
                assert_eq!(
                    partners(&under(before, ""), &under(after, "")),
                    (vec![(0, 0)], vec![], vec![]),
                    "{after}"
                );
                // 見出しがなく、一番上に並ぶもの。隣の別の種類のものは変わっていない
                let other = if before == old || before == new {
                    &short
                } else {
                    "![x](x.png)\n\n"
                };
                let top = |body: &str| format!("{body}{other}");
                for source in [top(before), top(after)] {
                    let tree = tree(&markdag(&source));
                    assert!(blocks(&tree).iter().all(|at| tree.top.contains(at)));
                }
                assert_eq!(
                    partners(&top(before), &top(after)),
                    (vec![(0, 0), (1, 1)], vec![], vec![]),
                    "{after}"
                );
                // ほかの種類のものが残っていても、種類ごとに 1 つずつなら組にする
                assert_eq!(
                    partners(&under(&top(before), ""), &under(after, "")),
                    (vec![(0, 0)], vec![1], vec![]),
                    "{after}"
                );
                // どちらかに 2 つ以上残っていれば、どれの続きか分からない
                let two = format!("{after}{}", after.replace(['a', '0', '画', 'm'], "z"));
                assert_eq!(
                    partners(&under(before, ""), &under(&two, "")),
                    (vec![], vec![0], vec![0, 1]),
                    "{two}"
                );
                assert_eq!(
                    partners(&under(&two, ""), &under(before, "")),
                    (vec![], vec![0, 1], vec![0]),
                    "{two}"
                );
                // 別の親の下にあるものは組にしない
                assert_eq!(
                    partners(&under(before, ""), &under("", after)),
                    (vec![], vec![0], vec![0]),
                    "{after}"
                );
                // 前のものが別の見出しの下へ動き、同じ所に新しいものを足した。前のものの相手は動いた先で、新しいものに相手はない
                assert_eq!(
                    partners(&under(before, ""), &under(after, before)),
                    (vec![(0, 1)], vec![], vec![0]),
                    "{after}"
                );
                assert_eq!(
                    partners(&under("", before), &under(before, after)),
                    (vec![(0, 0)], vec![], vec![1]),
                    "{after}"
                );
                // 親が消えたか、足した
                let alone =
                    |heading: &str, body: &str| format!("# R\n\n## 共通\n\n## {heading}\n\n{body}");
                assert_eq!(
                    partners(&alone("Overview", before), &alone("予定", after)),
                    (vec![], vec![0], vec![0]),
                    "{after}"
                );
            }
        }
        // 種類が違えば組にしない
        for (before, after) in [(BEFORE, &long[..]), (&short, old)] {
            assert_eq!(
                partners(&under(before, ""), &under(after, "")),
                (vec![], vec![0], vec![0])
            );
        }
        // 項目と見出しは、1 つずつ残っても、似ていなければ組にしない
        let base = tree(&markdag("# R\n\n- Login\n"));
        let next = tree(&markdag("# R\n\n- 認証\n"));
        assert_eq!(paired(&base, &next).0.next_of[1], None);
    }

    #[test]
    fn list_containers_do_not_move_their_items() {
        // 見出しの下のリストが 1 つから 2 つになると、図にリストの入れ物が増える
        assert_eq!(
            outcome("# R\n\n- a\n- b\n", "# R\n\n- a\n- b\n\n1. c\n2. d\n"),
            ["+ 入れ物", "+ 入れ物", "+ c", "+ d"]
        );
        assert_eq!(
            outcome("# R\n\n- a\n- b\n\n1. c\n2. d\n", "# R\n\n- a\n- b\n"),
            ["- 入れ物", "- 入れ物", "- c", "- d"]
        );
        // 中の項目が半分以上同じなら、入れ物も組になる
        assert_eq!(
            outcome(
                "# R\n\n- a\n- b\n\n1. c\n2. d\n",
                "# R\n\n1. c\n2. d\n3. e\n\n- a\n- b\n"
            ),
            ["+ e"]
        );
        assert_eq!(
            outcome(
                "# R\n\n- a\n- b\n\n1. c\n2. d\n",
                "# R\n\n- a\n- b\n\n1. 別の項目\n2. 新しい手順\n"
            ),
            [
                "- 入れ物",
                "- c",
                "- d",
                "+ 入れ物",
                "+ 別の項目",
                "+ 新しい手順"
            ]
        );
    }

    #[test]
    fn the_markdag_key_and_empty_documents() {
        assert_eq!(
            outcome("# R\n\n- a\n    > d\n", &markdag("# R\n\n- a\n    > d\n")),
            Vec::<String>::new()
        );
        assert_eq!(outcome("", ""), Vec::<String>::new());
        assert_eq!(outcome("", "# R\n\n- a\n"), ["- 入れ物", "+ R", "+ a"]);
        assert_eq!(outcome("# R\n\n- a\n", ""), ["- R", "- a", "+ 入れ物"]);
        assert_eq!(outcome("", &titled("")), ["入れ物 → 入れ物 題"]);
    }

    #[test]
    fn the_number_of_top_nodes_may_change() {
        for wrap in [markdag, titled] {
            let root = |lines: &[&str]| {
                outcome(&wrap("# A\n\n- a\n"), &wrap("# A\n\n- a\n\n# B\n"))
                    .into_iter()
                    .filter(|line| !line.contains("入れ物"))
                    .collect::<Vec<_>>()
                    == lines
            };
            assert!(root(&["+ B"]));
            let less: Vec<String> = outcome(&wrap("# A\n\n- a\n\n# B\n"), &wrap("# A\n\n- a\n"))
                .into_iter()
                .filter(|line| !line.contains("入れ物"))
                .collect();
            assert_eq!(less, ["- B"]);
            // 箇条書きだけのドキュメント
            let list: Vec<String> = outcome(&wrap("- A $a\n"), &wrap("- A $a\n- B\n"))
                .into_iter()
                .filter(|line| !line.contains("入れ物"))
                .collect();
            assert_eq!(list, ["+ B"]);
        }
    }

    #[test]
    fn a_rewritten_root_keeps_its_children() {
        assert_eq!(
            outcome("# 計画\n\n- a\n", "# Something else\n\n- b\n- a\n"),
            ["計画 → Something else", "+ b"]
        );
        assert_eq!(
            outcome("# 計画\n\n- a\n", "# Something else\n\n- b\n"),
            ["- a", "計画 → Something else", "+ b"]
        );
    }

    #[test]
    fn a_heading_added_above_the_root_moves_the_root() {
        for (above, root) in [("N", "A"), ("Release plan", "Release notes")] {
            let plain = format!("# {root}\n\n## B\n");
            let nested = format!("# {above}\n\n## {root}\n\n### B\n");
            assert_eq!(
                outcome(&plain, &nested),
                [format!("+ {above}"), format!("↪ {root}")]
            );
            assert_eq!(
                outcome(&nested, &plain),
                [format!("- {above}"), format!("↪ {root}")]
            );
        }
        // $id のある見出しが 1 段下がった
        assert_eq!(
            outcome(
                &markdag("# A $a\n\n- x\n"),
                &markdag("# N\n\n## A2 $a\n\n- x\n")
            ),
            ["+ N", "A → A2", "↪ A2"]
        );
        // 新しいルートに、前のルートと同じ名前の子がある
        assert_eq!(
            outcome(
                "# Plan\n\n## Summary\n\n## Tasks\n",
                "# Overview\n\n## Plan\n\n### Summary\n\n### Tasks\n\n## Tasks\n"
            ),
            ["+ Overview", "↪ Plan", "+ Tasks"]
        );
    }

    #[test]
    fn a_child_named_like_the_root_does_not_take_it() {
        assert_eq!(
            outcome(
                "# 設計\n\n## 設計\n\n## 検証\n",
                "# 開発\n\n## 設計\n\n## 検証\n"
            ),
            ["設計 → 開発"]
        );
        let (base, next) = (
            markdag("# 設計\n\n## 準備 $p\n"),
            markdag("# 公開\n\n## 設計 $p\n"),
        );
        assert_eq!(outcome(&base, &next), ["設計 → 公開", "準備 → 設計"]);
        assert_eq!(outcome(&next, &base), ["公開 → 設計", "設計 → 準備"]);
    }

    #[test]
    fn a_rename_among_several_top_nodes_is_not_a_move() {
        assert_eq!(
            outcome(
                "# 確認する\n\n# 公開\n",
                "# 再確認する\n\n# 公開\n\n## 確認する\n"
            ),
            ["確認する → 再確認する", "+ 確認する"]
        );
    }

    // 決まった手順の、偏りの少ない数の列
    fn numbers(seed: u64) -> impl FnMut(usize) -> usize {
        let mut state = seed;
        move |limit| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((state >> 33) as usize) % limit
        }
    }

    fn assert_consistent(base: &CompareTree, next: &CompareTree, pairing: &Pairing) {
        assert_eq!(pairing.next_of.len(), base.entries.len());
        assert_eq!(pairing.base_of.len(), next.entries.len());
        for (at, matched) in pairing.next_of.iter().enumerate() {
            if let Some(after) = matched {
                assert_eq!(pairing.base_of[*after], Some(at));
                assert_eq!(base.entries[at].container, next.entries[*after].container);
            }
        }
        for (at, matched) in pairing.base_of.iter().enumerate() {
            assert_eq!(pairing.reasons[at].is_some(), matched.is_some());
            if let Some(before) = matched {
                assert_eq!(pairing.next_of[*before], Some(at));
            }
        }
    }

    #[test]
    fn every_document_pairs_with_itself_node_by_node() {
        for source in crate::diff::samples::documents() {
            let tree = tree(&source);
            let (pairing, limited) = paired(&tree, &tree);
            assert!(!limited);
            assert_consistent(&tree, &tree, &pairing);
            let same: Vec<Option<usize>> = (0..tree.entries.len()).map(Some).collect();
            assert_eq!(pairing.next_of, same, "{source}");
        }
    }

    #[test]
    fn every_node_is_paired_once_or_left_alone() {
        let trees: Vec<CompareTree> = crate::diff::samples::documents()
            .iter()
            .map(|source| tree(source))
            .collect();
        let mut random = numbers(3);
        for _ in 0..1500 {
            let (base, next) = (&trees[random(trees.len())], &trees[random(trees.len())]);
            assert_consistent(base, next, &paired(base, next).0);
        }
    }

    #[test]
    fn edited_documents_pair_without_losing_nodes() {
        // 見出しと項目の行を、消す・足す・入れ替える・書き換える
        let mut random = numbers(11);
        for round in 0..300 {
            let mut lines: Vec<String> = (0..random(30) + 2)
                .map(|at| {
                    let name = ["確認", "設計する", "task", "公開"][random(4)];
                    let mark = ["## ", "- ", "    - ", "1. "][random(4)];
                    format!(
                        "{mark}{name}{}",
                        if at % 3 == 0 {
                            at.to_string()
                        } else {
                            String::new()
                        }
                    )
                })
                .collect();
            let base = tree(&format!("# R\n\n{}\n", lines.join("\n")));
            for _ in 0..=random(4) {
                let (at, to) = (random(lines.len()), random(lines.len()));
                match random(4) {
                    0 if lines.len() > 1 => {
                        lines.remove(at);
                    }
                    1 => lines.insert(at, "- 新しい".to_string()),
                    2 => lines.swap(at, to),
                    _ => lines[at].push('x'),
                }
            }
            let next = tree(&format!("# R\n\n{}\n", lines.join("\n")));
            let (pairing, limited) = paired(&base, &next);
            assert!(!limited, "{round}");
            assert_consistent(&base, &next, &pairing);
        }
    }

    fn items(count: usize, name: impl Fn(usize) -> String) -> String {
        (0..count).map(|at| format!("- {}\n", name(at))).collect()
    }

    #[test]
    fn renaming_and_moving_many_items_stays_below_the_limit() {
        for count in [500, 501] {
            let before = items(count, |at| format!("画面 {at} の動きを確かめる"));
            let after = items(count, |at| format!("画面 {at} の動きを確かめ直す"));
            let base = tree(&format!("# R\n\n## 前の親\n\n{before}\n## 次の親\n\n- x\n"));
            let next = tree(&format!("# R\n\n## 前の親\n\n- y\n\n## 次の親\n\n{after}"));
            let (pairing, limited) = paired(&base, &next);
            assert!(!limited, "{count}");
            for at in 0..count {
                // 前は R、前の親、項目…、後は R、前の親、y、次の親、項目…
                assert_eq!(pairing.next_of[2 + at], Some(4 + at), "{count} {at}");
            }
        }
    }

    #[test]
    fn a_thousand_different_names_stay_below_the_limit() {
        let kanji = |seed: usize| -> String {
            (0..8)
                .filter_map(|at| char::from_u32(0x4e00 + ((seed * 131 + at * 977) % 20_011) as u32))
                .collect()
        };
        for name in [
            Box::new(move |at: usize| format!("{}を直す", kanji(at)))
                as Box<dyn Fn(usize) -> String>,
            Box::new(|at: usize| format!("task{at} for the page")),
        ] {
            let before: HashSet<String> = (0..1000).map(&name).collect();
            assert_eq!(before.len(), 1000);
            assert!((5000..6000).all(|at| !before.contains(&name(at))));
            let base = tree(&format!("# R\n\n{}", items(1000, &name)));
            let next = tree(&format!("# R\n\n{}", items(1000, |at| name(at + 5000))));
            let (pairing, limited) = paired(&base, &next);
            assert!(!limited);
            assert_consistent(&base, &next, &pairing);
        }
    }

    // 似ている見込みを見積もらずに、全部の組の正しい点数を求める道で組にする
    fn paired_without_estimates(
        base: &CompareTree,
        next: &CompareTree,
        limit: u64,
    ) -> (Pairing, bool) {
        let mut work = Work::new(limit);
        let mut matcher = Matcher::new(base, next, &mut work);
        matcher.estimate_work = 0;
        matcher.pair_all();
        let pairing = matcher.pairing;
        assert_eq!(work.held(), 0);
        (pairing, work.limited)
    }

    // 候補を絞る工夫がまったく効かなくても、40 語までの名前 1,000 個どうしなら、上限に当たらないこと。
    // 計算の量は個数の 2 乗に比例するので、最適化しないビルドでは、個数を 1/8、上限を 1/64 にして同じことを速く確かめる
    #[test]
    fn scoring_every_pair_of_a_thousand_names_stays_below_the_limit() {
        // 語の数が 30 と 40 の名前。語はどれも 1 文字か英数字の続きで、連番のほかは同じ
        let thirty = |at: usize, [from, to]: [&str; 2]| {
            format!("{from}{at:03}でtasks{from}1の入力内容を必ず確認してから{to}側に反映する")
        };
        let forty = |at: usize, [from, to]: [&str; 2]| {
            format!(
                "{from}の画面{at:03}で入力エラーの記録を正しく確かめてから{to}の環境に順に反映して公開する"
            )
        };
        let spaced = |at: usize, [from, to]: [&str; 2]| {
            format!(
                "Send {from} report {at:03} to the team and check the {to} page of the site before \
                 the end of the review day"
            )
        };
        // 文字の数の違う 40 語を並べ替えたもの。語の組を選ぶ表の全部の欄を埋めるので、いちばん計算がかかる
        let shuffled = |at: usize, marks: [&str; 2]| {
            let mut order: Vec<usize> = (0..20).collect();
            let mut random = numbers((at * 2 + usize::from(marks[0] == "本番")) as u64 * 7919);
            (0..20).for_each(|at| order.swap(at, random(20)));
            let word = |of: usize| {
                let kanji = char::from_u32(0x4e00 + of as u32 * 37).unwrap_or('字');
                format!("{}{kanji}", "abcdefghijklmnopqrst".split_at(of).1)
            };
            order.into_iter().map(word).collect::<String>()
        };
        // 同じ語が何度も出るもの
        let repeated = |at: usize, [from, to]: [&str; 2]| {
            let own: String = (0..36)
                .map(|bit| {
                    if (at * 7919) >> (bit % 17) & 1 == 0 {
                        'の'
                    } else {
                        'と'
                    }
                })
                .collect();
            format!("{from}{own}{to}")
        };
        let share = if cfg!(debug_assertions) { 8 } else { 1 };
        let limit = super::super::PAIRING_WORK / (share as u64 * share as u64);
        type Name<'n> = &'n dyn Fn(usize, [&str; 2]) -> String;
        let names: [(Name<'_>, usize, bool); 5] = [
            (&thirty, 30, true),
            (&forty, 40, true),
            (&spaced, 40, true),
            (&repeated, 40, false),
            (&shuffled, 40, false),
        ];
        for (name, words, similar) in names {
            let marks = [["本番", "検証"], ["検証", "本番"]];
            let count = split_words(&name(0, marks[0])).len();
            assert!(words <= count, "{count} 語");
            let [before, after] = marks.map(|marks| items(1000 / share, |at| name(at, marks)));
            let documents = [
                [format!("# R\n\n{before}"), format!("# R\n\n{after}")],
                [
                    format!("# R\n\n## A\n\n{before}\n## B\n"),
                    format!("# R\n\n## A\n\n## B\n\n{after}"),
                ],
            ];
            for [base, next] in documents {
                let (base, next) = (tree(&base), tree(&next));
                let (pairing, limited) = paired_without_estimates(&base, &next, limit);
                assert!(!limited, "{}", name(0, marks[0]));
                assert_consistent(&base, &next, &pairing);
                assert!(!similar || pairing.next_of.iter().all(Option::is_some));
            }
        }
    }

    // 組にならない名前がどの親に何個残っていても、同じ 2 つの名前の点数を求め直さないので、上限に当たらないこと。
    // 最適化しないビルドでは、上のテストと同じに、個数を 1/12、上限を 1/144 にする
    #[test]
    fn names_left_under_any_parents_stay_below_the_limit() {
        let kinds = [
            "api", "web", "gui", "sql", "css", "jsx", "vue", "aws", "npm", "git", "ssh", "ssl",
            "dns", "tcp", "udp", "png", "svg", "pdf", "csv", "xml",
        ];
        // 同じ 20 語の並びが、前と後で逆のもの。語の数だけでは似ていないと言えないので、必ず 1 語ずつ比べる
        let swapped = |at: usize, turned: bool| -> String {
            let words = (0..20).map(|order| {
                let place = if turned { 19 - order } else { order };
                kinds[place ^ (at >> (order / 2) & 1)]
            });
            words.collect::<Vec<_>>().join(" ") + "."
        };
        let share = if cfg!(debug_assertions) { 12 } else { 1 };
        let limit = super::super::PAIRING_WORK / (share as u64 * share as u64);
        let count = |of: usize| of.div_ceil(share);
        let names =
            |from: usize, count: usize, turned: bool| items(count, |at| swapped(from + at, turned));
        let mut documents = Vec::new();
        // 動いた項目があって、残りのほとんどは元の親の下にあるもの
        let checks = |end: &str| items(count(16), |at| format!("最新版{at:03}の手順を確認{end}"));
        let most = count(981);
        documents.push((
            format!(
                "# List0\n\n## TeamA0\n\n{}\n## TeamB0\n\n{}",
                names(0, most, false),
                checks("する")
            ),
            format!(
                "# List1\n\n## TeamA1\n\n{}{}\n## TeamB1\n",
                names(0, most, true),
                checks("した")
            ),
            count(16),
        ));
        // 別の親に、相手のない項目が少しずつあるもの
        for rest in [1, 10, 100] {
            let side = |turned: bool, own: &str| {
                let lone = items(count(rest), |at| format!("{own}{at:03}"));
                let names = names(0, count(997 - rest), turned);
                format!("# R\n\n## A\n\n{names}\n## B\n\n{lone}")
            };
            documents.push((side(false, "甲乙"), side(true, "丙丁"), 0));
        }
        // 1 段ずつ組が決まっていき、どの段にも相手のない項目が残るもの。前と後で頭の名前だけが少し違う
        let steps = |turned: bool, end: &str| -> String {
            let step = |depth: usize| {
                let indent = "    ".repeat(depth);
                let own = names(depth * count(200), count(199), turned);
                let own: String = own
                    .lines()
                    .map(|line| format!("{indent}{line}\n"))
                    .collect();
                format!("{own}{indent}- 段 {depth} の計画と作業の一覧{end}\n")
            };
            format!("# R\n\n{}", (0..5).map(step).collect::<String>())
        };
        documents.push((steps(false, ""), steps(true, "表"), 0));
        // 同じ名前の並びが、いくつもの親の下にあるもの
        let copies = |turned: bool| -> String {
            (0..10)
                .map(|parent| format!("## 親 {parent}\n\n{}\n", names(0, count(98), turned)))
                .collect()
        };
        documents.push((
            format!("# R\n\n{}", copies(false)),
            format!("# R\n\n{}", copies(true)),
            0,
        ));

        for (at, (base, next, moved)) in documents.iter().enumerate() {
            let (base, next) = (tree(base), tree(next));
            let found = |pairing: &Pairing| {
                (pairing.next_of.iter().enumerate())
                    .filter(|&(at, next)| {
                        let own = &base.entries[at].shape.name.text;
                        next.is_some() && own.starts_with("最新版")
                    })
                    .count()
            };
            let (pairing, limited) = paired_without_estimates(&base, &next, limit);
            assert!(!limited, "{at}: 見積もりなし");
            assert_consistent(&base, &next, &pairing);
            assert_eq!(found(&pairing), *moved, "{at}");
            let mut work = Work::new(limit);
            let estimated = pair_nodes(&base, &next, &mut work);
            assert!(!work.limited, "{at}: 見積もりあり");
            assert_eq!(estimated, pairing, "{at}");
            println!(
                "{at}: 計算の量 {:.1}%",
                work.used() as f64 / limit as f64 * 100.0
            );
        }
    }

    // 似たもの探しで決まった組
    fn searched_pairs(matcher: &mut Matcher<'_, '_>, reach: Reach) -> Vec<(usize, usize)> {
        let left = matcher.base.nodes().filter(|&at| at > 0).collect();
        let right = matcher.next.nodes().filter(|&at| at > 0).collect();
        let mut pairs = Vec::new();
        let fresh = vec![usize::MAX; matcher.base.tree.entries.len()];
        if let Some(mut search) = matcher.start_search(left, right, reach, fresh) {
            for depth in 0..=3 {
                while let Some((base, next)) = matcher.next_similar(&mut search, depth) {
                    matcher.pair(base, next, MatchReason::Similar);
                    pairs.push((base, next));
                }
            }
        }
        pairs
    }

    // 全部の候補の正しい点数を先に求めて、浅い順、点数の高い順、上のものから順に決めたもの
    fn pairs_by_trying(matcher: &mut Matcher<'_, '_>, reach: Reach) -> Vec<(usize, usize)> {
        let mut words = Vocabulary::new();
        let mut scored = Vec::new();
        for base in matcher.base.nodes().filter(|&at| at > 0) {
            for next in matcher.next.nodes().filter(|&at| at > 0) {
                let names = [matcher.base.entry(base), matcher.next.entry(next)]
                    .map(|entry| &entry.shape.name.text);
                let [from, to] =
                    names.map(|name| [words.phrase(name, matcher.work).expect("上限の中")]);
                let text = Scorer::new(&from, &to, &words, matcher.work)
                    .and_then(|mut scorer| {
                        scorer.similarity(&from[0], &to[0], &words, matcher.work)
                    })
                    .expect("上限の中");
                if let Some(score) = matcher.score(base, next, text, reach) {
                    scored.push((matcher.base.depths[base], Reverse(score), base, next));
                }
            }
        }
        scored.sort_unstable();
        let mut pairs: Vec<(usize, usize)> = Vec::new();
        for (_, _, base, next) in scored {
            if !pairs.iter().any(|pair| pair.0 == base || pair.1 == next) {
                pairs.push((base, next));
            }
        }
        pairs
    }

    // 候補を絞っても、相手の数で道が分かれても、全部を比べたときと同じ組になること
    #[test]
    fn the_best_candidates_come_first_without_scoring_them_all() {
        let mut random = numbers(5);
        let long = [
            " implementation".repeat(3),
            "x".repeat(64),
            format!("{}y", "x".repeat(64)),
        ];
        let words = [
            "",
            &long[0],
            &long[1],
            &long[2],
            "a",
            "b",
            " ",
            "設計",
            "確認",
            "の",
            "画面",
            " page",
            " task1",
            " task12",
            "を直す",
            " v2",
            "する",
        ];
        for round in 0..800 {
            // 半分は、使う語を減らして、同じ名前と同じ点数の組を増やす
            let words = if round % 2 == 0 {
                &words[..]
            } else {
                &words[7..11]
            };
            let mut document = |parents: usize| {
                let items: String = (0..parents)
                    .map(|_| {
                        let name: String = (0..=random(5))
                            .map(|_| words[random(words.len())])
                            .collect();
                        let children: String = (0..random(3))
                            .map(|_| format!("    - {}\n", ["a", "b", "c"][random(3)]))
                            .collect();
                        format!("- {}\n{children}", name.trim())
                    })
                    .collect();
                tree(&format!("# R\n\n{items}"))
            };
            let (base, next) = (document(1 + round % 14), document(1 + round % 11));
            for reach in [Reach::Siblings, Reach::Document] {
                let pairs = [searched_pairs, pairs_by_trying].map(|pairs_of| {
                    let mut work = Work::new(super::super::PAIRING_WORK);
                    pairs_of(&mut Matcher::new(&base, &next, &mut work), reach)
                });
                assert_eq!(pairs[0], pairs[1], "{round}");
            }
        }
    }

    #[test]
    fn beyond_the_limit_nodes_still_pair_once() {
        // 同じ名前の兄弟が多すぎる。中身の違う 1 つずつを目印に、間は順に組にする
        let count = 1200;
        let marked = |skipped: &[usize]| -> CompareTree {
            let body: String = (0..count)
                .filter(|at| !skipped.contains(at))
                .map(|at| {
                    if at % 300 == 7 {
                        format!("- 確認\n    - 目印 {at}\n")
                    } else {
                        "- 確認\n".to_string()
                    }
                })
                .collect();
            tree(&format!(
                "# R\n\n- 頭 {}\n{body}- 終わり {}\n",
                skipped.len(),
                skipped.len()
            ))
        };
        let (base, next) = (marked(&[]), marked(&[100, 500]));
        let (pairing, limited) = paired(&base, &next);
        assert!(limited);
        assert_consistent(&base, &next, &pairing);
        for at in (0..count).filter(|at| at % 300 == 7) {
            let detail = format!("目印 {at}");
            let place = |tree: &CompareTree| {
                (tree.entries.iter()).position(|entry| entry.shape.name.text == detail)
            };
            let before = place(&base).expect("目印がある");
            assert_eq!(pairing.next_of[before], place(&next));
        }
        assert_eq!(
            pairing.next_of.iter().filter(|next| next.is_none()).count(),
            2
        );

        // 似たもの探しの途中で計算の量が尽きたら、残りは組にしない
        let base = tree(&format!(
            "# R\n\n{}",
            items(200, |at| format!("画面 {at} を作る"))
        ));
        let next = tree(&format!(
            "# R\n\n{}",
            items(200, |at| format!("画面 {at} を作り直す"))
        ));
        let mut work = Work::new(200_000);
        let pairing = pair_nodes(&base, &next, &mut work);
        assert!(work.limited);
        assert_eq!(work.held(), 0);
        assert_consistent(&base, &next, &pairing);
        assert_eq!(pairing.next_of[0], Some(0));
    }

    #[test]
    fn landmarks_keep_the_order_and_names() {
        let base: Vec<NamedId> = vec![(0, 0), (1, 1), (0, 2), (0, 4)];
        let next: Vec<NamedId> = vec![(1, 1), (0, 5), (0, 6), (0, 4)];
        assert_eq!(
            pairs_between_landmarks(&base, &next),
            [(1, 0), (2, 1), (3, 3)]
        );
        assert_eq!(pairs_between_landmarks(&base, &base).len(), base.len());
    }
}
