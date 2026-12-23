// 親を含まない枠 (兄弟だけを囲み、外と違う向き) のメンバーへ外の親から入る線を、入口の手前からずらして並べる
// (2026-12-22、ユーザーが絵を見て選んだ形。records/picked-entry-shapes/gui-recheck-answer/ の u4-side と u7-side)。
// 前の形 (design.md 4.7 の 3) では、同じ枠のメンバーへ入る線は入口から角の手前まで同じ道を通るので重なり、
// 後から描いた線が先の線を隠していた。決まり:
//   - 同じ枠のメンバーへ入る線は、入口の手前から少しずらして並べる。親の近く (枠の手前) では重なったままでよい
//   - 入口からの道のりが短いメンバーへの線を内側 (メンバーに近い側)、遠いメンバーへの線を外側に置く。こうすると交差しない
//     上から下 (TB) の枠は横の区間の y、左から右 (LR) の枠は縦の区間の x で内と外が決まる
//   - TB の枠と LR の枠の両方に当てる。メンバーが多くて枠の余白に並びきらないときは、枠の余白を広げる
//   - メンバーが 1 つの枠の線は前の形から変わらない
// 間隔の px は断定しない (見本は 2 本で 2.4。3 本以上の間隔と余白を広げ始める本数は決まっていない)。ここで見るのは
// 「平行な区間どうしの間隔が 0 より大きい (数値の許容 TOL を超える)」「交わらない」「近いメンバーが内側」と、文字・下線・枠の辺との関係。
// 線の形は配置の中継点 (PlacedEdge.points) から作る: 出る点から points[1] までは外の向きの曲線 (描く側の lrPiece / tbPiece と同じ式)、
// そこから先は折れ線 (角の丸めは見ない)。描いた線での確かめは e2e/parentless-entry-fan.spec.ts。
// 入力の Markdown は records/picked-entry-shapes/gui-recheck-answer/ の u4-siblings-frame.md と u7-nested-frame.md の写しと、
// メンバーを 3 つと 5 つにした変形。ノードの大きさは審判の harness と同じ疑似の値 (文字数 x 8 + 16、高さ 20 + 改行 x 14)。
// 関数名は `cargo test -p markdag-core --test parentless_entry_fan` で走り、parentless_entry_fan_ で始める。
use indexmap::IndexMap;
use markdag_core::layout::layout::{LAYOUT_DEFAULTS, LayoutOptions, PlacedEdge};
use markdag_core::layout::pipeline::{LayoutDocumentResult, layout_document};
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::parse::parse_document;
use markdag_core::types::{
    Direction, GroupDef, LayoutInput, LayoutInputEdge, LayoutInputNode, Rect, Severity,
};

const TOL: f64 = 0.5;
// 曲線を点に分ける数
const CURVE_STEPS: usize = 200;

type Point = [f64; 2];

// ---- 入力の組み立て (parentless_direction.rs と同じ) ----

struct Doc {
    input: LayoutInput,
    groups: Vec<GroupDef>,
    groups_of: IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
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
    assert!(errors.is_empty(), "文書に error がある: {errors:?}");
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
            name: "parentless-entry-fan".to_string(),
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
}

struct Run {
    doc: Doc,
    result: LayoutDocumentResult,
}

fn run(source: &str) -> Run {
    let doc = doc(source);
    let result = layout_document(
        &doc.input,
        &doc.groups,
        &doc.groups_of,
        Some(doc.options()),
        None,
    )
    .expect("layout_document で配置できる");
    Run { doc, result }
}

impl Run {
    fn rect(&self, label: &str) -> Rect {
        self.result.rects[&self.doc.id(label)]
    }

    fn label(&self, id: u32) -> &str {
        &self.doc.labels[&id]
    }

    fn depth(&self, id: u32) -> u32 {
        self.result
            .graph
            .nodes
            .iter()
            .find(|node| node.id == id)
            .expect("見えているノード")
            .depth
    }

    // 文字と下線を含む矩形 (下は下線の太さの分まで)
    fn text_and_underline(&self, id: u32) -> Rect {
        let rect = self.result.rects[&id];
        Rect {
            height: rect.height + self.doc.options().line_width.at(self.depth(id)),
            ..rect
        }
    }

    fn underline_y(&self, label: &str) -> f64 {
        let id = self.doc.id(label);
        bottom(&self.rect(label)) + self.doc.options().line_width.at(self.depth(id)) / 2.0
    }

    fn outline(&self, group: &str) -> Rect {
        self.result
            .frames
            .iter()
            .find(|entry| entry.frame.group.id == group)
            .unwrap_or_else(|| panic!("枠 {group} がある"))
            .outline
            .unwrap_or_else(|| panic!("枠 {group} の outline がある"))
    }

    fn frame_members(&self, group: &str) -> Vec<u32> {
        self.result
            .frames
            .iter()
            .find(|entry| entry.frame.group.id == group)
            .unwrap_or_else(|| panic!("枠 {group} がある"))
            .frame
            .members
            .clone()
    }

    fn tree_edge(&self, source: &str, target: &str) -> &PlacedEdge {
        let (s, t) = (self.doc.id(source), self.doc.id(target));
        self.result
            .edges
            .iter()
            .find(|placed| placed.edge.source == s && placed.edge.target == t)
            .unwrap_or_else(|| panic!("線 {source} → {target} がある"))
    }
}

fn right(rect: &Rect) -> f64 {
    rect.x + rect.width
}

fn bottom(rect: &Rect) -> f64 {
    rect.y + rect.height
}

fn near(a: f64, b: f64, what: &str) {
    assert!(
        (a - b).abs() <= TOL,
        "{what}: {a} と {b} の差が {TOL} を超える"
    );
}

