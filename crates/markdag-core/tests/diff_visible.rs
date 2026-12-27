// 見えている差分: 閉じた枝に隠れた分の数え方、詳細とタグの見せ方で隠れた分、動いたノード、線の端点の読み替え、最初の状態。
use std::collections::HashMap;
use std::path::Path;

use markdag_core::diff::types::{
    ChangeKind, ChangeStatus, ClosedBranch, CountedDiff, DiffInput, DiffVisibility, NodeParent,
    NodeSide, NodeStatus, Side, Surface, VisibleDiff,
};
use markdag_core::diff::visible::{initial_visibility, visible_diff};
use markdag_core::diff::{Comparison, compare};
use markdag_core::layout::project::{VisibleEdgeKind, project};
use markdag_core::types::{LayoutInput, LayoutInputEdge, LayoutInputNode, OutlineNode};
use serde::Deserialize;

fn input(source: &str) -> DiffInput {
    DiffInput {
        source: source.to_string(),
        ..DiffInput::default()
    }
}

fn compared(base: &str, next: &str) -> Comparison {
    compare(&input(base), &input(next))
}

fn named(nodes: &[OutlineNode], name: &str) -> u32 {
    let found = nodes.iter().find(|node| node.ref_text == name);
    found.unwrap_or_else(|| panic!("{name} がない")).id
}

fn parents(nodes: &[OutlineNode]) -> Vec<NodeParent> {
    let parent = |node: &OutlineNode| NodeParent {
        id: node.id,
        parent: node.parent,
    };
    nodes.iter().map(parent).collect()
}

// folded の名前のノードを閉じ、詳細とタグはすべて見えている状態で数える
fn seen(comparison: &Comparison, folded: &[&str]) -> VisibleDiff {
    let nodes = &comparison.next.parsed.nodes;
    let visibility = DiffVisibility {
        nodes: parents(nodes),
        folded: folded.iter().map(|name| named(nodes, name)).collect(),
        ..DiffVisibility::default()
    };
    let visible = visible_diff(&CountedDiff::from(&comparison.diff), &visibility);
    assert_total(comparison, &visible);
    visible
}

// 見えている分と隠れている分の合計は、開閉と見せ方によらず、差分のデータの件数と同じ
fn assert_total(comparison: &Comparison, visible: &VisibleDiff) {
    let summary = &comparison.diff.summary;
    let total = summary.added + summary.removed + summary.changed + summary.moved;
    assert_eq!(visible.visible + visible.hidden, total, "{visible:?}");
    let closed = visible.closed.iter();
    let inside: u32 = closed
        .map(|branch| branch.added + branch.changed + branch.moved + branch.removed)
        .sum();
    let shown = visible.nodes.iter().filter(|node| {
        let node = comparison
            .diff
            .nodes
            .iter()
            .find(|diff| diff.id == node.id)
            .expect("差分がある");
        node.status == NodeStatus::Changed
    });
    let covered = shown.filter(|node| node.shown.is_empty()).count() as u32;
    assert_eq!(visible.hidden, inside + covered, "{visible:?}");
}

fn branch(comparison: &Comparison, name: &str, counts: [u32; 4]) -> ClosedBranch {
    let [added, changed, moved, removed] = counts;
    ClosedBranch {
        id: named(&comparison.next.parsed.nodes, name),
        added,
        changed,
        moved,
        removed,
    }
}

const BASE: &str = "# R\n\n## A\n\n### A1\n\n- [ ] a\n- b\n- c\n\n## B\n\n- d\n- e\n";
const NEXT: &str = "# R\n\n## A\n\n### A1\n\n- [x] a\n- b\n- n\n\n## B\n\n- d\n- e\n";

