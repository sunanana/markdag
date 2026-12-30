// 付け替えで、新しい親子の線とぶつかる relations の線を選び、式の切り方を決める。
// 消すのは、移す前の図に描かれている線のうち、輪になる線 (動かすノードと配下の中から外へ出て、移す先へ届く線) と、
// 重なる線 (移す先から動かすノードへの線)。ノードの組で見るので、同じ線を何か所に書いてあっても全部が当たる。
// 式は、隣り合う段の項の組ごとに切る。範囲の記号の付いた項の、広がる線の一部だけが消す線になる組は切らない (範囲を 1 つずつの
// 名前に書き開かない)。範囲の中身は付け替えで替わるので、移す前の木と移したあとの木の両方で広げて見る。
// chain で、動かすノードと配下だけの段の前か後ろの線が全部消えるときは、その段を抜いて、前後をつなぐ候補にする。つなぐのは、
// つながずに書いた原文の図に足しても、もうある線と重ならず、輪にもならないときだけ (移したことで図に戻る線や、範囲の項に
// 新しく入る線とぶつからないように、書いたあとの図で見る)。
use std::collections::HashSet;
use std::ops::Range;

use indexmap::IndexSet;

use super::blocks::ParsedSource;
use super::relations::Edges;
use crate::types::{OutlineNode, RelationKind};

/// 付け替えで消す線と、それを選んだ移す前の図。ノードは移す前の id
pub(super) struct Collisions {
    // 動かすノードとその配下
    moved: HashSet<u32>,
    pub(super) lines: HashSet<(u32, u32)>,
    /// 移す前の図の線
    pub(super) edges: Edges,
    /// 消す線が輪になるか。false なら、新しい親子の線と重なる
    pub(super) is_loop: bool,
}

impl Collisions {
    /// node を parent の子にするときに消す線
    pub(super) fn of(
        source: &str,
        before: &ParsedSource<'_>,
        node: &OutlineNode,
        parent: &OutlineNode,
    ) -> Self {
        let edges = Edges::of(source, before);
        let nodes = before.parsed.nodes.iter();
        let moved: HashSet<u32> = nodes
            .filter(|other| before.is_within(other, node.id))
            .map(|other| other.id)
            .collect();
        let reaching = edges.reaching(parent.id);
        let overlap = (parent.id, node.id);
        let lines: HashSet<(u32, u32)> = edges
            .relations
            .iter()
            .map(|line| (line.source, line.target))
            .filter(|&(from, to)| {
                let leaves = moved.contains(&from) && !moved.contains(&to);
                (leaves && reaching.contains(&to)) || (from, to) == overlap
            })
            .collect();
        Collisions {
            // 移す先から動かすノードへ線があれば、動かすノードから移す先へ届く線は移す前から輪で、描かれていない
            is_loop: !lines.contains(&overlap),
            moved,
            lines,
            edges,
        }
    }

    /// 式 (段ごとの項が広がるノード) の切り方。切る組がなければ None
    pub(super) fn split(&self, kind: RelationKind, stages: &[Vec<Spread>]) -> Option<Split> {
        let cuts: Vec<Vec<Vec<bool>>> = stages
            .iter()
            .zip(stages.iter().skip(1))
            .map(|(sources, targets)| {
                let cuts_from = |source| targets.iter().map(|to| self.cuts(source, to)).collect();
                sources.iter().map(cuts_from).collect()
            })
            .collect();
        if !cuts.iter().flatten().flatten().any(|is_cut| *is_cut) {
            return None;
        }
        let (mut runs, mut links, mut rests) = (Vec::new(), Vec::new(), Vec::new());
        // 段と次の段の間の線のうち、切った組 (all なら全部の組) の線
        let mut lines = HashSet::new();
        let mut take_lines = |at: usize, all: bool| {
            let Some((sources, targets)) = stages.get(at).zip(stages.get(at + 1)) else {
                return;
            };
            for (source, row) in sources.iter().zip(cuts.get(at).into_iter().flatten()) {
                for (target, is_cut) in targets.iter().zip(row) {
                    if *is_cut || all {
                        lines.extend(pairs(&source.before, &target.before));
                    }
                }
            }
        };
        // 続いている範囲の始まりの段と、見ている段
        let (mut start, mut at) = (0, 0);
        while let Some(cut) = cuts.get(at) {
            let back = (kind == RelationKind::Chain)
                .then(|| self.stage_behind_taken_out(stages, &cuts, at))
                .flatten();
            if let Some(back) = back {
                take_lines(at, true);
                take_lines(back - 1, true);
                runs.extend([start..at + 1, at + 1..back]);
                links.push(Link {
                    front: at,
                    back,
                    is_joined: false,
                });
                (start, at) = (back, back);
                continue;
            }
            if cut.iter().flatten().any(|is_cut| *is_cut) {
                take_lines(at, false);
                runs.push(start..at + 1);
                let sources = stages.get(at).map_or(&[][..], Vec::as_slice);
                rests.extend(rests_of(at, sources, cut));
                start = at + 1;
            }
            at += 1;
        }
        runs.push(start..stages.len());
        Some(Split {
            lines,
            runs,
            links,
            rests,
        })
    }

