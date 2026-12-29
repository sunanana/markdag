// レーンを、互いの場所に効くもの同士の集まりに分ける。離れて走るレーンは別の集まりになるので、別々に並べられる
use std::collections::BTreeSet;

use super::super::numbers::{
    END_GAP, FACING_GAP, LEAST_LINE_GAP, MANY_PAIRS, PAIRS_KEPT, TOLERANCE,
};
use super::super::quick_map::QuickMap;
use super::{LOOSEST, Lane, Pass};
use crate::layout::rect_index::{Extent, RectIndex};

// 互いの場所に効くレーンの集まり。pairs は近くを並んで走る 2 本ずつ
#[derive(Default)]
pub(super) struct Group {
    pub lanes: Vec<usize>,
    pub pairs: Vec<(usize, usize)>,
    is_crowded: bool,
}

impl Pass<'_> {
    // 互いの場所に効くレーンの集まり。動かないものだけの集まりは入らない
    pub(super) fn groups(&mut self) -> Vec<Group> {
        let count = self.lanes.len();
        let mut leader: Vec<usize> = (0..count).collect();
        let (mut pairs, crowded) = self.near_lanes(&mut leader);
        self.measure_forks(&pairs);
        self.part_early();
        pairs.retain(|&(a, b)| self.is_near(a, b));
        for &(a, b) in &pairs {
            join(&mut leader, a, b);
        }
        for (index, lane) in self.lanes.iter().enumerate() {
            for &(next, _) in &lane.followers {
                join(&mut leader, index, next);
            }
        }
        let mut groups: Vec<Group> = Vec::new();
        let mut group_of: QuickMap<usize, usize> = QuickMap::default();
        for index in 0..count {
            let group = *group_of
                .entry(leader_of(&mut leader, index))
                .or_insert_with(|| {
                    groups.push(Group::default());
                    groups.len() - 1
                });
            groups[group].lanes.push(index);
            groups[group].is_crowded |= crowded.contains(&index);
        }
        for (a, b) in pairs {
            groups[group_of[&leader_of(&mut leader, a)]]
                .pairs
                .push((a, b));
        }
        for group in &mut groups {
            if group.is_crowded || group.pairs.len() > MANY_PAIRS {
                group.pairs.clear();
            }
        }
        groups.retain(|group| match group.lanes.as_slice() {
            &[only] => {
                let lane = &self.lanes[only];
                let stays = lane.is_kept && lane.set_at.is_none() && lane.at <= lane.reach[0][1];
                !(lane.is_fixed || stays)
            }
            lanes => lanes.iter().any(|&lane| !self.lanes[lane].is_fixed),
        });
        groups
    }

    // 近くを並んで走りうるレーンの組。組が多すぎる所のレーンは、集まりにまとめるだけで、組は返さずに名指しする
    fn near_lanes(&self, leader: &mut [usize]) -> (Vec<(usize, usize)>, BTreeSet<usize>) {
        let around = |lane: &Lane| {
            let [low, high] = lane.reach[LOOSEST];
            Extent::between(
                [low - FACING_GAP / 2.0, high + FACING_GAP / 2.0],
                [lane.span[0] - END_GAP / 2.0, lane.span[1] + END_GAP / 2.0],
            )
        };
        let index = RectIndex::new(self.lanes.iter().map(around));
        let mut pairs = Vec::new();
        let mut crowded = BTreeSet::new();
        for (a, lane) in self.lanes.iter().enumerate() {
            if lane.is_fixed {
                continue;
            }
            let area = around(lane);
            let mut near = index.matching(|extent| extent.meets(&area));
            near.retain(|&b| (b > a || self.lanes[b].is_fixed) && self.is_near(a, b));
            if pairs.len() + near.len() > PAIRS_KEPT {
                for b in near {
                    join(leader, a, b);
                }
                crowded.insert(a);
            } else {
                pairs.extend(near.into_iter().map(|b| (a, b)));
            }
        }
        (pairs, crowded)
    }

    fn is_near(&self, a: usize, b: usize) -> bool {
        let [one, other] = [&self.lanes[a], &self.lanes[b]];
        one.runs_beside(other) && one.can_be_beside(other) && other.can_be_beside(one)
    }

    // 隣に線のある分かれ目の線の、動ける幅を測る
    fn measure_forks(&mut self, pairs: &[(usize, usize)]) {
        let beside: BTreeSet<usize> = pairs.iter().flat_map(|&(a, b)| [a, b]).collect();
        for index in beside {
            let lane = &self.lanes[index];
            if lane.is_kept && !lane.is_fixed {
                self.lanes[index].reach = self.free_reach(lane, lane.reach);
            }
        }
    }

    // 出口からのまっすぐが、行き先へ入る別のまとまりの線と同じ高さで重なり、どちらを先にも置けない分かれ目の線を、
    // いちばん手前へ寄せる。どちらの高さも端で決まっていて動かせないので、重なる長さを短くする
    fn part_early(&mut self) {
        if !self.lanes.iter().any(|lane| lane.is_kept && !lane.is_fixed) {
            return;
        }
        let mut arriving: Vec<(f64, f64, usize)> = Vec::new();
        for (index, lane) in self.lanes.iter().enumerate() {
            for &(line, segment) in &lane.members {
                let turns = self.turns_of(line, segment).into_iter().flatten();
                let ahead = turns.filter(|turn| turn.far > lane.at);
                arriving.extend(ahead.map(|turn| (turn.height, turn.far, index)));
            }
        }
        arriving.sort_by(|a, b| a.0.total_cmp(&b.0));
        for index in 0..self.lanes.len() {
            let lane = &self.lanes[index];
            if !lane.is_kept || lane.is_fixed {
                continue;
            }
            let overlapping = lane.before.iter().flat_map(|&height| {
                let from = arriving.partition_point(|stub| stub.0 <= height - LEAST_LINE_GAP);
                let near = arriving[from..].iter();
                near.take_while(move |stub| stub.0 < height + LEAST_LINE_GAP)
            });
            let mut overlapping = overlapping
                .map(|&(_, far, other)| (far, &self.lanes[other]))
                .filter(|(_, other)| other.bundle != lane.bundle && other.at < lane.at)
                .peekable();
            if overlapping.peek().is_none() {
                continue;
            }
            let reach = self.free_reach(lane, lane.reach);
            let first = reach[LOOSEST][0];
            let is_stuck = |(far, other): (f64, &Lane)| {
                first < far && other.reach[LOOSEST][1] < first + LEAST_LINE_GAP - TOLERANCE
            };
            if overlapping.any(is_stuck) {
                self.lanes[index].reach = reach;
                self.lanes[index].set_at = Some(first);
            }
        }
    }
}

fn leader_of(leader: &mut [usize], mut index: usize) -> usize {
    while leader[index] != index {
        leader[index] = leader[leader[index]];
        index = leader[index];
    }
    index
}

fn join(leader: &mut [usize], a: usize, b: usize) {
    let [a, b] = [leader_of(leader, a), leader_of(leader, b)];
    leader[a.max(b)] = a.min(b);
}
