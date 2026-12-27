// 線を 1 本ずつ足していくグラフで、次の線を足すと閉路になるか (行き先から始点へ、すでに道があるか) を調べる。
// どの線も前から後ろへ向く頂点の並びを保っておく。並びで後ろの頂点から前の頂点へは道がないので、並びに沿う線はたどらずに足せる。
// 並びに逆らう線は、並びでその両端の間にいる頂点だけを、行き先から先へと、始点から元へと、線 1 本ずつ交互にたどる。
// 片側をたどり尽くせば道はなく、その側の頂点だけを相手の向こうへ動かせば並びが直る。かかる手間は短いほうの側の 2 倍で済むので、
// 長い鎖を端から伸ばす文書でも、線ごとに鎖の全部をたどり直さない
use std::collections::HashMap;

// 片側のたどり
#[derive(Default)]
struct Walk {
    // 頂点ごとの、次の頂点の一覧 (先へたどる側では行き先、元へたどる側では来た元)
    edges: Vec<Vec<usize>>,
    // 頂点ごとの、最後に訪れた回
    seen: Vec<u32>,
    // この回に訪れた頂点。前から順に線を見る
    visited: Vec<usize>,
    // いま見ている頂点 (visited の添字) と、次に見る線
    current: (usize, usize),
}

enum Step {
    // 新しく訪れた頂点
    Visited(usize),
    // 訪れたことのある頂点か範囲の外の頂点への線か、次の頂点への移動
    Nothing,
    // たどり尽くした
    Finished,
}

impl Walk {
    fn add_vertex(&mut self) {
        self.edges.push(Vec::new());
        self.seen.push(0);
    }

    fn start(&mut self, vertex: usize, round: u32) {
        self.visited.clear();
        self.visited.push(vertex);
        self.seen[vertex] = round;
        self.current = (0, 0);
    }

    // 線を 1 本だけ見る。within に当たらない頂点へは進まない
    fn step(&mut self, round: u32, within: impl Fn(usize) -> bool) -> Step {
        let (at, next) = self.current;
        let Some(&vertex) = self.visited.get(at) else {
            return Step::Finished;
        };
        let Some(&target) = self.edges[vertex].get(next) else {
            self.current = (at + 1, 0);
            return Step::Nothing;
        };
        self.current.1 += 1;
        if self.seen[target] == round || !within(target) {
            return Step::Nothing;
        }
        self.seen[target] = round;
        self.visited.push(target);
        Step::Visited(target)
    }
}

// 隣り合う頂点の札の間隔。間に入れた頂点の札は、間隔を割って決める
const SPACING: i64 = 1 << 32;

// 頂点の並び。前後は札の大小で比べる。間に入れられなくなったときだけ、全部の札を付け直す
#[derive(Default)]
struct Order {
    labels: Vec<i64>,
    // 並びの前と後ろの頂点
    before: Vec<Option<usize>>,
    after: Vec<Option<usize>>,
    first: Option<usize>,
    last: Option<usize>,
}

impl Order {
    // 並びの終わりに頂点を足す
    fn push(&mut self) {
        let vertex = self.labels.len();
        self.labels.push(0);
        self.before.push(None);
        self.after.push(None);
        self.link(&[vertex], self.last);
    }

    // vertices を、今の前後のまま previous のすぐ後ろ (None なら先頭) へ動かす。previous は vertices に入っていないこと
    fn move_after(&mut self, vertices: &mut [usize], previous: Option<usize>) {
        vertices.sort_unstable_by_key(|&vertex| self.labels[vertex]);
        for &vertex in vertices.iter() {
            let (before, after) = (self.before[vertex], self.after[vertex]);
            *self.after_of(before) = after;
            *self.before_of(after) = before;
        }
        self.link(vertices, previous);
    }

