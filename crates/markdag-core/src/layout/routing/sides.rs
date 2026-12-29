// 矢印がどの辺から出て、どの辺へ入るか。ふつうは、左から右の線が右から出て左へ、上から下の線が下から出て上へ入る。
// 向きの混ざる図では、ふつうの辺がすぐ隣のノードでふさがっていることがあり、そのときだけ別の辺を使う。
// 上から下の範囲では兄弟が横に、左から右の範囲では兄弟が縦に、線の通れない狭さで並ぶため。
use super::Route;
use super::numbers::{
    ARROW_ABOVE, ARROW_RUNS, EXIT_RUN, GAP_DROP, INTO_NODE, NODE_ABOVE, NODE_BELOW, NODE_SIDE,
};
use super::ports::{Ports, turns_back};
use super::space::{Axis, Space};
use super::tidy::simplify;
use super::weigh::Heading;
use crate::layout::ranges::{SIBLING_TOL, bottom, right};
use crate::layout::rect_index::Extent;
use crate::types::Direction;

/// 線の端 1 つ
#[derive(Debug, Clone)]
pub(super) struct End {
    /// 道を探す計算の端
    pub at: [f64; 2],
    /// at を通るときに進む向き
    pub heading: Heading,
    /// ノードの辺から at までの、決まった道。at は含まない。ふつうは空で、at がノードの辺になる
    pub link: Vec<[f64; 2]>,
    /// 同じ範囲のノードがふさいでいる、行き先の手前。決まった道を通る端では None
    pub approach: Option<Approach>,
}

/// 同じ範囲の、隣のノードを越えて入る所
#[derive(Debug, Clone, Copy)]
pub(super) struct Approach {
    // 隣のノードと行き先の間
    gap: [f64; 2],
    // 始点がこれより上にある線が、通ってよいいちばん下
    lowest: f64,
}

impl End {
    fn plain(at: [f64; 2], axis: Axis, sign: f64) -> End {
        End {
            at,
            heading: Heading { axis, sign },
            link: Vec::new(),
            approach: None,
        }
    }

    /// at がノードの辺にあるときの、進む向き
    pub fn at_node(&self) -> Option<Heading> {
        self.link.is_empty().then_some(self.heading)
    }

    /// from から来る線が、横切る向きに通ってよい幅。隣のノードは、下を回らずに上を渡って越える
    pub fn within(&self, from: [f64; 2]) -> [f64; 2] {
        let [low, high] = Space::EVERYWHERE;
        let lowest = self.approach.map(|approach| approach.lowest);
        [
            low,
            lowest.filter(|&lowest| from[1] <= lowest).unwrap_or(high),
        ]
    }

    /// 行き先の手前の、線を横へずらす幅のないすき間
    pub fn gate(&self) -> Option<[f64; 2]> {
        let [wanted, _] = ARROW_RUNS;
        let gap = self.approach?.gap;
        (gap[1] - gap[0] < wanted + NODE_SIDE).then_some(gap)
    }

    /// 隣のノードとのすき間が狭く、決まった道を通る端なら、すき間のある側 (右なら 1、左なら -1)
    pub fn squeezed_side(&self) -> Option<f64> {
        match self.link.as_slice() {
            [tip, turn, ..] => Some((turn[0] - tip[0]).signum()),
            _ => None,
        }
    }

    /// ノード id へ横からまっすぐ入る端で、隣のノードとの間に三角の手前のまっすぐが入らなければ、その側 (右なら 1、左なら -1)
    pub fn shut_side(&self, ports: &Ports, id: u32) -> Option<f64> {
        let [_, least] = ARROW_RUNS;
        let Heading { axis, sign } = self.heading;
        let height = Axis::Y.get(self.at);
        let is_level = axis == Axis::X && self.link.is_empty();
        let gap = is_level.then(|| narrow_gap(ports, id, height, -sign, least));
        gap.flatten().map(|_| -sign)
    }

    /// ノード id から横へまっすぐ出る端で、すぐ隣のノードとの間で曲がれなければ、その側 (右なら 1、左なら -1) と、隣のノード
    pub fn shut_exit(&self, ports: &Ports, id: u32) -> Option<(f64, u32)> {
        let Heading { axis, sign } = self.heading;
        if axis != Axis::X || !self.link.is_empty() {
            return None;
        }
        let gap = narrow_gap(ports, id, Axis::Y.get(self.at), sign, EXIT_RUN)?;
        Some((sign, gap.neighbor))
    }

