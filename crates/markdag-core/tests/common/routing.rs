// 線の道筋のテストが共有する部品。
//   - Plan: ノードの矩形と relations を書いて、並べる計算を通さずに道筋の計算を呼ぶ
//   - Drawing: 返った点の列と矩形だけから、線の決まりを破った所を数える
//   - has_bent_path、has_path: 決まりを守って通れる道があるかを、格子の総当たりで調べる
//   - random_family: 種の決まった乱数で作る、ツリーと relations の図
// 決まりの数はここにもう 1 度書く。実装の定数も関数も使わない (使うと、数の誤りに両方が気づかない)。
use std::collections::{BTreeSet, HashMap, HashSet};

use indexmap::IndexMap;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document, route_document};
use markdag_core::layout::project::{VisibleEdge, VisibleEdgeKind, project};
use markdag_core::layout::routing::{Routing, RoutingInput};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, LayoutInputRelation, Rect,
    RelationKind,
};

/// 期待の座標との差の許容
pub const TOL: f64 = 0.01;

// ノードのまわりに空ける幅
const SIDE: f64 = 5.0;
const ABOVE: f64 = 1.0;
const BELOW: f64 = 6.0;
// 開閉の丸: 半径と、上から下の範囲で下線から下がる量
const FOLD_RADIUS: f64 = 6.0;
const FOLD_DROP: f64 = 4.2;
// 開閉の丸をよける道が空ける、中心からの幅 (丸の線の太さの半分を含む)
const FOLD_REACH: f64 = 6.4;
// 題の 1 行目の真ん中 (測っていないノード)
const TITLE: f64 = 10.0;
// 詳細を開いたノードにツリーの線と矢印の両方が入るときの、題の高さからの差
const OPEN_TREE_DROP: f64 = 6.0;
const OPEN_ARROW_LIFT: f64 = 4.0;
// 上から下の線: 三角の付く端とノードの上の辺の間、両方の線が入るときの横のずれ
const ARROW_ABOVE: f64 = 4.0;
const BOTH_SHIFT: f64 = 12.0;
// 小さな段をなくすために、矢印の入る高さをずらしてよい幅 (ツリーの線が入らない行き先、入る行き先)
const STEP_ALONE: f64 = 12.0;
const STEP_WITH_TREE: f64 = 7.0;
// 並べ終えた矢印に残る段のうち、入る高さを合わせて消すもの
const STEP_LEFT: f64 = 6.0;
// 親の出口を、子の高さに合わせてよい差
const EXIT_STEP: f64 = 1.0;
// 出口からと、行き先の手前のまっすぐ (ツリーの線、三角のある線)
pub const LEAVE: f64 = 12.0;
pub const CHILD_RUN: f64 = 12.0;
pub const ARROW_RUN: f64 = 13.0;
// 枠の辺と並ぶ線: これより近く、これより長く並ぶと近すぎる
const FRAME_NEAR: f64 = 13.5;
const FRAME_NEAR_LENGTH: f64 = 12.0;
// 枠のラベルの、枠の左の辺からの場所と、行の高さ
const LABEL_INSET: f64 = 6.0;
const LABEL_ROW: f64 = 14.0;

// 触れただけの所を数えないための幅
const TOUCH: f64 = 0.05;

pub fn rect((x, y, width, height): (f64, f64, f64, f64)) -> Rect {
    Rect {
        x,
        y,
        width,
        height,
    }
}

fn right(rect: &Rect) -> f64 {
    rect.x + rect.width
}
fn bottom(rect: &Rect) -> f64 {
    rect.y + rect.height
}
fn middle(rect: &Rect) -> f64 {
    rect.x + rect.width / 2.0
}

// ---- 図を書く ----

/// 並べ終えた図。矩形のないノードは、深さを決めるためだけにいて、線も障害物も持たない
#[derive(Debug, Clone)]
pub struct Plan {
    pub input: LayoutInput,
    pub rects: IndexMap<u32, Rect>,
    pub groups: Vec<GroupDef>,
    pub groups_of: IndexMap<u32, Vec<String>>,
    /// 枠の矩形。並べた結果の frames と同じ並び
    pub outlines: Vec<Option<Rect>>,
    pub routing: RoutingInput,
    pub direction: Option<Direction>,
}

impl Plan {
    /// 根に矩形のない図
    pub fn new() -> Self {
        let mut plan = Plan {
            input: LayoutInput {
                name: "routing".to_string(),
                nodes: Vec::new(),
                tree_edges: Vec::new(),
                relations: Vec::new(),
                suppress_root_line: Vec::new(),
                folded: Vec::new(),
            },
            rects: IndexMap::new(),
            groups: Vec::new(),
            groups_of: IndexMap::new(),
            outlines: Vec::new(),
            routing: RoutingInput::default(),
            direction: None,
        };
        plan.push(None, None);
        plan
    }

    /// 根 (番号 1) を置いた図
    pub fn with_root(place: (f64, f64, f64, f64)) -> Self {
        let mut plan = Plan::new();
        plan.rects.insert(1, rect(place));
        plan
    }

    /// Markdown を、字の数から決めた大きさで並べた図。並べられない入力は None
    pub fn from_markdown(source: &str) -> Option<(Self, LayoutDocumentResult)> {
        Plan::from_folded(source, &[])
    }

    /// from_markdown と同じ。folded に名前を書いたノードを閉じておく
    pub fn from_folded(source: &str, folded: &[&str]) -> Option<(Self, LayoutDocumentResult)> {
        let parsed = parse_document(source);
        let model = build_model(
            &parsed.nodes,
            &parsed.frontmatter,
            Some(source),
            &ModelOptions::default(),
        );
        let mut plan = Plan::new();
        plan.input.nodes = parsed
            .nodes
            .iter()
            .map(|node| LayoutInputNode {
                id: node.id,
                label: node.ref_text.clone(),
                width: node.ref_text.chars().count() as f64 * 8.0 + 16.0,
                height: 20.0,
                groups: node.groups.clone(),
            })
            .collect();
        let parents = parsed.nodes.iter();
        plan.input.tree_edges = parents
            .filter_map(|node| {
                Some(LayoutInputEdge {
                    source: node.parent?,
                    target: node.id,
                })
            })
            .collect();
        plan.input.relations = model.relations.clone();
        plan.input.suppress_root_line = model.suppress_root_line.clone();
        let closed = parsed.nodes.iter();
        let closed = closed.filter(|node| folded.contains(&node.ref_text.as_str()));
        plan.input.folded = closed.map(|node| node.id).collect();
        plan.groups = model.groups.clone();
        plan.groups_of = model.groups_of.clone();
        plan.direction = model.direction;
        let result = layout_document(
            &plan.input,
            &plan.groups,
            &plan.groups_of,
            Some(plan.options()),
            None,
        )
        .ok()?;
        plan.rects = result.rects.clone();
        plan.outlines = result.frames.iter().map(|frame| frame.outline).collect();
        Some((plan, result))
    }

