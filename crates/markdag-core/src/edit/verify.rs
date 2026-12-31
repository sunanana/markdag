// 原文なし。
// 書き換えたあとの確かめと選び直し。書き換える前の原文に書いたとおりの木 (図に出さない包みと、親のただ 1 つの空の子も含む) から、消したノードと
// 配下を除き、書いたノード (足したノードか、動かしたノードと配下) をねらいの親に加えて、図に出す木の決まり (図に出さない包み、ただ 1 つの空の子、
// ルート) を解析と同じく当てたものが、期待する木になる。見出しが 1 つもなくなれば、最初の見出しより前に書いてあったものが図に出る。
// 期待する木と読み直した木を文書の順で対応させ、操作が触らないノードの数、親、要素の種類、1 行目の行 (行の差し替えで写したもの) と、
// 名前、本文、詳細、リンク先、印、タスクの状態が変わらないことを確かめる。名前を変えたノードと詳細を書いたノードも、ほかの中身は変わらない。
// 空の項目に子を足すと、その項目は図から消え、子がその位置に入る。
// 名前のないルートの子が 1 つになれば、その子がルートになる。
// 足したノードは、ねらいの親の子で、印のない行に読まれることを見る。動かしたノードと配下は、ねらいの親の下に同じ形で並び、名前と印と詳細が
// 動かす前のままで、書いた形 (見出しの段か項目) に読まれることを見る。項目に書き直した見出しの下の表、コード、画像は、その項目の中身になる。
// CommonMark の読み方で行の意味が変わる書き換え (段落を割り込めない項目、下線の見出しになる行など) をここで止める。
// 確かめを通れば、書き換える前のノードから書き換えたあとのノードへの対応を返す (選び直しと、参照の追随が使う)。
// 選ぶノードは、書き換えたあとの原文を解析し直した id と refText で返す (id は書き換えでずれるため)。
use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::sync::LazyLock;

use regex::{Captures, Regex};

use super::blocks::{FirstLine, ParsedSource, start_line};
use super::items::{ItemId, Leaving};
use super::raised_html::with_same_decorations;
use super::refs::has_references;
use crate::parse::{
    BlockTag, Branch, Leaf, LeafKind, LineBlock, Marker, WrittenBlock, WrittenKind,
    blank_only_child, is_only_comments, is_wrapper, lift_children, line_block, root_of,
};
use crate::types::{LineRange, LineSplice, NodeKind, NodeTag, NodeTarget, OutlineNode, TaskState};

// 番号付きの項目の名前の頭の番号 (解析が並びの位置から付けるもの)
static LIST_NUMBER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[0-9]+\.(?: |$)").expect("固定の正規表現"));
// 続く空白
static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").expect("固定の正規表現"));
static ANY_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]*>").expect("固定の正規表現"));
// ブロックの要素の開きと閉じのタグ
static BLOCK_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"</?(?:p|table|blockquote|ul|ol|hr|h[1-6])(?: [^>]*)?>").expect("固定の正規表現")
});
// 内容の頭に並ぶ、ブロックの要素の開きのタグ
static OPENING_TAGS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:\s*<(?:p|blockquote|ul|ol|li|h[1-6])(?: [^>]*)?>)*\s*")
        .expect("固定の正規表現")
});
static DESTINATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#" (?:href|src)="([^"]*)""#).expect("固定の正規表現"));
// 要素の、原文の行の範囲
const LINES: &str = " data-lines=\"";
static DATA_LINES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#" data-lines="[0-9]+,[0-9]+""#).expect("固定の正規表現"));

/// 操作のねらい (確かめで、変わってよいとする所)
#[derive(Default)]
pub(super) struct Expectation {
    /// 名前を変えたノード (書き換える前の id)。名前は比べず、印とタスクの状態が変わらないことを見る
    pub(super) renamed: Option<u32>,
    /// 名前を変えたノードの、印の行から始まっていたブロックを、名前の行の下に残したか
    pub(super) keeps_block: bool,
    /// 消したノード (書き換える前の id)。配下ごと、書き換えたあとのノードと対応しない
    pub(super) removed: Vec<u32>,
    /// 書いたノード (足したノードか、動かしたノード)
    pub(super) placed: Option<Placed>,
    /// 差し替えの行の写しでは決まらない、1 行目の行 (書き換える前の id と、書き換えたあとの行)。1 行を 2 行に分けたとき、
    /// 外側の印が下の行か新しい行に移ったとき
    pub(super) starts: Vec<(u32, u32)>,
    /// 中身は同じで、名前だけが中身から決まり直すノード (書き換える前の id)
    pub(super) named: Vec<u32>,
    /// 詳細を書いたか外したノード (書き換える前の id)。詳細は比べない
    pub(super) detailed: Option<u32>,
    /// 詳細を外したノード (書き換える前の id)。ほかに中身がなければ、図に出なくなることがある
    pub(super) without_details: Option<u32>,
    /// 行の終わりの印を書いたか外したノード (書き換える前の id)。印は比べない
    pub(super) marked: Vec<u32>,
    /// タスクの記号を書いたか外したノード (書き換える前の id)。名前も印も中身も比べない (呼ぶ側が確かめる)
    pub(super) toggled: Vec<u32>,
    /// 行の終わりの印を外すか。印だけの見出しは、印がなくなると図に出なくなることがある
    pub(super) removes_marks: bool,
}

/// 書いたノードのねらい
pub(super) struct Placed {
    /// 書き換えたあとの原文での 1 行目の行
    pub(super) line: u32,
    /// 書いた行の数 (配下を含む)
    pub(super) count: u32,
    /// 項目で書いたときの、行の中の印の始まり (バイトの位置)。同じ行に並ぶほかの項目と見分ける
    pub(super) start: Option<u32>,
    /// 親 (書き換える前の id)
    pub(super) parent: u32,
    pub(super) node: PlacedNode,
}

/// 書いたノードの中身のねらい
pub(super) enum PlacedNode {
    /// 足したノード。未着手のタスクの記号を書いたか
    Added { task: bool },
    /// 動かしたノード (書き換える前の id)
    Moved {
        id: u32,
        tag: BlockTag,
        /// 番号付きの項目で書いたか
        numbered: bool,
        /// 書いた形を決めた見出し (動かしたノード自身と、図に出さないものも)
        headings: Vec<MovedHeading>,
        /// 名前の HTML を Markdown に直して書いたか
        raised: bool,
    },
}

/// 動かした部分の中の見出し 1 つの、書いた形
#[derive(Debug, Clone, PartialEq)]
pub(super) struct MovedHeading {
    pub(super) id: ItemId,
    /// 書いた行の何番目か
    pub(super) line: u32,
    /// 見出しの段か、項目
    pub(super) tag: BlockTag,
}

/// 書き換える前のノードから書き換えたあとのノードへの対応 (id から id へ)。消したノードと配下と、図に出なくなったノードは対応を持たない
pub(super) struct Correspondence {
    // 添字は書き換える前の id - 1
    ids: Vec<Option<u32>>,
    // 図に出なくなったノードの代わりに選ぶノード (最初の子、なければいちばん近い、図に残る親)。添字は ids と同じ
    stand_ins: Vec<Option<u32>>,
    /// 書いたノード (足したか動かしたもの) の、書き換えたあとの id
    pub(super) placed: Option<u32>,
}

impl Correspondence {
    /// ノードが 1 つだけの原文どうしの対応
    pub(super) fn of_only_node() -> Self {
        Self::of_same_nodes(1)
    }

    /// ノードの数も並びも同じ原文どうしの対応
    pub(super) fn of_same_nodes(count: u32) -> Self {
        Correspondence {
            ids: (1..=count).map(Some).collect(),
            stand_ins: vec![None; count as usize],
            placed: None,
        }
    }

    /// 書き換える前の id のノードに対応する、書き換えたあとのノードの id
    pub(super) fn new_id(&self, old: u32) -> Option<u32> {
        let index = (old as usize).checked_sub(1)?;
        self.ids.get(index).copied().flatten()
    }

    /// 書き換えたあとの id から、書き換える前の id への対応
    pub(super) fn old_ids(&self) -> HashMap<u32, u32> {
        let ids = (1..).zip(&self.ids);
        ids.filter_map(|(old, new)| Some(((*new)?, old))).collect()
    }

    /// 書き換える前の id のノードを選び直すときのノード。図に出なくなっていれば、代わりのノード
    pub(super) fn selectable(&self, old: u32) -> Option<u32> {
        let index = (old as usize).checked_sub(1)?;
        self.new_id(old)
            .or_else(|| self.stand_ins.get(index).copied().flatten())
    }

    /// この対応のあとに next (書き換えたあとの原文を、さらに書き換えた対応) を重ねた対応。書いたノードは next のもの
    pub(super) fn then(&self, next: &Correspondence) -> Correspondence {
        Correspondence {
            ids: self
                .ids
                .iter()
                .map(|id| id.and_then(|id| next.new_id(id)))
                .collect(),
            stand_ins: (1..)
                .zip(&self.ids)
                .map(|(old, _)| self.selectable(old).and_then(|id| next.selectable(id)))
                .collect(),
            placed: next.placed,
        }
    }
}

