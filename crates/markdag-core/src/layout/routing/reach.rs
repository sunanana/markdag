// 線が、進む向きと逆へ戻らずに行き先の手前へ着けるか。着けなければ、どのノードの先まで行けば着けるか。
// どこで曲がるかは決めない。出口の先から進む向きへ進みながら、線が居られる空きの集まりだけを持つ。横切る向きにはどちらへも動ける。
// 空きは、進む向きと直角の軸をノードの辺で区切った区間の並びで表し、ノードが始まる所で区間をふさぎ、終わる所で空ける。
// この調べは図の全部のノードにかかるので、1 回曲がるだけで着く線 (ほとんどの線) は、先に矩形の索引で見分けて飛ばす。
// よけるのはノードだけ。枠の辺は越えてよく、枠のラベルと開閉の丸は、線が少しずれればよけられる。
use std::cell::OnceCell;

use super::numbers::{
    ARROW_ABOVE, ARROW_RUNS, EXIT_RUN, NODE_ABOVE, NODE_BELOW, NODE_SIDE, TOLERANCE,
};
use super::ports::{Ports, is_drawn, turns_back};
use super::quick_map::QuickSet;
use super::scene::Scene;
use super::sides::{End, Flow, entry_side, sides_of};
use super::space::Axis;
use crate::layout::aggregate::JoinAggregate;
use crate::layout::layout_tree::SubtreeSpans;
use crate::layout::project::VisibleEdgeKind;
use crate::layout::range_tables::RangeTables;
use crate::layout::ranges::{bottom, outer_direction, right, spacing_depth};
use crate::layout::rect_index::{Extent, LARGEST_EXACT, RectIndex, Spot};
use crate::types::{Direction, Rect};

// 行き先の矩形のこれだけ手前で、行き先の高さに着いていること。三角の手前のまっすぐと、三角の先の空き
const ARRIVAL_RUN: f64 = ARROW_RUNS[1] + ARROW_ABOVE;
// 寄せる線が、枠の角から離れて辺を越える長さ
const FRAME_CORNER: f64 = 14.0;

/// 行き先の手前へ着けない線
#[derive(Debug, Clone, PartialEq)]
pub(in crate::layout) struct Unreached {
    /// 線の始まる側のノード。集約点から始まる線なら、元の項目の全部
    pub starts: Vec<u32>,
    pub target: u32,
    /// この線の向き。行き先はこの向きへ動かす
    pub direction: Direction,
    /// ここを過ぎれば、行き先の高さへ着けるノード
    pub blocker: u32,
    /// 行き先の手前の端が、blocker の終わりの端から親と子の間隔だけ離れるまでの長さ
    pub short: f64,
}

/// 着けない線の一覧。線の並びの順で、そのあとに集約点から行き先への線。逆へ戻る線は入れない。
/// points は集約の組ごとの集約点
pub(in crate::layout) fn unreached_lines(scene: &Scene, points: &[[f64; 2]]) -> Vec<Unreached> {
    let edges = &scene.graph.edges;
    if edges.iter().all(|edge| edge.kind == VisibleEdgeKind::Tree) {
        return Vec::new();
    }
    let ports = Ports::new(scene);
    let walks = walks_of(&ports, points);
    if walks.is_empty() {
        return Vec::new();
    }
    let spans = SubtreeSpans::new(scene.graph, scene.children_of);
    let obstacles = Obstacles::new(scene, spans.as_ref());
    let by_axis = [OnceCell::new(), OnceCell::new()];
    let mut spaces = Spaces::default();
    let mut found = Vec::new();
    for walk in walks {
        let axis = Axis::of(walk.direction);
        let below = match &spans {
            Some(spans) => spans.around(&[walk.target]),
            None => [0, 0],
        };
        let is_moving = |obstacle: &Obstacle| {
            obstacle.owner == walk.target || (below[0]..below[1]).contains(&obstacle.place)
        };
        if obstacles.turns_once(&walk, is_moving) {
            continue;
        }
        let walls = by_axis[axis as usize].get_or_init(|| Walls::new(&obstacles.all, axis));
        let blocker = walls.blocker(&walk, &mut spaces, is_moving);
        let Some(blocker) = blocker else {
            continue;
        };
        let boxed = Boxed::around(scene, &walk).filter(|boxed| boxed.members.contains(&blocker));
        let past_box = boxed.and_then(|boxed| {
            let is_inside = |obstacle: &Obstacle| boxed.members.contains(&obstacle.owner);
            let is_open = obstacles.is_free(&boxed.entry(&walk), |obstacle| {
                !is_inside(obstacle) || is_moving(obstacle)
            });
            let walk = Walk {
                starts: Vec::new(),
                edge: boxed.near,
                ..walk
            };
            let blocker = is_open.then(|| walls.blocker(&walk, &mut spaces, is_inside))??;
            Some((blocker, boxed.near))
        });
        let (blocker, start) = past_box.unwrap_or((blocker, walk.edge));
        let Some(end) = scene.rect_of(blocker).map(|rect| ends_of(rect, axis)[1]) else {
            continue;
        };
        found.push(Unreached {
            short: end + spacing_depth(walk.direction, scene.options) - start,
            starts: walk.starts,
            target: walk.target,
            direction: walk.direction,
            blocker,
        });
    }
    found
}