    /// 隣のノードとのすき間を下りて、ノード id から出る端で、下りた先をすぐ下の行がふさいでいれば、その行のノード
    pub fn row_below(&self, ports: &Ports, id: u32) -> Option<u32> {
        if self.link.is_empty() || self.heading != Heading::ahead(Axis::Y) {
            return None;
        }
        let [x, y] = self.at;
        let landing = Extent::between(
            [x - NODE_SIDE, x + NODE_SIDE],
            [y - GAP_DROP, y + NODE_ABOVE],
        );
        let rows = ports.nodes_near(id, landing);
        let mut below = rows.filter(|(_, row)| row.y > y - GAP_DROP && row.y < y + NODE_ABOVE);
        below.next().map(|(row, _)| row)
    }

    /// axis の進む向きのまま出入りする、ふつうの辺か
    pub fn is_usual(&self, axis: Axis) -> bool {
        self.link.is_empty() && self.heading == Heading::ahead(axis)
    }
}

/// 矢印の両端
pub(super) struct Sides {
    pub from: End,
    pub to: End,
    /// 進む向きに沿う軸
    pub axis: Axis,
    /// 進む向きと逆へ戻る線か
    pub back: bool,
}

impl Sides {
    /// 端から端までの道に、両端の決まった道をつなぐ。つないだ所は、並べるときに動かさない
    pub fn joined(&self, route: Route) -> Route {
        let [before, after] = [&self.from.link, &self.to.link];
        if before.is_empty() && after.is_empty() {
            return route;
        }
        let whole = before.iter().chain(&route.points).chain(after.iter().rev());
        let points = simplify(&whole.copied().collect::<Vec<_>>());
        let count = points.len().saturating_sub(1);
        Route {
            from: before.first().copied().unwrap_or(route.from),
            to: after.first().copied().unwrap_or(route.to),
            movable: before.len()..count.saturating_sub(after.len()),
            squeezed: [before, after]
                .iter()
                .filter(|link| !link.is_empty())
                .count(),
            points,
            ..route
        }
    }

    /// 進む向きへまっすぐ EXIT_RUN だけ進むと、曲がってよい所に着く点
    pub fn leaving(&self) -> [f64; 2] {
        let [along, across] = [self.axis, self.axis.other()].map(|axis| axis.get(self.from.at));
        if self.from.link.is_empty() {
            self.from.at
        } else {
            self.axis.point(along - EXIT_RUN, across)
        }
    }

    /// 始点を、進む向きと逆の辺から出るか
    pub fn leaves_backward(&self) -> bool {
        self.from
            .at_node()
            .is_some_and(|heading| heading.sign < 0.0)
    }

    /// 行き先へ、進む向きのままの辺から入るか
    pub fn enters_ahead(&self) -> bool {
        self.to.is_usual(self.axis)
    }
}

/// 線がどちらへ進むか。出入りする辺は、これで変わる
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Flow {
    /// 進む向きへ
    Ahead,
    /// 行き先の手前で曲がれず、逆へ回り込む
    Around,
    /// 行き先が始点より後ろの列にある。両端で、進む向きと逆へ進む
    Behind,
}

/// direction の範囲を通る矢印の両端。大きさの正しくないノードなら None
pub(super) fn sides_of(
    ports: &Ports,
    [source, target]: [u32; 2],
    direction: Direction,
) -> Option<Sides> {
    let from = ports.exit_of(source, direction)?;
    let to = ports.entry_of(target, direction, true)?;
    let flow = if turns_back(from, to, direction) {
        flow_back(ports, &[source], target, direction)
    } else {
        Flow::Ahead
    };
    Some(Sides {
        from: exit_side(ports, source, &[target], direction, flow)?,
        to: entry_side(ports, target, direction, flow)?,
        axis: Axis::of(direction),
        back: flow != Flow::Ahead,
    })
}

/// 進む向きのままでは着けない線の進み方。両端のどちらかが上から下の範囲にいる左から右の線だけが、両端で逆へ進む
pub(super) fn flow_back(ports: &Ports, sources: &[u32], target: u32, direction: Direction) -> Flow {
    let is_mixed = sources
        .iter()
        .chain([&target])
        .any(|&id| ports.direction_at(id) == Direction::Tb);
    let goal = ports.scene.rect_of(target);
    let is_behind = |id: &u32| {
        let start = ports.scene.rect_of(*id);
        start
            .zip(goal)
            .is_some_and(|(start, goal)| right(goal) < start.x)
    };
    if direction == Direction::Lr && is_mixed && sources.iter().all(is_behind) {
        Flow::Behind
    } else {
        Flow::Around
    }
}