/// 書き換える前の行が、書き換えたあとの何行目か。差し替えで消えた行は None。
/// 差し替えた範囲の行は、差し替えたあとの同じ位置の行に写す (その位置に行がなければ None)
pub(super) fn map_line(splices: &[LineSplice], line: u32) -> Option<u32> {
    let mut shift: i64 = 0;
    for splice in splices {
        let start = splice.start;
        if line < start {
            break;
        }
        let offset = line - start;
        if offset < splice.delete_count {
            let inserted = u32::try_from(splice.lines.len()).ok()?;
            if offset >= inserted {
                return None;
            }
            return u32::try_from(i64::from(line) + shift).ok();
        }
        shift += splice.lines.len() as i64 - i64::from(splice.delete_count);
    }
    u32::try_from(i64::from(line) + shift).ok()
}

// 差し替えの列で行をいくつも写すときの表 (1 行ずつの答えは map_line と同じ)。列は start の昇順で重ならないので、
// 行の入りうる差し替えは、start がその行以前の最後のものだけ
pub(super) struct LineMap<'s> {
    splices: &'s [LineSplice],
    // 差し替えごとの、それより前の差し替えでずれた行数。末尾は全部の差し替えのあとのずれ
    shifts: Vec<i64>,
}

impl<'s> LineMap<'s> {
    pub(super) fn new(splices: &'s [LineSplice]) -> LineMap<'s> {
        let mut shifts = Vec::with_capacity(splices.len() + 1);
        let mut shift = 0;
        shifts.push(shift);
        for splice in splices {
            shift += splice.lines.len() as i64 - i64::from(splice.delete_count);
            shifts.push(shift);
        }
        LineMap { splices, shifts }
    }

    pub(super) fn get(&self, line: u32) -> Option<u32> {
        let after = self.splices.partition_point(|splice| splice.start <= line);
        let shifted = |index: usize| {
            let shift = self.shifts.get(index).copied().unwrap_or(0);
            u32::try_from(i64::from(line) + shift).ok()
        };
        let last = after.checked_sub(1).and_then(|index| {
            let splice = self.splices.get(index)?;
            Some((index, line - splice.start, splice))
        });
        match last {
            Some((index, offset, splice)) if offset < splice.delete_count => {
                if offset as usize >= splice.lines.len() {
                    return None;
                }
                shifted(index)
            }
            _ => shifted(after),
        }
    }
}

// 期待する木のノードが何か
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Origin {
    // 名前も行もない最上位 (行を持たないルートは、これになる)
    Top,
    Node(u32),
    Wrapper(u32),
    // 最初の見出しより前に書いてあったもの (並びの添字)
    SetAside(u32),
    Added,
}

// 期待する木のノード。並びは文書の順 (親が子より前にある)
struct Expected {
    origin: Origin,
    // 包みを外す前の親と子
    parent: usize,
    written: Vec<usize>,
    children: Vec<usize>,
    can_wrap: bool,
    empty: bool,
    wraps: bool,
}

impl Branch for Expected {
    fn children(&self) -> &[usize] {
        &self.children
    }

    fn children_mut(&mut self) -> &mut Vec<usize> {
        &mut self.children
    }

    fn can_wrap(&self) -> bool {
        self.can_wrap
    }

    fn is_empty(&self) -> bool {
        self.empty
    }
}

const TOP: usize = 0;

// 操作のあとに期待する木
struct ExpectedTree {
    nodes: Vec<Expected>,
    root: usize,
    // 図に出るノードの、図での親 (ルートは None)。図に出ないノードは外側が None
    shown: Vec<Option<Option<usize>>>,
    // 書いたノードと配下
    placed: Option<Range<usize>>,
    // 書き換える前のノード (id - 1) の添字。木にないものは None
    index_of: Vec<Option<usize>>,
}

// 書き換える前の原文に書いたとおりの親と子
struct WrittenTree<'b> {
    before: &'b ParsedSource<'b>,
    expectation: &'b Expectation,
    top: Vec<Origin>,
    under_nodes: Vec<Vec<Origin>>,
    under_wrappers: Vec<Vec<Origin>>,
}

impl<'b> WrittenTree<'b> {
    // 操作のあとに残るものと書いたものを、書いたとおりの親の下に並べる
    fn of(before: &'b ParsedSource<'b>, expectation: &'b Expectation) -> Self {
        let mut tree = WrittenTree {
            before,
            expectation,
            top: Vec::new(),
            under_nodes: vec![Vec::new(); before.parsed.nodes.len()],
            under_wrappers: vec![Vec::new(); before.wrappers.len()],
        };
        let leaving = Leaving::of(before, &expectation.removed);
        let moved = tree.moved();
        for id in written_order(before) {
            let origin = match id {
                ItemId::Node(id) => Origin::Node(id),
                ItemId::Wrapper(index) => Origin::Wrapper(index),
            };
            let holder = match id {
                ItemId::Node(id) => before.node(id).and_then(|node| node.parent),
                ItemId::Wrapper(index) => {
                    let wrapper = before.wrappers.get(index as usize);
                    wrapper.and_then(|wrapper| wrapper.node)
                }
            };
            if leaving.has(id) {
                // 動かしたノードの中のものは、動かした先に同じ形で並ぶ
                let moves = moved.is_some_and(|moved| {
                    holder
                        .and_then(|holder| before.node(holder))
                        .is_some_and(|holder| before.is_within(holder, moved))
                });
                if !moves || tree.is_absorbed(id) {
                    continue;
                }
            }
            tree.attach(id, holder, origin);
        }
        if let Some(placed) = &expectation.placed {
            let origin = match placed.node {
                PlacedNode::Added { .. } => Origin::Added,
                PlacedNode::Moved { id, .. } => Origin::Node(id),
            };
            tree.under(Some(placed.parent)).push(origin);
        }
        if tree.top.is_empty() {
            tree.top = (0..)
                .zip(before.before_heading.iter())
                .filter(|(_, aside)| aside.node.parent == Some(0))
                .map(|(index, _)| Origin::SetAside(index))
                .collect();
        }
        tree
    }

    fn moved(&self) -> Option<u32> {
        match self.expectation.placed.as_ref()?.node {
            PlacedNode::Moved { id, .. } => Some(id),
            PlacedNode::Added { .. } => None,
        }
    }

    fn attach(&mut self, id: ItemId, holder: Option<u32>, origin: Origin) {
        let wrapper = match id {
            ItemId::Node(id) => self.before.wrapper_of(id),
            ItemId::Wrapper(index) => {
                let wrapper = self.before.wrappers.get(index as usize);
                wrapper.and_then(|wrapper| wrapper.parent)
            }
        };
        let siblings = match wrapper {
            Some(index) => self.under_wrappers.get_mut(index as usize),
            None => Some(self.under(holder)),
        };
        if let Some(siblings) = siblings {
            siblings.push(origin);
        }
    }

    // ノードのすぐ下 (行を持たないルートなら最上位)
    fn under(&mut self, node: Option<u32>) -> &mut Vec<Origin> {
        let lined = node
            .and_then(|id| self.before.node(id))
            .filter(|node| node.lines.is_some())
            .map(|node| node.id as usize - 1);
        match lined.and_then(|index| self.under_nodes.get_mut(index)) {
            Some(children) => children,
            None => &mut self.top,
        }
    }

    // 項目に書き直した見出しの下の表、コード、画像で、その項目の中身になるか
    fn is_absorbed(&self, id: ItemId) -> bool {
        let ItemId::Node(id) = id else {
            return false;
        };
        let Some(node) = self.before.node(id) else {
            return false;
        };
        let owner = match self.before.wrapper_of(id) {
            Some(index) => Some(ItemId::Wrapper(index)),
            None => node.parent.map(ItemId::Node),
        };
        self.before.kind_of(node) == NodeKind::Block
            && owner
                .and_then(|owner| self.moved_heading(owner))
                .is_some_and(|heading| heading.tag == BlockTag::Li)
    }

