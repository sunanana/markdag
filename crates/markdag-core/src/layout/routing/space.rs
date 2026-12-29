// 線が通れる所の索引。もう決まった線の索引 (taken) も一緒に持つ。
// 障害物はノードと開閉の丸で、まわりに空ける幅だけ広げた矩形で持つ。細い線がどこで当たるかは、その線の通る区画に並ぶ物だけを
// 近い順に見る。幅の広い問い合わせは、矩形の束を近い順に開く。どちらも全部は見ない。
// 端のノードは、線の付いている辺だけを広げずに見る (線がその辺から出入りするため)。
use std::cell::OnceCell;

mod bands;
mod beside;
mod lanes;

pub(super) use self::bands::Bands;
pub(super) use self::beside::{Beside, Lane};
use self::lanes::Lanes;
use super::numbers::{FOLD_REACH, NODE_ABOVE, NODE_BELOW, NODE_SIDE, TOLERANCE};
use super::overlaps::Shunned;
use super::ports::Ports;
use super::quick_map::QuickSet;
use super::taken::Taken;
use super::weigh::Heading;
use super::zones::Zones;
use crate::layout::ranges::bottom;
use crate::layout::rect_index::{Extent, LARGEST_EXACT, RectIndex, Spot};
use crate::types::{Direction, Rect};

/// 座標の軸
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Axis {
    X,
    Y,
}

impl Axis {
    /// 進む向きに沿う軸
    pub fn of(direction: Direction) -> Axis {
        match direction {
            Direction::Lr => Axis::X,
            Direction::Tb => Axis::Y,
        }
    }

    /// この軸に沿って進む線の向き
    pub fn direction(self) -> Direction {
        match self {
            Axis::X => Direction::Lr,
            Axis::Y => Direction::Tb,
        }
    }

    pub fn other(self) -> Axis {
        match self {
            Axis::X => Axis::Y,
            Axis::Y => Axis::X,
        }
    }

    pub fn get(self, point: [f64; 2]) -> f64 {
        point[self as usize]
    }

    /// この軸の座標が along、もう一方の軸の座標が cross の点
    pub fn point(self, along: f64, cross: f64) -> [f64; 2] {
        match self {
            Axis::X => [along, cross],
            Axis::Y => [cross, along],
        }
    }

    pub fn range(self, extent: &Extent) -> [f64; 2] {
        match self {
            Axis::X => extent.across,
            Axis::Y => extent.down,
        }
    }
}

/// 横か縦の線分 1 本。axis に沿い、もう一方の軸の座標は at
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Run {
    pub axis: Axis,
    pub at: f64,
    /// axis の座標の範囲 (小さいほうが先)
    pub span: [f64; 2],
}

impl Run {
    /// 隣り合う 2 点を結ぶ線分。同じ点なら長さ 0 の横の線分
    pub fn between(from: [f64; 2], to: [f64; 2]) -> Run {
        let axis = if from[1] == to[1] { Axis::X } else { Axis::Y };
        let (a, b) = (axis.get(from), axis.get(to));
        Run {
            axis,
            at: axis.other().get(from),
            span: [a.min(b), a.max(b)],
        }
    }

    pub fn length(&self) -> f64 {
        self.span[1] - self.span[0]
    }
}

/// 同じ所かを見る鍵。-0 と 0 は同じ
pub(super) fn place_key(at: f64) -> u64 {
    (at + 0.0).to_bits()
}

/// 点の列の線分
pub(super) fn runs_of(points: &[[f64; 2]]) -> impl Iterator<Item = Run> + '_ {
    points.windows(2).map(|pair| Run::between(pair[0], pair[1]))
}

/// 線の両端のノード。線の付いている辺だけは、まわりの空きなしで見る
#[derive(Debug, Clone, Copy)]
pub(super) struct Ends {
    pub source: u32,
    pub target: u32,
    /// 行き先の端の点
    pub at: [f64; 2],
    /// 始点を出るときと、行き先へ入るときに進む向き。ノードから離れた所を端にする道では None で、どの辺も線が付かない
    pub leaves: Option<Heading>,
    pub enters: Option<Heading>,
}

impl Ends {
    // ノード id がこの線の端なら、線の付いている辺の向き (ノードの中から見た外向き)。両端なら、出る辺が先
    fn open_sides(&self, id: u32) -> [Option<Heading>; 2] {
        let from_inside = |Heading { axis, sign }| Heading { axis, sign: -sign };
        [
            self.leaves.filter(|_| self.source == id),
            self.enters.filter(|_| self.target == id).map(from_inside),
        ]
    }
}

/// ある向きを見たときに、最初に当たる所
#[derive(Debug, Clone, Copy)]
pub(super) struct Sight {
    pub at: f64,
    /// 当たった物。何にも当たらなければ None
    extent: Option<Extent>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Node,
    Fold,
    /// 枠のラベル。owner は枠の並びの番号
    Label,
}

