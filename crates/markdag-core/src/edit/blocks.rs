// 原文なし。
// 書き換えの層が原文を読む単位。原文を解析し直してノードの種類 (見出し、項目、表とコードと画像、行を持たないルート) と、
// 番号付きの項目の数えた番号 (図の名前の頭の番号) を引き、
// ノードの 1 行目を行頭 (字下げ、リストの印か見出しの #、タスクの記号)、本文、本文のあと (空白、ATX の見出しの閉じの記号、
// 末尾の印)、行末の \r に分ける。ノードが占める行 (ブロック) の範囲と、最後の子、配下を引き、詳細 (項目の直下の引用と、見出しのすぐ下の
// 引用。どちらも怠惰な続きの行を含む) の行と原文と、読むだけの問い合わせ (inspect_node) の答えもここで組む。
use std::collections::HashMap;
use std::ops::Range;
use std::sync::{Arc, LazyLock, OnceLock};

use regex::Regex;

use super::first_line::label_of;
use super::headings::atx_heading;
use super::items::{ItemId, WrittenItem};
use super::lines::{is_blank, split_carriage};
use super::names::normalize_label;
use super::reading_memo::{self, Reading};
use super::tasks::can_toggle;
use crate::model::model::{ModelOptions, build_model};
use crate::model::util::JsValue;
use crate::parse::{
    BlockTag, DetailSource, Leaf, LeafKind, SetAsideNode, Wrapper, WrittenBody, WrittenDefinition,
    WrittenHead, WrittenKind, is_mark_line, trailing_marks, written_body,
};
use crate::types::{
    GraphModel, InspectNodeResult, LineRange, NodeKind, NodeTarget, OutlineNode, ParsedDocument,
};

// リストの印と続く空白 (空の項目は印で行が終わる)
static ITEM_LEAD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[ \t]*(?:[-*+]|[0-9]+[.)])(?:[ \t]+|$)").expect("固定の正規表現")
});
// ATX の見出しの # と続く空白 (空の見出しは # で行が終わる。字下げは 3 つまで)。下線の見出しは行頭の空白だけ
static ATX_LEAD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^ {0,3}#{1,6}(?:[ \t]+|$)").expect("固定の正規表現"));
static SETEXT_LEAD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[ \t]*").expect("固定の正規表現"));
// タスクの記号。解析と同じく、記号のあとに空白かタブが要る (末尾の印を除いた字では、行の終わりでもよい)
static TASK_LEAD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\[[ xX/-]\](?:[ \t]+|$)").expect("固定の正規表現"));
// ATX の見出しの閉じの記号 (前に空白のある # の並び。中身が # の並びだけのときも閉じ)
static ATX_CLOSING: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:^|[ \t]+)#+[ \t]*$").expect("固定の正規表現"));

/// 解析し直した原文。行 (split('\n')) と解析の結果と、ノードごとの要素の種類と番号付きの項目の数えた番号 (nodes と同じ順)
pub(crate) struct ParsedSource<'s> {
    pub(super) lines: Vec<&'s str>,
    pub(crate) parsed: Arc<ParsedDocument>,
    tags: Arc<Vec<Option<BlockTag>>>,
    list_numbers: Arc<Vec<Option<u64>>>,
    lists: Arc<Vec<Option<u32>>>,
    quotes: Arc<Vec<Option<DetailSource>>>,
    editable_quotes: Arc<Vec<Vec<LineRange>>>,
    heads: Arc<Vec<WrittenHead>>,
    pub(super) wrapper_of: Arc<Vec<Option<u32>>>,
    /// 図に出さなかった包みと空の子 (文書の順)
    pub(super) wrappers: Arc<Vec<Wrapper>>,
    /// 最初の見出しより前に書いてあって図に出さないノード
    pub(super) before_heading: Arc<Vec<SetAsideNode>>,
    /// 本文に書いた、字を持つブロックの並び (図に出ないものも)
    pub(super) leaves: Arc<Vec<Leaf>>,
    /// リストごとの項目 (文書の順)。初めて引いたときに作る
    pub(super) items_by_list: OnceLock<HashMap<u32, Vec<ItemId>>>,
    // 本文のブロックと参照の定義の場所。初めて引いたときに読む
    body: OnceLock<WrittenBody>,
}

/// 原文に書いた見出し。項目と同じく、図のノードか、図に出ない包みか空の子
#[derive(Debug, Clone, PartialEq)]
pub(super) struct WrittenHeading {
    pub(super) id: ItemId,
    pub(super) level: u8,
    /// 見出しの行 (下線の見出しは下線まで)
    pub(super) lines: LineRange,
}

