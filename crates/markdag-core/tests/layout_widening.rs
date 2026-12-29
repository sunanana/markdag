// 列の間に線が入り切らないときに、先にある物を送って広げる計算の確かめ。
//   - 広げたあとは、線どうしが 10、枠の辺から 14 以上、出口から 10、三角の手前が 13 以上空く
//   - 送るのは、行き先のノード (同じ親で同じ列の兄弟も) か、手前の枠ごと
//   - 入り切る図は 1px も動かない。線が枠を通り抜けるだけのときも、枠の中の列の間を同じだけ広げる
// 期待は決まりから手で計算して書く。ノードの大きさは、幅が 1 字 8 + 16、高さが 20
mod common;

use common::routing::{Drawing, Plan};
use markdag_core::layout::pipeline::LayoutDocumentResult;
use markdag_core::types::Rect;

const TOL: f64 = 0.01;

fn right(rect: &Rect) -> f64 {
    rect.x + rect.width
}

// 名前で引ける、並べ終えた図
struct Sheet {
    plan: Plan,
    laid: LayoutDocumentResult,
    drawing: Drawing,
}

impl Sheet {
    fn of(source: &str) -> Sheet {
        let (plan, laid) = Plan::from_markdown(source).expect("並べられる図");
        let drawing = plan.route();
        Sheet {
            plan,
            laid,
            drawing,
        }
    }

    fn id(&self, label: &str) -> u32 {
        let mut nodes = self.plan.input.nodes.iter();
        nodes.find(|node| node.label == label).expect(label).id
    }

    fn rect(&self, label: &str) -> Rect {
        self.laid.rects[&self.id(label)]
    }

    // 始点から行き先への矢印の、縦の線の場所
    fn turn(&self, from: &str, to: &str) -> f64 {
        let [source, target] = [from, to].map(|label| self.id(label));
        let mut lines = self.drawing.lines.iter();
        let line = lines
            .find(|line| !line.is_tree() && line.source == source && line.target == target)
            .expect("線");
        let places = line.upright_at();
        assert_eq!(places.len(), 1, "{from} → {to}: {:?}", line.points);
        places[0]
    }
}

// 昇順にした場所の、隣どうしの間隔
fn gaps(mut places: Vec<f64>) -> Vec<f64> {
    places.sort_by(f64::total_cmp);
    places.windows(2).map(|pair| pair[1] - pair[0]).collect()
}

fn assert_near(found: &[f64], expected: &[f64]) {
    let is_near = found.len() == expected.len()
        && found
            .iter()
            .zip(expected)
            .all(|(a, b)| (a - b).abs() <= TOL);
    assert!(is_near, "{found:?} は {expected:?} でない");
}

// 枝「始まり」の子から、枝「終わり」の同じ番目の子へ行く count 本の矢印。始まりの子は全部、終わりの子より上にいるので、
// 縦の範囲が全部重なる。head は frontmatter の残り、tail は行き先の行の終わり
fn stairs(count: usize, head: &str, tail: &str) -> String {
    let mut lines = vec!["---".to_string(), "markdag:".to_string()];
    lines.extend(["    relations:", "        depends:"].map(str::to_string));
    lines.extend((1..=count).map(|at| format!("            - 始{at} --> 終{at}")));
    lines.push(format!("{head}---\n\n# 図\n\n## 始まり\n"));
    lines.extend((1..=count).map(|at| format!("- 始{at}")));
    lines.push("\n## 終わり\n".to_string());
    lines.extend((1..=count).map(|at| format!("- 終{at}{tail}")));
    lines.push("- 矢印なし".to_string());
    lines.join("\n")
}

// 縦の線の場所。始1 から順
fn turns(sheet: &Sheet, count: usize) -> Vec<f64> {
    let turn = |at| sheet.turn(&format!("始{at}"), &format!("終{at}"));
    (1..=count).map(turn).collect()
}

#[test]
fn a_gap_that_holds_its_lines_keeps_its_width() {
    // 出口から 10、間が 10 × 2、三角の手前 13 で 43
    let sheet = Sheet::of(&stairs(3, "", ""));
    let stats = &sheet.laid.routing.stats;
    assert_eq!((stats.widened, stats.hit_limit), (0, false));
    assert!((sheet.rect("終1").x - right(&sheet.rect("始1")) - 52.0).abs() <= TOL);
}

