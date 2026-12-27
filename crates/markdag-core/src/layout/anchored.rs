// 錨つきの木 (向きつきの経路の、範囲ごとの配置が使う)。
// flextree の木の配置と同じ手順で兄弟の方向に部分木を並べ、頂点ごとに入る点 (enter) と出る点 (leave) を持つ。
// enter と leave は兄弟の方向の先頭の端からの距離。子が 1 つなら子の入る点を親の出る点にそろえ、
// 子が 2 つ以上なら leave は使わず、親の中心を子の並びの真ん中に置く。
// 内部の座標は flextree と同じく中心で持つ。重ならない判定の中心 ± along / 2 は lead と lead + along の輪郭と同じ値で、
// 錨が全部中心 (enter = leave = along / 2) なら flextree と同じ式になる。出力で lead (先頭の端) に直す。
// 手順の写しの元は flextree の配置で、そちらは変えずに別の関数として持つ。
use std::collections::{HashSet, VecDeque};

use indexmap::IndexMap;

use crate::types::LayoutError;

/// 錨つきの木の頂点 1 つの大きさと錨
#[derive(Debug, Clone, PartialEq)]
pub struct AnchoredSize {
    /// 兄弟の方向の大きさ
    pub along: f64,
    /// 深さの方向の大きさ (前の余白を含む)
    pub depth: f64,
    /// 入る点の、兄弟の方向の先頭の端からの距離
    pub enter: f64,
    /// 出る点の、兄弟の方向の先頭の端からの距離。子が 2 つ以上なら使わない
    pub leave: f64,
}

/// 配置を終えた頂点 1 つ。同じ id が木の 2 か所に現れれば 2 つ出る (flextree と同じ)
#[derive(Debug, Clone, PartialEq)]
pub struct AnchoredPlaced {
    pub id: u32,
    /// 兄弟の方向の先頭の端
    pub lead: f64,
    /// 深さの方向の始まり
    pub depth: f64,
    pub along: f64,
    pub depth_size: f64,
}

struct AnchoredNode {
    id: u32,
    along: f64,
    depth_size: f64,
    // 錨の中心からのずれ (enter − along / 2、leave − along / 2)。錨が中心ならちょうど 0
    enter_offset: f64,
    leave_offset: f64,
    children: Vec<usize>,
    // 兄弟の方向の中心
    x: f64,
    y: f64,
    rel_x: f64,
    prelim: f64,
    shift: f64,
    change: f64,
    l_ext: usize,
    l_ext_rel_x: f64,
    l_thr: Option<usize>,
    r_ext: usize,
    r_ext_rel_x: f64,
    r_thr: Option<usize>,
}

// lows の連結リストの 1 要素。next は同じ呼び出しの Vec の添字
struct Low {
    low_y: f64,
    index: usize,
    next: Option<usize>,
}

/// 錨つきの木の配置に使う木 (arena)
pub struct AnchoredTree {
    nodes: Vec<AnchoredNode>,
}

impl AnchoredTree {
    /// children に無い id は子なし、sizes に無い id は大きさ 0 (錨も 0) として扱う。
    /// spacing は (左の輪郭の頂点, 右の輪郭の頂点) の id を受け、兄弟の 2 頂点の間に足す間隔を返す。
    /// 根の中心を 0 に置く。返す順は幅優先
    pub fn layout(
        root: u32,
        children: &IndexMap<u32, Vec<u32>>,
        sizes: &IndexMap<u32, AnchoredSize>,
        spacing: &mut dyn FnMut(u32, u32) -> f64,
    ) -> Result<Vec<AnchoredPlaced>, LayoutError> {
        check_acyclic(root, children)?;
        let mut tree = AnchoredTree { nodes: Vec::new() };
        let root_index = wrap(&mut tree, root, children, sizes)?;
        layout_children(&mut tree, root_index, 0.0, spacing)?;
        resolve_x(&mut tree, root_index)?;
        tree.each(root_index)
    }

    // arena_error を返す箇所は不到達 (添字はすべて wrap か update_lows が作ったもの)
    fn at(&self, index: usize) -> Result<&AnchoredNode, LayoutError> {
        self.nodes.get(index).ok_or_else(arena_error)
    }

    fn at_mut(&mut self, index: usize) -> Result<&mut AnchoredNode, LayoutError> {
        self.nodes.get_mut(index).ok_or_else(arena_error)
    }