// 調べる線 1 本。from は、曲がるまでのまっすぐ (EXIT_RUN) の手前の端
struct Walk {
    starts: Vec<u32>,
    target: u32,
    direction: Direction,
    from: [f64; 2],
    // 行き先の端の点と、行き先の矩形の手前の端
    to: [f64; 2],
    edge: f64,
}

fn walks_of(ports: &Ports, points: &[[f64; 2]]) -> Vec<Walk> {
    let scene = ports.scene;
    // 枠の中で寄せてから枠の辺を越える組の、元の項目から行き先までの線は、枠の中を式で決めるので調べない
    let mut turned: QuickSet<usize> = QuickSet::default();
    let tables = RangeTables::new(&scene.ranges);
    let mut gathered: Vec<(&JoinAggregate, Direction, [f64; 2], Option<&Rect>)> = Vec::new();
    for (aggregate, &point) in scene.aggregates.iter().zip(points) {
        let outer = outer_direction(&tables, aggregate);
        let turning = turning_frame(scene, aggregate, outer);
        if turning.is_some() {
            turned.extend(&aggregate.edges);
        }
        gathered.push((aggregate, outer, point, turning));
    }
    let mut walks = Vec::new();
    let mut add = |starts: Vec<u32>, target: u32, direction: Direction, from: [f64; 2]| {
        let axis = Axis::of(direction);
        // 別の辺から入る線は、行き先の手前がふさがっていても着ける
        let entry = entry_side(ports, target, direction, Flow::Ahead);
        let entry = entry.filter(|entry| entry.is_usual(axis));
        let (Some(End { at: to, .. }), Some(rect)) = (entry, scene.rect_of(target)) else {
            return;
        };
        let is_finite = from.iter().chain(&to).all(|value| value.is_finite());
        if is_finite && !turns_back(from, to, direction) {
            walks.push(Walk {
                starts,
                target,
                direction,
                from,
                to,
                edge: ends_of(rect, axis)[0],
            });
        }
    };
    for (index, edge) in scene.graph.edges.iter().enumerate() {
        let is_relation = edge.kind != VisibleEdgeKind::Tree;
        if !is_relation || turned.contains(&index) || !is_drawn(scene, edge) {
            continue;
        }
        let direction = ports.direction_in(ports.range_between(edge.source, edge.target));
        let sides = sides_of(ports, [edge.source, edge.target], direction);
        if let Some(sides) = sides {
            add(vec![edge.source], edge.target, direction, sides.leaving());
        }
    }
    for (aggregate, direction, point, turning) in gathered {
        let from = match turning {
            Some(outline) => {
                let entry = ports.entry_of(aggregate.target, direction, true);
                leaving_point(outline, point, entry, direction)
            }
            // 集約点では、まっすぐの分を取らずに曲がれる
            None => {
                let axis = Axis::of(direction);
                axis.point(axis.get(point) - EXIT_RUN, axis.other().get(point))
            }
        };
        add(aggregate.sources.clone(), aggregate.target, direction, from);
    }
    walks
}