    fn moved_heading(&self, id: ItemId) -> Option<&'b MovedHeading> {
        match &self.expectation.placed.as_ref()?.node {
            PlacedNode::Moved { headings, .. } => headings.iter().find(|heading| heading.id == id),
            PlacedNode::Added { .. } => None,
        }
    }

    fn children(&self, origin: Origin) -> Vec<Origin> {
        let children = match origin {
            Origin::Top => Some(&self.top),
            Origin::Node(id) => self.under_nodes.get(id as usize - 1),
            Origin::Wrapper(index) => self.under_wrappers.get(index as usize),
            Origin::SetAside(index) => {
                return (0..)
                    .zip(self.before.before_heading.iter())
                    .skip(index as usize + 1)
                    .take_while(|(_, aside)| aside.node.parent > Some(index))
                    .filter(|(_, aside)| aside.node.parent == Some(index + 1))
                    .map(|(index, _)| Origin::SetAside(index))
                    .collect();
            }
            Origin::Added => None,
        };
        children.cloned().unwrap_or_default()
    }

    // 動かしていない見出しで、間にあったものがなくなって、下の引用がすぐ下に来て、詳細に読まれるようになったか
    fn gains_details(&self, after: &ParsedSource<'_>, lines: &LineMap<'_>, id: ItemId) -> bool {
        let start = match id {
            ItemId::Node(id) => self.before.node(id).and_then(start_line),
            ItemId::Wrapper(index) => (self.before.wrappers.get(index as usize))
                .filter(|wrapper| wrapper.level.is_some())
                .and_then(|wrapper| wrapper.lines.as_ref())
                .map(|lines| lines.start),
        };
        start
            .and_then(|start| lines.get(start))
            .and_then(|line| after.node_at(line, None))
            .is_some_and(|node| node.details.is_some() && after.kind_of(node) == NodeKind::Heading)
    }

    // 子があれば図に出さない包みになるか、図に書くものがないか。足したノードは、名前を空のまま足したときも図に出ることを求める
    fn emptiness(
        &self,
        after: &ParsedSource<'_>,
        lines: &LineMap<'_>,
        origin: Origin,
    ) -> (bool, bool) {
        // 名前のない見出しを項目に書き直すと、見出しの下で図に出ていなかった段落が中身になることがあるので、読み直した木で決める
        let is_hidden = |heading: &MovedHeading| {
            let placed = self.expectation.placed.as_ref();
            placed.is_none_or(|placed| after.node_at(placed.line + heading.line, None).is_none())
        };
        match origin {
            Origin::Top | Origin::Added => (false, false),
            Origin::Wrapper(index) => match self.moved_heading(ItemId::Wrapper(index)) {
                Some(heading) if heading.tag == BlockTag::Li => {
                    let hidden = is_hidden(heading);
                    (hidden, hidden)
                }
                _ => {
                    let can_wrap = !self.gains_details(after, lines, ItemId::Wrapper(index));
                    (can_wrap, true)
                }
            },
            Origin::SetAside(index) => (self.before.before_heading.get(index as usize))
                .map_or((false, false), |aside| {
                    (aside.head.wraps, aside.node.html.is_empty())
                }),
            Origin::Node(id) => {
                let Some(node) = self.before.node(id) else {
                    return (false, false);
                };
                let head = self.before.head_of(node);
                let is_item = self.before.kind_of(node) == NodeKind::Item;
                let renamed = self.expectation.renamed == Some(id);
                if self.expectation.without_details == Some(id) {
                    let content = self.before.html_without_details(node);
                    let text = match self.before.list_number(node) {
                        Some(_) => LIST_NUMBER.replace(content, "").into_owned(),
                        None => content.to_string(),
                    };
                    let can_wrap = is_only_comments(&text) && (is_item || !has_marks(node));
                    return (can_wrap, content.is_empty());
                }
                if let Some(heading) = self.moved_heading(ItemId::Node(id))
                    && heading.tag == BlockTag::Li
                {
                    let hidden = head.hollow && is_hidden(heading);
                    return (hidden, hidden);
                }
                if is_item
                    && let Some(PlacedNode::Moved {
                        id: moved,
                        tag,
                        numbered,
                        ..
                    }) = self.expectation.placed.as_ref().map(|placed| &placed.node)
                    && *moved == id
                {
                    let content = match self.before.list_number(node) {
                        Some(_) => LIST_NUMBER.replace(&node.html, "").into_owned(),
                        None => node.html.clone(),
                    };
                    let can_wrap = head.hollow && (*tag == BlockTag::Li || !has_marks(node));
                    return (can_wrap, content.is_empty() && !numbered);
                }
                let lost_marks = || {
                    self.expectation.removes_marks
                        && head.hollow
                        && !is_item
                        && start_line(node)
                            .and_then(|line| lines.get(line))
                            .is_some_and(|line| after.node_at(line, None).is_none())
                };
                let can_wrap = (head.wraps || lost_marks())
                    && !renamed
                    && !self.gains_details(after, lines, ItemId::Node(id));
                (can_wrap, node.html.is_empty())
            }
        }
    }
}

// ノードと、図に出さない包みと空の子を、文書の順に
fn written_order(read: &ParsedSource<'_>) -> Vec<ItemId> {
    let place = |lines: Option<&LineRange>, marker: Option<Marker>| {
        (
            lines.map_or(0, |lines| lines.start),
            marker.map_or(0, |marker| marker.start),
        )
    };
    let mut nodes = read
        .parsed
        .nodes
        .iter()
        .filter(|node| node.lines.is_some())
        .peekable();
    let mut order = Vec::with_capacity(read.parsed.nodes.len() + read.wrappers.len());
    for (index, wrapper) in (0..).zip(read.wrappers.iter()) {
        let own = place(wrapper.lines.as_ref(), wrapper.marker);
        while let Some(node) =
            nodes.next_if(|node| place(node.lines.as_ref(), read.head_of(node).marker) < own)
        {
            order.push(ItemId::Node(node.id));
        }
        order.push(ItemId::Wrapper(index));
    }
    order.extend(nodes.map(|node| ItemId::Node(node.id)));
    order
}

// ノードごとの、外側にある項目の数 (図に出ないものも数える)
fn item_depths(read: &ParsedSource<'_>) -> Vec<usize> {
    let mut nodes = vec![0; read.parsed.nodes.len()];
    let mut wrappers = vec![0; read.wrappers.len()];
    for id in written_order(read) {
        let holder = read.holder_of(id).map(|holder| match holder {
            ItemId::Node(id) => nodes.get(id as usize - 1),
            ItemId::Wrapper(index) => wrappers.get(index as usize),
        });
        let depth = holder.map_or(0, |depth: Option<&usize>| {
            depth.map_or(0, |depth| depth + 1)
        });
        let slot = match id {
            ItemId::Node(id) => nodes.get_mut(id as usize - 1),
            ItemId::Wrapper(index) => wrappers.get_mut(index as usize),
        };
        if let Some(slot) = slot {
            *slot = depth;
        }
    }
    nodes
}

fn has_marks(node: &OutlineNode) -> bool {
    !(node.tags.is_empty() && node.groups.is_empty())
        || node.ref_id.is_some()
        || node.fold_hint != 0.0
}

impl ExpectedTree {
    fn of(
        before: &ParsedSource<'_>,
        after: &ParsedSource<'_>,
        lines: &LineMap<'_>,
        expectation: &Expectation,
    ) -> Self {
        let written = WrittenTree::of(before, expectation);
        let mut nodes: Vec<Expected> = Vec::with_capacity(before.parsed.nodes.len() + 2);
        let mut index_of = vec![None; before.parsed.nodes.len()];
        let mut placed = None;
        let mut stack = vec![(Origin::Top, TOP)];
        while let Some((origin, parent)) = stack.pop() {
            let index = nodes.len();
            let (can_wrap, empty) = written.emptiness(after, lines, origin);
            nodes.push(Expected {
                origin,
                parent,
                written: Vec::new(),
                children: Vec::new(),
                can_wrap,
                empty,
                wraps: false,
            });
            if index != TOP
                && let Some(parent) = nodes.get_mut(parent)
            {
                parent.children.push(index);
            }
            if let Origin::Node(id) = origin
                && let Some(slot) = index_of.get_mut(id as usize - 1)
            {
                *slot = Some(index);
            }
            let is_placed = origin == Origin::Added
                || matches!(origin, Origin::Node(id) if written.moved() == Some(id));
            if is_placed {
                placed = Some(index);
            }
            let children = written.children(origin);
            stack.extend(children.into_iter().rev().map(|child| (child, index)));
        }
        if let Some(root) = before.parsed.nodes.first()
            && root.lines.is_none()
            && let Some(slot) = index_of.first_mut()
        {
            *slot = Some(TOP);
        }
        // 書いたノードと配下は、並びの中で続いている
        let placed = placed.map(|start| {
            let end = (start + 1..nodes.len())
                .find(|&index| nodes.get(index).is_none_or(|node| node.parent < start))
                .unwrap_or(nodes.len());
            start..end
        });
        for node in &mut nodes {
            node.written.clone_from(&node.children);
            node.wraps = is_wrapper(node);
        }
        lift_children(&mut nodes, |node| node.wraps);
        let root = root_of(&nodes, TOP);
        let mut shown = vec![None; nodes.len()];
        let mut stack = vec![(root, None)];
        while let Some((index, parent)) = stack.pop() {
            if let Some(slot) = shown.get_mut(index) {
                *slot = Some(parent);
            }
            if blank_only_child(&nodes, index).is_none()
                && let Some(node) = nodes.get(index)
            {
                stack.extend(node.children.iter().map(|&child| (child, Some(index))));
            }
        }
        ExpectedTree {
            nodes,
            root,
            shown,
            placed,
            index_of,
        }
    }

    fn is_shown(&self, index: usize) -> bool {
        self.shown.get(index).is_some_and(Option::is_some)
    }

    // 書き換える前のノードの添字
    fn index_of(&self, node: &OutlineNode) -> Option<usize> {
        self.index_of.get(node.id as usize - 1).copied().flatten()
    }

    // 図に出なくなったノードの代わりに選ぶもの
    fn stand_in(&self, before: &ParsedSource<'_>, node: &OutlineNode) -> Option<usize> {
        // 消えたノードは、残っているいちばん近い親から探す
        let mut index = before
            .around(node)
            .find_map(|visited| self.index_of(visited))
            .unwrap_or(TOP);
        let mut stack = if self.index_of(node).is_some() {
            vec![index]
        } else {
            Vec::new()
        };
        while let Some(at) = stack.pop() {
            if self.is_shown(at) && at != TOP {
                return Some(at);
            }
            stack.extend(self.nodes.get(at)?.written.iter().rev());
        }
        while index != TOP {
            if self.is_shown(index) {
                return Some(index);
            }
            index = self.nodes.get(index)?.parent;
        }
        Some(self.root)
    }
}