    fn child(&self, w: usize, i: usize) -> Result<usize, LayoutError> {
        self.at(w)?.children.get(i).copied().ok_or_else(arena_error)
    }

    fn bottom(&self, index: usize) -> Result<f64, LayoutError> {
        let node = self.at(index)?;
        Ok(node.y + node.depth_size)
    }

    fn each(&self, root: usize) -> Result<Vec<AnchoredPlaced>, LayoutError> {
        let mut placed = Vec::with_capacity(self.nodes.len());
        let mut queue = VecDeque::from([root]);
        while let Some(index) = queue.pop_front() {
            let node = self.at(index)?;
            placed.push(AnchoredPlaced {
                id: node.id,
                lead: node.x - node.along / 2.0,
                depth: node.y,
                along: node.along,
                depth_size: node.depth_size,
            });
            queue.extend(node.children.iter().copied());
        }
        Ok(placed)
    }
}

// 閉路の確かめと誤りの文面は flextree の配置と同じ (同じ入力で同じ LayoutError を返す)。
// 見るのは根から届く頂点だけ (大きな木の小さな枝を、枝ごとに配置することがある)
fn check_acyclic(root: u32, children: &IndexMap<u32, Vec<u32>>) -> Result<(), LayoutError> {
    let mut ids: HashSet<u32> = HashSet::from([root]);
    let mut pending = vec![root];
    let mut branches_only = true;
    while let Some(id) = pending.pop() {
        for &child in children.get(&id).into_iter().flatten() {
            if ids.insert(child) {
                pending.push(child);
            } else {
                branches_only = false;
            }
        }
    }
    if branches_only {
        return Ok(());
    }
    // 2 か所から届く頂点がある。閉路がなければ、届く頂点の数より深くはならない
    let mut level = vec![root];
    for _ in 0..ids.len() {
        level = level
            .iter()
            .flat_map(|id| children.get(id).map(Vec::as_slice).unwrap_or(&[]))
            .copied()
            .collect();
        if level.is_empty() {
            return Ok(());
        }
    }
    Err(LayoutError {
        message: "配置の木に閉路があります (配置上の親をたどると元のノードに戻ります)".to_string(),
    })
}

fn arena_error() -> LayoutError {
    LayoutError {
        message: "anchored: arena の添字が範囲外".to_string(),
    }
}

// flextree の配置と同じ文面 (separate で lows が尽きたあとに読むとき)
fn null_lows_error(property: &str) -> LayoutError {
    LayoutError {
        message: format!("Cannot read properties of null (reading '{property}')"),
    }
}

// 先行順に arena へ積む。子は逆順に積んで取り出すので、親の children は子の順に並ぶ
fn wrap(
    tree: &mut AnchoredTree,
    root: u32,
    children: &IndexMap<u32, Vec<u32>>,
    sizes: &IndexMap<u32, AnchoredSize>,
) -> Result<usize, LayoutError> {
    let mut pending: Vec<(u32, Option<usize>)> = vec![(root, None)];
    while let Some((id, parent)) = pending.pop() {
        let index = tree.nodes.len();
        let (along, depth_size, enter_offset, leave_offset) = match sizes.get(&id) {
            Some(size) => (
                size.along,
                size.depth,
                size.enter - size.along / 2.0,
                size.leave - size.along / 2.0,
            ),
            None => (0.0, 0.0, 0.0, 0.0),
        };
        tree.nodes.push(AnchoredNode {
            id,
            along,
            depth_size,
            enter_offset,
            leave_offset,
            children: Vec::new(),
            x: 0.0,
            y: 0.0,
            rel_x: 0.0,
            prelim: 0.0,
            shift: 0.0,
            change: 0.0,
            l_ext: index,
            l_ext_rel_x: 0.0,
            l_thr: None,
            r_ext: index,
            r_ext_rel_x: 0.0,
            r_thr: None,
        });
        if let Some(parent) = parent {
            tree.at_mut(parent)?.children.push(index);
        }
        let kids_data = children.get(&id).map(Vec::as_slice).unwrap_or(&[]);
        pending.extend(kids_data.iter().rev().map(|&kid| (kid, Some(index))));
    }
    Ok(0)
}

