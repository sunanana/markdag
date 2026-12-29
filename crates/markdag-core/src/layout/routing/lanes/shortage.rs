// 列の間に線が入り切らなかった所から、先へ送れば広がる物 (壁) を探す
use super::super::lane_chains::Shortfall;
use super::super::numbers::{
    CHILD_RUN, FRAME_GAP, LEAST_FRAME_GAP, NODE_ABOVE, NODE_BELOW, NODE_SIDE, TOLERANCE,
};
use super::super::space::{Axis, Ends};
use super::{LOOSEST, Lane, Pass};
use crate::layout::frames::Frame;
use crate::layout::rect_index::Extent;
use crate::types::Direction;

/// 列の間に線が入り切らなかった所 1 つ。壁を missing だけ先へ送ると、線どうしが決まった間隔で並ぶ
#[derive(Debug, Clone, PartialEq)]
pub struct Shortage {
    /// 壁を送る向き。左から右なら右へ、上から下なら下へ
    pub direction: Direction,
    pub wall: Wall,
    /// 並んだ線の始点。壁と一緒に動くなら、送っても広がらない
    pub starts: Vec<u32>,
    pub missing: f64,
    /// wall を送っても広がらないときに、代わりに送る壁と幅
    pub otherwise: Option<(Wall, f64)>,
}

impl Shortage {
    /// 送る壁と幅の候補。先のものが広がるなら、後のものは送らない
    pub(in crate::layout) fn walls(&self) -> impl Iterator<Item = (Wall, f64)> {
        [Some((self.wall, self.missing)), self.otherwise]
            .into_iter()
            .flatten()
    }
}

/// いちばん奥の線の行く手をふさぐ物
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wall {
    /// ノードの番号
    Node(u32),
    /// 枠 (Scene の frames の添字)
    Frame(usize),
}