/// 書き換えたあとの原文が、操作のねらいどおりの形に読まれるか。読まれれば、書き換える前と後のノードの対応
pub(super) fn keeps_structure(
    before: &ParsedSource<'_>,
    after: &ParsedSource<'_>,
    splices: &[LineSplice],
    expectation: &Expectation,
) -> Option<Correspondence> {
    let (old_nodes, new_nodes) = (&before.parsed.nodes, &after.parsed.nodes);
    let lines = LineMap::new(splices);
    let tree = ExpectedTree::of(before, after, &lines, expectation);
    let placed_index = tree.placed.as_ref().map(|placed| placed.start);
    // 行を持たないルートは、期待する木のルートが最上位のままのときだけある
    let unlined = |nodes: &[OutlineNode]| {
        nodes
            .first()
            .is_some_and(|root| root.parent.is_none() && root.lines.is_none())
    };
    if unlined(new_nodes) != (tree.root == TOP) {
        return None;
    }
    if let Some(Placed {
        node: PlacedNode::Added { .. },
        ..
    }) = &expectation.placed
        && placed_index == Some(tree.root)
        && old_nodes
            .iter()
            .any(|root| !comparable_name(before, root).is_empty())
    {
        // 名前も子もないルートに足した項目は、ルートに置き換わる。ルートが名前 (frontmatter の title) を持っていれば、
        // その名前が図から消えるので認めない
        return None;
    }
    // 書いた行から始まるノード。1 行目に並ぶ外側の項目は、書いたものではない
    let is_written = |node: &OutlineNode| {
        expectation.placed.as_ref().is_some_and(|placed| {
            let start = after.head_of(node).marker.map(|marker| marker.start);
            start_line(node).is_some_and(|line| {
                (placed.line..placed.line + placed.count).contains(&line)
                    && (line > placed.line || start >= placed.start)
            })
        })
    };
    let (new_placed, new_kept): (Vec<&OutlineNode>, Vec<&OutlineNode>) = new_nodes
        .iter()
        .filter(|node| node.lines.is_some())
        .partition(|node| is_written(node));
    let is_placed = |index: usize| {
        let placed = tree.placed.as_ref();
        placed.is_some_and(|placed| placed.contains(&index))
    };
    let (old_placed, old_kept): (Vec<usize>, Vec<usize>) = (TOP + 1..tree.nodes.len())
        .filter(|index| tree.is_shown(*index))
        .partition(|index| is_placed(*index));
    if old_kept.len() != new_kept.len() || old_placed.len() != new_placed.len() {
        return None;
    }
    // 期待する木の添字 → 書き換えたあとの id
    let mut new_ids: Vec<Option<u32>> = vec![None; tree.nodes.len()];
    let pairs = || {
        let kept = old_kept.iter().copied().zip(new_kept.iter().copied());
        kept.chain(old_placed.iter().copied().zip(new_placed.iter().copied()))
    };
    for (index, node) in pairs() {
        if let Some(slot) = new_ids.get_mut(index) {
            *slot = Some(node.id);
        }
    }
    if tree.root == TOP
        && let Some(slot) = new_ids.get_mut(TOP)
    {
        *slot = Some(1);
    }
    let new_id = |index: usize| new_ids.get(index).copied().flatten();
    let same_parents =
        pairs().all(
            |(index, node)| match tree.shown.get(index).copied().flatten() {
                Some(None) => node.parent.is_none(),
                Some(Some(parent)) => node.parent.is_some() && node.parent == new_id(parent),
                None => false,
            },
        );
    if !same_parents {
        return None;
    }
    let comparison = Comparison {
        before,
        after,
        expectation,
        lines,
        starts: expectation.starts.iter().copied().collect(),
        named: expectation.named.iter().copied().collect(),
        marked: expectation.marked.iter().copied().collect(),
        toggled: expectation.toggled.iter().copied().collect(),
        depths: (!(before.wrappers.is_empty() && after.wrappers.is_empty()))
            .then(|| (item_depths(before), item_depths(after))),
    };
    let origin_of = |index: usize| tree.nodes.get(index).map(|node| node.origin);
    let new_id_of = |old: u32| {
        let old = before.node(old)?;
        after.node(tree.index_of(old).and_then(new_id)?)
    };
    let kept_ok = old_kept.iter().zip(&new_kept).all(|(index, node)| {
        origin_of(*index).is_some_and(|origin| comparison.keeps(origin, node))
    });
    // 行を持たないルートの名前は frontmatter の title なので、名前を変えたとき以外は変わらない
    let root_ok = !(unlined(old_nodes) && unlined(new_nodes))
        || expectation.renamed == Some(1)
        || old_nodes.first().map(|root| &root.ref_text)
            == new_nodes.first().map(|root| &root.ref_text);
    let placed_ok = old_placed.iter().zip(&new_placed).all(|(index, node)| {
        origin_of(*index).is_some_and(|origin| comparison.places(origin, node))
    });
    if !(kept_ok && root_ok && placed_ok && comparison.keeps_leaves(new_id_of)) {
        return None;
    }
    Some(Correspondence {
        ids: old_nodes
            .iter()
            .map(|node| tree.index_of(node).and_then(new_id))
            .collect(),
        stand_ins: old_nodes
            .iter()
            .map(|node| tree.stand_in(before, node).and_then(new_id))
            .collect(),
        placed: placed_index.and_then(new_id),
    })
}

/// 書き方だけを直した原文 after が、before と同じ文書に読まれるか: ノードの並び、親、種類、番号を含めた名前、印、本文、詳細と、
/// 図に出ないものと、字を持つブロックが、行の位置のほか全部同じ
pub(super) fn reads_the_same(before: &ParsedSource<'_>, after: &ParsedSource<'_>) -> bool {
    let (old_nodes, new_nodes) = (&before.parsed.nodes, &after.parsed.nodes);
    let same_node = |old: &OutlineNode, new: &OutlineNode| {
        old.parent == new.parent
            && before.tag_of(old) == after.tag_of(new)
            && old.ref_text == new.ref_text
            && old.fold_hint == new.fold_hint
            && same_marks(old, new)
            && (before.details_of(old).is_some() == after.details_of(new).is_some()
                || !(has_quoted_text(before, old) || has_quoted_text(after, new)))
            && keeps_details(old, new, false)
            && (same_html(&old.html, &new.html) || text_of(before, old) == text_of(after, new))
    };
    let looks = |read: &ParsedSource<'_>| -> Vec<LeafLook> {
        let leaves = read.leaves.iter().filter(|leaf| !is_divider(leaf));
        leaves.map(look_of).collect()
    };
    let same_wrappers = before.wrappers.len() == after.wrappers.len()
        && (before.wrappers.iter().zip(after.wrappers.iter())).all(|(old, new)| {
            old.parent == new.parent && old.node == new.node && old.level == new.level
        });
    let same_asides = before.before_heading.len() == after.before_heading.len()
        && (before
            .before_heading
            .iter()
            .zip(after.before_heading.iter()))
        .all(|(old, new)| {
            old.tag == new.tag
                && old.node.parent == new.node.parent
                && old.node.ref_text == new.node.ref_text
        });
    old_nodes.len() == new_nodes.len()
        && same_wrappers
        && same_asides
        && (old_nodes.iter().zip(new_nodes)).all(|(old, new)| same_node(old, new))
        && looks(before) == looks(after)
        && item_depths(before) == item_depths(after)
}

// 詳細になる引用に、参照の定義のほかのものがあるか
fn has_quoted_text(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    let quotes = read
        .editable_quotes_of(node)
        .iter()
        .chain(read.detail_ranges(node));
    quotes.into_iter().any(|lines| {
        let mut leaves = read.leaves.iter();
        leaves.any(|leaf| (lines.start..lines.end).contains(&leaf.lines.start))
    })
}

// 字を持つブロックの、行の位置のほか
type LeafLook = (LeafKind, u32, String, Option<String>);

fn look_of(leaf: &Leaf) -> LeafLook {
    (leaf.kind, leaf.depth, leaf.text.clone(), leaf.prose.clone())
}

// 並んだ 2 つのブロックを分けるために書くコメントか
fn is_divider(leaf: &Leaf) -> bool {
    leaf.kind == LeafKind::Html && leaf.text.trim() == EMPTY_COMMENT
}

// 期待する木のノードと、読み直した木のノードの比べ方
struct Comparison<'c> {
    before: &'c ParsedSource<'c>,
    after: &'c ParsedSource<'c>,
    expectation: &'c Expectation,
    lines: LineMap<'c>,
    starts: HashMap<u32, u32>,
    named: HashSet<u32>,
    marked: HashSet<u32>,
    toggled: HashSet<u32>,
    // 書き換える前と後の、ノードごとの外側の項目の数。図に出ない項目がどちらにもなければ、図の親で決まるので None
    depths: Option<(Vec<usize>, Vec<usize>)>,
}