/// 通れる道がないときに、よける物をゆるめる段
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Slack {
    Kept,
    /// 枠のラベルの上を通ってよい
    OverLabels,
    /// 端のほかのノードのまわりにも、空きを取らない
    NoRoom,
}

struct Obstacle {
    owner: u32,
    kind: Kind,
    // 広げる前と後
    bare: Extent,
    spaced: Extent,
}

impl Obstacle {
    // この線にとって通れない範囲。None なら、この線は気にしなくてよい
    fn blocked(&self, ends: &Ends, slack: Slack, labeled: &[QuickSet<u32>]) -> Option<Extent> {
        match self.kind {
            Kind::Node if slack == Slack::NoRoom => Some(self.bare),
            Kind::Node if self.owner == ends.source || self.owner == ends.target => {
                Some(self.open_at(ends))
            }
            Kind::Node => Some(self.spaced),
            // 小さいノードでは、線の着く点が、そのノードの丸の中に入る
            Kind::Fold
                if (self.owner == ends.source && ends.leaves.is_some())
                    || (self.owner == ends.target && holds(&self.bare, ends.at)) =>
            {
                None
            }
            Kind::Fold => Some(self.bare),
            // 枠へ入る線があれば、ラベルのほうがよける
            Kind::Label => {
                let members = labeled.get(self.owner as usize)?;
                let enters = members.contains(&ends.target) && !members.contains(&ends.source);
                (slack == Slack::Kept && !enters).then_some(self.bare)
            }
        }
    }

    // 線の付いている辺のほかだけ、まわりの空きを取った範囲
    fn open_at(&self, ends: &Ends) -> Extent {
        let Extent {
            mut across,
            mut down,
        } = self.spaced;
        for Heading { axis, sign } in ends.open_sides(self.owner).into_iter().flatten() {
            let side = usize::from(sign > 0.0);
            match axis {
                Axis::X => across[side] = self.bare.across[side],
                Axis::Y => down[side] = self.bare.down[side],
            }
        }
        Extent { across, down }
    }
}

fn holds(extent: &Extent, point: [f64; 2]) -> bool {
    [Axis::X, Axis::Y].iter().all(|axis| {
        let [low, high] = axis.range(extent);
        low <= axis.get(point) && axis.get(point) <= high
    })
}

// 2 つの範囲が、触れるだけでなく重なるか。a は幅が 0 でもよい
fn overlaps(a: [f64; 2], b: [f64; 2]) -> bool {
    a[1] > b[0] + TOLERANCE && a[0] < b[1] - TOLERANCE
}

// 障害物を分ける区画の幅。線が当たる物を引くものと、幅のある範囲で引くもの
const CELLS: [f64; 2] = [64.0, 512.0];
// 問い合わせの幅がこれを超えたら、広いほうの区画で引く
const WIDE: f64 = 128.0;
// これより多くの区画をまたぐ幅の問い合わせは、矩形の束で調べる
const MOST_LOOKED: i64 = 33;

// 軸に沿ってある向きへ進むときに当たる物を、もう一方の軸の区画ごとに、当たる順に並べたもの。CELLS の幅ごと
type Queue = [Bands<Waiting>; 2];

// 座標は、進む向きに大きくなる値。範囲は、広げたあとの矩形のもの
#[derive(Clone, Copy)]
struct Waiting {
    index: u32,
    // 手前の端と終わりの端
    near: f64,
    far: f64,
    // ここまでに並ぶ物の、いちばん遠い終わりの端
    reach: f64,
    // もう一方の軸の範囲
    across: [f64; 2],
}

fn queue_of(obstacles: &[Obstacle], axis: Axis, sign: f64) -> Queue {
    let ends = |obstacle: &Obstacle| along(axis.range(&obstacle.spaced), sign);
    let mut order: Vec<usize> = (0..obstacles.len()).collect();
    order.sort_by(|&a, &b| ends(&obstacles[a])[0].total_cmp(&ends(&obstacles[b])[0]));
    let mut queue: Queue = CELLS.map(|cell| Bands::new(cell, obstacles.len()));
    for index in order {
        let [near, far] = ends(&obstacles[index]);
        let across = axis.other().range(&obstacles[index].spaced);
        for bands in &mut queue {
            bands.put(across, |waiting| {
                let reach = waiting.last().map_or(far, |last| last.reach.max(far));
                waiting.push(Waiting {
                    index: index as u32,
                    near,
                    far,
                    reach,
                    across,
                });
            });
        }
    }
    queue
}

// 範囲を、sign の向きに大きくなる値で見る
fn along([low, high]: [f64; 2], sign: f64) -> [f64; 2] {
    if sign > 0.0 {
        [low, high]
    } else {
        [-high, -low]
    }
}

