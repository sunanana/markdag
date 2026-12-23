// 錨つきの木 (layout/anchored.rs) の確かめ (段 3 の確かめること。design.md 3.3 と 15.3)。
// 錨つきの木は FlexTree と同じ手順で兄弟の方向に木を並べ、ノードの中心の代わりに、頂点ごとの入る点 (enter) と出る点 (leave)
// を兄弟の方向の先頭の端からの距離で持つ。重ならない判定は lead と lead + along の輪郭で行う。
// 期待は FlexTree との一致 (全部の錨が中央の木) と関係 (enter と leave のそろえ、子の並びの真ん中、輪郭、深さ) で書く。
// 乱数は種を固定した splitmix64 で、件数はテストの中で数える。
// 関数名は `cargo test -p markdag-core anchored_15_3` で選ばれるよう anchored_15_3_ で始め、15.3 の項目を名前に入れる。
use indexmap::IndexMap;
use markdag_core::layout::anchored::{AnchoredPlaced, AnchoredSize, AnchoredTree};
use markdag_core::layout::flextree::FlexTree;
use markdag_core::types::LayoutError;

const EPS: f64 = 1e-9;
const RANDOM_CASES: usize = 200;

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }

    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
}

// 乱数の木 1 件。id は 0 から詰めない値にし、子の表は入力の順 (親は自分より前の頂点から選ぶので閉路はない)
struct Case {
    root: u32,
    children: IndexMap<u32, Vec<u32>>,
    sizes: IndexMap<u32, AnchoredSize>,
    // 兄弟の 2 頂点の間の間隔。pair_extra が真なら組ごとに 12.5 を足す (配置の層の間隔の関数に似せた形)
    spacing: f64,
    pair_extra: bool,
}

impl Case {
    fn spacing_of(&self, a: u32, b: u32) -> f64 {
        let extra = self.pair_extra && (u64::from(a) * 7 + u64::from(b) * 13) % 5 == 0;
        self.spacing + if extra { 12.5 } else { 0.0 }
    }