/// ノードの 1 行目を分けたもの。outer、lead、nested、body、rest、carriage をつなげると行に戻る
#[derive(Debug, Clone, PartialEq)]
pub(super) struct FirstLine<'s> {
    /// 行の添字 (0 始まり)
    pub(super) index: u32,
    /// 同じ行で前に並ぶ、外側の項目の印 (`- 1. a` の「1. a」では `- `。字下げを含む)。なければ空
    pub(super) outer: &'s str,
    /// 字下げ、リストの印か見出しの #、タスクの記号と、それぞれに続く空白
    pub(super) lead: &'s str,
    /// lead のうちタスクの記号の前まで (字下げ、リストの印か見出しの #、続く空白)
    pub(super) marker: &'s str,
    /// 印のすぐあとに続く、中の項目の字の全部 (`- 1. a` の外側では `1. a`)。なければ空。あれば、この項目の本文と印は空
    pub(super) nested: &'s str,
    /// 名前の本文の原文 (後ろの空白を含まない)
    pub(super) body: &'s str,
    /// 本文のあと (本文の後ろの空白、ATX の見出しの閉じの記号、末尾の印)
    pub(super) rest: &'s str,
    /// rest のうち末尾の印 (前の空白から。なければ空)
    pub(super) marks: &'s str,
    /// 行末の \r (なければ空)
    pub(super) carriage: &'s str,
    /// 末尾の印 (%、#、$) があるか。markdag キーのない文書では印を読まないので、いつも false
    pub(super) marked: bool,
    pub(super) task: bool,
    /// 1 行目に印を書けるか (行頭に空白のない ATX の見出しと、リストの項目)
    pub(super) can_mark: bool,
}

impl FirstLine<'_> {
    /// この行を書き直した line (行末の \r を含まない) から、終わりの空白を外したもの。名前のないタスクの記号は、すぐあとに空白がないと
    /// 字に読まれるので、1 つ残す
    pub(super) fn trimmed(&self, line: &str) -> String {
        let line = line.trim_end_matches([' ', '\t']);
        let ends_with_mark = self.task && self.body.is_empty() && line.ends_with(']');
        format!("{line}{}", if ends_with_mark { " " } else { "" })
    }
}

impl<'s> ParsedSource<'s> {
    pub(crate) fn read(source: &'s str) -> Self {
        let Reading {
            parsed,
            tags,
            list_numbers,
            lists,
            quotes,
            editable_quotes,
            heads,
            wrapper_of,
            wrappers,
            before_heading,
            leaves,
        } = reading_memo::read(source);
        ParsedSource {
            lines: source.split('\n').collect(),
            parsed,
            tags,
            list_numbers,
            lists,
            quotes,
            editable_quotes,
            heads,
            wrapper_of,
            wrappers,
            before_heading,
            leaves,
            items_by_list: OnceLock::new(),
            body: OnceLock::new(),
        }
    }

    /// 本文に書いたブロックと参照の定義の場所
    pub(super) fn body(&self) -> &WrittenBody {
        self.body
            .get_or_init(|| written_body(&self.lines.join("\n")))
    }

    /// NodeTarget の id と refText に合うノード
    pub(super) fn find(&self, target: &NodeTarget) -> Option<&OutlineNode> {
        let id = target.id;
        if !(id.is_finite() && id.fract() == 0.0 && id >= 1.0 && id <= f64::from(u32::MAX)) {
            return None;
        }
        self.node(id as u32)
            .filter(|node| node.ref_text == target.ref_text)
    }

    pub(super) fn node(&self, id: u32) -> Option<&OutlineNode> {
        let index = (id as usize).checked_sub(1)?;
        self.parsed.nodes.get(index).filter(|node| node.id == id)
    }

    pub(crate) fn tag_of(&self, node: &OutlineNode) -> Option<BlockTag> {
        let index = (node.id as usize).checked_sub(1)?;
        self.tags.get(index).copied().flatten()
    }

    /// 番号付きのリストの項目の、解析が数えた番号 (開始の番号 + それまでの項目の数。図の名前の頭の番号)。ほかのノードは None
    pub(crate) fn list_number(&self, node: &OutlineNode) -> Option<u64> {
        let index = (node.id as usize).checked_sub(1)?;
        self.list_numbers.get(index).copied().flatten()
    }

    /// 項目が入っていた Markdown のリスト (原文の中で 1 つずつ違う番号)。ほかのノードは None
    pub(crate) fn list_of(&self, node: &OutlineNode) -> Option<u32> {
        let index = (node.id as usize).checked_sub(1)?;
        self.lists.get(index).copied().flatten()
    }

    /// 見出しと項目の 1 行目の、原文での書かれ方。ほかのノードでは空
    pub(super) fn head_of(&self, node: &OutlineNode) -> WrittenHead {
        (node.id as usize)
            .checked_sub(1)
            .and_then(|index| self.heads.get(index))
            .copied()
            .unwrap_or_default()
    }

    pub(crate) fn kind_of(&self, node: &OutlineNode) -> NodeKind {
        match self.tag_of(node) {
            None => NodeKind::Root,
            Some(BlockTag::Heading(_)) => NodeKind::Heading,
            Some(BlockTag::Li) => NodeKind::Item,
            Some(BlockTag::Table | BlockTag::Pre | BlockTag::Img) => NodeKind::Block,
        }
    }