// layout_children の明示のスタックの 1 段
struct Visit {
    w: usize,
    kids: Vec<usize>,
    // 次に配置する子の添字
    next: usize,
    lows: Vec<Low>,
    last_lows: Option<usize>,
    l_sib: Option<usize>,
}

fn enter(tree: &mut AnchoredTree, w: usize, y: f64) -> Result<Visit, LayoutError> {
    let node = tree.at_mut(w)?;
    node.y = y;
    Ok(Visit {
        w,
        kids: node.children.clone(),
        next: 0,
        lows: Vec::new(),
        last_lows: None,
        l_sib: None,
    })
}

// 子の部分木を配置し終えてから、左の兄弟たちから離して根を置く。再帰は明示のスタックにした (木の深さでスタックを使わない)
fn layout_children(
    tree: &mut AnchoredTree,
    root: usize,
    y: f64,
    spacing: &mut dyn FnMut(u32, u32) -> f64,
) -> Result<(), LayoutError> {
    let mut stack = vec![enter(tree, root, y)?];
    while let Some(top) = stack.last() {
        if let Some(&kid) = top.kids.get(top.next) {
            let kid_y = tree.bottom(top.w)?;
            let visit = enter(tree, kid, kid_y)?;
            stack.push(visit);
            continue;
        }
        let Some(done) = stack.pop() else {
            break;
        };
        shift_change(tree, done.w)?;
        position_root(tree, done.w)?;
        if let Some(parent) = stack.last_mut() {
            after_child(tree, parent, done.w, spacing)?;
        }
    }
    Ok(())
}

fn after_child(
    tree: &mut AnchoredTree,
    parent: &mut Visit,
    kid: usize,
    spacing: &mut dyn FnMut(u32, u32) -> f64,
) -> Result<(), LayoutError> {
    let i = parent.next;
    // 現在の部分木を極端の頂点がまだ指している間の、最も低い深さの座標
    let extreme = {
        let node = tree.at(kid)?;
        if i == 0 { node.l_ext } else { node.r_ext }
    };
    let low_y = tree.bottom(extreme)?;
    if let Some(l_sib) = parent.l_sib {
        separate(
            tree,
            parent.w,
            i,
            l_sib,
            &parent.lows,
            parent.last_lows,
            spacing,
        )?;
    }
    parent.last_lows = Some(update_lows(&mut parent.lows, low_y, i, parent.last_lows)?);
    parent.l_sib = Some(kid);
    parent.next += 1;
    Ok(())
}

// 各頂点は親の値だけで決まるので、たどる順は結果に効かない。根の中心が 0 になる
fn resolve_x(tree: &mut AnchoredTree, root: usize) -> Result<(), LayoutError> {
    let mut pending: Vec<(usize, Option<f64>, f64)> = vec![(root, None, 0.0)];
    while let Some((w, prev_sum, parent_x)) = pending.pop() {
        let node = tree.at_mut(w)?;
        let (prev_sum, parent_x) = match prev_sum {
            Some(prev_sum) => (prev_sum, parent_x),
            None => (-node.rel_x - node.prelim, 0.0),
        };
        let sum = prev_sum + node.rel_x;
        node.rel_x = sum + node.prelim - parent_x;
        node.prelim = 0.0;
        node.x = parent_x + node.rel_x;
        let x = node.x;
        pending.extend(node.children.iter().rev().map(|&kid| (kid, Some(sum), x)));
    }
    Ok(())
}

fn shift_change(tree: &mut AnchoredTree, w: usize) -> Result<(), LayoutError> {
    let kids = tree.at(w)?.children.clone();
    let mut last_shift_sum = 0.0;
    let mut last_change_sum = 0.0;
    for kid in kids {
        let child = tree.at_mut(kid)?;
        let shift_sum = last_shift_sum + child.shift;
        let change_sum = last_change_sum + shift_sum + child.change;
        child.rel_x += change_sum;
        last_shift_sum = shift_sum;
        last_change_sum = change_sum;
    }
    Ok(())
}

