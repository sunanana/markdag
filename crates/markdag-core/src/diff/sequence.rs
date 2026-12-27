// 並びの比較。番号に置き換えた 2 つの並びの最長共通部分列と、語に分けた 2 つの文字の似ている度合いを求める。
// 計算の量と、同時に持つ表と候補の一覧の大きさに上限を置き、超える比較はせずに、粗くしたこと (limited) を残す。
use std::collections::{HashMap, HashSet};
use std::hash::Hash;
use std::ops::{Add, Range};

use unicode_normalization::char::is_combining_mark;

use crate::model::util::to_u32;

// 最長共通部分列の表の大きさの上限 (64 ビットの数の個数。8 MiB)。5,000 個どうしの並びが収まる
const TABLE_LIMIT: u64 = 1 << 20;
// 同時に持つ表と候補の一覧の、大きさの合計の上限 (バイト)
const MEMORY_LIMIT: u64 = 32 << 20;
// 求めた点数を覚えておく大きさの合計の上限 (バイト)。違う名前 1,448 個どうしの全部の組が収まる
const KNOWN_LIMIT: u64 = 8 << 20;

/// 計算の量の残りと、持っている表の大きさと、上限を超えて粗くしたことがあるか。計算の量の 1 は、表の数欄ほど。
/// 数と大きさは、usize が 32 ビットの環境でもあふれないように、どれも 64 ビットで数える
#[derive(Debug)]
pub(super) struct Work {
    limit: u64,
    used: u64,
    // known の分も入れたもの
    held: u64,
    pub(super) limited: bool,
    known: Known,
}

// 1 回の比較の中で求めた、名前の組ごとの同じ文字の数。同じ 2 つの名前を何度も比べないように、比較が終わるまで覚えておく。
// 求め直せるものなので、ほかのものを持つ大きさが足りなくなったら手放す
#[derive(Debug, Default)]
struct Known {
    // 前の名前の番号ごと
    rows: Vec<KnownRow>,
    // rows と、その中の一覧の大きさ (バイト)
    bytes: u64,
}

// 前の名前 1 つの、番号が from から続く後の名前ごとの、同じ文字の数 + 1 (まだ求めていなければ 0)
#[derive(Debug, Default)]
struct KnownRow {
    from: usize,
    same: Vec<u32>,
}

impl KnownRow {
    fn place(&self, next: u32) -> Option<usize> {
        (next as usize)
            .checked_sub(self.from)
            .filter(|&at| at < self.same.len())
    }
}

impl Work {
    pub(super) fn new(limit: u64) -> Self {
        Work {
            limit,
            used: 0,
            held: 0,
            limited: false,
            known: Known::default(),
        }
    }

    /// cost の分を使う。残りが足りなければ使わずに偽を返し、粗くしたことを残す
    pub(super) fn take(&mut self, cost: u64) -> bool {
        if self.limit - self.used < cost {
            self.limited = true;
            return false;
        }
        self.used += cost;
        true
    }

    /// 残りの 1/share を、あとの計算のために取っておく。戻り値を give_back に渡すと、また使えるようになる
    pub(super) fn set_aside(&mut self, share: u64) -> u64 {
        let aside = (self.limit - self.used) / share;
        self.limit -= aside;
        aside
    }

    pub(super) fn give_back(&mut self, aside: u64) {
        self.limit += aside;
    }

    /// 表や一覧を確保する前に、その大きさを足す。上限を超えるなら足さずに偽を返し、粗くしたことを残す。
    /// 手放したら release で戻す
    pub(super) fn hold(&mut self, bytes: u64) -> bool {
        if MEMORY_LIMIT - self.held < bytes {
            self.forget();
        }
        if MEMORY_LIMIT - self.held < bytes {
            self.limited = true;
            return false;
        }
        self.held += bytes;
        true
    }

    pub(super) fn release(&mut self, bytes: u64) {
        self.held = self.held.saturating_sub(bytes);
    }

    /// rows × columns 個が入る場所を cells に用意する (中身は空にする)。大きさは確保する前に確かめて足し、上限を超えるなら、
    /// 確保せずに偽を返す。大きさが 2 つの数の掛け算で決まるものは、必ずここを通す。手放すときは drop_room に渡す
    pub(super) fn room<T>(&mut self, cells: &mut Vec<T>, rows: usize, columns: usize) -> bool {
        cells.clear();
        let count = (rows as u64).saturating_mul(columns as u64);
        let has = cells.capacity() as u64;
        if count <= has {
            return true;
        }
        if !self.hold((count - has).saturating_mul(size_of::<T>() as u64)) {
            return false;
        }
        // 伸ばすのではなく作り直す (古い場所と新しい場所を同時に持たないように、先に手放す)。
        // 上限を超えていないので、個数は usize に収まる
        *cells = Vec::new();
        cells.reserve_exact(count as usize);
        true
    }

    /// room で用意した場所を手放す
    pub(super) fn drop_room<T>(&mut self, cells: Vec<T>) {
        self.release(bytes_of::<T>(cells.capacity()));
    }

    #[cfg(test)]
    pub(super) fn used(&self) -> u64 {
        self.used
    }

    /// 今持っている大きさ
    pub(super) fn held(&self) -> u64 {
        self.held - self.known.bytes
    }

    /// 覚えた点数のために持っている大きさ
    pub(super) fn known_bytes(&self) -> u64 {
        self.known.bytes
    }

    /// 覚えた点数の数
    pub(super) fn known_pairs(&self) -> usize {
        let rows = self.known.rows.iter();
        rows.map(|row| row.same.iter().filter(|&&same| same > 0).count())
            .sum()
    }

    /// 前の名前 base と後の名前 next の、前に求めた同じ文字の数。まだ求めていないか、手放していれば None
    pub(super) fn known(&self, base: u32, next: u32) -> Option<usize> {
        let row = self.known.rows.get(base as usize)?;
        let same = row.same[row.place(next)?];
        same.checked_sub(1).map(|same| same as usize)
    }

    /// 求めた同じ文字の数を覚える。nexts は、続けて比べる後の名前の番号の範囲 (next も入る) で、場所はまとめて取る。
    /// 持つ大きさが足りなければ覚えない
    pub(super) fn remember(&mut self, base: u32, next: u32, nexts: &Range<u32>, same: usize) {
        let base = base as usize;
        if self.known.rows.len() <= base && !self.add_known_rows(base + 1) {
            return;
        }
        if self.known.rows[base].place(next).is_none() && !self.widen(base, nexts) {
            return;
        }
        let row = &mut self.known.rows[base];
        if let Some(at) = row.place(next) {
            row.same[at] = to_u32(same).saturating_add(1);
        }
    }

    // 覚えておくために、あと bytes を持てるか。ほかに覚えたものを手放さずに持てる分だけ
    fn can_remember(&self, bytes: u64) -> bool {
        self.known.bytes + bytes <= KNOWN_LIMIT && self.held + bytes <= MEMORY_LIMIT
    }

    // 覚えておく前の名前を count 個まで増やす。持つ大きさが足りなければ偽
    fn add_known_rows(&mut self, count: usize) -> bool {
        let old = self.known.rows.capacity();
        if count > old {
            // 1 つずつ増やしても、移す量が増えすぎないようにする。移す間は、古い場所と新しい場所の両方を持つ
            let wide = count.max(old * 2);
            let bytes = bytes_of::<KnownRow>(wide);
            let mut rows = Vec::new();
            if !self.can_remember(bytes) || !self.room(&mut rows, 1, wide) {
                return false;
            }
            rows.append(&mut self.known.rows);
            let old = std::mem::replace(&mut self.known.rows, rows);
            self.known.bytes = self.known.bytes + bytes - bytes_of::<KnownRow>(old.capacity());
            self.drop_room(old);
        }
        self.known.rows.resize_with(count, KnownRow::default);
        true
    }

    // 覚えておく場所を、番号が nexts の後の名前まで広げる。持つ大きさが足りなければ偽
    fn widen(&mut self, base: usize, nexts: &Range<u32>) -> bool {
        let old = std::mem::take(&mut self.known.rows[base]);
        let (mut from, mut to) = (nexts.start as usize, nexts.end as usize);
        if !old.same.is_empty() {
            (from, to) = (from.min(old.from), to.max(old.from + old.same.len()));
        }
        let mut wide = KnownRow {
            from,
            same: Vec::new(),
        };
        let bytes = bytes_of::<u32>(to - from);
        // 大きさは確かめたので、場所は必ず取れる (ほかに覚えたものを手放すこともない)
        if !self.can_remember(bytes) || !self.room(&mut wide.same, 1, to - from) {
            self.known.rows[base] = old;
            return false;
        }
        wide.same.resize(to - from, 0);
        if !old.same.is_empty() {
            let at = old.from - from;
            wide.same[at..at + old.same.len()].copy_from_slice(&old.same);
        }
        self.known.bytes = self.known.bytes + bytes - bytes_of::<u32>(old.same.len());
        self.drop_room(old.same);
        self.known.rows[base] = wide;
        true
    }

    /// 覚えた点数を手放す
    pub(super) fn forget(&mut self) {
        let known = std::mem::take(&mut self.known);
        self.release(known.bytes);
    }

    /// なくても答えの変わらない計算を、量を most までに絞って行う。足りずにやめても、粗くしたことにはしない
    pub(super) fn spare<T>(&mut self, most: u64, run: impl FnOnce(&mut Work) -> T) -> T {
        let (limit, limited) = (self.limit, self.limited);
        self.limit = limit.min(self.used.saturating_add(most));
        let result = run(self);
        (self.limit, self.limited) = (limit, limited);
        result
    }
}

/// T を count 個持つ大きさ (バイト)
pub(super) fn bytes_of<T>(count: usize) -> u64 {
    count as u64 * size_of::<T>() as u64
}

/// 同じものに同じ番号を付ける (0 から、初めて見た順)
#[derive(Debug)]
pub(super) struct Interner<K> {
    ids: HashMap<K, u32>,
}

impl<K: Hash + Eq> Interner<K> {
    pub(super) fn new() -> Self {
        Interner {
            ids: HashMap::new(),
        }
    }

    pub(super) fn id(&mut self, key: K) -> u32 {
        let next = to_u32(self.ids.len());
        *self.ids.entry(key).or_insert(next)
    }
}

