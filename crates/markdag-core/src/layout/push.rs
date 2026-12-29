// 並べ終えた物を、進む向きへ送ってやり直す計算。送るのは、線が戻らずに着けない行き先と、線が入り切らない列の間の先にある物。
// 送る先は「下限の位置」の表で持つ。親子や線の制約で位置が決まるたびに、下限まで進める。
// 足す長さではなく位置で持つので、行き先とその祖先を別の回に送っても行き過ぎない。制約の辺を足さないので、
// ふさぐ物が行き先の後ろに続いていても輪にならない。下限は進むだけなので、やり直しは行ったり来たりしない。
use std::borrow::Cow;
use std::cell::OnceCell;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::hash::Hash;

use indexmap::IndexMap;

use crate::layout::frames::{Frame, FrameBlocks};
use crate::layout::layout::{LayoutOptions, layout_predecessors};
use crate::layout::layout_tree::SubtreeSpans;
use crate::layout::member_sets::Holders;
use crate::layout::placement::Slot;
use crate::layout::project::VisibleGraph;
use crate::layout::range_tables::RangeTables;
use crate::layout::ranges::RangeTree;
use crate::layout::routing::reach::Unreached;
use crate::layout::routing::{Shortage, Wall};
use crate::types::LayoutError;

/// 描けるノードがこの数を超える図では、やり直しに時間がかかるので回数を減らす。列の間を広げる回は、線を全部引き直すので長い
const MEDIUM_DIAGRAM: usize = 500;
const LARGE_DIAGRAM: usize = 5_000;
/// 送る回数の上限に当たったときに、線を引いて比べる回の数
const ROUNDS_KEPT: usize = 6;
/// 線どうしの間を守れない所がこれより多い図は、列の間を広げても収まらないので、線を引き直して比べない。
/// 線が何百本もある図でだけ当たり、引き直す時間が回数の分だけ延びるのを防ぐ
const TIGHT_KEPT: usize = 500;
/// これより短い送りは、丸めの差とみなす
const LEAST_PUSH: f64 = 0.01;

/// 向きの範囲の中の 1 つの物 (範囲の添字と、その範囲で 1 つに数えるもの)
pub type RangeSlot = (usize, Slot);

/// 進む軸の下限の位置。K は送る物
#[derive(Debug, Clone, PartialEq)]
pub struct Floors<K: Eq + Hash>(HashMap<K, f64>);

impl<K: Eq + Hash> Default for Floors<K> {
    fn default() -> Self {
        Floors(HashMap::new())
    }
}

impl<K: Eq + Hash> Floors<K> {
    /// 制約から決まった位置 at を、下限まで進めた位置。下限がなければ at のまま
    pub(super) fn raised(&self, key: &K, at: f64) -> f64 {
        match self.0.get(key) {
            Some(&floor) if floor > at => floor,
            _ => at,
        }
    }

    // 同じ物に 2 つの下限があれば、遠いほう
    fn lift(&mut self, key: K, to: f64) {
        let floor = self.0.entry(key).or_insert(to);
        *floor = floor.max(to);
    }

    fn lift_all(&mut self, lifts: Vec<(K, f64)>) {
        for (key, to) in lifts {
            self.lift(key, to);
        }
    }
}

/// 上限に当たったときに、どの回を採るかの比べ方。小さいほうを採る
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Quality {
    /// よけるのをあきらめた線の数
    pub forced: usize,
    /// 線どうしの間を守れなかった所の数
    pub tight: usize,
    /// 線が決まった間隔で入り切らなかった列の間の数
    pub crowded: usize,
    /// 図の幅
    pub width: f64,
}

impl Quality {
    fn is_better_than(&self, other: &Quality) -> bool {
        (self.forced, self.tight, self.crowded)
            .cmp(&(other.forced, other.tight, other.crowded))
            .then(self.width.total_cmp(&other.width))
            .is_lt()
    }
}

/// やり直す回数の上限
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Limits {
    /// 着けない行き先を送る回数
    pub pushes: usize,
    /// そのうち、ふさぐ物が動き終わるのを待ってから送る回数。残りの回は待たずに送る
    pub patient: usize,
    /// 線の入り切らない列の間を広げる回数
    pub widenings: usize,
}