    fn run(&self) -> Result<Vec<AnchoredPlaced>, LayoutError> {
        AnchoredTree::layout(self.root, &self.children, &self.sizes, &mut |a, b| {
            self.spacing_of(a, b)
        })
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Anchors {
    // 全部の頂点で enter = leave = along / 2
    Centered,
    // enter と leave を 0 から along の間の乱数にする。子が 2 つ以上の頂点の leave だけは along / 2
    // (子が 2 つ以上の親の leave は design.md 4.3 と 4.4 で中心に戻すので、関係の確かめはその形で行う)
    Random,
}

fn random_case(rng: &mut Rng, anchors: Anchors, pair_extra: bool) -> Case {
    let n = 1 + rng.below(30) as usize;
    let ids: Vec<u32> = (0..n as u32).map(|k| k * 7 + 3).collect();
    let mut children: IndexMap<u32, Vec<u32>> = IndexMap::new();
    for k in 1..n {
        let parent = ids[rng.below(k as u64) as usize];
        children.entry(parent).or_default().push(ids[k]);
    }
    let mut sizes = IndexMap::new();
    for &id in &ids {
        let along = if rng.below(10) == 0 {
            0.0
        } else {
            (rng.unit() * 240.0).round() / 4.0 + rng.unit()
        };
        let depth = if rng.below(10) == 0 {
            0.0
        } else {
            rng.unit() * 50.0
        };
        let kid_count = children.get(&id).map_or(0, Vec::len);
        let (enter, leave) = match anchors {
            Anchors::Centered => (along / 2.0, along / 2.0),
            Anchors::Random => {
                let enter = random_anchor(rng, along);
                let leave = if kid_count >= 2 {
                    along / 2.0
                } else {
                    random_anchor(rng, along)
                };
                (enter, leave)
            }
        };
        sizes.insert(
            id,
            AnchoredSize {
                along,
                depth,
                enter,
                leave,
            },
        );
    }
    Case {
        root: ids[0],
        children,
        sizes,
        spacing: rng.unit() * 20.0,
        pair_extra,
    }
}

// 端 (0 と along) と中心を混ぜた錨
fn random_anchor(rng: &mut Rng, along: f64) -> f64 {
    match rng.below(5) {
        0 => 0.0,
        1 => along,
        2 => along / 2.0,
        _ => rng.unit() * along,
    }
}

fn random_cases(seed: u64, anchors: Anchors, pair_extra: bool) -> Vec<Case> {
    let mut rng = Rng(seed);
    (0..RANDOM_CASES)
        .map(|_| random_case(&mut rng, anchors, pair_extra))
        .collect()
}

fn by_id(placed: &[AnchoredPlaced]) -> IndexMap<u32, &AnchoredPlaced> {
    placed.iter().map(|p| (p.id, p)).collect()
}

fn size(along: f64, depth: f64, enter: f64, leave: f64) -> AnchoredSize {
    AnchoredSize {
        along,
        depth,
        enter,
        leave,
    }
}

fn layout(
    root: u32,
    children: &[(u32, &[u32])],
    sizes: &[(u32, AnchoredSize)],
    spacing: f64,
) -> Result<Vec<AnchoredPlaced>, LayoutError> {
    let children: IndexMap<u32, Vec<u32>> = children
        .iter()
        .map(|(id, kids)| (*id, kids.to_vec()))
        .collect();
    let sizes: IndexMap<u32, AnchoredSize> = sizes.iter().cloned().collect();
    AnchoredTree::layout(root, &children, &sizes, &mut |_, _| spacing)
}

fn assert_close(actual: f64, expected: f64, what: &str) {
    assert!(
        (actual - expected).abs() <= EPS,
        "{what}: 実際 {actual} 期待 {expected}"
    );
}

#[test]
fn anchored_15_3_centered_anchors_match_flextree_random_trees() {
    // 半分は間隔が一定、半分は組ごとに間隔が変わる
    let mut cases = random_cases(0x1503_0001, Anchors::Centered, false);
    cases.truncate(RANDOM_CASES / 2);
    let mut paired = random_cases(0x1503_0002, Anchors::Centered, true);
    paired.truncate(RANDOM_CASES - cases.len());
    cases.extend(paired);
    let mut compared = 0;
    let mut nodes = 0;
    let mut failures = Vec::new();
    for (k, case) in cases.iter().enumerate() {
        let node_size: IndexMap<u32, [f64; 2]> = case
            .sizes
            .iter()
            .map(|(id, s)| (*id, [s.along, s.depth]))
            .collect();
        let expected = FlexTree::layout(case.root, &case.children, &node_size, &mut |a, b| {
            Ok(case.spacing_of(a, b))
        })
        .unwrap();
        let actual = case.run().unwrap();
        compared += 1;
        if actual.len() != expected.len() {
            failures.push(format!("{k}: 個数 {} != {}", actual.len(), expected.len()));
            continue;
        }
        let actual = by_id(&actual);
        for e in &expected {
            nodes += 1;
            let Some(a) = actual.get(&e.id) else {
                failures.push(format!("{k}: id {} が無い", e.id));
                continue;
            };
            let same = (a.lead + a.along / 2.0 - e.x).abs() <= EPS
                && (a.depth - e.y).abs() <= EPS
                && a.along == e.x_size
                && a.depth_size == e.y_size;
            if !same {
                failures.push(format!(
                    "{k}: id {} 期待 (x {}, y {}, {} x {}) 実際 (lead + along / 2 {}, depth {}, {} x {})",
                    e.id,
                    e.x,
                    e.y,
                    e.x_size,
                    e.y_size,
                    a.lead + a.along / 2.0,
                    a.depth,
                    a.along,
                    a.depth_size
                ));
            }
        }
    }
    println!("anchored と FlexTree の突き合わせ: 木 {compared} 件、頂点 {nodes} 個");
    assert_eq!(compared, RANDOM_CASES);
    assert!(
        failures.is_empty(),
        "{:#?}",
        &failures[..failures.len().min(10)]
    );
}

#[test]
fn anchored_15_3_single_child_enter_meets_parent_leave() {
    // 1 → 2 → 3 の一本道。どの錨も中心でない
    let placed = layout(
        1,
        &[(1, &[2]), (2, &[3])],
        &[
            (1, size(100.0, 20.0, 50.0, 10.0)),
            (2, size(40.0, 30.0, 30.0, 5.0)),
            (3, size(60.0, 10.0, 0.0, 60.0)),
        ],
        5.0,
    )
    .unwrap();
    let p = by_id(&placed);
    assert_close(
        p[&2].lead + 30.0,
        p[&1].lead + 10.0,
        "2 の enter と 1 の leave",
    );
    assert_close(
        p[&3].lead + 0.0,
        p[&2].lead + 5.0,
        "3 の enter と 2 の leave",
    );
}

#[test]
fn anchored_15_3_single_child_enter_meets_parent_leave_random_trees() {
    let cases = random_cases(0x1503_0003, Anchors::Random, false);
    let mut checked = 0;
    let mut failures = Vec::new();
    for (k, case) in cases.iter().enumerate() {
        let placed = case.run().unwrap();
        let p = by_id(&placed);
        for (&parent, kids) in &case.children {
            let [kid] = kids.as_slice() else { continue };
            checked += 1;
            let parent_point = p[&parent].lead + case.sizes[&parent].leave;
            let kid_point = p[kid].lead + case.sizes[kid].enter;
            if (parent_point - kid_point).abs() > EPS {
                failures.push(format!(
                    "{k}: 親 {parent} の出る点 {parent_point}、子 {kid} の入る点 {kid_point}"
                ));
            }
        }
    }
    println!("子が 1 つの親: {checked} 組");
    assert!(checked > 0);
    assert!(
        failures.is_empty(),
        "{:#?}",
        &failures[..failures.len().min(10)]
    );
}

#[test]
fn anchored_15_3_two_or_more_children_center_parent_leave() {
    // 子の enter は中心でない。親の leave は中心 (子が 2 つ以上の親は 4.3、4.4 で中心に戻す)
    let placed = layout(
        1,
        &[(1, &[2, 3, 4])],
        &[
            (1, size(30.0, 20.0, 15.0, 15.0)),
            (2, size(10.0, 20.0, 0.0, 5.0)),
            (3, size(50.0, 40.0, 50.0, 25.0)),
            (4, size(20.0, 10.0, 3.0, 10.0)),
        ],
        5.0,
    )
    .unwrap();
    let p = by_id(&placed);
    let mid = (p[&2].lead + p[&4].lead + p[&4].along) / 2.0;
    assert_close(p[&1].lead + 15.0, mid, "親の出る点と子の並びの真ん中");
}

#[test]
fn anchored_15_3_two_or_more_children_center_parent_leave_random_trees() {
    let cases = random_cases(0x1503_0004, Anchors::Random, false);
    let mut checked = 0;
    let mut failures = Vec::new();
    for (k, case) in cases.iter().enumerate() {
        let placed = case.run().unwrap();
        let p = by_id(&placed);
        for (&parent, kids) in &case.children {
            if kids.len() < 2 {
                continue;
            }
            checked += 1;
            let first = p[&kids[0]];
            let last = p[&kids[kids.len() - 1]];
            let mid = (first.lead + last.lead + last.along) / 2.0;
            let parent_point = p[&parent].lead + case.sizes[&parent].leave;
            if (parent_point - mid).abs() > EPS {
                failures.push(format!(
                    "{k}: 親 {parent} の出る点 {parent_point}、子の並びの真ん中 {mid}"
                ));
            }
        }
    }
    println!("子が 2 つ以上の親: {checked} 組");
    assert!(checked > 0);
    assert!(
        failures.is_empty(),
        "{:#?}",
        &failures[..failures.len().min(10)]
    );
}

#[test]
fn anchored_15_3_overlapping_depth_keeps_along_gap_random_trees() {
    // 間隔は木ごとに一定 (組ごとに変わる間隔では、輪郭の内側の組は間隔の値までは離れない。FlexTree も同じ)
    let mut cases = random_cases(0x1503_0005, Anchors::Random, false);
    cases.extend(random_cases(0x1503_0006, Anchors::Centered, false));
    let mut pairs = 0;
    let mut failures = Vec::new();
    for (k, case) in cases.iter().enumerate() {
        let placed = case.run().unwrap();
        for (i, a) in placed.iter().enumerate() {
            for (j, b) in placed.iter().enumerate() {
                let overlaps = a.depth < b.depth + b.depth_size && b.depth < a.depth + a.depth_size;
                // 先頭の端が小さい方を a にする (同じなら添字の小さい方)
                if i == j || !overlaps || a.lead > b.lead || (a.lead == b.lead && i > j) {
                    continue;
                }
                pairs += 1;
                let gap = b.lead - (a.lead + a.along);
                let need = case.spacing_of(a.id, b.id);
                if gap < need - EPS {
                    failures.push(format!(
                        "{k}: {} と {} の間 {gap} < 間隔 {need}",
                        a.id, b.id
                    ));
                }
            }
        }
    }
    println!(
        "深さの区間が重なる組: 木 {} 件、{pairs} 組、間隔より近い組 {}",
        cases.len(),
        failures.len()
    );
    assert!(pairs > 0);
    assert!(
        failures.is_empty(),
        "{:#?}",
        &failures[..failures.len().min(10)]
    );
}

#[test]
fn anchored_15_3_children_keep_input_order_random_trees() {
    let cases = random_cases(0x1503_0007, Anchors::Random, true);
    let mut checked = 0;
    let mut failures = Vec::new();
    for (k, case) in cases.iter().enumerate() {
        let placed = case.run().unwrap();
        let p = by_id(&placed);
        for kids in case.children.values() {
            for pair in kids.windows(2) {
                checked += 1;
                let (prev, next) = (p[&pair[0]], p[&pair[1]]);
                if prev.lead + prev.along > next.lead + EPS {
                    failures.push(format!(
                        "{k}: 前の子 {} の後ろの端 {} が次の子 {} の先頭 {} より後",
                        prev.id,
                        prev.lead + prev.along,
                        next.id,
                        next.lead
                    ));
                }
            }
        }
    }
    println!("隣の兄弟: {checked} 組");
    assert!(checked > 0);
    assert!(
        failures.is_empty(),
        "{:#?}",
        &failures[..failures.len().min(10)]
    );
}

#[test]
fn anchored_15_3_children_keep_input_order() {
    let placed = layout(
        1,
        &[(1, &[4, 2, 3])],
        &[
            (1, size(10.0, 10.0, 5.0, 5.0)),
            (4, size(20.0, 10.0, 20.0, 0.0)),
            (2, size(20.0, 10.0, 0.0, 0.0)),
            (3, size(20.0, 10.0, 10.0, 10.0)),
        ],
        5.0,
    )
    .unwrap();
    let p = by_id(&placed);
    assert!(p[&4].lead < p[&2].lead && p[&2].lead < p[&3].lead);
}

#[test]
fn anchored_15_3_depth_is_parent_depth_plus_parent_size_random_trees() {
    let cases = random_cases(0x1503_0008, Anchors::Random, true);
    let mut checked = 0;
    let mut failures = Vec::new();
    for (k, case) in cases.iter().enumerate() {
        let placed = case.run().unwrap();
        assert_eq!(placed.len(), case.sizes.len(), "{k}: 頂点の数");
        let p = by_id(&placed);
        if p[&case.root].depth != 0.0 {
            failures.push(format!("{k}: 根の depth {}", p[&case.root].depth));
        }
        for (id, s) in &case.sizes {
            if p[id].along != s.along || p[id].depth_size != s.depth {
                failures.push(format!("{k}: {id} の大きさ"));
            }
        }
        for (&parent, kids) in &case.children {
            for kid in kids {
                checked += 1;
                let expected = p[&parent].depth + p[&parent].depth_size;
                if (p[kid].depth - expected).abs() > EPS {
                    failures.push(format!(
                        "{k}: 子 {kid} の depth {}、親 {parent} の depth + depth_size {expected}",
                        p[kid].depth
                    ));
                }
            }
        }
    }
    println!("親子: {checked} 組");
    assert!(checked > 0);
    assert!(
        failures.is_empty(),
        "{:#?}",
        &failures[..failures.len().min(10)]
    );
}

#[test]
fn anchored_15_3_cycle_is_layout_error() {
    let children: IndexMap<u32, Vec<u32>> = [(1, vec![2]), (2, vec![3]), (3, vec![2])]
        .into_iter()
        .collect();
    let error = AnchoredTree::layout(1, &children, &IndexMap::new(), &mut |_, _| 0.0).unwrap_err();
    let flextree_error =
        FlexTree::layout(1, &children, &IndexMap::new(), &mut |_, _| Ok(0.0)).unwrap_err();
    assert_eq!(error, flextree_error);
}

#[test]
fn anchored_15_3_two_children_different_enter_parent_stays_centered_b07() {
    // 子の enter が 1 つは中心、1 つは 0。親の leave に 0 を与えても、子が 2 つ以上なら leave は使わず、
    // 親の中心が子の並びの真ん中に来る (B-07)
    let placed = layout(
        1,
        &[(1, &[2, 3])],
        &[
            (1, size(80.0, 20.0, 40.0, 0.0)),
            (2, size(60.0, 30.0, 30.0, 30.0)),
            (3, size(40.0, 30.0, 0.0, 0.0)),
        ],
        10.0,
    )
    .unwrap();
    let p = by_id(&placed);
    let mid = (p[&2].lead + p[&3].lead + p[&3].along) / 2.0;
    assert_close(p[&1].lead + 80.0 / 2.0, mid, "親の中心と子の並びの真ん中");
    assert_close(
        p[&3].lead - (p[&2].lead + p[&2].along),
        10.0,
        "兄弟の間は間隔の値",
    );
}

#[test]
fn anchored_15_3_zero_size_joint_root_a05() {
    // 仮の根 (along 0、depth 0)。子の depth は 0 で、仮の根のあとに間隔を足さない。仮の根は子の並びの真ん中
    let placed = layout(
        9,
        &[(9, &[2, 3])],
        &[
            (9, size(0.0, 0.0, 0.0, 0.0)),
            (2, size(60.0, 30.0, 0.0, 60.0)),
            (3, size(40.0, 20.0, 40.0, 20.0)),
        ],
        8.0,
    )
    .unwrap();
    let p = by_id(&placed);
    assert_eq!(p[&9].along, 0.0);
    assert_eq!(p[&9].depth_size, 0.0);
    assert_eq!(p[&2].depth, 0.0);
    assert_eq!(p[&3].depth, 0.0);
    let mid = (p[&2].lead + p[&3].lead + p[&3].along) / 2.0;
    assert_close(p[&9].lead, mid, "仮の根と子の並びの真ん中");
    assert_close(
        p[&3].lead - (p[&2].lead + p[&2].along),
        8.0,
        "兄弟の間は間隔の値",
    );
}