/// 最長共通部分列の組 (前の添字, 後の添字)。いくつもあれば、前でも後でもなるべく頭に近いもの。
/// 頭と終わりの同じ所と、片方にしかないものを除いた残りの表が上限を超えるか、計算の量が足りなければ None
pub(super) fn common_subsequence(
    base: &[u32],
    next: &[u32],
    work: &mut Work,
) -> Option<Vec<(usize, usize)>> {
    let head = common_head(base, next);
    let tail = common_head_of(base[head..].iter().rev(), next[head..].iter().rev());
    let mut pairs: Vec<(usize, usize)> = (0..head).map(|at| (at, at)).collect();
    let (base_end, next_end) = (base.len() - tail, next.len() - tail);
    pairs.extend(middle_pairs(
        base,
        next,
        head..base_end,
        head..next_end,
        work,
    )?);
    pairs.extend((0..tail).map(|at| (base_end + at, next_end + at)));
    Some(pairs)
}

fn common_head<T: PartialEq>(base: &[T], next: &[T]) -> usize {
    common_head_of(base.iter(), next.iter())
}

fn common_head_of<T: PartialEq>(
    base: impl Iterator<Item = T>,
    next: impl Iterator<Item = T>,
) -> usize {
    base.zip(next)
        .take_while(|(left, right)| left == right)
        .count()
}

// 頭と終わりを除いた所の組
fn middle_pairs(
    base: &[u32],
    next: &[u32],
    base_range: std::ops::Range<usize>,
    next_range: std::ops::Range<usize>,
    work: &mut Work,
) -> Option<Vec<(usize, usize)>> {
    let shared = Shared::of(&base[base_range.clone()], &next[next_range.clone()]);
    if shared.rows.is_empty() || shared.columns.is_empty() {
        return Some(Vec::new());
    }
    let bits = shared.columns.len().div_ceil(64);
    if shared.rows.len() as u64 * bits as u64 > TABLE_LIMIT {
        work.limited = true;
        return None;
    }
    let mut table: Vec<u64> = Vec::new();
    if !work.room(&mut table, shared.rows.len(), bits) {
        return None;
    }
    if shared
        .fill(work, |row| table.extend_from_slice(row))
        .is_none()
    {
        work.drop_room(table);
        return None;
    }
    let longer_at =
        |row: usize, column: usize| table[row * bits + column / 64] & (1 << (column % 64)) == 0;
    let mut pairs = Vec::new();
    let (mut row, mut column) = (shared.rows.len(), shared.columns.len());
    while row > 0 && column > 0 {
        if !longer_at(row - 1, column - 1) {
            column -= 1;
            continue;
        }
        row -= 1;
        if row == 0 || !longer_at(row - 1, column - 1) {
            column -= 1;
            pairs.push((
                base_range.start + shared.rows[row].0,
                next_range.start + shared.columns[column].0,
            ));
        }
    }
    work.drop_room(table);
    pairs.reverse();
    Some(pairs)
}

// 2 つの並びから、もう片方にもある要素だけを残したもの。要素は (元の添字, 詰め直した番号)。番号は 0 から slots 個
struct Shared {
    rows: Vec<(usize, usize)>,
    columns: Vec<(usize, usize)>,
    slots: usize,
}

impl Shared {
    fn of(base: &[u32], next: &[u32]) -> Self {
        let in_base: HashSet<u32> = base.iter().copied().collect();
        let mut slots = HashMap::new();
        for id in next {
            if in_base.contains(id) {
                let slot = slots.len();
                slots.entry(*id).or_insert(slot);
            }
        }
        let kept = |sequence: &[u32]| -> Vec<(usize, usize)> {
            (sequence.iter().enumerate())
                .filter_map(|(at, id)| slots.get(id).map(|&slot| (at, slot)))
                .collect()
        };
        Shared {
            rows: kept(base),
            columns: kept(next),
            slots: slots.len(),
        }
    }

    // 最長共通部分列の表を、前の要素 1 個ごとに 1 段ずつ求めて each に渡し、最後の段を返す。後の並びの 64 個を 1 つの数のビットに詰める。
    // 計算の量か、要素ごとの場所を持つ大きさが足りなければ None
    fn fill(&self, work: &mut Work, mut each: impl FnMut(&[u64])) -> Option<Vec<u64>> {
        let bits = self.columns.len().div_ceil(64);
        if self.slots as u64 * bits as u64 > TABLE_LIMIT {
            work.limited = true;
            return None;
        }
        let mut positions: Vec<u64> = Vec::new();
        let enough = work.take(self.rows.len() as u64 * bits as u64)
            && work.room(&mut positions, self.slots, bits);
        enough.then_some(())?;
        positions.resize(self.slots * bits, 0);
        for (column, (_, slot)) in self.columns.iter().enumerate() {
            positions[slot * bits + column / 64] |= 1 << (column % 64);
        }
        let mut row = vec![u64::MAX; bits];
        for (_, slot) in &self.rows {
            next_row(&mut row, &positions[slot * bits..(slot + 1) * bits]);
            each(&row);
        }
        work.drop_room(positions);
        Some(row)
    }

    // 最長共通部分列の長さ
    fn longest(&self, work: &mut Work) -> Option<usize> {
        let last = self.fill(work, |_| {})?;
        let longer = |&column: &usize| last[column / 64] & (1 << (column % 64)) == 0;
        Some((0..self.columns.len()).filter(longer).count())
    }
}

// 最長共通部分列の表を、要素 1 個分進める。hits は、その要素と同じ所のビット。
// ビットが 0 の所は、そこまで見ると共通部分列が 1 つ長くなる所 (始めは全部 1)
fn next_row(row: &mut [u64], hits: &[u64]) {
    let mut carry = false;
    for (value, hits) in row.iter_mut().zip(hits) {
        let (sum, first) = value.overflowing_add(*value & hits);
        let (sum, second) = sum.overflowing_add(u64::from(carry));
        carry = first || second;
        *value = sum | (*value & !hits);
    }
}

/// 重みを付けた最長共通部分列で調べる、同じ番号の組の数の上限
const MATCH_LIMIT: u64 = 1 << 19;

/// 名前の番号と、中身まで含めた全部の番号の組。全部の番号が同じなら、名前の番号も同じ
pub(super) type NamedId = (u32, u32);

// 重みを付けた最長共通部分列の途中。ある同じ番号の組で終わる並びのうち、いちばんよいもの
#[derive(Clone, Copy)]
struct Chain<W> {
    // 組の重みの合計
    weight: W,
    base: u32,
    next: u32,
    previous: Option<u32>,
}

/// 名前の番号の最長共通部分列の組 (前の添字, 後の添字)。同じ長さなら全部の番号まで同じ組が多いもの、それも同じなら頭に近いもの。
/// 頭と終わりの全部の番号が同じ所を除いた残りで、名前の同じ組が上限を超えるか、計算の量が足りなければ None
pub(super) fn common_names(
    base: &[NamedId],
    next: &[NamedId],
    work: &mut Work,
) -> Option<Vec<(usize, usize)>> {
    // 上の 32 ビットで組の数、下の 32 ビットで全部の番号まで同じ組の数を足す
    let weight = |left: &NamedId, right: &NamedId| (1 << 32) + u64::from(left.1 == right.1);
    heaviest_common(base, next, |name| name.0, weight, work)
}

/// 番号 id_of が同じものどうしを、順を保って組にしたもの (前の添字, 後の添字)。重みの合計がいちばん大きい組み方で、同じ重さなら
/// 頭に近いもの。全部が等しいものどうしの重みは、番号の同じほかのものとの重みより小さくないこと。
/// 頭と終わりの等しい所を除いた残りで、番号の同じ組が上限を超えるか、計算の量が足りなければ None
pub(super) fn heaviest_common<T: PartialEq, W: Copy + Ord + Default + Add<Output = W>>(
    base: &[T],
    next: &[T],
    id_of: impl Fn(&T) -> u32,
    weight: impl Fn(&T, &T) -> W,
    work: &mut Work,
) -> Option<Vec<(usize, usize)>> {
    let head = common_head_of(base.iter(), next.iter());
    let tail = common_head_of(base[head..].iter().rev(), next[head..].iter().rev());
    let (base_end, next_end) = (base.len() - tail, next.len() - tail);
    let mut places: HashMap<u32, Vec<usize>> = HashMap::new();
    // 1 つの前の要素の組を、後の終わりの側から見る (同じ前の要素の組どうしをつながないため)
    for at in (head..next_end).rev() {
        places.entry(id_of(&next[at])).or_default().push(at);
    }
    let places_of = |at: usize| places.get(&id_of(&base[at])).map_or(&[][..], Vec::as_slice);
    let matches = total((head..base_end).map(|at| places_of(at).len()));
    let steps = u64::from((next_end - head).max(1).ilog2()) + 1;
    if matches > MATCH_LIMIT {
        work.limited = true;
        return None;
    }
    // ここまで来れば、組の数は usize に収まる
    let mut chains: Vec<Chain<W>> = Vec::new();
    if !work.take(matches * steps) || !work.room(&mut chains, matches as usize, 1) {
        return None;
    }
    // 後の添字までの、いちばんよい並びを引く木 (Fenwick 木)。欄は chains の添字
    let mut best: Vec<Option<u32>> = vec![None; next_end - head + 1];
    let better = |chains: &[Chain<W>], left: Option<u32>, right: Option<u32>| match (left, right) {
        (Some(old), Some(new)) => {
            let (old_chain, new_chain) = (chains[old as usize], chains[new as usize]);
            let wins = new_chain.weight > old_chain.weight
                || (new_chain.weight == old_chain.weight && new_chain.next < old_chain.next);
            Some(if wins { new } else { old })
        }
        (old, new) => old.or(new),
    };
    for (at, own) in base.iter().enumerate().take(base_end).skip(head) {
        for &to in places_of(at) {
            let mut previous = None;
            let mut slot = to - head;
            while slot > 0 {
                previous = better(&chains, previous, best[slot]);
                slot &= slot - 1;
            }
            let before = previous.map_or(W::default(), |chain| chains[chain as usize].weight);
            chains.push(Chain {
                weight: before + weight(own, &next[to]),
                base: to_u32(at),
                next: to_u32(to),
                previous,
            });
            let added = Some(to_u32(chains.len() - 1));
            let mut slot = to - head + 1;
            while slot < best.len() {
                best[slot] = better(&chains, best[slot], added);
                slot += slot & slot.wrapping_neg();
            }
        }
    }
    let mut last = None;
    let mut slot = next_end - head;
    while slot > 0 {
        last = better(&chains, last, best[slot]);
        slot &= slot - 1;
    }
    let mut middle = Vec::new();
    while let Some(chain) = last.map(|at| chains[at as usize]) {
        middle.push((chain.base as usize, chain.next as usize));
        last = chain.previous;
    }
    let mut pairs: Vec<(usize, usize)> = (0..head).map(|at| (at, at)).collect();
    pairs.extend(middle.into_iter().rev());
    pairs.extend((0..tail).map(|at| (base_end + at, next_end + at)));
    work.drop_room(chains);
    Some(pairs)
}