    /// 見出しと項目の 1 行目。それ以外の種類と、行を持たないノードは None
    pub(super) fn first_line(&self, node: &OutlineNode) -> Option<FirstLine<'s>> {
        let kind = self.kind_of(node);
        if !matches!(kind, NodeKind::Heading | NodeKind::Item) {
            return None;
        }
        let start = node.lines.as_ref()?.start;
        let index = self.below_definitions_in_heading(node).unwrap_or(start);
        let line = *self.lines.get(index as usize)?;
        Some(split_first_line(
            line,
            index,
            kind == NodeKind::Heading,
            self.parsed.extracted,
            &self.head_of(node),
        ))
    }

    // 下線の見出しの、名前の上に書いた参照の定義の次の行。定義がなければ None
    fn below_definitions_in_heading(&self, node: &OutlineNode) -> Option<u32> {
        let start = node.lines.as_ref()?.start;
        let line = self
            .lines
            .get(start as usize)?
            .trim_start_matches([' ', '\t']);
        if self.kind_of(node) != NodeKind::Heading || !line.starts_with('[') {
            return None;
        }
        self.definitions_end_at(start)
    }

    /// line から始まる参照の定義の、ひと続きの終わりの次の行。定義でなければ None
    pub(super) fn definitions_end_at(&self, line: u32) -> Option<u32> {
        let definitions = &self.body().definitions;
        let own = definitions.iter().find(|found| found.lines.start == line)?;
        let run = definitions.iter().filter(|found| found.run == own.run);
        run.map(|found| found.lines.end).max()
    }

    /// 1 行目の後ろに印を書くと、名前がタスクの記号に読まれるなら (コードの中では読まれない)、記号の形の字 (`[ ]`) を `\` で逃がした行。
    /// 同じ名前の参照の定義があってリンクに読まれている字 (`[x]`) は、リンクのまま残る形 (`[x][]`) で書く。text は 1 行目か、1 行目の字を
    /// 後ろに残した行
    pub(super) fn with_box_as_text(&self, node: &OutlineNode, text: &str) -> Option<String> {
        let first = self.first_line(node)?;
        let is_code = || {
            let mut leaves = self.leaves.iter();
            leaves.any(|leaf| leaf.lines.start == first.index && leaf.kind == LeafKind::Code)
        };
        // すでに印のある行の記号は、もう記号の絵に読まれている。コードかは全部のブロックから探すので、記号の形のときだけ見る
        let is_box = node.task.is_none()
            && !first.marked
            && TASK_LEAD
                .find(first.body)
                .is_some_and(|found| found.len() == first.body.len())
            && !is_code();
        let line = self.lines.get(first.index as usize).filter(|_| is_box)?;
        let name = line.get(first.outer.len() + first.lead.len()..)?;
        let head = text.strip_suffix(name)?;
        let label = first.body.trim_start_matches('[').trim_end_matches(']');
        let mut definitions = self.body().definitions.iter();
        if definitions.any(|found| found.label.trim().eq_ignore_ascii_case(label)) {
            let after = name.strip_prefix(first.body)?;
            return Some(format!("{head}{}[]{after}", first.body));
        }
        Some(format!("{head}\\{name}"))
    }

    /// 図に出ない見出しの行を、見出しのノードの 1 行目と同じ形に分けたもの
    pub(super) fn heading_line(&self, index: u32) -> Option<FirstLine<'s>> {
        let line = *self.lines.get(index as usize)?;
        let written = WrittenHead::default();
        Some(split_first_line(
            line,
            index,
            true,
            self.parsed.extracted,
            &written,
        ))
    }

    /// 名前の字がある行を、1 行目と同じ形に分けたもの。名前が印の次の行から始まるか、参照の定義の下にある項目では、
    /// その段落の行 (行頭は字下げだけで、印は読まない)。ほかは 1 行目
    pub(super) fn written_name(&self, node: &OutlineNode) -> Option<FirstLine<'s>> {
        let first = self.first_line(node)?;
        let Some(index) = self
            .head_of(node)
            .name_line
            .filter(|line| *line != first.index)
        else {
            return Some(first);
        };
        let (content, carriage) = split_carriage(self.lines.get(index as usize)?);
        let text = content.trim_start_matches([' ', '\t']);
        let body = text.trim_end_matches([' ', '\t']);
        let indent = &content[..content.len() - text.len()];
        Some(FirstLine {
            index,
            outer: "",
            lead: indent,
            marker: indent,
            nested: "",
            body,
            rest: &text[body.len()..],
            marks: "",
            carriage,
            marked: false,
            task: false,
            can_mark: false,
        })
    }

    // 先行順の並びなので、最初の子はすぐ後ろのノード
    fn first_child(&self, node: &OutlineNode) -> Option<&OutlineNode> {
        self.parsed
            .nodes
            .get(node.id as usize)
            .filter(|child| child.parent == Some(node.id))
    }

    /// 直下の子のうち文書順で最後のもの
    pub(super) fn last_child<'n>(&'n self, node: &'n OutlineNode) -> Option<&'n OutlineNode> {
        self.children(node).last()
    }

    /// 直下の子
    pub(super) fn children<'n>(
        &'n self,
        node: &'n OutlineNode,
    ) -> impl Iterator<Item = &'n OutlineNode> + 'n {
        self.descendants(node)
            .filter(move |child| child.parent == Some(node.id))
    }

    /// 図に出していない、ただ 1 つの空の子 (図に出さない包みの並びの添字)
    pub(super) fn blank_child(&self, node: &OutlineNode) -> Option<u32> {
        // 行を持たないルートの子は、1 つだけならルートになるので、隠れない
        node.lines.as_ref()?;
        (0..)
            .zip(self.wrappers.iter())
            .find(|(_, wrapper)| wrapper.blank && wrapper.node == Some(node.id))
            .map(|(index, _)| index)
    }

    /// ノードの配下 (先行順なので、ノードのすぐ後ろに続く深いノード)
    pub(super) fn descendants<'n>(
        &'n self,
        node: &'n OutlineNode,
    ) -> impl Iterator<Item = &'n OutlineNode> + 'n {
        self.parsed
            .nodes
            .iter()
            .skip(node.id as usize)
            .take_while(move |other| other.depth > node.depth)
    }

    /// node とその祖先 (node から根へ)
    pub(super) fn around<'n>(
        &'n self,
        node: &'n OutlineNode,
    ) -> impl Iterator<Item = &'n OutlineNode> {
        std::iter::successors(Some(node), |visited| {
            visited.parent.and_then(|parent| self.node(parent))
        })
    }

    /// node が ancestor そのものか、その配下か
    pub(super) fn is_within(&self, node: &OutlineNode, ancestor: u32) -> bool {
        self.around(node).any(|visited| visited.id == ancestor)
    }

    /// ブロック (ノードが占める行) の最後の空でない行の次の行の添字。子と兄弟はここに足す。
    /// 見出しは配下の段落を含めて、次の同じか浅い段の見出し (図に出ないものも) の前まで。行を持たないルートは文書の全体で、
    /// 空でない行がなければ 0
    pub(super) fn block_end(&self, node: &OutlineNode) -> u32 {
        let (start, end) = match (self.tag_of(node), node.lines.as_ref()) {
            (Some(BlockTag::Heading(level)), Some(lines)) => {
                (lines.start, self.section_end(lines.start, level))
            }
            (Some(BlockTag::Li), Some(lines)) => {
                let end = self.with_definitions(self.item(ItemId::Node(node.id)), lines.end);
                (lines.start, end)
            }
            (_, Some(lines)) => (lines.start, lines.end),
            (_, None) => (0, self.line_count()),
        };
        self.filled_end(start, end)
    }

    /// 図に出ない項目に直接書いた (中の項目のものでない) 参照の定義
    pub(super) fn definitions_in(&self, wrapper: u32) -> Vec<&WrittenDefinition> {
        let lines = || {
            let lines = self.wrappers.get(wrapper as usize)?.lines.as_ref()?;
            self.lines
                .get(lines.start as usize..self.wrapper_end(wrapper)? as usize)
        };
        // 定義のない項目がほとんどなので、本文は、定義の形の行があるときだけ読む
        let may_define = lines().is_some_and(|lines| lines.iter().any(|line| line.contains("]:")));
        let own = self.item(ItemId::Wrapper(wrapper)).filter(|_| may_define);
        let Some(own) = own.and_then(|item| self.block_of(&item)) else {
            return Vec::new();
        };
        let definitions = self.body().definitions.iter();
        definitions
            .filter(|found| found.holder == Some(own) && !found.in_quote)
            .collect()
    }

    // 項目の、本文のブロックの並びでの添字
    fn block_of(&self, item: &WrittenItem) -> Option<usize> {
        let on_line = self.items_on_line(item.marker.line);
        let order = on_line.iter().position(|other| other.id == item.id)?;
        let blocks = &self.body().blocks;
        let is_item = |index: &usize| {
            blocks.get(*index).is_some_and(|block| {
                matches!(block.kind, WrittenKind::Item { .. })
                    && block.lines.start == item.marker.line
            })
        };
        (0..blocks.len()).filter(is_item).nth(order)
    }

    // 項目の終わり end を、その下の、項目に入っている参照の定義まで広げたもの。定義だけの段落は木に残らないので、項目の終わりの行が
    // 定義より前になることがある
    fn with_definitions(&self, item: Option<WrittenItem>, end: u32) -> u32 {
        let mut below = self.lines.iter().skip(end as usize);
        let is_definition = below
            .find(|line| !is_blank(line))
            .is_some_and(|line| line.trim_start_matches([' ', '\t']).starts_with('['));
        let Some(item) = item.filter(|_| is_definition) else {
            return end;
        };
        let body = self.body();
        let Some(own) = self.block_of(&item) else {
            return end;
        };
        let is_inside = |holder: Option<usize>| {
            let around = |index: &usize| body.blocks.get(*index)?.holder;
            std::iter::successors(holder, around).any(|index| index == own)
        };
        let inside = body
            .definitions
            .iter()
            .filter(|found| is_inside(found.holder));
        inside.map(|found| found.lines.end).fold(end, u32::max)
    }

    /// 図に出ない包みか空の子の、最後の空でない行の次の行。終わりの決め方は block_end と同じ
    pub(super) fn wrapper_end(&self, index: u32) -> Option<u32> {
        let wrapper = self.wrappers.get(index as usize)?;
        let lines = wrapper.lines.as_ref()?;
        let end = match wrapper.level {
            Some(level) => self.section_end(lines.start, level),
            None => self.with_definitions(self.item(ItemId::Wrapper(index)), lines.end),
        };
        Some(self.filled_end(lines.start, end))
    }

    fn line_count(&self) -> u32 {
        u32::try_from(self.lines.len()).unwrap_or(u32::MAX)
    }

    // start の行の level の段の見出しの範囲の終わり
    fn section_end(&self, start: u32, level: u8) -> u32 {
        self.headings_from(start + 1)
            .find(|heading| heading.level <= level)
            .map_or_else(|| self.line_count(), |heading| heading.lines.start)
    }

    /// line かその下の行から始まる見出し (図に出ないものも。文書の順)
    pub(super) fn headings_from(&self, line: u32) -> impl Iterator<Item = WrittenHeading> + '_ {
        let mut nodes = self
            .nodes_from(line)
            .filter_map(|node| match self.tag_of(node)? {
                BlockTag::Heading(level) => Some(WrittenHeading {
                    id: ItemId::Node(node.id),
                    level,
                    lines: node.lines.clone()?,
                }),
                _ => None,
            })
            .peekable();
        let mut wrappers = (0..)
            .zip(self.wrappers.iter())
            .filter_map(move |(index, wrapper)| {
                let lines = wrapper.lines.clone().filter(|lines| lines.start >= line)?;
                Some(WrittenHeading {
                    id: ItemId::Wrapper(index),
                    level: wrapper.level?,
                    lines,
                })
            })
            .peekable();
        std::iter::from_fn(move || match (nodes.peek(), wrappers.peek()) {
            (Some(node), Some(wrapper)) if wrapper.lines.start < node.lines.start => {
                wrappers.next()
            }
            (Some(_), _) => nodes.next(),
            (None, _) => wrappers.next(),
        })
    }

    /// start から end の前までの、最後の空でない行の次の行。空でない行がなければ start
    pub(super) fn filled_end(&self, start: u32, end: u32) -> u32 {
        (start..end)
            .rev()
            .find(|&index| {
                self.lines
                    .get(index as usize)
                    .is_some_and(|line| !is_blank(line))
            })
            .map_or(start, |index| index + 1)
    }

    /// ノードが占める行 (ブロック) の範囲。1 行目から、ブロックの最後の空でない行まで (末尾の空行は入れない)。
    /// 消すか切り出す行。行を持たないノードは None
    pub(super) fn block_lines(&self, node: &OutlineNode) -> Option<Range<u32>> {
        let start = node.lines.as_ref()?.start;
        Some(start..self.block_end(node).max(start))
    }

    /// 項目が、見出しには書けない中身を持つか: 名前の 1 行と、子と、詳細に読む引用のほかの空でない行 (名前の続きの行、続きの段落、
    /// 表、コード、参照の定義など。markdag キーのない文書では引用も)
    pub(super) fn has_continuation(&self, node: &OutlineNode) -> bool {
        let (NodeKind::Item, Some(range), Some(first)) = (
            self.kind_of(node),
            node.lines.as_ref(),
            self.first_line(node),
        ) else {
            return false;
        };
        let head = self.head_of(node);
        // 名前が 1 行目になければ、1 行目は印だけでなければならない
        let is_bare = first.body.is_empty() && !first.task;
        if head.holds_item || (head.name_line != Some(first.index) && !is_bare) {
            return true;
        }
        let mut own = vec![false; (range.end - range.start) as usize];
        let mut cover = |lines: &LineRange| {
            let within = |line: u32| (line.max(range.start).min(range.end) - range.start) as usize;
            if let Some(covered) = own.get_mut(within(lines.start)..within(lines.end)) {
                covered.fill(true);
            }
        };
        for line in std::iter::once(first.index).chain(head.name_line) {
            cover(&LineRange {
                start: line,
                end: line + 1,
            });
        }
        self.children(node)
            .filter(|child| self.wrapper_of(child.id).is_none())
            .filter_map(|child| child.lines.as_ref())
            .for_each(&mut cover);
        self.wrappers
            .iter()
            .filter(|wrapper| wrapper.node == Some(node.id) && wrapper.parent.is_none())
            .filter_map(|wrapper| wrapper.lines.as_ref())
            .for_each(&mut cover);
        self.detail_ranges(node).iter().for_each(&mut cover);
        (range.start..).zip(own).any(|(index, covered)| {
            !covered
                && self
                    .lines
                    .get(index as usize)
                    .is_some_and(|line| !is_blank(line))
        })
    }

    /// 解析が詳細に読んだ引用ブロックの行の範囲 (文書の順)
    pub(super) fn detail_ranges(&self, node: &OutlineNode) -> &[LineRange] {
        self.quotes_of(node)
            .map_or(&[], |quotes| quotes.lines.as_slice())
    }

    /// 最初の子の 1 行目 (子がなければ自分の行の終わり)
    pub(super) fn children_start(&self, node: &OutlineNode) -> u32 {
        let Some(range) = node.lines.as_ref() else {
            return 0;
        };
        self.first_child(node)
            .and_then(|child| child.lines.as_ref())
            .map_or(range.end, |child| child.start.min(range.end))
            .max(range.start + 1)
    }

    /// 詳細の行に、行頭に > のない引用の続き (怠惰な続きの行) があるか
    pub(super) fn has_lazy_detail_lines(&self, node: &OutlineNode) -> bool {
        self.detail_lines(node).into_iter().any(|index| {
            self.lines.get(index as usize).is_some_and(|line| {
                !split_carriage(line)
                    .0
                    .trim_start_matches([' ', '\t'])
                    .starts_with('>')
            })
        })
    }

    /// 詳細の原文: 詳細の行を文書の順に 1 行ずつ、引用の行は字下げと `>` とそのあとの空白 1 つを外し、
    /// 怠惰な続きの行 (行頭に > のない引用の続き) は行頭の空白を外して \n でつなぐ
    pub(super) fn details_of(&self, node: &OutlineNode) -> Option<String> {
        self.quoted_lines(&self.detail_lines(node))
    }

    /// 引用の行 (添字) の字を、details_of と同じ形につないだもの
    pub(super) fn quoted_lines(&self, lines: &[u32]) -> Option<String> {
        let rows: Vec<&str> = lines
            .iter()
            .filter_map(|index| self.lines.get(*index as usize))
            .map(|line| without_quote_mark(line))
            .collect();
        (!rows.is_empty()).then(|| rows.join("\n"))
    }

    /// 解析が詳細に読んだ引用ブロックの原文。印の外し方は details_of と同じで、行は解析のときの範囲から取る
    /// (引用に見えるだけの行と、HTML の中の属性は読まない)。lines は、範囲と同じ数え方で分けた原文の行
    pub(crate) fn quoted_text(&self, node: &OutlineNode, lines: &[&str]) -> Option<String> {
        let rows: Vec<&str> = (self.quotes_of(node)?.lines.iter())
            .filter_map(|range| lines.get(range.start as usize..range.end as usize))
            .flatten()
            .filter(|line| !is_blank(line))
            .map(|line| without_quote_mark(line))
            .collect();
        (!rows.is_empty()).then(|| rows.join("\n"))
    }

    /// 詳細を除いた、ノードの内容の HTML
    pub(crate) fn html_without_details<'n>(&'n self, node: &'n OutlineNode) -> &'n str {
        self.quotes_of(node)
            .map_or(&node.html, |quotes| &quotes.plain)
    }

    fn quotes_of(&self, node: &OutlineNode) -> Option<&DetailSource> {
        let index = (node.id as usize).checked_sub(1)?;
        self.quotes.get(index)?.as_ref()
    }

    /// 詳細として編集できる引用の行の範囲 (文書の順)
    pub(super) fn editable_quotes_of(&self, node: &OutlineNode) -> &[LineRange] {
        (node.id as usize)
            .checked_sub(1)
            .and_then(|index| self.editable_quotes.get(index))
            .map_or(&[], Vec::as_slice)
    }

    /// 詳細の行の添字 (文書の順)。解析が渡す、編集できる引用の空でない行。引用の中の怠惰な続きの行を含み、
    /// 項目の 1 行目に書いた引用は含まない。markdag キーのない文書の、図に出ていない引用も含む
    pub(super) fn detail_lines(&self, node: &OutlineNode) -> Vec<u32> {
        self.editable_quotes_of(node)
            .iter()
            .flat_map(|lines| lines.start..lines.end)
            .filter(|index| {
                self.lines
                    .get(*index as usize)
                    .is_some_and(|line| !is_blank(line))
            })
            .collect()
    }
}

