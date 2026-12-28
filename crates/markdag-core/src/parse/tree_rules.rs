// 図に出す木の決まり。中身のない項目と見出しは、子があれば図に出さない包みになり、その子を同じ位置に並べる。親のただ 1 つの子で、
// 子も書くものもないノードも出さない。最上位のノードが 1 つなら、それがルートになる。
// 解析が組む木と、書き換えの層が操作のあとに期待する木の両方に、同じ決まりを当てる。
// ノードは並びの添字で指し、親は子より前にある。

/// 決まりを当てるノード
pub(crate) trait Branch {
    fn children(&self) -> &[usize];
    fn children_mut(&mut self) -> &mut Vec<usize>;
    /// 子があれば図に出さない包みになるか
    fn can_wrap(&self) -> bool;
    /// 図に書くものが何もないか
    fn is_empty(&self) -> bool;
}

/// 図に出さない包みか
pub(crate) fn is_wrapper(node: &impl Branch) -> bool {
    !node.children().is_empty() && node.can_wrap()
}

/// 包み (wraps が真のノード) の子を、包みのあった位置に並べる。内側の包みから外すので、外側が受け取る子は、もう包みを含まない
pub(crate) fn lift_children<N: Branch>(nodes: &mut [N], wraps: impl Fn(&N) -> bool) {
    for index in (0..nodes.len()).rev() {
        let children = nodes
            .get_mut(index)
            .map(|node| std::mem::take(node.children_mut()))
            .unwrap_or_default();
        let mut lifted = Vec::with_capacity(children.len());
        for child in children {
            match nodes.get_mut(child).filter(|child| wraps(child)) {
                Some(wrapper) => lifted.append(wrapper.children_mut()),
                None => lifted.push(child),
            }
        }
        if let Some(node) = nodes.get_mut(index) {
            *node.children_mut() = lifted;
        }
    }
}

/// ルートになるノード。最上位 (top) の子が 1 つならその子、ほかは top
pub(crate) fn root_of<N: Branch>(nodes: &[N], top: usize) -> usize {
    match nodes.get(top).map(Branch::children) {
        Some(&[only]) => only,
        _ => top,
    }
}

/// 図に出さない、親のただ 1 つの空の子
pub(crate) fn blank_only_child<N: Branch>(nodes: &[N], parent: usize) -> Option<usize> {
    let &[only] = nodes.get(parent)?.children() else {
        return None;
    };
    let child = nodes.get(only)?;
    (child.children().is_empty() && child.is_empty() && child.can_wrap()).then_some(only)
}