// 個数の合計
fn total(counts: impl Iterator<Item = usize>) -> u64 {
    counts.map(|count| count as u64).sum()
}

/// 増えていく最長の並びの添字。値は全部違うものを渡す
pub(super) fn longest_increasing(values: &[usize]) -> Vec<usize> {
    // 長さごとの、終わりの値がいちばん小さい並びの、終わりの添字
    let mut ends: Vec<usize> = Vec::new();
    let mut previous: Vec<Option<usize>> = Vec::with_capacity(values.len());
    for (at, value) in values.iter().enumerate() {
        let length = ends.partition_point(|&end| values[end] < *value);
        previous.push(length.checked_sub(1).map(|shorter| ends[shorter]));
        if length == ends.len() {
            ends.push(at);
        } else {
            ends[length] = at;
        }
    }
    let mut chosen = Vec::with_capacity(ends.len());
    let mut last = ends.last().copied();
    while let Some(at) = last {
        chosen.push(at);
        last = previous[at];
    }
    chosen.reverse();
    chosen
}

/// 語に番号を付けたもの。番号は、同じ Vocabulary で読んだ文字どうしで比べられる
pub(super) struct Vocabulary<'t> {
    ids: HashMap<&'t str, u32>,
    words: Vec<Word<'t>>,
}

struct Word<'t> {
    text: &'t str,
    chars: u32,
    // 英数字の語か (頭と終わりの同じ文字を数える)
    letters: bool,
}

/// 語に分けた文字。語は番号で持つ。似ている度合いを比べるのに使う
#[derive(Debug)]
pub(super) struct Phrase {
    words: Vec<u32>,
    chars: usize,
    /// 語の間の空白の数
    pub(super) separators: usize,
}

// 違う語 1 つを覚える大きさ (一覧と索引が伸びるときの分も入れたもの)
const WORD_BYTES: u64 = 128;
// 英数字の語どうしの頭と終わりを 1 回比べる計算の量 (文字を見る分のほか)
const ENDS_COST: u64 = 4;
// 頭と終わりを比べるときに、計算の量の 1 で見る文字の数 (まとめて比べるので、表の 1 欄より速い)
const ENDS_AT_ONCE: usize = 8;
// 2 つの文字の似ている度合いを 1 回求める計算の量 (語を見る分と、語の組を選ぶ分のほか)
const SIMILARITY_COST: u64 = 4;
// 語の組を選ぶ表を埋めるときに、計算の量の 1 で埋める欄の数
const CELLS_AT_ONCE: u64 = 8;
// 使い回す表を使って比べる、2 つの語の並びの長さの積の上限。これより大きければ、要る分だけをそのつど確保する
const SMALL_TABLE: u64 = 1 << 14;

/// 語の中の、空白 1 つ (語の間のもの)
const SEPARATOR: &str = " ";

impl Word<'_> {
    // 英数字の語の、頭と終わりの文字
    fn ends(&self) -> Option<(char, char)> {
        let mut chars = self.text.chars();
        let head = chars.next().filter(|_| self.letters)?;
        Some((head, chars.next_back().unwrap_or(head)))
    }
}

impl<'t> Vocabulary<'t> {
    pub(super) fn new() -> Self {
        Vocabulary {
            ids: HashMap::new(),
            words: Vec::new(),
        }
    }

    /// 文字を語に分けて番号を付ける。その大きさを work に足し (手放したら release で戻す)、上限を超えるか、計算の量が足りなければ None
    pub(super) fn phrase(&mut self, text: &'t str, work: &mut Work) -> Option<Phrase> {
        if !work.take(text.len() as u64) {
            return None;
        }
        let split = split_words(text);
        let unknown = (split.iter()).filter(|word| !self.ids.contains_key(*word));
        let own = bytes_of::<Phrase>(1) + bytes_of::<u32>(split.len());
        if !work.hold(own + unknown.count() as u64 * WORD_BYTES) {
            return None;
        }
        let mut phrase = Phrase {
            words: Vec::with_capacity(split.len()),
            chars: text.chars().count(),
            separators: split.iter().filter(|word| **word == SEPARATOR).count(),
        };
        for text in split {
            let next = to_u32(self.words.len());
            let id = *self.ids.entry(text).or_insert(next);
            if id == next {
                self.words.push(Word {
                    text,
                    chars: to_u32(text.chars().count()),
                    letters: text.chars().next().is_some_and(is_letter),
                });
            }
            phrase.words.push(id);
        }
        Some(phrase)
    }

    fn word(&self, id: u32) -> &Word<'t> {
        &self.words[id as usize]
    }

    fn chars_of(&self, id: u32) -> usize {
        self.word(id).chars as usize
    }
}

impl Phrase {
    /// 文字の数
    pub(super) fn len(&self) -> usize {
        self.chars
    }

    /// 語の間の空白のほかの、違う語と、その数 (番号の小さい順)
    fn counted_words(&self, words: &Vocabulary<'_>) -> Vec<(u32, u32)> {
        let mut own: Vec<u32> = (self.words.iter().copied())
            .filter(|&id| words.word(id).text != SEPARATOR)
            .collect();
        own.sort_unstable();
        counted(&own).collect()
    }

    // 語の間の空白だけでも、似ているとみなせることがあるか (何も書いていないものも入る)
    fn is_mostly_blank(&self) -> bool {
        self.separators * 2 >= self.len()
    }
}

/// 小さい順に並んだ番号を、同じものごとにまとめたもの (番号, 個数)
pub(super) fn counted(sorted: &[u32]) -> impl Iterator<Item = (u32, u32)> + use<'_> {
    (sorted.chunk_by(|left, right| left == right)).map(|same| (same[0], to_u32(same.len())))
}

/// 添字ごとの数を足していくもの。触れた添字だけを覚えて、次に使うときに戻す
pub(super) struct Tally {
    // 触れていなければ 0、触れていれば数 + 1
    counts: Vec<u32>,
    touched: Vec<u32>,
}

impl Tally {
    /// 大きさを work に足し、上限を超えるなら None
    pub(super) fn new(len: usize, work: &mut Work) -> Option<Self> {
        let (mut counts, mut touched) = (Vec::new(), Vec::new());
        let enough = work.room(&mut counts, len, 1) && work.room(&mut touched, len, 1);
        enough.then_some(())?;
        counts.resize(len, 0);
        Some(Tally { counts, touched })
    }

    pub(super) fn touch(&mut self, at: u32) {
        let count = &mut self.counts[at as usize];
        if *count == 0 {
            *count = 1;
            self.touched.push(at);
        }
    }

    pub(super) fn add(&mut self, at: u32, count: u32) {
        self.touch(at);
        let held = &mut self.counts[at as usize];
        *held = held.saturating_add(count);
    }

    pub(super) fn count(&self, at: u32) -> u32 {
        self.counts[at as usize].saturating_sub(1)
    }

    /// 触れた添字 (初めて触れた順)
    pub(super) fn touched(&self) -> &[u32] {
        &self.touched
    }

    pub(super) fn clear(&mut self) {
        for at in self.touched.drain(..) {
            self.counts[at as usize] = 0;
        }
    }
}

/// 番号のついた要素の集まりを、番号から引けるようにしたもの。番号の小さい順
pub(super) struct Holders(Vec<Holder>);

// 番号 id を持つ集まりの添字と、個数
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Holder {
    id: u32,
    at: u32,
    count: u32,
}

impl Holders {
    /// groups は、集まりごとの、違う番号と個数。most は、その全部の数がこれを超えない数。
    /// 大きさを work に足し、上限を超えるなら None
    pub(super) fn new<G: IntoIterator<Item = (u32, u32)>>(
        groups: impl Iterator<Item = G>,
        most: usize,
        work: &mut Work,
    ) -> Option<Self> {
        let mut holders = Vec::new();
        work.room(&mut holders, most, 1).then_some(())?;
        for (at, group) in groups.enumerate() {
            let at = to_u32(at);
            holders.extend((group.into_iter()).map(|(id, count)| Holder { id, at, count }));
        }
        holders.sort_unstable();
        Some(Holders(holders))
    }

    /// 番号 id を count 個持つものと共通の個数に、each を掛けて足す。計算の量が足りなければ、足さずに偽を返す
    pub(super) fn add_shared(
        &self,
        (id, count): (u32, u32),
        each: u32,
        tally: &mut Tally,
        work: &mut Work,
    ) -> bool {
        let rest = &self.0[self.0.partition_point(|holder| holder.id < id)..];
        let same = &rest[..rest.partition_point(|holder| holder.id == id)];
        add_holders(same, count, each, tally, work)
    }
}

fn add_holders(same: &[Holder], count: u32, each: u32, tally: &mut Tally, work: &mut Work) -> bool {
    if !work.take(same.len() as u64) {
        return false;
    }
    for holder in same {
        tally.add(holder.at, each.saturating_mul(count.min(holder.count)));
    }
    true
}

/// 文字の並びを、語から引けるようにしたもの。ある文字と似ている見込みを、1 つずつ比べる前に見積もる
pub(super) struct WordIndex {
    holders: Holders,
    // 英数字の語を、頭の文字の順と、終わりの文字の順に並べたもの (同じ語は 1 つ)
    heads: Vec<End>,
    tails: Vec<End>,
    // 語の間の空白だけでも似ていることがあるものの添字
    blank: Vec<u32>,
}