#[test]
fn a_closed_branch_counts_what_is_inside() {
    let comparison = compared(BASE, NEXT);
    let open = seen(&comparison, &[]);
    assert_eq!((open.visible, open.hidden), (3, 0));
    assert_eq!(open.closed, []);
    assert_eq!(open.nodes.len(), 2);
    let gone = named(&comparison.base.parsed.nodes, "c");
    assert_eq!(open.removed, [gone]);

    // 閉じたノードそのものは図に出ている。配下と残像は、一番上の閉じた枝に数える
    for (folded, holder) in [
        (&["A1"][..], "A1"),
        (&["A"], "A"),
        (&["A1", "A"], "A"),
        (&["R", "A1"], "R"),
    ] {
        let visible = seen(&comparison, folded);
        assert_eq!((visible.visible, visible.hidden), (0, 3), "{folded:?}");
        assert_eq!(visible.closed, [branch(&comparison, holder, [1, 1, 0, 1])]);
        assert!(visible.nodes.is_empty() && visible.removed.is_empty());
    }
    let other = seen(&comparison, &["B"]);
    assert_eq!((other.visible, other.hidden), (3, 0));
    // 配下も残像もないノードは、閉じていても何も隠さない
    assert_eq!(seen(&comparison, &["a", "n"]), open);
}

#[test]
fn a_branch_that_lost_all_its_children_hides_their_ghosts_while_closed() {
    let comparison = compared("# R\n\n## P\n\n- Gone\n", "# R\n\n## P\n");
    let closed = seen(&comparison, &["P"]);
    assert_eq!((closed.visible, closed.hidden), (0, 1));
    assert_eq!(closed.closed, [branch(&comparison, "P", [0, 0, 0, 1])]);
    assert!(closed.removed.is_empty());
    let open = seen(&comparison, &[]);
    assert_eq!((open.visible, open.hidden), (1, 0));

    // 最初に描いたときは、子のないノードは折りたたみの印があっても閉じない
    let marked = compared(
        "# R\n\n## P <!-- markdag: fold -->\n\n- Gone\n",
        "# R\n\n## P <!-- markdag: fold -->\n",
    );
    let first = initial_visibility(&marked.next);
    assert!(first.folded.is_empty());
    let visible = visible_diff(&CountedDiff::from(&marked.diff), &first);
    assert_eq!((visible.visible, visible.hidden), (1, 0));
    // ドキュメントにない番号は無視する
    let unknown = DiffVisibility {
        folded: vec![0, 99],
        ..initial_visibility(&comparison.next)
    };
    assert_eq!(
        visible_diff(&CountedDiff::from(&comparison.diff), &unknown),
        open
    );
}

#[test]
fn two_closed_branches_are_counted_separately() {
    let next = "# R\n\n## A\n\n### A1\n\n- [x] a\n- b\n- c\n\n## B\n\n- d2 新しい\n- d\n- e\n";
    let comparison = compared(BASE, next);
    let visible = seen(&comparison, &["A", "B"]);
    assert_eq!(
        visible.closed,
        [
            branch(&comparison, "A", [0, 1, 0, 0]),
            branch(&comparison, "B", [1, 0, 0, 0])
        ]
    );
}

#[test]
fn a_ghost_belongs_to_the_branch_of_its_parent() {
    // 親ごと消えたら、その残像の下をたどって、図に残っている親に数える
    let base = "# R\n\n## A\n\n### K\n\n### X\n\n#### Y\n\n- y\n- z\n\n## B\n";
    let comparison = compared(base, "# R\n\n## A\n\n### K\n\n## B\n");
    let visible = seen(&comparison, &["A"]);
    assert_eq!(visible.closed, [branch(&comparison, "A", [0, 0, 0, 4])]);
    assert_eq!(visible.removed, Vec::<u32>::new());
    assert_eq!(seen(&comparison, &[]).removed.len(), 4);
}