#[test]
fn a_gap_too_narrow_for_its_lines_is_widened() {
    // 出口から 10、間が 10 × 5、三角の手前 13 で 73
    let sheet = Sheet::of(&stairs(6, "", ""));
    let stats = &sheet.laid.routing.stats;
    assert_eq!((stats.widened, stats.hit_limit), (1, false));
    let start = right(&sheet.rect("始1"));
    let places: Vec<f64> = turns(&sheet, 6).iter().map(|at| at - start).collect();
    // 交わらない順は、下の始点ほど左
    assert_near(&places, &[60.0, 50.0, 40.0, 30.0, 20.0, 10.0]);
    // 同じ列の兄弟は、いちばん右の線の行き先と一緒に動き、違う列の兄弟は動かない
    for at in 1..=6 {
        let target = sheet.rect(&format!("終{at}"));
        assert!((target.x - start - 73.0).abs() <= TOL, "{at}: {target:?}");
    }
    assert!((sheet.rect("矢印なし").x - sheet.rect("始1").x).abs() <= TOL);
}

#[test]
fn a_frame_ahead_of_the_lines_moves_as_a_whole() {
    let head = "    groups:\n        g: { label: 枠, boundary: true }\n";
    let plain = Sheet::of(&stairs(1, head, " %g"));
    let sheet = Sheet::of(&stairs(6, head, " %g"));
    assert!(!sheet.laid.routing.stats.hit_limit);
    assert!(sheet.laid.routing.stats.widened > 0);
    let outline = |sheet: &Sheet| sheet.laid.frames[0].outline.expect("枠の矩形");
    let start = right(&sheet.rect("始1"));
    let frame = outline(&sheet);
    let places = turns(&sheet, 6);
    assert!(
        gaps(places.clone()).iter().all(|&gap| gap >= 10.0 - TOL),
        "{places:?}"
    );
    assert!(places.iter().all(|&at| at >= start + 10.0 - TOL));
    assert!(
        places.iter().all(|&at| at <= frame.x - 14.0 + TOL),
        "{places:?} {frame:?}"
    );
    // 線だけなら、出口から 10、間が 10 × 5、枠の辺から 14 で 74。枠の手前で分かれるツリーの線のぶんまで広がってよい
    let width = frame.x - start;
    assert!((74.0 - TOL..=84.0 + TOL).contains(&width), "{width}");
    // 枠の中の並びは、送る前と同じ
    let inset = |sheet: &Sheet, label: &str| sheet.rect(label).x - outline(sheet).x;
    for at in 1..=6 {
        let moved = inset(&sheet, &format!("終{at}")) - inset(&plain, "終1");
        assert!(moved.abs() <= TOL, "{at}: {moved}");
    }
}

// ルートが 2 つで、上の 3 つの枠を下りて、いちばん下の枠の 2 つの行き先へ行く 2 本の矢印
fn two_roots(names: [&str; 13]) -> String {
    let [
        make,
        design,
        picture,
        items,
        build,
        list,
        form,
        check,
        touch,
        repair,
        run,
        open,
        publish,
    ] = names;
    format!(
        "---
markdag:
    relations:
        chain:
            - {design} --> {build} --> {check}
        depends:
            - {items} --> {publish}
            - {picture} --> 案内を書いて配る
    groups:
        design: {{ boundary: true }}
        build: {{ boundary: true }}
        qa: {{ boundary: true }}
        ops: {{ boundary: true }}
---

# {make}

## {design} %design
### {picture}
### {items}

## {build} %build
### {list}
### {form}

## {check} %qa
### {touch}
### {repair}

# {run}

## {open} %ops
### {publish}
### 案内を書いて配る
"
    )
}

// 枠「確かめ」の親と子の間を、2 本が通り抜ける
#[test]
fn lines_passing_through_a_frame_widen_the_gap_inside_it() {
    let sheet = Sheet::of(&two_roots([
        "予約サイトを作る",
        "設計",
        "画面の絵を描いて出す",
        "予約の項目を並べる事",
        "実装",
        "一覧の画面",
        "登録の画面",
        "確かめ",
        "触ってみる",
        "直す",
        "予約サイトを動かす",
        "公開",
        "本番に出す",
    ]));
    let stats = &sheet.laid.routing.stats;
    assert!(stats.widened > 0 && !stats.hit_limit);
    // 開発の枠の右の辺から 14、間が 10、分かれ目まで 10、分かれ目から子まで 12 で 46
    let above = right(&sheet.rect("登録の画面"));
    let edge = above + 8.0;
    let turns = [
        ("画面の絵を描いて出す", "案内を書いて配る"),
        ("予約の項目を並べる事", "本番に出す"),
    ];
    let turns = turns.map(|(from, to)| sheet.turn(from, to) - edge);
    assert_near(&gaps(turns.to_vec()), &[10.0]);
    assert!(turns.iter().any(|at| (at - 14.0).abs() <= TOL), "{turns:?}");
    for label in ["触ってみる", "直す"] {
        let child = sheet.rect(label).x - edge;
        assert!((child - 46.0).abs() <= TOL, "{label}: {child}");
    }
    // 枠の頭は動かず、行き先の 2 つは、ふさいでいた行の右の端から 52 の所で左がそろう
    let head = sheet.rect("確かめ").x - right(&sheet.rect("実装"));
    assert!((head - 52.0).abs() <= TOL, "{head}");
    for label in ["本番に出す", "案内を書いて配る"] {
        let target = sheet.rect(label).x - above;
        assert!((target - 52.0).abs() <= TOL, "{label}: {target}");
    }
}

