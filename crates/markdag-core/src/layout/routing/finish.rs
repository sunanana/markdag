// 道が全部決まったあとの仕上げ: 色を変える点、動きの間に線と一緒に動く相手、枠のラベルをずらす幅、線を含めた図の範囲。
// 決まった点の列と矩形だけから読み取り、点の列は変えない。道をどう決めたかは知らない。

use indexmap::IndexMap;

use super::numbers::{CHILD_RUN, FRAME_GAP, LABEL_GAP, LABEL_INSET};
use super::ports::{Ports, has_arrow};
use super::quick_map::{QuickMap, QuickSet};
use super::scene::Scene;
use super::space::{Axis, Run, place_key, runs_of};
use super::tree_lines::fork_before;
use super::{Anchor, LabelShift, On, RoutedJoin, RoutedLine, Side, Split};
use crate::layout::frames::{Frame, LABEL_HEIGHT};
use crate::layout::layout::bounds_of;
use crate::layout::project::VisibleEdgeKind;
use crate::layout::ranges::{bottom, right};
use crate::types::{Direction, Rect};

// 角を丸める半径。短い線分では、その半分まで
const CORNER: f64 = 6.0;

/// 線に、色を変える点と、一緒に動く相手を入れる
pub(super) fn add_motion(ports: &Ports, joins: &[RoutedJoin], lines: &mut [RoutedLine]) {
    let links: Vec<Option<Link>> = lines
        .iter()
        .map(|line| link_of(ports.scene, line))
        .collect();
    let forks = Forks::new(ports, lines, &links);
    let mut walls = Walls::new(ports.scene);
    walls.gather(lines);
    let join_of = joins_of(joins);
    for (index, (line, link)) in lines.iter_mut().zip(&links).enumerate() {
        let Some(link) = link else { continue };
        let fork = forks.of(line, link);
        line.split = fork.and_then(|fork| split_of(&line.points, fork));
        let motion = Motion {
            ports,
            walls: &walls,
            forks: &forks,
            link,
            join: join_of.get(&index).copied(),
        };
        line.anchors = motion.runs(line);
        line.start_anchors = motion.start(line);
        line.end_anchors = motion.end(line);
    }
}

// 線の両端と種類
struct Link {
    source: u32,
    target: u32,
    kind: VisibleEdgeKind,
}

fn link_of(scene: &Scene, line: &RoutedLine) -> Option<Link> {
    let (source, target, kind) = match (line.edge, line.extra) {
        (Some(index), _) => {
            let edge = scene.graph.edges.get(index)?;
            (edge.source, edge.target, edge.kind)
        }
        (None, Some(index)) => {
            let extra = scene.extra_lines.get(index)?;
            (extra.source, extra.target, extra.kind)
        }
        (None, None) => return None,
    };
    Some(Link {
        source,
        target,
        kind,
    })
}

// ---- 色を変える点 ----

// 色を親から子へ変える所。最後の角の丸めの始まりで、角のない線は、兄弟の線が分かれる所。
// ほかの線と一緒に出ない線は、始めから子の色
fn split_of(points: &[[f64; 2]], fork: Fork) -> Option<Split> {
    if !fork.is_shared {
        return Some(Split {
            segment: 0,
            length: 0.0,
        });
    }
    let runs: Vec<Run> = runs_of(points).collect();
    Some(match runs.as_slice() {
        [] => return None,
        [only] => {
            let start = only.axis.get(points[0]);
            Split {
                segment: 0,
                length: (fork.at - start).abs().min(only.length()),
            }
        }
        [.., before, last] => {
            let radius = CORNER.min(before.length() / 2.0).min(last.length() / 2.0);
            Split {
                segment: runs.len() - 2,
                length: before.length() - radius,
            }
        }
    })
}

// ツリーの線の分かれ目
#[derive(Clone, Copy)]
struct Fork {
    // 進む軸の座標
    at: f64,
    // 望む場所を決めた物。いちばん手前の子か、その子を囲む枠
    owner: Option<Anchor>,
    // 兄弟の線か、親から出る矢印と、一緒に出るか
    is_shared: bool,
}