// 枠の中と外 (outer) で向きの違う組の、集約点を置いた枠の矩形
fn turning_frame<'a>(
    scene: &'a Scene,
    aggregate: &JoinAggregate,
    outer: Direction,
) -> Option<&'a Rect> {
    let inner = scene.ranges.ranges.get(aggregate.point_range)?.direction;
    let outline = scene.outlines.get(aggregate.frame?)?.as_ref()?;
    (inner != outer).then_some(outline)
}

// 寄せる線が枠の辺を越える点。行き先の高さで越える。その高さが枠の角に近いか枠の外なら、集める線の高さで越える
fn leaving_point(
    outline: &Rect,
    gathering: [f64; 2],
    entry: Option<[f64; 2]>,
    direction: Direction,
) -> [f64; 2] {
    let axis = Axis::of(direction);
    let cross = axis.other();
    let [low, high] = ends_of(outline, cross);
    let wanted = entry
        .map(|entry| cross.get(entry))
        .filter(|height| (low + FRAME_CORNER..=high - FRAME_CORNER).contains(height));
    axis.point(
        ends_of(outline, axis)[1],
        wanted.unwrap_or(cross.get(gathering)),
    )
}

// 行き先を線の向きへ動かすために送る、向きの違う枠。中のノードは枠と一緒に動くので、行き先より手前にいても、
// 枠を送れば線は外から着ける
struct Boxed<'a> {
    members: &'a [u32],
    // 中身と枠の、いちばん手前の端
    near: f64,
}

impl<'a> Boxed<'a> {
    fn around(scene: &'a Scene, walk: &Walk) -> Option<Self> {
        let axis = Axis::of(walk.direction);
        let frame = scene.ranges.frame_to_move(walk.target, walk.direction)?;
        let members = scene.frames.get(frame)?.members.as_slice();
        let rects = members.iter().filter_map(|&id| scene.rect_of(id));
        let outline = scene.outlines.get(frame).and_then(Option::as_ref);
        let nears = rects.chain(outline).map(|rect| ends_of(rect, axis)[0]);
        Some(Boxed {
            members,
            near: nears.reduce(f64::min)?,
        })
    }

    // 枠の手前の端から行き先まで、行き先の高さで進む所
    fn entry(&self, walk: &Walk) -> Extent {
        let axis = Axis::of(walk.direction);
        let height = axis.other().get(walk.to);
        let run = Extent::between([self.near, walk.edge], [height, height]);
        match axis {
            Axis::X => run,
            Axis::Y => Extent {
                across: run.down,
                down: run.across,
            },
        }
    }
}

// 進む軸に沿った、矩形の [手前の端, 終わりの端]
fn ends_of(rect: &Rect, axis: Axis) -> [f64; 2] {
    match axis {
        Axis::X => [rect.x, right(rect)],
        Axis::Y => [rect.y, bottom(rect)],
    }
}

impl Walk {
    // 曲がり始められる所と、行き先の高さに着いていなければならない所 (進む軸の位置)
    fn reach(&self) -> [f64; 2] {
        let axis = Axis::of(self.direction);
        let start = axis.get(self.from) + EXIT_RUN;
        [start, (self.edge - ARRIVAL_RUN).max(start)]
    }
}

// 線をふさぐノード 1 つ。まわりに空ける幅だけ広げてある
struct Obstacle {
    owner: u32,
    // 配置上の木の先行順での位置。木にいなければ、どの配下にも入らない値
    place: usize,
    extent: Extent,
}

struct Obstacles {
    all: Vec<Obstacle>,
    index: RectIndex,
}

impl Obstacles {
    fn new(scene: &Scene, spans: Option<&SubtreeSpans>) -> Obstacles {
        let all: Vec<Obstacle> = scene
            .nodes
            .iter()
            .filter(|(id, placed)| {
                let takes_room = placed.rect.width > 0.0 && placed.rect.height > 0.0;
                takes_room && scene.hidden_root != Some(**id)
            })
            .map(|(&owner, placed)| {
                let rect = &placed.rect;
                // 触れるだけの所は通れるので、許容のぶん内へ寄せる
                let widened = |[low, high]: [f64; 2]| [low + TOLERANCE, high - TOLERANCE];
                Obstacle {
                    owner,
                    place: spans.map_or(usize::MAX, |spans| spans.around(&[owner])[0]),
                    extent: Extent {
                        across: widened([rect.x - NODE_SIDE, right(rect) + NODE_SIDE]),
                        down: widened([rect.y - NODE_ABOVE, bottom(rect) + NODE_BELOW]),
                    },
                }
            })
            .filter(|obstacle| {
                let edges = [obstacle.extent.across, obstacle.extent.down];
                let is_exact = |edge: &f64| edge.abs() < LARGEST_EXACT;
                edges.iter().flatten().all(is_exact)
            })
            .collect();
        let index = RectIndex::new(all.iter().map(|obstacle| obstacle.extent));
        Obstacles { all, index }
    }