impl Limits {
    pub fn of(nodes: usize) -> Limits {
        let [pushes, patient, widenings] = if nodes > LARGE_DIAGRAM {
            [2, 0, 1]
        } else if nodes > MEDIUM_DIAGRAM {
            [16, 2, 1]
        } else {
            [16, 4, 6]
        };
        Limits {
            pushes,
            patient,
            widenings,
        }
    }
}

/// やり直しを終えた配置と、その線の道筋
#[derive(Debug)]
pub(super) struct Settled<P, R> {
    pub placed: P,
    pub routed: R,
    /// 送った回数と、広げた回数
    pub pushed: usize,
    pub widened: usize,
    pub hit_limit: bool,
}

/// 配置と道筋を作る手順。K は送る物、P は配置、R は道筋
pub(super) struct Steps<Place, Pushes, Route, Rate> {
    /// 下限の表から配置する
    pub place: Place,
    /// 配置から、着けない行き先を送る物と下限の一覧を作る。2 つ目の引数は、ふさぐ物が動き終わるのを待つか
    pub pushes: Pushes,
    /// 配置から道筋を作り、入り切らない列の間を広げるために送る物と下限の一覧も作る
    pub route: Route,
    pub rate: Rate,
}

/// 送る物がなくなるまで、下限を足して配置をやり直す。列の間を広げるのは、着けない行き先がなくなってから。
/// 上限まで送ってもなくならなければ、それまでの配置のうち、いちばんよいもの (同じなら先のもの) を採る
pub(super) fn settle<K: Eq + Hash + Clone, P, R>(
    limits: Limits,
    steps: Steps<
        impl Fn(&Floors<K>) -> Result<P, LayoutError>,
        impl Fn(&P, bool) -> Vec<(K, f64)>,
        impl Fn(&P) -> (R, Vec<(K, f64)>),
        impl Fn(&R) -> Quality,
    >,
) -> Result<Settled<P, R>, LayoutError> {
    let mut floors = Floors::default();
    // 行き先を送る前の表。配置そのものは大きいので持たず、送る回数の上限に当たったときだけ配置し直す
    let mut earlier: Vec<(Floors<K>, usize)> = Vec::new();
    let mut widened = 0;
    let mut best: Option<Settled<P, R>> = None;
    let better = |best: Option<Settled<P, R>>, round: Settled<P, R>| match best {
        Some(best) if !(steps.rate)(&round.routed).is_better_than(&(steps.rate)(&best.routed)) => {
            best
        }
        _ => round,
    };
    loop {
        let placed = (steps.place)(&floors)?;
        let lifted = (steps.pushes)(&placed, earlier.len() < limits.patient);
        let is_stuck = !lifted.is_empty() && earlier.len() >= limits.pushes;
        if !lifted.is_empty() && !is_stuck {
            earlier.push((floors.clone(), widened));
            floors.lift_all(lifted);
            continue;
        }
        let (routed, wider) = (steps.route)(&placed);
        let round = Settled {
            placed,
            routed,
            pushed: earlier.len(),
            widened,
            hit_limit: false,
        };
        let is_crammed = (steps.rate)(&round.routed).tight > TIGHT_KEPT;
        if wider.is_empty() && !is_stuck {
            // 広げたら、かえって守れない所が増えることがある
            return Ok(match best.take() {
                Some(best)
                    if (steps.rate)(&best.routed).is_better_than(&(steps.rate)(&round.routed)) =>
                {
                    best
                }
                _ => round,
            });
        }
        if is_stuck && !is_crammed {
            // どの回も線を全部引き直すので、はじめのほうの、幅の狭い回だけを見る
            for (pushed, (floors, widened)) in earlier.iter().enumerate().take(ROUNDS_KEPT) {
                let placed = (steps.place)(floors)?;
                let (routed, _) = (steps.route)(&placed);
                let round = Settled {
                    placed,
                    routed,
                    pushed,
                    widened: *widened,
                    hit_limit: false,
                };
                best = Some(better(best, round));
            }
        }
        let known = better(best.take(), round);
        if is_stuck || is_crammed || widened >= limits.widenings {
            return Ok(Settled {
                hit_limit: true,
                ..known
            });
        }
        best = Some(known);
        floors.lift_all(wider);
        widened += 1;
    }
}

/// 送る物を選ぶときに見る、配置の前から決まっているもの
pub(super) struct Movable<'a> {
    pub graph: &'a VisibleGraph,
    pub children_of: &'a IndexMap<u32, Vec<u32>>,
    pub frames: &'a [Frame],
    pub blocks: Option<&'a FrameBlocks>,
    pub options: &'a LayoutOptions,
}

