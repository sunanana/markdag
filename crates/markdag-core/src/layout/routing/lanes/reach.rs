// レーンの動ける幅を測る。線の端から決まる長さ、障害物、枠の辺からの空きの順に狭める。
// 入り切らない所のために、ゆるめる段ごとの幅を一緒に返す
use super::super::numbers::{
    ARROW_ABOVE, CHILD_RUN, FACING_GAP, FRAME_GAP, LEAST_FRAME_GAP, TOLERANCE,
};
use super::super::quick_map::QuickMap;
use super::super::space::{Axis, Run, Space, place_key};
use super::{LEVELS, LOOSEST, Lane, Line, Pass};

// 枠の辺から空ける幅。ゆるめる段ごと
const FRAME_GAPS: [f64; LEVELS] = [FRAME_GAP, LEAST_FRAME_GAP, LEAST_FRAME_GAP];

// 曲がらずに行き先へ入る線の終わり
pub(super) struct Straight {
    end: f64,
    // 手前で枝分かれさせない長さ。分かれ目の線では fork_run
    run: f64,
    fork_run: f64,
}

impl Straight {
    // この線から枝分かれするレーンを立ててよい、いちばん奥の所
    pub(super) fn latest_for(&self, lane: &Lane) -> f64 {
        self.end
            - if lane.is_kept {
                self.fork_run
            } else {
                self.run
            }
    }
}

impl Line {
    // 曲がらずに、軸 along に沿って行き先へ入る線の終わり
    pub(super) fn straight_end(&self, along: Axis) -> Straight {
        // ツリーの線は、三角がないので終わりを短くしてよいが、枝分かれは分かれ目の線より子に近づけない
        let run = if self.is_tree {
            CHILD_RUN
        } else {
            self.entry_runs[LOOSEST]
        };
        // 分かれ目の線は、矢印の行き先でも、子と同じ所まで近づいてよい
        let above = match along {
            Axis::Y if !self.is_tree => ARROW_ABOVE,
            _ => 0.0,
        };
        Straight {
            end: self.points.last().map_or(f64::NAN, |&end| along.get(end)),
            run,
            fork_run: run.min(CHILD_RUN - above),
        }
    }
}

impl<'p> Pass<'p> {
    // 決めた所に立っていてよい分かれ目の線は、隣に線がなければ動かないので、幅を測らずに、広めの幅だけを入れておく
    pub(super) fn measure(&mut self) {
        let straights = self.straights();
        let outer = self.outer_limits();
        for index in 0..self.lanes.len() {
            let lane = &self.lanes[index];
            if !lane.is_fixed {
                let windows = self.windows_of(lane, &straights, outer);
                let reach = if lane.is_kept && lane.at <= windows[0][1] {
                    windows
                } else {
                    self.free_reach(lane, windows)
                };
                let (reach, set_at) = self.off_frames(lane, reach);
                self.lanes[index].reach = reach;
                self.lanes[index].set_at = set_at;
            }
        }
    }

    // 動ける幅 reach のうち、枠の辺から離れた所。枠の辺とほかの物の間が狭くて、縮めた幅も空けられなければ、
    // 辺と物の間の、置く所も返す。枠の辺から離すことは三角の手前の長さより強いので、どの段の幅もそこを含める
    fn off_frames(
        &self,
        lane: &Lane,
        reach: [[f64; 2]; LEVELS],
    ) -> ([[f64; 2]; LEVELS], Option<f64>) {
        let run = self.run_of(lane);
        let zones = &self.space.zones;
        // at のまわりの、枠の辺から離れた所
        let kept_around = |at: f64| {
            let mut kept = reach;
            for (window, gap) in kept.iter_mut().zip(FRAME_GAPS) {
                let [low, high] = zones.room(&Run { at, ..run }, gap);
                *window = [window[0].max(low), window[1].min(high)];
            }
            let [low, high] = kept[LOOSEST];
            kept[LOOSEST] = [low.min(lane.at), high.max(lane.at)];
            (low <= high + TOLERANCE).then_some(kept)
        };
        if let Some(kept) = kept_around(lane.at) {
            return (kept, None);
        }
        if lane.is_kept || lane.is_gathering {
            return (reach, None);
        }
        let place = zones.between_sides(&run, reach[LOOSEST]);
        if let Some(kept) = kept_around(place) {
            return (kept, None);
        }
        let reach = reach.map(|[low, high]| [low.min(place), high.max(place)]);
        (reach, Some(place))
    }

    // 何にもふさがれない線分が動いてよい範囲。全部が 1 か所に並んでも足りる広さを、図の外側に足す
    fn outer_limits(&self) -> [f64; 2] {
        let room = 200.0 + FACING_GAP * self.lanes.len() as f64;
        let places = self.lanes.iter().map(|lane| lane.at);
        let [low, high] = places.fold([f64::INFINITY, f64::NEG_INFINITY], |[low, high], at| {
            [low.min(at), high.max(at)]
        });
        [low - room, high + room]
    }