    // 並びにいない vertices を、この順で previous のすぐ後ろへ入れる
    fn link(&mut self, vertices: &[usize], previous: Option<usize>) {
        let next = *self.after_of(previous);
        let mut last = previous;
        for &vertex in vertices {
            *self.after_of(last) = Some(vertex);
            self.before[vertex] = last;
            last = Some(vertex);
        }
        *self.after_of(last) = next;
        *self.before_of(next) = last;

        let count = vertices.len() as i64;
        let label = |vertex: Option<usize>| vertex.map(|vertex| self.labels[vertex]);
        let (start, step) = match (label(previous), label(next)) {
            (Some(low), Some(high)) => (Some(low), (high - low) / (count + 1)),
            (Some(low), None) => (Some(low), SPACING),
            (None, Some(high)) => (high.checked_sub(SPACING * (count + 1)), SPACING),
            (None, None) => (Some(0), SPACING),
        };
        match start.filter(|start| step > 0 && start.checked_add(step * (count + 1)).is_some()) {
            Some(start) => {
                for (place, &vertex) in (1..).zip(vertices) {
                    self.labels[vertex] = start + step * place;
                }
            }
            None => self.label_all(),
        }
    }

    fn label_all(&mut self) {
        let mut current = self.first;
        let mut label = 0;
        while let Some(vertex) = current {
            self.labels[vertex] = label;
            label += SPACING;
            current = self.after[vertex];
        }
    }

    fn after_of(&mut self, vertex: Option<usize>) -> &mut Option<usize> {
        match vertex {
            Some(vertex) => &mut self.after[vertex],
            None => &mut self.first,
        }
    }

    fn before_of(&mut self, vertex: Option<usize>) -> &mut Option<usize> {
        match vertex {
            Some(vertex) => &mut self.before[vertex],
            None => &mut self.last,
        }
    }
}

// 道を探した答え
#[derive(Clone, Copy, PartialEq)]
enum Path {
    Found,
    // 道がなく、先へ (元へ) たどる側をたどり尽くした
    NoneAhead,
    NoneBehind,
}

/// 番号 (0 から続く) が頂点のグラフ。線を足す前に、その線が閉路を作るかを reaches で確かめて使う
#[derive(Default)]
pub(crate) struct OrderedGraph {
    forward: Walk,
    backward: Walk,
    // たどるたびに 1 つ進める。印を書いた回と比べるので、印を消して回らずに済む
    round: u32,
    // どの線も前から後ろへ向く並び。閉路を閉じる線を足したあとは並べられないので None で、範囲を限らずにたどる
    order: Option<Order>,
    // 最後にたどった (始点, 終点) と答え。続けて逆向きの線を足すときに、たどり直さずに使う
    last: Option<(usize, usize, Path)>,
}

impl OrderedGraph {
    pub(crate) fn new() -> Self {
        OrderedGraph {
            order: Some(Order::default()),
            ..OrderedGraph::default()
        }
    }

    /// 並びの終わりに頂点を足す
    pub(crate) fn add_vertex(&mut self) {
        self.forward.add_vertex();
        self.backward.add_vertex();
        if let Some(order) = &mut self.order {
            order.push();
        }
    }

    /// 頂点を足し、sources のどれからもその頂点へ線を引く。並びでは、sources のいちばん後ろのすぐ後ろに置く
    /// (終わりに置くと、足した頂点から途中の頂点へ引く線が、どれも並びに逆らう)。足した頂点の番号を返す
    pub(crate) fn add_vertex_after(&mut self, sources: &[usize]) -> usize {
        let vertex = self.forward.edges.len();
        self.add_vertex();
        if let Some(order) = &mut self.order
            && let Some(&last) = sources.iter().max_by_key(|&&source| order.labels[source])
        {
            order.move_after(&mut [vertex], Some(last));
        }
        for &source in sources {
            self.add_edge(source, vertex);
        }
        vertex
    }

    /// from から to へ道があるか。同じ頂点なら真
    pub(crate) fn reaches(&mut self, from: usize, to: usize) -> bool {
        if from == to {
            return true;
        }
        if let Some(Order { labels, .. }) = &self.order
            && labels[from] > labels[to]
        {
            return false;
        }
        self.search(from, to) == Path::Found
    }

