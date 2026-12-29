// 範囲ごとの配置 (段 4 の確かめること。design.md 3.4、4 章、8.2、8.3、11 章、15.4)。
// direction を書いた図は、範囲 (図全体と箱にした枠) ごとに深さと兄弟を解き、範囲の向きで x と y に読み替える。
// 内側の範囲の箱は外の範囲の中で 1 つの頂点として置かれ、集約点を置く枠には room が足され、入れ子の外の枠は内側の枠を含むまで広がる。
// 期待は関係 (ノードどうしの上下左右、中心のそろい、枠の入れ子、集約点のいる枠、room の側、捨てた制約の数) で書き、px は断定しない。
// 「上」「左」は矩形の比べで、許容は 0.5 (design.md 15 章)。
// 不変条件 (11 章の I1、I2、I3、I5d、I5s、IA1、IA2、I7、I8) は check_directed_invariants が結果だけから数え、
// 見本の 9 個、設計のレビューの入力、種を固定した乱数の文書で破れが 0 であることを確かめる。
// 入力の Markdown は見本と設計のレビューの入力を写したもの。ノードの大きさは審判の harness と同じ疑似の値。
// 関数名は `cargo test -p markdag-core layout_ranges` で選ばれるよう layout_ranges_15_4_ で始め、15.4 の項目か不変条件を名前に入れる。
#[path = "judge_harness.rs"]
mod judge_harness;
#[path = "judge_shape.rs"]
mod judge_shape;

use std::fs;
use std::path::Path;

use indexmap::{IndexMap, IndexSet};
use markdag_core::layout::frames::{Frame, LABEL_HEIGHT, compute_frames, frame_padding};
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions, layout_children_of};
use markdag_core::layout::pipeline::{
    DirectedLayout, DirectedStructure, directed_structure, layout_directed, layout_document,
    layout_document_with_counts, uses_directions,
};
use markdag_core::layout::placement::{Slot, placement_tree};
use markdag_core::layout::project::{VisibleEdgeKind, project};
use markdag_core::layout::ranges::FrameRoom;
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, LayoutInputRelation,
    ParsedDocument, Rect, Severity,
};
use serde_json::Value;

const TOL: f64 = 0.5;
const RANDOM_CASES: usize = 150;
// 枠の中と外の向きが違う合流で、集約点の側と直交する側に空ける、線を行き先の高さまで寄せる場所 (合流が 1 種類のとき)
const JOIN_TURN_ROOM: f64 = 30.0;
// 向きを書いた、親を含まない左から右の枠の、入口の帯 (枠の左の辺から直に入る根まで)
const LR_ENTRY_BAND: f64 = 32.0;

// ---- 入力の組み立て ----

struct Doc {
    input: LayoutInput,
    groups: Vec<GroupDef>,
    groups_of: IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
    // ノードの id → 1 行目の文字 (refText)
    labels: IndexMap<u32, String>,
}

fn doc(source: &str) -> Doc {
    let parsed = parse_document(source);
    let model = build_model(
        &parsed.nodes,
        &parsed.frontmatter,
        Some(source),
        &ModelOptions::default(),
    );
    let errors: Vec<String> = model
        .diagnostics
        .iter()
        .filter(|item| item.severity == Severity::Error)
        .map(|item| format!("{} {}", item.code, item.message))
        .collect();
    assert!(
        errors.is_empty(),
        "文書に error がある: {errors:?}\n{source}"
    );
    let nodes = parsed
        .nodes
        .iter()
        .map(|node| LayoutInputNode {
            id: node.id,
            label: node.ref_text.clone(),
            width: node.ref_text.chars().count() as f64 * 8.0 + 16.0,
            height: 20.0 + node.html.matches('\n').count() as f64 * 14.0,
            groups: node.groups.clone(),
        })
        .collect();
    let tree_edges = parsed
        .nodes
        .iter()
        .filter_map(|node| {
            node.parent.map(|parent| LayoutInputEdge {
                source: parent,
                target: node.id,
            })
        })
        .collect();
    Doc {
        input: LayoutInput {
            name: "layout-ranges".to_string(),
            nodes,
            tree_edges,
            relations: model.relations.clone(),
            suppress_root_line: model.suppress_root_line.clone(),
            folded: Vec::new(),
        },
        groups: model.groups.clone(),
        groups_of: model.groups_of.clone(),
        direction: model.direction,
        labels: parsed
            .nodes
            .iter()
            .map(|node| (node.id, node.ref_text.clone()))
            .collect(),
    }
}

impl Doc {
    fn options(&self) -> LayoutOptions {
        LayoutOptions {
            direction: self.direction,
            ..LAYOUT_DEFAULTS
        }
    }

    fn id(&self, label: &str) -> u32 {
        let found: Vec<u32> = self
            .labels
            .iter()
            .filter(|(_, text)| text.as_str() == label)
            .map(|(id, _)| *id)
            .collect();
        assert_eq!(found.len(), 1, "「{label}」のノードがちょうど 1 つ");
        found[0]
    }

    fn layout(&self) -> DirectedLayout {
        layout_directed(&self.input, &self.groups, &self.groups_of, &self.options())
            .expect("向きつきの経路で配置できる")
    }
}

// 配置まで済んだ文書。座標の問い合わせはここから
struct Run {
    doc: Doc,
    layout: DirectedLayout,
}

fn run(source: &str) -> Run {
    let doc = doc(source);
    assert!(
        uses_directions(&doc.groups, &doc.options()),
        "向きつきの経路に入る文書"
    );
    let layout = doc.layout();
    Run { doc, layout }
}

impl Run {
    fn structure(&self) -> &DirectedStructure {
        &self.layout.structure
    }

    fn rect(&self, label: &str) -> Rect {
        self.layout.result.rects[&self.doc.id(label)]
    }

    // グループの枠の添字 (frames の添字)。この試験の手書きの文書ではグループごとに枠は 1 つ
    fn frame(&self, group: &str) -> usize {
        let found: Vec<usize> = self
            .structure()
            .frames
            .iter()
            .enumerate()
            .filter(|(_, frame)| frame.group.id == group)
            .map(|(index, _)| index)
            .collect();
        assert_eq!(found.len(), 1, "グループ {group} の枠がちょうど 1 つ");
        found[0]
    }

    // 枠の outline (room と入れ子の広げを含む。ラベルの行は含まない)
    fn outline(&self, group: &str) -> Rect {
        self.layout.result.frames[self.frame(group)]
            .outline
            .expect("枠の outline がある")
    }

    fn room(&self, group: &str) -> Option<FrameRoom> {
        self.layout.ranges.rooms[self.frame(group)]
    }

    // 行き先の 1 行目の文字で集約の組を引く (組の添字)
    fn aggregate_to(&self, target: &str) -> usize {
        let id = self.doc.id(target);
        let found: Vec<usize> = self
            .structure()
            .aggregates
            .iter()
            .enumerate()
            .filter(|(_, aggregate)| aggregate.target == id)
            .map(|(index, _)| index)
            .collect();
        assert_eq!(found.len(), 1, "「{target}」への集約の組がちょうど 1 つ");
        found[0]
    }

    fn point(&self, aggregate: usize) -> [f64; 2] {
        self.layout.ranges.aggregate_points[aggregate]
    }

    fn source_rects(&self, aggregate: usize) -> Vec<Rect> {
        self.structure().aggregates[aggregate]
            .sources
            .iter()
            .map(|id| self.layout.result.rects[id])
            .collect()
    }

    fn check(&self, name: &str) -> Report {
        check_directed_invariants(name, &self.doc)
    }
}

// ---- 矩形の関係 ----

fn right(rect: &Rect) -> f64 {
    rect.x + rect.width
}

fn bottom(rect: &Rect) -> f64 {
    rect.y + rect.height
}

fn center_x(rect: &Rect) -> f64 {
    rect.x + rect.width / 2.0
}

fn same(a: f64, b: f64) -> bool {
    (a - b).abs() <= TOL
}

// a が b の下 (a の上の辺が b の下の辺以下でない)
fn below(a: &Rect, b: &Rect) -> bool {
    a.y >= bottom(b) - TOL
}

// a が b の右
fn right_of(a: &Rect, b: &Rect) -> bool {
    a.x >= right(b) - TOL
}

// 2 つの矩形の並び (左右か上下の外接) の兄弟の方向の真ん中 (x)
fn row_middle_x(rects: &[Rect]) -> f64 {
    let left = rects
        .iter()
        .map(|rect| rect.x)
        .fold(f64::INFINITY, f64::min);
    let right_edge = rects.iter().map(right).fold(f64::NEG_INFINITY, f64::max);
    (left + right_edge) / 2.0
}

// 11 章の「重なる」: x と y の重なりの幅が、どちらも許容を超える (接するだけは数えない)
fn overlaps(a: &Rect, b: &Rect) -> bool {
    let x = right(a).min(right(b)) - a.x.max(b.x);
    let y = bottom(a).min(bottom(b)) - a.y.max(b.y);
    x > TOL && y > TOL
}

fn contains(outer: &Rect, inner: &Rect) -> bool {
    inner.x >= outer.x - TOL
        && inner.y >= outer.y - TOL
        && right(inner) <= right(outer) + TOL
        && bottom(inner) <= bottom(outer) + TOL
}

fn contains_point(outer: &Rect, point: [f64; 2]) -> bool {
    point[0] >= outer.x - TOL
        && point[0] <= right(outer) + TOL
        && point[1] >= outer.y - TOL
        && point[1] <= bottom(outer) + TOL
}

// 点が矩形の中に許容を超えて入る
fn strictly_contains_point(outer: &Rect, point: [f64; 2]) -> bool {
    point[0] > outer.x + TOL
        && point[0] < right(outer) - TOL
        && point[1] > outer.y + TOL
        && point[1] < bottom(outer) - TOL
}

// 枠の矩形: outline を上へラベルの行ぶん広げたもの (箱の大きさにはラベルの行が入る。4.2 の 2)
fn with_label(outline: &Rect) -> Rect {
    Rect {
        y: outline.y - LABEL_HEIGHT,
        height: outline.height + LABEL_HEIGHT,
        ..*outline
    }
}

fn expanded(rect: &Rect, by: f64) -> Rect {
    Rect {
        x: rect.x - by,
        y: rect.y - by,
        width: rect.width + by * 2.0,
        height: rect.height + by * 2.0,
    }
}

fn has_size(rect: &Rect) -> bool {
    rect.width > 0.0 && rect.height > 0.0
}

fn is_subset(inner: &Frame, outer: &Frame) -> bool {
    inner.members.iter().all(|id| outer.members.contains(id))
}

// 入れ子の 1 段ごとの余白の差 (frames.rs の NEST_STEP)
fn nest_step() -> f64 {
    frame_padding(1).side - frame_padding(0).side
}