// 最新の子 (i 番目) を左の兄弟たちから離す。lows の付け替えは呼び出し側に返らない
fn separate(
    tree: &mut AnchoredTree,
    w: usize,
    i: usize,
    l_sib: usize,
    lows_list: &[Low],
    mut lows: Option<usize>,
    spacing: &mut dyn FnMut(u32, u32) -> f64,
) -> Result<(), LayoutError> {
    let cur_subtree = tree.child(w, i)?;
    let mut r_contour = Some(l_sib);
    let mut r_sum_mods = tree.at(l_sib)?.rel_x;
    let mut l_contour = Some(cur_subtree);
    let mut l_sum_mods = tree.at(cur_subtree)?.rel_x;
    let mut is_first = true;
    // 輪郭の頂点の bottom が NaN だと輪郭が進まず終わらない (flextree と同じ。配置の入口で NaN を誤りにする)
    while let (Some(r), Some(l)) = (r_contour, l_contour) {
        let head = low_at(lows_list, lows, "lowY")?;
        if tree.bottom(r)? > head.low_y {
            lows = head.next;
        }
        // 右の輪郭の後ろの端 (lead + along) から左の輪郭の先頭の端 (lead) までに、間隔を足した距離
        let (r_id, r_prelim, r_along) = {
            let node = tree.at(r)?;
            (node.id, node.prelim, node.along)
        };
        let (l_id, l_prelim, l_along) = {
            let node = tree.at(l)?;
            (node.id, node.prelim, node.along)
        };
        let dist = (r_sum_mods + r_prelim) - (l_sum_mods + l_prelim)
            + r_along / 2.0
            + l_along / 2.0
            + spacing(r_id, l_id);
        if dist > 0.0 || (dist < 0.0 && is_first) {
            l_sum_mods += dist;
            move_subtree(tree, cur_subtree, dist)?;
            let left_sib_i = low_at(lows_list, lows, "index")?.index;
            distribute_extra(tree, w, i, cur_subtree, left_sib_i, dist)?;
        }
        is_first = false;
        let right_bottom = tree.bottom(r)?;
        let left_bottom = tree.bottom(l)?;
        if right_bottom <= left_bottom {
            r_contour = next_r_contour(tree, r)?;
            if let Some(next) = r_contour {
                r_sum_mods += tree.at(next)?.rel_x;
            }
        }
        if right_bottom >= left_bottom {
            l_contour = next_l_contour(tree, l)?;
            if let Some(next) = l_contour {
                l_sum_mods += tree.at(next)?.rel_x;
            }
        }
    }
    // 糸を張り、極端の頂点を更新する。前者は現在の部分木が左の兄弟たちより深い場合、後者はその逆
    match (r_contour, l_contour) {
        (None, Some(l)) => set_l_thr(tree, w, cur_subtree, l, l_sum_mods),
        (Some(r), None) => set_r_thr(tree, l_sib, cur_subtree, r, r_sum_mods),
        _ => Ok(()),
    }
}

fn low_at<'a>(
    lows_list: &'a [Low],
    lows: Option<usize>,
    property: &str,
) -> Result<&'a Low, LayoutError> {
    let index = lows.ok_or_else(|| null_lows_error(property))?;
    lows_list.get(index).ok_or_else(arena_error)
}

fn move_subtree(tree: &mut AnchoredTree, subtree: usize, distance: f64) -> Result<(), LayoutError> {
    let node = tree.at_mut(subtree)?;
    node.rel_x += distance;
    node.l_ext_rel_x += distance;
    node.r_ext_rel_x += distance;
    Ok(())
}

// 間の子にずらしを割り振る。n は符号なしで引かない
fn distribute_extra(
    tree: &mut AnchoredTree,
    w: usize,
    cur_subtree_i: usize,
    cur_subtree: usize,
    left_sib_i: usize,
    dist: f64,
) -> Result<(), LayoutError> {
    let n = cur_subtree_i as f64 - left_sib_i as f64;
    if n > 1.0 {
        let delta = dist / n;
        let intermediate = tree.child(w, left_sib_i + 1)?;
        tree.at_mut(intermediate)?.shift += delta;
        let node = tree.at_mut(cur_subtree)?;
        node.shift -= delta;
        node.change -= dist - delta;
    }
    Ok(())
}

fn next_l_contour(tree: &AnchoredTree, w: usize) -> Result<Option<usize>, LayoutError> {
    let node = tree.at(w)?;
    Ok(match node.children.first() {
        Some(&first) => Some(first),
        None => node.l_thr,
    })
}

fn next_r_contour(tree: &AnchoredTree, w: usize) -> Result<Option<usize>, LayoutError> {
    let node = tree.at(w)?;
    Ok(match node.children.last() {
        Some(&last) => Some(last),
        None => node.r_thr,
    })
}