// 英数字の語の、頭か終わりの文字と、holders の中のその語の範囲
struct End {
    letter: char,
    word: u32,
    from: u32,
    to: u32,
}

impl WordIndex {
    /// 大きさを work に足し、上限を超えるなら None
    pub(super) fn new(phrases: &[Phrase], words: &Vocabulary<'_>, work: &mut Work) -> Option<Self> {
        let most = phrases.iter().map(|phrase| phrase.words.len()).sum();
        let groups = phrases.iter().map(|phrase| phrase.counted_words(words));
        let holders = Holders::new(groups, most, work)?;
        let letters = words.words.iter().filter(|word| word.letters).count();
        let (mut heads, mut tails, mut blank) = (Vec::new(), Vec::new(), Vec::new());
        let enough = work.room(&mut heads, letters, 1)
            && work.room(&mut tails, letters, 1)
            && work.room(&mut blank, phrases.len(), 1);
        enough.then_some(())?;
        let mut to = 0;
        for same in holders.0.chunk_by(|left, right| left.id == right.id) {
            let from = to;
            to += same.len();
            let word = same[0].id;
            if let Some((head, tail)) = words.word(word).ends() {
                for (ends, letter) in [(&mut heads, head), (&mut tails, tail)] {
                    ends.push(End {
                        letter,
                        word,
                        from: to_u32(from),
                        to: to_u32(to),
                    });
                }
            }
        }
        for ends in [&mut heads, &mut tails] {
            ends.sort_unstable_by_key(|end| (end.letter, end.word));
        }
        blank.extend(
            (0..to_u32(phrases.len())).filter(|&at| phrases[at as usize].is_mostly_blank()),
        );
        Some(WordIndex {
            holders,
            heads,
            tails,
            blank,
        })
    }

    /// 同じ文字の数の見積もりを、似ていることがあるものの添字ごとに足す
    /// (実際より少なくなることはない。語の間の空白は数えず、空白だけで似ていることがあるものは触れるだけ)。
    /// 計算の量が足りなければ、途中でやめて偽を返す
    pub(super) fn estimate(
        &self,
        phrase: &Phrase,
        words: &Vocabulary<'_>,
        tally: &mut Tally,
        work: &mut Work,
    ) -> bool {
        // 何も書いていないものと似ているのは、何も書いていないものだけ
        let every = phrase.is_mostly_blank() && phrase.len() > 0;
        let count = if every {
            tally.counts.len()
        } else {
            self.blank.len()
        };
        if !work.take(count as u64) {
            return false;
        }
        if every {
            (0..to_u32(count)).for_each(|at| tally.touch(at));
        } else {
            self.blank.iter().for_each(|&at| tally.touch(at));
        }
        phrase.counted_words(words).into_iter().all(|(id, count)| {
            let same = words.word(id).chars;
            (self.holders).add_shared((id, count), same, tally, work)
                && self.estimate_ends(id, count, words, tally, work)
        })
    }

    // 頭か終わりの文字が同じ、ほかの英数字の語の分。似ていない語も 1 つずつ比べるので、比べる前にその数を計算の量に入れる
    fn estimate_ends(
        &self,
        id: u32,
        count: u32,
        words: &Vocabulary<'_>,
        tally: &mut Tally,
        work: &mut Work,
    ) -> bool {
        let Some((head, tail)) = words.word(id).ends() else {
            return true;
        };
        let same_letter = |ends: &'_ [End], letter: char| -> Range<usize> {
            let from = ends.partition_point(|end| end.letter < letter);
            from..from + ends[from..].partition_point(|end| end.letter == letter)
        };
        let same_head = &self.heads[same_letter(&self.heads, head)];
        let same_tail = &self.tails[same_letter(&self.tails, tail)];
        if !work.take((same_head.len() + same_tail.len()) as u64 * ENDS_COST) {
            return false;
        }
        for (at, end) in same_head.iter().chain(same_tail).enumerate() {
            let counted = at >= same_head.len() && words.word(end.word).text.starts_with(head);
            if end.word == id || counted {
                continue;
            }
            let Some(same) = same_ends(words.word(id), words.word(end.word), work) else {
                return false;
            };
            if same == 0 {
                continue;
            }
            let holders = &self.holders.0[end.from as usize..end.to as usize];
            if !add_holders(holders, count, to_u32(same), tally, work) {
                return false;
            }
        }
        true
    }
}

/// 同じ文字の数と、両方の文字数の合計から求める、似ている度合い (0 から 1)
pub(super) fn degree(same: usize, total: usize) -> f64 {
    if total == 0 {
        1.0
    } else {
        2.0 * same as f64 / total as f64
    }
}

/// 似ている度合い (0 から 1) を求めるもの。同じ文字の数 × 2 ÷ 両方の文字数の合計。
/// 同じ文字の数は、語の最長共通部分列 (語の数がいちばん多いもの。同じ数なら文字の数が多いもの) の文字の数に、
/// 同じ場所で入れ替わった英数字の語どうしの、頭と終わりの同じ文字の数を足したもの。どちらも空なら 1。
/// 何度も求めるので、途中で使う一覧は確保し直さずに使い回す
pub(super) struct Scorer {
    // 語の番号ごとの印。求める間だけ使い、終わったら 0 に戻す
    marks: Vec<u32>,
    // もう片方にもある語 (元の添字, 番号)
    rows: Vec<(usize, u32)>,
    columns: Vec<(usize, u32)>,
    table: WordTable,
}

impl Scorer {
    /// bases のどれかと nexts のどれかを、words を使って比べるもの。大きさを work に足し、上限を超えるなら None
    pub(super) fn new(
        bases: &[Phrase],
        nexts: &[Phrase],
        words: &Vocabulary<'_>,
        work: &mut Work,
    ) -> Option<Self> {
        let longest = |phrases: &[Phrase]| {
            (phrases.iter().map(|phrase| phrase.words.len()).max()).unwrap_or(0)
        };
        let mut scorer = Scorer {
            marks: Vec::new(),
            rows: Vec::new(),
            columns: Vec::new(),
            table: WordTable::default(),
        };
        let (rows, columns) = (longest(bases), longest(nexts));
        let enough = work.room(&mut scorer.marks, words.words.len(), 1)
            && work.room(&mut scorer.rows, rows, 1)
            && work.room(&mut scorer.columns, columns, 1)
            && scorer.table.prepare(rows, columns, work);
        enough.then_some(())?;
        scorer.marks.resize(words.words.len(), 0);
        Some(scorer)
    }

    pub(super) fn similarity(
        &mut self,
        base: &Phrase,
        next: &Phrase,
        words: &Vocabulary<'_>,
        work: &mut Work,
    ) -> Option<f64> {
        let same = self.same_chars(base, next, words, work)?;
        Some(degree(same, base.len() + next.len()))
    }

    /// 同じ文字の数。長すぎて数えきれないときは粗くする。計算の量か、使う表を持つ大きさが残っていなければ None
    pub(super) fn same_chars(
        &mut self,
        base: &Phrase,
        next: &Phrase,
        words: &Vocabulary<'_>,
        work: &mut Work,
    ) -> Option<usize> {
        let count = (base.words.len() + next.words.len()) as u64;
        if !work.take(SIMILARITY_COST + count) {
            return None;
        }
        let (base_rest, next_rest, _) = without_same_ends(&base.words, &next.words, |&id| id);
        let rest: usize = base_rest.iter().map(|&id| words.chars_of(id)).sum();
        let ends = base.len() - rest;
        if base_rest.is_empty() || next_rest.is_empty() {
            return Some(ends);
        }
        self.keep_shared(base_rest, next_rest);
        // もう片方にない語を除くと、頭と終わりがまた同じになることが多い
        let (rows, columns, head) = without_same_ends(&self.rows, &self.columns, |word| word.1);
        let tail = self.rows.len() - head - rows.len();
        let chars_of = |id: u32| words.chars_of(id);
        let middle = if rows.is_empty() || columns.is_empty() {
            Some(Vec::new())
        } else if rows.len() as u64 * columns.len() as u64 <= SMALL_TABLE {
            let cells = (self.table).choose(rows, columns, &mut self.marks, chars_of, work)?;
            work.take(cells / CELLS_AT_ONCE).then_some(())?;
            None
        } else {
            Some(word_pairs(rows, columns, chars_of, work))
        };

        let mut same = 0;
        let (mut base_from, mut next_from) = (0, 0);
        let mut add = |left: usize, right: usize| -> Option<()> {
            let (gone, came) = (&base_rest[base_from..left], &next_rest[next_from..right]);
            same += replaced_chars(gone, came, words, work)?;
            same += base_rest.get(left).map_or(0, |&id| words.chars_of(id));
            (base_from, next_from) = (left + 1, right + 1);
            Some(())
        };
        let mut add_kept =
            |(row, column): (usize, usize)| add(self.rows[row].0, self.columns[column].0);
        (0..head).try_for_each(|at| add_kept((at, at)))?;
        let inner = |(row, column): (usize, usize)| (head + row, head + column);
        (middle.as_ref().unwrap_or(&self.table.pairs).iter().copied())
            .map(inner)
            .try_for_each(&mut add_kept)?;
        let ends_at = (self.rows.len() - tail, self.columns.len() - tail);
        (0..tail).try_for_each(|at| add_kept((ends_at.0 + at, ends_at.1 + at)))?;
        add(base_rest.len(), next_rest.len())?;
        Some(ends + same)
    }

    // どちらにもある語を rows と columns に集める
    fn keep_shared(&mut self, base: &[u32], next: &[u32]) {
        const IN_BASE: u32 = 1;
        const IN_BOTH: u32 = 2;
        let marks = &mut self.marks;
        for &id in base {
            marks[id as usize] = IN_BASE;
        }
        self.columns.clear();
        for (at, &id) in next.iter().enumerate() {
            let mark = &mut marks[id as usize];
            if *mark != 0 {
                *mark = IN_BOTH;
                self.columns.push((at, id));
            }
        }
        self.rows.clear();
        self.rows.extend(
            (base.iter().copied().enumerate()).filter(|&(_, id)| marks[id as usize] == IN_BOTH),
        );
        for &id in base {
            marks[id as usize] = 0;
        }
    }
}

// 1 語の重みを文字の数より大きくして、語の数、文字の数の順に比べる
const WORD: u64 = 1 << 40;