// 範囲の深さの方向の間隔 (LR は spacingHorizontal、TB は spacingDepthDown。TB の値がなければ spacingHorizontal の半分)
fn spacing_depth(direction: Direction, options: &LayoutOptions) -> f64 {
    match direction {
        Direction::Lr => options.spacing_horizontal,
        Direction::Tb => options
            .spacing_depth_down
            .unwrap_or(options.spacing_horizontal / 2.0),
    }
}

// 入口に帯を取る枠: direction を書いた、親を含まない、根が 2 つ以上の箱 (外と同じ向きでも取る)
fn has_entry_band(structure: &DirectedStructure, frame: usize) -> bool {
    structure.frames[frame].group.direction.is_some()
        && structure
            .blocks
            .blocks
            .iter()
            .any(|block| block.frame == frame && block.parent.is_some() && block.roots.len() >= 2)
}

// ---- 不変条件 (11 章) ----

// 破れの数と、確かめた対象の数。破れの中身は messages に残す
#[derive(Debug, Default)]
struct Report {
    i1: usize,
    i2: usize,
    i3: usize,
    i5d: usize,
    i5s: usize,
    ia1: usize,
    ia2: usize,
    i7: usize,
    i8: usize,
    // 集約点を置く枠の room (8.3。側と、中身の端 + room まで広がること)
    room: usize,
    // 結果の形 (枠と組の数、ノードの矩形、layout_document_with_counts と同じ結果)
    shape: usize,
    // 確かめた対象の数
    documents: usize,
    constraints: usize,
    dropped: usize,
    vertex_pairs: usize,
    nested_pairs: usize,
    aggregates: usize,
    messages: Vec<String>,
}

impl Report {
    fn violations(&self) -> usize {
        self.i1
            + self.i2
            + self.i3
            + self.i5d
            + self.i5s
            + self.ia1
            + self.ia2
            + self.i7
            + self.i8
            + self.room
            + self.shape
    }

    fn add(&mut self, other: Report) {
        self.i1 += other.i1;
        self.i2 += other.i2;
        self.i3 += other.i3;
        self.i5d += other.i5d;
        self.i5s += other.i5s;
        self.ia1 += other.ia1;
        self.ia2 += other.ia2;
        self.i7 += other.i7;
        self.i8 += other.i8;
        self.room += other.room;
        self.shape += other.shape;
        self.documents += other.documents;
        self.constraints += other.constraints;
        self.dropped += other.dropped;
        self.vertex_pairs += other.vertex_pairs;
        self.nested_pairs += other.nested_pairs;
        self.aggregates += other.aggregates;
        self.messages.extend(other.messages);
    }

    fn assert_clean(&self, what: &str) {
        let shown: Vec<&String> = self.messages.iter().take(40).collect();
        assert_eq!(
            self.violations(),
            0,
            "{what}: 破れ I1 {} I2 {} I3 {} I5d {} I5s {} IA1 {} IA2 {} I7 {} I8 {} room {} 形 {}\n{shown:#?}",
            self.i1,
            self.i2,
            self.i3,
            self.i5d,
            self.i5s,
            self.ia1,
            self.ia2,
            self.i7,
            self.i8,
            self.room,
            self.shape
        );
    }
}

// 範囲の中の頂点: 範囲にじかにいるノードか、すぐ内側の箱 (frames の添字)
#[derive(Debug, Clone, Copy, PartialEq)]
enum Vertex {
    Node(u32),
    Box(usize),
}

// frames の添字 → その枠の範囲の添字
fn range_of_frame(structure: &DirectedStructure, frame: usize) -> Option<usize> {
    structure
        .ranges
        .ranges
        .iter()
        .position(|range| range.frame == Some(frame))
}

// ノードを範囲 r の頂点に写す。r の外のノードは None
fn vertex_in(structure: &DirectedStructure, node: u32, r: usize) -> Option<Vertex> {
    let ranges = &structure.ranges.ranges;
    let mut k = *structure.ranges.range_of.get(&node)?;
    if k == r {
        return Some(Vertex::Node(node));
    }
    loop {
        let parent = ranges[k].parent?;
        if parent == r {
            return ranges[k].frame.map(Vertex::Box);
        }
        k = parent;
    }
}

// 配置の木の頂点を (範囲, 範囲の頂点) に写す。仮の根は None
fn slot_vertex(structure: &DirectedStructure, slot: Slot) -> Option<(usize, Vertex)> {
    match slot {
        Slot::Node(id) => Some((*structure.ranges.range_of.get(&id)?, Vertex::Node(id))),
        Slot::Block(index) => {
            let frame = structure.blocks.blocks[index].frame;
            let range = range_of_frame(structure, frame)?;
            Some((structure.ranges.ranges[range].parent?, Vertex::Box(frame)))
        }
        Slot::Joint(_) | Slot::Origin => None,
    }
}

// 深さの比べに使う頂点の矩形 (箱は outline。I5d の定義)
fn depth_rect(layout: &DirectedLayout, vertex: Vertex) -> Option<Rect> {
    match vertex {
        Vertex::Node(id) => layout.result.rects.get(&id).copied().filter(has_size),
        Vertex::Box(frame) => layout.result.frames[frame].outline,
    }
}

// 兄弟の比べに使う頂点の矩形 (箱はラベルの行を含む箱の大きさ)
fn extent_rect(layout: &DirectedLayout, vertex: Vertex) -> Option<Rect> {
    match vertex {
        Vertex::Box(frame) => layout.result.frames[frame].outline.map(|o| with_label(&o)),
        node => depth_rect(layout, node),
    }
}

fn depth_holds(u: &Rect, v: &Rect, direction: Direction, options: &LayoutOptions) -> bool {
    let spacing = spacing_depth(direction, options);
    match direction {
        Direction::Lr => v.x >= right(u) + spacing - TOL,
        Direction::Tb => v.y >= bottom(u) + spacing - TOL,
    }
}

