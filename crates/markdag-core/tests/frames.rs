// グループの枠 (layout/frames.rs) を、乱数で作った 300 件の入力で確かめる。入力 (tests/fixtures/frames/random.json) ごとに次を見る。
//   枠のメンバーと段が、記録してある答えと同じ
//   枠の矩形が、メンバーの外側に決まった余白を足したもの
//   枠に入り込んだノードの数と、兄弟の間に足す幅が、枠を 1 つずつ見て求めた答えと同じ
//   配置が兄弟の間に取る間隔が、間隔の設定と線の太さに、足す幅を加えたもの
// 矩形は、枠に入り込むノードがなくなるまで並べ直した配置の各回のものと、乱数で置いたものの両方を使う
use std::fs;
use std::path::Path;

use indexmap::IndexMap;
use markdag_core::layout::frames::{
    Frame, compute_frames, count_intruders, frame_outline, frame_spacing,
};
use markdag_core::layout::layout::{ExtraSpacing, LAYOUT_DEFAULTS, LayoutOptions, layout_graph};
use markdag_core::layout::project::VisibleGraph;
use markdag_core::types::{GroupDef, Rect};
use serde_json::{Value, json};

const MAX_LAYOUT_PASSES: usize = 4;
// 枠の余白。下は、下線の下を通る線のぶん広い
const PADDING: f64 = 8.0;
const PADDING_BELOW: f64 = 14.0;
// 枠の上の辺の上に置くラベルの行
const LABEL_ROW: f64 = 14.0;
// 入れ子の 1 段ごとに、四辺へ広げる幅
const NEST: f64 = 22.0;

type Rects = IndexMap<u32, Rect>;

