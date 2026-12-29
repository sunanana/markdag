// 1 つの場所をまっすぐ進む細い線に、本当にかかる物だけの並び。
// 列にそろったノードの端に沿う線の区画には、触れるだけでかからない物がたくさん並び、同じ場所は何度も調べられる。
// 触れるだけの物を 1 度だけ除いて覚え、次からは、かかる物だけを見る。
use std::cell::{Cell, RefCell};

use super::{Bands, Waiting, overlaps, place_key};
use crate::layout::quick_map::QuickMap;

// 選び直して覚えるのは、並びがこれより長いとき。短ければ、そのまま見るほうが速い
const LONG: usize = 24;
// 覚える数の上限
const MOST_KEPT: usize = 1 << 14;

#[derive(Default)]
pub(super) struct Lanes {
    // 場所ごとの、当たる順の並び
    kept: RefCell<QuickMap<u64, Vec<Waiting>>>,
    // 覚えた並びと、その中の物の数
    count: Cell<usize>,
}

impl Lanes {
    /// 場所 at にかかる物の並びを look に渡す。並びが短いか、覚える数の上限に当たっていれば、何もせずに false
    pub fn look(&self, at: f64, bands: &Bands<Waiting>, look: &mut impl FnMut(&[Waiting])) -> bool {
        let near = bands.at(at);
        if near.iter().map(|waiting| waiting.len()).sum::<usize>() <= LONG {
            return false;
        }
        let key = place_key(at);
        if let Some(lane) = self.kept.borrow().get(&key) {
            look(lane);
            return true;
        }
        if self.count.get() >= MOST_KEPT {
            return false;
        }
        let across = [at, at];
        let near = near.into_iter().flatten();
        let mut lane: Vec<Waiting> = near
            .filter(|next| overlaps(across, next.across))
            .copied()
            .collect();
        lane.sort_by(|a, b| a.near.total_cmp(&b.near));
        let mut reach = f64::NEG_INFINITY;
        for next in &mut lane {
            reach = reach.max(next.far);
            next.reach = reach;
        }
        look(&lane);
        self.count.set(self.count.get() + 1 + lane.len());
        self.kept.borrow_mut().insert(key, lane);
        true
    }
}