impl Comparison<'_> {
    // 触らないノードが、同じノードに読まれるか
    fn keeps(&self, origin: Origin, new: &OutlineNode) -> bool {
        let tag = self.after.tag_of(new);
        let starts_at =
            |line: Option<u32>| line.and_then(|line| self.lines.get(line)) == start_line(new);
        match origin {
            Origin::Top | Origin::Added => false,
            Origin::Node(id) => self.before.node(id).is_some_and(|old| {
                let start = self.starts.get(&id).copied();
                // 題が名前のルートは、詳細を外して空になると、中の空の項目に替わる
                let is_emptied = self.expectation.without_details == Some(id)
                    && old.parent.is_none()
                    && new.parent.is_none()
                    && is_titled(self.before, old)
                    && is_titled(self.after, new);
                let is_placed = || {
                    start.map_or_else(
                        || starts_at(start_line(old)),
                        |line| start_line(new) == Some(line),
                    ) && self.keeps_depth(old, new)
                };
                self.before.tag_of(old) == tag
                    && if is_placed() {
                        self.keeps_body(old, new)
                    } else {
                        is_emptied && self.keeps_title(old, new)
                    }
            }),
            // 兄弟ができて図に出た、空の項目か見出し
            Origin::Wrapper(index) => self.before.wrappers.get(index as usize).is_some_and(|old| {
                tag == Some(old.level.map_or(BlockTag::Li, BlockTag::Heading))
                    && new.ref_text.is_empty()
                    && is_only_comments(self.after.html_without_details(new))
                    && starts_at(old.lines.as_ref().map(|lines| lines.start))
            }),
            Origin::SetAside(index) => {
                let old = self.before.before_heading.get(index as usize);
                old.is_some_and(|old| {
                    let name = without_number(&old.node.ref_text, old.list_number.is_some());
                    tag == old.tag
                        && starts_at(start_line(&old.node))
                        && (name.is_empty() || name == comparable_name(self.after, new))
                })
            }
        }
    }

    // 題が名前のルートが別の項目に替わったとき、題のほかに何も出ていないままか。印は、替わった先の項目のものになる
    fn keeps_title(&self, old: &OutlineNode, new: &OutlineNode) -> bool {
        let plain = |read: &ParsedSource<'_>, node: &OutlineNode| {
            words_of(read, node, read.html_without_details(node))
        };
        same_name(self.before, old, self.after, new)
            && plain(self.before, old) == plain(self.after, new)
    }

    // 図に出ない項目の中へ入ったか、外へ出ていないか (図の親には表れない)
    fn keeps_depth(&self, old: &OutlineNode, new: &OutlineNode) -> bool {
        self.depths.as_ref().is_none_or(|(before, after)| {
            before.get(old.id as usize - 1) == after.get(new.id as usize - 1)
        })
    }

    // 触らないノードの印と中身が変わらないか。操作が書き換えたノードは、書き換えた所のほかが変わらないか
    fn keeps_body(&self, old: &OutlineNode, new: &OutlineNode) -> bool {
        let (before, after) = (self.before, self.after);
        // 折りたたみのコメントは名前の入力に出るので、名前の変更でだけ変わる
        if self.expectation.renamed != Some(old.id) && old.fold_hint != new.fold_hint {
            return false;
        }
        if self.toggled.contains(&old.id) {
            return true;
        }
        let state = |node: &OutlineNode| node.task.as_ref().map(|task| task.state);
        if !self.marked.contains(&old.id) && !same_marks(old, new) || state(old) != state(new) {
            return false;
        }
        if self.expectation.renamed == Some(old.id) {
            return self.keeps_below_name(old, new);
        }
        let is_read = before.parsed.extracted && after.parsed.extracted;
        if is_read && self.expectation.detailed != Some(old.id) && old.milestone != new.milestone {
            return false;
        }
        let same_name =
            || same_name(before, old, after, new) || self.changes_name_by_blanks(old, new);
        if self.expectation.detailed == Some(old.id) {
            let plain = |read: &ParsedSource<'_>, node: &OutlineNode| {
                words_of(read, node, read.html_without_details(node))
            };
            // 1 行目に何もない項目の詳細を外すと、次の段落が名前になる
            let gains_name = self.expectation.without_details == Some(old.id)
                && before.head_of(old).name_line.is_none();
            // 見えない字だけの名前は、詳細があるかで、題が中身にも出るかが変わる
            let is_only_title = |read: &ParsedSource<'_>, node: &OutlineNode| {
                let html = read.html_without_details(node).trim_start_matches('\n');
                words(below_first_line(html)).is_empty()
            };
            let shows_title = || {
                (is_titled(before, old) || is_titled(after, new))
                    && (plain(before, old).is_empty() || plain(after, new).is_empty())
                    && is_only_title(before, old)
                    && is_only_title(after, new)
            };
            return (same_name() || gains_name)
                && (plain(before, old) == plain(after, new) || shows_title());
        }
        if self.named.contains(&old.id) {
            return text_of(before, old) == text_of(after, new);
        }
        same_name()
            && (is_titled(before, old)
                || is_titled(after, new)
                || same_html(content_of(before, old), content_of(after, new))
                || text_of(before, old) == text_of(after, new)
                || self.gains_details(old, new))
    }

    // 名前の段落より前に、コメント、区切り線、字のない見出しなどがある項目は、リストに空行があるかで、名前になる字が変わる (空行がなければ、
    // 段落のすぐ下の HTML の字も名前に続く)。字が同じで、名前だけがそう変わったか。名前を指す参照があれば、切れるので認めない
    fn changes_name_by_blanks(&self, old: &OutlineNode, new: &OutlineNode) -> bool {
        self.before.head_of(old).name_line.is_none()
            && (old.ref_text.is_empty()
                || new.ref_text.is_empty()
                || is_name_above_html(self.after, new))
            && text_of(self.before, old) == text_of(self.after, new)
            && !has_references(self.before)
    }

    // 見出しの下の、図に出ていなかった引用が、間にあったものがなくなって、見出しの詳細に読まれるようになったか
    fn gains_details(&self, old: &OutlineNode, new: &OutlineNode) -> bool {
        let plain = |read: &ParsedSource<'_>, node: &OutlineNode| {
            words_of(read, node, read.html_without_details(node))
        };
        self.before.kind_of(old) == NodeKind::Heading
            && plain(self.before, old) == plain(self.after, new)
            && keeps_details(old, new, true)
    }

    // 名前を変えたノードの、名前より後ろの中身が変わらないか。印の行が段落でなかった項目は、名前を書くと中身の読み方が変わるので、
    // 引用と見出しから始まるものの、下の行の字と行き先だけを見る
    fn keeps_below_name(&self, old: &OutlineNode, new: &OutlineNode) -> bool {
        let is_item = self.before.kind_of(old) == NodeKind::Item;
        let below_marker = is_item && self.before.head_of(old).name_line.is_none();
        let Some(first) = self.before.first_line(old) else {
            return true;
        };
        if below_marker && !first.body.is_empty() {
            return !(self.expectation.keeps_block || is_item_opening(self.before, old))
                || self.keeps_rest_of_opening(old, new, &first);
        }
        let content = content_of(self.before, old);
        // 名前のないルートの内容の 1 行目は、frontmatter の title
        let has_title =
            is_titled(self.before, old) && !old.ref_text.is_empty() && !old.html.starts_with('\n');
        // 印の行の段落から始まる数式も、名前の下に残せば、1 行目から同じ
        let is_whole = below_marker || self.expectation.keeps_block;
        let expected = if is_whole && !has_title {
            content
        } else {
            below_first_line(content)
        };
        let written = content_of(self.after, new);
        let expected = words(expected);
        // 1 行だけの段落のすぐ下の HTML は、内容の HTML でも名前と同じ行に続く
        words(below_first_line(written)) == expected
            || (!expected.is_empty()
                && is_name_above_html(self.after, new)
                && words(written).ends_with(&expected))
            || self.keeps_lines_of_name(old, new)
    }

    // 印の行から引用か見出しが始まる項目の、名前に替えた 1 行目より下の、字とリンクと画像の行き先が変わらないか。名前の下にブロックを残した
    // ときは、1 行目も比べる
    fn keeps_rest_of_opening(
        &self,
        old: &OutlineNode,
        new: &OutlineNode,
        first: &FirstLine<'_>,
    ) -> bool {
        let body = first.body.trim_start_matches(['>', ' ', '\t']);
        let has_text = || {
            let mut leaves = self.before.leaves.iter();
            let leaf = leaves.find(|leaf| leaf.lines.start == first.index);
            let defines = || {
                let mut definitions = self.before.body().definitions.iter();
                body.starts_with('[') && definitions.any(|found| found.lines.start == first.index)
            };
            // 参照の定義のすぐ下の下線の見出しは、名前の字
            leaf.is_some_and(|leaf| match leaf.kind {
                LeafKind::Code | LeafKind::Table => false,
                LeafKind::Heading => true,
                _ => !defines(),
            })
        };
        let content = content_of(self.before, old);
        let expected = if self.expectation.keeps_block || body.is_empty() || !has_text() {
            content
        } else {
            below_opening_line(content)
        };
        // 見出しの印を残して字だけを替えたときは、名前は見出しの中にある
        let written = content_of(self.after, new);
        let written = if is_item_opening(self.after, new) {
            below_opening_line(written)
        } else {
            below_first_line(written)
        };
        plain_text(expected) == plain_text(written)
    }

    // 飾りやコードが続きの行へまたがる名前は、1 行目を替えると、変わらない続きの行の読まれ方も変わる。名前の行の数と、名前の次のブロックから
    // 後ろが同じならよい
    fn keeps_lines_of_name(&self, old: &OutlineNode, new: &OutlineNode) -> bool {
        let name = |read: &ParsedSource<'_>, node: &OutlineNode| {
            let line = read.head_of(node).name_line.or(start_line(node))?;
            let leaf = read.leaves.iter().find(|leaf| leaf.lines.contains(&line))?;
            Some((leaf.kind, leaf.lines.len()))
        };
        let below = |content: &str| {
            let block = content
                .find(LINES)
                .and_then(|at| content.get(..at)?.rfind('<'));
            words(block.and_then(|at| content.get(at..)).unwrap_or_default())
        };
        let (before, after) = (name(self.before, old), name(self.after, new));
        before.is_some_and(|(_, count)| count > 1)
            && before == after
            && below(content_of(self.before, old)) == below(content_of(self.after, new))
    }

    // 名前の行がない項目の、番号が付くか外れるだけか。番号のない項目は中身の字が名前になる
    fn changes_number_only(&self, old: &OutlineNode, new: &OutlineNode) -> bool {
        let (before, after) = (self.before, self.after);
        let is_item = |read: &ParsedSource<'_>, node: &OutlineNode| {
            read.kind_of(node) == NodeKind::Item && read.head_of(node).name_line.is_none()
        };
        is_item(before, old)
            && is_item(after, new)
            && before.list_number(old).is_some() != after.list_number(new).is_some()
    }

    // 図に出ないものと詳細の中も含めて、操作が触らない所の字を持つブロックの、並び、種類、深さ、コードの字、リンクと画像の行き先が変わらないか。
    // 動かした部分は、書く形 (見出しか項目か) で並びと深さが変わるので、中身の組だけを見る
    fn keeps_leaves<'n>(&self, new_node: impl Fn(u32) -> Option<&'n OutlineNode>) -> bool {
        let (before, after) = (self.before, self.after);
        let placed = self.expectation.placed.as_ref();
        let moved = placed.and_then(|placed| match placed.node {
            PlacedNode::Moved { id, .. } => before.node(id),
            PlacedNode::Added { .. } => None,
        });
        let lines_of = |id: &u32| before.node(*id).and_then(|node| before.block_lines(node));
        // 操作が消した行の印。消す数が多くても、ブロックごとに範囲を探さずに済む
        let mut is_removed = vec![false; before.lines.len()];
        let mut mark = |lines: Range<u32>| {
            let end = (lines.end as usize).min(is_removed.len());
            if let Some(marks) = is_removed.get_mut(lines.start as usize..end) {
                marks.fill(true);
            }
        };
        (self.expectation.removed.iter().filter_map(lines_of)).for_each(&mut mark);
        if !(self.expectation.removed.is_empty() || before.wrappers.is_empty()) {
            let leaving = Leaving::of(before, &self.expectation.removed);
            let wrappers = leaving.wrappers(before).filter_map(|index| {
                let lines = before.wrappers.get(index as usize)?.lines.as_ref()?;
                Some(lines.start..lines.end)
            });
            wrappers.for_each(&mut mark);
        }
        let moved_lines = moved.and_then(|moved| before.block_lines(moved));
        let is_moved = |leaf: &Leaf| {
            moved_lines
                .as_ref()
                .is_some_and(|lines| lines.contains(&leaf.lines.start))
        };
        let (mut old_moved, mut old_kept): (Vec<&Leaf>, Vec<&Leaf>) = (before.leaves.iter())
            .filter(|leaf| {
                is_moved(leaf) || is_removed.get(leaf.lines.start as usize) != Some(&true)
            })
            .partition(|leaf| is_moved(leaf));
        let (mut new_moved, mut new_kept): (Vec<&Leaf>, Vec<&Leaf>) =
            after.leaves.iter().partition(|leaf| {
                placed.is_some_and(|placed| {
                    (placed.line..placed.line + placed.count).contains(&leaf.lines.start)
                })
            });
        for &id in self
            .expectation
            .renamed
            .iter()
            .chain(&self.expectation.toggled)
        {
            let is_renamed = self.expectation.renamed == Some(id);
            let old_name = if self.expectation.keeps_block && is_renamed {
                None
            } else {
                leave_out_name(before, before.node(id), &mut old_kept)
            };
            if is_renamed
                && !self.expectation.keeps_block
                && let Some(rest) = rest_of_opening(before, before.node(id))
            {
                old_kept.retain(|leaf| !rest.contains(&leaf.lines.start));
                new_kept.retain(|leaf| {
                    let line = |at: u32| self.lines.get(at);
                    !(line(rest.start)..line(rest.end)).contains(&Some(leaf.lines.start))
                });
            }
            leave_out_name(after, new_node(id), &mut new_kept);
            // タスクの記号を書くために行を分けた名前は、後ろの行が別のブロックになることがある (中身は呼ぶ側が比べる)
            if let Some(name) = old_name.filter(|_| !is_renamed) {
                let lines: Vec<u32> = (name.lines.clone())
                    .filter_map(|line| self.lines.get(line))
                    .collect();
                new_kept.retain(|leaf| !lines.contains(&leaf.lines.start));
            }
        }
        if let Some(id) = self.expectation.detailed {
            leave_out_details(before, before.node(id), &mut old_kept);
            leave_out_details(after, new_node(id), &mut new_kept);
        }
        for leaves in [&mut old_kept, &mut new_kept, &mut old_moved, &mut new_moved] {
            leaves.retain(|leaf| !is_divider(leaf));
        }
        let looks = |leaves: &[&Leaf]| -> Vec<LeafLook> {
            leaves.iter().map(|leaf| look_of(leaf)).collect()
        };
        if looks(&old_kept) != looks(&new_kept) {
            return false;
        }
        if moved.is_none() {
            return true;
        }
        // 見出しの名前の HTML は、項目に書くと HTML のブロックになる。その字はノードの内容で比べる
        let is_html = |leaf: &Leaf| leaf.kind == LeafKind::Html;
        let old_html: HashSet<String> = (old_moved.iter())
            .filter(|leaf| is_html(leaf))
            .map(|leaf| leaf.text.clone())
            .collect();
        new_moved.retain(|leaf| !is_html(leaf) || old_html.contains(&leaf.text));
        let contents = |leaves: Vec<&'_ Leaf>| {
            let mut contents: Vec<(bool, String)> = leaves
                .into_iter()
                .filter(|leaf| !leaf.text.is_empty())
                .map(|leaf| (leaf.kind == LeafKind::Code, leaf.text.clone()))
                .collect();
            contents.sort();
            contents
        };
        contents(old_moved) == contents(new_moved)
    }

    // 下線で書けない深さへ動かしたか、HTML で始まるので下線で書けない、2 行以上の見出しの字を、1 行につないだだけか
    fn joins_lines(&self, old: &OutlineNode, new: &OutlineNode) -> bool {
        let starts_html = || {
            let first = self.before.first_line(old);
            first.is_some_and(|first| line_block(first.body) == LineBlock::Html)
        };
        let is_deep = match self.after.tag_of(new) {
            Some(BlockTag::Heading(level)) => level > 2 || starts_html(),
            _ => false,
        };
        let words_in =
            |read, node: &OutlineNode| words_of(read, node, &node.html.replace("<br>\n", " "));
        is_deep
            && self.before.kind_of(old) == NodeKind::Heading
            && words_in(self.before, old) == words_in(self.after, new)
    }

    // 書いたノードが、ねらいどおりのノードに読まれるか
    fn places(&self, origin: Origin, new: &OutlineNode) -> bool {
        let Some(placed) = &self.expectation.placed else {
            return false;
        };
        let tag = self.after.tag_of(new);
        let starts_here = || {
            start_line(new) == Some(placed.line)
                && self.after.head_of(new).marker.map(|marker| marker.start) == placed.start
        };
        match (&placed.node, origin) {
            (PlacedNode::Added { task }, Origin::Added) => {
                let end = self.after.head_of(new).body_end;
                starts_here()
                    && fresh_marks(new, *task)
                    && new.details.is_none()
                    && end.is_none_or(|end| end <= placed.line + 1)
            }
            (
                PlacedNode::Moved {
                    id: moved,
                    tag: moved_tag,
                    headings,
                    raised,
                    ..
                },
                Origin::Node(id),
            ) => self.before.node(id).is_some_and(|old| {
                let heading = headings
                    .iter()
                    .find(|heading| heading.id == ItemId::Node(id));
                let written = if *moved == id {
                    Some(*moved_tag)
                } else {
                    heading.map_or_else(|| self.before.tag_of(old), |heading| Some(heading.tag))
                };
                // 見出しの下で図に出ていなかった中身 (折りたたみの印も) は、項目に書き直すと項目のものになる
                let gains = heading.is_some_and(|heading| heading.tag == BlockTag::Li);
                let is_joined = self.joins_lines(old, new);
                let is_raised = || {
                    let plain = |read, node: &OutlineNode| {
                        words_of(read, node, &with_same_decorations(&node.html))
                    };
                    *raised
                        && *moved == id
                        && new.milestone <= old.milestone
                        && plain(self.before, old) == plain(self.after, new)
                };
                // 行にまたがるコードの改行の所の空白は、動かした行の字下げで変わる
                let text = |read, node: &OutlineNode| -> Vec<String> {
                    let words = text_of(read, node).into_iter();
                    words
                        .map(|word| {
                            word.replace("<code> ", "<code>")
                                .replace(" </code>", "</code>")
                        })
                        .collect()
                };
                (*moved != id || starts_here())
                    && tag == written
                    && same_marks(old, new)
                    && (old.fold_hint == new.fold_hint || (gains && old.fold_hint == 0.0))
                    && (comparable_name(self.before, old) == comparable_name(self.after, new)
                        || is_joined
                        || (old.ref_text.is_empty() && (gains || is_titled(self.after, new)))
                        || self.changes_number_only(old, new))
                    && keeps_details(old, new, gains)
                    && (gains
                        || is_joined
                        || is_titled(self.after, new)
                        || text(self.before, old) == text(self.after, new)
                        || is_raised())
            }),
            (PlacedNode::Moved { headings, .. }, Origin::Wrapper(index)) => {
                headings
                    .iter()
                    .any(|heading| heading.id == ItemId::Wrapper(index) && tag == Some(heading.tag))
                    || self
                        .before
                        .wrappers
                        .get(index as usize)
                        .is_some_and(|old| old.level.is_none() && tag == Some(BlockTag::Li))
            }
            _ => false,
        }
    }
}

