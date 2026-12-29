// 向きの範囲の木を、配置の間だけ借りて引く表。
// 木は公開の型で、欄を外から書き換えられるので、木そのものには表を持たせない。配置の間は木が変わらないので、
// 枠から範囲を引く所と、すぐ内側の範囲を並べる所を、全部の範囲を端から見ずに済ませる。答えは木のメソッドと同じ
use std::cell::OnceCell;
use std::collections::HashMap;

use crate::layout::frames::Frame;
use crate::layout::member_sets::Holders;
use crate::layout::ranges::{RangeTree, nested_frames_of};

pub(super) struct RangeTables<'a> {
    pub tree: &'a RangeTree,
    // どの範囲も、親の添字が自分より小さいか (配置で作る木はいつもそう)
    outer_first: bool,
    // 枠 (frames の添字) → 範囲
    of_frame: OnceCell<HashMap<usize, usize>>,
    // 範囲 → すぐ内側の範囲 (昇順)
    inner: OnceCell<HashMap<usize, Vec<usize>>>,
}

impl<'a> RangeTables<'a> {
    pub fn new(tree: &'a RangeTree) -> Self {
        let mut ranges = tree.ranges.iter().enumerate();
        RangeTables {
            tree,
            outer_first: ranges.all(|(at, range)| range.parent.is_none_or(|parent| parent < at)),
            of_frame: OnceCell::new(),
            inner: OnceCell::new(),
        }
    }

    /// メンバーから範囲を引く表 (図全体は入らない)。範囲は外が先に並ぶので、ノードの集合を全部持つもののうち
    /// 添字の最も大きいものが、いちばん内側の範囲になる。
    /// frames にない枠を指す範囲があれば None。木のメソッドは、答えが先に決まればその範囲を見ない
    pub fn holders(&self, frames: &[Frame]) -> Option<Holders> {
        let mut holders = Holders::default();
        for (index, range) in self.tree.ranges.iter().enumerate().skip(1) {
            if let Some(frame) = range.frame {
                holders.add(index, &frames.get(frame)?.members);
            }
        }
        Some(holders)
    }

    /// 範囲 range と、それを含む範囲 (内側から順)
    pub fn around(&self, range: usize) -> impl Iterator<Item = usize> + '_ {
        self.tree.around(range)
    }

    /// 2 つの範囲を含むいちばん内側の範囲 (親をたどった共通の範囲)
    pub fn common(&self, a: usize, b: usize) -> usize {
        if !self.outer_first {
            return self.tree.common(a, b);
        }
        let parent = |at: usize| self.tree.ranges.get(at).and_then(|range| range.parent);
        let (mut a, mut b) = (a, b);
        // 大きいほうは相手を含まないので、大きいほうから外へ出る
        while a != b {
            // 図全体の範囲を含むのは、図全体だけ
            if a == 0 || b == 0 {
                return 0;
            }
            let inner = if a > b { &mut a } else { &mut b };
            *inner = parent(*inner).unwrap_or(0);
        }
        a
    }

    /// 枠 (frames の添字) から作った範囲。範囲にしなかった枠は None
    pub fn range_of_frame(&self, frame: usize) -> Option<usize> {
        let of_frame = self.of_frame.get_or_init(|| {
            let mut of_frame = HashMap::new();
            for (index, range) in self.tree.ranges.iter().enumerate() {
                if let Some(frame) = range.frame {
                    of_frame.entry(frame).or_insert(index);
                }
            }
            of_frame
        });
        of_frame.get(&frame).copied()
    }

    /// 範囲 range の枠の outline が包む、内側の箱の枠 (frames の添字)
    pub fn nested_frames(&self, frames: &[Frame], range: usize) -> Vec<usize> {
        nested_frames_of(self.tree, frames, range, |at| self.inner_of(at))
    }

    /// 範囲 range の中の、描く枠を越えずに着く見えない枠 (frames の添字)
    pub fn hidden_frames(&self, frames: &[Frame], range: usize) -> Vec<usize> {
        let mut found = Vec::new();
        let mut waiting = vec![range];
        while let Some(at) = waiting.pop() {
            for inner in self.inner_of(at) {
                if let Some(frame) = self.tree.ranges[inner].frame
                    && !frames[frame].drawn()
                {
                    found.push(frame);
                    waiting.push(inner);
                }
            }
        }
        found
    }

    // 範囲のすぐ内側の範囲 (昇順)
    fn inner_of(&self, range: usize) -> impl Iterator<Item = usize> + '_ {
        let inner = self.inner.get_or_init(|| {
            let mut inner: HashMap<usize, Vec<usize>> = HashMap::new();
            for (index, range) in self.tree.ranges.iter().enumerate() {
                if let Some(parent) = range.parent {
                    inner.entry(parent).or_default().push(index);
                }
            }
            inner
        });
        inner.get(&range).into_iter().flatten().copied()
    }
}
