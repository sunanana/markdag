// 線に沿って進みながら見る、両側の物。見える物が替わる所だけを先に求め、何に替わるかは、そこまで進んだときに調べる。
// 線は途中で進むのをやめることが多いので、着かない所は調べない。
use super::{Axis, Ends, Sight, Space, TOLERANCE};
use crate::layout::rect_index::Extent;

/// 進む線
#[derive(Clone, Copy)]
pub(in crate::layout::routing) struct Lane {
    pub axis: Axis,
    /// もう一方の軸の座標
    pub height: f64,
    /// 進む限り
    pub limit: f64,
    /// 両側 (小さいほう、大きいほう) を見る限り
    pub sides: [f64; 2],
}

#[derive(Clone, Copy)]
struct View {
    // ここから先で見える
    from: f64,
    // 見える物の手前の辺と、進む軸に沿った範囲。何もなければ、見る限りと、どこまでも
    edge: f64,
    span: [f64; 2],
}

// 見える物が替わる所。もっと手前に別の物が始まるなら、その物も持つ。なければ、見えている物が終わる
#[derive(Clone, Copy)]
struct Change {
    at: f64,
    starts: Option<Extent>,
}

/// 線の両側 (小さいほう、大きいほう) に見える物
#[derive(Clone, Copy)]
pub(in crate::layout::routing) struct Beside {
    views: [View; 2],
    next: [Option<Change>; 2],
}

impl Beside {
    /// 線 lane の、座標 at から見る
    pub fn new(space: &Space, lane: &Lane, at: f64, ends: &Ends) -> Beside {
        let views = lane
            .sides
            .map(|side| View::new(space, lane, at, side, ends));
        let next = views.map(|view| view.next(space, lane, ends));
        Beside { views, next }
    }

    /// 見える物が替わる所
    pub fn changes(&self) -> impl Iterator<Item = f64> {
        self.next.into_iter().flatten().map(|change| change.at)
    }

    /// at まで進む。at は、替わる所を越えない
    pub fn pass(&mut self, space: &Space, lane: &Lane, at: f64, ends: &Ends) {
        for (index, side) in lane.sides.into_iter().enumerate() {
            if let Some(change) = self.next[index].filter(|change| change.at == at) {
                let view = self.views[index].after(space, lane, &change, side, ends);
                self.views[index] = view;
                self.next[index] = view.next(space, lane, ends);
            }
        }
    }

    /// 両側に見える物の、手前の辺。どちらかの側に何も見えなければ None
    pub fn edges(&self) -> Option<[f64; 2]> {
        let is_open = |view: &View| view.span[1] == f64::INFINITY;
        (!self.views.iter().any(is_open)).then(|| self.views.map(|view| view.edge))
    }
}

impl View {
    fn new(space: &Space, lane: &Lane, from: f64, side: f64, ends: &Ends) -> View {
        let point = lane.axis.point(from, lane.height);
        let seen = space.sight(lane.axis.other(), point, side, ends);
        View::of(lane, from, &seen)
    }

    fn of(lane: &Lane, from: f64, seen: &Sight) -> View {
        let span = seen.extent.as_ref().map(|extent| lane.axis.range(extent));
        View {
            from,
            edge: seen.at,
            span: span.unwrap_or([f64::NEG_INFINITY, f64::INFINITY]),
        }
    }

    // 線の進む限りまでに、見える物が次に替わる所
    fn next(&self, space: &Space, lane: &Lane, ends: &Ends) -> Option<Change> {
        let Lane {
            axis,
            height,
            limit,
            ..
        } = *lane;
        let end = if limit >= self.from {
            self.span[1].min(limit)
        } else {
            self.span[0].max(limit)
        };
        // 見える物の手前の辺が線の上なら、それより手前に始まる物はない
        if self.edge == height {
            return (end != limit).then_some(Change {
                at: end,
                starts: None,
            });
        }
        let between = [height.min(self.edge), height.max(self.edge)];
        let nearer = space.sweep(axis, between, [self.from, end], ends);
        (nearer.extent.is_some() || end != limit).then_some(Change {
            at: nearer.at,
            starts: nearer.extent,
        })
    }

    // change で替わったあとに見える物
    fn after(&self, space: &Space, lane: &Lane, change: &Change, side: f64, ends: &Ends) -> View {
        let Some(starts) = &change.starts else {
            return View::new(space, lane, change.at, side, ends);
        };
        let Lane {
            axis,
            height,
            limit,
            ..
        } = *lane;
        // 同じ所から始まる物が多くても、いちばん手前の物だけを見る
        let inner = change.at + TOLERANCE * if limit >= change.at { 2.0 } else { -2.0 };
        let nearest = space.sight(axis.other(), axis.point(inner, height), self.edge, ends);
        if nearest.extent.is_some() {
            return View::of(lane, change.at, &nearest);
        }
        let [low, high] = axis.other().range(starts);
        View {
            from: change.at,
            edge: if self.edge >= height { low } else { high },
            span: axis.range(starts),
        }
    }
}
