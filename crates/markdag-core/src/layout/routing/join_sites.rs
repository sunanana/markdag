// 合流の丸を 1 つ置く所の計算: 元の項目が出る所、行き先が入る所、枠とその中身から、集める線、丸、寄せる線の場所を式で決める。
// 道は決めない。下の説明の「高さ」は、左から右へ進む線の言い方で、上から下では横の場所になる。
use indexmap::IndexMap;

use super::joins::{Hub, Member};
use super::numbers::{
    ARROW_RUNS, EXIT_RUN, FRAME_GAPS, GATHER_BEFORE, GATHER_BEFORE_DOWN, GATHER_BEFORE_DOWN_LEAST,
    LINE_GAP, LONE_GATHER, NODE_ABOVE, NODE_BELOW, NODE_SIDE, STEP_LEFT, TOLERANCE,
};
use super::ports::Ports;
use super::scene::Scene;
use super::search::Course;
use super::sides::{End, Flow, entry_side, exit_side, flow_back, right_of_column};
use super::space::{Axis, Ends, Run, Space};
use super::weigh::Heading;
use super::{Anchor, On, Shortage, Side, Wall};
use crate::layout::ranges::{bottom, right, spacing_depth};
use crate::layout::rect_index::Extent;
use crate::types::{Direction, Rect};

pub(super) type Point = [f64; 2];

/// 枠のない集める線の、並べる計算が動かしてよい幅。進む軸の座標
#[derive(Debug, Clone, Copy)]
pub(super) struct Gather {
    /// いまの場所
    pub at: f64,
    /// 手前と奥の限り。決まりのままと、枠の辺や三角の手前を縮めたとき
    pub earliest: [f64; 2],
    pub latest: [f64; 2],
}

/// 場所の決まった丸
pub(super) struct PlacedHub {
    pub aggregates: Vec<usize>,
    pub lines: Vec<Member>,
    pub point: Point,
    // x と y が一緒に動く相手
    pub anchors: [Option<Anchor>; 2],
    // 並べる計算が動かす軸
    pub moves_along: Option<Axis>,
    // 枠の中で行き先の高さへ寄せる線: 沿う軸、場所、一緒に動く相手
    pub turn: Option<(Axis, f64, Anchor)>,
    // 元の項目ごとの、横へ出る線の高さと一緒に動く辺
    exits: Vec<(u32, Side)>,
}

impl PlacedHub {
    /// 丸を gathered から手前の point へ移したあとの、x と y が一緒に動く相手。移した向きでは、丸に着く線の元の項目と動く。
    /// ways は、元の項目と、出口から丸までの点の列
    pub fn anchors_at<'l>(
        &self,
        gathered: Point,
        point: Point,
        ways: impl Iterator<Item = (u32, &'l [Point])> + Clone,
    ) -> [Option<Anchor>; 2] {
        let beside = |axis: Axis| {
            ways.clone().find_map(|(source, points)| {
                let [before @ .., last] = points else {
                    return None;
                };
                let run = Run::between(*before.last()?, *last);
                let is_first = before.len() == 1;
                let exit = self.exits.iter().find(|(id, _)| *id == source);
                let side = match axis {
                    Axis::X if is_first => Side::Middle,
                    Axis::X => Side::Right,
                    Axis::Y if is_first => exit?.1,
                    Axis::Y => Side::Bottom,
                };
                let on = On::Node(source);
                (run.axis != axis).then_some(Anchor { on, side })
            })
        };
        [Axis::X, Axis::Y].map(|axis| {
            let is_same = axis.get(point) == axis.get(gathered);
            let known = self.anchors[axis as usize].filter(|_| is_same);
            known.or_else(|| beside(axis))
        })
    }
}

// 行き先 1 つ
pub(super) struct Goal {
    // その行き先へ行く線のうち、番号のいちばん小さいもの
    pub edge: usize,
    pub target: u32,
    // 道を探す計算の端。end.at に、入る高さのそろえを入れたもの
    pub to: Point,
    pub end: End,
    // 進む向きのままでは着けないか
    pub back: bool,
}

// 元の項目の線が出る所
pub(super) struct Origin {
    pub source: u32,
    // ここから、丸までの進む向きへ、まっすぐ進める所
    pub exit: Point,
    // ノードの辺から exit までの、決まった道。exit は含まない。ふつうは空で、exit がノードの辺になる
    pub lead: Vec<Point>,
    // 行き先より先にあり、集める線へは逆へ戻って入るか
    pub is_beyond: bool,
}

// 枠と、その中身の端
pub(super) struct Enclosure {
    pub outline: Rect,
    // 中身のいちばん右の辺と、いちばん下の辺
    pub far: [(f64, Anchor); 2],
}