pub(super) struct Space {
    obstacles: Vec<Obstacle>,
    // 幅の広い問い合わせがあったときに作る
    index: OnceCell<RectIndex>,
    // 軸と向き (大きいほう、小さいほう) ごと。使う向きだけを作る
    queues: [[OnceCell<Queue>; 2]; 2],
    lanes: [[Lanes; 2]; 2],
    pub taken: Taken,
    pub zones: Zones,
    // ラベルのある枠のメンバー。ラベルの障害物の owner が添字
    labeled: Vec<QuickSet<u32>>,
    pub slack: Slack,
    /// いま引いている線が、なるべく通らない所
    pub shunned: Vec<Shunned>,
}

impl Space {
    /// どの障害物よりも外まで見るときの、見る限り (小さいほう、大きいほう)
    pub const EVERYWHERE: [f64; 2] = [-LARGEST_EXACT, LARGEST_EXACT];

    pub fn new(ports: &Ports) -> Space {
        let scene = ports.scene;
        let mut obstacles = Vec::new();
        for (&id, placed) in scene.nodes {
            let rect = &placed.rect;
            if scene.hidden_root == Some(id) || !takes_room(rect) {
                continue;
            }
            obstacles.push(Obstacle {
                owner: id,
                kind: Kind::Node,
                bare: Extent::of(rect),
                spaced: Extent::between(
                    [rect.x - NODE_SIDE, rect.x + rect.width + NODE_SIDE],
                    [rect.y - NODE_ABOVE, rect.y + rect.height + NODE_BELOW],
                ),
            });
            if let Some([x, y]) = ports.fold_of(id) {
                // 下線の端の丸の下は、ノードの下と同じだけ空ける。丸の線の太さまで見ると、行の間で枠の辺から離した線が、
                // 丸の下だけ通れなくなる
                let below = if y == bottom(rect) {
                    NODE_BELOW
                } else {
                    FOLD_REACH
                };
                let circle = Extent::between(
                    [x - FOLD_REACH, x + FOLD_REACH],
                    [y - FOLD_REACH, y + below],
                );
                obstacles.push(Obstacle {
                    owner: id,
                    kind: Kind::Fold,
                    bare: circle,
                    spaced: circle,
                });
            }
        }
        let mut labeled = Vec::new();
        for (extent, members) in ports.nests.labels() {
            obstacles.push(Obstacle {
                owner: labeled.len() as u32,
                kind: Kind::Label,
                bare: extent,
                spaced: extent,
            });
            labeled.push(members.clone());
        }
        let labels = ports.nests.labels().map(|(extent, _)| extent);
        let zones = Zones::new(&ports.nests, labels);
        let count = obstacles.len();
        Space {
            obstacles,
            index: OnceCell::new(),
            queues: Default::default(),
            lanes: Default::default(),
            taken: Taken::new(count),
            zones,
            labeled,
            slack: Slack::Kept,
            shunned: Vec::new(),
        }
    }

    pub fn has_labels(&self) -> bool {
        !self.labeled.is_empty()
    }

    fn index(&self) -> &RectIndex {
        let spaced = self.obstacles.iter().map(|obstacle| obstacle.spaced);
        self.index.get_or_init(|| RectIndex::new(spaced))
    }

    /// 線分が、どの障害物にもかからないか
    pub fn clear(&self, run: &Run, ends: &Ends) -> bool {
        self.sweep(run.axis, [run.at, run.at], run.span, ends).at >= run.span[1]
    }

    /// 点の列の線分が、どれも障害物にかからないか
    pub fn all_clear(&self, points: &[[f64; 2]], ends: &Ends) -> bool {
        runs_of(points).all(|run| self.clear(&run, ends))
    }

    /// 点 from から axis に沿って limit まで進むときに、最初に当たる物の手前の座標。当たらなければ limit
    pub fn first_hit(&self, axis: Axis, from: [f64; 2], limit: f64, ends: &Ends) -> f64 {
        self.sight(axis, from, limit, ends).at
    }

    /// 点 from から axis に沿って limit までを見たときに、最初に当たる物
    pub fn sight(&self, axis: Axis, from: [f64; 2], limit: f64, ends: &Ends) -> Sight {
        let cross = axis.other().get(from);
        self.sweep(axis, [cross, cross], [axis.get(from), limit], ends)
    }

    /// 線分が、向きと長さを変えずに、もう一方の軸で within の中を動ける幅
    pub fn free_span(&self, run: &Run, within: [f64; 2], ends: &Ends) -> [f64; 2] {
        let axis = run.axis.other();
        within.map(|limit| self.sweep(axis, run.span, [run.at, limit], ends).at)
    }