#[test]
fn closing_one_list_does_not_hide_the_ghosts_beside_it() {
    let base = "# R\n\n## A\n\n- a\n- b\n- gone\n\n1. x\n2. y\n\n## B\n";
    let next = "# R\n\n## A\n\n- a\n- b\n\n1. x\n2. y\n\n## B\n";
    let comparison = compared(base, next);
    let nodes = &comparison.next.parsed.nodes;
    let list_of = |name: &str| {
        nodes[named(nodes, name) as usize - 1]
            .parent
            .expect("入れ物")
    };
    let count = |folded: Vec<u32>| {
        let visibility = DiffVisibility {
            nodes: parents(nodes),
            folded,
            ..DiffVisibility::default()
        };
        let visible = visible_diff(&CountedDiff::from(&comparison.diff), &visibility);
        assert_total(&comparison, &visible);
        (visible.visible, visible.hidden)
    };
    assert_ne!(list_of("a"), list_of("1. x"));
    // 残像は、並んでいたリストの入れ物の中にある。隣の入れ物を閉じても変わらない
    assert_eq!(count(vec![list_of("1. x")]), (1, 0));
    assert_eq!(count(vec![list_of("a")]), (0, 1));
    assert_eq!(count(vec![named(nodes, "A")]), (0, 1));

    // 片方のリストが丸ごと消えたとき、残像は入れ物の中ではなく、見出しの下にある
    let comparison = compared(base, "# R\n\n## A\n\n1. x\n2. y\n\n1) p\n2) q\n\n## B\n");
    let nodes = &comparison.next.parsed.nodes;
    let list = nodes[named(nodes, "1. x") as usize - 1]
        .parent
        .expect("入れ物");
    let visibility = DiffVisibility {
        nodes: parents(nodes),
        folded: vec![list],
        ..DiffVisibility::default()
    };
    let visible = visible_diff(&CountedDiff::from(&comparison.diff), &visibility);
    assert_total(&comparison, &visible);
    assert_eq!(comparison.diff.summary.removed, 3);
    assert_eq!(visible.closed, []);
}

#[test]
fn a_moved_node_is_counted_where_it_went() {
    let base = "# R\n\n## A\n\n- m の話\n- a1\n- a2\n\n## B\n\n- b1\n- b2\n\n## C\n\n- c1\n- c2\n";
    let next = "# R\n\n## A\n\n- a1\n- a2\n\n## B\n\n- b1\n- b2\n- m の話\n\n## C\n\n- c1\n- c2\n";
    let comparison = compared(base, next);
    assert_eq!(comparison.diff.summary.moved, 1);
    let from = named(&comparison.base.parsed.nodes, "m の話");
    let inside =
        |visible: &VisibleDiff| (visible.visible, visible.hidden, visible.moved_from.clone());

    assert_eq!(inside(&seen(&comparison, &[])), (1, 0, vec![from]));
    assert_eq!(inside(&seen(&comparison, &["A"])), (1, 0, vec![]));
    let closed = seen(&comparison, &["B"]);
    assert_eq!(inside(&closed), (0, 1, vec![from]));
    assert_eq!(closed.closed, [branch(&comparison, "B", [0, 0, 1, 0])]);
    let both = seen(&comparison, &["A", "B"]);
    assert_eq!(inside(&both), (0, 1, vec![]));
    assert_eq!(both.closed, [branch(&comparison, "B", [0, 0, 1, 0])]);
    let whole = seen(&comparison, &["R"]);
    assert_eq!(whole.closed, [branch(&comparison, "R", [0, 0, 1, 0])]);

    // 同じ枝の中の並べ替え
    let sorted =
        "# R\n\n## A\n\n- a1\n- a2\n- m の話\n\n## B\n\n- b1\n- b2\n\n## C\n\n- c1\n- c2\n";
    let comparison = compared(base, sorted);
    assert_eq!(comparison.diff.summary.moved, 1);
    assert_eq!(inside(&seen(&comparison, &[])), (1, 0, vec![from]));
    let closed = seen(&comparison, &["A"]);
    assert_eq!(inside(&closed), (0, 1, vec![]));
    assert_eq!(closed.closed, [branch(&comparison, "A", [0, 0, 1, 0])]);
}