/// targets へ行く線が出る端
pub(super) fn exit_side(
    ports: &Ports,
    id: u32,
    targets: &[u32],
    direction: Direction,
    flow: Flow,
) -> Option<End> {
    let rect = ports.scene.rect_of(id)?;
    let is_across = ports.direction_at(id) == Direction::Lr;
    let usual = ports.exit_of(id, direction)?;
    if direction == Direction::Tb {
        // 左から右の範囲では兄弟が縦に並ぶので、下へ出られない子は右へ出る。上に兄弟がいる子から上へ戻る線も、兄弟の横を上る
        // 上から下の枠が、左から右の範囲に並んでいるときも、すぐ下に隣がいる
        let is_shut = has_neighbor(ports, id, EXIT_RUN + NODE_ABOVE)
            || is_across
                && (has_label_below(ports, usual, targets)
                    || (flow != Flow::Ahead && has_sibling_above(ports, id)));
        return Some(if is_shut {
            End::plain([right(rect), bottom(rect)], Axis::X, 1.0)
        } else {
            End::plain(usual, Axis::Y, 1.0)
        });
    }
    if is_across {
        // 左には、ツリーの線が入っているので、後ろの列へ戻る線も右から出る
        return Some(End::plain(usual, Axis::X, 1.0));
    }
    // 上から下の範囲でも、範囲の外の親のツリーの線は左から入る。左へ出ると、その線に重なる
    let [at, sign] = match flow {
        Flow::Behind if !ports.is_entered_from_left(id) => [rect.x, -1.0],
        _ => [usual[0], 1.0],
    };
    let height = usual[1];
    let Some(gap) = narrow_gap(ports, id, height, sign, EXIT_RUN) else {
        return Some(End::plain([at, height], Axis::X, sign));
    };
    Some(End {
        at: [gap.middle, gap.below],
        heading: Heading {
            axis: Axis::Y,
            sign: 1.0,
        },
        link: vec![[at, height], [gap.middle, height]],
        approach: None,
    })
}

/// 矢印が入る端
pub(super) fn entry_side(ports: &Ports, id: u32, direction: Direction, flow: Flow) -> Option<End> {
    let rect = ports.scene.rect_of(id)?;
    let is_across = ports.direction_at(id) == Direction::Lr;
    let usual = ports.entry_of(id, direction, true)?;
    let title = ports.title_height(id)?;
    let [_, least] = ARROW_RUNS;
    if direction == Direction::Tb {
        let is_shut = if flow == Flow::Ahead {
            has_neighbor(ports, id, -(ARROW_ABOVE + least + NODE_BELOW))
                || has_sibling_above(ports, id)
        } else {
            has_neighbor(ports, id, ARROW_ABOVE + least + NODE_ABOVE)
        };
        return Some(if is_across && is_shut {
            End::plain([right(rect), title], Axis::X, -1.0)
        } else if flow == Flow::Ahead {
            End::plain(usual, Axis::Y, 1.0)
        } else {
            End::plain(ports.entry_from_below(id)?, Axis::Y, -1.0)
        });
    }
    let [at, sign] = match flow {
        Flow::Behind => [right(rect), -1.0],
        _ => [usual[0], 1.0],
    };
    let height = if flow == Flow::Behind {
        title
    } else {
        usual[1]
    };
    let gap = (!is_across).then(|| narrow_gap(ports, id, height, -sign, least));
    let Some(gap) = gap.flatten() else {
        let gap = (!is_across).then(|| own_gap(ports, id, height, -sign));
        return Some(End {
            approach: gap.flatten().map(|gap| Approach {
                gap,
                lowest: bottom(rect),
            }),
            ..End::plain([at, height], Axis::X, sign)
        });
    };
    Some(End {
        at: [gap.middle, gap.below],
        heading: Heading {
            axis: Axis::Y,
            sign: -1.0,
        },
        link: vec![[at + sign * INTO_NODE, height], [gap.middle, height]],
        approach: None,
    })
}

/// ノードと、その真下に縦に並ぶノードの、いちばん右の端
pub(super) fn right_of_column(ports: &Ports, id: u32) -> Option<f64> {
    let own = right(ports.scene.rect_of(id)?);
    let below = upright_neighbors(ports, id, EXIT_RUN + NODE_ABOVE);
    let rights = below.filter_map(|other| Some(right(ports.scene.rect_of(other)?)));
    Some(rights.fold(own, f64::max))
}