/// 11 章の不変条件を、layout_directed の結果だけから数える。
/// I1: メンバーでないノードの矩形が、箱にした枠の矩形 (outline + ラベルの行) に入らない。
/// I2: メンバーの交わらない箱にした枠どうしが重ならない。
/// I3: 入れ子の箱にした枠では、内側の枠の矩形 (room 込み、ラベルの行込み) が外の枠の outline の中。
/// I5d: 範囲 R の中の制約 u → v で、R が LR なら v の左 ≥ u の右 + spacing_depth(R) − 0.5、TB なら上と下で同じ。
///      配置の木 (placement_tree) の親子は捨てない制約で、どれも成り立つ。配置上の親と relations の制約は、
///      成り立たないものの数が RangeLayout.dropped 以下 (捨てた制約を除く)。
/// I5s: 同じ範囲の 2 頂点 (ノードと、箱はラベルの行込みの矩形) が重ならない (深さの区間が重なれば兄弟の方向で離れる)。
/// IA1: 集約点は frame の outline の中で、その中の子の枠の矩形に入らない。frame が None なら、点の入る枠は sources を含む枠だけ。
/// IA2: 集約点は sources のどの矩形にも入らない。
/// I7: passes = 1。I8: 同じ入力を 2 回配置して同じ結果。
fn check_directed_invariants(name: &str, doc: &Doc) -> Report {
    let options = doc.options();
    let mut report = Report {
        documents: 1,
        ..Report::default()
    };
    let layout = doc.layout();
    let structure = &layout.structure;
    let result = &layout.result;
    let ranges = &structure.ranges.ranges;
    let frames = &structure.frames;
    let note = |report: &mut Report, text: String| report.messages.push(format!("{name}: {text}"));

    // 結果の形と入口
    let entry = layout_document_with_counts(
        &doc.input,
        &doc.groups,
        &doc.groups_of,
        Some(options.clone()),
        None,
    )
    .expect("layout_document_with_counts で配置できる");
    // 入口が向きつきの経路に入るのは、TB を書いた (図全体かどれかのグループ。枠のないグループも数える)、集約の組ができる、
    // chain のまとまりで枠の分け方が変わる、入口に帯を取る枠がある、のどれかのとき (design.md 3.2 の 1 の案 B、4.6 の 9)。LR だけでどれも起きない文書は、
    // direction を書かない同じ文書と同じ結果 (今の経路)。0.14.0 までの段の期待は、direction を書いた文書はいつも layout_directed と同じ
    // (deviations.md の F11-08)。枠のないグループの TB を数えるのは 2026-12-21 作った図を見る 5/18 から (deviations.md の FX3-03)
    let projected = project(&doc.input).expect("project できる");
    let directed_entry = options.direction == Some(Direction::Tb)
        || doc
            .groups
            .iter()
            .any(|group| group.direction == Some(Direction::Tb))
        || !structure.aggregates.is_empty()
        || (0..frames.len()).any(|frame| has_entry_band(structure, frame))
        // 枠の分け方はグループの id、メンバー、段で比べる。構造の枠の group は、親を含まないまとまりだけのグループで外と同じ向きの
        // direction を外したもの (design.md 4.7) なので、文書の groups の GroupDef とは比べない (deviations.md の FX4-07、P9-20)
        || frames
            .iter()
            .map(|frame| (&frame.group.id, &frame.members, frame.level))
            .ne(compute_frames(
                &projected,
                &doc.groups,
                &doc.groups_of,
                &layout_children_of(&projected),
            )
            .iter()
            .map(|frame| (&frame.group.id, &frame.members, frame.level)));
    if directed_entry {
        if entry != (layout.result.clone(), layout.counts) {
            report.shape += 1;
            note(
                &mut report,
                "layout_document_with_counts の結果が layout_directed と違う".into(),
            );
        }
    } else {
        let unwritten = layout_document_with_counts(
            &doc.input,
            &doc.groups,
            &doc.groups_of,
            Some(LayoutOptions {
                direction: None,
                ..options.clone()
            }),
            None,
        )
        .expect("direction を外しても配置できる");
        if entry != unwritten || !entry.0.node_directions.is_empty() {
            report.shape += 1;
            note(
                &mut report,
                "LR だけの文書の layout_document_with_counts の結果が、direction を書かない結果と違う".into(),
            );
        }
    }
    let frames_match = result.frames.len() == frames.len()
        && result
            .frames
            .iter()
            .zip(frames)
            .all(|(entry, frame)| &entry.frame == frame);
    if !frames_match || result.graph != structure.graph {
        report.shape += 1;
        note(&mut report, "結果の frames か graph が構造と違う".into());
    }
    if layout.ranges.rooms.len() != frames.len()
        || layout.ranges.aggregate_points.len() != structure.aggregates.len()
    {
        report.shape += 1;
        note(
            &mut report,
            "rooms は枠ごと、aggregate_points は組ごと".into(),
        );
        return report;
    }
    for node in &structure.graph.nodes {
        match result.rects.get(&node.id) {
            Some(rect)
                if [rect.x, rect.y, rect.width, rect.height]
                    .iter()
                    .all(|value| value.is_finite()) => {}
            _ => {
                report.shape += 1;
                note(
                    &mut report,
                    format!("ノード {} の矩形がないか有限でない", node.id),
                );
            }
        }
    }
    let boxed: Vec<usize> = structure
        .blocks
        .blocks
        .iter()
        .map(|block| block.frame)
        .collect();
    let outline_of = |frame: usize| result.frames[frame].outline;

    // I7
    if result.passes != 1 {
        report.i7 += 1;
        note(&mut report, format!("passes が {}", result.passes));
    }

    // I8
    let again = doc.layout();
    if again.result != layout.result
        || again.ranges.rooms != layout.ranges.rooms
        || again.ranges.aggregate_points != layout.ranges.aggregate_points
        || again.ranges.dropped != layout.ranges.dropped
        || again.counts != layout.counts
    {
        report.i8 += 1;
        note(&mut report, "同じ入力で結果が変わる".into());
    }

    // I1
    for &frame in &boxed {
        let Some(outline) = outline_of(frame) else {
            continue;
        };
        let area = with_label(&outline);
        for (id, rect) in &result.rects {
            if has_size(rect) && !frames[frame].members.contains(id) && overlaps(rect, &area) {
                report.i1 += 1;
                note(
                    &mut report,
                    format!("ノード {id} が枠 {} に入る (I1)", frames[frame].group.id),
                );
            }
        }
    }

    // I2、I3
    for (i, &a) in boxed.iter().enumerate() {
        for &b in &boxed[i + 1..] {
            let (Some(outline_a), Some(outline_b)) = (outline_of(a), outline_of(b)) else {
                continue;
            };
            let (frame_a, frame_b) = (&frames[a], &frames[b]);
            let shared = frame_a
                .members
                .iter()
                .any(|id| frame_b.members.contains(id));
            if !shared {
                if overlaps(&with_label(&outline_a), &with_label(&outline_b)) {
                    report.i2 += 1;
                    note(
                        &mut report,
                        format!(
                            "枠 {} と {} が重なる (I2)",
                            frame_a.group.id, frame_b.group.id
                        ),
                    );
                }
                continue;
            }
            let pair = if is_subset(frame_a, frame_b) && frame_a.level < frame_b.level {
                Some((a, b))
            } else if is_subset(frame_b, frame_a) && frame_b.level < frame_a.level {
                Some((b, a))
            } else {
                None
            };
            let Some((inner, outer)) = pair else {
                report.i3 += 1;
                note(
                    &mut report,
                    format!(
                        "箱の枠 {} と {} の入れ子が決まらない (I3)",
                        frame_a.group.id, frame_b.group.id
                    ),
                );
                continue;
            };
            report.nested_pairs += 1;
            let inner_area = with_label(&outline_of(inner).unwrap());
            if !contains(&outline_of(outer).unwrap(), &inner_area) {
                report.i3 += 1;
                note(
                    &mut report,
                    format!(
                        "内側の枠 {} が外の枠 {} からはみ出す (I3)",
                        frames[inner].group.id, frames[outer].group.id
                    ),
                );
            }
        }
    }

    // I5d: 配置の木の親子 (捨てない制約)
    let graph = &structure.graph;
    let mut predecessors: IndexMap<u32, Vec<u32>> = graph
        .nodes
        .iter()
        .map(|node| (node.id, Vec::new()))
        .collect();
    for (child, parent) in &graph.layout_parent {
        predecessors.entry(*child).or_default().push(*parent);
    }
    for edge in &graph.edges {
        if edge.kind != VisibleEdgeKind::Tree && !edge.excluded_from_layout {
            predecessors
                .entry(edge.target)
                .or_default()
                .push(edge.source);
        }
    }
    let tree = placement_tree(
        graph,
        &structure.children_of,
        frames,
        &structure.blocks,
        &predecessors,
    );
    for (child, parent) in &tree.parent_of {
        if let Slot::Block(index) = parent
            && tree
                .inner
                .get(*index)
                .is_some_and(|(root, _)| root == child)
        {
            continue;
        }
        let (Some((r_child, v)), Some((r_parent, u))) = (
            slot_vertex(structure, *child),
            slot_vertex(structure, *parent),
        ) else {
            continue;
        };
        if r_child != r_parent || u == v {
            continue;
        }
        let (Some(u_rect), Some(v_rect)) = (depth_rect(&layout, u), depth_rect(&layout, v)) else {
            continue;
        };
        report.constraints += 1;
        if !depth_holds(&u_rect, &v_rect, ranges[r_child].direction, &options) {
            report.i5d += 1;
            note(
                &mut report,
                format!("配置の木の親 {u:?} → 子 {v:?} が範囲 {r_child} の向きに並ばない (I5d)"),
            );
        }
    }

    // I5d: 配置上の親と relations (捨ててよい制約。成り立たない数が dropped 以下)
    let mut pairs: Vec<(u32, u32)> = graph
        .layout_parent
        .iter()
        .map(|(child, parent)| (*parent, *child))
        .collect();
    for edge in &graph.edges {
        if edge.kind != VisibleEdgeKind::Tree && !edge.excluded_from_layout {
            pairs.push((edge.source, edge.target));
        }
    }
    let mut broken = 0;
    for (source, target) in pairs {
        for (r, range) in ranges.iter().enumerate() {
            let (Some(u), Some(v)) = (
                vertex_in(structure, source, r),
                vertex_in(structure, target, r),
            ) else {
                continue;
            };
            if u == v {
                continue;
            }
            let (Some(u_rect), Some(v_rect)) = (depth_rect(&layout, u), depth_rect(&layout, v))
            else {
                continue;
            };
            report.constraints += 1;
            if !depth_holds(&u_rect, &v_rect, range.direction, &options) {
                broken += 1;
            }
        }
    }
    report.dropped += layout.ranges.dropped;
    if broken > layout.ranges.dropped {
        report.i5d += broken - layout.ranges.dropped;
        note(
            &mut report,
            format!(
                "成り立たない制約 {broken} が捨てた数 {} より多い (I5d)",
                layout.ranges.dropped
            ),
        );
    }

    // I5s
    for r in 0..ranges.len() {
        let mut vertices: Vec<(Vertex, Rect)> = Vec::new();
        for node in &graph.nodes {
            if structure.ranges.range_of.get(&node.id) == Some(&r)
                && let Some(rect) = extent_rect(&layout, Vertex::Node(node.id))
            {
                vertices.push((Vertex::Node(node.id), rect));
            }
        }
        for range in ranges {
            if range.parent == Some(r)
                && let Some(frame) = range.frame
                && let Some(rect) = extent_rect(&layout, Vertex::Box(frame))
            {
                vertices.push((Vertex::Box(frame), rect));
            }
        }
        for i in 0..vertices.len() {
            for j in i + 1..vertices.len() {
                report.vertex_pairs += 1;
                if overlaps(&vertices[i].1, &vertices[j].1) {
                    report.i5s += 1;
                    note(
                        &mut report,
                        format!(
                            "範囲 {r} の {:?} と {:?} が重なる (I5s)",
                            vertices[i].0, vertices[j].0
                        ),
                    );
                }
            }
        }
    }

    // IA1、IA2、room
    for (index, aggregate) in structure.aggregates.iter().enumerate() {
        report.aggregates += 1;
        let point = layout.ranges.aggregate_points[index];
        if !point[0].is_finite() || !point[1].is_finite() {
            report.ia1 += 1;
            note(&mut report, format!("集約 {index} の点が有限でない"));
            continue;
        }
        match aggregate.frame {
            Some(frame) => {
                let Some(outline) = outline_of(frame) else {
                    continue;
                };
                if !contains_point(&outline, point) {
                    report.ia1 += 1;
                    note(
                        &mut report,
                        format!(
                            "集約 {index} の点が枠 {} の外 (IA1)",
                            frames[frame].group.id
                        ),
                    );
                }
                for &child in &boxed {
                    if child == frame
                        || !is_subset(&frames[child], &frames[frame])
                        || frames[child].level >= frames[frame].level
                    {
                        continue;
                    }
                    if let Some(inner) = outline_of(child)
                        && strictly_contains_point(&with_label(&inner), point)
                    {
                        report.ia1 += 1;
                        note(
                            &mut report,
                            format!(
                                "集約 {index} の点が子の枠 {} の中 (IA1)",
                                frames[child].group.id
                            ),
                        );
                    }
                }
            }
            None => {
                for &other in &boxed {
                    let Some(outline) = outline_of(other) else {
                        continue;
                    };
                    let has_source = aggregate
                        .sources
                        .iter()
                        .any(|id| frames[other].members.contains(id));
                    if !has_source && strictly_contains_point(&with_label(&outline), point) {
                        report.ia1 += 1;
                        note(
                            &mut report,
                            format!(
                                "枠のない集約 {index} の点が元の項目を含まない枠 {} の中 (IA1)",
                                frames[other].group.id
                            ),
                        );
                    }
                }
            }
        }
        for id in &aggregate.sources {
            if let Some(rect) = result.rects.get(id)
                && has_size(rect)
                && strictly_contains_point(rect, point)
            {
                report.ia2 += 1;
                note(
                    &mut report,
                    format!("集約 {index} の点が元の項目 {id} の中 (IA2)"),
                );
            }
        }
    }
    for (frame, room) in layout.ranges.rooms.iter().enumerate() {
        let users: Vec<usize> = structure
            .aggregates
            .iter()
            .enumerate()
            .filter(|(_, aggregate)| aggregate.frame == Some(frame))
            .map(|(index, _)| index)
            .collect();
        let Some(room) = room else {
            if !users.is_empty() {
                report.room += 1;
                note(
                    &mut report,
                    format!("集約点を置く枠 {frame} に room がない"),
                );
            }
            continue;
        };
        if users.is_empty() && (room.right > 0.0 || room.bottom > 0.0) {
            report.room += 1;
            note(
                &mut report,
                format!("集約点のない枠 {frame} に集約点の側の room がある"),
            );
            continue;
        }
        if (room.left > 0.0 || room.top > 0.0) && !has_entry_band(structure, frame) {
            report.room += 1;
            note(
                &mut report,
                format!("入口に帯を取らない枠 {frame} に入口の側の room がある"),
            );
        }
        if users.is_empty() && room.left == 0.0 && room.top == 0.0 {
            report.room += 1;
            note(&mut report, format!("枠 {frame} の room がどの側も 0"));
        }
        for &index in &users {
            let side_ok = match ranges[structure.aggregates[index].point_range].direction {
                Direction::Tb => room.bottom > 0.0,
                Direction::Lr => room.right > 0.0,
            };
            if !side_ok {
                report.room += 1;
                note(
                    &mut report,
                    format!("枠 {frame} の room の側が集約 {index} の範囲の向きと違う"),
                );
            }
        }
        let Some(outline) = outline_of(frame) else {
            continue;
        };
        let mut content: Vec<Rect> = frames[frame]
            .members
            .iter()
            .filter_map(|id| result.rects.get(id).copied().filter(has_size))
            .collect();
        // 入口の側の room は、内側の枠ではなくメンバーの矩形の端から測る
        let members_left = content.iter().map(|r| r.x).fold(f64::INFINITY, f64::min);
        let members_top = content.iter().map(|r| r.y).fold(f64::INFINITY, f64::min);
        if room.left > 0.0 && outline.x > members_left - room.left + TOL
            || room.top > 0.0 && outline.y > members_top - room.top + TOL
        {
            report.room += 1;
            note(
                &mut report,
                format!("枠 {frame} の入口の側の辺がメンバーの端 − room に届かない"),
            );
        }
        for &child in &boxed {
            if child != frame
                && is_subset(&frames[child], &frames[frame])
                && frames[child].level < frames[frame].level
                && let Some(inner) = outline_of(child)
            {
                content.push(inner);
            }
        }
        let content_right = content.iter().map(right).fold(f64::NEG_INFINITY, f64::max);
        let content_bottom = content.iter().map(bottom).fold(f64::NEG_INFINITY, f64::max);
        if room.bottom > 0.0 && bottom(&outline) < content_bottom + room.bottom - TOL {
            report.room += 1;
            note(
                &mut report,
                format!("枠 {frame} の下の辺が中身の端 + room に届かない"),
            );
        }
        if room.right > 0.0 && right(&outline) < content_right + room.right - TOL {
            report.room += 1;
            note(
                &mut report,
                format!("枠 {frame} の右の辺が中身の端 + room に届かない"),
            );
        }
    }
    report
}

