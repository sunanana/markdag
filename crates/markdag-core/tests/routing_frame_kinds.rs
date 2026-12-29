// 枠の形と線の通り方の組み合わせで見つかった形。どれも、線がノードや枠の辺やほかの線と重ならず、決まった間隔を取る
mod common;

use common::routing::{Drawing, DrawnLine, Plan};

// 幅は、名前の字の数 × 8 + 16
const BEFORE: &str = "before 1";
const CLOSED: &str = "closed 1";
const PARENT: &str = "PP";
const FIRST: &str = "first of them";
const SECOND: &str = "other of them";
const LAST: &str = "third of them";
// 内側の枠の子。枠の右の辺が、外側の枠だけにいる子より先へ出る幅
const WIDE_SECOND: &str = "other one of them!";
const WIDE_LAST: &str = "third one of them!";
const OUTSIDE: &str = "outside1";
const AFTER: &str = "after 12";

struct Shape {
    direction: &'static str,
    relations: &'static str,
    // 枠ごとの決まり
    groups: &'static str,
    // 親と 3 つの子に付ける枠
    marks: [&'static str; 4],
    has_outside: bool,
}

struct Drawn {
    drawing: Drawing,
    plan: Plan,
}

impl Shape {
    fn draw(&self, folded: &[&str]) -> Drawn {
        let [parent, first, second, last] = self.marks;
        let mut rows = vec![format!("- {BEFORE} $p")];
        if folded.contains(&CLOSED) {
            rows.push(format!("- {CLOSED} $z"));
            rows.push("    - inside x $zx".to_string());
            rows.push("    - inside y $zy".to_string());
        }
        rows.push(format!("- {PARENT}{parent} $q"));
        let inner = |mark: &str, name, wide| if mark.contains("%g") { wide } else { name };
        let children = [
            (FIRST, first, "a"),
            (inner(second, SECOND, WIDE_SECOND), second, "b"),
            (inner(last, LAST, WIDE_LAST), last, "c"),
        ];
        for (name, mark, id) in children {
            rows.push(format!("    - {name}{mark} ${id}"));
        }
        if self.has_outside {
            rows.push(format!("    - {OUTSIDE} $d"));
        }
        rows.push(format!("- {AFTER} $n"));
        if self.relations.contains("$e") {
            rows.push("    - end of it $e".to_string());
        }
        rows.push("- after 34 $m".to_string());
        let source = format!(
            "---\nmarkdag:\n    direction: {}\n    relations:\n{}    groups:\n{}---\n\n# 図\n\n{}\n",
            self.direction,
            self.relations,
            self.groups,
            rows.join("\n")
        );
        let (plan, result) = Plan::from_folded(&source, folded).expect("並べられる");
        let drawing = Drawing::of(&plan, result.routing.clone());
        Drawn { drawing, plan }
    }
}

impl Drawn {
    fn id(&self, name: &str) -> u32 {
        let mut nodes = self.plan.input.nodes.iter();
        nodes.find(|node| node.label == name).expect(name).id
    }

    fn line(&self, source: &str, target: &str) -> &DrawnLine {
        self.drawing.line(self.id(source), self.id(target))
    }