fn styled(settings: &str, body: &str) -> String {
    let settings: String = settings
        .lines()
        .map(|line| format!("    {line}\n"))
        .collect();
    format!("---\nmarkdag:\n    direction: LR\n{settings}---\n{body}")
}

// 最初に描いたときの状態で、ノード 1 つの、見えている表示先と隠れている表示先
fn places(settings: &str, base: &str, next: &str) -> (Vec<Surface>, Vec<Surface>, u32) {
    let comparison = compared(&styled(settings, base), &styled(settings, next));
    assert_eq!(comparison.diff.summary.changed, 1);
    let visible = visible_diff(
        &CountedDiff::from(&comparison.diff),
        &initial_visibility(&comparison.next),
    );
    assert_total(&comparison, &visible);
    let [node] = &visible.nodes[..] else {
        panic!("{:?}", visible.nodes)
    };
    let surfaces = |changes: &[markdag_core::diff::types::ChangeRef]| -> Vec<Surface> {
        changes.iter().map(|change| change.surface).collect()
    };
    (
        surfaces(&node.shown),
        surfaces(&node.hidden),
        visible.visible,
    )
}

#[test]
fn details_and_tags_count_when_the_diagram_shows_them() {
    let details = ("# R\n\n- a\n  > 前\n", "# R\n\n- a\n  > 後\n");
    let of = |settings: &str| places(settings, details.0, details.1);
    assert_eq!(
        of("details:\n  display: always"),
        (vec![Surface::Details], vec![], 1)
    );
    for hidden in [
        "",
        "details:\n  display: hover",
        "details:\n  display: click",
    ] {
        assert_eq!(of(hidden), (vec![], vec![Surface::Details], 0));
    }

    let tags = ("# R\n\n- a #x:1\n", "# R\n\n- a #x:2\n");
    let of = |settings: &str| places(settings, tags.0, tags.1);
    for shown in [
        "",
        "tags:\n  display: always",
        "details:\n  display: always\ntags:\n  display: hover",
    ] {
        assert_eq!(of(shown), (vec![Surface::Tags], vec![], 1), "{shown}");
    }
    for hidden in [
        "tags:\n  display: hover",
        "tags:\n  display: click",
        "tags:\n  display: never",
        "details:\n  display: always\ntags:\n  display: never",
    ] {
        assert_eq!(of(hidden), (vec![], vec![Surface::Tags], 0), "{hidden}");
    }

    // 薄く表示するタスクは、上書きに従う
    let dimmed = ("# R\n\n- [x] a\n  > 前\n", "# R\n\n- [x] a\n  > 後\n");
    let dim = "details:\n  display: always\ntasks:\n  dim:\n    states: ['x']\n    details: hover";
    assert_eq!(
        places(dim, dimmed.0, dimmed.1),
        (vec![], vec![Surface::Details], 0)
    );
    let open = (
        dimmed.0.replace("[x]", "[ ]"),
        dimmed.1.replace("[x]", "[ ]"),
    );
    assert_eq!(
        places(dim, &open.0, &open.1),
        (vec![Surface::Details], vec![], 1)
    );
}

#[test]
fn changes_that_are_not_drawn_are_hidden() {
    assert_eq!(
        places("", "# R\n\n- a $x\n", "# R\n\n- a $y\n"),
        (vec![], vec![Surface::None], 0)
    );
    let both = places("", "# R\n\n- [ ] a $x\n", "# R\n\n- [x] a $y\n");
    assert_eq!(both, (vec![Surface::Node], vec![Surface::None], 1));
}