    pub fn options(&self) -> LayoutOptions {
        LayoutOptions {
            direction: self.direction,
            ..LAYOUT_DEFAULTS
        }
    }

    fn push(&mut self, parent: Option<u32>, place: Option<Rect>) -> u32 {
        let id = u32::try_from(self.input.nodes.len() + 1).expect("ノードの数");
        self.input.nodes.push(LayoutInputNode {
            id,
            label: format!("n{id}"),
            // 道筋は渡した矩形だけで決まる。ここの大きさは使われない
            width: 40.0,
            height: 20.0,
            groups: Vec::new(),
        });
        if let Some(source) = parent {
            self.input
                .tree_edges
                .push(LayoutInputEdge { source, target: id });
        }
        if let Some(place) = place {
            self.rects.insert(id, place);
        }
        id
    }

    pub fn child(&mut self, parent: u32, place: (f64, f64, f64, f64)) -> u32 {
        self.push(Some(parent), Some(rect(place)))
    }

    /// 親に矩形のないノード。ツリーの線は出入りしない。depth は 2 以上 (根が 1)
    pub fn alone(&mut self, depth: u32, place: (f64, f64, f64, f64)) -> u32 {
        assert!(!self.rects.contains_key(&1), "根に矩形のない図で使う");
        let mut parent = 1;
        for _ in 2..depth {
            parent = self.push(Some(parent), None);
        }
        self.child(parent, place)
    }

    pub fn relate(&mut self, source: u32, target: u32) {
        self.relate_as(RelationKind::Chain, source, target);
    }

    pub fn relate_as(&mut self, kind: RelationKind, source: u32, target: u32) {
        self.input.relations.push(LayoutInputRelation {
            source,
            target,
            kind,
            origin: format!("{source} --> {target}"),
        });
    }

    /// 見えている線。返った線の edge は、この並びの番号
    pub fn edges(&self) -> Vec<VisibleEdge> {
        project(&self.input).expect("見えている図").edges
    }

    pub fn try_route(&self) -> Result<Routing, String> {
        route_document(
            &self.input,
            &self.groups,
            &self.groups_of,
            &self.rects,
            &self.outlines,
            Some(self.options()),
            &self.routing,
        )
        .map_err(|error| error.message)
    }

    pub fn route(&self) -> Drawing {
        let routing = self.try_route().expect("道筋を引ける");
        Drawing::of(self, routing)
    }
}

// ---- 返った線 ----

#[derive(Debug, Clone)]
pub struct DrawnNode {
    pub id: u32,
    pub rect: Rect,
    /// 題の 1 行目の真ん中の高さ (箱の中に収めた値)
    pub title: f64,
    /// 詳細を箱の中に開いているか
    pub open: bool,
    /// 開閉の丸の中心
    pub fold: Option<[f64; 2]>,
    /// いる範囲の向き
    pub direction: Direction,
}

#[derive(Debug, Clone)]
pub struct DrawnFrame {
    pub rect: Rect,
    pub label: Option<Rect>,
}

#[derive(Debug, Clone)]
pub struct DrawnLine {
    pub kind: VisibleEdgeKind,
    pub source: u32,
    pub target: u32,
    /// 進む向き
    pub flow: Direction,
    pub points: Vec<[f64; 2]>,
    pub bundle: u32,
    pub arrow: bool,
    pub back: bool,
    pub forced: bool,
}

impl DrawnLine {
    pub fn is_tree(&self) -> bool {
        self.kind == VisibleEdgeKind::Tree
    }

    fn name(&self) -> String {
        format!("{:?} {} → {}", self.kind, self.source, self.target)
    }

    /// 曲がりの数
    pub fn bends(&self) -> usize {
        self.stretches().len().saturating_sub(1)
    }

    /// 横 (level) か縦の線分の列。向きのそろった続きは 1 本につなぎ、斜めと長さ 0 は入れない
    pub fn stretches(&self) -> Vec<Stretch> {
        let mut found: Vec<Stretch> = Vec::new();
        for pair in self.points.windows(2) {
            let [from, to] = [pair[0], pair[1]];
            let [dx, dy] = [to[0] - from[0], to[1] - from[1]];
            if (dx == 0.0) == (dy == 0.0) {
                continue;
            }
            let next = Stretch {
                level: dy == 0.0,
                from,
                to,
            };
            match found.last_mut() {
                Some(last)
                    if last.level == next.level && (last.step() > 0.0) == (next.step() > 0.0) =>
                {
                    last.to = to;
                }
                _ => found.push(next),
            }
        }
        found
    }

    /// 縦の線分の x。始点から行き先への順
    pub fn upright_at(&self) -> Vec<f64> {
        let stretches = self.stretches().into_iter();
        stretches
            .filter(|stretch| !stretch.level)
            .map(|stretch| stretch.at())
            .collect()
    }

    /// 横の線分が x を通る高さ
    pub fn height_at(&self, x: f64) -> Option<f64> {
        let mut stretches = self.stretches().into_iter();
        stretches
            .find(|stretch| stretch.level && stretch.low() <= x && x <= stretch.high())
            .map(|stretch| stretch.at())
    }
}

/// 線分 1 本
#[derive(Debug, Clone, Copy)]
pub struct Stretch {
    /// 横の線分か
    pub level: bool,
    pub from: [f64; 2],
    pub to: [f64; 2],
}