// 引用の行から、字下げと `>` とそのあとの空白 1 つを外したもの。`>` のない続きの行は、行頭の空白だけを外す
fn without_quote_mark(line: &str) -> &str {
    let content = split_carriage(line).0.trim_start_matches([' ', '\t']);
    match content.strip_prefix('>') {
        Some(after) => after.strip_prefix(' ').unwrap_or(after),
        None => content,
    }
}

fn split_first_line<'s>(
    line: &'s str,
    index: u32,
    heading: bool,
    extracted: bool,
    written: &WrittenHead,
) -> FirstLine<'s> {
    let (content, carriage) = split_carriage(line);
    // 末尾の印は解析と同じく、markdag キーのある文書の、印を読む形の行でだけ読む。下線の見出しの字は、リストの印の形でも読まない
    let has_marks = is_mark_line(content) && (!heading || content.starts_with('#'));
    let marks_start = if extracted && has_marks {
        trailing_marks(content)
            .first()
            .map_or(content.len(), |mark| mark.start)
    } else {
        content.len()
    };
    let head = &content[..marks_start];
    let outer = written
        .marker
        .and_then(|marker| content.get(..marker.start as usize))
        .filter(|outer| marks_start >= outer.len() && !is_blank(outer))
        .unwrap_or_default();
    let start = outer.len();
    let atx = heading && ATX_LEAD.is_match(head);
    let lead_regex: &Regex = if !heading {
        &ITEM_LEAD
    } else if atx {
        &ATX_LEAD
    } else {
        &SETEXT_LEAD
    };
    let mut lead_end = start
        + lead_regex
            .find(&head[start..])
            .map_or(0, |found| found.end());
    let marker_end = lead_end;
    if written.holds_item {
        return FirstLine {
            index,
            outer,
            lead: &content[start..marker_end],
            marker: &content[start..marker_end],
            nested: &content[marker_end..],
            body: "",
            rest: "",
            marks: "",
            carriage,
            marked: false,
            task: false,
            can_mark: true,
        };
    }
    let task = match TASK_LEAD
        .find(&head[lead_end..])
        .filter(|_| written.task_mark.is_some())
    {
        Some(found) => {
            lead_end += found.end();
            true
        }
        None => false,
    };
    let after_lead = &head[lead_end..];
    let closing_start = if atx {
        ATX_CLOSING
            .find(after_lead)
            .map_or(after_lead.len(), |found| found.start())
    } else {
        after_lead.len()
    };
    let body = after_lead[..closing_start].trim_end_matches([' ', '\t']);
    let body_end = lead_end + body.len();
    FirstLine {
        index,
        outer,
        lead: &content[outer.len()..lead_end],
        marker: &content[outer.len()..marker_end],
        nested: "",
        body,
        rest: &content[body_end..],
        marks: &content[marks_start..],
        carriage,
        marked: marks_start < content.len(),
        task,
        can_mark: !heading || (atx && content.starts_with('#')),
    }
}