impl<'a> Movable<'a> {
    fn members(&self, frame: usize) -> &'a [u32] {
        (self.frames.get(frame)).map_or(&[], |frame| frame.members.as_slice())
    }
}

// 箱を送ると、線の制約で一緒に右へ動くノードを引く表。枠の右の辺が動くと、枠を出た先のノードも動くので、
// 動くノードを含む箱からは、その箱を出た先へもたどる
struct Followers<'a> {
    movable: &'a Movable<'a>,
    boxes: Holders,
    // 初めて要るときに作る
    next: OnceCell<HashMap<u32, Vec<u32>>>,
    of_box: HashMap<usize, HashSet<u32>>,
}

impl<'a> Followers<'a> {
    fn new(movable: &'a Movable<'a>) -> Self {
        let boxes = (movable.blocks).map_or_else(Holders::default, |blocks| {
            Holders::of_blocks(movable.frames, blocks)
        });
        Followers {
            movable,
            boxes,
            next: OnceCell::new(),
            of_box: HashMap::new(),
        }
    }

    // 箱 (frames の添字) を送ると、線の始まりかふさぐ物も一緒に動くか。動けば、何回送っても着けない
    fn carries(&mut self, frame: usize, line: &Unreached) -> bool {
        let mut fixed = line.starts.iter().chain([&line.blocker]);
        if fixed.clone().any(|&id| self.boxes.holds(frame, id)) {
            return true;
        }
        if !self.of_box.contains_key(&frame) {
            let carried = self.carried_by(self.movable.members(frame));
            self.of_box.insert(frame, carried);
        }
        let carried = self.of_box.get(&frame);
        carried.is_some_and(|carried| fixed.any(|id| carried.contains(id)))
    }

    // nodes を送ると、その手前の列の間が広がるか。線の始点も一緒に動くなら広がらない
    fn widens(&self, short: &Shortage, nodes: &[u32]) -> bool {
        let carried = self.carried_by(nodes);
        !nodes.is_empty() && !short.starts.iter().any(|id| carried.contains(id))
    }

    // ノードと、同じ親で同じ場所に並ぶ兄弟。違う箱にいる兄弟は入れない
    fn column_of(&self, id: u32, place: impl Fn(u32) -> Option<f64>) -> Vec<u32> {
        let parent = self.movable.graph.layout_parent.get(&id);
        let siblings = parent.and_then(|parent| self.movable.children_of.get(parent));
        let own = place(id);
        let is_beside = |other: &u32| {
            let gap = place(*other)
                .zip(own)
                .map(|(other, own)| (other - own).abs());
            gap.is_some_and(|gap| gap <= LEAST_PUSH) && self.boxes.of(*other) == self.boxes.of(id)
        };
        let siblings = siblings.into_iter().flatten().copied();
        let mut column: Vec<u32> = siblings.filter(is_beside).collect();
        if !column.contains(&id) {
            column.push(id);
        }
        column
    }

    // nodes を送ると一緒に動くノード (nodes も入る)
    fn carried_by(&self, nodes: &[u32]) -> HashSet<u32> {
        let next = self.next.get_or_init(|| {
            let mut next: HashMap<u32, Vec<u32>> = HashMap::new();
            for (id, before) in layout_predecessors(self.movable.graph, self.movable.options) {
                for from in before {
                    next.entry(from).or_default().push(id);
                }
            }
            next
        });
        let after = |id: &u32| next.get(id).map_or(&[][..], Vec::as_slice);
        let mut pending = nodes.to_vec();
        let mut carried: HashSet<u32> = pending.iter().copied().collect();
        let mut opened: HashSet<usize> = HashSet::new();
        while let Some(id) = pending.pop() {
            let mut reached: Vec<u32> = after(&id).to_vec();
            for &around in self.boxes.of(id) {
                if opened.insert(around) {
                    let leaving = self.movable.members(around).iter().flat_map(after);
                    reached.extend(leaving.filter(|&&id| !self.boxes.holds(around, id)));
                }
            }
            reached.retain(|&id| carried.insert(id));
            pending.append(&mut reached);
        }
        carried
    }
}