    // 1 回曲がるだけで行き先の手前へ着けるか。曲がるのは、出口のすぐ先か、行き先の手前。真なら、どこにも当たらない
    fn turns_once(&self, walk: &Walk, is_moving: impl Fn(&Obstacle) -> bool) -> bool {
        let axis = Axis::of(walk.direction);
        let cross = axis.other();
        let [start, arrival] = walk.reach();
        let [leaving, wanted] = [walk.from, walk.to].map(|point| cross.get(point));
        [(start, wanted), (arrival, leaving)]
            .into_iter()
            .any(|(turn, height)| {
                let along = Extent::between([start, arrival], [height, height]);
                let across = Extent::between([turn, turn], [leaving, wanted]);
                [along, across].iter().all(|run| {
                    let run = match axis {
                        Axis::X => *run,
                        Axis::Y => Extent {
                            across: run.down,
                            down: run.across,
                        },
                    };
                    self.is_free(&run, &is_moving)
                })
            })
    }

    fn is_free(&self, run: &Extent, is_moving: impl Fn(&Obstacle) -> bool) -> bool {
        let mut pending: Vec<(Spot, &Extent)> = self.index.top().into_iter().collect();
        while let Some((spot, extent)) = pending.pop() {
            if !extent.meets(run) {
                continue;
            }
            match spot {
                Spot::Bundle(level, at) => pending.extend(self.index.inside(level, at)),
                Spot::Item(at) if is_moving(&self.all[at]) => {}
                Spot::Item(_) => return false,
            }
        }
        true
    }
}

struct Wall<'a> {
    obstacle: &'a Obstacle,
    // 進む軸の範囲
    along: [f64; 2],
    // 直角の軸の、ふさぐ区間の番号の範囲 (終わりは含まない)
    slots: [usize; 2],
}

struct Walls<'a> {
    axis: Axis,
    walls: Vec<Wall<'a>>,
    // walls の添字を、始まりの順と終わりの順に並べたもの
    by_start: Vec<usize>,
    by_end: Vec<usize>,
    // 直角の軸の区間の境 (昇順)。k 番の境の先が k + 1 番の区間で、両端の区間には終わりがない
    cuts: Vec<f64>,
}

// 区間ごとの、かかっているノードの数と、線が居られるか
#[derive(Default)]
struct Spaces {
    covers: Vec<u32>,
    open: Vec<bool>,
}

impl Spaces {
    fn clear(&mut self, slots: usize) {
        self.covers.clear();
        self.covers.resize(slots, 0);
        self.open.clear();
        self.open.resize(slots, false);
    }

    fn cover(&mut self, [low, high]: [usize; 2]) {
        for slot in low..high {
            self.covers[slot] += 1;
            self.open[slot] = false;
        }
    }

    // ノードを 1 つ除き、空いた所が、線の居られる空きとつながれば広げる
    fn uncover(&mut self, [low, high]: [usize; 2]) {
        for slot in low..high {
            self.covers[slot] -= 1;
        }
        for slot in low..high {
            let is_beside = slot.checked_sub(1).is_some_and(|before| self.open[before])
                || self.open.get(slot + 1).copied().unwrap_or(false);
            if self.is_new(slot) && is_beside {
                self.spread(slot);
            }
        }
    }

    fn is_new(&self, slot: usize) -> bool {
        self.covers[slot] == 0 && !self.open[slot]
    }

    // slot と、そこから何にも当たらずに届く区間の全部を、線が居られる所にする
    fn spread(&mut self, slot: usize) {
        let mut before = slot;
        while self.is_new(before) {
            self.open[before] = true;
            match before.checked_sub(1) {
                Some(next) => before = next,
                None => break,
            }
        }
        let mut after = slot + 1;
        while after < self.covers.len() && self.is_new(after) {
            self.open[after] = true;
            after += 1;
        }
    }