impl Stretch {
    /// 動かないほうの座標
    pub fn at(&self) -> f64 {
        self.from[usize::from(self.level)]
    }
    /// 進んだ量 (右と下が正)
    pub fn step(&self) -> f64 {
        let axis = usize::from(!self.level);
        self.to[axis] - self.from[axis]
    }
    fn ends(&self) -> [f64; 2] {
        let axis = usize::from(!self.level);
        [self.from[axis], self.to[axis]]
    }
    pub fn low(&self) -> f64 {
        self.ends()[0].min(self.ends()[1])
    }
    pub fn high(&self) -> f64 {
        self.ends()[0].max(self.ends()[1])
    }
    pub fn length(&self) -> f64 {
        self.high() - self.low()
    }
    /// 矩形の内側を通るか。辺に触れるだけは通らない
    pub fn enters(&self, rect: &Rect) -> bool {
        let (across, along) = if self.level {
            ([rect.y, bottom(rect)], [rect.x, right(rect)])
        } else {
            ([rect.x, right(rect)], [rect.y, bottom(rect)])
        };
        self.at() > across[0] + TOUCH
            && self.at() < across[1] - TOUCH
            && self.high().min(along[1]) - self.low().max(along[0]) > TOUCH
    }
}

fn shared_length(a: &Stretch, b: &Stretch) -> f64 {
    a.high().min(b.high()) - a.low().max(b.low())
}

/// 決まりを破った所
#[derive(Debug, Clone)]
pub struct Broken {
    /// Drawing.lines の添字
    pub line: usize,
    pub what: String,
}

// 同じ点から出る 2 本の折れ線が、一緒に進む長さ
fn length_together(one: &[[f64; 2]], other: &[[f64; 2]]) -> f64 {
    let steps = |points: &[[f64; 2]]| -> Vec<[f64; 2]> {
        let pairs = points.windows(2);
        let steps = pairs.map(|pair| [pair[1][0] - pair[0][0], pair[1][1] - pair[0][1]]);
        steps.filter(|step| *step != [0.0; 2]).rev().collect()
    };
    let length = |step: [f64; 2]| step[0].abs() + step[1].abs();
    let shrink = |rest: &mut Vec<[f64; 2]>, step: [f64; 2], by: f64| {
        rest.pop();
        let left = length(step) - by;
        if left > TOUCH {
            rest.push(step.map(|side| side.signum() * side.abs().min(left)));
        }
    };
    let [mut one, mut other] = [steps(one), steps(other)];
    let mut shared = 0.0;
    while let (Some(&a), Some(&b)) = (one.last(), other.last()) {
        let heads = |step: [f64; 2]| step.map(|side| if side == 0.0 { 0.0 } else { side.signum() });
        if heads(a) != heads(b) {
            break;
        }
        let by = length(a).min(length(b));
        shared += by;
        shrink(&mut one, a, by);
        shrink(&mut other, b, by);
    }
    shared
}

/// 別のまとまりの線どうしが、近いまま並ぶ所
#[derive(Debug, Clone)]
pub struct Beside {
    pub lines: [usize; 2],
    pub distance: f64,
    pub length: f64,
    /// 進む向きに沿う線分どうしか (左から右の図では、行の間を通る横の線)
    pub rows: bool,
    /// 両方とも、端の高さで場所の決まる線分か
    pub fixed: bool,
}

/// 道筋を引いた図
#[derive(Debug, Clone)]
pub struct Drawing {
    pub routing: Routing,
    pub nodes: Vec<DrawnNode>,
    pub frames: Vec<DrawnFrame>,
    pub lines: Vec<DrawnLine>,
    /// 引くはずの線 (種類、始点、行き先)
    expected: Vec<(VisibleEdgeKind, u32, u32)>,
}

fn near_at(one: f64, other: f64) -> bool {
    (one - other).abs() <= TOL
}

impl Drawing {
    /// 線の決まりを破った所がない
    #[track_caller]
    pub fn assert_kept(&self, what: &str) {
        let broken = self.broken_rules();
        assert!(broken.is_empty(), "{what}:\n{}", broken.join("\n"));
    }

    /// 行き先のほかのノードの上を通る線。すき間から入る線の端は、行き先の字の手前まで箱の中に入る
    pub fn on_others(&self) -> Vec<Broken> {
        let mut broken = self.on_nodes();
        broken.retain(|broken| {
            let own = format!("ノード {} の上", self.lines[broken.line].target);
            !broken.what.contains(&own)
        });
        broken
    }

    pub fn of(plan: &Plan, routing: Routing) -> Self {
        let flow = plan.direction.unwrap_or(Direction::Lr);
        let parents: HashSet<u32> = plan
            .input
            .tree_edges
            .iter()
            .map(|edge| edge.source)
            .collect();
        let nodes: Vec<DrawnNode> = plan
            .rects
            .iter()
            .map(|(&id, &rect)| {
                let measured = plan.routing.measured.titles.get(&id);
                let open = measured.is_some_and(|title| title.open);
                let down = measured.map_or(TITLE, |title| title.middle);
                let title = rect.y + down.max(ABOVE).min(rect.height);
                let fold = parents.contains(&id).then(|| match flow {
                    Direction::Lr => [right(&rect), if open { title } else { bottom(&rect) }],
                    Direction::Tb => [middle(&rect), bottom(&rect) + FOLD_DROP],
                });
                DrawnNode {
                    id,
                    rect,
                    title,
                    open,
                    fold,
                    direction: flow,
                }
            })
            .collect();
        let edges = plan.edges();
        let drawn = |edge: &VisibleEdge| {
            edge.source != edge.target
                && plan.routing.hidden_root != Some(edge.source)
                && plan.rects.contains_key(&edge.source)
                && plan.rects.contains_key(&edge.target)
        };
        let lines = routing
            .lines
            .iter()
            .map(|line| {
                let edge = &edges[line.edge.expect("図の線")];
                DrawnLine {
                    kind: edge.kind,
                    source: edge.source,
                    target: edge.target,
                    flow,
                    points: line.points.clone(),
                    bundle: line.bundle,
                    arrow: line.arrow,
                    back: line.back,
                    forced: line.forced,
                }
            })
            .collect();
        // 枠のラベルは、枠を書いた順とグループの順が同じ図でだけ置く
        let label_of = |frame: usize, rect: &Rect| {
            let &width = plan.routing.measured.labels.get(&frame)?;
            let mut shifts = routing.label_shifts.iter();
            let shift = shifts.find(|shift| shift.group == frame);
            Some(Rect {
                x: rect.x + shift.map_or(LABEL_INSET, |shift| shift.dx),
                y: rect.y - LABEL_ROW,
                width,
                height: LABEL_ROW,
            })
        };
        Drawing {
            nodes,
            frames: plan
                .outlines
                .iter()
                .enumerate()
                .filter_map(|(frame, outline)| {
                    let rect = (*outline)?;
                    let label = label_of(frame, &rect);
                    Some(DrawnFrame { rect, label })
                })
                .collect(),
            lines,
            expected: edges
                .iter()
                .filter(|edge| drawn(edge))
                .map(|edge| (edge.kind, edge.source, edge.target))
                .collect(),
            routing,
        }
    }