// ---- 見本の Markdown (design/samples/ の direction を書いた 9 個の写し) ----

const RELEASE_BODY: &str = "# 新機能リリースの流れ

## 要件定義

## 設計 %design
### 画面設計
### API設計

## 実装 %build
### フロントエンド
- [x] 一覧画面
- [ ] 登録フォーム
- [ ] テスト
### バックエンド
- [x] 検索API
- [ ] 登録API
- [ ] テスト

## 検証 %qa
- [ ] 結合テスト
- [ ] 受入テスト

## **公開**
";

const STEPS_BODY: &str = "# リリース作業の手順

## ブランチを切る %dev
## 変更を入れる %dev
## レビューを受ける %dev

## ビルドする %ci
## 単体テスト %ci
## 結合テスト %ci

## ステージングに出す %release
## 動作確認 %release
## 本番に出す %release
";

const COLORS: [&str; 3] = ["#3B7DD8", "#8A5FC2", "#E0A100"];

fn groups_yaml(source: &mut String, groups: [(&str, &str); 3], group_direction: Option<&str>) {
    source.push_str("    groups:\n");
    for ((id, label), color) in groups.into_iter().zip(COLORS) {
        source.push_str(&format!(
            "        {id}:\n            label: {label}\n            color: \"{color}\"\n            boundary: true\n"
        ));
        if let Some(value) = group_direction {
            source.push_str(&format!("            direction: {value}\n"));
        }
    }
}

// 見本 release-*.md。joins が真なら -c の形 (設計/* --> 実装 などの join)
fn release(direction: &str, group_direction: Option<&str>, joins: bool) -> String {
    let mut source = format!(
        "---\ntitle: 新機能リリースの流れ\nmarkdag:\n    direction: {direction}\n    relations:\n        chain:\n"
    );
    if joins {
        source.push_str(
            "            - 要件定義 --> 設計\n        join:\n            - 設計/* --> 実装\n            - 実装/* --> 検証\n            - 検証/* --> 公開\n",
        );
    } else {
        source.push_str("            - 要件定義 --> 設計 --> 実装 --> 検証 --> 公開\n");
    }
    groups_yaml(
        &mut source,
        [
            ("design", "設計チーム"),
            ("build", "開発チーム"),
            ("qa", "品質保証"),
        ],
        group_direction,
    );
    source.push_str("---\n\n");
    source.push_str(RELEASE_BODY);
    source
}

// 見本 steps-*.md
fn steps(direction: &str, group_direction: Option<&str>) -> String {
    let mut source = format!(
        "---\ntitle: リリース作業の手順\nmarkdag:\n    direction: {direction}\n    relations:\n        chain:\n            - ブランチを切る --> 変更を入れる --> レビューを受ける --> ビルドする --> 単体テスト --> 結合テスト --> ステージングに出す --> 動作確認 --> 本番に出す\n"
    );
    groups_yaml(
        &mut source,
        [("dev", "開発"), ("ci", "CI"), ("release", "リリース")],
        group_direction,
    );
    source.push_str("---\n\n");
    source.push_str(STEPS_BODY);
    source
}

// design.md 11 章の見本の 9 個 (名前は見本のファイル名)
fn samples() -> Vec<(&'static str, String)> {
    vec![
        ("release-tb.md", release("TB", None, false)),
        ("release-tb-lr.md", release("TB", Some("LR"), false)),
        ("release-lr-tb.md", release("LR", Some("TB"), false)),
        ("steps-tb.md", steps("TB", None)),
        ("steps-tb-lr.md", steps("TB", Some("LR"))),
        ("steps-lr-tb.md", steps("LR", Some("TB"))),
        ("release-tb-c.md", release("TB", None, true)),
        ("release-tb-lr-c.md", release("TB", Some("LR"), true)),
        ("release-lr-tb-c.md", release("LR", Some("TB"), true)),
    ]
}

// ---- 設計のレビューの入力 (records/design-review-a.md と design-review-b.md の同じ番号の節の写し) ----