// 枠のない集める線の幅とその奥の限りを決めた物と、その物の手前の端と壁
type Room = (Option<(Gather, Anchor)>, Option<(f64, Wall)>);
// 集める線の奥の限り 1 つ: 進む軸の座標、一緒に動く相手、そこから空ける幅 (決まりのままと、縮めたとき)、送る壁
type Limit = (f64, On, [f64; 2], Wall);

// 集める線が通る高さの範囲。whole は必ず通り、detours は、項目ごとの 2 つの範囲のどちらかを通る
struct Reach {
    whole: [f64; 2],
    detours: Vec<[[f64; 2]; 2]>,
}

impl Reach {
    fn new(whole: [f64; 2], detours: &[[[f64; 2]; 2]]) -> Self {
        Reach {
            whole,
            detours: detours.to_vec(),
        }
    }

    // ふさいでいる物の手前と奥。blocker は、範囲 1 つをふさぐ物の手前と奥
    fn blocked(&self, blocker: impl Fn([f64; 2]) -> Option<[f64; 2]>) -> Option<[f64; 2]> {
        blocker(self.whole).or_else(|| {
            self.detours.iter().find_map(|either| {
                let [one, other] = either.map(&blocker);
                let ([before, after], other) = (one?, other?);
                Some([before.max(other[0]), after.min(other[1])])
            })
        })
    }

    fn outline(&self) -> [f64; 2] {
        let spans = self.detours.iter().flatten();
        spans.fold(self.whole, |[low, high], span| {
            [low.min(span[0]), high.max(span[1])]
        })
    }
}

// 丸 1 つを置く所
pub(super) struct Site<'h> {
    pub hub: &'h Hub,
    // 元の項目から丸までと、丸から行き先までの、進む軸
    pub inn: Axis,
    pub out: Axis,
    pub origins: Vec<Origin>,
    pub goals: Vec<Goal>,
    pub enclosure: Option<Enclosure>,
    // 枠のない集める線の幅と、その奥の限りを決めた物
    pub gather: Option<(Gather, Anchor)>,
    // 奥の限りを決めた物の手前の端と、それを送るときの壁
    goal_wall: Option<(f64, Wall)>,
    // 集める線の続きで、元の項目の全部と行き先の全部に着くための範囲
    reach: Option<Reach>,
    pub point: Point,
    // 同じ枠の中での順 (内側から) と、枠の外で高さを変えるものだけの順
    pub order: usize,
    pub order_outside: usize,
    pub is_alone: bool,
}