    pub fn line(&self, source: u32, target: u32) -> &DrawnLine {
        let mut found = self
            .lines
            .iter()
            .filter(|line| (line.source, line.target) == (source, target));
        let line = found
            .next()
            .unwrap_or_else(|| panic!("{source} → {target} の線がある"));
        assert!(
            found.next().is_none(),
            "{source} → {target} の線が 1 本だけ"
        );
        line
    }

    /// 集約点の丸ごとの、元の項目の線が全部そろって 1 本になってから、丸に着くまでの長さ
    pub fn met_before_joins(&self) -> Vec<f64> {
        let joins = self.routing.joins.iter();
        let lengths = joins.map(|join| {
            let ways = join.lines_in.iter().map(|&index| {
                let line = &self.routing.lines[index];
                let until = line.join_at.expect("丸を通る線");
                let back = line.points[..=until].iter().rev();
                (self.lines[index].source, back.copied().collect())
            });
            let ways: Vec<(u32, Vec<[f64; 2]>)> = ways.collect();
            let (first, way) = &ways[0];
            let others = ways.iter().filter(|(source, _)| source != first);
            let together = others.map(|(_, other)| length_together(way, other));
            together.reduce(f64::min).unwrap_or(0.0)
        });
        lengths.collect()
    }

    fn node(&self, id: u32) -> &DrawnNode {
        let mut nodes = self.nodes.iter();
        nodes.find(|node| node.id == id).expect("線の端のノード")
    }

    fn each(&self, mut check: impl FnMut(&DrawnLine) -> Option<String>) -> Vec<Broken> {
        let lines = self.lines.iter().enumerate();
        lines
            .filter_map(|(index, line)| {
                let what = check(line)?;
                Some(Broken {
                    line: index,
                    what: format!("{}: {what} {:?}", line.name(), line.points),
                })
            })
            .collect()
    }

    // ---- 線ごとの決まり ----

    /// 引くはずの線と、引いた線が、並びまで同じでない所
    pub fn missing(&self) -> Vec<String> {
        let lines = self.lines.iter();
        let drawn: Vec<_> = lines
            .map(|line| (line.kind, line.source, line.target))
            .collect();
        if drawn == self.expected {
            return Vec::new();
        }
        vec![format!("期待 {:?}、結果 {drawn:?}", self.expected)]
    }

    /// 斜めの線分
    pub fn slanted(&self) -> Vec<Broken> {
        self.each(|line| {
            let mut pairs = line.points.windows(2);
            let slant = pairs.find(|pair| pair[0][0] != pair[1][0] && pair[0][1] != pair[1][1])?;
            Some(format!("斜め {slant:?}"))
        })
    }

    /// 点が 2 つないか、同じ点が続く線
    pub fn repeated(&self) -> Vec<Broken> {
        self.each(|line| {
            if line.points.len() < 2 {
                return Some("点が 2 つない".to_string());
            }
            let mut pairs = line.points.windows(2);
            let same = pairs.find(|pair| pair[0] == pair[1])?;
            Some(format!("同じ点が続く {:?}", same[0]))
        })
    }

    /// 出る所か入る所が、決まりの場所でない線
    pub fn wrong_ends(&self) -> Vec<Broken> {
        self.each(|line| {
            let [start, end] = [*line.points.first()?, *line.points.last()?];
            let near =
                |a: [f64; 2], b: [f64; 2]| (a[0] - b[0]).abs() <= TOL && (a[1] - b[1]).abs() <= TOL;
            let exit = self.exit_of(line);
            if !near(start, exit) && !self.leaves_level_with_child(line, start) {
                return Some(format!("出る所の期待は {exit:?}"));
            }
            let entry = self.entry_of(line);
            (!near(end, entry) && !self.is_levelled(line, end))
                .then(|| format!("入る所の期待は {entry:?}"))
        })
    }

    // 開閉の丸のある親で、高さのわずかに違う子のうち、差のいちばん小さい子に合わせた出口か
    pub fn leaves_level_with_child(&self, line: &DrawnLine, start: [f64; 2]) -> bool {
        let source = self.node(line.source);
        if source.fold.is_none() || source.direction != line.flow {
            return false;
        }
        let (along, across) = match line.flow {
            Direction::Lr => (0, 1),
            Direction::Tb => (1, 0),
        };
        let exit = self.exit_of(line);
        let children = self.lines.iter().filter(|other| {
            other.is_tree() && other.source == line.source && other.flow == line.flow
        });
        let steps = children.map(|child| self.entry_of(child)[across] - exit[across]);
        let least = steps.min_by(|a, b| a.abs().total_cmp(&b.abs()));
        (start[along] - exit[along]).abs() <= TOL
            && least.is_some_and(|step| {
                step.abs() <= EXIT_STEP && (start[across] - exit[across] - step).abs() <= TOL
            })
    }

    /// 出る所。わずかに違う子の高さに合わせるずれは入れない
    pub fn exit_of(&self, line: &DrawnLine) -> [f64; 2] {
        let node = self.node(line.source);
        let rect = &node.rect;
        match line.flow {
            Direction::Lr if node.open && node.direction == Direction::Lr => {
                [right(rect), node.title]
            }
            Direction::Lr => [right(rect), bottom(rect)],
            Direction::Tb => match node.fold {
                Some([x, y]) if node.direction == Direction::Tb => [x, y + FOLD_RADIUS],
                _ => [middle(rect), bottom(rect)],
            },
        }
    }