fn is_near(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

fn right(rect: &Rect) -> f64 {
    rect.x + rect.width
}

fn bottom(rect: &Rect) -> f64 {
    rect.y + rect.height
}

fn pairs_of<T: serde::de::DeserializeOwned>(value: &Value) -> IndexMap<u32, T> {
    let pairs: Vec<(u32, T)> = serde_json::from_value(value.clone()).expect("組の一覧が読める");
    pairs.into_iter().collect()
}

// メンバーの外側に余白を足した矩形。矩形のあるメンバーがいなければ None
fn outline_of(frame: &Frame, rects: &Rects) -> Option<Rect> {
    let inside: Vec<&Rect> = (frame.members.iter())
        .filter_map(|id| rects.get(id))
        .collect();
    let least = |of: fn(&Rect) -> f64| inside.iter().map(|rect| of(rect)).reduce(f64::min);
    let most = |of: fn(&Rect) -> f64| inside.iter().map(|rect| of(rect)).reduce(f64::max);
    let nest = f64::from(frame.level) * NEST;
    let [x, y] = [least(|rect| rect.x)?, least(|rect| rect.y)?].map(|at| at - PADDING - nest);
    Some(Rect {
        x,
        y,
        width: most(right)? + PADDING + nest - x,
        height: most(bottom)? + PADDING_BELOW + nest - y,
    })
}

// 枠の矩形に重なっている、メンバーでないノードの数
fn intruders_in(frames: &[Frame], rects: &Rects) -> usize {
    let is_inside = |frame: &Frame, id: u32, rect: &Rect| {
        let Some(outline) = outline_of(frame, rects) else {
            return false;
        };
        let is_met = rect.x < right(&outline)
            && right(rect) > outline.x
            && rect.y < bottom(&outline)
            && bottom(rect) > outline.y;
        is_met && rect.width > 0.0 && rect.height > 0.0 && !frame.members.contains(&id)
    };
    let nodes = rects
        .iter()
        .flat_map(|(&id, rect)| frames.iter().map(move |frame| (frame, id, rect)));
    nodes
        .filter(|&(frame, id, rect)| is_inside(frame, id, rect))
        .count()
}

// 兄弟の間に足す幅。片方だけを囲む枠が、もう片方の側へ張り出す長さの、いちばん長いものどうしの和
fn gap_between(frames: &[Frame], rects: Option<&Rects>, upper: u32, lower: u32) -> f64 {
    let around = |inside: u32, outside: u32| {
        let is_around = move |frame: &&Frame| {
            frame.members.contains(&inside) && !frame.members.contains(&outside)
        };
        frames.iter().filter(is_around)
    };
    // 矩形が分かっていれば [枠、中のノード、外のノード]
    let known = |frame: &Frame, inside: u32, outside: u32| {
        let rects = rects?;
        let outline = outline_of(frame, rects)?;
        Some([outline, *rects.get(&inside)?, *rects.get(&outside)?])
    };
    // 外のノードが枠の横の範囲にいなければ、縦にどこへ置いても入らない
    let is_apart =
        |outline: &Rect, other: &Rect| other.x >= right(outline) || right(other) <= outline.x;
    let below = around(upper, lower).map(|frame| match known(frame, upper, lower) {
        Some([outline, _, other]) if is_apart(&outline, &other) => 0.0,
        Some([outline, own, _]) => bottom(&outline) - bottom(&own),
        None => PADDING_BELOW + f64::from(frame.level) * NEST,
    });
    let above = around(lower, upper).map(|frame| match known(frame, lower, upper) {
        Some([outline, _, other]) if is_apart(&outline, &other) => 0.0,
        Some([outline, own, _]) => own.y - outline.y + LABEL_ROW,
        None => PADDING + LABEL_ROW + f64::from(frame.level) * NEST,
    });
    below.fold(0.0, f64::max) + above.fold(0.0, f64::max)
}

fn assert_outlines(name: &str, frames: &[Frame], rects: &Rects) {
    for frame in frames {
        let [actual, expected] = [frame_outline(frame, rects), outline_of(frame, rects)];
        let is_same = match (&actual, &expected) {
            (Some(a), Some(b)) => {
                is_near(a.x, b.x)
                    && is_near(a.y, b.y)
                    && is_near(a.width, b.width)
                    && is_near(a.height, b.height)
            }
            (None, None) => true,
            _ => false,
        };
        assert!(is_same, "{name}: 枠の矩形 {actual:?} (期待 {expected:?})");
    }
    let count = count_intruders(frames, rects);
    assert_eq!(count, intruders_in(frames, rects), "{name}: 入り込んだ数");
}

#[derive(Default)]
struct Counts {
    with_frames: usize,
    laid_again: usize,
    gaps: usize,
}

fn check_case(case: &Value, counts: &mut Counts) {
    let name = case["name"].as_str().expect("名前がある");
    let graph: VisibleGraph = serde_json::from_value(case["graph"].clone()).expect("図が読める");
    let groups: Vec<GroupDef> =
        serde_json::from_value(case["groups"].clone()).expect("グループが読める");
    let groups_of: IndexMap<u32, Vec<String>> = pairs_of(&case["groupsOf"]);
    let sibling_order: IndexMap<u32, Vec<u32>> = pairs_of(&case["siblingOrder"]);

    // 同じ id のグループが 2 つあるので、groups の添字で比べる (label は添字から作ってある)
    let frames = compute_frames(&graph, &groups, &groups_of, &sibling_order);
    let rows: Vec<Value> = (frames.iter())
        .map(|frame| {
            let index = frame.group.label.trim_start_matches('g').parse::<usize>();
            let index = index.expect("label は g と添字");
            assert_eq!(groups[index], frame.group, "{name}: グループの中身");
            json!([index, frame.members, frame.level])
        })
        .collect();
    assert_eq!(json!(rows), case["frames"], "{name}: 枠のメンバーと段");
    counts.with_frames += usize::from(!frames.is_empty());

    let mut previous: Option<Rects> = None;
    for pass in 1..=MAX_LAYOUT_PASSES {
        let options = LayoutOptions {
            extra_spacing: Some(ExtraSpacing {
                frames: frames.clone(),
                rects: previous.clone(),
            }),
            ..LAYOUT_DEFAULTS
        };
        let result = layout_graph(&graph, Some(options)).expect("配置できる");
        let rects: Rects = (result.nodes.iter())
            .map(|(id, placed)| (*id, placed.rect))
            .collect();
        assert_outlines(name, &frames, &rects);
        for call in &result.flextree_params.spacing {
            let node = graph.nodes.iter().find(|node| node.id == call.upper);
            let depth = node.expect("間隔を聞くノードがある").depth;
            let [one, other] = [call.upper, call.lower].map(|id| graph.layout_parent.get(&id));
            let rows = if one == other { 1.0 } else { 2.0 };
            let expected = LAYOUT_DEFAULTS.spacing_vertical * rows
                + LAYOUT_DEFAULTS.line_width.at(depth)
                + gap_between(&frames, previous.as_ref(), call.upper, call.lower);
            let actual = call.value;
            assert!(
                is_near(actual, expected),
                "{name}: {pass} 回目の {} と {} の間 {actual} (期待 {expected})",
                call.upper,
                call.lower
            );
            counts.gaps += 1;
        }
        counts.laid_again += usize::from(pass == 2);
        if count_intruders(&frames, &rects) == 0 {
            break;
        }
        previous = Some(rects);
    }

    let placed: Vec<(u32, f64, f64, f64, f64)> =
        serde_json::from_value(case["random"]["rects"].clone()).expect("矩形が読める");
    let rects: Rects = (placed.into_iter())
        .map(|(id, x, y, width, height)| {
            let rect = Rect {
                x,
                y,
                width,
                height,
            };
            (id, rect)
        })
        .collect();
    assert_outlines(name, &frames, &rects);
    let pairs: Vec<(u32, u32)> =
        serde_json::from_value(case["random"]["pairs"].clone()).expect("組が読める");
    for (upper, lower) in pairs {
        for rects in [Some(&rects), None] {
            let actual = frame_spacing(&frames, rects).between(upper, lower);
            let expected = gap_between(&frames, rects, upper, lower);
            assert!(
                is_near(actual, expected),
                "{name}: {upper} と {lower} の間に足す幅 {actual} (期待 {expected})"
            );
            counts.gaps += 1;
        }
    }
}

#[test]
fn frames_of_random_diagrams_follow_the_rules() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/frames/random.json");
    let text = fs::read_to_string(path).expect("入力が読める");
    let cases: Vec<Value> = serde_json::from_str(&text).expect("入力の一覧");
    let mut counts = Counts::default();
    for case in &cases {
        check_case(case, &mut counts);
    }
    // 枠ができる入力と、並べ直す入力が十分にあること
    assert_eq!(cases.len(), 300);
    assert!(counts.with_frames >= 100, "{}", counts.with_frames);
    assert!(counts.laid_again >= 50, "{}", counts.laid_again);
    assert!(counts.gaps >= 10_000, "{}", counts.gaps);
}