fn set_l_thr(
    tree: &mut AnchoredTree,
    w: usize,
    cur_subtree: usize,
    l_contour: usize,
    l_sum_mods: f64,
) -> Result<(), LayoutError> {
    let first_child = tree.child(w, 0)?;
    let l_ext = tree.at(first_child)?.l_ext;
    tree.at_mut(l_ext)?.l_thr = Some(l_contour);
    // 糸をたどったあとの修飾の和が正しくなるように rel_x を変え、頂点が動かないように prelim を戻す
    let diff = l_sum_mods - tree.at(l_contour)?.rel_x - tree.at(first_child)?.l_ext_rel_x;
    let node = tree.at_mut(l_ext)?;
    node.rel_x += diff;
    node.prelim -= diff;
    let (cur_l_ext, cur_l_ext_rel_x) = {
        let cur = tree.at(cur_subtree)?;
        (cur.l_ext, cur.l_ext_rel_x)
    };
    let first = tree.at_mut(first_child)?;
    first.l_ext = cur_l_ext;
    first.l_ext_rel_x = cur_l_ext_rel_x;
    Ok(())
}

fn set_r_thr(
    tree: &mut AnchoredTree,
    l_sib: usize,
    cur_subtree: usize,
    r_contour: usize,
    r_sum_mods: f64,
) -> Result<(), LayoutError> {
    let r_ext = tree.at(cur_subtree)?.r_ext;
    tree.at_mut(r_ext)?.r_thr = Some(r_contour);
    let diff = r_sum_mods - tree.at(r_contour)?.rel_x - tree.at(cur_subtree)?.r_ext_rel_x;
    let node = tree.at_mut(r_ext)?;
    node.rel_x += diff;
    node.prelim -= diff;
    let (sib_r_ext, sib_r_ext_rel_x) = {
        let sib = tree.at(l_sib)?;
        (sib.r_ext, sib.r_ext_rel_x)
    };
    let cur = tree.at_mut(cur_subtree)?;
    cur.r_ext = sib_r_ext;
    cur.r_ext_rel_x = sib_r_ext_rel_x;
    Ok(())
}

// 親を子の上に置く。子の並びの真ん中 (先頭の子の先頭の端と最後の子の後ろの端の中点) が親の中心の位置。
// 子が 1 つなら、そこから子の入る点と親の出る点のずれを足して、子の lead + enter = 親の lead + leave にする。
// 子が 2 つ以上なら leave は使わない。錨が中心ならずれはちょうど 0 で、flextree と同じ値になる
fn position_root(tree: &mut AnchoredTree, w: usize) -> Result<(), LayoutError> {
    let (first, last, single) = {
        let node = tree.at(w)?;
        match (node.children.first(), node.children.last()) {
            (Some(&first), Some(&last)) => (first, last, node.children.len() == 1),
            _ => return Ok(()),
        }
    };
    let k0 = tree.at(first)?;
    let kf = tree.at(last)?;
    let middle =
        (k0.prelim + k0.rel_x - k0.along / 2.0 + kf.rel_x + kf.prelim + kf.along / 2.0) / 2.0;
    let prelim = if single {
        middle + k0.enter_offset - tree.at(w)?.leave_offset
    } else {
        middle
    };
    let (l_ext, l_ext_rel_x, r_ext, r_ext_rel_x) =
        (k0.l_ext, k0.l_ext_rel_x, kf.r_ext, kf.r_ext_rel_x);
    let node = tree.at_mut(w)?;
    node.prelim = prelim;
    node.l_ext = l_ext;
    node.l_ext_rel_x = l_ext_rel_x;
    node.r_ext = r_ext;
    node.r_ext_rel_x = r_ext_rel_x;
    Ok(())
}

// 新しい部分木に隠れる兄弟を外し、先頭に足す。足した要素の添字を返す
fn update_lows(
    lows: &mut Vec<Low>,
    low_y: f64,
    index: usize,
    mut last_lows: Option<usize>,
) -> Result<usize, LayoutError> {
    while let Some(last) = last_lows {
        let low = lows.get(last).ok_or_else(arena_error)?;
        if low_y >= low.low_y {
            last_lows = low.next;
        } else {
            break;
        }
    }
    let added = lows.len();
    lows.push(Low {
        low_y,
        index,
        next: last_lows,
    });
    Ok(added)
}