    /// 入る所。小さな段をなくすためのずれは入れない
    pub fn entry_of(&self, line: &DrawnLine) -> [f64; 2] {
        let node = self.node(line.target);
        let rect = &node.rect;
        let both = self.has_tree_into(line.target) && self.has_arrow_into(line.target);
        let is_open = node.open && node.direction == Direction::Lr;
        let shift = BOTH_SHIFT.min(rect.width / 2.0 - 2.0).max(0.0);
        match (line.flow, line.is_tree()) {
            (Direction::Lr, true) if is_open && both => [rect.x, node.title + OPEN_TREE_DROP],
            (Direction::Lr, true) if is_open => [rect.x, node.title],
            (Direction::Lr, true) => [rect.x, bottom(rect)],
            (Direction::Lr, false) if is_open && both => [rect.x, node.title - OPEN_ARROW_LIFT],
            (Direction::Lr, false) => [rect.x, node.title],
            (Direction::Tb, true) if both => [middle(rect) - shift, rect.y],
            (Direction::Tb, true) => [middle(rect), rect.y],
            (Direction::Tb, false) if line.back => {
                [middle(rect) + shift, bottom(rect) + ARROW_ABOVE]
            }
            (Direction::Tb, false) => [middle(rect), rect.y - ARROW_ABOVE],
        }
    }

    fn has_tree_into(&self, id: u32) -> bool {
        let mut lines = self.lines.iter();
        lines.any(|line| line.target == id && line.is_tree())
    }
    fn has_arrow_into(&self, id: u32) -> bool {
        let mut lines = self.lines.iter();
        lines.any(|line| line.target == id && !line.is_tree())
    }

    // 小さな段をなくすために、同じ行き先へまっすぐ入る線の出口に合わせた高さか
    fn is_levelled(&self, line: &DrawnLine, end: [f64; 2]) -> bool {
        let node = self.node(line.target);
        if line.is_tree() || line.flow != Direction::Lr || (end[0] - node.rect.x).abs() > TOL {
            return false;
        }
        let reach = if self.has_tree_into(line.target) {
            STEP_WITH_TREE
        } else {
            STEP_ALONE
        };
        let step = (end[1] - node.title).abs();
        let mut lines = self.lines.iter();
        // 曲がって着く矢印は、手前を進んできた高さのまま入ることがある
        step <= reach + TOL
            && lines.any(|other| {
                other.target == line.target
                    && !other.is_tree()
                    && other
                        .points
                        .last()
                        .is_some_and(|last| near_at(last[1], end[1]))
                    && match other.bends() {
                        0 => near_at(other.points[0][1], end[1]),
                        _ => step < STEP_LEFT,
                    }
            })
    }

    /// ノードの上を通る線 (自分の始点と行き先も含む)
    pub fn on_nodes(&self) -> Vec<Broken> {
        self.each(|line| {
            let stretches = line.stretches();
            let mut nodes = self.nodes.iter();
            let hit = nodes.find(|node| stretches.iter().any(|part| part.enters(&node.rect)))?;
            Some(format!("ノード {} の上 {:?}", hit.id, hit.rect))
        })
    }

    /// ほかのノードとの空きが、左右 5、上 1、下 6 より狭い線
    pub fn near_nodes(&self) -> Vec<Broken> {
        self.each(|line| {
            let stretches = line.stretches();
            let mut others = self
                .nodes
                .iter()
                .filter(|node| node.id != line.source && node.id != line.target)
                .filter(|node| node.rect.width > 0.0 && node.rect.height > 0.0);
            let hit = others.find(|node| {
                let around = around(&node.rect);
                stretches.iter().any(|part| part.enters(&around))
            })?;
            Some(format!("ノード {} に近い {:?}", hit.id, hit.rect))
        })
    }

    /// 開閉の丸の上を通る線 (自分の始点の丸は除く)
    pub fn on_folds(&self) -> Vec<Broken> {
        self.each(|line| {
            let stretches = line.stretches();
            let mut others = self.nodes.iter().filter(|node| node.id != line.source);
            let hit = others.find(|node| {
                node.fold.is_some_and(|[x, y]| {
                    stretches.iter().any(|part| {
                        let (along, across) = if part.level { (x, y) } else { (y, x) };
                        let beyond = (part.low() - along).max(along - part.high()).max(0.0);
                        beyond.hypot(part.at() - across) < FOLD_RADIUS - TOUCH
                    })
                })
            })?;
            Some(format!("ノード {} の開閉の丸の上", hit.id))
        })
    }

    /// 戻る線のほかで、進む向きと逆へ戻る線
    pub fn backward(&self) -> Vec<Broken> {
        self.each(|line| {
            let stretches = line.stretches();
            let mut along = stretches
                .iter()
                .filter(|part| part.level == (line.flow == Direction::Lr));
            let lost = along.find(|part| !line.back && part.step() < 0.0)?;
            Some(format!("{} 戻る", -lost.step()))
        })
    }

    /// 三角の手前のまっすぐが 13 より短い矢印
    pub fn short_arrows(&self) -> Vec<Broken> {
        self.each(|line| {
            let last = line.stretches().last()?.length();
            (line.arrow && last < ARROW_RUN - TOL).then(|| format!("三角の手前が {last}"))
        })
    }

    /// ツリーの線の分かれ目が、同じ親の子どうしでそろっていない所 (分かれ目の先でよけた線も、分かれ目は同じ)
    pub fn split_forks(&self) -> Vec<String> {
        let mut forks: IndexMap<u32, Vec<f64>> = IndexMap::new();
        for line in self.lines.iter().filter(|line| line.is_tree()) {
            if let [first, _, ..] = line.stretches().as_slice() {
                let turn = first.to[usize::from(line.flow == Direction::Tb)];
                forks.entry(line.source).or_default().push(turn);
            }
        }
        let forks = forks.into_iter();
        forks
            .filter(|(_, turns)| turns.iter().any(|turn| (turn - turns[0]).abs() > TOL))
            .map(|(parent, turns)| format!("ノード {parent} の分かれ目が {turns:?}"))
            .collect()
    }