pub(super) fn inspect(source: &str, target: &NodeTarget) -> Option<InspectNodeResult> {
    let read = ParsedSource::read(source);
    let node = read.find(target)?;
    let kind = read.kind_of(node);
    let first = read.first_line(node);
    // 種類ごとにできること: 名前、削除、付け替え、詳細、子、兄弟
    let (can_rename, can_delete, can_move, can_have_details, can_add_child, can_add_sibling) =
        match kind {
            NodeKind::Heading => (true, true, true, true, true, true),
            NodeKind::Item => (true, true, true, true, true, true),
            NodeKind::Block => (false, true, true, false, false, false),
            NodeKind::Root => (false, false, false, false, true, true),
        };
    // ルートは消せず動かせない。ルートの兄弟は子として足すので、兄弟は子と同じ
    let root = node.parent.is_none();
    // 行を持たないルートの名前は frontmatter の title なので、名前を変えられ、初めの値は原文の title の文字
    let titled = is_titled_root(&read, node);
    Some(InspectNodeResult {
        id: node.id,
        kind,
        label: if titled {
            title_label(&read, node)
        } else {
            label_of(&read, node)
        },
        details: read.details_of(node),
        task: node.task.is_some(),
        can_rename: can_rename || titled,
        can_delete: can_delete && !root,
        can_move: can_move && !root,
        can_have_details,
        can_add_child,
        can_add_sibling: if root { can_add_child } else { can_add_sibling },
        // 印を読まない見出し (下線の見出しと行頭に空白のある見出し) も、ATX の見出しに書き直せれば書ける
        can_mark: first.as_ref().is_some_and(|first| first.can_mark)
            || atx_heading(&read, node).is_some(),
        can_toggle_task: can_toggle(&read, node),
    })
}