// 出口の点と始めの線分の軸が同じツリーの線を、1 つの家族とみなす
type Family = (u32, [u64; 2], Axis);

struct Forks {
    of_family: IndexMap<Family, Fork>,
    // 分かれ目の線の場所 → 望む場所を決めた物。矢印も、同じまとまりなら分かれ目の線の上を通る
    owner_of: QuickMap<Lane, Anchor>,
}

impl Forks {
    fn new(ports: &Ports, lines: &[RoutedLine], links: &[Option<Link>]) -> Forks {
        let mut children: IndexMap<Family, Vec<(&RoutedLine, &Link)>> = IndexMap::new();
        let mut arrows: QuickSet<Family> = QuickSet::default();
        for (line, link) in lines.iter().zip(links) {
            if let Some(link) = link
                && let Some(family) = family_of(line)
            {
                if link.kind == VisibleEdgeKind::Tree {
                    children.entry(family).or_default().push((line, link));
                } else {
                    arrows.insert(family);
                }
            }
        }
        let forks = children.into_iter().map(|(family, lines)| {
            let axis = family.2;
            let start = axis.get(lines[0].0.points[0]);
            // 角のある線があれば、いちばん手前の角が分かれ目になっている
            let corner = lines
                .iter()
                .filter(|(line, _)| line.points.len() > 2 && !line.back)
                .map(|(line, _)| axis.get(line.points[1]))
                .reduce(f64::min);
            // 全部がまっすぐなら、分かれ目の線を立てるはずの所。子が 1 つなら分かれる所がないので、出口
            let parted = lines.iter().filter(|_| lines.len() > 1);
            let ahead = parted.filter_map(|(_, link)| {
                let (at, anchor) = first_edge_ahead(ports, link, axis, start)?;
                let is_frame = matches!(anchor.on, On::Frame { .. });
                Some(at - if is_frame { FRAME_GAP } else { CHILD_RUN })
            });
            let wanted = ahead.reduce(f64::min);
            let at = corner
                .or_else(|| wanted.map(|wanted| fork_before(start, wanted, wanted)))
                .unwrap_or(start);
            let targets = lines.iter().map(|(_, link)| link);
            let owner = targets
                .filter_map(|link| first_edge_ahead(ports, link, axis, at))
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .map(|(_, anchor)| anchor);
            let is_shared = lines.len() > 1 || arrows.contains(&family);
            let fork = Fork {
                at,
                owner,
                is_shared,
            };
            (family, fork)
        });
        let of_family: IndexMap<Family, Fork> = forks.collect();
        // 同じ所に 2 つの家族の分かれ目があれば、先のほう
        let mut owner_of = QuickMap::default();
        for (&(bundle, _, axis), fork) in &of_family {
            if let Some(owner) = fork.owner {
                let lane = (bundle, axis.other(), place_key(fork.at));
                owner_of.entry(lane).or_insert(owner);
            }
        }
        Forks {
            owner_of,
            of_family,
        }
    }

    // ツリーの線だけが持つ
    fn of(&self, line: &RoutedLine, link: &Link) -> Option<Fork> {
        let is_tree = link.kind == VisibleEdgeKind::Tree;
        let family = is_tree.then(|| family_of(line)).flatten()?;
        self.of_family.get(&family).copied()
    }
}

fn family_of(line: &RoutedLine) -> Option<Family> {
    let start = *line.points.first()?;
    let first = runs_of(&line.points).next()?;
    Some((line.bundle, start.map(place_key), first.axis))
}