// 名前を書き換えたノードの、名前の字を持つブロックを leaves から除いて返す。名前の行がなければ、印の行から始まるブロックで、
// 2 行以上のコードの字は名前ではない
fn leave_out_name<'r>(
    read: &ParsedSource<'_>,
    node: Option<&OutlineNode>,
    leaves: &mut Vec<&'r Leaf>,
) -> Option<&'r Leaf> {
    let line = node.and_then(|node| {
        let head = read.head_of(node);
        let on_marker_line = start_line(node).filter(|_| !head.holds_item);
        head.name_line.or(on_marker_line)
    });
    let found = line.and_then(|line| leaves.iter().rposition(|leaf| leaf.lines.contains(&line)))?;
    let is_name = leaves.get(found).is_some_and(|leaf| {
        // 字下げのコードの範囲は、下の空行まで含むことがある
        let end = read.filled_end(leaf.lines.start, leaf.lines.end);
        leaf.kind != LeafKind::Code || (end == leaf.lines.start + 1 && !leaf.text.is_empty())
    });
    is_name.then(|| leaves.remove(found))
}

// 印の行から引用か見出しが始まる項目か
fn is_item_opening(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    let head = read.head_of(node);
    let marker = head
        .marker
        .filter(|_| !head.holds_item && head.name_line.is_none());
    marker.is_some_and(|marker| {
        let line = read.lines.get(marker.line as usize);
        let text = line.and_then(|line| line.get(marker.content as usize..));
        text.is_some_and(|text| text.starts_with('>'))
            || (read.leaves.iter())
                .find(|leaf| leaf.lines.start == marker.line)
                .is_some_and(|leaf| leaf.kind == LeafKind::Heading)
    })
}