// 送る物 1 つ。nodes は、一緒に動くノードの根。blocker は、いちばん長い送りのもとになった、手前をふさぐノード
struct Move<'a> {
    nodes: Cow<'a, [u32]>,
    short: f64,
    blocker: u32,
}

// 送る物ごとの、いちばん長い送り
struct Moves<'a, K>(IndexMap<K, Move<'a>>);

impl<'a, K: Eq + Hash> Moves<'a, K> {
    fn add(&mut self, key: K, nodes: Cow<'a, [u32]>, line: &Unreached) {
        let (short, blocker) = (line.short, line.blocker);
        let made = || Move {
            nodes,
            short,
            blocker,
        };
        let moved = self.0.entry(key).or_insert_with(made);
        if short > moved.short {
            (moved.short, moved.blocker) = (short, blocker);
        }
    }

    // ほかの送る物と一緒に動く物と、手前をふさぐノードがほかの送る物と一緒に動く物を除いたもの。どちらの送りも動く前の
    // 場所で測ってあるので、足すと行き過ぎる。要るかどうかは、並べ直してから調べる。少なくとも 1 つは残る。
    // waits が偽なら、ふさぐノードが動く物も残す (次々にふさがる図が、少ない回数で収まる)
    fn outermost(self, movable: &Movable, waits: bool) -> Vec<(K, Move<'a>)> {
        let mut moves: Vec<(K, Move)> = self.0.into_iter().collect();
        if moves.len() < 2 {
            return moves;
        }
        let Some(spans) = SubtreeSpans::new(movable.graph, movable.children_of) else {
            return moves;
        };
        moves.sort_by_cached_key(|(_, moved)| {
            let [start, end] = spans.around(&moved.nodes);
            (start, Reverse(end))
        });
        let mut reached = 0;
        moves.retain(|(_, moved)| {
            let [start, end] = spans.around(&moved.nodes);
            let is_apart = start >= reached;
            reached = reached.max(end);
            is_apart
        });
        if !waits {
            return moves;
        }
        let covered: Vec<[usize; 2]> = (moves.iter())
            .map(|(_, moved)| spans.around(&moved.nodes))
            .collect();
        let is_waiting = |(at, (_, moved)): (usize, &(K, Move))| {
            let mut others = covered.iter().enumerate().filter(|&(other, _)| other != at);
            others.any(|(_, &span)| spans.is_inside(moved.blocker, span))
        };
        let waiting: Vec<bool> = moves.iter().enumerate().map(is_waiting).collect();
        if waiting.contains(&false) {
            let mut waiting = waiting.into_iter();
            moves.retain(|_| !waiting.next().unwrap_or(false));
        }
        moves
    }
}

/// ノードごとに場所を決める配置での、送るノードと下限。送るのは行き先だけで、その子は制約で一緒に動く。
/// 枠の中の行き先でも枠は動かさず、枠が中身に合わせて広がる
pub(super) fn node_lifts(
    unreached: &[Unreached],
    planned: &IndexMap<u32, f64>,
    movable: &Movable,
    waits: bool,
) -> Vec<(u32, f64)> {
    let mut moves: Moves<u32> = Moves(IndexMap::new());
    for line in unreached.iter().filter(|line| line.short > LEAST_PUSH) {
        moves.add(line.target, Cow::Owned(vec![line.target]), line);
    }
    let moves = moves.outermost(movable, waits).into_iter();
    let placed = moves.filter_map(|(id, moved)| Some((id, planned.get(&id)? + moved.short)));
    placed.collect()
}