/// 名前が frontmatter の title のルートか: 本文に行を持たないルート (最上位のノードが 0 か 2 つ以上の文書のルート)。
/// 名前の変更は title を書き換える
pub(super) fn is_titled_root(read: &ParsedSource<'_>, node: &OutlineNode) -> bool {
    node.parent.is_none() && read.kind_of(node) == NodeKind::Root
}

/// 行を持たないルートの名前の入力の初めの値: 原文の title の文字 (YAML として読んだ値を 1 行にしたもの)。項目の名前の入力が
/// 1 行目の本文から始まるのと同じく、図の名前に読む前の書式の記法と文字参照を含む。title が文字でなければ図の名前
pub(super) fn title_label(read: &ParsedSource<'_>, node: &OutlineNode) -> String {
    match &read.parsed.frontmatter {
        JsValue::Object(map) => match map.get("title") {
            Some(JsValue::String(title)) => normalize_label(title),
            _ => node.ref_text.clone(),
        },
        _ => node.ref_text.clone(),
    }
}

/// 解析し直した原文のモデル (グループの定義と所属、タグのキーの定義を読む)
pub(super) fn model_of(read: &ParsedSource<'_>) -> GraphModel {
    build_model(
        &read.parsed.nodes,
        &read.parsed.frontmatter,
        Some(&read.lines.join("\n")),
        &ModelOptions::default(),
    )
}