// 印の行から引用か見出しが始まる項目の、名前の行を変えると読まれ方が変わってよい、下の行。引用の残りの行は、名前の下の別の引用に読まれ、
// 見出しのすぐ下の段落は、名前の続きに読まれる
fn rest_of_opening(read: &ParsedSource<'_>, node: Option<&OutlineNode>) -> Option<Range<u32>> {
    let node = node?;
    let head = read.head_of(node);
    let start = start_line(node).filter(|_| !head.holds_item && head.name_line.is_none())?;
    let line = read.lines.get(start as usize)?;
    let text = line.get(head.marker?.content as usize..)?;
    let end = if text.starts_with('>') {
        let quote =
            |block: &&WrittenBlock| block.kind == WrittenKind::Quote && block.lines.start == start;
        read.body().blocks.iter().find(quote)?.lines.end
    } else {
        let at = read
            .leaves
            .iter()
            .position(|leaf| leaf.lines.start == start)?;
        let next = read.leaves.get(at + 1).filter(|next| {
            read.leaves.get(at).is_some_and(|heading| {
                heading.kind == LeafKind::Heading
                    && next.kind == LeafKind::Text
                    && next.depth == heading.depth
                    && next.lines.start == heading.lines.end
            })
        })?;
        next.lines.end
    };
    Some(start + 1..end)
}

// ノードの名前の段落が 1 行だけで、項目の次の中身が HTML か (間に子の項目があってもよい)
fn is_name_above_html(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    // 名前の行がない項目は、最初の段落が名前になる
    let first_text = || {
        let mut own = read
            .leaves
            .iter()
            .skip_while(|leaf| Some(leaf.lines.start) < start_line(node));
        own.find(|leaf| leaf.kind == LeafKind::Text)
            .map(|leaf| leaf.lines.start)
    };
    let line = read.head_of(node).name_line.or_else(first_text);
    let mut below = read
        .leaves
        .iter()
        .skip_while(|leaf| Some(leaf.lines.start) != line);
    below.next().is_some_and(|name| {
        name.lines.len() == 1
            && below
                .find(|leaf| leaf.depth <= name.depth)
                .is_some_and(|leaf| leaf.kind == LeafKind::Html)
    })
}

// 詳細を書いたか外したノードの、詳細の中のブロック。図に出ていない引用を詳細として外すこともある
fn leave_out_details(read: &ParsedSource<'_>, node: Option<&OutlineNode>, leaves: &mut Vec<&Leaf>) {
    let Some(node) = node else {
        return;
    };
    let ranges = (read.detail_ranges(node).iter()).chain(read.editable_quotes_of(node));
    leaves.retain(|leaf| {
        !ranges
            .clone()
            .any(|range| (range.start..range.end).contains(&leaf.lines.start))
    });
}

// 詳細の字が変わらないか。gains なら、後ろに増えてもよい
fn keeps_details(old: &OutlineNode, new: &OutlineNode, gains: bool) -> bool {
    let text = |node: &OutlineNode| node.details.as_deref().map(words).unwrap_or_default();
    let (old, new) = (text(old), text(new));
    if gains {
        new.starts_with(&old)
    } else {
        new == old
    }
}

/// ノードを指す NodeTarget (その原文を解析した id と refText)
pub(super) fn target_of(node: &OutlineNode) -> NodeTarget {
    NodeTarget {
        id: f64::from(node.id),
        ref_text: node.ref_text.clone(),
    }
}

// ノードの中身の字の並び。頭の番号は見ない
fn text_of(read: &ParsedSource<'_>, node: &OutlineNode) -> Vec<String> {
    words_of(read, node, &node.html)
}

fn words_of(read: &ParsedSource<'_>, node: &OutlineNode, html: &str) -> Vec<String> {
    let mut text = words(html);
    if read.list_number(node).is_some() {
        text.drain(..text.len().min(1));
    }
    text
}

// 内容の HTML の、最初の段落の開きのタグと番号のあと
fn content_of<'n>(read: &ParsedSource<'_>, node: &'n OutlineNode) -> &'n str {
    let html = node.html.trim_start_matches('\n');
    let html = match html.strip_prefix("<p") {
        Some(rest) if rest.starts_with([' ', '>']) => {
            rest.split_once('>').map_or(html, |(_, rest)| rest)
        }
        _ => html,
    };
    if read.list_number(node).is_none() {
        return html;
    }
    let text = html.trim_start_matches(|c: char| c.is_ascii_digit());
    let text = text.strip_prefix('.').unwrap_or(html);
    text.strip_prefix(' ').unwrap_or(text)
}

// 1 行目より後ろの内容 (段落の改行か、行の範囲を持つ次のブロックから)
fn below_first_line(content: &str) -> &str {
    let block = (content.find(LINES)).and_then(|at| content.get(..at)?.rfind('<'));
    let end = content.find('\n').into_iter().chain(block).min();
    end.and_then(|end| content.get(end..)).unwrap_or_default()
}

// ブロックの要素から始まる内容の、最初の字の行より後ろ
fn below_opening_line(content: &str) -> &str {
    let start = OPENING_TAGS.find(content).map_or(0, |tags| tags.end());
    let text = content.get(start..).unwrap_or_default();
    let end = text.find('\n').unwrap_or(text.len());
    text.get(end..).unwrap_or_default()
}

// 原文の行の番号のほかは同じ HTML か
fn same_html(one: &str, other: &str) -> bool {
    let (mut ones, mut others) = (one.split(LINES), other.split(LINES));
    if ones.next() != others.next() {
        return false;
    }
    let after_lines = |part: &str| part.find('"').map(|end| end + 1);
    loop {
        match (ones.next(), others.next()) {
            (None, None) => return true,
            (Some(one), Some(other)) => {
                let (at, other_at) = (after_lines(one), after_lines(other));
                if at.and_then(|at| one.get(at..)) != other_at.and_then(|at| other.get(at..)) {
                    return false;
                }
            }
            _ => return false,
        }
    }
}