    pub(crate) fn add_edge(&mut self, source: usize, target: usize) {
        let against = |order: &Order| order.labels[source] > order.labels[target];
        if self.order.as_ref().is_some_and(against) {
            let path = match self.last {
                Some((from, to, path)) if (from, to) == (target, source) => path,
                _ => self.search(target, source),
            };
            match (path, &mut self.order) {
                (Path::NoneAhead, Some(order)) => {
                    order.move_after(&mut self.forward.visited, Some(source));
                }
                (Path::NoneBehind, Some(order)) => {
                    let previous = order.before[target];
                    order.move_after(&mut self.backward.visited, previous);
                }
                _ => self.order = None,
            }
        }
        self.last = None;
        self.forward.edges[source].push(target);
        self.backward.edges[target].push(source);
    }

    // 並びがあれば、from より前と to より後ろの頂点は道に入らないので見ない
    fn search(&mut self, from: usize, to: usize) -> Path {
        self.round += 1;
        let round = self.round;
        self.forward.start(from, round);
        self.backward.start(to, round);
        let labels = self.order.as_ref().map(|order| &order.labels);
        let upto = |vertex: usize| labels.is_none_or(|labels| labels[vertex] <= labels[to]);
        let since = |vertex: usize| labels.is_none_or(|labels| labels[vertex] >= labels[from]);
        let path = loop {
            match self.forward.step(round, upto) {
                Step::Visited(vertex) if self.backward.seen[vertex] == round => break Path::Found,
                Step::Finished => break Path::NoneAhead,
                _ => {}
            }
            match self.backward.step(round, since) {
                Step::Visited(vertex) if self.forward.seen[vertex] == round => break Path::Found,
                Step::Finished => break Path::NoneBehind,
                _ => {}
            }
        };
        self.last = Some((from, to, path));
        path
    }
}

/// ノードの id が頂点のグラフ。出ていく線を持てるのは、初めに渡したノードだけ。ほかのノードは線の終点としてだけ現れ、
/// 始点になる線は黙って落とす。初めの線に閉路があってもよい (答えは、足した線の全部の上で道があるかどうか)
pub(crate) struct CycleCheck {
    // id → 頂点の番号。初めに渡したノードが先に並ぶ
    vertices: HashMap<u32, usize>,
    // 初めに渡したノードの数
    listed: usize,
    graph: OrderedGraph,
}

impl CycleCheck {
    pub(crate) fn new(ids: impl IntoIterator<Item = u32>) -> CycleCheck {
        let mut check = CycleCheck {
            vertices: HashMap::new(),
            listed: 0,
            graph: OrderedGraph::new(),
        };
        for id in ids {
            check.vertex_of(id);
        }
        check.listed = check.vertices.len();
        check
    }

    fn vertex_of(&mut self, id: u32) -> usize {
        let next = self.vertices.len();
        let vertex = *self.vertices.entry(id).or_insert(next);
        if vertex == next {
            self.graph.add_vertex();
        }
        vertex
    }

    pub(crate) fn add_edge(&mut self, source: u32, target: u32) {
        let Some(&from) = self.vertices.get(&source).filter(|&&at| at < self.listed) else {
            return;
        };
        let to = self.vertex_of(target);
        self.graph.add_edge(from, to);
    }

    /// from から to へ道があるか。同じノードなら、グラフになくても真
    pub(crate) fn reaches(&mut self, from: u32, to: u32) -> bool {
        if from == to {
            return true;
        }
        match (self.vertices.get(&from), self.vertices.get(&to)) {
            (Some(&from), Some(&to)) => self.graph.reaches(from, to),
            _ => false,
        }
    }
}

/// 番号 (0 から続く) が頂点のグラフに、閉路にならない線だけを足していく。初めの線は、どれも番号の小さいほうから大きいほうへ向くこと
pub(crate) struct AcyclicEdges {
    successors: Vec<Vec<usize>>,
    // 番号の順に逆らう線が初めて出たときに作る。それまでは番号の順がそのまま並びになる
    graph: Option<OrderedGraph>,
}