// 分かれ目から子へ進むときに、最初に越える辺。子を囲む枠のうち親を囲まないものか、子そのもの
fn first_edge_ahead(ports: &Ports, link: &Link, axis: Axis, from: f64) -> Option<(f64, Anchor)> {
    let scene = ports.scene;
    let near = |rect: &Rect| match axis {
        Axis::X => (rect.x, Side::Left),
        Axis::Y => (rect.y, Side::Top),
    };
    let (at, side) = near(scene.rect_of(link.target)?);
    let node = Anchor {
        on: On::Node(link.target),
        side,
    };
    let mut frames = ports.nests.entered(link.source, link.target);
    frames.retain(|nest| scene.frames[nest.frame].drawn() && near(nest.outline).0 >= from);
    // 同じ所にあれば、並びの先の枠
    frames.sort_by_key(|nest| nest.frame);
    let first = frames
        .iter()
        .map(|nest| (near(nest.outline), nest.frame))
        .min_by(|a, b| a.0.0.total_cmp(&b.0.0));
    let frame = first.and_then(|((at, side), index)| {
        let &group = scene.group_of_frame.get(index)?;
        let &member = scene.frames[index].members.iter().min()?;
        let on = On::Frame { group, member };
        Some((at, Anchor { on, side }))
    });
    frame
        .into_iter()
        .chain([(at, node)])
        .filter(|&(at, _)| at >= from)
        .min_by(|a, b| a.0.total_cmp(&b.0))
}

// ---- 一緒に動く相手 ----

struct Motion<'m, 's> {
    ports: &'m Ports<'s>,
    walls: &'m Walls,
    forks: &'m Forks,
    link: &'m Link,
    // この線が通る集約点の番号
    join: Option<usize>,
}

impl Motion<'_, '_> {
    fn runs(&self, line: &RoutedLine) -> Vec<Option<Anchor>> {
        let count = line.points.len().saturating_sub(1);
        runs_of(&line.points)
            .enumerate()
            .map(|(place, run)| {
                if place == 0 {
                    return Some(self.leaving(&run));
                }
                if let (Some(join), Some(at)) = (self.join, line.join_at)
                    && (place == at || place + 1 == at)
                {
                    return Some(Anchor {
                        on: On::Join(join),
                        side: Side::Middle,
                    });
                }
                if place + 1 == count {
                    return Some(self.arriving(&run));
                }
                Some(self.between(&run, line.bundle))
            })
            .collect()
    }

    // 始めの線分。横なら下線か題の高さ、縦ならノードの真ん中
    fn leaving(&self, run: &Run) -> Anchor {
        let side = match run.axis {
            Axis::X => self.level_of(self.link.source, false),
            Axis::Y => Side::Middle,
        };
        on_node(self.link.source, side)
    }

    // 終わりの線分
    fn arriving(&self, run: &Run) -> Anchor {
        let side = match run.axis {
            Axis::X => self.level_of(self.link.target, has_arrow(self.link.kind)),
            Axis::Y => Side::Middle,
        };
        on_node(self.link.target, side)
    }

    // 横から出入りする線の高さを決める所。詳細を開いたノードには下線がない
    fn level_of(&self, id: u32, arrow: bool) -> Side {
        if arrow || self.ports.shows_details(id) {
            Side::Title
        } else {
            Side::Bottom
        }
    }

    // 途中の線分。向かい合う物がなければ、始点のノードの、線が出る側の辺と動く (まとまりの線は、どれも始点が同じ)
    fn between(&self, run: &Run, bundle: u32) -> Anchor {
        let fork = self.forks.owner_of.get(&lane_of(bundle, run)).copied();
        self.entry_beside(run)
            .or(fork)
            .or_else(|| self.walls.nearest(bundle, run))
            .unwrap_or_else(|| {
                let side = match run.axis {
                    Axis::X => Side::Bottom,
                    Axis::Y => Side::Right,
                };
                on_node(self.link.source, side)
            })
    }

    // 向きを書いた枠の中の分かれ目の線が沿う辺。上から下の枠なら上、左から右の枠なら左
    fn entry_beside(&self, run: &Run) -> Option<Anchor> {
        let scene = self.ports.scene;
        let is_tree = self.link.kind == VisibleEdgeKind::Tree;
        let mut entries = scene.frame_entries.iter().filter(|entry| {
            is_tree && entry.parent == self.link.source && entry.roots.contains(&self.link.target)
        });
        entries.find_map(|entry| {
            let (axis, side) = match entry.direction {
                Direction::Lr => (Axis::Y, Side::Left),
                Direction::Tb => (Axis::X, Side::Top),
            };
            let on = On::Frame {
                group: entry.group,
                member: entry.member,
            };
            let (_, outline, _) = drawn_frames(scene).find(|(_, _, frame)| *frame == on)?;
            let [from, to] = sides(axis.other(), outline);
            (run.axis == axis && from <= run.at && run.at <= to).then_some(Anchor { on, side })
        })
    }