fn strictly_inside(rect: &Rect, [x, y]: Point) -> bool {
    x > rect.x + TOL && x < right(rect) - TOL && y > rect.y + TOL && y < bottom(rect) - TOL
}

fn overlaps(a: &Rect, b: &Rect) -> bool {
    a.x < right(b) - TOL && b.x < right(a) - TOL && a.y < bottom(b) - TOL && b.y < bottom(a) - TOL
}

// ---- 線の形 ----

// 枠のメンバーへ入る線 1 本。curve は出る点から points[1] までの外の向きの曲線を点に分けたもの、
// tail は points[1] から入る点までの折れ線の頂点
struct Entry {
    member: String,
    rect: Rect,
    curve: Vec<Point>,
    tail: Vec<Point>,
}

impl Entry {
    fn tail_segments(&self) -> Vec<(Point, Point)> {
        self.tail
            .windows(2)
            .map(|pair| (pair[0], pair[1]))
            .collect()
    }

    fn all_segments(&self) -> Vec<(Point, Point)> {
        let mut points = self.curve.clone();
        points.extend(self.tail.iter().skip(1).copied());
        points.windows(2).map(|pair| (pair[0], pair[1])).collect()
    }

    // 入口からの道のり (折れ線の長さ)
    fn tail_length(&self) -> f64 {
        self.tail_segments()
            .iter()
            .map(|(a, b)| distance(*a, *b))
            .sum()
    }

    // 角へ入る区間 (TB の枠なら横、LR の枠なら縦)。tail の最後から 2 つ目の区間
    fn run(&self) -> (Point, Point) {
        let segments = self.tail_segments();
        assert!(
            segments.len() >= 2,
            "{} への線は入口から角を経て入る (tail {:?})",
            self.member,
            self.tail
        );
        segments[segments.len() - 2]
    }
}

// 描く側の lrPiece / tbPiece と同じ 3 次曲線
fn outer_curve(direction: Direction, from: Point, to: Point) -> Vec<Point> {
    let (c1, c2) = match direction {
        Direction::Lr => {
            let mx = (from[0] + to[0]) / 2.0;
            ([mx, from[1]], [mx, to[1]])
        }
        Direction::Tb => {
            let my = (from[1] + to[1]) / 2.0;
            ([from[0], my], [to[0], my])
        }
    };
    (0..=CURVE_STEPS)
        .map(|step| {
            let t = step as f64 / CURVE_STEPS as f64;
            let u = 1.0 - t;
            let a = u * u * u;
            let b = 3.0 * u * u * t;
            let c = 3.0 * u * t * t;
            let d = t * t * t;
            [
                a * from[0] + b * c1[0] + c * c2[0] + d * to[0],
                a * from[1] + b * c1[1] + c * c2[1] + d * to[1],
            ]
        })
        .collect()
}

fn entry(run: &Run, source: &str, member: &str) -> Entry {
    let placed = run.tree_edge(source, member);
    let points = placed
        .points
        .as_ref()
        .unwrap_or_else(|| panic!("{source} → {member} は中継点を持つ (入口と角)"));
    assert!(
        points.len() >= 4,
        "{source} → {member} の中継点は 出る点、入口、角、入る点 を含む ({points:?})"
    );
    let direction = placed
        .direction
        .unwrap_or_else(|| panic!("{source} → {member} の線の向きがある"));
    Entry {
        member: member.to_string(),
        rect: run.rect(member),
        curve: outer_curve(direction, points[0], points[1]),
        tail: points[1..].to_vec(),
    }
}

fn distance(a: Point, b: Point) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt()
}

fn point_segment_distance(p: Point, (a, b): (Point, Point)) -> f64 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let length = dx * dx + dy * dy;
    if length == 0.0 {
        return distance(p, a);
    }
    let t = (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length).clamp(0.0, 1.0);
    distance(p, [a[0] + t * dx, a[1] + t * dy])
}

fn cross(o: Point, a: Point, b: Point) -> f64 {
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}

// 2 つの区間が共通の点を持つか (端で触れる、重なるも含む)
fn segments_meet((a, b): (Point, Point), (c, d): (Point, Point)) -> bool {
    let (d1, d2) = (cross(c, d, a), cross(c, d, b));
    let (d3, d4) = (cross(a, b, c), cross(a, b, d));
    if ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0))
        && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0))
    {
        return true;
    }
    point_segment_distance(a, (c, d)) <= 1e-9
        || point_segment_distance(b, (c, d)) <= 1e-9
        || point_segment_distance(c, (a, b)) <= 1e-9
        || point_segment_distance(d, (a, b)) <= 1e-9
}

fn segment_distance(s: (Point, Point), t: (Point, Point)) -> f64 {
    if segments_meet(s, t) {
        return 0.0;
    }
    [
        point_segment_distance(s.0, t),
        point_segment_distance(s.1, t),
        point_segment_distance(t.0, s),
        point_segment_distance(t.1, s),
    ]
    .into_iter()
    .fold(f64::INFINITY, f64::min)
}