    // 項の組を切るか。移す前に広げた線の全部が消す線で、移したあとに広げても、残したい線が出てこないもの
    fn cuts(&self, source: &Spread, target: &Spread) -> bool {
        pairs(&source.before, &target.before).all(|line| self.lines.contains(&line))
            && pairs(&source.after, &target.after).all(|((_, from), (_, to))| {
                from.zip(to).is_some_and(|line| self.lines.contains(&line))
            })
    }

    // 段 front の次から続く、動かすノードと配下だけの段を抜けるなら、そのあとの段
    fn stage_behind_taken_out(
        &self,
        stages: &[Vec<Spread>],
        cuts: &[Vec<Vec<bool>>],
        front: usize,
    ) -> Option<usize> {
        let is_moved = |id: Option<u32>| id.is_some_and(|id| self.moved.contains(&id));
        let is_inside = |stage: &Vec<Spread>| stage.iter().flat_map(Spread::nodes).all(is_moved);
        let is_outside = |stage: &Vec<Spread>| !stage.iter().flat_map(Spread::nodes).any(is_moved);
        let inside = stages.iter().skip(front + 1).take_while(|s| is_inside(s));
        let back = front + 1 + inside.count();
        let is_between = back > front + 1
            && stages.get(front).is_some_and(is_outside)
            && stages.get(back).is_some_and(is_outside);
        // 前から輪で描かれていなかった線は、つなぐと別の線として図に出てくるので、そのまま残す
        let is_shown = |at: usize| {
            stages.get(at).zip(stages.get(at + 1)).is_some_and(|ends| {
                let nodes = |stage: &Vec<Spread>| -> Vec<u32> {
                    stage.iter().flat_map(|term| term.before.clone()).collect()
                };
                pairs(&nodes(ends.0), &nodes(ends.1)).all(|(from, to)| self.edges.exists(from, to))
            })
        };
        let is_all_cut = |at: usize| {
            cuts.get(at)
                .is_some_and(|cut| cut.iter().flatten().all(|is_cut| *is_cut))
        };
        let can_take_out = is_between
            && (is_all_cut(front) || is_all_cut(back - 1))
            && is_shown(front)
            && is_shown(back - 1);
        can_take_out.then_some(back)
    }
}

/// 始点と終点の組の全部
pub(super) fn pairs<T: Copy>(sources: &[T], targets: &[T]) -> impl Iterator<Item = (T, T)> {
    sources
        .iter()
        .flat_map(|source| targets.iter().map(|target| (*source, *target)))
}

// 段 stage と次の段の間に残る組。終点の集まりが同じ始点をまとめる。まとめた組どうしの始点が、移したあとの木で同じノードを含むときは、
// 同じ線を 2 つの式に書かないように、始点の集まりが同じ終点をまとめる
fn rests_of(stage: usize, sources: &[Spread], cut: &[Vec<bool>]) -> Vec<Rest> {
    let is_kept = |source: usize, target: usize| {
        let row = cut.get(source);
        row.and_then(|row| row.get(target)) == Some(&false)
    };
    let count = cut.first().map_or(0, Vec::len);
    let mut rests: Vec<Rest> = Vec::new();
    for source in 0..cut.len() {
        let targets: Vec<usize> = (0..count).filter(|at| is_kept(source, *at)).collect();
        match rests.iter_mut().find(|rest| rest.targets == targets) {
            Some(rest) => rest.sources.push(source),
            None if targets.is_empty() => {}
            None => rests.push(Rest {
                stage,
                sources: vec![source],
                targets,
            }),
        }
    }
    let mut seen = HashSet::new();
    let is_apart = rests.iter().all(|rest| {
        let terms = rest.sources.iter().filter_map(|at| sources.get(*at));
        let nodes: HashSet<u32> = terms
            .flat_map(|term| term.after.iter().map(|(id, _)| *id))
            .collect();
        nodes.into_iter().all(|id| seen.insert(id))
    });
    if is_apart {
        return rests;
    }
    let mut rests: Vec<Rest> = Vec::new();
    for target in 0..count {
        let sources: Vec<usize> = (0..cut.len()).filter(|at| is_kept(*at, target)).collect();
        match rests.iter_mut().find(|rest| rest.sources == sources) {
            Some(rest) => rest.targets.push(target),
            None if sources.is_empty() => {}
            None => rests.push(Rest {
                stage,
                sources,
                targets: vec![target],
            }),
        }
    }
    rests
}

/// 式の項 1 つが広がるノード。広げられなければ空
pub(super) struct Spread {
    /// 移す前の木で広げたもの (移す前の id)
    pub(super) before: Vec<u32>,
    /// 移したあとの木で広げたもの (移したあとの id と、その移す前の id。移したあとにだけいるノードは None)
    pub(super) after: Vec<(u32, Option<u32>)>,
}

impl Spread {
    // どちらかの木で広がるノードの、移す前の id
    fn nodes(&self) -> impl Iterator<Item = Option<u32>> {
        let before = self.before.iter().map(|id| Some(*id));
        before.chain(self.after.iter().map(|(_, before)| *before))
    }
}