/// 向きの範囲ごとに場所を決める配置での、送る物と下限。行き先のいる範囲から、始点かふさぐ物も含む初めての範囲までのうち、
/// 並べる向きが線と同じいちばん内側の範囲で、行き先の側の物を送る。箱を送ると始点かふさぐ物も動く範囲と、
/// 行き先だけが先頭にある範囲は飛ばして、1 つ外の範囲で送る。depths は範囲ごとの、物の深さの方向の位置。
/// その範囲の並べる向きが線の向きと違えば送らない (間にいるのは同じ枠に並ぶ兄弟で、その間隔は決まっている)
pub(super) fn slot_lifts(
    unreached: &[Unreached],
    ranges: &RangeTree,
    depths: &[Vec<(Slot, f64)>],
    movable: &Movable,
    waits: bool,
) -> Vec<(RangeSlot, f64)> {
    if unreached.is_empty() {
        return Vec::new();
    }
    let tables = RangeTables::new(ranges);
    let blocks = movable.blocks.map_or(&[][..], |blocks| &blocks.blocks);
    let block_of: HashMap<usize, usize> = (blocks.iter().enumerate())
        .map(|(at, block)| (block.frame, at))
        .collect();
    let mut followers = Followers::new(movable);
    let mut moves = Moves(IndexMap::new());
    for line in unreached.iter().filter(|line| line.short > LEAST_PUSH) {
        let own = ranges.innermost_of(line.target);
        let shared: Vec<usize> = line
            .starts
            .iter()
            .chain([&line.blocker])
            .map(|&id| tables.common(own, ranges.innermost_of(id)))
            .collect();
        // 送る候補の [いる範囲, 物] を、内側から順に並べる
        let mut candidates = vec![(own, None)];
        let mut range = own;
        while !shared.contains(&range) {
            let Some(parent) = ranges.ranges[range].parent else {
                break;
            };
            candidates.push((parent, ranges.ranges[range].frame));
            range = parent;
        }
        if ranges.ranges[range].direction != line.direction {
            continue;
        }
        let mut usable = candidates.into_iter().filter(|&(range, frame)| {
            let is_along = ranges.ranges[range].direction == line.direction;
            is_along && !frame.is_some_and(|frame| followers.carries(frame, line))
        });
        let chosen = match usable.next() {
            // 範囲の先頭に 1 つだけあるものを送っても、範囲の始まりが付いてくるので、外から見た場所が変わらない
            Some(inner @ (range, None)) if is_foremost(depths, range, line.target) => {
                usable.next().or(Some(inner))
            }
            chosen => chosen,
        };
        match chosen {
            Some((range, None)) => {
                let nodes = Cow::Owned(vec![line.target]);
                moves.add((range, Slot::Node(line.target)), nodes, line);
            }
            Some((range, Some(frame))) => {
                if let Some(&block) = block_of.get(&frame) {
                    let nodes = Cow::Borrowed(movable.members(frame));
                    moves.add((range, Slot::Block(block)), nodes, line);
                }
            }
            None => {}
        }
    }
    // 範囲ごとの、物の位置を引く表。初めて要るときに作る
    let mut placed: HashMap<usize, HashMap<Slot, f64>> = HashMap::new();
    let mut lifts = Vec::new();
    for ((range, slot), Move { short, .. }) in moves.outermost(movable, waits) {
        let placed = placed.entry(range).or_insert_with(|| {
            let placed = depths.get(range).map_or(&[][..], Vec::as_slice);
            placed.iter().copied().collect()
        });
        if let Some(depth) = placed.get(&slot) {
            lifts.push(((range, slot), depth + short));
        }
    }
    lifts
}

/// ノードごとに場所を決める配置で、線の入り切らない列の間を広げるために送るノードと下限
pub(super) fn node_widenings(
    shortages: &[Shortage],
    planned: &IndexMap<u32, f64>,
    movable: &Movable,
) -> Vec<(u32, f64)> {
    let followers = Followers::new(movable);
    let mut lifts = Vec::new();
    let moved = shortages.iter().filter_map(|short| {
        let mut walls = short.walls().filter(|(_, missing)| *missing > LEAST_PUSH);
        walls.find_map(|(wall, missing)| {
            let nodes = match wall {
                Wall::Node(id) => followers.column_of(id, |id| planned.get(&id).copied()),
                Wall::Frame(frame) => movable.members(frame).to_vec(),
            };
            followers.widens(short, &nodes).then_some((nodes, missing))
        })
    });
    for (nodes, missing) in moved {
        let placed = nodes.iter().filter_map(|id| Some((*id, *planned.get(id)?)));
        lifts.extend(placed.map(|(id, at)| (id, at + missing)));
    }
    lifts
}