#[test]
fn a_redrawn_logo_is_one_change_split_by_where_it_shows() {
    let source = |settings: &str| {
        styled(
            &format!(
                "icons:\n  own: ./own.svg\ntags:\n  keys:\n    state: {{ type: string, icons: {{ ok: own }} }}{settings}"
            ),
            "# R\n\n- a :own: #state:ok\n  > 詳細 :own:\n",
        )
    };
    let with = |settings: &str, svg: &str| DiffInput {
        logos: Some(
            [("./own.svg".to_string(), svg.to_string())]
                .into_iter()
                .collect(),
        ),
        ..input(&source(settings))
    };
    let split = |settings: &str| {
        let comparison = compare(&with(settings, "<svg/>"), &with(settings, "<svg id='x'/>"));
        let visible = visible_diff(
            &CountedDiff::from(&comparison.diff),
            &initial_visibility(&comparison.next),
        );
        assert_total(&comparison, &visible);
        let node = visible.nodes[0].clone();
        assert!(
            node.shown
                .iter()
                .chain(&node.hidden)
                .all(|change| change.kind == ChangeKind::Icon)
        );
        let surfaces = |changes: Vec<markdag_core::diff::types::ChangeRef>| -> Vec<Surface> {
            changes.into_iter().map(|change| change.surface).collect()
        };
        (
            surfaces(node.shown),
            surfaces(node.hidden),
            visible.visible,
            visible.hidden,
        )
    };
    use Surface::{Details, Node, Tags};
    assert_eq!(split(""), (vec![Node, Tags], vec![Details], 1, 0));
    assert_eq!(
        split("\ndetails:\n  display: always"),
        (vec![Node, Details, Tags], vec![], 1, 0)
    );
}

// ---- 線 ----

fn with_lines(lines: &[&str], body: &str) -> String {
    let lines: String = lines.iter().map(|line| format!("    - {line}\n")).collect();
    styled(&format!("relations:\n  depends:\n{lines}"), body)
}

const LINED: &str = "# R\n\n## A\n\n- a $a\n- b $b\n\n## B\n\n- c $c\n- d $d\n";

#[test]
fn line_ends_move_to_the_closed_branch() {
    let comparison = compared(
        &with_lines(&["$a --> $d"], LINED),
        &with_lines(&["$a --> $c", "$a --> $b"], LINED),
    );
    let next = &comparison.next.parsed.nodes;
    let ends = |folded: &[&str]| -> Vec<(ChangeStatus, u32, u32)> {
        let lines = seen(&comparison, folded).relations;
        assert!(
            lines
                .iter()
                .all(|line| line.source.side == Side::Next && line.target.side == Side::Next)
        );
        lines
            .iter()
            .map(|line| (line.status, line.source.id, line.target.id))
            .collect()
    };
    let id = |name: &str| named(next, name);
    let (added, removed) = (ChangeStatus::Added, ChangeStatus::Removed);
    assert_eq!(
        ends(&[]),
        [
            (added, id("a"), id("c")),
            (added, id("a"), id("b")),
            (removed, id("a"), id("d"))
        ]
    );
    assert_eq!(
        ends(&["A"]),
        [(added, id("A"), id("c")), (removed, id("A"), id("d"))]
    );
    assert_eq!(
        ends(&["A", "B"]),
        [(added, id("A"), id("B")), (removed, id("A"), id("B"))]
    );
    assert_eq!(ends(&["R"]), []);
}