    // 始点の [x, y]
    fn start(&self, line: &RoutedLine) -> [Option<Anchor>; 2] {
        let id = self.link.source;
        self.end_point(line.points.first(), runs_of(&line.points).next(), id, false)
    }

    // 行き先の [x, y]
    fn end(&self, line: &RoutedLine) -> [Option<Anchor>; 2] {
        let arrow = has_arrow(self.link.kind);
        let last = line.points.windows(2).last();
        let run = last.map(|pair| Run::between(pair[0], pair[1]));
        self.end_point(line.points.last(), run, self.link.target, arrow)
    }

    // 横の線分の端は、左右の近いほうの辺と、線の高さ。縦の線分の端は、真ん中と、上下の近いほうの辺
    fn end_point(
        &self,
        point: Option<&[f64; 2]>,
        run: Option<Run>,
        id: u32,
        arrow: bool,
    ) -> [Option<Anchor>; 2] {
        let (Some(&[x, y]), Some(run), Some(rect)) = (point, run, self.ports.scene.rect_of(id))
        else {
            return [None; 2];
        };
        let nearer = |at: f64, [low, high]: [f64; 2], sides: [Side; 2]| {
            let is_high = (at - high).abs() < (at - low).abs();
            sides[usize::from(is_high)]
        };
        let sides = match run.axis {
            Axis::X => [
                nearer(x, sides(Axis::X, rect), [Side::Left, Side::Right]),
                self.level_of(id, arrow),
            ],
            Axis::Y => [
                Side::Middle,
                nearer(y, sides(Axis::Y, rect), [Side::Top, Side::Bottom]),
            ],
        };
        sides.map(|side| Some(on_node(id, side)))
    }
}

fn on_node(id: u32, side: Side) -> Anchor {
    Anchor {
        on: On::Node(id),
        side,
    }
}

// 線の番号 → その線が通る集約点の番号
fn joins_of(joins: &[RoutedJoin]) -> QuickMap<usize, usize> {
    let through = joins.iter().enumerate().flat_map(|(index, join)| {
        let lines = join.lines_in.iter().chain(&join.lines_out);
        lines.map(move |&line| (line, index))
    });
    through.collect()
}

// ---- 近くの辺 ----

// ノードと枠の辺 1 本
struct Wall {
    at: f64,
    span: [f64; 2],
    anchor: Anchor,
}

// 線のまとまりと、線分の軸と、動かないほうの座標
type Lane = (u32, Axis, u64);

struct Walls {
    // 横の辺と縦の辺 (Axis の順)。場所の小さい順
    along: [Vec<Wall>; 2],
    // 同じ所を通る線分の範囲。重なるか触れるものは 1 つにつなぐ
    lanes: QuickMap<Lane, Vec<[f64; 2]>>,
}

impl Walls {
    fn new(scene: &Scene) -> Walls {
        let mut along = [Vec::new(), Vec::new()];
        let nodes = scene.nodes.iter();
        let nodes = nodes
            .filter(|(id, _)| scene.hidden_root != Some(**id))
            .map(|(&id, placed)| (&placed.rect, On::Node(id)));
        let frames = drawn_frames(scene).map(|(_, outline, on)| (outline, on));
        for (rect, on) in nodes.chain(frames) {
            let [left, right] = sides(Axis::X, rect);
            let [top, bottom] = sides(Axis::Y, rect);
            if ![left, right, top, bottom]
                .iter()
                .all(|edge| edge.is_finite())
            {
                continue;
            }
            let sides = [
                (Axis::X, top, Side::Top),
                (Axis::X, bottom, Side::Bottom),
                (Axis::Y, left, Side::Left),
                (Axis::Y, right, Side::Right),
            ];
            for (axis, at, side) in sides {
                let span = match axis {
                    Axis::X => [left, right],
                    Axis::Y => [top, bottom],
                };
                along[axis as usize].push(Wall {
                    at,
                    span,
                    anchor: Anchor { on, side },
                });
            }
        }
        for walls in &mut along {
            walls.sort_by(|a, b| a.at.total_cmp(&b.at));
        }
        Walls {
            along,
            lanes: QuickMap::default(),
        }
    }