// 真上に、同じ配置上の親の兄弟がいるか
fn has_sibling_above(ports: &Ports, id: u32) -> bool {
    let mut above = upright_neighbors(ports, id, -f64::INFINITY);
    ports.has_siblings(id) && above.any(|other| ports.are_siblings(id, other))
}

// 上 (reach が負) か下の、端から reach までの間に、ほかのノードがいるか
fn has_neighbor(ports: &Ports, id: u32, reach: f64) -> bool {
    upright_neighbors(ports, id, reach).next().is_some()
}

// 下へ出る点 exit から、曲がれるようになるまでの間に、targets のいない枠のラベルがかかるか
fn has_label_below(ports: &Ports, exit: [f64; 2], targets: &[u32]) -> bool {
    let run = Extent::between([exit[0], exit[0]], [exit[1], exit[1] + EXIT_RUN]);
    let mut labels = ports.nests.labels();
    labels.any(|(label, members)| {
        label.meets(&run) && !targets.iter().any(|target| members.contains(target))
    })
}

// 横の範囲が重なって、上 (reach が負) か下の、端から reach までの間に始まるノード
fn upright_neighbors<'p>(ports: &'p Ports, id: u32, reach: f64) -> impl Iterator<Item = u32> + 'p {
    let rect = ports.scene.rect_of(id);
    rect.into_iter().flat_map(move |rect| {
        let edge = if reach < 0.0 { rect.y } else { bottom(rect) };
        let near = Extent::between([rect.x, right(rect)], [edge, edge + reach]);
        let nodes = ports.nodes_near(id, near).filter(move |(_, other)| {
            let is_over = right(other).min(right(rect)) > other.x.max(rect.x);
            let is_outside = if reach < 0.0 {
                bottom(other) <= edge + SIBLING_TOL
            } else {
                other.y >= edge - SIBLING_TOL
            };
            is_over && is_outside
        });
        nodes.map(|(other, _)| other)
    })
}

// 高さ height で sign の側にいる、同じ範囲のいちばん近いノードとの間。どれだけ離れていてもよい
fn own_gap(ports: &Ports, id: u32, height: f64, sign: f64) -> Option<[f64; 2]> {
    let rect = ports.scene.rect_of(id)?;
    let [low, high] = ports.span_around(id)?;
    let beside = |side: [f64; 2]| {
        let level = ports.nodes_near(id, Extent::between(side, [height; 2]));
        let own = level.filter(|(other, _)| ports.share_range(id, *other));
        own.map(|(_, other)| other)
    };
    if sign > 0.0 {
        let near = beside([right(rect), high]).map(|other| other.x);
        near.reduce(f64::min).map(|near| [right(rect), near])
    } else {
        let near = beside([low, rect.x]).map(right);
        near.reduce(f64::max).map(|near| [near, rect.x])
    }
}

// 隣のノードとの、線が曲がれない狭さのすき間
struct Gap {
    neighbor: u32,
    // すき間の真ん中の横の場所
    middle: f64,
    // 隣のノードの下の、線が横へ曲がれる高さ
    below: f64,
}

// 高さ height で横へ出入りするときに、sign の側にある狭いすき間。まっすぐを least 取れるなら None
fn narrow_gap(ports: &Ports, id: u32, height: f64, sign: f64, least: f64) -> Option<Gap> {
    let rect = ports.scene.rect_of(id)?;
    let side = if sign > 0.0 { right(rect) } else { rect.x };
    let beside = Extent::between(
        [side, side + sign * (least + NODE_SIDE)],
        [height - NODE_BELOW, height],
    );
    let others = ports.nodes_near(id, beside);
    let nodes = others.filter_map(|(neighbor, other)| {
        let near = if sign > 0.0 { other.x } else { right(other) };
        let width = (near - side) * sign;
        let is_level = other.y < height && height < bottom(other) + NODE_BELOW;
        let is_near = -SIBLING_TOL <= width && width < least + NODE_SIDE;
        (is_level && is_near).then_some((width, near, bottom(other), neighbor))
    });
    let (_, near, lowest, neighbor) = nodes.min_by(|a, b| a.0.total_cmp(&b.0))?;
    Some(Gap {
        neighbor,
        middle: side / 2.0 + near / 2.0,
        below: lowest + GAP_DROP,
    })
}