#[test]
fn a_line_to_a_ghost_ends_at_the_ghost_or_its_branch() {
    let without = LINED.replace("- b $b\n", "");
    let comparison = compared(
        &with_lines(&["$a --> $b", "$b --> $c"], LINED),
        &with_lines(&["$a --> $d"], &without),
    );
    let ghost = NodeSide {
        side: Side::Base,
        id: named(&comparison.base.parsed.nodes, "b"),
    };
    let next = |name: &str| NodeSide {
        side: Side::Next,
        id: named(&comparison.next.parsed.nodes, name),
    };
    let removed = |folded: &[&str]| -> Vec<(u32, NodeSide, NodeSide)> {
        let lines = seen(&comparison, folded).relations.into_iter();
        let lines = lines.filter(|line| line.status == ChangeStatus::Removed);
        lines
            .map(|line| (line.index, line.source, line.target))
            .collect()
    };
    assert_eq!(removed(&[]), [(0, next("a"), ghost), (1, ghost, next("c"))]);
    assert_eq!(
        removed(&["B"]),
        [(0, next("a"), ghost), (1, ghost, next("B"))]
    );
    // 両端が同じ枝に入った線は、図に出ない
    let comparison = compared(
        &with_lines(&["$a --> $b", "$b --> $c"], &format!("{LINED}- e\n")),
        &with_lines(&["$a --> $d"], &LINED.replace("- b $b\n", "- x\n- y\n")),
    );
    let folded = seen(&comparison, &["A"]).relations;
    let removed: Vec<_> = folded
        .iter()
        .filter(|line| line.status == ChangeStatus::Removed)
        .collect();
    let id = |name: &str| named(&comparison.next.parsed.nodes, name);
    assert_eq!(removed.len(), 1);
    assert_eq!(
        (removed[0].index, removed[0].source.id, removed[0].target.id),
        (1, id("A"), id("c"))
    );
}

// 閉じた枝の線をまとめる今の配置の計算と、足した線の端点の読み替えが同じになる
#[test]
fn added_lines_end_where_the_layout_draws_them() {
    let mut compared_lines = 0;
    for source in samples() {
        let next = compare(&input(&source), &input(&source)).next;
        if next.model.relations.is_empty() {
            continue;
        }
        // 線のない前のドキュメントと比べ、全部の線を足した線にする
        let mut diff = compare(&input(&source), &input(&source)).diff;
        let end = |id: u32| markdag_core::diff::types::NodeRef {
            side: Side::Next,
            id,
            label: String::new(),
        };
        diff.relations.added = (next.model.relations.iter().enumerate())
            .map(|(index, line)| markdag_core::diff::types::RelationRef {
                index: index as u32,
                kind: line.kind,
                source: end(line.source),
                target: end(line.target),
            })
            .collect();
        let nodes = &next.parsed.nodes;
        let with_children: Vec<u32> = nodes.iter().filter_map(|node| node.parent).collect();
        for folded in [
            initial_visibility(&next).folded,
            with_children.iter().copied().step_by(2).collect(),
            with_children
                .iter()
                .copied()
                .filter(|id| *id != 1)
                .collect(),
        ] {
            let visibility = DiffVisibility {
                nodes: parents(nodes),
                folded: folded.clone(),
                ..DiffVisibility::default()
            };
            let mine: HashMap<u32, (u32, u32)> =
                (visible_diff(&CountedDiff::from(&diff), &visibility)
                    .relations
                    .iter())
                .map(|line| (line.index, (line.source.id, line.target.id)))
                .collect();
            let drawn = project(&LayoutInput {
                name: String::new(),
                nodes: (nodes.iter())
                    .map(|node| LayoutInputNode {
                        id: node.id,
                        label: String::new(),
                        width: 10.0,
                        height: 10.0,
                        groups: Vec::new(),
                    })
                    .collect(),
                tree_edges: (nodes.iter())
                    .filter_map(|node| {
                        Some(LayoutInputEdge {
                            source: node.parent?,
                            target: node.id,
                        })
                    })
                    .collect(),
                relations: next.model.relations.clone(),
                suppress_root_line: next.model.suppress_root_line.clone(),
                folded,
            })
            .expect("配置できる");
            let lines = drawn
                .edges
                .iter()
                .filter(|edge| edge.kind != VisibleEdgeKind::Tree);
            let theirs: HashMap<u32, (u32, u32)> = lines
                .flat_map(|edge| {
                    edge.member_relation_indexes
                        .iter()
                        .map(|index| (*index as u32, (edge.source, edge.target)))
                })
                .collect();
            assert_eq!(mine, theirs);
            compared_lines += mine.len();
        }
    }
    assert!(compared_lines > 500, "{compared_lines}");
}