    /// 同じ始点の線が、出口から 12 までか、行き先のすぐ手前で分かれる所
    pub fn early_branches(&self) -> Vec<Broken> {
        let mut found = Vec::new();
        let usable = |line: &DrawnLine| !line.forced && !line.back;
        for (index, line) in self.lines.iter().enumerate() {
            for other in &self.lines {
                if line.source != other.source
                    || line.target == other.target
                    || line.points.first() != other.points.first()
                    || !usable(line)
                    || !usable(other)
                {
                    continue;
                }
                let own = line.stretches();
                let Some(shared) = shared_run(&own, &other.stretches()) else {
                    continue;
                };
                let rest = own.iter().map(Stretch::length).sum::<f64>() - shared;
                // まっすぐの矢印からは、ほかの線が、子の手前の決まった所 (分かれ目の線) で分かれていく
                let is_passed = own.len() == 1;
                let least = if line.arrow && !is_passed {
                    ARROW_RUN
                } else {
                    CHILD_RUN
                };
                if shared < LEAVE - TOL || (rest > TOUCH && rest < least - TOL) {
                    let what = format!(
                        "{} と {}: 出口から {shared} で分かれ、行き先まで {rest}",
                        line.name(),
                        other.name()
                    );
                    found.push(Broken { line: index, what });
                }
            }
        }
        found
    }

    /// 枠の辺と 12 より長く並び、13.5 より近い線
    pub fn near_frames(&self) -> Vec<Broken> {
        self.each(|line| {
            let stretches = line.stretches();
            self.frames.iter().find_map(|DrawnFrame { rect, .. }| {
                let sides = [
                    (false, rect.x, [rect.y, bottom(rect)]),
                    (false, right(rect), [rect.y, bottom(rect)]),
                    (true, rect.y, [rect.x, right(rect)]),
                    (true, bottom(rect), [rect.x, right(rect)]),
                ];
                let (_, side, _) = sides.into_iter().find(|&(level, at, [low, high])| {
                    stretches.iter().any(|part| {
                        part.level == level
                            && (part.at() - at).abs() < FRAME_NEAR
                            && part.high().min(high) - part.low().max(low) > FRAME_NEAR_LENGTH
                    })
                })?;
                Some(format!("枠の辺 {side} に近い"))
            })
        })
    }

    /// 枠のラベルの上を通る線
    pub fn on_labels(&self) -> Vec<Broken> {
        self.each(|line| {
            let stretches = line.stretches();
            let mut labels = self.frames.iter().filter_map(|frame| frame.label);
            let hit = labels.find(|label| stretches.iter().any(|part| part.enters(label)))?;
            Some(format!("枠のラベルの上 {hit:?}"))
        })
    }

    /// 線 1 本ずつの決まりの全部 (同じ始点の線の分かれ方 early_branches は別)。
    /// よけるのをあきらめた線は、形と端だけを見る
    pub fn broken_rules(&self) -> Vec<String> {
        let shape = [self.slanted(), self.repeated(), self.wrong_ends()];
        let road = [
            self.on_nodes(),
            self.near_nodes(),
            self.on_folds(),
            self.backward(),
            self.short_arrows(),
            self.near_frames(),
            self.on_labels(),
        ];
        let road = road.into_iter().flatten();
        let mut found = self.missing();
        found.extend(shape.into_iter().flatten().map(|broken| broken.what));
        found.extend(
            road.filter(|broken| !self.lines[broken.line].forced)
                .map(|broken| broken.what),
        );
        found.extend(self.split_forks());
        found
    }

    // ---- 線どうしの決まり ----

    /// 別のまとまりの線が交わる数。同じ所で重なる線は 1 本に数える
    pub fn crossings(&self) -> usize {
        let mut found: BTreeSet<(u32, u32, i64, i64)> = BTreeSet::new();
        let parts: Vec<(u32, Stretch)> = self
            .lines
            .iter()
            .flat_map(|line| line.stretches().into_iter().map(|part| (line.bundle, part)))
            .collect();
        for (first, level) in parts.iter().filter(|(_, part)| part.level) {
            for (second, upright) in parts.iter().filter(|(_, part)| !part.level) {
                let inside =
                    |part: &Stretch, at: f64| part.low() + TOUCH < at && at < part.high() - TOUCH;
                if first != second && inside(level, upright.at()) && inside(upright, level.at()) {
                    let place = |value: f64| (value * 16.0).round() as i64;
                    let (low, high) = (*first.min(second), *first.max(second));
                    found.insert((low, high, place(upright.at()), place(level.at())));
                }
            }
        }
        found.len()
    }

    /// 別のまとまりの線どうしが、distance より近いまま length より長く並ぶ所。
    /// 重なってよい所 (同じ行き先へ入る終わりの線分どうし、同じ始点から出る始めの線分どうし) は除く
    pub fn beside(&self, distance: f64, length: f64) -> Vec<Beside> {
        struct Part {
            line: usize,
            part: Stretch,
            is_first: bool,
            is_last: bool,
        }
        let parts: Vec<Part> = self
            .lines
            .iter()
            .enumerate()
            .flat_map(|(line, drawn)| {
                let stretches = drawn.stretches();
                let count = stretches.len();
                let numbered = stretches.into_iter().enumerate();
                numbered.map(move |(index, part)| Part {
                    line,
                    part,
                    is_first: index == 0,
                    is_last: index + 1 == count,
                })
            })
            .collect();
        let mut found = Vec::new();
        for (index, a) in parts.iter().enumerate() {
            for b in &parts[index + 1..] {
                let [one, other] = [&self.lines[a.line], &self.lines[b.line]];
                let apart = (a.part.at() - b.part.at()).abs();
                let run = shared_length(&a.part, &b.part);
                if one.bundle == other.bundle
                    || a.part.level != b.part.level
                    || apart >= distance
                    || run <= length
                    || (a.is_last && b.is_last && one.target == other.target)
                    || (a.is_first && b.is_first && one.source == other.source)
                {
                    continue;
                }
                found.push(Beside {
                    lines: [a.line, b.line],
                    distance: apart,
                    length: run,
                    rows: a.part.level == (one.flow == Direction::Lr),
                    fixed: (a.is_first || a.is_last) && (b.is_first || b.is_last),
                });
            }
        }
        found
    }