/// 断る理由の文に入れるノードの名前。名前が空のノードは #id
pub(super) fn display_name(node: &OutlineNode) -> String {
    if node.ref_text.is_empty() {
        format!("#{}", node.id)
    } else {
        node.ref_text.clone()
    }
}

/// ノードの 1 行目の行の添字。行を持たないノードは None
pub(super) fn start_line(node: &OutlineNode) -> Option<u32> {
    node.lines.as_ref().map(|lines| lines.start)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_blocks_regexes_compile() {
        LazyLock::force(&ITEM_LEAD);
        LazyLock::force(&ATX_LEAD);
        LazyLock::force(&SETEXT_LEAD);
        LazyLock::force(&TASK_LEAD);
        LazyLock::force(&ATX_CLOSING);
    }

    fn named<'p>(read: &'p ParsedSource<'_>, ref_text: &str) -> &'p OutlineNode {
        read.parsed
            .nodes
            .iter()
            .find(|node| node.ref_text == ref_text)
            .unwrap_or_else(|| panic!("「{ref_text}」のノードがある"))
    }

    #[test]
    fn edit_blocks_heading_block_holds_paragraphs_and_tables_up_to_the_next_node_outside_it() {
        // 0 # R / 1 空 / 2 ## A / 3 空 / 4 本文 / 5 空 / 6 | t | / 7 | - | / 8 空 / 9 ## B / 10 - x / 11 (末尾)
        let source = "# R\n\n## A\n\n本文\n\n| t |\n| - |\n\n## B\n- x\n";
        let read = ParsedSource::read(source);
        // 末尾の空行 (8) は入れない
        assert_eq!(read.block_lines(named(&read, "A")), Some(2..8));
        assert_eq!(read.block_end(named(&read, "A")), 8);
        assert_eq!(read.block_lines(named(&read, "B")), Some(9..11));
        // 配下でないノードがあとにないルートは、本文の最後の行まで
        assert_eq!(read.block_lines(named(&read, "R")), Some(0..11));
    }

    #[test]
    fn edit_blocks_item_block_holds_details_and_nested_items_but_not_the_blank_after() {
        // 3 # R / 4 - a / 5     > d / 6     - b / 7 空 / 8 - c / 9 (末尾)
        let source = "---\nmarkdag:\n---\n# R\n- a\n    > d\n    - b\n\n- c\n";
        let read = ParsedSource::read(source);
        assert_eq!(read.block_lines(named(&read, "a")), Some(4..7));
        assert_eq!(read.block_end(named(&read, "a")), 7);
        assert_eq!(read.block_lines(named(&read, "b")), Some(6..7));
        assert_eq!(read.block_lines(named(&read, "c")), Some(8..9));
    }

    #[test]
    fn edit_blocks_a_root_without_a_line_spans_the_whole_body() {
        // 見出しがなく最上位のブロックが 2 つ: ルートは行を持たず、子はブロックの最後の空でない行 (6) のあとに足す
        let source = "---\ntitle: T\nmarkdag:\n---\n- a\n\n1. b\n\n";
        let read = ParsedSource::read(source);
        let root = &read.parsed.nodes[0];
        assert!(root.lines.is_none());
        assert_eq!(read.block_lines(root), None);
        assert_eq!(read.block_end(root), 7);
    }

    #[test]
    fn edit_blocks_ordered_items_are_told_by_their_number_marker() {
        for (source, ordered) in [
            ("# R\n1. a\n", true),
            ("# R\n3) a\n", true),
            ("# R\n- a\n", false),
            ("# R\n* [x] a\n", false),
            ("# R\n10. [ ] a\n", true),
        ] {
            let read = ParsedSource::read(source);
            assert_eq!(
                read.list_number(&read.parsed.nodes[1]).is_some(),
                ordered,
                "{source:?}"
            );
        }
    }
}