// ---- 最初の状態 ----

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VisibilitySample {
    name: String,
    source: String,
    folded: Vec<u32>,
    details_hidden: Vec<u32>,
    tags_hidden: Vec<u32>,
}

// 図の側のテストも同じ見本を読み、最初に描いた図の状態と比べる
#[test]
fn the_initial_state_matches_the_first_drawing() {
    let cases: Vec<VisibilitySample> =
        serde_json::from_str(include_str!("fixtures/diff/visibility.json")).expect("見本を読める");
    for case in cases {
        let document = compare(&input(&case.source), &input(&case.source)).next;
        let state = initial_visibility(&document);
        let nodes = &document.parsed.nodes;
        assert_eq!(state.nodes, parents(nodes));
        assert_eq!(state.folded, case.folded, "{}", case.name);
        let having = |hidden: &[u32], has: fn(&OutlineNode) -> bool| -> Vec<u32> {
            let hidden = hidden.iter().copied();
            hidden.filter(|id| has(&nodes[*id as usize - 1])).collect()
        };
        let details = having(&state.details_hidden, |node| node.details.is_some());
        assert_eq!(details, case.details_hidden, "{}", case.name);
        let tags = having(&state.tags_hidden, |node| !node.tags.is_empty());
        assert_eq!(tags, case.tags_hidden, "{}", case.name);
    }
}

// ---- どの入力でも ----

fn samples() -> Vec<String> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut pending = vec![root.join("docs/examples"), root.join("testdata")];
    let mut found = Vec::new();
    while let Some(directory) = pending.pop() {
        for entry in std::fs::read_dir(directory).expect("ディレクトリを読める") {
            let path = entry.expect("項目を読める").path();
            if path.is_dir() {
                pending.push(path);
            } else if path.extension().is_some_and(|extension| extension == "md") {
                found.push(path);
            }
        }
    }
    found.sort();
    found
        .iter()
        .map(|path| std::fs::read_to_string(path).expect("読める"))
        .collect()
}

#[test]
fn the_total_never_depends_on_what_is_closed() {
    let samples = samples();
    for (base, next) in samples.iter().zip(samples.iter().skip(1)) {
        let comparison = compared(base, next);
        let nodes = &comparison.next.parsed.nodes;
        let ids = || nodes.iter().map(|node| node.id);
        for folded in [vec![], vec![1], ids().step_by(3).collect(), ids().collect()] {
            let visibility = DiffVisibility {
                nodes: parents(nodes),
                folded,
                details_hidden: ids().step_by(2).collect(),
                tags_hidden: ids().skip(1).step_by(2).collect(),
            };
            assert_total(
                &comparison,
                &visible_diff(&CountedDiff::from(&comparison.diff), &visibility),
            );
        }
    }
}

#[test]
fn unknown_numbers_are_ignored() {
    let comparison = compared(BASE, NEXT);
    let nodes = parents(&comparison.next.parsed.nodes);
    let usual = visible_diff(
        &CountedDiff::from(&comparison.diff),
        &DiffVisibility {
            nodes: nodes.clone(),
            ..DiffVisibility::default()
        },
    );
    let unknown = DiffVisibility {
        nodes: nodes.clone(),
        folded: vec![0, 99, u32::MAX],
        details_hidden: vec![0, u32::MAX],
        tags_hidden: vec![77],
    };
    assert_eq!(
        visible_diff(&CountedDiff::from(&comparison.diff), &unknown),
        usual
    );
    // 番号の合わないノード、輪になった親
    let looped = |id: u32, parent: u32| NodeParent {
        id,
        parent: Some(parent),
    };
    for nodes in [
        vec![],
        vec![looped(1, 2), looped(2, 1), looped(3, 3), looped(4, 500)],
    ] {
        let state = DiffVisibility {
            nodes,
            folded: (0..12).collect(),
            ..DiffVisibility::default()
        };
        assert_total(
            &comparison,
            &visible_diff(&CountedDiff::from(&comparison.diff), &state),
        );
    }
}