// 語の数がいちばん多く、同じ数なら文字の数が多い組を選ぶもの。大きさの上限のある並びを、何度も速く比べる。
// 語の数は 64 語ずつまとめて求め、文字の数も比べないと決まらないときだけ、語の数で通ると分かった欄の重みを求める
#[derive(Default)]
struct WordTable {
    // 後の並びにある語ごとの、前の並びでその語がある行のビット (終わりの行が最下位)
    places: Vec<u64>,
    // 列ごとの、その列から先と組にするときに、その行を使わなくても組の数が変わらない行のビット
    spare: Vec<u64>,
    column_ids: Vec<u32>,
    // 行と列ごとの、そこから先のいちばんよい重みの合計。使わない欄には前の値が残る
    values: Vec<u64>,
    pairs: Vec<(usize, usize)>,
}

impl WordTable {
    // rows 個と columns 個までの、長さの積が SMALL_TABLE までの並びを比べる場所を、先に用意する。
    // 比べるときにも大きさは確かめるので、ここの見込みが足りなくても、確かめずに確保することはない
    fn prepare(&mut self, rows: usize, columns: usize, work: &mut Work) -> bool {
        // どちらにも 1 つは要素があるので、片方の長さも積の上限を超えない
        let most = SMALL_TABLE as usize;
        let (rows, columns) = (rows.min(most), columns.min(most));
        let cells = (rows as u64 * columns as u64).min(SMALL_TABLE) as usize;
        let bits = (cells + rows) / 64 + columns + 1;
        work.room(&mut self.places, bits, 1)
            && work.room(&mut self.spare, bits, 1)
            && work.room(&mut self.column_ids, columns, 1)
            && work.room(&mut self.values, cells + rows + columns + 1, 1)
            && work.room(&mut self.pairs, rows.min(columns), 1)
    }

    // 空でない 2 つの並びの組を選んで pairs に入れ、埋めた欄の数を返す。marks は全部 0 で受け取り、0 に戻して返す。
    // 使う表を持つ大きさが足りなければ None
    fn choose(
        &mut self,
        rows: &[(usize, u32)],
        columns: &[(usize, u32)],
        marks: &mut [u32],
        chars_of: impl Fn(u32) -> usize,
        work: &mut Work,
    ) -> Option<u64> {
        // 後の並びにある語に、1 からの番号を付ける
        let mut slots = 0;
        for &(_, id) in columns {
            let mark = &mut marks[id as usize];
            if *mark == 0 {
                slots += 1;
                *mark = to_u32(slots);
            }
        }
        let bits = rows.len().div_ceil(64);
        let enough = work.room(&mut self.places, slots, bits)
            && work.room(&mut self.spare, columns.len() + 1, bits)
            && work.room(&mut self.pairs, rows.len().min(columns.len()), 1);
        if !enough {
            columns.iter().for_each(|&(_, id)| marks[id as usize] = 0);
            return None;
        }
        self.places.resize(slots * bits, 0);
        for (at, &(_, id)) in rows.iter().rev().enumerate() {
            if let Some(slot) = (marks[id as usize] as usize).checked_sub(1) {
                self.places[slot * bits + at / 64] |= 1 << (at % 64);
            }
        }
        self.spare.resize((columns.len() + 1) * bits, u64::MAX);
        for (column, &(_, id)) in columns.iter().enumerate().rev() {
            let (own, done) = self.spare.split_at_mut((column + 1) * bits);
            let own = &mut own[column * bits..];
            own.copy_from_slice(&done[..bits]);
            let slot = marks[id as usize] as usize - 1;
            next_row(own, &self.places[slot * bits..(slot + 1) * bits]);
        }
        columns.iter().for_each(|&(_, id)| marks[id as usize] = 0);
        let counted = (columns.len() * bits) as u64;
        // どの語も同じ長さなら、語の数だけで決まる
        let mut sizes = rows.iter().map(|&(_, id)| chars_of(id));
        let first = sizes.next();
        if sizes.all(|size| Some(size) == first) {
            let spare = &self.spare;
            let skips_row = |row: usize, column: usize| {
                let at = rows.len() - 1 - row;
                spare[column * bits + at / 64] & (1 << (at % 64)) != 0
            };
            trace(rows, columns, skips_row, &mut self.pairs);
            return Some(counted);
        }
        let longest = (self.spare[..bits].iter()).map(|row| row.count_zeros() as usize);
        let table = Table::with_pairs(rows.len(), columns.len(), longest.sum());
        let cells = self.fill(&table, rows, columns, chars_of, work)?;
        let (values, stride) = (&self.values, columns.len() + 1);
        let skips_row = |row: usize, column: usize| {
            values[(row + 1) * stride + column] >= values[row * stride + column + 1]
        };
        trace(rows, columns, skips_row, &mut self.pairs);
        Some(counted + cells)
    }

    // table が使う欄の重みを求めて、その数を返す。表を持つ大きさが足りなければ None
    fn fill(
        &mut self,
        table: &Table,
        rows: &[(usize, u32)],
        columns: &[(usize, u32)],
        chars_of: impl Fn(u32) -> usize,
        work: &mut Work,
    ) -> Option<u64> {
        let (width, stride) = (table.width(), columns.len() + 1);
        work.room(&mut self.column_ids, columns.len(), 1)
            .then_some(())?;
        self.column_ids.extend(columns.iter().map(|word| word.1));
        let size = (rows.len() + 1) * stride;
        // 使わない欄は読まないので、前の値を残したままにしてよい
        if self.values.len() < size {
            (work.room(&mut self.values, rows.len() + 1, stride)).then_some(())?;
            self.values.resize(size, 0);
        }
        self.values[rows.len() * stride..size].fill(0);
        for (row, &(_, id)) in rows.iter().enumerate().rev() {
            let weight = WORD + chars_of(id) as u64;
            let first = table.first_column(row);
            let (here, below) = self.values[row * stride..].split_at_mut(stride);
            // 使う欄のすぐ外は 0 とみなす (いちばんよい組はそこを通らないので、小さく見積もってよい)
            here[first + width] = 0;
            if first > 0 {
                here[first - 1] = 0;
            }
            let (mut right, mut diagonal) = (0, below[first + width]);
            let cells = here[first..first + width].iter_mut();
            let ids = &self.column_ids[first..first + width];
            for ((cell, other), &down) in (cells.zip(ids).zip(&below[first..first + width])).rev() {
                // 同じ語は必ず組にしてよい (組にしないほうがよくなることはない)
                right = if *other == id {
                    diagonal + weight
                } else {
                    down.max(right)
                };
                *cell = right;
                diagonal = down;
            }
        }
        Some((rows.len() * width) as u64)
    }
}

// 頭から順に、同じ語は組にし、違えば、前の語を飛ばしてもよさが変わらないなら前の語を、変わるなら後の語を飛ばす
fn trace(
    rows: &[(usize, u32)],
    columns: &[(usize, u32)],
    skips_row: impl Fn(usize, usize) -> bool,
    pairs: &mut Vec<(usize, usize)>,
) {
    let (mut row, mut column) = (0, 0);
    while row < rows.len() && column < columns.len() {
        if rows[row].1 == columns[column].1 {
            pairs.push((row, column));
            (row, column) = (row + 1, column + 1);
        } else if skips_row(row, column) {
            row += 1;
        } else {
            column += 1;
        }
    }
}

// 頭と終わりの同じ所を除いた残りと、頭で除いた数。頭と終わりの同じものは、どの最長の並びでも組にできる
fn without_same_ends<'s, T>(
    base: &'s [T],
    next: &'s [T],
    id_of: impl Fn(&T) -> u32,
) -> (&'s [T], &'s [T], usize) {
    let same_id = |(left, right): &(&T, &T)| id_of(left) == id_of(right);
    let head = base.iter().zip(next).take_while(same_id).count();
    let (base, next) = (&base[head..], &next[head..]);
    let tail = (base.iter().rev())
        .zip(next.iter().rev())
        .take_while(same_id)
        .count();
    (&base[..base.len() - tail], &next[..next.len() - tail], head)
}

// 語の数がいちばん多く、同じ数なら文字の数が多い組。語は (元の添字, 番号) で受ける。
// 組の数を先に求めて、表のうちずれの少ない所だけを埋める。
// 語が多すぎるときは、文字の数を見ずに語の数だけで選び、それも無理なら、どれも組にしない
fn word_pairs(
    base: &[(usize, u32)],
    next: &[(usize, u32)],
    chars_of: impl Fn(u32) -> usize,
    work: &mut Work,
) -> Vec<(usize, usize)> {
    if base.is_empty() || next.is_empty() {
        return Vec::new();
    }
    let ids = |words: &[(usize, u32)]| -> Vec<u32> { words.iter().map(|word| word.1).collect() };
    let (rows, columns) = (base.len(), next.len());
    // 組の数が先に分かれば、組にしない語の数も決まるので、表はその数だけずれた所までを埋めればよい
    let longest = Shared::of(&ids(base), &ids(next)).longest(work);
    let table = Table::with_pairs(rows, columns, longest.unwrap_or(0));
    let weight = |left: usize, right: usize, _: &mut Work| {
        let same = base[left].1 == next[right].1;
        Some(same.then(|| WORD + chars_of(base[left].1) as u64))
    };
    (table.heaviest_pairs(1, work, weight))
        .or_else(|| common_subsequence(&ids(base), &ids(next), work))
        .unwrap_or_default()
}

// 表の欄からの進み方
#[derive(Clone, Copy, PartialEq)]
#[repr(u8)]
enum Step {
    SkipBase,
    SkipNext,
    Pair,
}

/// 2 つの並びを、順を保って組にする表。前の要素が行、後の要素が列。
/// 組にしない要素の数の上限が分かっていれば、それだけずれた所までの欄だけを使う
pub(super) struct Table {
    rows: usize,
    columns: usize,
    skipped_rows: usize,
    skipped_columns: usize,
}

impl Table {
    pub(super) fn new(rows: usize, columns: usize) -> Self {
        Table::with_pairs(rows, columns, 0)
    }

    // 組が少なくとも count 個できると分かっているもの
    fn with_pairs(rows: usize, columns: usize, count: usize) -> Self {
        Table {
            rows,
            columns,
            skipped_rows: rows - count,
            skipped_columns: columns - count,
        }
    }