    // 同じ所を通る線分が同じ相手と動くように、まとまりごとの続きをまとめておく
    fn gather(&mut self, lines: &[RoutedLine]) {
        for line in lines {
            for run in runs_of(&line.points) {
                let spans = self.lanes.entry(lane_of(line.bundle, &run)).or_default();
                let mut joined = run.span;
                spans.retain(|span| {
                    let apart = span[1] < joined[0] || joined[1] < span[0];
                    if !apart {
                        joined = [span[0].min(joined[0]), span[1].max(joined[1])];
                    }
                    apart
                });
                spans.push(joined);
            }
        }
    }

    // 線分 (まとまりの続きを含む) に向かい合う辺のうち、いちばん近いもの。同じ近さなら手前
    fn nearest(&self, bundle: u32, run: &Run) -> Option<Anchor> {
        let lanes = self.lanes.get(&lane_of(bundle, run)).into_iter().flatten();
        let mut lanes = lanes.filter(|span| span[0] <= run.span[0] && run.span[1] <= span[1]);
        let [low, high] = lanes.next().copied().unwrap_or(run.span);
        let walls = &self.along[run.axis as usize];
        let faces = |wall: &&Wall| wall.span[0] < high && low < wall.span[1];
        let split = walls.partition_point(|wall| wall.at < run.at);
        let before = walls[..split].iter().rev().find(faces);
        let after = walls[split..].iter().find(faces);
        let nearest = match (before, after) {
            (Some(before), Some(after)) if after.at - run.at < run.at - before.at => after,
            (Some(before), _) => before,
            (None, after) => after?,
        };
        Some(nearest.anchor)
    }
}

fn lane_of(bundle: u32, run: &Run) -> Lane {
    (bundle, run.axis, place_key(run.at))
}

// ---- 枠のラベルと図の範囲 ----