// A-01: 入れ子の枠の内側に集約点 (外 LR、内 TB。room は下)
const NESTED_ROOM_DOWN_A01: &str = "---
title: 入れ子の枠と集約点の余白
markdag:
    relations:
        join:
            - 設計/* --> 実装
    groups:
        project:
            label: プロジェクト
            boundary: true
            direction: LR
        design:
            label: 設計チーム
            boundary: true
            direction: TB
---

# 新機能

## 設計 %project %design
### 画面設計
### API設計

## 実装 %project
";

// A-02: 同じメンバーの 3 段の枠と集約点
const THREE_LEVEL_FRAMES_A02: &str = "---
title: 3 段の枠と集約点
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
    groups:
        outer:
            label: 外
            boundary: true
        middle:
            label: 中
            boundary: true
        inner:
            label: 内
            boundary: true
---

# 新機能

## 設計 %outer %middle %inner
### 画面設計
### API設計

## 実装
";

// A-03: 同じメンバーで向きの違う 2 つの枠
const SAME_MEMBERS_TWO_DIRECTIONS_A03: &str = "---
title: 同じメンバーの枠で向きが違う
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
    groups:
        phase:
            label: 工程
            boundary: true
            direction: LR
        owner:
            label: 担当
            boundary: true
            direction: TB
---

# 新機能

## 設計 %phase %owner
### 画面設計
### API設計

## 実装
";

// A-05: 親を含まない枠 (箱の中の木の根が 2 つ)
const TWO_ROOTS_BOX_A05: &str = "---
title: 親を含まない枠 (根が 2 つ)
markdag:
    direction: TB
    groups:
        screens:
            label: 画面まわり
            boundary: true
            direction: LR
            members:
                - 画面設計
                - API設計
---

# 新機能

## 設計
### 画面設計
### API設計
### DB設計
";

// A-08: 出口に置けず後戻りする行き先
const FALLBACK_TARGET_A08: &str = "---
title: 出口に置けず後戻りする行き先
markdag:
    direction: TB
    relations:
        chain:
            - 告知 --> 調整/日程
        join:
            - 設計/* --> 告知
    groups:
        design:
            label: 設計チーム
            boundary: true
            direction: LR
---

# 新機能

## 設計 %design
### 画面設計
### API設計

## 調整 %design
### 日程

## 告知
";

// A-13: 行き先だけが上から下の枠の中 (図全体の direction は書かない)
const TARGET_ONLY_IN_TB_FRAME_A13: &str = "---
title: 行き先だけが上から下の枠の中
markdag:
    relations:
        join:
            - 設計/* --> 実装
    groups:
        build:
            label: 開発チーム
            boundary: true
            direction: TB
---

# 新機能

## 設計
### 画面設計
### API設計

## 実装 %build
### フロントエンド
### バックエンド
";

// A-14: 上から下の範囲の中の loose の枠
const LOOSE_IN_TB_A14: &str = "---
title: 上から下の範囲の中の loose の枠
markdag:
    direction: TB
    groups:
        front:
            label: 前半
            boundary: true
            members:
                - 設計
                - 実装
        back:
            label: 後半
            boundary: true
            direction: LR
            members:
                - 実装
                - 検証
---

# 新機能

## 設計
### 画面設計

## 実装
### 一覧画面
### 登録画面

## 検証
### 結合テスト
";

// B-03: 入れ子の枠の内側に集約点 (外 TB、内 LR。room は右)
const NESTED_ROOM_RIGHT_B03: &str = "---
title: 入れ子の枠の内側に集約点
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
    groups:
        proj:
            label: プロジェクト
            boundary: true
            members:
                - 設計/**
                - 実装
        design:
            label: 設計チーム
            boundary: true
            direction: LR
---

# 入れ子の枠の内側に集約点

## 設計 %design
### 画面設計
### API設計

## 実装
";

// B-06: 根が 2 つの箱と同じメンバーの枠
const TWO_ROOTS_AND_SAME_MEMBERS_B06: &str = "---
title: 根が 2 つの箱と同じメンバーの枠
markdag:
    direction: TB
    relations:
        fork:
            - 前 --> A & B
    groups:
        g:
            label: 左から右の枠
            boundary: true
            direction: LR
        outer:
            label: 外の枠
            boundary: true
            members:
                - C/**
        inner:
            label: 内の枠
            boundary: true
            direction: LR
            members:
                - C/**
---

# 根が 2 つの箱と同じメンバーの枠

## 前
## A %g
## B %g
## C
### c1
### c2
";

// B-06 の後半 (外の箱の enter は内の箱の enter を写したもの) を見える形にした入力 (テスト役が足した)。
// ルートの子が同じメンバーの 2 つの枠の箱 1 つだけなので、ルートの出る点 (中心) が外の箱の enter にそろう
const SAME_MEMBERS_SINGLE_CHILD: &str = "---
title: 同じメンバーの枠が 1 つだけの子
markdag:
    direction: TB
    groups:
        outer:
            label: 外の枠
            boundary: true
            members:
                - C/**
        inner:
            label: 内の枠
            boundary: true
            direction: LR
            members:
                - C/**
---

# 根

## C
### c1
### c2
";

// B-07: 箱の子が 2 つで向きが混ざる
const MIXED_CHILD_BOXES_B07: &str = "---
title: 箱の子が 2 つで向きが混ざる
markdag:
    direction: TB
    relations:
        fork:
            - 設計 --> 実装 & 文書
    groups:
        design:
            label: 設計チーム
            boundary: true
            direction: LR
        build:
            label: 開発チーム
            boundary: true
            direction: LR
        docs:
            label: 文書チーム
            boundary: true
---

# 箱の子が 2 つで向きが混ざる

## 設計 %design
### 画面設計
### API設計

## 実装 %build
### フロント
### バック

## 文書 %docs
### 手順書
";

// B-08: 枠どうしで互いに依存する depends
const CROSS_DEPENDS_B08: &str = "---
title: 枠どうしで互いに依存する
markdag:
    direction: TB
    relations:
        depends:
            - 前工程/a1 --> 後工程/b1
            - 後工程/b2 --> 前工程/a2
    groups:
        front:
            label: 前工程
            boundary: true
        back:
            label: 後工程
            boundary: true
---

# 枠どうしで互いに依存する

## 前工程 %front
### a1
### a2

## 後工程 %back
### b1
### b2
";

// B-15: 箱にできない枠と上から下
const LOOSE_IN_TB_B15: &str = "---
title: 箱にできない枠と上から下
markdag:
    direction: TB
    groups:
        a:
            label: 前半
            boundary: true
            direction: LR
            members:
                - X/**
                - Y/**
        b:
            label: 後半
            boundary: true
            members:
                - Y/**
                - Z/**
---

# 箱にできない枠と上から下

## X
### x1
## Y
### y1
## Z
### z1
";

// 15.4 の「入れ子」: 全体 TB、外の枠 LR、内の枠 TB (テスト役が書いた入力)
const NESTED_TB_LR_TB: &str = "---
title: 上から下の中に左から右、その中に上から下
markdag:
    direction: TB
    groups:
        outer:
            label: 外
            boundary: true
            direction: LR
        inner:
            label: 内
            boundary: true
            direction: TB
---

# 新機能

## 設計 %outer
### 画面設計 %inner
#### 一覧
#### 詳細
### API設計

## 実装
";

fn review_inputs() -> Vec<(&'static str, &'static str)> {
    vec![
        ("A-01", NESTED_ROOM_DOWN_A01),
        ("A-02", THREE_LEVEL_FRAMES_A02),
        ("A-03", SAME_MEMBERS_TWO_DIRECTIONS_A03),
        ("A-05", TWO_ROOTS_BOX_A05),
        ("A-08", FALLBACK_TARGET_A08),
        ("A-13", TARGET_ONLY_IN_TB_FRAME_A13),
        ("A-14", LOOSE_IN_TB_A14),
        ("B-03", NESTED_ROOM_RIGHT_B03),
        ("B-06", TWO_ROOTS_AND_SAME_MEMBERS_B06),
        ("B-06 (1 つの子)", SAME_MEMBERS_SINGLE_CHILD),
        ("B-07", MIXED_CHILD_BOXES_B07),
        ("B-08", CROSS_DEPENDS_B08),
        ("B-15", LOOSE_IN_TB_B15),
        ("入れ子 TB / LR / TB", NESTED_TB_LR_TB),
    ]
}

// ---- 見本ごとの向き (15.4 の見本の項目) ----

#[test]
fn layout_ranges_15_4_release_tb_a1_parent_above_children_left_to_right() {
    let run = run(&release("TB", None, false));
    let root = run.rect("新機能リリースの流れ");
    let requirements = run.rect("要件定義");
    let design = run.rect("設計");
    let screen = run.rect("画面設計");
    let api = run.rect("API設計");
    assert!(below(&requirements, &root), "要件定義 はルートの下");
    assert!(below(&design, &requirements), "設計 は 要件定義 の下");
    assert!(same(screen.y, api.y), "画面設計 と API設計 の上がそろう");
    assert!(right_of(&api, &screen), "画面設計 が API設計 の左");
    assert!(below(&screen, &design), "子は 設計 の下");
    assert!(
        same(center_x(&design), row_middle_x(&[screen, api])),
        "設計 の中心が 画面設計 と API設計 の並びの真ん中"
    );
}

#[test]
fn layout_ranges_15_4_release_tb_lr_a2_frames_stack_and_spine() {
    let run = run(&release("TB", Some("LR"), false));
    let (design, build, qa) = (
        run.outline("design"),
        run.outline("build"),
        run.outline("qa"),
    );
    assert!(
        with_label(&build).y >= bottom(&design) - TOL,
        "開発チームの枠が設計チームの枠の下で重ならない"
    );
    assert!(
        with_label(&qa).y >= bottom(&build) - TOL,
        "品質保証の枠が開発チームの枠の下で重ならない"
    );
    let parent = run.rect("設計");
    let screen = run.rect("画面設計");
    let api = run.rect("API設計");
    assert!(right_of(&screen, &parent), "枠の中で 画面設計 が 設計 の右");
    assert!(below(&api, &screen), "画面設計 が API設計 の上");
    assert!(
        same(design.x, build.x) && same(build.x, qa.x),
        "3 つの枠の左の辺がそろう (並べ方 5): {} {} {}",
        design.x,
        build.x,
        qa.x
    );
    assert!(
        same(center_x(&run.rect("要件定義")), center_x(&parent)),
        "要件定義 と 設計 の中心の x がそろう (背骨)"
    );
}

#[test]
fn layout_ranges_15_4_release_lr_tb_a3_frames_left_to_right_children_below() {
    let run = run(&release("LR", Some("TB"), false));
    let (design, build, qa) = (
        run.outline("design"),
        run.outline("build"),
        run.outline("qa"),
    );
    assert!(
        right_of(&build, &design),
        "開発チームの枠が設計チームの枠の右"
    );
    assert!(right_of(&qa, &build), "品質保証の枠が開発チームの枠の右");
    // 4.4: 箱 → 箱で両方の向きが範囲 (LR) と違うので上の辺がそろう
    assert!(
        same(design.y, build.y) && same(build.y, qa.y),
        "3 つの枠の上の辺がそろう"
    );
    for (parent, children) in [
        ("設計", vec!["画面設計", "API設計"]),
        ("フロントエンド", vec!["一覧画面", "登録フォーム"]),
        ("検証", vec!["結合テスト", "受入テスト"]),
    ] {
        let parent_rect = run.rect(parent);
        let rects: Vec<Rect> = children.iter().map(|label| run.rect(label)).collect();
        for (label, rect) in children.iter().zip(&rects) {
            assert!(below(rect, &parent_rect), "{label} は {parent} の下");
        }
        assert!(same(rects[0].y, rects[1].y), "{parent} の子の上がそろう");
        assert!(right_of(&rects[1], &rects[0]), "{parent} の子は左から右");
    }
    let build_rect = run.rect("実装");
    assert!(below(&run.rect("フロントエンド"), &build_rect));
    assert!(right_of(
        &run.rect("バックエンド"),
        &run.rect("フロントエンド")
    ));
}

#[test]
fn layout_ranges_15_4_steps_tb_lr_b2_rows_aligned_left() {
    let run = run(&steps("TB", Some("LR")));
    for (group, members) in [
        (
            "dev",
            ["ブランチを切る", "変更を入れる", "レビューを受ける"],
        ),
        ("ci", ["ビルドする", "単体テスト", "結合テスト"]),
        ("release", ["ステージングに出す", "動作確認", "本番に出す"]),
    ] {
        let rects: Vec<Rect> = members.iter().map(|label| run.rect(label)).collect();
        for pair in rects.windows(2) {
            assert!(
                right_of(&pair[1], &pair[0]),
                "枠 {group} のメンバーは左から右"
            );
            assert!(
                same(bottom(&pair[0]), bottom(&pair[1])),
                "枠 {group} の下線の高さがそろう"
            );
        }
    }
    let (dev, ci, release) = (
        run.outline("dev"),
        run.outline("ci"),
        run.outline("release"),
    );
    assert!(
        same(dev.x, ci.x) && same(ci.x, release.x),
        "3 つの枠の左の辺がそろう"
    );
    assert!(
        with_label(&ci).y >= bottom(&dev) - TOL,
        "開発 → CI は上から下"
    );
    assert!(
        with_label(&release).y >= bottom(&ci) - TOL,
        "CI → リリース は上から下"
    );
}

#[test]
fn layout_ranges_15_4_steps_lr_tb_b3_columns_aligned_top() {
    let run = run(&steps("LR", Some("TB")));
    for (group, members) in [
        (
            "dev",
            ["ブランチを切る", "変更を入れる", "レビューを受ける"],
        ),
        ("ci", ["ビルドする", "単体テスト", "結合テスト"]),
        ("release", ["ステージングに出す", "動作確認", "本番に出す"]),
    ] {
        let rects: Vec<Rect> = members.iter().map(|label| run.rect(label)).collect();
        for pair in rects.windows(2) {
            assert!(below(&pair[1], &pair[0]), "枠 {group} のメンバーは上から下");
        }
    }
    let (dev, ci, release) = (
        run.outline("dev"),
        run.outline("ci"),
        run.outline("release"),
    );
    assert!(
        same(dev.y, ci.y) && same(ci.y, release.y),
        "3 つの枠の上の辺がそろう"
    );
    assert!(right_of(&ci, &dev), "開発 → CI は左から右");
    assert!(right_of(&release, &ci), "CI → リリース は左から右");
}

#[test]
fn layout_ranges_15_4_steps_tb_b1_one_column() {
    let run = run(&steps("TB", None));
    let labels = [
        "ブランチを切る",
        "変更を入れる",
        "レビューを受ける",
        "ビルドする",
        "単体テスト",
        "結合テスト",
        "ステージングに出す",
        "動作確認",
        "本番に出す",
    ];
    let rects: Vec<Rect> = labels.iter().map(|label| run.rect(label)).collect();
    for (pair, names) in rects.windows(2).zip(labels.windows(2)) {
        assert!(
            below(&pair[1], &pair[0]),
            "{} は {} の下",
            names[1],
            names[0]
        );
        assert!(
            same(center_x(&pair[0]), center_x(&pair[1])),
            "{} と {} の中心の x がそろう (1 列)",
            names[0],
            names[1]
        );
    }
}

#[test]
fn layout_ranges_15_4_release_tb_c_c6_points_below_sources_room_down() {
    let run = run(&release("TB", None, true));
    for (target, group) in [("実装", "design"), ("検証", "build"), ("公開", "qa")] {
        let index = run.aggregate_to(target);
        let point = run.point(index);
        assert!(
            contains_point(&run.outline(group), point),
            "{target} への集約点が枠 {group} の中"
        );
        for rect in run.source_rects(index) {
            assert!(
                point[1] > bottom(&rect),
                "{target} への集約点が元の項目の下より下"
            );
        }
        let room = run.room(group).expect("枠に room がある");
        assert!(
            room.bottom > 0.0 && room.right == 0.0,
            "枠 {group} の room は下"
        );
    }
    assert!(
        run.rect("実装").y >= bottom(&run.outline("design")) - TOL,
        "実装 が設計チームの枠の下"
    );
}

#[test]
fn layout_ranges_15_4_release_tb_lr_c_c7_points_right_of_sources_room_right() {
    let run = run(&release("TB", Some("LR"), true));
    for (target, group) in [("実装", "design"), ("検証", "build"), ("公開", "qa")] {
        let index = run.aggregate_to(target);
        let point = run.point(index);
        assert!(
            contains_point(&run.outline(group), point),
            "{target} への集約点が枠 {group} の中"
        );
        for rect in run.source_rects(index) {
            assert!(
                point[0] > right(&rect),
                "{target} への集約点が元の項目の右より右"
            );
        }
        let room = run.room(group).expect("枠に room がある");
        assert!(
            room.right > 0.0 && same(room.bottom, JOIN_TURN_ROOM),
            "枠 {group} の room は、集約点を置く右と、線を寄せる下"
        );
    }
}

#[test]
fn layout_ranges_15_4_release_lr_tb_c_c8_points_below_sources_target_right() {
    let run = run(&release("LR", Some("TB"), true));
    for (target, group) in [("実装", "design"), ("検証", "build"), ("公開", "qa")] {
        let index = run.aggregate_to(target);
        let point = run.point(index);
        assert!(
            contains_point(&run.outline(group), point),
            "{target} への集約点が枠 {group} の中"
        );
        for rect in run.source_rects(index) {
            assert!(
                point[1] > bottom(&rect),
                "{target} への集約点が元の項目の下より下"
            );
        }
        let room = run.room(group).expect("枠に room がある");
        assert!(
            room.bottom > 0.0 && same(room.right, JOIN_TURN_ROOM),
            "枠 {group} の room は、集約点を置く下と、線を寄せる右"
        );
    }
    assert!(
        run.rect("実装").x >= right(&run.outline("design")) - TOL,
        "実装 が設計チームの枠の右"
    );
}

#[test]
fn layout_ranges_15_4_nested_tb_lr_tb_inner_box_placed_as_one_vertex() {
    let run = run(NESTED_TB_LR_TB);
    let screen = run.rect("画面設計");
    let list = run.rect("一覧");
    let detail = run.rect("詳細");
    assert!(
        below(&list, &screen) && below(&detail, &screen),
        "内の枠の中は上から下"
    );
    assert!(right_of(&detail, &list), "内の枠の中の兄弟は左から右");
    let inner = run.outline("inner");
    let api = run.rect("API設計");
    let parent = run.rect("設計");
    assert!(
        api.y >= bottom(&inner) - TOL,
        "外の枠 (LR) の中で、内の枠の箱と兄弟の API設計 が上下に並ぶ"
    );
    assert!(
        inner.x >= right(&parent) - TOL && right_of(&api, &parent),
        "外の枠の中で、内の枠の箱と API設計 は 設計 の右"
    );
    assert!(
        contains(&run.outline("outer"), &with_label(&inner)),
        "内の枠は外の枠の中"
    );
}

// ---- 読み替えと幅 ----

#[test]
fn layout_ranges_15_4_lr_only_matches_undirected_judge_corpus() {
    // direction: LR だけを書き、枠も 2 つ以上の始点の join もない文書は、書かない同じ文書と rects と gaps が 1e-6 以内で同じ
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/judge/expected");
    let mut files: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    files.sort();
    let lr = LayoutOptions {
        direction: Some(Direction::Lr),
        ..LAYOUT_DEFAULTS
    };
    let (mut compared, mut skipped) = (0, 0);
    for path in files {
        let expected: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        let file = path.file_name().unwrap().to_str().unwrap().to_string();
        let (parsed, model) = judge_shape::boundary_from_expected(&expected).unwrap();
        let parsed: ParsedDocument = serde_json::from_value(parsed).unwrap();
        let groups: Vec<GroupDef> = serde_json::from_value(model["groups"].clone()).unwrap();
        let groups_of: IndexMap<u32, Vec<String>> = model["groupsOf"]
            .as_array()
            .unwrap()
            .iter()
            .map(|pair| serde_json::from_value(pair.clone()).unwrap())
            .collect();
        let relations: Vec<LayoutInputRelation> =
            serde_json::from_value(model["relations"].clone()).unwrap();
        let suppress: Vec<u32> = serde_json::from_value(model["suppressRootLine"].clone()).unwrap();
        let input =
            judge_harness::layout_input(&parsed.nodes, &relations, &suppress, &IndexSet::new());
        let structure = directed_structure(&input, &groups, &groups_of, &lr).unwrap();
        if !structure.frames.is_empty() || !structure.aggregates.is_empty() {
            skipped += 1;
            continue;
        }
        let directed =
            layout_document(&input, &groups, &groups_of, Some(lr.clone()), None).unwrap();
        let plain = layout_document(&input, &groups, &groups_of, None, None).unwrap();
        assert_eq!(
            directed.rects.len(),
            plain.rects.len(),
            "{file}: ノードの数"
        );
        for (id, rect) in &plain.rects {
            let other = directed.rects[id];
            for (a, b) in [
                (rect.x, other.x),
                (rect.y, other.y),
                (rect.width, other.width),
                (rect.height, other.height),
            ] {
                assert!(
                    (a - b).abs() <= 1e-6,
                    "{file}: ノード {id} の矩形 {rect:?} と {other:?}"
                );
            }
            assert!(
                (plain.gaps[id] - directed.gaps[id]).abs() <= 1e-6,
                "{file}: ノード {id} の gap"
            );
        }
        compared += 1;
    }
    eprintln!("LR の読み替え: 比べた文書 {compared}、枠か集約があり除いた文書 {skipped}");
    assert!(compared > 0, "比べた文書がある");
}

#[test]
fn layout_ranges_15_4_tb_rect_width_includes_padding_like_lr() {
    for (source, direction) in [
        (release("TB", None, false), "TB"),
        (steps("TB", None), "TB"),
        (release("LR", Some("TB"), false), "枠が TB"),
    ] {
        let run = run(&source);
        let padding = run.doc.options().padding_x;
        for node in &run.doc.input.nodes {
            let rect = run.layout.result.rects[&node.id];
            assert!(
                (rect.width - (node.width + padding * 2.0)).abs() <= 1e-9,
                "{direction}: ノード {} の幅は測った幅 + paddingX × 2",
                node.label
            );
        }
    }
}

// ---- 設計のレビューの入力 (15.4 の「指摘を当てて足した確かめ」) ----

#[test]
fn layout_ranges_15_4_nested_room_down_a01_inside_outer_frame() {
    let run = run(NESTED_ROOM_DOWN_A01);
    let project = run.outline("project");
    let design = run.outline("design");
    assert!(
        contains(&project, &with_label(&design)),
        "設計チームの枠 (room 込み) がプロジェクトの枠の中 (I3)"
    );
    let point = run.point(run.aggregate_to("実装"));
    assert!(
        contains_point(&project, point),
        "集約点もプロジェクトの枠の中"
    );
    assert!(contains_point(&design, point), "集約点は設計チームの枠の中");
    let room = run.room("design").expect("設計チームの枠に room");
    assert!(
        room.bottom > 0.0 && same(room.right, JOIN_TURN_ROOM),
        "A-01 の room は、集約点を置く下と、線を寄せる右"
    );
}

#[test]
fn layout_ranges_15_4_nested_room_right_b03_inside_outer_frame() {
    let run = run(NESTED_ROOM_RIGHT_B03);
    let project = run.outline("proj");
    let design = run.outline("design");
    assert!(
        contains(&project, &with_label(&design)),
        "設計チームの枠 (room 込み) がプロジェクトの枠の中 (I3)"
    );
    let point = run.point(run.aggregate_to("実装"));
    assert!(
        contains_point(&project, point),
        "集約点もプロジェクトの枠の中"
    );
    let room = run.room("design").expect("設計チームの枠に room");
    assert!(
        room.right > 0.0 && same(room.bottom, JOIN_TURN_ROOM),
        "B-03 の room は、集約点を置く右と、線を寄せる下"
    );
}

#[test]
fn layout_ranges_15_4_three_level_frames_a02_point_outside_inner_frames() {
    let run = run(THREE_LEVEL_FRAMES_A02);
    let index = run.aggregate_to("実装");
    assert_eq!(
        run.structure().aggregates[index].frame,
        Some(run.frame("outer")),
        "集約の frame は 外"
    );
    let point = run.point(index);
    let (outer, middle, inner) = (
        run.outline("outer"),
        run.outline("middle"),
        run.outline("inner"),
    );
    assert!(
        point[1] > bottom(&middle) && point[1] > bottom(&inner),
        "集約点は 中 と 内 の下の辺より下"
    );
    assert!(point[1] < bottom(&outer), "集約点は 外 の下の辺より上");
    assert!(contains_point(&outer, point));
    assert!(
        contains(&outer, &expanded(&middle, nest_step())),
        "外 は 中 を NEST_STEP 以上の余白で含む (I3)"
    );
}

#[test]
fn layout_ranges_15_4_same_members_two_directions_a03_room_follows_point_range() {
    let run = run(SAME_MEMBERS_TWO_DIRECTIONS_A03);
    let screen = run.rect("画面設計");
    let api = run.rect("API設計");
    assert!(
        same(screen.y, api.y) && right_of(&api, &screen),
        "画面設計 と API設計 は左右 (担当 の TB)"
    );
    let room = run.room("phase").expect("工程 の枠に room");
    assert!(
        room.bottom > 0.0 && room.right == 0.0,
        "room は 工程 の枠の下 (point_range が TB)"
    );
    let point = run.point(run.aggregate_to("実装"));
    for rect in [screen, api] {
        assert!(
            point[1] > bottom(&rect),
            "集約点は 画面設計 と API設計 の下より下"
        );
        assert!(
            !strictly_contains_point(&rect, point),
            "集約点は元の項目の矩形に入らない (IA2)"
        );
    }
}

#[test]
fn layout_ranges_15_4_two_roots_box_a05_joint_adds_no_depth_spacing() {
    let run = run(TWO_ROOTS_BOX_A05);
    let screens = run.outline("screens");
    let screen = run.rect("画面設計");
    let api = run.rect("API設計");
    // 画面まわりの枠は親の 設計 を含まないが、書いた LR で並ぶ (関門 9/13 の答え b。deviations.md の P9-21)
    assert!(
        below(&api, &screen),
        "画面まわりの枠の中で API設計 が 画面設計 の下 (LR の兄弟)"
    );
    assert!(same(screen.x, api.x), "仮の根の子はどちらも深さの始まり");
    assert!(
        same(screen.x - screens.x, LR_ENTRY_BAND),
        "枠の左の辺から 画面設計 の左までが入口の帯 (仮の根のあとに spacing_depth が入らない)"
    );
    assert!(
        same(
            center_x(&run.rect("設計")),
            row_middle_x(&[screens, run.rect("DB設計")])
        ),
        "設計 の中心は 画面まわりの箱と DB設計 の並びの真ん中"
    );
}

#[test]
fn layout_ranges_15_4_two_roots_and_same_members_b06_enter_is_middle_of_roots() {
    let run = run(TWO_ROOTS_AND_SAME_MEMBERS_B06);
    let a = run.rect("A");
    let b = run.rect("B");
    assert!(
        same(center_x(&run.rect("前")), row_middle_x(&[a, b])),
        "前 の中心の x が g の箱の中の A と B の並びの真ん中"
    );
}

#[test]
fn layout_ranges_15_4_same_members_b06_outer_enter_is_inner_enter() {
    // 外の箱の中の木の根は内の箱。外の箱の enter は内の箱の enter (C の中心) を写したもの
    let run = run(SAME_MEMBERS_SINGLE_CHILD);
    assert!(
        same(center_x(&run.rect("根")), center_x(&run.rect("C"))),
        "根 の中心の x が C の中心の x にそろう"
    );
    assert!(contains(
        &run.outline("outer"),
        &with_label(&run.outline("inner"))
    ));
}

#[test]
fn layout_ranges_15_4_mixed_child_boxes_b07_parent_box_centered() {
    let run = run(MIXED_CHILD_BOXES_B07);
    let design = run.outline("design");
    let build = run.outline("build");
    let docs = run.outline("docs");
    assert!(
        same(center_x(&design), row_middle_x(&[build, docs])),
        "設計チームの箱の中心の x が開発チームと文書チームの箱の並びの真ん中 (端のそろえをしない)"
    );
}

#[test]
fn layout_ranges_15_4_cross_depends_b08_drops_one_keeps_parents() {
    let run = run(CROSS_DEPENDS_B08);
    assert_eq!(run.layout.ranges.dropped, 1, "捨てた制約は 1");
    let front = run.outline("front");
    let back = run.outline("back");
    assert!(
        with_label(&back).y >= bottom(&front) - TOL,
        "前工程の箱が後工程の箱の上 (先に書いた a1 → b1 が残る)"
    );
    assert!(below(&run.rect("b1"), &run.rect("a1")));
    let report = run.check("B-08");
    report.assert_clean("B-08 (配置上の親の制約は捨てない)");
}

#[test]
fn layout_ranges_15_4_fallback_target_a08_parent_constraint_before_chain() {
    let run = run(FALLBACK_TARGET_A08);
    assert_eq!(run.layout.ranges.dropped, 1, "告知 → 日程 (chain) を捨てる");
    let design = run.outline("design");
    assert!(
        run.rect("告知").y >= bottom(&design) - TOL,
        "告知 の上が設計チームの枠の下の辺より下"
    );
    let point = run.point(run.aggregate_to("告知"));
    assert!(contains_point(&design, point), "集約点は設計チームの枠の中");
    let room = run.room("design").expect("設計チームの枠に room");
    // 設計チームの枠は 設計 と 調整 (兄弟) だけを囲むが、書いた LR で並ぶ (関門 9/13 の答え b。deviations.md の P9-22)
    assert!(
        room.right > 0.0 && same(room.bottom, JOIN_TURN_ROOM),
        "room は、集約点を置く右と、線を寄せる下"
    );
}

#[test]
fn layout_ranges_15_4_target_only_in_tb_frame_a13_point_outside_frames() {
    let run = run(TARGET_ONLY_IN_TB_FRAME_A13);
    let index = run.aggregate_to("実装");
    assert_eq!(run.structure().aggregates[index].frame, None);
    let point = run.point(index);
    let build = run.outline("build");
    assert!(
        point[0] < build.x,
        "集約点の x は開発チームの枠の左の辺より左 (outer が LR)"
    );
    for entry in &run.layout.result.frames {
        if let Some(outline) = entry.outline {
            assert!(
                !contains_point(&with_label(&outline), point),
                "集約点はどの枠にも入らない"
            );
        }
    }
}

#[test]
fn layout_ranges_15_4_loose_frames_a14_b15_one_pass() {
    let a14 = run(LOOSE_IN_TB_A14);
    assert_eq!(a14.layout.result.passes, 1, "A-14: passes は 1");
    assert!(
        a14.structure().blocks.loose.contains(&a14.frame("back")),
        "A-14: 後半 が loose"
    );
    assert_eq!(a14.layout.counts.loose, 1);
    let b15 = run(LOOSE_IN_TB_B15);
    assert_eq!(b15.layout.result.passes, 1, "B-15: passes は 1");
    assert_eq!(
        b15.structure().blocks.loose.len(),
        1,
        "B-15: どちらか一方が loose"
    );
    assert_eq!(b15.layout.counts.loose, 1);
}

// ---- 不変条件 (11 章) ----

#[test]
fn layout_ranges_15_4_invariants_samples() {
    let mut total = Report::default();
    for (name, source) in samples() {
        let document = doc(&source);
        assert!(
            uses_directions(&document.groups, &document.options()),
            "{name}"
        );
        total.add(check_directed_invariants(name, &document));
    }
    eprintln!(
        "見本: 文書 {}、制約 {}、捨てた制約 {}、頂点の組 {}、入れ子の組 {}、集約 {}",
        total.documents,
        total.constraints,
        total.dropped,
        total.vertex_pairs,
        total.nested_pairs,
        total.aggregates
    );
    assert_eq!(total.documents, 9);
    assert_eq!(total.aggregates, 9, "-c の 3 つの見本で 3 組ずつ");
    assert!(total.constraints > 0 && total.vertex_pairs > 0);
    total.assert_clean("見本の 9 個");
}

#[test]
fn layout_ranges_15_4_invariants_review_inputs() {
    let mut total = Report::default();
    for (name, source) in review_inputs() {
        total.add(check_directed_invariants(name, &doc(source)));
    }
    eprintln!(
        "レビューの入力: 文書 {}、制約 {}、捨てた制約 {}、頂点の組 {}、入れ子の組 {}、集約 {}",
        total.documents,
        total.constraints,
        total.dropped,
        total.vertex_pairs,
        total.nested_pairs,
        total.aggregates
    );
    assert_eq!(total.documents, review_inputs().len());
    assert!(total.nested_pairs > 0 && total.aggregates > 0);
    total.assert_clean("設計のレビューの入力");
}

#[test]
fn layout_ranges_15_4_invariants_random_cases() {
    let mut rng = Rng(0x1504_2026_1221);
    let mut total = Report::default();
    let mut features = Features::default();
    for case in 0..RANDOM_CASES {
        let source = random_document(&mut rng, case);
        let document = doc(&source);
        assert!(
            uses_directions(&document.groups, &document.options()),
            "乱数の文書 {case} は direction を書いた文書\n{source}"
        );
        features.count(&document, &source);
        total.add(check_directed_invariants(
            &format!("乱数 {case}"),
            &document,
        ));
    }
    eprintln!(
        "乱数: 文書 {}、制約 {}、捨てた制約 {}、頂点の組 {}、入れ子の組 {}、集約 {}、{features:?}",
        total.documents,
        total.constraints,
        total.dropped,
        total.vertex_pairs,
        total.nested_pairs,
        total.aggregates
    );
    assert_eq!(total.documents, RANDOM_CASES);
    assert!(features.nested_three > 0, "入れ子 3 段の枠がある");
    assert!(features.same_members > 0, "同じメンバーの枠がある");
    assert!(
        features.two_joins_one_target > 0,
        "同じ行き先への 2 つの join の組がある"
    );
    assert!(features.self_included > 0, "`/**` の集約がある");
    assert!(
        features.tb > 0 && features.lr > 0,
        "全体の向きは TB と LR の両方"
    );
    assert!(features.loose > 0, "loose の枠がある");
    total.assert_clean("乱数の文書");
}

// ---- 乱数の文書 ----

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }

    fn chance(&mut self, percent: usize) -> bool {
        self.below(100) < percent
    }

    fn pick<T: Copy>(&mut self, items: &[T]) -> Option<T> {
        (!items.is_empty()).then(|| items[self.below(items.len())])
    }
}

// 乱数の文書に混ぜた形の数 (どれも 0 でないことを確かめる)
#[derive(Debug, Default)]
struct Features {
    tb: usize,
    lr: usize,
    nested_three: usize,
    same_members: usize,
    two_joins_one_target: usize,
    self_included: usize,
    loose: usize,
}

impl Features {
    fn count(&mut self, document: &Doc, source: &str) {
        let structure = directed_structure(
            &document.input,
            &document.groups,
            &document.groups_of,
            &document.options(),
        )
        .unwrap();
        match structure.ranges.ranges[0].direction {
            Direction::Tb => self.tb += 1,
            Direction::Lr => self.lr += 1,
        }
        let boxed: Vec<&Frame> = structure
            .blocks
            .blocks
            .iter()
            .map(|block| &structure.frames[block.frame])
            .collect();
        if boxed.iter().any(|frame| frame.level >= 2) {
            self.nested_three += 1;
        }
        let frames = &structure.frames;
        if (0..frames.len())
            .any(|i| (i + 1..frames.len()).any(|j| frames[i].members == frames[j].members))
        {
            self.same_members += 1;
        }
        let targets: Vec<u32> = structure.aggregates.iter().map(|a| a.target).collect();
        if (0..targets.len()).any(|i| targets[i + 1..].contains(&targets[i])) {
            self.two_joins_one_target += 1;
        }
        if source.contains("/** -->")
            && structure
                .aggregates
                .iter()
                .any(|a| a.sources.contains(&a.common_parent))
        {
            self.self_included += 1;
        }
        if !structure.blocks.loose.is_empty() {
            self.loose += 1;
        }
    }
}

// 見出しだけの木 (深さ 3 まで)。名前は前順の番号 n1, n2, ... (ルートは R) で、どの名前も文書で 1 つ。
// relations は前順で前のノードから後ろのノードへだけ引き、行き先を始点の子孫にしないので閉路にならない
struct Tree {
    parent: Vec<Option<usize>>,
    depth: Vec<usize>,
    children: Vec<Vec<usize>>,
    // 部分木の最後のノード (前順の番号)
    end: Vec<usize>,
}

impl Tree {
    fn random(rng: &mut Rng) -> Tree {
        let count = 6 + rng.below(13);
        let mut parent: Vec<Option<usize>> = vec![None];
        let mut depth = vec![0];
        for i in 1..count {
            let candidates: Vec<usize> = (0..i).filter(|&k| depth[k] < 3).collect();
            let chosen = if rng.chance(35) {
                0
            } else {
                rng.pick(&candidates).unwrap()
            };
            parent.push(Some(chosen));
            depth.push(depth[chosen] + 1);
        }
        let mut children: Vec<Vec<usize>> = vec![Vec::new(); count];
        for (i, p) in parent.iter().enumerate() {
            if let Some(p) = p {
                children[*p].push(i);
            }
        }
        // 前順に並べ直す
        let mut order = Vec::new();
        let mut stack = vec![0];
        while let Some(node) = stack.pop() {
            order.push(node);
            for &child in children[node].iter().rev() {
                stack.push(child);
            }
        }
        let mut renamed = vec![0; count];
        for (new, &old) in order.iter().enumerate() {
            renamed[old] = new;
        }
        let mut tree = Tree {
            parent: vec![None; count],
            depth: vec![0; count],
            children: vec![Vec::new(); count],
            end: vec![0; count],
        };
        for old in 0..count {
            let new = renamed[old];
            tree.parent[new] = parent[old].map(|p| renamed[p]);
            tree.depth[new] = depth[old];
            tree.children[new] = children[old].iter().map(|&c| renamed[c]).collect();
        }
        for node in (0..count).rev() {
            tree.end[node] = tree.children[node]
                .iter()
                .map(|&child| tree.end[child])
                .max()
                .unwrap_or(node);
        }
        tree
    }

    fn len(&self) -> usize {
        self.parent.len()
    }

    fn name(&self, node: usize) -> String {
        if node == 0 {
            "R".to_string()
        } else {
            format!("n{node}")
        }
    }

    // node より後ろで、node の子孫でないノード
    fn after(&self, node: usize) -> Vec<usize> {
        (self.end[node] + 1..self.len()).collect()
    }

    fn with_children(&self) -> Vec<usize> {
        (1..self.len())
            .filter(|&node| !self.children[node].is_empty())
            .collect()
    }
}

fn random_direction(rng: &mut Rng) -> Option<&'static str> {
    match rng.below(3) {
        0 => None,
        1 => Some("LR"),
        _ => Some("TB"),
    }
}

// 乱数の文書 1 件。全体の direction か boundary: true のグループの direction のどちらかは必ず書く
fn random_document(rng: &mut Rng, case: usize) -> String {
    let tree = Tree::random(rng);
    let nodes: Vec<usize> = (1..tree.len()).collect();

    // グループ: 0〜3 番。boundary は 9 割、向きは書かない / LR / TB
    let mut group_count = 1 + rng.below(4);
    let mut tags: Vec<Vec<usize>> = vec![Vec::new(); tree.len()];
    let mut members: Vec<Vec<String>> = Vec::new();
    let mut assigned: Vec<Option<usize>> = Vec::new();
    // 入れ子 3 段: 深さ 3 のノードと、その親と祖父に 0〜2 番のグループ
    let deep: Vec<usize> = nodes
        .iter()
        .copied()
        .filter(|&n| tree.depth[n] == 3)
        .collect();
    if rng.chance(35)
        && let Some(leaf) = rng.pick(&deep)
    {
        group_count = group_count.max(3);
        let middle = tree.parent[leaf].unwrap();
        let top = tree.parent[middle].unwrap();
        assigned = vec![Some(top), Some(middle), Some(leaf)];
    }
    for group in 0..group_count {
        members.push(Vec::new());
        if let Some(Some(node)) = assigned.get(group) {
            tags[*node].push(group);
            continue;
        }
        let previous = group
            .checked_sub(1)
            .and_then(|p| tags.iter().position(|t| t.contains(&p)));
        match rng.below(10) {
            // 前のグループと同じノード (同じメンバーの枠)
            0 | 1 if previous.is_some() => tags[previous.unwrap()].push(group),
            // 前のグループのノードの子 (入れ子)
            2 | 3 if previous.is_some_and(|p| !tree.children[p].is_empty()) => {
                let child = rng.pick(&tree.children[previous.unwrap()]).unwrap();
                tags[child].push(group);
            }
            // members の一覧 (`/**` か、名前を 2 つ)
            4 | 5 => {
                let first = rng.pick(&nodes).unwrap();
                if rng.chance(50) {
                    members[group].push(format!("{}/**", tree.name(first)));
                } else {
                    let second = rng.pick(&nodes).unwrap();
                    members[group].push(tree.name(first));
                    if second != first {
                        members[group].push(tree.name(second));
                    }
                }
            }
            _ => {
                let node = if rng.chance(5) {
                    0
                } else {
                    rng.pick(&nodes).unwrap()
                };
                tags[node].push(group);
            }
        }
    }
    // 一部共有の 2 つの枠 (隣り合う最上位の見出しの組を 1 つずらして。片方が loose になる)
    let top: Vec<usize> = nodes
        .iter()
        .copied()
        .filter(|&n| tree.depth[n] == 1)
        .collect();
    if top.len() >= 3 && rng.chance(20) {
        let start = rng.below(top.len() - 2);
        for pair in [
            [top[start], top[start + 1]],
            [top[start + 1], top[start + 2]],
        ] {
            members.push(pair.iter().map(|&n| tree.name(n)).collect());
            group_count += 1;
        }
    }
    let mut boundary: Vec<bool> = (0..group_count).map(|_| rng.chance(90)).collect();
    let mut directions: Vec<Option<&str>> =
        (0..group_count).map(|_| random_direction(rng)).collect();
    let global = if rng.chance(75) {
        Some(if rng.chance(50) { "LR" } else { "TB" })
    } else {
        None
    };
    if global.is_none() && !(0..group_count).any(|g| boundary[g] && directions[g].is_some()) {
        boundary[0] = true;
        directions[0] = Some(if rng.chance(50) { "LR" } else { "TB" });
    }

    // relations
    let mut chain = Vec::new();
    let mut join = Vec::new();
    let mut depends = Vec::new();
    let mut fork = Vec::new();
    if top.len() >= 2 && rng.chance(50) {
        let mut picked: Vec<usize> = top.iter().copied().filter(|_| rng.chance(60)).collect();
        if picked.len() < 2 {
            picked = top[..2].to_vec();
        }
        picked.truncate(4);
        let names: Vec<String> = picked.iter().map(|&n| tree.name(n)).collect();
        chain.push(names.join(" --> "));
    }
    let parents = tree.with_children();
    let selector = |rng: &mut Rng, node: usize| {
        if rng.chance(40) {
            format!("{}/**", tree.name(node))
        } else {
            format!("{}/*", tree.name(node))
        }
    };
    for _ in 0..rng.below(3) {
        if let Some(source) = rng.pick(&parents)
            && let Some(target) = rng.pick(&tree.after(source))
        {
            join.push(format!(
                "{} --> {}",
                selector(rng, source),
                tree.name(target)
            ));
        }
    }
    // 同じ行き先へ 2 つの join の行 (部分木の交わらない 2 つの親から)
    if rng.chance(35) {
        let mut pairs: Vec<(usize, usize)> = Vec::new();
        for &a in &parents {
            for &b in &parents {
                if b > tree.end[a] {
                    pairs.push((a, b));
                }
            }
        }
        if let Some((a, b)) = rng.pick(&pairs)
            && let Some(target) = rng.pick(&tree.after(b))
        {
            join.push(format!("{} --> {}", selector(rng, a), tree.name(target)));
            join.push(format!("{} --> {}", selector(rng, b), tree.name(target)));
        }
    }
    if rng.chance(30) {
        let a = rng.pick(&nodes).unwrap();
        let b = rng.pick(&nodes).unwrap();
        let last = tree.end[a].max(tree.end[b]);
        if a != b
            && let Some(target) = rng.pick(&(last + 1..tree.len()).collect::<Vec<_>>())
        {
            join.push(format!(
                "{} & {} --> {}",
                tree.name(a.min(b)),
                tree.name(a.max(b)),
                tree.name(target)
            ));
        }
    }
    for _ in 0..rng.below(3) {
        let source = rng.pick(&nodes).unwrap();
        if let Some(target) = rng.pick(&tree.after(source)) {
            depends.push(format!("{} --> {}", tree.name(source), tree.name(target)));
        }
    }
    if rng.chance(20) {
        let source = rng.pick(&nodes).unwrap();
        let later = tree.after(source);
        if later.len() >= 2 {
            let first = rng.below(later.len() - 1);
            fork.push(format!(
                "{} --> {} & {}",
                tree.name(source),
                tree.name(later[first]),
                tree.name(later[first + 1 + rng.below(later.len() - first - 1)])
            ));
        }
    }

    let mut source = format!("---\ntitle: 乱数の文書 {case}\nmarkdag:\n");
    if let Some(value) = global {
        source.push_str(&format!("    direction: {value}\n"));
    }
    if !(chain.is_empty() && join.is_empty() && depends.is_empty() && fork.is_empty()) {
        source.push_str("    relations:\n");
        for (key, lines) in [
            ("chain", &chain),
            ("join", &join),
            ("depends", &depends),
            ("fork", &fork),
        ] {
            if lines.is_empty() {
                continue;
            }
            source.push_str(&format!("        {key}:\n"));
            for line in lines {
                source.push_str(&format!("            - {line}\n"));
            }
        }
    }
    source.push_str("    groups:\n");
    for group in 0..group_count {
        source.push_str(&format!("        g{group}:\n            label: G{group}\n"));
        if boundary[group] {
            source.push_str("            boundary: true\n");
        }
        if let Some(value) = directions[group] {
            source.push_str(&format!("            direction: {value}\n"));
        }
        if !members[group].is_empty() {
            source.push_str("            members:\n");
            for member in &members[group] {
                source.push_str(&format!("                - {member}\n"));
            }
        }
    }
    source.push_str("---\n\n");
    for (node, groups) in tags.iter().enumerate() {
        source.push_str(&"#".repeat(tree.depth[node] + 1));
        source.push(' ');
        source.push_str(&tree.name(node));
        for group in groups {
            source.push_str(&format!(" %g{group}"));
        }
        source.push('\n');
    }
    source
}