impl AcyclicEdges {
    pub(crate) fn new(successors: Vec<Vec<usize>>) -> Self {
        AcyclicEdges {
            successors,
            graph: None,
        }
    }

    /// 線を足す。足すと閉路になるなら、足さずに false を返す
    pub(crate) fn add(&mut self, source: usize, target: usize) -> bool {
        if self.graph.is_some() || source >= target {
            let successors = &self.successors;
            let graph = self.graph.get_or_insert_with(|| {
                let mut graph = OrderedGraph::new();
                for _ in successors {
                    graph.add_vertex();
                }
                for (from, list) in successors.iter().enumerate() {
                    for &to in list {
                        graph.add_edge(from, to);
                    }
                }
                graph
            });
            if graph.reaches(target, source) {
                return false;
            }
            graph.add_edge(source, target);
        }
        self.successors[source].push(target);
        true
    }

    pub(crate) fn into_successors(self) -> Vec<Vec<usize>> {
        self.successors
    }
}

#[cfg(test)]
mod tests {
    use indexmap::IndexMap;

    use super::*;
    use crate::model::model::reaches;

    struct Random(u64);

    impl Random {
        fn below(&mut self, limit: u32) -> u32 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((self.0 >> 33) as u32) % limit
        }
    }

    // 線を記述順に足していき、閉路になる線は足さない。各線が閉路になったかを、行き先から全部たどる方法と比べる
    #[test]
    fn cycle_check_agrees_with_following_everything() {
        let mut random = Random(20_261_226);
        let (mut closing, mut added) = (0, 0);
        for _ in 0..6_000 {
            let listed = 2 + random.below(11);
            // 一覧にない id も線の端に現れる
            let stray = random.below(3) == 0;
            let any = |random: &mut Random| {
                if stray && random.below(6) == 0 {
                    90 + random.below(3)
                } else {
                    1 + random.below(listed)
                }
            };
            let mut graph = CycleCheck::new(1..=listed);
            let mut successors: IndexMap<u32, Vec<u32>> =
                (1..=listed).map(|id| (id, Vec::new())).collect();
            let add = |graph: &mut CycleCheck,
                       successors: &mut IndexMap<u32, Vec<u32>>,
                       source: u32,
                       target: u32| {
                graph.add_edge(source, target);
                if let Some(list) = successors.get_mut(&source) {
                    list.push(target);
                }
            };
            // 初めの木。ときどき、閉路を作る線も調べずに入れる
            for id in 2..=listed {
                let parent = 1 + random.below(id - 1);
                add(&mut graph, &mut successors, parent, id);
            }
            if random.below(4) == 0 {
                let (source, target) = (any(&mut random), any(&mut random));
                add(&mut graph, &mut successors, source, target);
            }
            let mut previous = (1, 1);
            for _ in 0..1 + random.below(40) {
                // 前と同じ線の 2 回目も混ぜる
                let (source, target) = if random.below(8) == 0 {
                    previous
                } else {
                    (any(&mut random), any(&mut random))
                };
                previous = (source, target);
                let expected = reaches(&successors, target, source);
                assert_eq!(
                    graph.reaches(target, source),
                    expected,
                    "{target} から {source}: {successors:?}"
                );
                if expected {
                    closing += 1;
                } else {
                    added += 1;
                    add(&mut graph, &mut successors, source, target);
                }
            }
        }
        assert!(closing > 10_000 && added > 10_000, "{closing} と {added}");
    }

    #[test]
    fn cycle_check_keeps_edges_into_unlisted_nodes() {
        let mut graph = CycleCheck::new([1]);
        graph.add_edge(1, 99);
        assert!(graph.reaches(1, 99));
        // 一覧にないノードから出る線は残らない
        graph.add_edge(99, 5);
        assert!(!graph.reaches(99, 5));
        assert!(!graph.reaches(1, 5));
        assert!(graph.reaches(7, 7));
        assert!(!graph.reaches(7, 1));
    }

    // 木に線を足していき、足したか断ったかを、行き先から全部たどる方法と比べる
    #[test]
    fn acyclic_edges_agree_with_following_everything() {
        let mut random = Random(20_261_227);
        let (mut refused, mut against) = (0, 0);
        for round in 0..400 {
            let total = 2 + random.below(if round % 4 == 0 { 60 } else { 9 });
            // 半分は長い鎖、半分は枝分かれの多い木
            let mut tree: Vec<Vec<usize>> = vec![Vec::new(); total as usize];
            for id in 1..total {
                let parent = if round % 2 == 0 && random.below(8) > 0 {
                    id - 1
                } else {
                    random.below(id)
                };
                tree[parent as usize].push(id as usize);
            }
            let mut edges = AcyclicEdges::new(tree.clone());
            let mut followed: IndexMap<u32, Vec<u32>> = (0..)
                .zip(&tree)
                .map(|(id, list)| (id, list.iter().map(|&to| to as u32).collect()))
                .collect();
            for _ in 0..total * 3 {
                let (from, to) = (random.below(total), random.below(total));
                if from == to {
                    continue;
                }
                let closes = reaches(&followed, to, from);
                assert_eq!(edges.add(from as usize, to as usize), !closes);
                if closes {
                    refused += 1;
                } else {
                    followed.entry(from).or_default().push(to);
                    against += usize::from(from > to);
                }
                if let Some(graph) = &edges.graph {
                    let labels = &graph.order.as_ref().expect("閉路は足していない").labels;
                    let along = |(from, list): (usize, &Vec<usize>)| {
                        list.iter().all(|&to| labels[from] < labels[to])
                    };
                    assert!(graph.forward.edges.iter().enumerate().all(along));
                }
            }
            let kept: Vec<Vec<u32>> = edges
                .into_successors()
                .into_iter()
                .map(|list| list.into_iter().map(|to| to as u32).collect())
                .collect();
            assert!(followed.values().eq(kept.iter()));
        }
        assert!(refused > 1000 && against > 500, "{refused} と {against}");
    }

    // 頂点の組を動かしていき、札の大小と前後のつながりを、並びをそのまま動かしたものと比べる。
    // 同じ所へ続けて入れて、札の間隔を使い切る場合も通す
    #[test]
    fn order_agrees_with_a_plain_list() {
        let mut random = Random(20_261_228);
        let total = 40;
        let mut order = Order::default();
        for _ in 0..total {
            order.push();
        }
        let mut plain: Vec<usize> = (0..total).collect();
        for round in 0..4_000 {
            let same_place = round % 400 < 200;
            let place = if same_place {
                5
            } else {
                random.below(41) as usize
            };
            let previous = place.checked_sub(1).map(|at| plain[at]);
            let mut moved: Vec<usize> = (0..1 + random.below(3))
                .map(|_| random.below(40) as usize)
                .filter(|&vertex| Some(vertex) != previous)
                .collect();
            moved.sort_unstable();
            moved.dedup();
            order.move_after(&mut moved, previous);

            let (picked, mut rest): (Vec<usize>, Vec<usize>) =
                plain.iter().partition(|vertex| moved.contains(vertex));
            let at = previous.map_or(0, |vertex| {
                1 + rest
                    .iter()
                    .position(|&other| other == vertex)
                    .expect("前の頂点")
            });
            rest.splice(at..at, picked);
            plain = rest;

            let mut sorted: Vec<usize> = (0..total).collect();
            sorted.sort_by_key(|&vertex| order.labels[vertex]);
            assert_eq!(sorted, plain);
            let forward: Vec<usize> =
                std::iter::successors(order.first, |&vertex| order.after[vertex]).collect();
            let mut backward: Vec<usize> =
                std::iter::successors(order.last, |&vertex| order.before[vertex]).collect();
            backward.reverse();
            assert_eq!((&forward, &backward), (&plain, &plain));
        }
    }
}