/// 枠のラベルの行を縦に横切って、その枠へ入ってくる線があれば、ラベルをその右へずらす。右がほかの線かノードでふさがっているか、
/// ラベルの半分より多くが枠の外へ出るなら、左へ。ほかの線はラベルのほうをよけて通るので、よけない。ずらす枠だけを返す
pub(super) fn label_shifts(ports: &Ports, lines: &[RoutedLine]) -> Vec<LabelShift> {
    let scene = ports.scene;
    if scene.measured.labels.is_empty() {
        return Vec::new();
    }
    let runs = lines.iter().enumerate();
    let runs = runs.flat_map(|(index, line)| runs_of(&line.points).map(move |run| (index, run)));
    let (mut uprights, levels): (Vec<_>, Vec<_>) = runs.partition(|(_, run)| run.axis == Axis::Y);
    uprights.sort_by(|(_, a), (_, b)| a.at.total_cmp(&b.at));
    let shifts = drawn_frames(scene).filter_map(|(frame, outline, on)| {
        let On::Frame { group, member } = on else {
            return None;
        };
        let &width = scene.measured.labels.get(&group)?;
        let row = [outline.y - LABEL_HEIGHT, outline.y];
        let is_met = |[from, until]: [f64; 2], [low, high]: [f64; 2]| from < high && low < until;
        // dx にラベルを置くと、縦の線に近すぎるか、横の線かノードに重なるか
        let is_blocked = |dx: f64| {
            let label = [outline.x + dx, outline.x + dx + width];
            let near = [label[0] - LABEL_GAP, label[1] + LABEL_GAP];
            let mut beside = uprights.iter().filter(|(_, run)| is_met(run.span, row));
            let mut across = levels.iter().filter(|(_, run)| is_met(run.span, label));
            let mut nodes = scene.nodes.iter();
            beside.any(|(_, run)| near[0] < run.at && run.at < near[1])
                || across.any(|(_, run)| row[0] < run.at && run.at < row[1])
                || nodes.any(|(id, placed)| {
                    scene.hidden_root != Some(*id)
                        && is_met(sides(Axis::X, &placed.rect), label)
                        && is_met(sides(Axis::Y, &placed.rect), row)
                })
        };
        // ずらしても、半分は枠の上に残るか
        let is_over_frame = |dx: f64| (0.0..=outline.width).contains(&(dx + width / 2.0));
        // 上の辺を横切って入る線か。枠の横から入る線は、はみ出したラベルにかかることがあるが、よけると枠から離れる
        let enters = |index: usize, run: &Run| {
            let link = link_of(scene, &lines[index]);
            run.at < right(outline)
                && link.is_some_and(|Link { source, target, .. }| {
                    frame.members.contains(&target) && !frame.members.contains(&source)
                })
        };
        let first =
            uprights.partition_point(|(_, run)| run.at + LABEL_GAP <= outline.x + LABEL_INSET);
        // 入ってくる線の右と、その先のほかの線もよけた右と、左
        let [mut after, mut clear] = [LABEL_INSET; 2];
        let mut before = None;
        for (index, run) in &uprights[first..] {
            if run.at - LABEL_GAP >= outline.x + clear + width {
                break;
            }
            let enters = enters(*index, run);
            if is_met(run.span, row) && (enters || before.is_some()) {
                before.get_or_insert(run.at - LABEL_GAP - width - outline.x);
                clear = run.at + LABEL_GAP - outline.x;
                if enters {
                    after = clear;
                }
            }
        }
        let mut wanted = [clear, before?].into_iter();
        let fits = wanted.find(|&dx| is_over_frame(dx) && !is_blocked(dx));
        // どちらも合わなければ、入ってくる線の右。始まりまで枠の外へ離れると、どの枠の名前か分からないので、そのときは動かさない
        let after = Some(after).filter(|&dx| dx < outline.width);
        let dx = fits.or(after).unwrap_or(LABEL_INSET);
        (dx != LABEL_INSET).then_some(LabelShift { group, member, dx })
    });
    shifts.collect()
}

/// ノード、枠、線の全部の外側。描かない根は除く
pub(super) fn bounds_with_lines(scene: &Scene, lines: &[RoutedLine]) -> Rect {
    let nodes = scene.nodes.iter();
    let nodes = nodes
        .filter(|(id, _)| scene.hidden_root != Some(**id))
        .map(|(_, placed)| placed.rect);
    let frames = drawn_frames(scene).map(|(_, outline, _)| *outline);
    let runs = lines.iter().flat_map(|line| runs_of(&line.points));
    let runs = runs.map(|run| {
        let [low, high] = run.span;
        let from = run.axis.point(low, run.at);
        let to = run.axis.point(high, run.at);
        Rect {
            x: from[0],
            y: from[1],
            width: to[0] - from[0],
            height: to[1] - from[1],
        }
    });
    let all: Vec<Rect> = nodes.chain(frames).chain(runs).collect();
    bounds_of(&all)
}

// 矩形の、axis に沿った始まりと終わりの辺
fn sides(axis: Axis, rect: &Rect) -> [f64; 2] {
    match axis {
        Axis::X => [rect.x, right(rect)],
        Axis::Y => [rect.y, bottom(rect)],
    }
}

// 場所の決まっている、描く枠
fn drawn_frames<'s>(scene: &'s Scene) -> impl Iterator<Item = (&'s Frame, &'s Rect, On)> {
    let frames = scene.frames.iter().zip(scene.outlines);
    frames
        .zip(&scene.group_of_frame)
        .filter_map(|((frame, outline), &group)| {
            let outline = outline.as_ref().filter(|_| frame.drawn())?;
            let &member = frame.members.iter().min()?;
            Some((frame, outline, On::Frame { group, member }))
        })
}