    // 曲がらずに行き先へ入る終わりの線分: (まとまり、高さ) → 行き先の端と、その手前で枝分かれさせない長さ
    fn straights(&self) -> QuickMap<(u32, u64), Vec<Straight>> {
        let mut found: QuickMap<(u32, u64), Vec<Straight>> = QuickMap::default();
        for line in self.lines {
            if let [.., from, to] = line.points.as_slice()
                && Run::between(*from, *to).axis == self.along
            {
                let height = self.run_axis.get(*to);
                let ends = found.entry((line.bundle, place_key(height))).or_default();
                ends.push(line.straight_end(self.along));
            }
        }
        found
    }

    // レーンの線分のうち、動ける幅を決めるもの。よけるのをあきらめた線は、障害物の中にいるので見ない
    fn open_members(&self, lane: &Lane) -> impl Iterator<Item = (&'p Line, usize, usize)> {
        let members = lane.members.iter();
        members
            .map(|&(index, segment)| (&self.lines[index], index, segment))
            .filter(|(line, _, _)| !line.forced)
    }

    // 線の端から決まる、動いてよい幅。障害物は見ない
    fn windows_of(
        &self,
        lane: &Lane,
        straights: &QuickMap<(u32, u64), Vec<Straight>>,
        outer: [f64; 2],
    ) -> [[f64; 2]; LEVELS] {
        let mut windows = [outer; LEVELS];
        for (line, index, segment) in self.open_members(lane) {
            let [Some(&from), Some(&to)] = [line.points.first(), line.points.last()] else {
                continue;
            };
            let [from, to] = [from, to].map(|point| self.along.get(point));
            let goes_ahead = line.axis == self.along && !line.back;
            for (level, window) in windows.iter_mut().enumerate() {
                let [exit_run, entry_run] = [line.exit_runs[level], line.entry_runs[level]];
                if let Some(gather) = line.gather.filter(|_| lane.is_gathering) {
                    let level = level.min(1);
                    window[0] = window[0].max(gather.earliest[level]);
                    window[1] = window[1].min(gather.latest[level]);
                } else {
                    if segment == 1 || goes_ahead {
                        keep_off(window, lane.at, from, exit_run);
                    }
                    if segment + 3 == line.points.len() || goes_ahead {
                        keep_off(window, lane.at, to, entry_run);
                    }
                }
                for turn in self.turns_of(index, segment).into_iter().flatten() {
                    let ends = straights.get(&(line.bundle, place_key(turn.height)));
                    for straight in ends.into_iter().flatten() {
                        let latest = straight.latest_for(lane);
                        // 行き先のすぐ手前に重なっているときも、その手前まで戻す
                        let is_before = turn.far < lane.at && turn.far < latest;
                        if is_before && lane.at <= straight.end + ARROW_ABOVE {
                            window[1] = window[1].min(latest);
                        }
                    }
                }
            }
        }
        for window in &mut windows {
            if lane.is_kept {
                window[1] = window[1].min(lane.at);
            }
        }
        let loosest = &mut windows[LOOSEST];
        *loosest = [loosest[0].min(lane.at), loosest[1].max(lane.at)];
        windows
    }

    // windows の中で、線分と、それに付いて伸びる線分のどちらも、障害物にかからずに動ける幅。
    // 付いて伸びる線分は、枠の辺と並ぶ所の手前まで
    pub(super) fn free_reach(
        &self,
        lane: &Lane,
        windows: [[f64; 2]; LEVELS],
    ) -> [[f64; 2]; LEVELS] {
        let mut free = windows[LOOSEST];
        for (Line { ends, points, .. }, index, segment) in self.open_members(lane) {
            let run = Run::between(points[segment], points[segment + 1]);
            free = self.space.free_span(&run, free, ends);
            for turn in self.turns_of(index, segment).into_iter().flatten() {
                // 手前へ出る線は、奥へ動かすと伸びる
                let grows = usize::from(turn.far < lane.at);
                let Space { zones, .. } = self.space;
                let limit = zones.first_beside(self.along, turn.corner, free[grows]);
                free[grows] = self.space.first_hit(self.along, turn.corner, limit, ends);
            }
        }
        windows.map(|[low, high]| [low.max(free[0]), high.min(free[1])])
    }
}

// 点 end から run より近い所を、幅 window から除く。レーンが今いる側だけを残す
fn keep_off(window: &mut [f64; 2], at: f64, end: f64, run: f64) {
    if end < at {
        window[0] = window[0].max(end + run);
    } else {
        window[1] = window[1].min(end - run);
    }
}