// 線が枠「確かめ」の左の余白を下りる図。枠の頭を送ると枠の辺も動いて、間は広がらないので、送らずに終わる
#[test]
fn lines_beside_the_head_of_a_frame_do_not_push_it_forever() {
    let sheet = Sheet::of(&two_roots([
        "予約サイトを作る",
        "設計",
        "画面の絵",
        "予約の項目",
        "実装",
        "一覧の画面",
        "登録の画面",
        "確かめ",
        "触ってみる",
        "直す",
        "予約サイトを動かす",
        "公開",
        "本番に出す",
    ]));
    assert!(!sheet.laid.routing.stats.hit_limit);
    let head = sheet.rect("確かめ").x - right(&sheet.rect("実装"));
    assert!((head - 52.0).abs() <= TOL, "{head}");
}

#[test]
fn lines_gathering_at_one_target_stand_10_apart() {
    let source = include_str!("../../../testdata/judge/corpus/edge-relations-grammar.md");
    let sheet = Sheet::of(source);
    assert!(!sheet.laid.routing.stats.hit_limit);
    // 出口から 10、間が 10 × 4、向かい合う角の間 20、間が 10 × 6、三角の手前 13 で 143
    let target = sheet.rect("Sink").x;
    let start = right(&sheet.rect("D"));
    assert!((target - start - 143.0).abs() <= TOL, "{start} {target}");
    // 上から来る線が左、下から来る線が右で、どちらも外側の線ほど右
    let above = ["D", "C", "B", "A2", "A1"];
    let below = [
        "$100 budget",
        "(draft)",
        "R&D",
        "Launch",
        "Review",
        "X",
        "Y",
    ];
    let mut expected = 10.0;
    for (at, label) in above.iter().chain(&below).enumerate() {
        if at > 0 {
            expected += if at == above.len() { 20.0 } else { 10.0 };
        }
        let found = sheet.turn(label, "Sink") - start;
        assert!(
            (found - expected).abs() <= TOL,
            "{label}: {found}、期待 {expected}"
        );
    }
}

#[test]
fn a_gap_going_down_is_widened_downward() {
    // 上から下では、線の横の部分が行と行の間に並ぶ
    let sheet = Sheet::of(&stairs(6, "    direction: TB\n", ""));
    assert!(!sheet.laid.routing.stats.hit_limit);
    let [start, target] = ["始1", "終1"].map(|label| sheet.rect(label));
    let bottom = start.y + start.height;
    let level = |at: usize| {
        let [source, target] = [format!("始{at}"), format!("終{at}")].map(|label| sheet.id(&label));
        let mut lines = sheet.drawing.lines.iter();
        let line =
            lines.find(|line| !line.is_tree() && line.source == source && line.target == target);
        let stretches = line.expect("線").stretches().into_iter();
        let levels: Vec<f64> = stretches
            .filter(|run| run.level)
            .map(|run| run.at())
            .collect();
        assert_eq!(levels.len(), 1, "{at}: {levels:?}");
        levels[0]
    };
    let places: Vec<f64> = (1..=6).map(level).collect();
    assert!(
        gaps(places.clone()).iter().all(|&gap| gap >= 10.0 - TOL),
        "{places:?}"
    );
    assert!(places.iter().all(|&at| at >= bottom + 10.0 - TOL));
    // 三角はノードの 4 上で終わり、その手前 13 はまっすぐ
    assert!(
        places.iter().all(|&at| at <= target.y - 17.0 + TOL),
        "{places:?} {target:?}"
    );
    let gap = target.y - bottom;
    assert!((77.0 - TOL..=87.0 + TOL).contains(&gap), "{gap}");
}