    // ノード、枠の辺、枠のラベルとの間と、別のまとまりの線どうしの間隔
    fn assert_kept(&self) {
        let drawing = &self.drawing;
        let broken = [
            drawing.slanted(),
            drawing.repeated(),
            drawing.on_nodes(),
            drawing.near_nodes(),
            drawing.on_folds(),
            drawing.near_frames(),
            drawing.on_labels(),
        ]
        .concat();
        assert!(broken.is_empty(), "{broken:?}");
        let beside = self.drawing.beside(8.0, 60.0);
        assert!(beside.is_empty(), "{beside:?}");
        assert!(self.drawing.lines.iter().all(|line| !line.forced));
    }
}

const ONE_FRAME: &str = "        f:\n            boundary: true\n";
const NESTED: &str =
    "        f:\n            boundary: true\n        g:\n            boundary: true\n";

#[test]
fn a_join_into_a_frame_keeps_its_upright_line_off_the_child_outside() {
    // 枠の外の子は枠の中の子より 1 段手前から始まるので、集める線を立てるすき間がない。右の列を送って空ける
    let shape = Shape {
        direction: "LR",
        relations: "        join:\n            - $p & $n --> $a\n",
        groups: ONE_FRAME,
        marks: ["", " %f", " %f", " %f"],
        has_outside: true,
    };
    shape.draw(&[]).assert_kept();
}

#[test]
fn a_line_into_the_last_sibling_does_not_run_over_its_underline() {
    let shape = Shape {
        direction: "TB",
        relations: "        chain:\n            - $p --> $c\n",
        groups: "        f:\n            boundary: true\n            direction: LR\n",
        marks: [" %f", "", "", ""],
        has_outside: false,
    };
    let drawn = shape.draw(&[]);
    drawn.assert_kept();
    // 兄弟の右の外を下りて、右の端から入る
    let rect = drawn.plan.rects[&drawn.id(LAST)];
    let line = drawn.line(BEFORE, LAST);
    let bottom = rect.y + rect.height;
    let is_above = |point: &[f64; 2]| point[1] < bottom;
    assert!(line.points.iter().all(is_above), "{:?}", line.points);
    let end = line.points.last().expect("行き先");
    assert!(end[0] >= rect.x + rect.width, "{:?}", line.points);
}

#[test]
fn a_line_moved_between_columns_does_not_stretch_along_a_nested_frame() {
    let shape = Shape {
        direction: "LR",
        relations: "        fork:\n            - $a --> $n & $m\n",
        groups: NESTED,
        marks: ["", " %f", " %f %g", " %f %g"],
        has_outside: true,
    };
    shape.draw(&[]).assert_kept();
}

#[test]
fn a_line_going_back_leaves_a_frame_without_running_on_its_edge() {
    let shape = Shape {
        direction: "TB",
        relations: "        chain:\n            - $zx --> $b\n        depends:\n            - $c --> $zy\n",
        groups: ONE_FRAME,
        marks: ["", " %f", " %f", " %f"],
        has_outside: true,
    };
    let drawn = shape.draw(&[CLOSED]);
    let line = drawn.line(LAST, CLOSED);
    assert!(line.back);
    drawn.assert_kept();
}

#[test]
fn a_frame_moves_when_its_edge_holds_the_fork_too_close_to_another_line() {
    // 分かれ目の線の上を、2 本が右の先まで渡る。枠の外の子だけを送っても、分かれ目の線は枠の上の辺で止まる
    let shape = Shape {
        direction: "TB",
        relations: "        depends:\n            - $p --> $e\n            - $zx --> $e\n",
        groups: NESTED,
        marks: ["", " %f", " %f %g", " %f %g"],
        has_outside: true,
    };
    let drawn = shape.draw(&[CLOSED]);
    drawn.assert_kept();
    assert!(drawn.drawing.routing.stats.widened > 0);
}

#[test]
fn a_group_without_an_outline_moves_when_lines_do_not_fit_before_it() {
    let shape = Shape {
        direction: "TB",
        relations: "        chain:\n            - $p --> $a\n",
        groups: "        f:\n            direction: LR\n",
        marks: ["", " %f", " %f", " %f"],
        has_outside: false,
    };
    shape.draw(&[]).assert_kept();
}

#[test]
fn a_line_between_a_frame_and_a_node_too_close_together_takes_the_middle() {
    // 枠の中の 2 つと外の 1 つを合流に集める。枠の下の辺と、すぐ下の兄弟の題の間は、決まった幅の 2 倍より狭い
    let source = "---\nmarkdag:\n    relations:\n        join:\n            - $a & $b & $c --> $e\n    groups:\n        f:\n            boundary: true\n            direction: TB\n---\n\n# 図\n\n- PP %f\n    - first %f $a\n    - other %f $b\n- outside\n    - row 1 is long\n    - row 2\n    - row 3\n    - row 4\n    - last row $c\n- target $e\n";
    let (plan, result) = Plan::from_folded(source, &[]).expect("並べられる");
    let drawing = Drawing::of(&plan, result.routing.clone());
    let drawn = Drawn { drawing, plan };
    let frame = &drawn.drawing.frames[0].rect;
    let bottom = frame.y + frame.height;
    let title = drawn.plan.rects[&drawn.id("row 1 is long")].y;
    let line = drawn.line("first", "target");
    let mut stretches = line.stretches().into_iter();
    let below = stretches
        .find(|run| run.level && run.length() > 40.0 && run.at() > bottom)
        .expect("枠の下を通る横の線がある");
    let rooms = [below.at() - bottom, title - below.at()];
    assert!(rooms.iter().all(|&room| room >= 5.0), "{rooms:?}");
}