/// 向きの範囲ごとに場所を決める配置で、線の入り切らない列の間を広げるために送る物と下限
pub(super) fn slot_widenings(
    shortages: &[Shortage],
    ranges: &RangeTree,
    depths: &[Vec<(Slot, f64)>],
    movable: &Movable,
) -> Vec<(RangeSlot, f64)> {
    let followers = Followers::new(movable);
    let mut lifts = Vec::new();
    let moved = shortages.iter().filter_map(|short| {
        let mut walls = short.walls().filter(|(_, missing)| *missing > LEAST_PUSH);
        walls.find_map(|(wall, missing)| {
            let (range, nodes, slots) = slots_behind(wall, short, ranges, depths, &followers)?;
            let is_along =
                (ranges.ranges.get(range)).is_some_and(|range| range.direction == short.direction);
            let is_widened = is_along && followers.widens(short, &nodes);
            is_widened.then_some((range, slots, missing))
        })
    });
    for (range, slots, missing) in moved {
        let placed = slots
            .into_iter()
            .filter_map(|slot| Some((slot, depth_in(depths, range, slot)?)));
        lifts.extend(placed.map(|(slot, at)| ((range, slot), at + missing)));
    }
    lifts
}

// ノードが、範囲のいちばん手前に 1 つだけあるか
fn is_foremost(depths: &[Vec<(Slot, f64)>], range: usize, id: u32) -> bool {
    let slot = Slot::Node(id);
    depth_in(depths, range, slot).is_some_and(|own| {
        let mut others = depths[range].iter().filter(|(other, _)| *other != slot);
        others.all(|(_, at)| *at > own + LEAST_PUSH)
    })
}

fn depth_in(depths: &[Vec<(Slot, f64)>], range: usize, slot: Slot) -> Option<f64> {
    let mut placed = depths.get(range).into_iter().flatten();
    placed.find(|(known, _)| *known == slot).map(|&(_, at)| at)
}