impl<'h> Site<'h> {
    pub fn new(ports: &Ports, space: &Space, hub: &'h Hub) -> Option<Site<'h>> {
        let scene = ports.scene;
        let targets: Vec<u32> = hub.lines.iter().map(|line| line.target).collect();
        let mut origins: IndexMap<u32, Origin> = IndexMap::new();
        let mut edges: IndexMap<u32, usize> = IndexMap::new();
        for line in &hub.lines {
            let origin = origin_of(ports, line.source, &targets, hub.inner)?;
            origins.insert(line.source, origin);
            let edge = edges.entry(line.target).or_insert(line.edge);
            *edge = line.edge.min(*edge);
        }
        let enclosure = hub.frame.and_then(|frame| enclosure_of(scene, frame));
        let out = Axis::of(hub.outer);
        let starts: Vec<f64> = origins
            .values()
            .map(|origin| out.get(origin.exit) + EXIT_RUN)
            .collect();
        // 行き先へ向かう線が曲がり始められる、いちばん手前
        let start = match &enclosure {
            Some(enclosure) => sides(out, &enclosure.outline)[1],
            None => starts.iter().copied().reduce(f64::max)?,
        };
        let sources: Vec<u32> = origins.keys().copied().collect();
        let mut goals = goals_from(ports, hub, &edges, &sources, start)?;
        // どの行き先も、いちばん先にある元の項目より手前なら、手前の項目の線は、行き先を通り過ぎてから戻ることになる。
        // 手前の項目だけに合わせて行き先の手前に集め、先にある項目の線だけを戻す
        if enclosure.is_none() && goals.iter().all(|goal| goal.back) {
            let [_, least] = ARROW_RUNS;
            let entries = goals.iter().map(|goal| out.get(goal.to));
            let latest = entries.fold(f64::INFINITY, f64::min) - least + TOLERANCE;
            let before = starts.iter().copied().filter(|start| *start <= latest);
            if let Some(start) = before.reduce(f64::max) {
                let nearer = goals_from(ports, hub, &edges, &sources, start)?;
                let is_ahead = |goal: &Goal| !goal.back && goal.end.is_usual(out);
                if nearer.iter().all(is_ahead) {
                    goals = nearer;
                    for origin in origins.values_mut() {
                        origin.is_beyond = out.get(origin.exit) + EXIT_RUN > start;
                    }
                }
            }
        }
        goals.sort_by_key(|goal| goal.edge);
        let exits = origins.values().map(|origin| &origin.exit);
        let ends = exits.chain(goals.iter().map(|goal| &goal.to));
        let limit = Space::EVERYWHERE[1];
        if !ends.flatten().all(|value| value.abs() < limit) {
            return None;
        }
        let mut site = Site {
            hub,
            inn: Axis::of(hub.inner),
            out,
            origins: origins.into_values().collect(),
            goals,
            enclosure,
            gather: None,
            goal_wall: None,
            reach: None,
            point: [0.0; 2],
            order: 0,
            order_outside: 0,
            is_alone: true,
        };
        if site.enclosure.is_none() {
            (site.gather, site.goal_wall) = site.room_before_goals(scene, false)?;
        }
        site.settle_height();
        site.keep_off_frames(space);
        Some(site)
    }

    // 隣の兄弟の右を下りる線を、並んで走る枠の辺から離す。離せる広さがなければ、辺と、その先にある物の真ん中を下りる
    fn keep_off_frames(&mut self, space: &Space) {
        if self.inn != Axis::Y {
            return;
        }
        let zones = &space.zones;
        for index in 0..self.origins.len() {
            let origin = &self.origins[index];
            let [turn, top] = origin.exit;
            let bottom = self.point[1];
            let beside = origin.lead.last().filter(|from| from[1] == top);
            let Some(&[from, _]) = beside.filter(|_| top < bottom) else {
                continue;
            };
            let run = Run {
                axis: Axis::Y,
                at: turn,
                span: [top, bottom],
            };
            let within = [turn, Space::EVERYWHERE[1]];
            let [_, last] = space.free_span(&run, within, &self.ends_from(origin));
            let kept_around = |at: f64| {
                FRAME_GAPS.into_iter().find_map(|gap| {
                    let [first, until] = zones.room(&Run { at, ..run }, gap);
                    let at = turn.max(first);
                    (at <= until.min(last) + TOLERANCE).then_some(at)
                })
            };
            self.origins[index].exit[0] = kept_around(turn).unwrap_or_else(|| {
                let place = zones.between_sides(&run, [from, last]).max(turn);
                kept_around(place).unwrap_or(place)
            });
        }
        self.settle_height();
    }

    // 集める線より手前にある元の項目
    fn before_gather(&self) -> impl Iterator<Item = &Origin> + Clone {
        self.origins.iter().filter(|origin| !origin.is_beyond)
    }

    // 元の項目の線が、進む軸に直角な向きに広がる範囲
    fn spread(&self) -> [f64; 2] {
        let across = self.inn.other();
        let origins = self.before_gather();
        let heights = origins.map(|origin| across.get(origin.exit));
        heights.fold([f64::INFINITY, f64::NEG_INFINITY], |[low, high], at| {
            [low.min(at), high.max(at)]
        })
    }

    // 枠のない集める線を立ててよい幅。奥の限りは、いちばん手前の行き先か、その行き先だけを囲む枠
    // is_inside なら、枠は見ずに、枠の中の、行き先のすぐ手前までを使う
    fn room_before_goals(&self, scene: &Scene, is_inside: bool) -> Option<Room> {
        let axis = self.inn;
        let exits = self.before_gather().map(|origin| axis.get(origin.exit));
        let exit = exits.reduce(f64::max)? + EXIT_RUN;
        let beyond_frames = self.beyond_source_frames(scene, exit);
        let (side, before, runs) = match axis {
            Axis::X => (Side::Left, GATHER_BEFORE, ARROW_RUNS),
            Axis::Y => (Side::Top, GATHER_BEFORE_DOWN, [GATHER_BEFORE_DOWN_LEAST; 2]),
        };
        let mut limits = self.limits_ahead(scene, before, runs);
        if is_inside {
            limits.retain(|(.., wall)| matches!(wall, Wall::Node(_)));
        }
        // 逆へ戻る行き先は、奥の限りにならない
        let nearest_after = |earliest: [f64; 2]| {
            let ahead = limits
                .iter()
                .filter(|(at, _, runs, _)| at - runs[1] >= earliest[1] - TOLERANCE);
            let nearest = ahead.min_by(|one, other| one.0.total_cmp(&other.0));
            nearest.map(|&nearest| (nearest, earliest))
        };
        // 枠の辺から離すと行き先の手前に立てられないときは、枠の辺を見ない
        let found = nearest_after(beyond_frames).or_else(|| nearest_after([exit; 2]));
        let (nearest, earliest) = match found {
            Some((nearest, earliest)) => (Some(nearest), earliest),
            None => (None, beyond_frames),
        };
        let gather = |at: f64, latest: [f64; 2]| Gather {
            at,
            earliest,
            latest,
        };
        Some(match nearest {
            Some((at, on, runs, wall)) => {
                let latest = runs.map(|run| at - run);
                let wanted = (at - before).max(earliest[0].min(latest[1]));
                let gather = gather(wanted, latest);
                (Some((gather, Anchor { on, side })), Some((at, wall)))
            }
            None => {
                let last = self.origins.last()?;
                let side = match axis {
                    Axis::X => Side::Right,
                    Axis::Y => Side::Bottom,
                };
                let on = On::Node(last.source);
                let gather = gather(earliest[0], [earliest[0]; 2]);
                (Some((gather, Anchor { on, side })), None)
            }
        })
    }

    // 元の項目の出口 exit より奥で、集める線を立ててよいいちばん手前。元の項目だけを囲む枠があれば、その枠の辺からも離す
    fn beyond_source_frames(&self, scene: &Scene, exit: f64) -> [f64; 2] {
        let mut beyond_frames = [exit; 2];
        for (index, frame) in scene.frames.iter().enumerate() {
            let holds = |id: &u32| frame.members.contains(id);
            let is_left = frame.drawn()
                && self.before_gather().any(|origin| holds(&origin.source))
                && !self.goals.iter().any(|goal| holds(&goal.target));
            if let Some(outline) = scene.outlines.get(index).and_then(Option::as_ref)
                && is_left
            {
                let [_, edge] = sides(self.inn, outline);
                for (earliest, gap) in beyond_frames.iter_mut().zip(FRAME_GAPS) {
                    *earliest = earliest.max(edge + gap);
                }
            }
        }
        beyond_frames
    }

    // 集める線の奥の限り: 行き先と、行き先だけを囲む枠。before は、いちばん手前の限りから離したい幅
    fn limits_ahead(&self, scene: &Scene, before: f64, runs: [f64; 2]) -> Vec<Limit> {
        let near = |rect: &Rect| self.inn.get([rect.x, rect.y]);
        let targets = self.goals.iter().filter_map(|goal| {
            let at = near(scene.rect_of(goal.target)?);
            Some((at, On::Node(goal.target), runs, Wall::Node(goal.target)))
        });
        let mut limits: Vec<Limit> = targets.collect();
        let frames = scene.frames.iter().enumerate();
        let frames = frames.filter_map(|(index, frame)| {
            let outline = scene.outlines.get(index)?.as_ref()?;
            let holds = |id: &u32| frame.members.contains(id);
            let is_ahead = frame.drawn()
                && self.goals.iter().any(|goal| holds(&goal.target))
                && !self.before_gather().any(|origin| holds(&origin.source));
            let is_crossed = self.origins.iter().any(|origin| holds(&origin.source));
            let on = frame_on(scene, index)?;
            is_ahead.then_some((near(outline), on, index, is_crossed))
        });
        let mut frames: Vec<(f64, On, usize, bool)> = frames.collect();
        // 内側の枠から見る。戻って入る項目も中にいる枠は、中に集める線が入るなら、奥の限りにしない
        frames.sort_by(|one, other| other.0.total_cmp(&one.0));
        for (edge, on, index, is_crossed) in frames {
            let nearest = limits.iter().map(|limit| limit.0);
            let nearest = nearest.fold(f64::INFINITY, f64::min);
            let has_room = nearest - before >= edge + FRAME_GAPS[0];
            if !(is_crossed && has_room) {
                let least = runs[1].max(FRAME_GAPS[1]);
                limits.push((edge, on, [runs[0], least], Wall::Frame(index)));
            }
        }
        limits
    }

    // 元の項目の線が集める線へ入る範囲の中の、丸の高さ
    fn height_between(&self, [low, high]: [f64; 2]) -> f64 {
        match self.goals.first() {
            // 枠の中と外の向きが同じなら、行き先の高さに近い所で 1 本になる
            Some(goal) if self.inn == self.out => self.inn.other().get(goal.to).max(low).min(high),
            _ => high,
        }
    }

    /// 元の項目の線が集める線へ入る高さから、丸を決め直す。よける道の線は、出た高さと違う所から入る
    pub fn meet_at(&mut self, entries: impl Iterator<Item = f64>) {
        let range = entries.fold([f64::INFINITY, f64::NEG_INFINITY], |[low, high], at| {
            [low.min(at), high.max(at)]
        });
        if range[0] <= range[1] {
            self.point = self
                .inn
                .point(self.inn.get(self.point), self.height_between(range));
        }
    }

    // 丸の場所。枠のあるときの、集める線の場所は order で変わる
    pub fn settle_height(&mut self) {
        let height = self.height_between(self.spread());
        let at = match (&self.gather, &self.enclosure) {
            (Some((gather, _)), _) => gather.at,
            (None, Some(enclosure)) => {
                let beside = if self.is_alone {
                    LONE_GATHER
                } else {
                    LINE_GAP * (self.order + 1) as f64
                };
                enclosure.far[self.inn as usize].0 + beside
            }
            (None, None) => 0.0,
        };
        self.point = self.inn.point(at, height);
    }

    /// 集める線と丸の場所を決める。枠のない集める線は、間にいるノードをよける。
    /// 集める線までまっすぐ行けない元の項目は、よけて別の高さから入るので、範囲に数えない。
    /// 元の項目とふさぐノードの間に立てる幅がなければ、そのノードを送る幅を返す。送っても空かないことがあるので、
    /// 行き先を囲む枠の中になら立てられるときは、そこに立てておく
    pub fn stand(&mut self, ports: &Ports, space: &Space) -> Option<Shortage> {
        let shortage = self.stand_in_room(ports, space)?;
        let outside = (self.gather, self.goal_wall, self.point);
        if let Some((_, Wall::Frame(_))) = self.goal_wall
            && let Some(inside) = self.room_before_goals(ports.scene, true)
        {
            (self.gather, self.goal_wall) = inside;
            if self.stand_in_room(ports, space).is_some() {
                (self.gather, self.goal_wall, self.point) = outside;
            }
        }
        Some(shortage)
    }

    fn stand_in_room(&mut self, ports: &Ports, space: &Space) -> Option<Shortage> {
        self.settle_height();
        let across = self.inn.other();
        let straight = self.before_gather().filter(|origin| {
            let [exit, corner, _] = self.gathered(origin);
            space.all_clear(&[exit, corner], &self.ends_from(origin))
        });
        let heights: Vec<f64> = straight.map(|origin| across.get(origin.exit)).collect();
        self.meet_at(heights.iter().copied());
        self.gather?;
        let height = across.get(self.point);
        let low = heights.iter().copied().fold(height, f64::min);
        let high = heights.iter().copied().fold(height, f64::max);
        let detours = self.detours(space, height);
        let to_goals = self.span_to_goals([low, high]);
        // よけて入る項目が丸まで着け、行き先の高さへも集める線の続きで行ける所から選ぶ
        let wanted = [
            Reach::new(to_goals, &detours),
            Reach::new([low, high], &detours),
            Reach::new(to_goals, &[]),
            Reach::new([low, high], &[]),
        ];
        let place = |reach: &Reach| self.clear_gather(space, reach);
        let at = wanted.iter().find_map(|reach| place(reach).ok());
        let [all, .., least] = wanted;
        let Some(at) = at else {
            return self.shortage(ports, place(&least).err()?, &least);
        };
        self.reach = Some(all);
        if let Some((gather, _)) = &mut self.gather {
            gather.at = at;
            self.point = self.inn.point(at, height);
        }
        None
    }

    // 集める線までまっすぐ行けない元の項目が、よけて入る 2 つの高さから、丸の高さまで
    fn detours(&self, space: &Space, height: f64) -> Vec<[[f64; 2]; 2]> {
        let across = self.inn.other();
        let origins = self.before_gather().filter(|origin| {
            let [exit, corner, _] = self.gathered(origin);
            !space.all_clear(&[exit, corner], &self.ends_from(origin))
        });
        let heights = origins.map(|origin| {
            let from = across.get(origin.exit);
            self.free_heights(space, origin, from)
        });
        heights
            .map(|heights| heights.map(|at| [at.min(height), at.max(height)]))
            .collect()
    }

    /// 元の項目の線が集める線へ入れる高さ。from の両側の、いちばん近い空き
    pub fn free_heights(&self, space: &Space, origin: &Origin, from: f64) -> [f64; 2] {
        let [start, gather] = [origin.exit, self.point].map(|point| self.inn.get(point));
        let first = start + EXIT_RUN;
        let ends = self.ends_from(origin);
        [0, 1].map(|side| {
            let mut at = from;
            loop {
                let run = Run {
                    axis: self.inn,
                    at,
                    span: [first.min(gather), first.max(gather)],
                };
                match space.blocker(&run, &ends) {
                    Some(range) => at = range[side],
                    None => return at,
                }
            }
        })
    }

    // 集める線の範囲を、逆へ戻らずに着ける行き先の高さまで広げたもの
    fn span_to_goals(&self, span: [f64; 2]) -> [f64; 2] {
        let is_ahead =
            |goal: &&Goal| self.inn == self.out && !goal.back && goal.end.is_usual(self.out);
        let goals = self.goals.iter().filter(is_ahead);
        let heights = goals.map(|goal| self.inn.other().get(goal.to));
        heights.fold(span, |[low, high], at| [low.min(at), high.max(at)])
    }

    // 集める線を、決まった幅の中の空いている所へ、奥へよけ、だめなら手前へよけて立てる。
    // 空いていなければ、手前へよけていって、元の項目に近すぎるようになった所
    fn clear_gather(&self, space: &Space, reach: &Reach) -> Result<f64, f64> {
        let Some((gather, _)) = &self.gather else {
            return Err(f64::NAN);
        };
        let ends = self.ends_to(&self.goals[0]);
        let blocked = |at: f64| {
            let axis = self.inn.other();
            reach.blocked(|span| space.blocker(&Run { axis, at, span }, &ends))
        };
        let latest = gather.latest[1].max(gather.at);
        let mut at = gather.at;
        while at <= latest + TOLERANCE {
            match blocked(at) {
                Some([_, after]) => at = after,
                None => return Ok(at),
            }
        }
        let mut at = gather.at;
        while at >= gather.earliest[1] - TOLERANCE {
            match blocked(at) {
                Some([before, _]) => at = before,
                None => return Ok(at),
            }
        }
        Err(at)
    }

    /// 集める線は立てたものの、着けない項目か行き先があったときの、足りない幅
    pub fn shortage_left(&self, ports: &Ports, space: &Space) -> Option<Shortage> {
        let reach = self.reach.as_ref()?;
        let first = self.clear_gather(space, reach).err()?;
        self.shortage(ports, first, reach)
    }

    // 集める線を立てる幅の足りない分。まず、ふさぐノードを奥へ送り、その手前に立てる。元の項目も一緒に動くなどで空かなければ、
    // 行き先を、ふさぐノードの先へ送る。ふさぐノードの手前の限りが first
    fn shortage(&self, ports: &Ports, first: f64, reach: &Reach) -> Option<Shortage> {
        let across = self.inn.other();
        let [room, _] = room_around(self.inn);
        let [low, high] = reach.outline();
        let mut nodes = ports.scene.nodes.iter();
        let blocker = nodes.find(|(_, placed)| {
            let [near, _] = sides(self.inn, &placed.rect);
            let [from, until] = sides(across, &placed.rect);
            (near - room - first).abs() <= TOLERANCE && from < high && low < until
        });
        let (gather, _) = self.gather.as_ref()?;
        let blocker = blocker.map(|(&id, _)| (Wall::Node(id), gather.earliest[1] - first));
        let [wall, otherwise] = match (blocker, self.goal_beyond(ports, gather.at, reach)) {
            (None, beyond) => [beyond, None],
            walls => [walls.0, walls.1],
        };
        let (wall, missing) = wall?;
        Some(Shortage {
            direction: self.inn.direction(),
            wall,
            starts: self.origins.iter().map(|origin| origin.source).collect(),
            missing,
            otherwise,
        })
    }

    // 行き先を、at から先で集める線をふさぐノードの奥へ、親と子の間隔だけ空けて送る幅
    fn goal_beyond(&self, ports: &Ports, at: f64, reach: &Reach) -> Option<(Wall, f64)> {
        let (edge, wall) = self.goal_wall?;
        let scene = ports.scene;
        let moves = |id: u32| match wall {
            Wall::Frame(frame) => scene.frames[frame].members.contains(&id),
            Wall::Node(goal) => {
                let parent_of = |id: &u32| scene.graph.layout_parent.get(id).copied();
                std::iter::successors(Some(id), parent_of).any(|id| id == goal)
            }
        };
        let [before, after] = room_around(self.inn);
        let [above, below] = room_around(self.inn.other());
        // ノードのまわりの空きのぶん、線のほうを広げて見る
        let blocker = |at: f64, span: [f64; 2]| {
            let along = [at - after + TOLERANCE, at + before - TOLERANCE];
            let level = [span[0] - below + TOLERANCE, span[1] + above - TOLERANCE];
            let near = match self.inn {
                Axis::X => Extent::between(along, level),
                Axis::Y => Extent::between(level, along),
            };
            let nodes = ports.nodes_near(self.goals[0].target, near);
            let nodes = nodes.filter(|(id, _)| !moves(*id));
            let ends = nodes.map(|(_, rect)| sides(self.inn, rect)[1] + after);
            ends.reduce(f64::max)
                .filter(|end| *end > at)
                .map(|end| [at, end])
        };
        let mut end = at;
        while let Some([_, beyond]) = reach.blocked(|span| blocker(end, span)) {
            end = beyond;
        }
        let spacing = spacing_depth(self.inn.direction(), scene.options);
        (end > at).then_some((wall, end - after + spacing - edge))
    }

    pub fn ends_from(&self, origin: &Origin) -> Ends {
        Ends {
            source: origin.source,
            target: self.goals[0].target,
            at: self.goals[0].to,
            leaves: origin.lead.is_empty().then_some(Heading::ahead(self.inn)),
            enters: self.goals[0].end.at_node(),
        }
    }

    /// 元の項目の exit から集める線までまっすぐ行き、丸へ
    pub fn gathered(&self, origin: &Origin) -> [Point; 3] {
        let height = self.inn.other().get(origin.exit);
        let corner = self.inn.point(self.inn.get(self.point), height);
        [origin.exit, corner, self.point]
    }

    pub fn ends_to(&self, goal: &Goal) -> Ends {
        Ends {
            source: self.origins[0].source,
            target: goal.target,
            at: goal.to,
            leaves: None,
            enters: goal.end.at_node(),
        }
    }

    // 丸から行き先まで。丸の先は、すぐ曲がってよい
    pub fn course(&self, goal: &Goal, from: Point, bundle: u32) -> Course {
        let [_, least] = ARROW_RUNS;
        let is_past = self.out.get(goal.to) - least < self.out.get(from) - TOLERANCE;
        Course {
            bundle,
            ends: self.ends_to(goal),
            from,
            to: goal.to,
            axis: self.out,
            start: Heading::ahead(self.out),
            end: goal.end.heading,
            exit_run: 0.0,
            entry_runs: if goal.end.link.is_empty() {
                ARROW_RUNS
            } else {
                [0.0; 2]
            },
            can_go_back: goal.back || (goal.end.is_usual(self.out) && is_past),
            within: goal.end.within(from),
            gate: goal.end.gate(),
        }
    }

    // 丸の高さのまま行き先へ入れるかを試す道。枠の中で行き先の高さへ寄せるものは、どの高さでも入れるので試さない
    // can_move なら、丸を元の項目の高さへ移してみる
    pub fn straight_to(&self, space: &Space, goal: &Goal, can_move: bool) -> Option<Course> {
        let is_usual = self.inn == self.out && goal.end.is_usual(self.out);
        let from = if can_move {
            self.level_with_origin(space, goal)
        } else {
            self.point
        };
        is_usual.then(|| self.course(goal, from, 0))
    }

    // 丸を、行き先の高さとわずかに違う元の項目の高さへ移した所。そういう項目がなければ、いまの丸。
    // 移さないと、その項目の線は、集める線の上で少しだけ折れて進む
    fn level_with_origin(&self, space: &Space, goal: &Goal) -> Point {
        let across = self.inn.other();
        let step_of = |point: Point| (across.get(point) - across.get(goal.to)).abs();
        let near = self.before_gather().filter(|origin| {
            let [exit, corner, _] = self.gathered(origin);
            step_of(exit) < STEP_LEFT && space.all_clear(&[exit, corner], &self.ends_from(origin))
        });
        near.map(|origin| self.gathered(origin)[1])
            .min_by(|&one, &other| step_of(one).total_cmp(&step_of(other)))
            .unwrap_or(self.point)
    }

    // ---- 枠との関係 ----

    // 枠の中で、行き先の高さまで寄せられるか。枠がなければ、いつでも寄せられる
    pub fn is_level_with_frame(&self, goal: &Goal) -> bool {
        self.enclosure.as_ref().is_none_or(|enclosure| {
            let [low, high] = sides(self.out.other(), &enclosure.outline);
            let height = self.out.other().get(goal.to);
            let [_, least] = FRAME_GAPS;
            low + least <= height && height <= high - least
        })
    }

    // 集める線から、いちばん遠い行き先の高さまで
    pub fn farthest_goal(&self) -> f64 {
        let across = self.out.other();
        let from = if self.inn == self.out {
            across.get(self.point)
        } else {
            let far = self.enclosure.as_ref().map(|enclosure| &enclosure.far);
            far.map_or(0.0, |far| far[self.inn as usize].0 + LONE_GATHER)
        };
        let heights = self.goals.iter().map(|goal| across.get(goal.to));
        heights
            .map(|height| (height - from).abs())
            .fold(0.0, f64::max)
    }

    // 行き先の高さへ寄せる線の場所。枠の中と外の向きが同じか、枠がなければ、集める線の続き
    pub fn turning_at(&self) -> f64 {
        match &self.enclosure {
            Some(enclosure) if self.inn != self.out => {
                enclosure.far[self.out as usize].0 + LINE_GAP * (self.order + 1) as f64
            }
            _ => self.out.get(self.point),
        }
    }

    pub fn placed(&self, ports: &Ports) -> PlacedHub {
        let across = self.inn.other();
        let height = across.get(self.point);
        // 丸と同じ高さから来る項目があれば、丸はその線の上に居続ける
        let level = self
            .origins
            .iter()
            .rev()
            .find(|origin| origin.lead.is_empty() && across.get(origin.exit) == height);
        let across_anchor = match (level, self.goals.first()) {
            (Some(origin), _) => {
                let side = match self.inn {
                    Axis::X => exit_level(ports, origin.source),
                    Axis::Y => Side::Middle,
                };
                let on = On::Node(origin.source);
                Some(Anchor { on, side })
            }
            (None, Some(goal)) => {
                let side = match self.out {
                    Axis::X => Side::Title,
                    Axis::Y => Side::Middle,
                };
                let on = On::Node(goal.target);
                Some(Anchor { on, side })
            }
            (None, None) => None,
        };
        let far = self.enclosure.as_ref().map(|enclosure| &enclosure.far);
        let along_anchor = match (&self.gather, far) {
            (Some((_, anchor)), _) => Some(*anchor),
            (None, far) => far.map(|far| far[self.inn as usize].1),
        };
        let mut anchors = [across_anchor; 2];
        anchors[self.inn as usize] = along_anchor;
        let turn = far.filter(|_| self.inn != self.out).map(|far| {
            (
                self.out.other(),
                self.turning_at(),
                far[self.out as usize].1,
            )
        });
        let sources = self.origins.iter().map(|origin| origin.source);
        PlacedHub {
            aggregates: self.hub.aggregates.clone(),
            lines: self.hub.lines.clone(),
            point: self.point,
            anchors,
            moves_along: self
                .gather
                .filter(|(gather, _)| gather.at == self.inn.get(self.point))
                .map(|_| self.inn),
            turn,
            exits: sources
                .map(|source| (source, exit_level(ports, source)))
                .collect(),
        }
    }
}

// 行き先ごとの、線が着く所。start は、行き先へ向かう線が曲がり始められる、いちばん手前
fn goals_from(
    ports: &Ports,
    hub: &Hub,
    edges: &IndexMap<u32, usize>,
    sources: &[u32],
    start: f64,
) -> Option<Vec<Goal>> {
    let out = Axis::of(hub.outer);
    let goals = edges.iter().map(|(&target, &edge)| {
        let to = ports.entry_of(target, hub.outer, true)?;
        let [_, least] = ARROW_RUNS;
        let back = out.get(to) - least < start - TOLERANCE;
        let flow = if back {
            flow_back(ports, sources, target, hub.outer)
        } else {
            Flow::Ahead
        };
        let end = entry_side(ports, target, hub.outer, flow)?;
        Some(Goal {
            edge,
            target,
            to: end.at,
            end,
            back,
        })
    });
    goals.collect()
}

// 元の項目の線が、進む向きへまっすぐ進めるようになるまで。隣の兄弟でふさがれている子は、横へ出てから進む
fn origin_of(ports: &Ports, source: u32, targets: &[u32], direction: Direction) -> Option<Origin> {
    let End {
        at, heading, link, ..
    } = exit_side(ports, source, targets, direction, Flow::Ahead)?;
    let axis = Axis::of(direction);
    if direction == Direction::Tb && heading.axis != axis {
        // 右へ出たあと、下の兄弟の右を下りる
        let beside = right_of_column(ports, source)?;
        let turn = (at[0] + EXIT_RUN).max(beside + NODE_SIDE);
        return Some(Origin {
            source,
            exit: [turn, at[1]],
            lead: vec![at],
            is_beyond: false,
        });
    }
    Some(Origin {
        source,
        exit: at,
        lead: link,
        is_beyond: false,
    })
}

// 横へ出る線の高さと一緒に動く辺。詳細を開いたノードには下線がない
fn exit_level(ports: &Ports, source: u32) -> Side {
    if ports.shows_details(source) {
        Side::Title
    } else {
        Side::Bottom
    }
}

// 枠の矩形と、中身 (メンバーと、内側の描く枠) の右と下の端
fn enclosure_of(scene: &Scene, frame: usize) -> Option<Enclosure> {
    let outline = scene.outlines.get(frame).copied().flatten()?;
    let members = &scene.frames.get(frame)?.members;
    let nodes = members
        .iter()
        .filter_map(|&id| Some((*scene.rect_of(id)?, On::Node(id))));
    let range = scene.ranges.range_of_frame(frame);
    let inner = range.map(|range| scene.ranges.nested_frames(scene.frames, range));
    let frames = inner.into_iter().flatten().filter_map(|index| {
        Some((
            scene.outlines.get(index).copied().flatten()?,
            frame_on(scene, index)?,
        ))
    });
    let content: Vec<(Rect, On)> = nodes.chain(frames).collect();
    let farthest = |edge: fn(&Rect) -> f64, side: Side| {
        let edges = content.iter().map(|(rect, on)| (edge(rect), *on));
        let far = edges.reduce(|far, other| if other.0 > far.0 { other } else { far });
        far.map(|(at, on)| (at, Anchor { on, side }))
    };
    let far = [
        farthest(right, Side::Right)?,
        farthest(bottom, Side::Bottom)?,
    ];
    let edges = [outline.x, outline.y, right(&outline), bottom(&outline)];
    let is_finite = edges.iter().chain([&far[0].0, &far[1].0]);
    is_finite
        .into_iter()
        .all(|edge| edge.is_finite())
        .then_some(Enclosure { outline, far })
}

// 線がノードのまわりに空ける幅。axis に沿った手前と奥
fn room_around(axis: Axis) -> [f64; 2] {
    match axis {
        Axis::X => [NODE_SIDE; 2],
        Axis::Y => [NODE_ABOVE, NODE_BELOW],
    }
}

fn frame_on(scene: &Scene, frame: usize) -> Option<On> {
    let &member = scene.frames.get(frame)?.members.iter().min()?;
    let &group = scene.group_of_frame.get(frame)?;
    Some(On::Frame { group, member })
}

// 矩形の、axis に沿った始まりと終わりの辺
pub(super) fn sides(axis: Axis, rect: &Rect) -> [f64; 2] {
    match axis {
        Axis::X => [rect.x, right(rect)],
        Axis::Y => [rect.y, bottom(rect)],
    }
}
