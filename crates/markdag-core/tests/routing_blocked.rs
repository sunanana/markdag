// 進む向きだけでは着けない所の線。逆へも進んで、決まった空きを取ったまま回り込む。よけるのをあきらめない
mod common;

use common::routing::{Drawing, Plan};

fn assert_kept(drawing: &Drawing) {
    let broken = [
        drawing.on_nodes(),
        drawing.near_nodes(),
        drawing.slanted(),
        drawing.repeated(),
        drawing.wrong_ends(),
        drawing.backward(),
    ]
    .concat();
    assert!(broken.is_empty(), "{broken:?}");
    assert!(drawing.lines.iter().all(|line| !line.forced));
}

#[test]
fn tree_line_goes_around_its_parent_when_a_wide_frame_walls_the_way_ahead() {
    // 親と子の間に、線の通らない 5px おきに並んだ行がある。行の左の端は親の右の端より手前で、右の端は子よりずっと先
    let mut plan = Plan::new();
    let parent = plan.alone(2, (0.0, 200.0, 60.0, 20.0));
    let child = plan.child(parent, (200.0, 0.0, 60.0, 20.0));
    for index in 0..20 {
        plan.alone(2, (40.0 + 65.0 * f64::from(index), 100.0, 60.0, 20.0));
    }
    let drawing = plan.route();
    assert_kept(&drawing);
    let line = drawing.line(parent, child);
    assert!(line.back, "{line:?}");
    let leftmost = line.points.iter().map(|point| point[0]);
    let leftmost = leftmost.fold(f64::MAX, f64::min);
    assert!(leftmost <= 35.0, "行の左を回る {:?}", line.points);
}

#[test]
fn arrow_goes_back_with_room_around_nodes_when_the_gap_ahead_is_filled() {
    // 出口と行き先の間の縦の通り道を、1 つのノードがふさいでいる
    let mut plan = Plan::new();
    let source = plan.alone(2, (0.0, 0.0, 60.0, 20.0));
    let target = plan.alone(2, (112.0, 200.0, 60.0, 20.0));
    plan.alone(2, (62.0, 100.0, 46.0, 20.0));
    plan.relate(source, target);
    let drawing = plan.route();
    assert_kept(&drawing);
    let line = drawing.line(source, target);
    assert!(line.back, "{line:?}");
}

#[test]
fn tree_line_returns_to_a_child_placed_before_its_parent() {
    // 合流の行き先になった子は、元の項目の次の列に置かれ、親より手前にくることがある
    let mut plan = Plan::new();
    let parent = plan.alone(2, (300.0, 200.0, 200.0, 20.0));
    let child = plan.child(parent, (180.0, 0.0, 80.0, 20.0));
    // まっすぐな折れ線の通る所をふさぐ
    plan.alone(2, (300.0, 100.0, 200.0, 20.0));
    let drawing = plan.route();
    assert_kept(&drawing);
    let line = drawing.line(parent, child);
    assert!(line.back, "{line:?}");
}