// 区間を TOL ごとの点に分ける
fn sample((a, b): (Point, Point)) -> Vec<Point> {
    let steps = (distance(a, b) / TOL).ceil().max(1.0) as usize;
    (0..=steps)
        .map(|step| {
            let t = step as f64 / steps as f64;
            [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
        })
        .collect()
}

// ---- 確かめ ----

// 枠の向きと、枠の外の親からメンバーへ入る線
struct Case {
    name: &'static str,
    source: String,
    parent: &'static str,
    group: &'static str,
    // 枠の中の向き
    inner: Direction,
    // 入口に近い順のメンバー
    members: Vec<&'static str>,
}

fn entries(run: &Run, case: &Case) -> Vec<Entry> {
    case.members
        .iter()
        .map(|member| entry(run, case.parent, member))
        .collect()
}

// (a) 同じ枠のメンバーへ入る線は、入口 (points[1]) から入る点までのどの区間でも重ならない。間隔は 0 より大きい
fn check_separated(case: &Case, lines: &[Entry]) {
    for (i, a) in lines.iter().enumerate() {
        for b in &lines[i + 1..] {
            let gap = a
                .tail_segments()
                .iter()
                .flat_map(|s| {
                    b.tail_segments()
                        .into_iter()
                        .map(move |t| segment_distance(*s, t))
                })
                .fold(f64::INFINITY, f64::min);
            assert!(
                gap > TOL,
                "{}: {} → {} と {} → {} は入口から先で離れている (いちばん近い所の間隔 {gap})。tail {:?} と {:?}",
                case.name,
                case.parent,
                a.member,
                case.parent,
                b.member,
                a.tail,
                b.tail
            );
        }
    }
}

// (b) 線どうしが交差しない (触れるのも含む)。出る点で 1 つになっている所 (始めの区間) は見ない
fn check_no_crossing(case: &Case, lines: &[Entry]) {
    for (i, a) in lines.iter().enumerate() {
        for b in &lines[i + 1..] {
            let (sa, sb) = (a.all_segments(), b.all_segments());
            for s in sa.iter().skip(1) {
                for t in sb.iter().skip(1) {
                    assert!(
                        !segments_meet(*s, *t),
                        "{}: {} → {} と {} → {} が交わる ({s:?} と {t:?})",
                        case.name,
                        case.parent,
                        a.member,
                        case.parent,
                        b.member
                    );
                }
            }
        }
    }
}

// (c) 近いメンバーへの線が内側。TB の枠は角へ入る横の区間の y がメンバーの上の辺に近く、LR の枠は縦の区間の x がメンバーの左の辺に近い
fn check_nearer_inside(case: &Case, lines: &[Entry]) {
    let offsets: Vec<f64> = lines
        .iter()
        .map(|line| {
            let (from, to) = line.run();
            match case.inner {
                Direction::Tb => {
                    near(
                        from[1],
                        to[1],
                        &format!("{}: {} への角へ入る区間は横", case.name, line.member),
                    );
                    assert!(
                        from[1] < line.rect.y,
                        "{}: {} への横の区間はメンバーの上 ({} < {})",
                        case.name,
                        line.member,
                        from[1],
                        line.rect.y
                    );
                    line.rect.y - from[1]
                }
                Direction::Lr => {
                    near(
                        from[0],
                        to[0],
                        &format!("{}: {} への角へ入る区間は縦", case.name, line.member),
                    );
                    assert!(
                        from[0] < line.rect.x,
                        "{}: {} への縦の区間はメンバーの左 ({} < {})",
                        case.name,
                        line.member,
                        from[0],
                        line.rect.x
                    );
                    line.rect.x - from[0]
                }
            }
        })
        .collect();
    let lengths: Vec<f64> = lines.iter().map(Entry::tail_length).collect();
    for i in 1..lines.len() {
        assert!(
            lengths[i - 1] < lengths[i],
            "{}: 入口に近い順 ({} の道のり {} < {} の道のり {})",
            case.name,
            lines[i - 1].member,
            lengths[i - 1],
            lines[i].member,
            lengths[i]
        );
        assert!(
            offsets[i - 1] + TOL < offsets[i],
            "{}: 近い {} への線 (メンバーから {}) が遠い {} への線 (メンバーから {}) より内側",
            case.name,
            lines[i - 1].member,
            offsets[i - 1],
            lines[i].member,
            offsets[i]
        );
    }
}

// (d) 線がノードの文字と下線に重ならない (始点のノードは見ない)。入口から先の区間は枠の辺に重ならず、枠の中にある
fn check_clear_of_text_and_frame(run: &Run, case: &Case, lines: &[Entry]) {
    let source = run.doc.id(case.parent);
    let outline = run.outline(case.group);
    for line in lines {
        for segment in line.all_segments() {
            for point in sample(segment) {
                for id in run.result.rects.keys() {
                    if *id == source {
                        continue;
                    }
                    let area = run.text_and_underline(*id);
                    assert!(
                        !strictly_inside(&area, point),
                        "{}: {} → {} の点 {point:?} が {} の文字か下線 {area:?} に重なる",
                        case.name,
                        case.parent,
                        line.member,
                        run.label(*id)
                    );
                }
            }
        }
        for point in &line.tail {
            assert!(
                strictly_inside(&outline, *point),
                "{}: {} → {} の入口から先の点 {point:?} は枠 {} {outline:?} の辺に乗らず中にある",
                case.name,
                case.parent,
                line.member,
                case.group
            );
        }
    }
}

// (e) 枠の中のノードどうしが重ならない。枠はメンバーを囲み、枠の外のノードと重ならない。線は枠の外のノードとほかの枠に入り込まない
fn check_frame_room(run: &Run, case: &Case, lines: &[Entry]) {
    let outline = run.outline(case.group);
    let members = run.frame_members(case.group);
    for (i, a) in members.iter().enumerate() {
        let ra = run.result.rects[a];
        assert!(
            ra.x >= outline.x - TOL
                && ra.y >= outline.y - TOL
                && right(&ra) <= right(&outline) + TOL
                && bottom(&ra) <= bottom(&outline) + TOL,
            "{}: {} は枠 {} の中",
            case.name,
            run.label(*a),
            case.group
        );
        for b in &members[i + 1..] {
            assert!(
                !overlaps(&ra, &run.result.rects[b]),
                "{}: 枠の中の {} と {} が重ならない",
                case.name,
                run.label(*a),
                run.label(*b)
            );
        }
    }
    for (id, rect) in &run.result.rects {
        if members.contains(id) {
            continue;
        }
        assert!(
            !overlaps(&outline, rect),
            "{}: 枠 {} {outline:?} と枠の外の {} {rect:?} が重ならない",
            case.name,
            case.group,
            run.label(*id)
        );
    }
    // ほかの枠: この枠を含む枠と、この枠に含まれる枠は見ない
    for other in &run.result.frames {
        let Some(rect) = other.outline else { continue };
        if other.frame.group.id == case.group {
            continue;
        }
        let contains = |outer: &Rect, inner: &Rect| {
            inner.x >= outer.x - TOL
                && inner.y >= outer.y - TOL
                && right(inner) <= right(outer) + TOL
                && bottom(inner) <= bottom(outer) + TOL
        };
        if contains(&rect, &outline) || contains(&outline, &rect) {
            continue;
        }
        for line in lines {
            for point in &line.tail {
                assert!(
                    !strictly_inside(&rect, *point),
                    "{}: {} → {} の点 {point:?} がほかの枠 {} に入り込まない",
                    case.name,
                    case.parent,
                    line.member,
                    other.frame.group.id
                );
            }
        }
    }
}

// ---- 入力の文書 ----

// records/picked-entry-shapes/gui-recheck-answer/u4-siblings-frame.md の写し
const U4: &str = r##"---
title: 親を含まない枠 (同じ親の下の兄弟だけ)
markdag:
    direction: LR
    groups:
        app:
            label: アプリ担当
            color: "#3B7DD8"
            boundary: true
            direction: TB
---

# 新機能

## 実装
### 一覧画面 %app
### 登録画面 %app
### 検索API
### 登録API
"##;

// records/picked-entry-shapes/gui-recheck-answer/u7-nested-frame.md の写し。画面チーム (LR) は 設計 の子の 画面設計 と 画面遷移 だけを囲む
const U7_NESTED: &str = r##"---
title: 入れ子の枠の中から集約する
markdag:
    direction: TB
    relations:
        join:
            - 設計/* --> 実装
    groups:
        dept:
            label: 設計部
            color: "#3B7DD8"
            boundary: true
        team:
            label: 画面チーム
            color: "#E0A100"
            boundary: true
            direction: LR
            members:
                - 設計/画面設計
                - 設計/画面遷移
---

# 新機能

## 設計 %dept
### 画面設計
### 画面遷移
### API設計

## 実装
"##;

const MEMBERS: [&str; 5] = ["一覧画面", "登録画面", "編集画面", "詳細画面", "設定画面"];

// u4 の変形: 実装 の子のうち先頭の count 個を枠 app で囲む。whole は図全体の向き、app は枠の向き
fn siblings(whole: &str, app: &str, count: usize) -> String {
    let members: String = MEMBERS[..count]
        .iter()
        .map(|name| format!("### {name} %app\n"))
        .collect();
    format!(
        "---
title: 親を含まない枠のメンバー {count}
markdag:
    direction: {whole}
    groups:
        app:
            label: アプリ担当
            color: \"#3B7DD8\"
            boundary: true
            direction: {app}
---

# 新機能

## 実装
{members}### 検索API
### 登録API
"
    )
}

fn u4_case() -> Case {
    Case {
        name: "q/u4-siblings-frame",
        source: U4.to_string(),
        parent: "実装",
        group: "app",
        inner: Direction::Tb,
        members: vec!["一覧画面", "登録画面"],
    }
}

fn u7_case() -> Case {
    Case {
        name: "q/u7-nested-frame",
        source: U7_NESTED.to_string(),
        parent: "設計",
        group: "team",
        inner: Direction::Lr,
        members: vec!["画面設計", "画面遷移"],
    }
}

fn tb_frame_case(count: usize) -> Case {
    Case {
        name: if count == 3 {
            "LR の図の TB の枠 (メンバー 3)"
        } else {
            "LR の図の TB の枠 (メンバー 5)"
        },
        source: siblings("LR", "TB", count),
        parent: "実装",
        group: "app",
        inner: Direction::Tb,
        members: MEMBERS[..count].to_vec(),
    }
}

fn lr_frame_case(count: usize) -> Case {
    Case {
        name: if count == 3 {
            "TB の図の LR の枠 (メンバー 3)"
        } else {
            "TB の図の LR の枠 (メンバー 5)"
        },
        source: siblings("TB", "LR", count),
        parent: "実装",
        group: "app",
        inner: Direction::Lr,
        members: MEMBERS[..count].to_vec(),
    }
}

fn all_cases() -> Vec<Case> {
    vec![
        u4_case(),
        u7_case(),
        tb_frame_case(3),
        tb_frame_case(5),
        lr_frame_case(3),
        lr_frame_case(5),
    ]
}

// 前提: メンバーは枠の向きで並び、入口に近い順 (TB の枠は左から、LR の枠は上から) が case.members の順
fn check_premise(run: &Run, case: &Case) {
    for pair in case.members.windows(2) {
        let (a, b) = (run.rect(pair[0]), run.rect(pair[1]));
        match case.inner {
            Direction::Tb => {
                near(
                    a.y,
                    b.y,
                    &format!("{}: {} と {} の上がそろう", case.name, pair[0], pair[1]),
                );
                assert!(
                    b.x >= right(&a) - TOL,
                    "{}: {} は {} の右",
                    case.name,
                    pair[1],
                    pair[0]
                );
            }
            Direction::Lr => {
                near(
                    a.x,
                    b.x,
                    &format!("{}: {} と {} の左がそろう", case.name, pair[0], pair[1]),
                );
                assert!(
                    b.y >= bottom(&a) - TOL,
                    "{}: {} は {} の下",
                    case.name,
                    pair[1],
                    pair[0]
                );
            }
        }
    }
}

fn check_each(check: impl Fn(&Run, &Case, &[Entry])) {
    for case in all_cases() {
        let r = run(&case.source);
        check_premise(&r, &case);
        let lines = entries(&r, &case);
        check(&r, &case, &lines);
    }
}

// ---- (a) 重ならない ----

#[test]
fn parentless_entry_fan_u4_lines_are_apart_from_the_gate() {
    let case = u4_case();
    let r = run(&case.source);
    check_separated(&case, &entries(&r, &case));
}

#[test]
fn parentless_entry_fan_u7_lines_are_apart_from_the_gate() {
    let case = u7_case();
    let r = run(&case.source);
    check_separated(&case, &entries(&r, &case));
}

#[test]
fn parentless_entry_fan_three_and_five_members_lines_are_apart() {
    for case in [
        tb_frame_case(3),
        tb_frame_case(5),
        lr_frame_case(3),
        lr_frame_case(5),
    ] {
        let r = run(&case.source);
        check_premise(&r, &case);
        check_separated(&case, &entries(&r, &case));
    }
}

// ---- (b) 交差しない ----

#[test]
fn parentless_entry_fan_lines_do_not_cross() {
    check_each(|_, case, lines| check_no_crossing(case, lines));
}

// ---- (c) 近いメンバーが内側 ----

#[test]
fn parentless_entry_fan_u4_nearer_member_line_is_inside() {
    // 見本: 一覧画面 (近い) の横の区間が 登録画面 の横の区間より下 (メンバーに近い)
    let case = u4_case();
    let r = run(&case.source);
    check_nearer_inside(&case, &entries(&r, &case));
}

#[test]
fn parentless_entry_fan_u7_nearer_member_line_is_inside() {
    // 見本: 画面設計 (近い) の縦の区間が 画面遷移 の縦の区間より右 (メンバーに近い)
    let case = u7_case();
    let r = run(&case.source);
    check_nearer_inside(&case, &entries(&r, &case));
}

#[test]
fn parentless_entry_fan_three_and_five_members_nearer_inside() {
    for case in [
        tb_frame_case(3),
        tb_frame_case(5),
        lr_frame_case(3),
        lr_frame_case(5),
    ] {
        let r = run(&case.source);
        check_premise(&r, &case);
        check_nearer_inside(&case, &entries(&r, &case));
    }
}

// ---- (d) 文字、下線、枠の辺 ----

#[test]
fn parentless_entry_fan_lines_clear_of_text_underlines_and_frame_sides() {
    check_each(check_clear_of_text_and_frame);
}

// ---- (e) 枠の中と外 ----

#[test]
fn parentless_entry_fan_frame_keeps_room_for_the_lines() {
    check_each(check_frame_room);
}

#[test]
fn parentless_entry_fan_five_members_all_rules_hold() {
    // メンバー 5 つ: 余白に並びきらなければ枠を広げる。(a)〜(e) がどれも成り立つ
    for case in [tb_frame_case(5), lr_frame_case(5)] {
        let r = run(&case.source);
        check_premise(&r, &case);
        let lines = entries(&r, &case);
        check_separated(&case, &lines);
        check_no_crossing(&case, &lines);
        check_nearer_inside(&case, &lines);
        check_clear_of_text_and_frame(&r, &case, &lines);
        check_frame_room(&r, &case, &lines);
    }
}

#[test]
fn parentless_entry_fan_outside_siblings_stay_out_of_the_frame() {
    // 枠を広げても、枠の外の兄弟 (検索API、登録API) は枠の外で、外の向きのまま並ぶ
    for case in all_cases().into_iter().filter(|case| case.parent == "実装") {
        let r = run(&case.source);
        let outline = r.outline(case.group);
        for label in ["検索API", "登録API"] {
            assert!(
                !overlaps(&outline, &r.rect(label)),
                "{}: {label} は枠の外",
                case.name
            );
        }
        let (search, register) = (r.rect("検索API"), r.rect("登録API"));
        match case.inner {
            // LR の図: 外の兄弟は上下に並ぶ (左がそろう)
            Direction::Tb => {
                near(
                    search.x,
                    register.x,
                    &format!("{}: 検索API と 登録API の左がそろう", case.name),
                );
                assert!(
                    register.y >= bottom(&search) - TOL,
                    "{}: 登録API は 検索API の下",
                    case.name
                );
            }
            // TB の図: 外の兄弟は左右に並ぶ (上がそろう)
            Direction::Lr => {
                near(
                    search.y,
                    register.y,
                    &format!("{}: 検索API と 登録API の上がそろう", case.name),
                );
                assert!(
                    register.x >= right(&search) - TOL,
                    "{}: 登録API は 検索API の右",
                    case.name
                );
            }
        }
    }
}

// ---- (f) メンバーが 1 つの枠は変わらない ----

fn single(whole: &str, app: &str) -> Run {
    run(&siblings(whole, app, 1))
}

#[test]
fn parentless_entry_fan_single_member_tb_frame_line_is_unchanged() {
    // LR の図の、一覧画面 だけを囲む TB の枠: 根が 1 つなので親を含まない枠の線にならず、前の形 (LR の線。中継点なし、
    // 終点は下線の左端) のまま
    let r = single("LR", "TB");
    let placed = r.tree_edge("実装", "一覧画面");
    assert_eq!(placed.points, None, "中継点を持たない");
    assert_eq!(placed.direction, Some(Direction::Lr));
    let rect = r.rect("一覧画面");
    near(placed.target[0], rect.x, "終点は 一覧画面 の左の辺");
    near(
        placed.target[1],
        r.underline_y("一覧画面"),
        "終点は 一覧画面 の下線",
    );
}

#[test]
fn parentless_entry_fan_single_member_lr_frame_line_is_unchanged() {
    // TB の図の、一覧画面 だけを囲む LR の枠: 前の形 (TB の線。中継点なし、終点は上の辺の中央) のまま
    let r = single("TB", "LR");
    let placed = r.tree_edge("実装", "一覧画面");
    assert_eq!(placed.points, None, "中継点を持たない");
    assert_eq!(placed.direction, Some(Direction::Tb));
    let rect = r.rect("一覧画面");
    near(
        placed.target[0],
        rect.x + rect.width / 2.0,
        "終点は 一覧画面 の上の辺の中央",
    );
    near(placed.target[1], rect.y, "終点は 一覧画面 の上の辺");
}

#[test]
fn parentless_entry_fan_entry_ends_and_directions_are_unchanged() {
    // 並べても、線の端と向きは前の決まり (design.md 4.7 の 3) のまま: 始点は外の向きの出る点、終点は TB の枠なら上の辺の中央、
    // LR の枠なら左の辺の下の端。PlacedEdge.direction は外の向き
    for case in all_cases() {
        let r = run(&case.source);
        for member in &case.members {
            let placed = r.tree_edge(case.parent, member);
            let rect = r.rect(member);
            match case.inner {
                Direction::Tb => {
                    near(
                        placed.target[0],
                        rect.x + rect.width / 2.0,
                        &format!("{}: {member} の終点は上の辺の中央", case.name),
                    );
                    near(
                        placed.target[1],
                        rect.y,
                        &format!("{}: {member} の終点は上の辺", case.name),
                    );
                    assert_eq!(
                        placed.direction,
                        Some(Direction::Lr),
                        "{}: {member} への線の向きは外の LR",
                        case.name
                    );
                }
                Direction::Lr => {
                    near(
                        placed.target[0],
                        rect.x,
                        &format!("{}: {member} の終点は左の辺", case.name),
                    );
                    near(
                        placed.target[1],
                        bottom(&rect),
                        &format!("{}: {member} の終点は下の辺の高さ", case.name),
                    );
                    assert_eq!(
                        placed.direction,
                        Some(Direction::Tb),
                        "{}: {member} への線の向きは外の TB",
                        case.name
                    );
                }
            }
            let points = placed.points.as_ref().expect("中継点を持つ");
            assert_eq!(
                points.first().copied(),
                Some(placed.source),
                "{}: {member} の中継点の最初は出る点",
                case.name
            );
            assert_eq!(
                points.last().copied(),
                Some(placed.target),
                "{}: {member} の中継点の最後は入る点",
                case.name
            );
        }
    }
}

// ---- 見えない枠 (boundary を書かず direction だけ書いたグループ) も描く枠と同じ間隔で並べる ----
// 2026-12-23、承認の関門 2/15 の b-2 (ユーザーの言葉「枠なしの場合も、枠ありと同じ間隔を空けてください。
// 枠がありなしで線の間隔を詰めるより、一緒でいい」)。決まり (design.md 4.7 の 3「並べ方」を見えない枠にも):
//   - 帯 B = max(描く枠の level 0 の余白 8, 本数 x 2.4)。間隔は 2.4。k 番目 (0 が入口に近い根) の線のメンバーからの距離は
//     B / 2 − ((n − 1) / 2 − k) x 2.4 (2 本で 2.8 と 5.2、3 本で 1.6、4.0、6.4、5 本で 1.2〜10.8)
//   - 見えない箱は入口の側 (TB の箱は上、LR の箱は左) に帯の幅 B の場所を取る。箱の外のノードに線が入らない
//   - 描く枠の値 (間隔、距離、余白を広げ始める本数、枠の辺の位置) は変えない
// 見本の Markdown は docs/ignore/feature/layout-direction/tools/samples/entry-fan/ の hidden-tb-2.md などと同じ文。
// 見えない枠は結果の frames に入らないので、枠の辺は見ず、箱の外のノードとの位置で場所を取ったことを見る。

// 描く枠の level 0 の余白 (frame_padding(0) の top と side)
const DRAWN_PADDING: f64 = 8.0;
const FAN_GAP: f64 = 2.4;

// 帯の幅 B と、入口に近い順の線のメンバーからの距離
fn fan_band(count: usize) -> f64 {
    DRAWN_PADDING.max(count as f64 * FAN_GAP)
}

fn expected_offsets(count: usize) -> Vec<f64> {
    let band = fan_band(count);
    let middle = (count as f64 - 1.0) / 2.0;
    (0..count)
        .map(|k| band / 2.0 - (middle - k as f64) * FAN_GAP)
        .collect()
}

// 角へ入る区間 (TB の箱は横、LR の箱は縦) のメンバーからの距離。メンバーは枠の向きでそろう (check_premise) ので、
// TB の箱はメンバーの上の辺、LR の箱は左の辺から測る
fn run_offsets(case: &Case, lines: &[Entry]) -> Vec<f64> {
    lines
        .iter()
        .map(|line| {
            let (from, _) = line.run();
            match case.inner {
                Direction::Tb => line.rect.y - from[1],
                Direction::Lr => line.rect.x - from[0],
            }
        })
        .collect()
}

fn check_offsets(case: &Case, lines: &[Entry], expected: &[f64]) {
    let offsets = run_offsets(case, lines);
    assert_eq!(offsets.len(), expected.len(), "{}: 線の本数", case.name);
    for (k, (got, want)) in offsets.iter().zip(expected).enumerate() {
        near(
            *got,
            *want,
            &format!(
                "{}: {} 番目 ({}) の線のメンバーからの距離 (全部で {offsets:?})",
                case.name, k, lines[k].member
            ),
        );
    }
    for pair in offsets.windows(2) {
        near(
            pair[1] - pair[0],
            FAN_GAP,
            &format!("{}: 隣り合う線の間隔 (距離 {offsets:?})", case.name),
        );
    }
}

// 見えない枠の変形: siblings の boundary を書かない形。lead なら箱の外の兄弟 検索API を箱の前 (入口の側) に置く
fn hidden_siblings(whole: &str, app: &str, count: usize, lead: bool) -> String {
    let members: String = MEMBERS[..count]
        .iter()
        .map(|name| format!("### {name} %app\n"))
        .collect();
    let (before, after) = if lead {
        ("### 検索API\n", "### 登録API\n")
    } else {
        ("", "### 検索API\n### 登録API\n")
    };
    format!(
        "---
title: 枠を描かない親を含まないまとまりのメンバー {count}
markdag:
    direction: {whole}
    groups:
        app:
            label: アプリ担当
            color: \"#3B7DD8\"
            direction: {app}
---

# 新機能

## 実装
{before}{members}{after}"
    )
}

fn hidden_case(inner: Direction, count: usize, lead: bool) -> Case {
    let (whole, app) = match inner {
        Direction::Tb => ("LR", "TB"),
        Direction::Lr => ("TB", "LR"),
    };
    let name = match (inner, count, lead) {
        (Direction::Tb, 2, false) => "見えない枠 hidden-tb-2 (LR の図の TB の箱、2 本)",
        (Direction::Tb, 3, false) => "見えない枠 (LR の図の TB の箱、3 本)",
        (Direction::Tb, 5, false) => "見えない枠 hidden-tb-5 (LR の図の TB の箱、5 本)",
        (Direction::Lr, 2, false) => "見えない枠 hidden-lr-2 (TB の図の LR の箱、2 本)",
        (Direction::Lr, 3, false) => "見えない枠 (TB の図の LR の箱、3 本)",
        (Direction::Lr, 5, false) => "見えない枠 hidden-lr-5 (TB の図の LR の箱、5 本)",
        (Direction::Tb, 2, true) => "見えない枠 (LR の図の TB の箱、2 本、上に 検索API)",
        (Direction::Tb, 5, true) => "見えない枠 (LR の図の TB の箱、5 本、上に 検索API)",
        (Direction::Lr, 2, true) => "見えない枠 (TB の図の LR の箱、2 本、左に 検索API)",
        (Direction::Lr, 5, true) => "見えない枠 (TB の図の LR の箱、5 本、左に 検索API)",
        _ => "見えない枠",
    };
    Case {
        name,
        source: hidden_siblings(whole, app, count, lead),
        parent: "実装",
        group: "app",
        inner,
        members: MEMBERS[..count].to_vec(),
    }
}

fn hidden_cases() -> Vec<Case> {
    vec![
        hidden_case(Direction::Tb, 2, false),
        hidden_case(Direction::Tb, 5, false),
        hidden_case(Direction::Lr, 2, false),
        hidden_case(Direction::Lr, 5, false),
    ]
}

fn hidden_lead_cases() -> Vec<Case> {
    vec![
        hidden_case(Direction::Tb, 2, true),
        hidden_case(Direction::Tb, 5, true),
        hidden_case(Direction::Lr, 2, true),
        hidden_case(Direction::Lr, 5, true),
    ]
}

// 前提: 見えない枠は結果の frames に入らない (描かない)。boundary を書かないグループのまま
fn check_hidden_premise(run: &Run, case: &Case) {
    assert!(
        run.result
            .frames
            .iter()
            .all(|entry| entry.frame.group.id != case.group),
        "{}: グループ {} は描く枠にならない",
        case.name,
        case.group
    );
    check_premise(run, case);
}

// 線のどの点も、始点 (兄弟の親) を除くどのノードの文字と下線にも入らない
fn check_clear_of_nodes(run: &Run, case: &Case, lines: &[Entry]) {
    let source = run.doc.id(case.parent);
    for line in lines {
        for segment in line.all_segments() {
            for point in sample(segment) {
                for id in run.result.rects.keys() {
                    if *id == source {
                        continue;
                    }
                    let area = run.text_and_underline(*id);
                    assert!(
                        !strictly_inside(&area, point),
                        "{}: {} → {} の点 {point:?} が {} の文字か下線 {area:?} に重なる",
                        case.name,
                        case.parent,
                        line.member,
                        run.label(*id)
                    );
                }
            }
        }
    }
}

#[test]
fn parentless_entry_fan_hidden_two_lines_sit_at_drawn_offsets() {
    // 見えない枠の 2 本: メンバーから 2.8 と 5.2 (描く枠の u4、u7 と同じ)、間隔 2.4。前は帯 2.5 に詰めて 0.625 と 1.875
    for inner in [Direction::Tb, Direction::Lr] {
        let case = hidden_case(inner, 2, false);
        let r = run(&case.source);
        check_hidden_premise(&r, &case);
        check_offsets(&case, &entries(&r, &case), &[2.8, 5.2]);
    }
}

#[test]
fn parentless_entry_fan_hidden_lines_follow_the_drawn_band() {
    // 見えない枠の 3 本と 5 本: 帯 B = max(8, 本数 x 2.4) の中央を挟んで 2.4 ずつ。3 本は 1.6、4.0、6.4 (B = 8)、
    // 5 本は 1.2、3.6、6.0、8.4、10.8 (B = 12)。いちばん内の線とメンバー、いちばん外の線と帯の外の端はどちらも
    // (B − (本数 − 1) x 2.4) / 2 (5 本で 1.2)
    for inner in [Direction::Tb, Direction::Lr] {
        for count in [3, 5] {
            let case = hidden_case(inner, count, false);
            let r = run(&case.source);
            check_hidden_premise(&r, &case);
            let lines = entries(&r, &case);
            let expected = expected_offsets(count);
            check_offsets(&case, &lines, &expected);
            let offsets = run_offsets(&case, &lines);
            let band = fan_band(count);
            let margin = (band - (count as f64 - 1.0) * FAN_GAP) / 2.0;
            near(
                offsets[0],
                margin,
                &format!("{}: いちばん内の線とメンバーの間", case.name),
            );
            near(
                band - offsets[count - 1],
                margin,
                &format!("{}: いちばん外の線と帯の外の端の間", case.name),
            );
        }
    }
}

#[test]
fn parentless_entry_fan_hidden_box_takes_room_on_the_entry_side() {
    // 入口の側に箱の外の兄弟 (検索API) を置いた変形: 見えない箱は入口の側に帯の幅 B の場所を取るので、
    // メンバーと 検索API の間は B 以上空き、線はどれも 検索API (と兄弟の親を除くほかのノード) の文字と下線に入らない
    for case in hidden_lead_cases() {
        let r = run(&case.source);
        check_hidden_premise(&r, &case);
        let lines = entries(&r, &case);
        let band = fan_band(case.members.len());
        let members: Vec<Rect> = case.members.iter().map(|m| r.rect(m)).collect();
        let outside = r.text_and_underline(r.doc.id("検索API"));
        let room = match case.inner {
            // LR の図: 検索API は箱の上。メンバーの上の辺と 検索API の下線の下の間
            Direction::Tb => {
                let top = members.iter().map(|m| m.y).fold(f64::INFINITY, f64::min);
                top - bottom(&outside)
            }
            // TB の図: 検索API は箱の左。メンバーの左の辺と 検索API の右の辺の間
            Direction::Lr => {
                let left = members.iter().map(|m| m.x).fold(f64::INFINITY, f64::min);
                left - right(&outside)
            }
        };
        assert!(
            room >= band - TOL,
            "{}: メンバーと入口の側の 検索API の間 {room} が帯の幅 {band} 以上",
            case.name
        );
        check_clear_of_nodes(&r, &case, &lines);
        check_offsets(&case, &lines, &expected_offsets(case.members.len()));
    }
}

#[test]
fn parentless_entry_fan_hidden_lines_are_apart_uncrossed_and_nearer_inside() {
    // 見えない枠でも、線どうしは入口から先で離れ、交わらず、入口に近い根が内側
    for case in hidden_cases().into_iter().chain(hidden_lead_cases()) {
        let r = run(&case.source);
        check_hidden_premise(&r, &case);
        let lines = entries(&r, &case);
        check_separated(&case, &lines);
        check_no_crossing(&case, &lines);
        check_nearer_inside(&case, &lines);
    }
}

#[test]
fn parentless_entry_fan_hidden_lines_clear_of_other_nodes() {
    // 見えない枠の線は、兄弟の親を除くどのノード (メンバー、箱の外の兄弟) の文字と下線にも入らない
    for case in hidden_cases() {
        let r = run(&case.source);
        check_hidden_premise(&r, &case);
        check_clear_of_nodes(&r, &case, &entries(&r, &case));
    }
}

#[test]
fn parentless_entry_fan_drawn_offsets_and_room_are_unchanged() {
    // 守り: 描く枠の値は変えない。2 本 (u4、u7) は 2.8 と 5.2。3 本は 1.6、4.0、6.4 で枠は広げない (入口の側の辺は
    // メンバーから 8)。4 本から広げる (level 0): 4 本は辺がメンバーから 9.6、5 本は 12
    for case in [u4_case(), u7_case()] {
        let r = run(&case.source);
        check_offsets(&case, &entries(&r, &case), &[2.8, 5.2]);
    }
    for count in [3, 4, 5] {
        for case in [
            Case {
                name: "描く枠 (LR の図の TB の枠)",
                source: siblings("LR", "TB", count),
                parent: "実装",
                group: "app",
                inner: Direction::Tb,
                members: MEMBERS[..count].to_vec(),
            },
            Case {
                name: "描く枠 (TB の図の LR の枠)",
                source: siblings("TB", "LR", count),
                parent: "実装",
                group: "app",
                inner: Direction::Lr,
                members: MEMBERS[..count].to_vec(),
            },
        ] {
            let r = run(&case.source);
            check_premise(&r, &case);
            check_offsets(&case, &entries(&r, &case), &expected_offsets(count));
            let outline = r.outline(case.group);
            let members: Vec<Rect> = case.members.iter().map(|m| r.rect(m)).collect();
            let room = match case.inner {
                Direction::Tb => {
                    members.iter().map(|m| m.y).fold(f64::INFINITY, f64::min) - outline.y
                }
                Direction::Lr => {
                    members.iter().map(|m| m.x).fold(f64::INFINITY, f64::min) - outline.x
                }
            };
            near(
                room,
                fan_band(count),
                &format!("{} {count} 本: 入口の側の辺とメンバーの間", case.name),
            );
        }
    }
}