    // 1 行で使う列の数
    fn width(&self) -> usize {
        (self.skipped_rows + self.skipped_columns + 1).min(self.columns)
    }

    // その行で使う最初の列
    fn first_column(&self, row: usize) -> usize {
        row.saturating_sub(self.skipped_rows)
            .min(self.columns - self.width())
    }

    /// 重みの合計がいちばん大きい組。同じ大きさなら頭に近いもの。
    /// weight は、前と後の添字の重みを返す (組にしないなら Some(None)、計算をやめるなら None)。
    /// 欄の数 × cost の計算の量と、表の大きさを先に確かめ、足りないか、途中でやめたら None
    pub(super) fn heaviest_pairs<W>(
        &self,
        cost: u64,
        work: &mut Work,
        weight: impl FnMut(usize, usize, &mut Work) -> Option<Option<W>>,
    ) -> Option<Vec<(usize, usize)>>
    where
        W: Copy + Default + PartialOrd + std::ops::Add<Output = W>,
    {
        if self.rows == 0 || self.columns == 0 {
            return Some(Vec::new());
        }
        let cells = (self.rows as u64).saturating_mul(self.width() as u64);
        work.take(cells.saturating_mul(cost)).then_some(())?;
        // 重みの合計は 2 段だけを持ち、欄ごとには進み方だけを 2 ビットで残す
        let stride = self.width().div_ceil(4);
        let (mut steps, mut below, mut here) = (Vec::new(), Vec::new(), Vec::new());
        let enough = work.room(&mut steps, self.rows, stride)
            && work.room(&mut below, self.columns + 1, 1)
            && work.room(&mut here, self.columns + 1, 1);
        let filled = enough.then(|| {
            steps.resize(self.rows * stride, 0);
            self.fill(work, weight, &mut steps, [&mut below, &mut here])
        });
        work.drop_room(below);
        work.drop_room(here);
        if filled.flatten().is_none() {
            work.drop_room(steps);
            return None;
        }
        let mut pairs = Vec::new();
        let (mut row, mut column) = (0, 0);
        while row < self.rows && column < self.columns {
            let cell = column - self.first_column(row);
            let step = steps[row * stride + cell / 4] >> (cell % 4 * 2) & 3;
            if step == Step::Pair as u8 {
                pairs.push((row, column));
            }
            row += usize::from(step != Step::SkipNext as u8);
            column += usize::from(step != Step::SkipBase as u8);
        }
        work.drop_room(steps);
        Some(pairs)
    }

    // 欄ごとの、その行と列から先のいちばんよい組の始め方を、全部 0 の steps に書く。below と here は、重みの合計を持つ場所
    fn fill<W>(
        &self,
        work: &mut Work,
        mut weight: impl FnMut(usize, usize, &mut Work) -> Option<Option<W>>,
        steps: &mut [u8],
        [mut below, mut here]: [&mut Vec<W>; 2],
    ) -> Option<()>
    where
        W: Copy + Default + PartialOrd + std::ops::Add<Output = W>,
    {
        let width = self.width();
        let stride = width.div_ceil(4);
        // 使わない欄は 0 のまま (いちばんよい組はそこを通らないので、小さく見積もってよい)
        for side in [&mut below, &mut here] {
            side.resize(self.columns + 1, W::default());
        }
        for row in (0..self.rows).rev() {
            let first = self.first_column(row);
            here[first + width] = W::default();
            for column in (first..first + width).rev() {
                let (down, right) = (below[column], here[column + 1]);
                let (mut best, mut step) = if down >= right {
                    (down, Step::SkipBase)
                } else {
                    (right, Step::SkipNext)
                };
                if let Some(own) = weight(row, column, work)? {
                    let paired = below[column + 1] + own;
                    if paired >= best {
                        (best, step) = (paired, Step::Pair);
                    }
                }
                here[column] = best;
                let cell = column - first;
                steps[row * stride + cell / 4] |= (step as u8) << (cell % 4 * 2);
            }
            std::mem::swap(&mut below, &mut here);
        }
        Some(())
    }
}

// 同じ場所で入れ替わった語の並びから、英数字の語を順に 1 対 1 で比べ、頭と終わりの同じ文字の数を足す。
// 終わりは頭で数えた残りだけを見て、長いほうの語の半分に届かない組は数えない。計算の量が足りなければ None
fn replaced_chars(
    base: &[u32],
    next: &[u32],
    words: &Vocabulary<'_>,
    work: &mut Work,
) -> Option<usize> {
    if base.is_empty() || next.is_empty() {
        return Some(0);
    }
    fn letters<'w>(ids: &[u32], words: &'w Vocabulary<'_>) -> impl Iterator<Item = &'w Word<'w>> {
        ids.iter()
            .map(|&id| words.word(id))
            .filter(|word| word.letters)
    }
    letters(base, words)
        .zip(letters(next, words))
        .map(|(left, right)| {
            work.take(ENDS_COST).then_some(())?;
            same_ends(left, right, work)
        })
        .sum()
}

// 2 つの語の、頭と終わりの同じ文字の数。長いほうの語の半分に届かなければ 0。計算の量が足りなければ None
fn same_ends(left: &Word<'_>, right: &Word<'_>, work: &mut Work) -> Option<usize> {
    let shorter = left.chars.min(right.chars) as usize;
    let half = left.chars.max(right.chars).div_ceil(2) as usize;
    if shorter < half {
        return Some(0);
    }
    let (left, right) = (left.text, right.text);
    if !work.take((left.len().min(right.len()) / ENDS_AT_ONCE) as u64) {
        return None;
    }
    // 同じバイトの続きが字の途中で終わっていれば、その字は入れない
    let (left_bytes, right_bytes) = (left.as_bytes(), right.as_bytes());
    let mut head = same_run(
        left_bytes.chunks(RUN).zip(right_bytes.chunks(RUN)),
        |(left, right)| common_head(left, right),
    );
    while !left.is_char_boundary(head) {
        head -= 1;
    }
    let mut tail = left.len()
        - same_run(
            left_bytes.rchunks(RUN).zip(right_bytes.rchunks(RUN)),
            |(left, right)| common_head_of(left.iter().rev(), right.iter().rev()),
        );
    while !left.is_char_boundary(tail) {
        tail += 1;
    }
    let head = left[..head].chars().count();
    let same = head + left[tail..].chars().count().min(shorter - head);
    Some(if same >= half { same } else { 0 })
}

// まとめて比べるバイトの数
const RUN: usize = 64;

// 2 つの並びを RUN ずつに区切った組の、先頭から続く同じものの数。rest は、違う所のある組の中の数を求める
fn same_run<'b>(
    runs: impl Iterator<Item = (&'b [u8], &'b [u8])>,
    rest: impl Fn((&'b [u8], &'b [u8])) -> usize,
) -> usize {
    let mut same = 0;
    for (left, right) in runs {
        if left != right {
            return same + rest((left, right));
        }
        same += left.len();
    }
    same
}