// 壁を送るときの、送る物のいる範囲、一緒に動くノードの根、送る物
fn slots_behind(
    wall: Wall,
    short: &Shortage,
    ranges: &RangeTree,
    depths: &[Vec<(Slot, f64)>],
    followers: &Followers,
) -> Option<(usize, Vec<u32>, Vec<Slot>)> {
    let movable = followers.movable;
    // 向きの違う枠の中のノードは、線の進む向きへは動かせないので、枠ごと送る
    let wall = match wall {
        Wall::Node(id) => ranges
            .frame_to_move(id, short.direction)
            .map_or(wall, Wall::Frame),
        wall => wall,
    };
    match wall {
        Wall::Node(id) => {
            let range = ranges.innermost_of(id);
            let place = |id| {
                let is_beside = ranges.innermost_of(id) == range;
                is_beside
                    .then(|| depth_in(depths, range, Slot::Node(id)))
                    .flatten()
            };
            let nodes = followers.column_of(id, place);
            let slots = nodes.iter().map(|&id| Slot::Node(id)).collect();
            Some((range, nodes, slots))
        }
        Wall::Frame(frame) => {
            let blocks = movable.blocks.map_or(&[][..], |blocks| &blocks.blocks);
            let own = ranges.range_of_frame(frame)?;
            let block = blocks.iter().position(|block| block.frame == frame);
            Some((
                ranges.ranges.get(own)?.parent?,
                movable.members(frame).to_vec(),
                block.into_iter().map(Slot::Block).collect(),
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quality(forced: usize, tight: usize, width: f64) -> Quality {
        Quality {
            forced,
            tight,
            crowded: 0,
            width,
        }
    }

    // 配置の代わりに、下限で進めた位置そのものを使う
    fn position(floors: &Floors<u32>) -> Result<f64, LayoutError> {
        Ok(floors.raised(&1, 0.0))
    }

    // 配置は位置そのもの。pushes と route は、位置から次の下限を作る
    fn settled(
        limits: [usize; 2],
        pushes: impl Fn(f64) -> Option<f64>,
        route: impl Fn(f64) -> Option<f64>,
        rate: impl Fn(f64) -> Quality,
    ) -> (f64, [usize; 2], bool) {
        let [pushes_most, widenings] = limits;
        let lifts = |to: Option<f64>| to.map(|to| (1, to)).into_iter().collect::<Vec<_>>();
        let settled = settle(
            Limits {
                pushes: pushes_most,
                patient: 1,
                widenings,
            },
            Steps {
                place: position,
                pushes: |&at: &f64, _| lifts(pushes(at)),
                route: |&at: &f64| (at, lifts(route(at))),
                rate: |&at: &f64| rate(at),
            },
        )
        .unwrap();
        assert_eq!(settled.placed, settled.routed);
        let rounds = [settled.pushed, settled.widened];
        (settled.placed, rounds, settled.hit_limit)
    }

    #[test]
    fn push_settles_when_nothing_is_left_to_move() {
        let ahead = |until: f64| move |at: f64| (at < until).then_some(at + 10.0);
        let plain = |_| quality(0, 0, 0.0);
        let found = settled([6, 6], ahead(30.0), |_| None, plain);
        assert_eq!(found, (30.0, [3, 0], false));
        // 広げたあとに着けなくなった行き先は、もう 1 度送る
        let pushes = |at: f64| (at == 30.0 || at == 0.0).then_some(at + 5.0);
        let widens = |at: f64| (at < 40.0).then_some(if at == 5.0 { 30.0 } else { 40.0 });
        let found = settled([6, 6], pushes, widens, plain);
        assert_eq!(found, (40.0, [2, 2], false));
    }

    #[test]
    fn push_waits_for_the_blockers_only_in_the_first_rounds() {
        let waits = std::cell::RefCell::new(Vec::new());
        let limits = Limits {
            pushes: 5,
            patient: 2,
            widenings: 1,
        };
        let steps = Steps {
            place: position,
            pushes: |&at: &f64, is_waiting| {
                waits.borrow_mut().push(is_waiting);
                (at < 40.0).then_some((1, at + 10.0)).into_iter().collect()
            },
            route: |&at: &f64| (at, Vec::new()),
            rate: |_: &f64| quality(0, 0, 0.0),
        };
        assert!(!settle(limits, steps).unwrap().hit_limit);
        assert_eq!(waits.into_inner(), [true, true, false, false, false]);
    }

    // どこまで送っても終わらない配置は、上限で止めて、作った回からいちばんよいものを採る
    #[test]
    fn push_stops_at_the_limit_and_keeps_the_best_round() {
        let ahead = |at: f64| Some(at + 10.0);
        let none = |_: f64| None;
        let pushed = |forced: fn(f64) -> usize| {
            let rate = |at| quality(forced(at), 0, at);
            settled([2, 2], ahead, none, rate)
        };
        // どの回も同じだけあきらめたなら、狭い図
        assert_eq!(pushed(|_| 1), (0.0, [0, 0], true));
        // あきらめた線の少ない回
        assert_eq!(pushed(|at| usize::from(at != 10.0)), (10.0, [1, 0], true));
        assert_eq!(pushed(|at| usize::from(at != 20.0)), (20.0, [2, 0], true));
        let widened = |tight: fn(f64) -> usize| {
            let rate = |at| quality(0, tight(at), at);
            settled([2, 2], none, ahead, rate)
        };
        assert_eq!(widened(|_| 1), (0.0, [0, 0], true));
        assert_eq!(widened(|at| usize::from(at != 10.0)), (10.0, [0, 1], true));
        assert_eq!(widened(|at| usize::from(at != 20.0)), (20.0, [0, 2], true));
    }

    // 広げる物がなくなって終わるときも、広げる前のほうがよければ、そちらを採る
    #[test]
    fn push_goes_back_when_widening_made_it_worse() {
        let widens = |at: f64| (at < 20.0).then_some(at + 10.0);
        let widened = |tight: fn(f64) -> usize| {
            let rate = |at| quality(0, tight(at), at);
            settled([2, 6], |_| None, widens, rate)
        };
        assert_eq!(widened(|at| usize::from(at > 0.0)), (0.0, [0, 0], false));
        assert_eq!(widened(|at| usize::from(at != 10.0)), (10.0, [0, 1], false));
        assert_eq!(widened(|at| usize::from(at < 20.0)), (20.0, [0, 2], false));
    }

    #[test]
    fn push_floors_keep_the_farther_position() {
        let mut floors = Floors::default();
        assert!(floors.raised(&1, -0.0).is_sign_negative());
        floors.lift(1, 20.0);
        floors.lift(1, 10.0);
        assert_eq!(floors.raised(&1, 5.0), 20.0);
        assert_eq!(floors.raised(&1, 25.0), 25.0);
        assert_eq!(floors.raised(&2, 5.0), 5.0);
        assert!(floors.raised(&1, f64::NAN).is_nan());
    }

    #[test]
    fn push_large_diagrams_are_laid_out_fewer_times() {
        let rounds = |nodes| {
            let limits = Limits::of(nodes);
            [limits.pushes, limits.patient, limits.widenings]
        };
        assert_eq!([500, 5_000].map(rounds), [[16, 4, 6], [16, 2, 1]]);
        assert_eq!(rounds(5_001), [2, 0, 1]);
    }
}