    /// 線分にかかる障害物のどれか 1 つの、もう一方の軸の範囲。かからなければ None。
    /// 線分をどちらかの端まで動かせば、その障害物からは出る
    pub fn blocker(&self, run: &Run, ends: &Ends) -> Option<[f64; 2]> {
        let axis = run.axis.other();
        let meets = |extent: &Extent| {
            overlaps([run.at, run.at], axis.range(extent))
                && overlaps(run.span, run.axis.range(extent))
        };
        let top = self.index().top().filter(|(_, extent)| meets(extent));
        let mut pending: Vec<Spot> = top.map(|(spot, _)| spot).into_iter().collect();
        while let Some(spot) = pending.pop() {
            match spot {
                Spot::Item(index) => {
                    let blocked = self.obstacles[index].blocked(ends, self.slack, &self.labeled);
                    if let Some(extent) = blocked.filter(|extent| meets(extent)) {
                        return Some(axis.range(&extent));
                    }
                }
                Spot::Bundle(level, place) => {
                    let inside = self.index().inside(level, place);
                    pending.extend(
                        inside
                            .filter(|(_, extent)| meets(extent))
                            .map(|(spot, _)| spot),
                    );
                }
            }
        }
        None
    }

    /// axis に直角な、幅が cross の線を、from から to まで axis に沿って動かしたときに、最初に当たる所。当たらなければ to。
    /// 始めから障害物の中にあれば from
    pub fn sweep(&self, axis: Axis, cross: [f64; 2], [from, to]: [f64; 2], ends: &Ends) -> Sight {
        // 小さいほうへ動かすときは、符号を反対にして同じ向きで考える
        let sign = if to >= from { 1.0 } else { -1.0 };
        let (start, goal) = (from * sign, to * sign);
        let hit_at = |extent: &Extent| -> Option<f64> {
            let [near, far] = along(axis.range(extent), sign);
            (overlaps(cross, axis.other().range(extent)) && overlaps([start, goal], [near, far]))
                .then(|| near.max(start))
        };
        let mut nearest = goal;
        let mut hit = None;
        let queue = self.queues[axis as usize][usize::from(sign < 0.0)]
            .get_or_init(|| queue_of(&self.obstacles, axis, sign));
        let bands = &queue[usize::from(cross[1] - cross[0] > WIDE)];
        if let Some(near) = bands.near(cross, MOST_LOOKED) {
            let mut look = |waiting: &[Waiting]| {
                let [Some(front), Some(back)] = [waiting.first(), waiting.last()] else {
                    return;
                };
                if back.reach <= start || front.near >= nearest {
                    return;
                }
                let first = waiting.partition_point(|next| next.reach <= start);
                for next in &waiting[first..] {
                    if next.near >= nearest {
                        break;
                    }
                    if !overlaps(cross, next.across) || next.far <= start {
                        continue;
                    }
                    let blocked = self.obstacles[next.index as usize].blocked(
                        ends,
                        self.slack,
                        &self.labeled,
                    );
                    if let Some(extent) = blocked
                        && let Some(at) = hit_at(&extent).filter(|&at| at < nearest)
                    {
                        nearest = at;
                        hit = Some(extent);
                    }
                }
            };
            let lanes = &self.lanes[axis as usize][usize::from(sign < 0.0)];
            if cross[0] != cross[1] || !lanes.look(cross[0], bands, &mut look) {
                near.for_each(look);
            }
            return Sight {
                at: nearest * sign,
                extent: hit,
            };
        }
        let mut pending: Vec<(f64, Spot)> = Vec::new();
        if let Some((spot, extent)) = self.index().top()
            && let Some(at) = hit_at(extent)
        {
            pending.push((at, spot));
        }
        while let Some((at, spot)) = pending.pop() {
            if at >= nearest {
                continue;
            }
            match spot {
                Spot::Item(index) => {
                    let blocked = self.obstacles[index].blocked(ends, self.slack, &self.labeled);
                    let Some(extent) = blocked else {
                        continue;
                    };
                    if let Some(at) = hit_at(&extent).filter(|&at| at < nearest) {
                        nearest = at;
                        hit = Some(extent);
                    }
                }
                Spot::Bundle(level, place) => {
                    let first = pending.len();
                    pending.extend(
                        self.index()
                            .inside(level, place)
                            .filter_map(|(spot, extent)| Some((hit_at(extent)?, spot))),
                    );
                    // 近いものから開くと、遠い束を開かずに済む
                    pending[first..].sort_by(|a, b| b.0.total_cmp(&a.0));
                }
            }
        }
        Sight {
            at: nearest * sign,
            extent: hit,
        }
    }
}

// 障害物にする矩形か。大きさのないものと、足し引きの丸めが許容より大きくなる桁のものは入れない
fn takes_room(rect: &Rect) -> bool {
    rect.width > 0.0
        && rect.height > 0.0
        && [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height]
            .iter()
            .all(|edge| edge.abs() < LARGEST_EXACT)
}