/// 式の切り方
pub(super) struct Split {
    /// 式から切る線 (抜いた段の前後の線も入る。移す前の id)
    pub(super) lines: HashSet<(u32, u32)>,
    // 切らずに続く段の範囲。抜いた段も、間の線は消えないので 1 つの範囲にする
    runs: Vec<Range<usize>>,
    links: Vec<Link>,
    rests: Vec<Rest>,
}

// 段を抜いた所の、前と後ろの段
struct Link {
    front: usize,
    back: usize,
    is_joined: bool,
}

impl Link {
    // 前後をつなぐと引かれる線 (移したあとの id)
    fn lines(&self, stages: &[Vec<Spread>]) -> Vec<(u32, u32)> {
        let nodes = |at: usize| -> Vec<u32> {
            let terms = stages.get(at).into_iter().flatten();
            terms
                .flat_map(|term| term.after.iter().map(|(id, _)| *id))
                .collect()
        };
        pairs(&nodes(self.front), &nodes(self.back)).collect()
    }
}

// 切った所に残る組 (段と、次の段の項の番号)
struct Rest {
    stage: usize,
    sources: Vec<usize>,
    targets: Vec<usize>,
}

/// 切り分けたあとの式 1 つ
pub(super) struct Piece<'t, T> {
    /// もとの式の段の続き。false なら、切った所に残った組を集めたもの
    pub(super) is_run: bool,
    pub(super) stages: Vec<Vec<&'t T>>,
}

impl Split {
    pub(super) fn has_links(&self) -> bool {
        !self.links.is_empty()
    }

    /// つなぐ候補のうち、edges に足しても重ならず輪にもならないものをつなぎ、つないだ線を edges に足す。1 つでもつないだか。
    /// stages は式の段ごとの項が広がるノード、id_of は、移したあとのノードの、edges での id
    pub(super) fn join(
        &mut self,
        stages: &[Vec<Spread>],
        edges: &mut Edges,
        id_of: impl Fn(u32) -> Option<u32>,
    ) -> bool {
        for link in &mut self.links {
            // つないだ式に広げられない項があると、式の全体が読めない
            let is_readable = |at: usize| {
                let run = self.runs.iter().find(|run| run.contains(&at));
                run.and_then(|run| stages.get(run.clone()))
                    .is_some_and(|run| run.iter().flatten().all(|term| !term.after.is_empty()))
            };
            let lines = link.lines(stages);
            let lines: Option<IndexSet<(u32, u32)>> = lines
                .into_iter()
                .map(|(from, to)| id_of(from).zip(id_of(to)))
                .collect();
            link.is_joined = is_readable(link.front)
                && is_readable(link.back)
                && lines.is_some_and(|lines| edges.add_all(lines));
        }
        self.links.iter().any(|link| link.is_joined)
    }

    /// つないだ線 (移したあとの id)
    pub(super) fn joined_lines(&self, stages: &[Vec<Spread>]) -> Vec<(u32, u32)> {
        let joined = self.links.iter().filter(|link| link.is_joined);
        joined.flat_map(|link| link.lines(stages)).collect()
    }

    /// 切り分けたあとの式を、もとの式で始まる段の順に並べたもの。terms は、式の段ごとの項
    pub(super) fn pieces<'t, T>(&self, terms: &'t [Vec<T>]) -> Vec<Piece<'t, T>> {
        let mut runs: Vec<Vec<usize>> = Vec::new();
        for run in &self.runs {
            let mut joined = self.links.iter().filter(|link| link.is_joined);
            let link = joined.find(|link| link.back == run.start);
            let front = link.and_then(|link| {
                let mut written = runs.iter_mut();
                written.find(|stages| stages.last() == Some(&link.front))
            });
            match front {
                Some(front) => front.extend(run.clone()),
                None => runs.push(run.clone().collect()),
            }
        }
        let mut pieces: Vec<(usize, Piece<'t, T>)> = Vec::new();
        for run in runs.iter().filter(|run| run.len() >= 2) {
            let stages = run.iter().filter_map(|at| terms.get(*at));
            let piece = Piece {
                is_run: true,
                stages: stages.map(|stage| stage.iter().collect()).collect(),
            };
            pieces.extend(run.first().map(|first| (*first, piece)));
        }
        for rest in &self.rests {
            let picked = |stage: usize, chosen: &[usize]| -> Vec<&'t T> {
                let stage = terms.get(stage).into_iter().flatten().enumerate();
                stage
                    .filter(|(index, _)| chosen.contains(index))
                    .map(|(_, term)| term)
                    .collect()
            };
            let stages = vec![
                picked(rest.stage, &rest.sources),
                picked(rest.stage + 1, &rest.targets),
            ];
            let is_run = false;
            pieces.push((rest.stage, Piece { is_run, stages }));
        }
        pieces.sort_by_key(|(first, _)| *first);
        pieces.into_iter().map(|(_, piece)| piece).collect()
    }
}