/// 文字を語に分ける。英数字の続きと空白の続きは 1 語、ほかは 1 文字ずつ。
/// 1 つの字として描く続き (結合文字、異体字セレクター、ZWJ でつないだ絵文字、肌の色、国旗) は離さない。つなげると元の文字に戻る
pub(super) fn split_words(text: &str) -> Vec<&str> {
    let mut words = Vec::new();
    let mut start = 0;
    let mut previous: Option<char> = None;
    let mut class = CharClass::Other;
    // 今の語の終わりに続く、国旗の字の数
    let mut flags = 0;
    for (at, c) in text.char_indices() {
        let own = class_of(c);
        let joined = match previous {
            None => true,
            Some(previous) => {
                extends_previous(c)
                    || previous == ZERO_WIDTH_JOINER
                    || (is_flag_letter(c) && flags % 2 == 1)
                    || (own == class && own != CharClass::Other)
            }
        };
        if !joined {
            words.push(&text[start..at]);
            start = at;
            flags = 0;
        }
        if !joined || previous.is_none() {
            class = own;
        }
        flags = if is_flag_letter(c) { flags + 1 } else { 0 };
        previous = Some(c);
    }
    if start < text.len() {
        words.push(&text[start..]);
    }
    words
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CharClass {
    Letters,
    Blank,
    Other,
}

const ZERO_WIDTH_JOINER: char = '\u{200D}';

fn class_of(c: char) -> CharClass {
    if is_letter(c) {
        CharClass::Letters
    } else if c.is_whitespace() {
        CharClass::Blank
    } else {
        CharClass::Other
    }
}

// 語として続ける英数字 (欧文の字と数字)。漢字、仮名、ハングル、全角の英数字、囲み文字は 1 文字ずつに分ける
fn is_letter(c: char) -> bool {
    c < '\u{2000}' && c.is_alphanumeric()
}

// 前の字に重ねて描く字
fn extends_previous(c: char) -> bool {
    matches!(
        c,
        ZERO_WIDTH_JOINER
            | '\u{200C}'
            // 半角の濁点と半濁点
            | '\u{FF9E}'
            | '\u{FF9F}'
            // 肌の色
            | '\u{1F3FB}'..='\u{1F3FF}'
            // 地域の旗の綴り
            | '\u{E0020}'..='\u{E007F}'
    ) || is_combining_mark(c)
}

// 国旗の綴りの字 (2 つで 1 つの旗)
fn is_flag_letter(c: char) -> bool {
    matches!(c, '\u{1F1E6}'..='\u{1F1FF}')
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLENTY: u64 = 1 << 32;

    fn ids(text: &str) -> Vec<u32> {
        text.chars().map(u32::from).collect()
    }

    fn common(base: &str, next: &str) -> Vec<(usize, usize)> {
        common_subsequence(&ids(base), &ids(next), &mut Work::new(PLENTY)).expect("上限の中")
    }

    fn alike(base: &str, next: &str) -> f64 {
        let (mut words, mut work) = (Vocabulary::new(), Work::new(PLENTY));
        let mut phrase = |text| words.phrase(text, &mut work).expect("上限の中");
        let (base, next) = ([phrase(base)], [phrase(next)]);
        scorer(&base, &next, &words)
            .similarity(&base[0], &next[0], &words, &mut work)
            .expect("上限に当たらない")
    }

    fn scorer(bases: &[Phrase], nexts: &[Phrase], words: &Vocabulary<'_>) -> Scorer {
        Scorer::new(bases, nexts, words, &mut Work::new(PLENTY)).expect("上限の中")
    }

    // 大きさと数は、usize が 32 ビットの環境でも、32 ビットの境目であふれない
    #[test]
    fn sizes_and_counts_go_beyond_32_bits() {
        assert_eq!(total(std::iter::repeat_n(65_535, 65_536)), 4_294_901_760);
        assert_eq!(total(std::iter::repeat_n(65_536, 65_536)), 1 << 32);
        assert_eq!(bytes_of::<u64>(1 << 29), 1 << 32);
        assert_eq!(bytes_of::<Chain<u64>>(u32::MAX as usize), 24 * 0xffff_ffff);
        let mut work = Work::new(PLENTY);
        // 掛け算が 32 ビットや 64 ビットを越えても、確保せずに断る
        for (rows, columns) in [
            (65_536, 65_536),
            (1 << 30, 1 << 30),
            (usize::MAX, usize::MAX),
        ] {
            let mut cells: Vec<u64> = Vec::new();
            assert!(!work.room(&mut cells, rows, columns));
            assert!(std::mem::take(&mut work.limited));
            assert_eq!((cells.capacity(), work.held()), (0, 0));
        }
        assert!(!work.hold(1 << 32));
        assert!(work.limited);
        assert_eq!(work.held(), 0);
        // 同じ名前の組の数が 32 ビットを越えても、上限を超えたと分かる
        let mut same: Vec<NamedId> = vec![(0, 0); 65_536];
        let next = same.clone();
        (same[0], same[65_535]) = ((0, 1), (0, 1));
        let mut work = Work::new(u64::MAX);
        assert_eq!(common_names(&same, &next, &mut work), None);
        assert!(work.limited);
    }

    // 表を全部埋めて求めた長さ
    fn length_by_table(base: &[u32], next: &[u32]) -> usize {
        let mut previous = vec![0usize; next.len() + 1];
        for left in base {
            let mut row = vec![0usize; next.len() + 1];
            for (at, right) in next.iter().enumerate() {
                row[at + 1] = if left == right {
                    previous[at] + 1
                } else {
                    row[at].max(previous[at + 1])
                };
            }
            previous = row;
        }
        previous[next.len()]
    }

    #[test]
    fn words_keep_runs_of_letters_and_split_the_rest_by_character() {
        let cases: &[(&str, &[&str])] = &[
            ("", &[]),
            ("Fix the login2", &["Fix", " ", "the", " ", "login2"]),
            ("確認する", &["確", "認", "す", "る"]),
            ("API を v2 に", &["API", " ", "を", " ", "v2", " ", "に"]),
            ("café, ok!", &["café", ",", " ", "ok", "!"]),
            ("a  b", &["a", "  ", "b"]),
        ];
        for (text, expected) in cases {
            assert_eq!(split_words(text), *expected, "{text:?}");
        }
    }

    #[test]
    fn words_never_cut_a_character_that_is_drawn_as_one() {
        let family = "👨\u{200D}👩\u{200D}👧";
        let skin = "👍\u{1F3FD}";
        let japan = "🇯🇵";
        let france = "🇫🇷";
        let heart = "❤\u{FE0F}";
        let ga = "か\u{3099}";
        let kanji = "葛\u{E0100}";
        let england = "🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}";
        let text = format!("{family}{skin}{japan}{france}{heart}{ga}{kanji}{england}e\u{301}x");
        assert_eq!(
            split_words(&text),
            [
                family,
                skin,
                japan,
                france,
                heart,
                ga,
                kanji,
                england,
                "e\u{301}x"
            ]
        );
    }

    #[test]
    fn words_join_back_to_the_text() {
        for text in [
            "a\u{200D}",
            "\u{301}x",
            "🇯",
            "🇯🇵🇫",
            "\u{200D}👩",
            " \u{FE0F}a",
        ] {
            assert_eq!(split_words(text).concat(), text, "{text:?}");
        }
    }

    #[test]
    fn common_subsequence_pairs_equal_items_in_order() {
        assert_eq!(common("abc", "abc"), [(0, 0), (1, 1), (2, 2)]);
        assert_eq!(common("abc", "xaybz"), [(0, 1), (1, 3)]);
        assert_eq!(common("abc", "xyz"), []);
        assert_eq!(common("", "abc"), []);
        assert_eq!(common("abc", ""), []);
    }

    #[test]
    fn common_subsequence_is_always_the_longest() {
        // 番号の種類が少ない並びを決まった手順で作り、表で求めた長さと比べる (64 個を越える並びも入れる)
        let mut seed = 7u64;
        let mut random = |limit: u64| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            (seed >> 33) % limit
        };
        for round in 0..400u64 {
            let kinds = 1 + round % 9;
            let base: Vec<u32> = (0..random(200)).map(|_| random(kinds) as u32).collect();
            let next: Vec<u32> = (0..random(200)).map(|_| random(kinds) as u32).collect();
            let pairs = common_subsequence(&base, &next, &mut Work::new(PLENTY)).expect("上限の中");
            assert_eq!(pairs.len(), length_by_table(&base, &next), "{round}");
            assert!(pairs.iter().all(|&(left, right)| base[left] == next[right]));
            assert!(
                pairs
                    .windows(2)
                    .all(|two| two[0].0 < two[1].0 && two[0].1 < two[1].1)
            );
        }
    }

    // 決まった手順で作る、名前の番号が names 種類までの短い並び。全部の番号は名前ごとに 2 種類
    fn named(seed: u64, names: u64) -> Vec<NamedId> {
        let mut state = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
        let mut draw = |limit: u64| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (state >> 33) % limit
        };
        let len = draw(8);
        (0..len)
            .map(|_| {
                let name = draw(names) as u32;
                (name, name * 2 + draw(2) as u32)
            })
            .collect()
    }

    // 全部の並びを試して求めた、いちばんよい (組の数, 全部の番号まで同じ組の数)
    fn best_by_trying(base: &[NamedId], next: &[NamedId]) -> (usize, usize) {
        let (Some((left, base_rest)), Some((right, next_rest))) =
            (base.split_first(), next.split_first())
        else {
            return (0, 0);
        };
        let skipped = best_by_trying(base_rest, next).max(best_by_trying(base, next_rest));
        if left.0 != right.0 {
            return skipped;
        }
        let (count, whole) = best_by_trying(base_rest, next_rest);
        skipped.max((count + 1, whole + usize::from(left.1 == right.1)))
    }

    #[test]
    fn common_names_prefers_wholly_equal_pairs() {
        for seed in 0..3000 {
            let names = seed % 3 + 1;
            let (base, next) = (named(seed * 2 + 1, names), named(seed * 2 + 2, names));
            let mut work = Work::new(1_000_000);
            let pairs = common_names(&base, &next, &mut work).expect("上限に当たらない");
            assert!(pairs.is_sorted_by(|a, b| a.0 < b.0 && a.1 < b.1));
            assert!(pairs.iter().all(|&(a, b)| base[a].0 == next[b].0));
            let whole = pairs.iter().filter(|&&(a, b)| base[a] == next[b]).count();
            assert_eq!(
                (pairs.len(), whole),
                best_by_trying(&base, &next),
                "{base:?} {next:?}"
            );
        }
        // どれも同じよさなら、頭に近いもの
        let pairs = |base: &[NamedId], next: &[NamedId]| {
            common_names(base, next, &mut Work::new(1000)).expect("上限に当たらない")
        };
        assert_eq!(pairs(&[(0, 0), (0, 1)], &[(0, 2)]), [(0, 0)]);
        assert_eq!(pairs(&[(0, 2)], &[(0, 0), (0, 1)]), [(0, 0)]);
    }

    #[test]
    fn common_names_stops_at_the_limit() {
        let same: Vec<NamedId> = (0..2000).map(|at| (0, at)).collect();
        let other: Vec<NamedId> = (0..2000).map(|at| (0, at + 5000)).collect();
        let mut work = Work::new(u64::MAX);
        assert_eq!(common_names(&same, &other, &mut work), None);
        assert!(work.limited);
        // 全部の番号が同じ頭と終わりは、数に入れない
        let mut work = Work::new(10);
        assert_eq!(
            common_names(&same, &same, &mut work).map(|pairs| pairs.len()),
            Some(2000)
        );
        assert!(!work.limited);
    }

    // 決まった手順で作る、語の番号と文字の数の並び。文字の数は番号で決まる
    fn word_rows(seed: u64, len: u64, kinds: u64) -> Vec<(usize, u32)> {
        let mut state = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
        let mut draw = |limit: u64| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (state >> 33) % limit
        };
        (0..draw(len))
            .map(|_| draw(kinds) as u32)
            .map(|id| (id as usize, id))
            .collect()
    }

    #[test]
    fn every_way_to_choose_words_gives_the_same_pairs() {
        let chars_of = |id: u32| id as usize % 7 + 1;
        let mut table = WordTable::default();
        let mut marks = vec![0; 64];
        for seed in 0..600 {
            // 短い並びをたくさんと、長い並びを少し
            let len = if seed % 10 == 0 { 300 } else { 30 };
            let kinds = [2, 5, 40][seed as usize % 3];
            let base = word_rows(seed * 2 + 1, len, kinds);
            let mut next = word_rows(seed * 2 + 2, len, kinds);
            if seed % 2 == 0 {
                // 大部分が同じ並び
                next = (base.iter().copied().enumerate())
                    .filter(|(at, _)| at % 17 != 3)
                    .map(|(_, word)| word)
                    .chain(next.into_iter().take(5))
                    .collect();
            }
            let weight = |left: usize, right: usize, _: &mut Work| {
                let same = base[left].1 == next[right].1;
                Some(same.then(|| WORD + chars_of(base[left].1) as u64))
            };
            let mut work = Work::new(PLENTY);
            let whole = Table::new(base.len(), next.len())
                .heaviest_pairs(1, &mut work, weight)
                .expect("上限に当たらない");
            let mut own = Work::new(PLENTY);
            (table.choose(&base, &next, &mut marks, chars_of, &mut own)).expect("上限の中");
            assert_eq!(table.pairs, whole, "{seed}");
            assert!(marks.iter().all(|&mark| mark == 0));
            assert_eq!(
                word_pairs(&base, &next, chars_of, &mut work),
                whole,
                "{seed}"
            );
            let ids =
                |words: &[(usize, u32)]| -> Vec<u32> { words.iter().map(|word| word.1).collect() };
            assert_eq!(whole.len(), length_by_table(&ids(&base), &ids(&next)));
            assert!(!work.limited);
            assert_eq!(work.held(), 0);
        }
    }

    // 共通の語を外すと片方に語が残らない (か、少しだけ残る) 長い名前どうし。残りの語の種類がいくつあっても、使う表は小さいまま
    #[test]
    fn a_side_without_words_needs_no_table() {
        let kinds = 12_288;
        // 漢字 1 文字ずつ。頭と終わりの英字は、頭と終わりの同じ所として外されないようにするもの
        let all: String = (0..kinds)
            .map(|at| char::from_u32(0x4e00 + at).expect("漢字"))
            .collect();
        for left in [0, 1, 2, 63, 64, 65] {
            let few: String = all
                .chars()
                .skip(6_000)
                .take(left)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            let (long, short) = (format!("X{}X", all.repeat(3)), format!("Y{all}{few}Y"));
            for (base, next) in [(&long, &short), (&short, &long)] {
                let mut words = Vocabulary::new();
                let mut work = Work::new(PLENTY);
                let bases = [words.phrase(base, &mut work).expect("上限の中")];
                let nexts = [words.phrase(next, &mut work).expect("上限の中")];
                let mut scorer = Scorer::new(&bases, &nexts, &words, &mut work).expect("上限の中");
                let before = work.held();
                let same = scorer.same_chars(&bases[0], &nexts[0], &words, &mut work);
                // few の字は、2 回目の all の中に、並びの逆に 1 つだけ同じ順で見つかる (前と後で長い並びの組が 1 つ増える)
                assert!(
                    same.is_some_and(|same| same >= kinds as usize),
                    "{left} {same:?}"
                );
                assert!(!work.limited);
                assert!(
                    work.held() - before < 1 << 20,
                    "{left}: {}",
                    work.held() - before
                );
                assert!(scorer.marks.iter().all(|&mark| mark == 0));
            }
        }
    }

    // 表を持つ大きさが足りずにやめても、次に比べるときに前の印が残らない
    #[test]
    fn a_refused_table_leaves_no_marks() {
        let (base, next) = (word_rows(1, 100, 40), word_rows(2, 100, 40));
        let mut table = WordTable::default();
        let mut marks = vec![0; 64];
        let mut work = Work::new(PLENTY);
        assert!(work.hold(MEMORY_LIMIT));
        let chosen = table.choose(&base, &next, &mut marks, |_| 1, &mut work);
        assert_eq!(chosen, None);
        assert!(work.limited && marks.iter().all(|&mark| mark == 0));
    }

    #[test]
    fn longest_increasing_leaves_out_the_fewest() {
        assert_eq!(longest_increasing(&[]), Vec::<usize>::new());
        assert_eq!(longest_increasing(&[2, 0, 1]), [1, 2]);
        assert_eq!(longest_increasing(&[2, 1, 0]).len(), 1);
        assert_eq!(longest_increasing(&[0, 3, 1, 2, 4]), [0, 2, 3, 4]);
        for seed in 0..2000u64 {
            let mut values: Vec<usize> = named(seed, 50).iter().map(|id| id.0 as usize).collect();
            let mut seen = std::collections::HashSet::new();
            values.retain(|value| seen.insert(*value));
            let longest = (0u32..1 << values.len())
                .filter_map(|mask| {
                    let chosen: Vec<usize> = (0..values.len())
                        .filter(|at| mask & (1 << at) != 0)
                        .map(|at| values[at])
                        .collect();
                    chosen.is_sorted().then_some(chosen.len())
                })
                .max();
            let chosen = longest_increasing(&values);
            assert!(chosen.is_sorted_by(|a, b| a < b && values[*a] < values[*b]));
            assert_eq!(Some(chosen.len()), longest);
        }
    }

    #[test]
    fn estimates_are_never_lower_than_the_similarity() {
        let long = "ab確".repeat(60);
        let long_word = format!("{}yz", "x".repeat(80));
        let names = [
            "",
            " ",
            " a ",
            " b ",
            "x y z",
            "ログインの確認をする",
            "ログインの再確認をする",
            "確認をするログインの",
            "task001",
            "task001x",
            "Fix login page",
            "Fix the login pages",
            "a b c a b",
            "b a",
            "公開する",
            "xtask001",
            "release-plan v2",
            "caf\u{e9} \u{e8}t\u{e9}s",
            "caf\u{e8} \u{e9}t\u{e9}s",
            &long,
            &long[7..],
            &long_word,
            &long_word[1..],
        ];
        let (mut words, mut work) = (Vocabulary::new(), Work::new(PLENTY));
        let phrases: Vec<Phrase> = (names.iter())
            .map(|name| words.phrase(name, &mut work).expect("上限の中"))
            .collect();
        let index = WordIndex::new(&phrases, &words, &mut work).expect("上限の中");
        let mut tally = Tally::new(phrases.len(), &mut work).expect("上限の中");
        let mut scorer = scorer(&phrases, &phrases, &words);
        for base in &phrases {
            assert!(index.estimate(base, &words, &mut tally, &mut work));
            for (at, next) in phrases.iter().enumerate() {
                let same = tally.count(at as u32) as usize;
                let same = same + base.separators.min(next.separators);
                let exact = scorer.similarity(base, next, &words, &mut work);
                let exact = exact.expect("上限の中");
                let context = format!("{:?} {exact}", names[at]);
                assert!(
                    exact <= degree(same, base.len() + next.len()) + 1e-9,
                    "{context}"
                );
                assert!(
                    exact < 0.5 || tally.touched().contains(&(at as u32)),
                    "{context}"
                );
            }
            tally.clear();
        }
    }

    #[test]
    fn comparing_long_words_counts_the_characters() {
        let (mut words, mut work) = (Vocabulary::new(), Work::new(PLENTY));
        let texts = ["X", "Y"].map(|mark| format!("{}{mark}", "q".repeat(8_000)));
        let [base, next] =
            [&texts[0], &texts[1]].map(|text| words.phrase(text, &mut work).expect("上限の中"));
        let (bases, nexts) = ([base], [next]);
        let (base, next) = (&bases[0], &nexts[0]);
        let mut scorer = scorer(&bases, &nexts, &words);
        let before = work.used();
        let exact = scorer.similarity(base, next, &words, &mut work);
        let exact = exact.expect("上限の中");
        assert_eq!(exact, 8_000.0 / 8_001.0);
        assert!(work.used() - before >= 1_000, "{}", work.used() - before);
        let index = WordIndex::new(&nexts, &words, &mut work).expect("上限の中");
        let mut tally = Tally::new(1, &mut work).expect("上限の中");
        let before = work.used();
        assert!(index.estimate(base, &words, &mut tally, &mut work));
        assert!(work.used() - before >= 1_000, "{}", work.used() - before);
        // 途中で足りなくなれば、やめる
        let mut nothing_left = Work::new(0);
        assert_eq!(
            scorer.similarity(base, base, &words, &mut nothing_left),
            None
        );
        assert!(!index.estimate(base, &words, &mut tally, &mut Work::new(500)));
    }

    #[test]
    fn common_subsequence_stops_at_the_limit() {
        // 同じものがどちらにもあり、頭も終わりも違うので、並びの大きさの分の計算が要る
        let base: Vec<u32> = (0..3000).collect();
        let next: Vec<u32> = (0..3000).rev().collect();
        let mut work = Work::new(1000);
        assert_eq!(common_subsequence(&base, &next, &mut work), None);
        assert!(work.limited);
        // 片方にしかないものと、頭と終わりの同じ所は、上限に数えない
        let other: Vec<u32> = (5000..8000).collect();
        let mut work = Work::new(10_000);
        assert_eq!(
            common_subsequence(&base, &other, &mut work),
            Some(Vec::new())
        );
        assert_eq!(
            common_subsequence(&base, &base, &mut work).map(|pairs| pairs.len()),
            Some(3000)
        );
        assert!(!work.limited);
    }

    #[test]
    fn similarity_counts_the_same_characters() {
        assert_eq!(alike("確認する", "確認する"), 1.0);
        assert_eq!(alike("abc", "確認"), 0.0);
        assert_eq!(alike("", ""), 1.0);
        assert_eq!(alike("", "a"), 0.0);
        // 同じ 5 文字 × 2 ÷ (5 + 9)
        assert_eq!(alike("テストする", "スマホでテストする"), 10.0 / 14.0);
        // 語の並びが入れ替わったら、同じ語の数なら文字の多いほうを残し、語の数が違えば多いほうを残す
        assert_eq!(alike("a longword", "longword a"), 16.0 / 20.0);
        assert_eq!(alike("longword確認", "確認longword"), 4.0 / 20.0);
    }

    #[test]
    fn similarity_counts_the_same_ends_of_replaced_words() {
        assert!(alike("task001", "task001x") >= 0.75);
        assert!(alike("Fix login", "Add tests") < 0.5);
        assert!(alike("ab", "abab") < 0.75);
        // 長いほうの語の半分が同じでなければ数えない
        assert_eq!(alike("abcd", "abxyzw"), 0.0);
        assert_eq!(alike("abcd", "abzz"), 0.5);
        // 頭と終わりの両方
        assert_eq!(alike("reading", "riding"), 2.0 * 5.0 / 13.0);
        // 日本語の文字どうしは語の並びだけで比べる
        assert_eq!(alike("確", "認"), 0.0);
    }

    #[test]
    fn similarity_is_symmetric_enough_and_stays_between_zero_and_one() {
        let texts = [
            "",
            "a",
            "ab",
            "abab",
            "aaaa",
            "task 001",
            "task001",
            "確認 task",
            "task 確認 task",
            "a b a b a",
            "b a b a b",
            "🇯🇵 と 👨\u{200D}👩\u{200D}👧",
            "  ",
        ];
        for base in texts {
            for next in texts {
                let value = alike(base, next);
                assert!((0.0..=1.0).contains(&value), "{base:?} {next:?} {value}");
                if base == next {
                    assert_eq!(value, 1.0, "{base:?}");
                }
            }
        }
    }
}