    /// 始点も行き先も違う 2 本が重なって、1 本の線に見える所。ツリーの線どうしと、親の幹と子へ入る矢印と、よけるのをあきらめた線は除く
    pub fn merged(&self) -> Vec<Beside> {
        let leads_to = |trunk: &DrawnLine, arrow: &DrawnLine| {
            let mut trees = self.lines.iter().filter(|line| line.is_tree());
            trunk.is_tree()
                && trees.any(|line| line.source == trunk.source && line.target == arrow.target)
        };
        let mut found = self.beside(1.0, 12.0);
        found.retain(|beside| {
            let [one, other] = beside.lines.map(|line| &self.lines[line]);
            let is_related = one.source == other.source
                || one.target == other.target
                || (one.is_tree() && other.is_tree())
                || leads_to(one, other)
                || leads_to(other, one);
            !(is_related || one.forced || other.forced)
        });
        found
    }

    // ---- 通れる道があるか ----

    /// まっすぐか 2 回の曲がりで、決まりを守って行き先へ着けるか (左から右の線)
    pub fn has_bent_path(&self, line: &DrawnLine) -> bool {
        let grid = Grid::of(self, line);
        let Grid { from, to, .. } = grid;
        if from[1] == to[1] && grid.is_clear([from, to]) {
            return true;
        }
        grid.columns.iter().any(|&x| {
            let turns = [[x, from[1]], [x, to[1]]];
            grid.is_clear([from, turns[0]]) && grid.is_clear(turns) && grid.is_clear([turns[1], to])
        })
    }

    /// 進む向きと逆へ戻らず、何回曲がってもよいとして、行き先へ着けるか (左から右の線)
    pub fn has_path(&self, line: &DrawnLine) -> bool {
        let grid = Grid::of(self, line);
        let Grid { from, to, .. } = grid;
        let [Some(&first), Some(&last)] = [grid.columns.first(), grid.columns.last()] else {
            return false;
        };
        if !grid.is_clear([from, [first, from[1]]]) || !grid.is_clear([[last, to[1]], to]) {
            return false;
        }
        let mut reached: Vec<bool> = grid.rows.iter().map(|&y| y == from[1]).collect();
        for (index, &x) in grid.columns.iter().enumerate() {
            // 縦に動ける所まで広げる
            let steps: Vec<bool> = grid
                .rows
                .windows(2)
                .map(|pair| grid.is_clear([[x, pair[0]], [x, pair[1]]]))
                .collect();
            for at in 1..reached.len() {
                reached[at] |= reached[at - 1] && steps[at - 1];
            }
            for at in (1..reached.len()).rev() {
                reached[at - 1] |= reached[at] && steps[at - 1];
            }
            if let Some(&next) = grid.columns.get(index + 1) {
                for (at, &y) in grid.rows.iter().enumerate() {
                    reached[at] = reached[at] && grid.is_clear([[x, y], [next, y]]);
                }
            }
        }
        let mut rows = grid.rows.iter().zip(reached);
        rows.any(|(&y, reached)| reached && y == to[1])
    }
}

// 広げた矩形
pub fn around(rect: &Rect) -> Rect {
    Rect {
        x: rect.x - SIDE,
        y: rect.y - ABOVE,
        width: rect.width + SIDE * 2.0,
        height: rect.height + ABOVE + BELOW,
    }
}

// 2 本の線が、始まりから同じ所を通る長さ。最後まで同じなら None
fn shared_run(own: &[Stretch], other: &[Stretch]) -> Option<f64> {
    let mut shared = 0.0;
    for (a, b) in own.iter().zip(other) {
        if a.level != b.level || (a.step() > 0.0) != (b.step() > 0.0) {
            return Some(shared);
        }
        shared += a.length().min(b.length());
        if (a.length() - b.length()).abs() > TOUCH {
            return Some(shared);
        }
    }
    None
}

// 1 本の線の通り道の候補。どの道も、縦の線分は障害物の左右の辺か両端の限りまで、横の線分は障害物の上下の辺か
// 両端の高さまでずらせるので、その座標だけを試せば足りる。
// 障害物はわずかに広げて置き、幅がちょうど 0 の通り道は「ない」とする (丸めの差で答えが割れるため)
struct Grid {
    from: [f64; 2],
    to: [f64; 2],
    columns: Vec<f64>,
    rows: Vec<f64>,
    blocks: Vec<Rect>,
}

const SLACK: f64 = 0.02;

impl Grid {
    fn of(drawing: &Drawing, line: &DrawnLine) -> Self {
        let [from, to] = [drawing.exit_of(line), drawing.entry_of(line)];
        let mut blocks = Vec::new();
        for node in &drawing.nodes {
            if node.id != line.source && node.id != line.target {
                blocks.push(around(&node.rect));
            }
            if let Some([x, y]) = node.fold.filter(|_| node.id != line.source) {
                blocks.push(Rect {
                    x: x - FOLD_REACH,
                    y: y - FOLD_REACH,
                    width: FOLD_REACH * 2.0,
                    height: FOLD_REACH * 2.0,
                });
            }
        }
        for block in &mut blocks {
            block.x -= SLACK;
            block.y -= SLACK;
            block.width += SLACK * 2.0;
            block.height += SLACK * 2.0;
        }
        let [low, high] = [from[0] + LEAVE, to[0] - ARROW_RUN];
        let sides = blocks.iter().flat_map(|block| [block.x, right(block)]);
        let mut columns: Vec<f64> = sides
            .chain([low, high])
            .filter(|&x| low <= x && x <= high)
            .collect();
        let levels = blocks.iter().flat_map(|block| [block.y, bottom(block)]);
        let mut rows: Vec<f64> = levels.chain([from[1], to[1]]).collect();
        for values in [&mut columns, &mut rows] {
            values.sort_by(f64::total_cmp);
            values.dedup();
        }
        Grid {
            from,
            to,
            columns,
            rows,
            blocks,
        }
    }