/// 並んだ 2 つのブロックを分けるために書く、図に出ないコメント
pub(super) const EMPTY_COMMENT: &str = "<!-- -->";

// 字の並び。段落を包む要素の有無と、原文の行の番号と、間と要素の前後の空白と、ブロックを分けるコメントは見ない。コードは、文の中のものも空白を含めて
// 1 語 (文の中のものでは、続く空白は 1 つに見えるので、1 つとみなす) で、閉じのない囲みの終わりの空行だけは、続くものとの間で増減するので見ない
pub(super) fn words(html: &str) -> Vec<String> {
    const CODE_END: &str = "</pre>";
    const INLINE_CODE: &str = "<code>";
    const INLINE_CODE_END: &str = "</code>";
    let html = DATA_LINES.replace_all(html, "");
    // 文書の先頭に上がった行の頭の U+FEFF は、BOM として外れる
    let mut rest = html.trim_start_matches('\u{FEFF}');
    let mut words = Vec::new();
    while !rest.is_empty() {
        let (text, code) = rest.split_at(rest.find("<pre").unwrap_or(rest.len()));
        let text = text.replace(EMPTY_COMMENT, " ");
        let text = BLOCK_TAG.replace_all(&text, |tag: &Captures<'_>| match &tag[0] {
            "<p>" | "</p>" => " ".to_string(),
            tag => format!(" {tag} "),
        });
        let mut text = text.as_ref();
        while !text.is_empty() {
            let (plain, code) = text.split_at(text.find(INLINE_CODE).unwrap_or(text.len()));
            // 段落のすぐ下の HTML のブロックは、段落を包む要素がなければ、間に空白がない
            let plain = plain.replace('<', " <").replace('>', "> ");
            words.extend(plain.split_whitespace().map(str::to_string));
            let end = code.find(INLINE_CODE_END);
            let end = end.map_or(code.len(), |end| end + INLINE_CODE_END.len());
            let (code, after) = code.split_at(end);
            if !code.is_empty() {
                words.push(SPACES.replace_all(code, " ").into_owned());
            }
            text = after;
        }
        let end = code.find(CODE_END).map(|end| end + CODE_END.len());
        let (code, after) = code.split_at(end.unwrap_or(code.len()));
        if !code.is_empty() {
            let code = code.trim_end_matches(CODE_END).trim_end_matches("</code>");
            words.push(code.trim_end_matches('\n').to_string());
        }
        rest = after;
    }
    words
}

// 飾りの要素と記号を除いた字の並びと、リンクと画像の行き先
fn plain_text(html: &str) -> (Vec<String>, Vec<&str>) {
    let text = ANY_TAG
        .replace_all(html, " ")
        .replace(['*', '_', '~', '`'], "");
    let words = text.split_whitespace().map(str::to_string);
    let urls = DESTINATION.captures_iter(html);
    let urls = urls.filter_map(|found| Some(found.get(1)?.as_str()));
    (words.collect(), urls.collect())
}

// 触らないノードの名前が同じか。名前のないものは、ルートになると frontmatter の title が名前になる
pub(super) fn same_name(
    before: &ParsedSource<'_>,
    old: &OutlineNode,
    after: &ParsedSource<'_>,
    new: &OutlineNode,
) -> bool {
    let is_nameless = |read: &ParsedSource<'_>, node: &OutlineNode| {
        is_titled(read, node) || comparable_name(read, node).is_empty()
    };
    comparable_name(before, old) == comparable_name(after, new)
        || (is_nameless(before, old) && is_nameless(after, new))
}

// 自分の名前を持たないルートで、frontmatter の title が名前になりうるものか
fn is_titled(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    let head = read.head_of(node);
    // 名前になるのは 1 行目の字だけ
    let has_no_text = || {
        let content = content_of(read, node);
        let below = below_first_line(content);
        let first = content.strip_suffix(below).unwrap_or(content);
        ANY_TAG.replace_all(first, "").trim().is_empty()
    };
    node.parent.is_none()
        && (head.hollow
            || match read.kind_of(node) {
                NodeKind::Block => true,
                NodeKind::Item => head.name_line.is_none() || has_no_text(),
                NodeKind::Heading | NodeKind::Root => has_no_text(),
            })
}

// 比べる名前。番号付きの項目は頭の番号を除く (解析は番号を並びの位置から付けるので、兄弟を足すと後ろの項目の番号が変わる)
pub(super) fn comparable_name<'n>(read: &ParsedSource<'_>, node: &'n OutlineNode) -> &'n str {
    without_number(&node.ref_text, read.list_number(node).is_some())
}

fn without_number(name: &str, numbered: bool) -> &str {
    if !numbered {
        return name;
    }
    LIST_NUMBER
        .find(name)
        .map_or(name, |number| &name[number.end()..])
}

// 足したノードの 1 行目に印 (タグ、グループ、$id) がなく、タスクの状態が書いた記号どおり (未着手か、タスクでない)
fn fresh_marks(node: &OutlineNode, task: bool) -> bool {
    node.tags.is_empty()
        && node.groups.is_empty()
        && node.ref_id.is_none()
        && node.task.as_ref().map(|task| task.state) == task.then_some(TaskState::Todo)
}

// 1 行目の印 (タグは same_tags)、グループ、$id、タスクの状態が同じか
pub(super) fn same_marks(old: &OutlineNode, new: &OutlineNode) -> bool {
    same_trailing_marks(old, new)
        && old.task.as_ref().map(|task| task.state) == new.task.as_ref().map(|task| task.state)
}

/// 1 行目の末尾の印 (タグは same_tags)、グループ、$id が同じか (タスクの状態は見ない)
pub(super) fn same_trailing_marks(old: &OutlineNode, new: &OutlineNode) -> bool {
    same_tags(&old.tags, &new.tags) && old.groups == new.groups && old.ref_id == new.ref_id
}

/// タグの並びが同じか (位置は名前の長さで動くので比べない)
pub(super) fn same_tags(old: &[NodeTag], new: &[NodeTag]) -> bool {
    old.len() == new.len() && old.iter().zip(new).all(|(old, new)| same_tag(old, new))
}

/// キー、値、リンク (URL、題、書いた字) が同じか
pub(super) fn same_tag(old: &NodeTag, new: &NodeTag) -> bool {
    old.key == new.key && old.values == new.values && old.links == new.links
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_verify_regexes_compile() {
        LazyLock::force(&LIST_NUMBER);
        LazyLock::force(&BLOCK_TAG);
        LazyLock::force(&DATA_LINES);
    }

    fn splice(start: u32, delete_count: u32, lines: &[&str]) -> LineSplice {
        LineSplice {
            start,
            delete_count,
            lines: lines.iter().map(|line| (*line).to_string()).collect(),
        }
    }

    #[test]
    fn edit_map_line_follows_replaced_deleted_and_inserted_lines() {
        let splices = [
            splice(1, 1, &["x"]),
            splice(3, 2, &[]),
            splice(6, 0, &["y", "z"]),
        ];
        let mapped: Vec<Option<u32>> = (0..8).map(|line| map_line(&splices, line)).collect();
        assert_eq!(
            mapped,
            [
                Some(0),
                Some(1),
                Some(2),
                None,
                None,
                Some(3),
                Some(6),
                Some(7)
            ]
        );
    }
}

#[cfg(test)]
mod selection_tests {
    use super::*;

    #[test]
    fn edit_verify_target_of_points_at_the_node_by_its_id_and_ref_text() {
        let read = ParsedSource::read("# R\n1. a\n");
        let target = target_of(&read.parsed.nodes[1]);
        assert_eq!(target.id, 2.0);
        assert_eq!(target.ref_text, "1. a");
    }

    #[test]
    fn edit_verify_the_written_order_is_the_order_of_the_text() {
        let read = ParsedSource::read("# R\n- - a\n  - -\n\n##\n- 1. b\n\n  続き\n");
        let names: Vec<String> = written_order(&read)
            .into_iter()
            .map(|id| match id {
                ItemId::Node(id) => read.parsed.nodes[id as usize - 1].ref_text.clone(),
                ItemId::Wrapper(_) => "包み".to_string(),
            })
            .collect();
        assert_eq!(names, ["R", "包み", "a", "包み", "", "包み", "", "1. b"]);
    }

    // 差し替えの列は、start の昇順で重ならない。行を足すだけの差し替えのすぐあとに、同じ行から始まる差し替えが続くこともある
    #[test]
    fn edit_line_map_answers_the_same_as_mapping_one_line_at_a_time() {
        let mut state: u64 = 7;
        let mut below = |limit: u32| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((state >> 33) as u32) % limit
        };
        for _ in 0..2_000 {
            let mut splices: Vec<LineSplice> = Vec::new();
            let mut start = below(3);
            for _ in 0..below(6) {
                let delete_count = below(4);
                splices.push(LineSplice {
                    start,
                    delete_count,
                    lines: (0..below(4)).map(|line| line.to_string()).collect(),
                });
                start += delete_count + below(3);
            }
            let map = LineMap::new(&splices);
            for line in 0..start + 4 {
                assert_eq!(
                    map.get(line),
                    map_line(&splices, line),
                    "{line}: {splices:?}"
                );
            }
        }
    }
}