impl Pass<'_> {
    // 広げられるのは列の間だけなので、行の間なら None。奥に送る物がなければ None
    pub(super) fn shortage(&self, short: &Shortfall) -> Option<Shortage> {
        let wall = self.wall_after(&self.lanes[*short.lanes.last()?])?;
        self.shortage_at(short, wall)
    }

    fn shortage_at(&self, short: &Shortfall, wall: Wall) -> Option<Shortage> {
        let lane = &self.lanes[*short.lanes.last()?];
        let &(first, _) = lane.members.first()?;
        if self.lines[first].axis != self.along || short.missing <= TOLERANCE {
            return None;
        }
        if let Wall::Node(id) = wall
            && short
                .lanes
                .iter()
                .any(|&lane| self.is_beside_head(lane, id))
        {
            return None;
        }
        Some(Shortage {
            direction: self.along.direction(),
            wall,
            starts: self.starts_of(&short.lanes),
            missing: short.missing,
            otherwise: None,
        })
    }

    // 横の線どうしが重なる 2 つのレーンの、前後を替えれば重ならないのに、替えて並べる幅がない所。
    // 広げるには、替えたあとの手前のレーンの始点が動かなければよい
    pub(super) fn shortage_to_swap(&self, [after, before]: [usize; 2]) -> Option<Shortage> {
        let short = Shortfall {
            lanes: vec![before, after],
            missing: self.lanes[before].missing_before(&self.lanes[after])?,
        };
        let shortage = self.shortage(&short).or_else(|| {
            let room = match self.along {
                Axis::X => [NODE_SIDE, NODE_BELOW],
                Axis::Y => [NODE_ABOVE, NODE_SIDE],
            };
            let wall = self.node_after(&self.lanes[after], room)?;
            self.shortage_at(&short, wall)
        });
        Some(Shortage {
            starts: Vec::new(),
            ..shortage?
        })
    }

    // レーンを通る線の始点
    fn starts_of(&self, lanes: &[usize]) -> Vec<u32> {
        let members = lanes.iter().flat_map(|&lane| &self.lanes[lane].members);
        let mut starts: Vec<u32> = members
            .map(|&(line, _)| self.lines[line].ends.source)
            .collect();
        starts.sort_unstable();
        starts.dedup();
        starts
    }

    // 線が、ノード id のいる枠を通り抜けるだけで、id が枠のいちばん手前のノードか。そのときの線は枠の辺と id の間の余白を通り、
    // id を送ると枠の辺も一緒に動くので、何回送っても間は広がらない
    fn is_beside_head(&self, lane: usize, id: u32) -> bool {
        let scene = self.ports.scene;
        let near_of = |id: &u32| {
            let placed = scene.nodes.get(id)?;
            Some(self.along.range(&Extent::of(&placed.rect))[0])
        };
        let mut around = scene.frames.iter();
        around.any(|frame| {
            let is_around = frame.drawn() && frame.members.contains(&id);
            let mut ends = self.lanes[lane].members.iter().flat_map(|&(line, _)| {
                let Ends { source, target, .. } = self.lines[line].ends;
                [source, target]
            });
            let nears = frame.members.iter().filter_map(near_of);
            is_around
                && !ends.any(|end| frame.members.contains(&end))
                && near_of(&id).is_some_and(|near| nears.fold(near, f64::min) >= near - TOLERANCE)
        })
    }

    // 分かれ目の線の、奥の壁。いちばん手前で分かれ目の線を止めている子か、子を囲む枠
    fn wall_after_fork(&self, lane: &Lane) -> Option<Wall> {
        let walls = lane.members.iter().filter_map(|&(index, _)| {
            let line = &self.lines[index];
            let Ends { source, target, .. } = line.ends;
            let entered = self.ports.nests.entered(source, target);
            Some(match entered.first() {
                Some(nest) => {
                    let [near, _] = self.along.range(&Extent::of(nest.outline));
                    (near - FRAME_GAP, Wall::Frame(nest.frame))
                }
                None => {
                    let end = self.along.get(*line.points.last()?);
                    (end - CHILD_RUN, Wall::Node(target))
                }
            })
        });
        let nearest = walls.min_by(|a, b| a.0.total_cmp(&b.0));
        nearest.map(|(_, wall)| wall)
    }

    // レーンのすぐ奥の壁。動ける幅を決めている物が、送れる物の中になければ None (行き先だけを送っても、幅は広がらない)
    fn wall_after(&self, lane: &Lane) -> Option<Wall> {
        if lane.is_kept {
            return self.wall_after_fork(lane);
        }
        // 2 つの枠の辺が近くて、線が真ん中を通るだけの所は、広げない
        let [nearest, farthest] = self.space.zones.room(&self.run_of(lane), LEAST_FRAME_GAP);
        if nearest == farthest {
            return None;
        }
        let [_, high] = lane.reach[LOOSEST];
        // 行き先の手前
        let ahead = lane.members.iter().filter_map(|&(index, segment)| {
            let line = &self.lines[index];
            let end = self.along.get(*line.points.last()?);
            (segment + 3 == line.points.len() && end > lane.at).then_some((line, end))
        });
        let nearest = ahead.min_by(|a, b| a.1.total_cmp(&b.1));
        let is_at = |place: f64| (place - high).abs() <= TOLERANCE;
        if let Some((line, end)) = nearest
            && (lane.is_fixed || is_at(end - line.entry_runs[LOOSEST]))
        {
            return Some(Wall::Node(line.ends.target));
        }
        // レーンから枝分かれしない線が、まっすぐ入る行き先の手前
        let straight = self.lines.iter().find(|line| {
            line.bundle == lane.bundle
                && line.is_straight_from(self.along, &lane.before)
                && is_at(line.straight_end(self.along).latest_for(lane))
        });
        if let Some(line) = straight {
            return Some(Wall::Node(line.ends.target));
        }
        let scene = self.ports.scene;
        let outlines = scene.outlines.iter().enumerate();
        let mut frames = outlines.filter_map(|(index, outline)| {
            let is_drawn = scene.frames.get(index).is_some_and(Frame::drawn);
            Some((index, Extent::of(outline.as_ref().filter(|_| is_drawn)?)))
        });
        let frame = frames.find(|(_, extent)| {
            let [near, _] = self.along.range(extent);
            is_at(near - LEAST_FRAME_GAP) && is_beside(lane, self.run_axis.range(extent))
        });
        if let Some((index, _)) = frame {
            return Some(Wall::Frame(index));
        }
        self.node_after(lane, [NODE_SIDE, 0.0])
    }

    // レーンの動ける幅の終わりにあるノード。room は、ノードの手前と横に空ける幅
    fn node_after(&self, lane: &Lane, [before, beside]: [f64; 2]) -> Option<Wall> {
        let [_, high] = lane.reach[LOOSEST];
        let mut nodes = self.ports.scene.nodes.iter();
        let node = nodes.find(|(_, placed)| {
            let extent = Extent::of(&placed.rect);
            let [near, _] = self.along.range(&extent);
            let [from, until] = self.run_axis.range(&extent);
            (near - before - high).abs() <= TOLERANCE
                && is_beside(lane, [from - beside, until + beside])
        });
        node.map(|(&id, _)| Wall::Node(id))
    }
}

// 線分に沿う範囲 from から until までの物が、レーンか、レーンから出る線の行く手にあるか
fn is_beside(lane: &Lane, [from, until]: [f64; 2]) -> bool {
    let mut heights = lane.before.iter().chain(&lane.after);
    (from < lane.span[1] && lane.span[0] < until)
        || heights.any(|&height| from <= height && height <= until)
}
