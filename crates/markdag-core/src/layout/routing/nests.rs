// ノードを囲む枠の並び。線が、親を含まない枠へ、外側から順にどう入るかを決めるのに使う。
use std::cmp::Reverse;

use super::FrameEntry;
use super::numbers::LABEL_INSET;
use super::quick_map::{QuickMap, QuickSet};
use super::scene::Scene;
use crate::layout::frames::LABEL_HEIGHT;
use crate::layout::rect_index::Extent;
use crate::types::{Direction, Rect};

/// 線が越える枠 1 つ
#[derive(Clone, Copy)]
pub(super) struct Nest<'s> {
    /// frames の添字
    pub frame: usize,
    pub outline: &'s Rect,
    pub is_drawn: bool,
    /// 向きを書いた枠の入口。書いていない枠と、根が 1 つで分かれる所のない枠は None
    pub entry: Option<&'s FrameEntry>,
}

pub(super) struct Nests<'s> {
    scene: &'s Scene<'s>,
    // ノード → 囲む枠 (外側が先)
    around: QuickMap<u32, Vec<Nest<'s>>>,
    members: Vec<QuickSet<u32>>,
    // 場所の決まっている枠の、frames の添字。外側が先
    order: Vec<usize>,
}

impl<'s> Nests<'s> {
    pub fn new(scene: &'s Scene<'s>) -> Self {
        let entry_of: QuickMap<(usize, u32), &FrameEntry> = scene
            .frame_entries
            .iter()
            .filter(|entry| entry.roots.len() > 1)
            .map(|entry| ((entry.group, entry.member), entry))
            .collect();
        let mut order: Vec<usize> = Vec::new();
        let mut nests: Vec<(usize, Nest)> = Vec::new();
        let frames = scene.frames.iter().zip(scene.outlines);
        for (index, (frame, outline)) in frames.enumerate() {
            let Some(outline) = outline.as_ref().filter(|outline| is_placed(outline)) else {
                continue;
            };
            order.push(index);
            let key = scene.group_of_frame.get(index).copied();
            let key = key.zip(frame.members.iter().min().copied());
            let entry = key.and_then(|key| entry_of.get(&key).copied());
            // 見えない枠は、向きを書いたものだけが線の形を決める
            if frame.drawn() || entry.is_some() {
                let nest = Nest {
                    frame: index,
                    outline,
                    is_drawn: frame.drawn(),
                    entry,
                };
                nests.push((frame.members.len(), nest));
            }
        }
        // メンバーの多い枠が外側。同じなら frames の並びで先の枠
        nests.sort_by(|(a, _), (b, _)| b.cmp(a));
        order.sort_by_key(|&index| Reverse(scene.frames[index].members.len()));
        let mut around: QuickMap<u32, Vec<Nest>> = QuickMap::default();
        for (_, nest) in nests {
            for &member in &scene.frames[nest.frame].members {
                around.entry(member).or_default().push(nest);
            }
        }
        let members = scene.frames.iter();
        Nests {
            scene,
            around,
            order,
            members: members
                .map(|frame| frame.members.iter().copied().collect())
                .collect(),
        }
    }

    /// source から target へ行く線が入る枠。外側が先
    pub fn entered(&self, source: u32, target: u32) -> Vec<Nest<'s>> {
        let nests = self.around.get(&target).into_iter().flatten();
        nests
            .filter(|nest| !self.members[nest.frame].contains(&source))
            .copied()
            .collect()
    }

    /// source から target へのツリーの線が、行き先へ入る向き。outer は、両端を含む範囲の向き
    pub fn direction_into(&self, source: u32, target: u32, outer: Direction) -> Direction {
        let nests = self.entered(source, target);
        let entry = nests.iter().filter_map(|nest| nest.entry).next_back();
        entry.map_or(outer, |entry| entry.direction)
    }

    // 描く枠の、並びの番号、矩形、メンバー。メンバーの多い順
    fn placed(&self) -> impl Iterator<Item = (usize, &'s Rect, &QuickSet<u32>)> {
        self.order.iter().filter_map(|&index| {
            let outline = self.scene.outlines[index].as_ref()?;
            let is_drawn = self.scene.frames[index].drawn();
            is_drawn.then_some((index, outline, &self.members[index]))
        })
    }

    /// 描く枠の矩形とメンバー。外側の枠が先
    pub fn drawn(&self) -> impl Iterator<Item = (&'s Rect, &QuickSet<u32>)> {
        self.placed()
            .map(|(_, outline, members)| (outline, members))
    }

    /// 枠のラベルの、ずらす前の矩形と、枠のメンバー
    pub fn labels(&self) -> impl Iterator<Item = (Extent, &QuickSet<u32>)> {
        self.placed().filter_map(|(index, outline, members)| {
            let group = self.scene.group_of_frame.get(index)?;
            let &width = self.scene.measured.labels.get(group)?;
            let left = outline.x + LABEL_INSET;
            let row = [outline.y - LABEL_HEIGHT, outline.y];
            Some((Extent::between([left, left + width], row), members))
        })
    }
}

fn is_placed(outline: &Rect) -> bool {
    let Rect {
        x,
        y,
        width,
        height,
    } = *outline;
    [x, y, x + width, y + height]
        .iter()
        .all(|value| value.is_finite())
}