    // 横か縦の線分が、どの障害物の内側も通らないか
    fn is_clear(&self, [a, b]: [[f64; 2]; 2]) -> bool {
        let [left, right_end] = [a[0].min(b[0]), a[0].max(b[0])];
        let [top, bottom_end] = [a[1].min(b[1]), a[1].max(b[1])];
        !self.blocks.iter().any(|block| {
            left < right(block)
                && right_end > block.x
                && top < bottom(block)
                && bottom_end > block.y
        })
    }
}

// ---- 乱数の図 ----

/// 種の決まった乱数 (splitmix64)
pub struct Dice(u64);

impl Dice {
    pub fn new(seed: u64) -> Self {
        Dice(seed)
    }
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        mixed ^ (mixed >> 31)
    }
    /// 0 以上 count 未満
    pub fn below(&mut self, count: usize) -> usize {
        (self.next() % count as u64) as usize
    }
    /// low 以上 high 以下。1/8 の刻み
    pub fn between(&mut self, low: f64, high: f64) -> f64 {
        low + self.below(((high - low) * 8.0) as usize + 1) as f64 / 8.0
    }
    pub fn shuffle<T>(&mut self, items: &mut [T]) {
        for last in (1..items.len()).rev() {
            items.swap(last, self.below(last + 1));
        }
    }
}

/// 親と子の間隔
const COLUMN_GAP: f64 = 52.0;

/// ツリー 1 つと、その中の relations を図に足す。左の端は x = 0、いちばん上は y = top。足したノードの番号を返す。
/// 並べ方は、子を親の右に 52 空けて縦に積み、親を子の真ん中の高さに置く形。行き先を線の届く所まで送ることはしないので、
/// 着けない線と、左へ戻る線も混ざる
pub fn random_family(plan: &mut Plan, dice: &mut Dice, top: f64, relations: usize) -> Vec<u32> {
    struct Sprout {
        parent: Option<usize>,
        depth: u32,
        children: Vec<usize>,
        place: Rect,
    }
    let mut sprouts: Vec<Sprout> = Vec::new();
    let count = 8 + dice.below(8);
    for index in 0..count {
        let shallow: Vec<usize> = (0..index).filter(|&at| sprouts[at].depth < 5).collect();
        let parent = (index > 0).then(|| shallow[dice.below(shallow.len())]);
        if let Some(parent) = parent {
            sprouts[parent].children.push(index);
        }
        let left = parent.map_or(0.0, |parent| right(&sprouts[parent].place) + COLUMN_GAP);
        sprouts.push(Sprout {
            parent,
            depth: parent.map_or(2, |parent| sprouts[parent].depth + 1),
            children: Vec::new(),
            place: rect((left, 0.0, dice.between(40.0, 220.0), 20.0)),
        });
    }
    // 葉を上から積み、親は子の真ん中へ。戻りがけの順に回す
    let mut next_top = top;
    let mut waiting = vec![(0, false)];
    let mut last_parent = None;
    while let Some((index, is_done)) = waiting.pop() {
        let children = sprouts[index].children.clone();
        if children.is_empty() {
            // 違う親の行の間は、同じ親より広い
            if last_parent.is_some_and(|parent| parent != sprouts[index].parent) {
                next_top += 5.0;
            }
            last_parent = Some(sprouts[index].parent);
            let height = if dice.below(5) == 0 {
                dice.between(30.0, 70.0)
            } else {
                20.0
            };
            sprouts[index].place.y = next_top;
            sprouts[index].place.height = height;
            next_top += height + 5.0 + 1.0 + 3.0 / 2f64.powi(sprouts[index].depth as i32);
        } else if is_done {
            let ends = [children[0], children[children.len() - 1]];
            let [first, last] = ends.map(|child| sprouts[child].place.y);
            sprouts[index].place.y = (first + last) / 2.0;
        } else {
            waiting.push((index, true));
            waiting.extend(children.iter().rev().map(|&child| (child, false)));
        }
    }
    let mut ids: Vec<u32> = Vec::new();
    for sprout in &sprouts {
        let place = sprout.place;
        let place = (place.x, place.y, place.width, place.height);
        ids.push(match sprout.parent {
            Some(parent) => plan.child(ids[parent], place),
            None => plan.alone(sprout.depth, place),
        });
    }
    let mut used: HashSet<(usize, usize)> = HashSet::new();
    for _ in 0..relations {
        let source = dice.below(count);
        let ahead: Vec<usize> = (0..count)
            .filter(|&at| sprouts[at].place.x > right(&sprouts[source].place))
            .collect();
        // 5 回に 1 回は、向きを選ばない
        let target = if ahead.is_empty() || dice.below(5) == 0 {
            dice.below(count)
        } else {
            ahead[dice.below(ahead.len())]
        };
        if source != target && used.insert((source, target)) {
            plan.relate(ids[source], ids[target]);
        }
    }
    ids
}

/// 種ごとに、ツリー 1 つの図を作って check に渡す
pub fn for_random_plans(seeds: std::ops::Range<u64>, relations: usize, check: impl Fn(u64, &Plan)) {
    for seed in seeds {
        let mut plan = Plan::new();
        random_family(&mut plan, &mut Dice::new(seed), 0.0, relations);
        check(seed, &plan);
    }
}

// ---- 比べる ----

/// 点の列が、許容の中で期待と同じか
#[track_caller]
pub fn assert_points(line: &DrawnLine, expected: &[[f64; 2]]) {
    let same = line.points.len() == expected.len()
        && line
            .points
            .iter()
            .flatten()
            .zip(expected.iter().flatten())
            .all(|(actual, expected)| (actual - expected).abs() <= TOL);
    assert!(
        same,
        "{}\n  期待 {expected:?}\n  結果 {:?}",
        line.name(),
        line.points
    );
}

#[track_caller]
pub fn assert_near(actual: f64, expected: f64, what: &str) {
    assert!(
        (actual - expected).abs() <= TOL,
        "{what}: 期待 {expected}、結果 {actual}"
    );
}

/// 線ごとの点。同じ図を引き直した結果と比べるため
pub fn points_by_line(drawing: &Drawing) -> HashMap<(VisibleEdgeKind, u32, u32), Vec<[f64; 2]>> {
    let lines = drawing.lines.iter();
    lines
        .map(|line| ((line.kind, line.source, line.target), line.points.clone()))
        .collect()
}