    // 線が始まる区間から広げる。そこがふさがれていれば (すぐ隣に兄弟がいるとき)、ふさぐ物の両側のいちばん近い空きから
    fn start(&mut self, slot: usize) {
        if self.covers[slot] == 0 {
            self.spread(slot);
            return;
        }
        let free = |slot: &usize| self.covers[*slot] == 0;
        let (before, after) = (
            (0..slot).rev().find(free),
            (slot..self.covers.len()).find(free),
        );
        for slot in [before, after].into_iter().flatten() {
            self.spread(slot);
        }
    }
}

impl<'a> Walls<'a> {
    fn new(obstacles: &'a [Obstacle], axis: Axis) -> Walls<'a> {
        let ranges_of = |obstacle: &Obstacle| {
            let Extent { across, down } = obstacle.extent;
            match axis {
                Axis::X => [across, down],
                Axis::Y => [down, across],
            }
        };
        let mut cuts: Vec<f64> = obstacles
            .iter()
            .flat_map(|obstacle| ranges_of(obstacle)[1])
            .collect();
        cuts.sort_by(f64::total_cmp);
        cuts.dedup();
        let walls: Vec<Wall> = obstacles
            .iter()
            .map(|obstacle| {
                let [along, across] = ranges_of(obstacle);
                Wall {
                    obstacle,
                    along,
                    slots: across.map(|edge| slot_of(&cuts, edge)),
                }
            })
            .collect();
        let sorted = |end: usize| {
            let mut order: Vec<usize> = (0..walls.len()).collect();
            order.sort_by(|&a, &b| walls[a].along[end].total_cmp(&walls[b].along[end]));
            order
        };
        let (by_start, by_end) = (sorted(0), sorted(1));
        Walls {
            axis,
            walls,
            by_start,
            by_end,
            cuts,
        }
    }

    // 行き先の手前で行き先の高さに居られなければ、初めて居られるようになる所を空けたノード。居られるか、どこまで行っても
    // 居られなければ None。is_moving は、行き先と一緒に動くので数えないノード
    fn blocker(
        &self,
        walk: &Walk,
        spaces: &mut Spaces,
        is_moving: impl Fn(&Obstacle) -> bool,
    ) -> Option<u32> {
        let cross = self.axis.other();
        let [start, arrival] = walk.reach();
        let wanted = slot_of(&self.cuts, cross.get(walk.to));
        let begins = |at: usize| self.walls[self.by_start[at]].along[0];
        let first = self
            .by_start
            .partition_point(|&at| self.walls[at].along[0] < start);
        let counts = |&at: &usize| !is_moving(self.walls[at].obstacle);
        spaces.clear(self.cuts.len() + 1);
        for &at in self.by_start[..first].iter().filter(|at| counts(at)) {
            if self.walls[at].along[1] > start {
                spaces.cover(self.walls[at].slots);
            }
        }
        spaces.start(slot_of(&self.cuts, cross.get(walk.from)));

        let mut coming = first;
        let mut has_passed = false;
        let ending = self
            .by_end
            .partition_point(|&at| self.walls[at].along[1] <= start);
        for &at in self.by_end[ending..].iter().filter(|at| counts(at)) {
            let end = self.walls[at].along[1];
            // 同じ所で終わるノードと始まるノードの間は通れるので、終わるほうを先に見る
            while coming < self.by_start.len() && begins(coming) < end {
                if !has_passed && begins(coming) >= arrival {
                    has_passed = true;
                    if spaces.open[wanted] {
                        return None;
                    }
                }
                let next = self.by_start[coming];
                if counts(&next) {
                    spaces.cover(self.walls[next].slots);
                }
                coming += 1;
            }
            if !has_passed && end > arrival {
                has_passed = true;
                if spaces.open[wanted] {
                    return None;
                }
            }
            spaces.uncover(self.walls[at].slots);
            if has_passed && spaces.open[wanted] {
                return Some(self.walls[at].obstacle.owner);
            }
        }
        None
    }
}

// 高さの入る区間の番号
fn slot_of(cuts: &[f64], height: f64) -> usize {
    cuts.partition_point(|cut| *cut <= height)
}
