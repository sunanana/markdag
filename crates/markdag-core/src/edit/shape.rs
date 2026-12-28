// 原文なし。
// 書くノードの行の形と字下げの書き方。足す行の行頭 (ATX の見出しの # の並びか、字下げとリストの印) を、並ぶノード
// (親の最後の子か自分) の形か、子のないときの形から決める。自分の前に並べる兄弟は自分と同じ番号で書く (後ろの番号は振り直しが書き直す)。
// 2 つ以上の項目を全部同じ番号で書いたリスト (「1. 1. 1.」のように番号を表示に任せる書き方) に並べる項目は、どの側でもその番号で書く。
// 入れ子の項目の字下げの桁は文書の入れ子の幅から求め、タブを使う文書では 4 桁ごとのタブと残りの空白で書く。
// 書いた行の前後にはさむ空行 (見出しの前後と、段落の前の項目) もここで決める。付け替えで動かすブロックは、移す先での形で
// 行頭を書き直し、2 行目からの字下げを新しい内容の桁に合わせ (元の内容の桁より深い所の字は原文のまま)、配下の見出しの段をずらす
// (6 段を超えるものと、項目にした見出しの配下の見出しは入れ子の項目にする)。番号付きの項目の番号の振り直しでは、1 行目の数字だけを
// 書き直し、桁が増えて子と詳細の字下げが新しい内容の桁に届かなくなるときだけ、届くだけずらす。
// 桁はタブを次の 4 の倍数の桁まで進めて数える (CommonMark のタブ止め)。1 行に印が 2 つ以上並ぶ項目 (`- 1. a`) では、前に並ぶ外側の印も
// 同じ桁の空白とみなして数える。
use std::sync::LazyLock;

use regex::Regex;

use super::blocks::{FirstLine, ParsedSource, WrittenHeading};
use super::cutting::{is_bare_marker, needs_blank_before_bare_marker, reads_as_break};
use super::first_line::{definition_as_text, definition_row};
use super::items::{ItemId, WrittenItem};
use super::lines::{is_blank, split_carriage};
use super::names::{heading_body, joined_body, reshaped_body, without_marks};
use super::verify::MovedHeading;
use crate::parse::{
    BlockTag, FenceLine, Fences, LineBlock, continues_text, joins_above, line_block,
};
use crate::types::{NodeKind, OutlineNode};

// 項目の行頭: 字下げ、印 (箇条の字か、番号と区切り)、印のあとの空白
static ITEM_LEAD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^([ \t]*)([-*+]|[0-9]+[.)])([ \t]*)").expect("固定の正規表現"));
// 項目の行 (印のあとに空白か行末)
static ITEM_LINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[ \t]*(?:[-*+]|[0-9]{1,9}[.)])(?:[ \t]|$)").expect("固定の正規表現")
});
// ATX の見出しの行 (行頭の空白は 3 つまで)
static ATX_LINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^ {0,3}#{1,6}(?:[ \t]|$)").expect("固定の正規表現"));

const TAB_STOP: usize = 4;
// 文書に入れ子の項目がないときの入れ子の幅
const DEFAULT_NESTING: usize = 4;

// この幅だけ内容の桁より深い行は、字下げのコードに読まれる
const CODE_INDENT: usize = 4;
// 印のあとの空白がこの幅を超えると、項目の内容は字下げのコードになる (内容の桁は印の 1 つあと)
const MAX_MARKER_GAP: usize = 4;

/// 足す行の行頭の形
#[derive(Debug, Clone, PartialEq)]
pub(super) enum LineShape {
    /// ATX の見出し。段と、タスクの記号を付けるか
    Heading { level: u8, task: bool },
    /// リストの項目。indent は字下げの字、marker は印 (番号付きは番号と区切り) とそのあとの空白
    Item {
        indent: String,
        marker: String,
        task: bool,
    },
}

impl LineShape {
    /// 字下げのない `- ` の項目 (子のない 6 段の見出しと、行も子もないルートの子)
    pub(super) fn bullet() -> Self {
        LineShape::Item {
            indent: String::new(),
            marker: "- ".to_string(),
            task: false,
        }
    }

    /// 同じ桁の、別のリストに読まれる印の項目。番号付きの項目と見出しは None
    pub(super) fn with_other_bullet(&self) -> Option<Self> {
        let LineShape::Item {
            indent,
            marker,
            task,
        } = self
        else {
            return None;
        };
        let bullet = marker.chars().next()?;
        let other = match bullet {
            '+' => '-',
            '-' | '*' => '+',
            _ => return None,
        };
        Some(LineShape::Item {
            indent: indent.clone(),
            marker: marker.replacen(bullet, &other.to_string(), 1),
            task: *task,
        })
    }

    /// 本文の前に置く行頭。タスクの記号は、並ぶノードの状態によらず未着手の `[ ] `
    pub(super) fn lead(&self) -> String {
        let task = if self.task() { "[ ] " } else { "" };
        match self {
            LineShape::Heading { level, .. } => {
                format!("{} {task}", "#".repeat(usize::from(*level)))
            }
            LineShape::Item { indent, marker, .. } => format!("{indent}{marker}{task}"),
        }
    }

    /// 項目の印の始まり (書いた行の中のバイトの位置)。見出しは None
    pub(super) fn marker_start(&self) -> Option<u32> {
        match self {
            LineShape::Heading { .. } => None,
            LineShape::Item { indent, .. } => u32::try_from(indent.len()).ok(),
        }
    }

    pub(super) fn is_heading(&self) -> bool {
        matches!(self, LineShape::Heading { .. })
    }

    pub(super) fn task(&self) -> bool {
        match self {
            LineShape::Heading { task, .. } | LineShape::Item { task, .. } => *task,
        }
    }

    /// 見出しは段、項目は Li (書いた行が読まれるはずの要素の種類)
    pub(super) fn tag(&self) -> BlockTag {
        match self {
            LineShape::Heading { level, .. } => BlockTag::Heading(*level),
            LineShape::Item { .. } => BlockTag::Li,
        }
    }

    /// 番号付きの項目か
    pub(super) fn is_numbered(&self) -> bool {
        matches!(self, LineShape::Item { marker, .. } if marker.starts_with(|c: char| c.is_ascii_digit()))
    }

    /// 書いた行の前後の空行の決め方
    pub(super) fn spacing(&self) -> Spacing {
        match self {
            LineShape::Heading { .. } => Spacing::Apart,
            LineShape::Item { .. } => Spacing::Item(self.content_column()),
        }
    }

    // 項目の字下げの字 (見出しは空)
    fn indent(&self) -> &str {
        match self {
            LineShape::Heading { .. } => "",
            LineShape::Item { indent, .. } => indent,
        }
    }

    /// 項目の内容の桁 (字下げ、印、印のあとの空白を進めた桁)。見出しは 0
    pub(super) fn content_column(&self) -> usize {
        match self {
            LineShape::Heading { .. } => 0,
            LineShape::Item { indent, marker, .. } => advance(advance(0, indent), marker),
        }
    }
}

/// 兄弟を書く側。After は node のブロックのあと、Before は node の 1 行目の前
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Side {
    After,
    Before,
}

// 足す項目の番号の書き方。Next は並ぶ項目に書いた番号 + 1、Same は同じ番号
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Numbering {
    Next,
    Same,
}

/// 書いた行の前後にはさむ空行の決め方
pub(super) enum Spacing {
    /// 見出しと、表とコードと画像: 前の行と次の行が空でなければ、それぞれ空行をはさむ
    Apart,
    /// リストの項目 (内容の桁): 次の行が段落の行なら、段落が項目に吸い込まれないよう後ろにはさむ
    Item(usize),
    /// 表、コード、画像のあとか小見出しの前で新しいリストを始める項目 (内容の桁): 前の行が空でも項目の行でもなければ前に、
    /// 次の行が段落の行か見出しなら後ろにはさむ
    NewList(usize),
}

/// 文書の入れ子の字下げの書き方。入れ子の幅 (入れ子の項目の字下げの差の最小。なければ None) と、
/// リスト項目の字下げにタブを使う文書か。付け替えでは、ブロックを切り出す前の文書で数える
pub(super) struct Indentation {
    width: Option<usize>,
    tabs: bool,
}

impl Indentation {
    pub(super) fn of(read: &ParsedSource<'_>) -> Self {
        Indentation {
            width: nesting_width(read),
            tabs: uses_tabs(read),
        }
    }

    // 内容の幅が content の項目の下に入れ子の項目を書く字下げの幅。内容の桁より 4 桁以上深い字下げはコードに読まれるので、
    // 文書の幅がそれより広ければ内容の桁にそろえる
    fn width_under(&self, content: usize) -> usize {
        let width = self.width.unwrap_or(DEFAULT_NESTING).max(content);
        if width < content + CODE_INDENT {
            width
        } else {
            content
        }
    }
}

// 項目の 1 行目の行頭 (タスクの記号の前まで)
struct ItemLead<'s> {
    // 同じ行で前に並ぶ外側の印
    outer: &'s str,
    indent: &'s str,
    marker: &'s str,
    gap: &'s str,
    // 印のあとの広い空白を、字下げのコードに読む文書か (読まない文書では、コードの字下げの分を除いて文字に読む)
    reads_code: bool,
}

impl<'s> ItemLead<'s> {
    fn of(read: &ParsedSource<'_>, first: &FirstLine<'s>) -> Option<Self> {
        Self::read(first.outer, first.lead, !read.parsed.extracted)
    }

    fn read(outer: &'s str, lead: &'s str, reads_code: bool) -> Option<Self> {
        let found = ITEM_LEAD.captures(lead)?;
        Some(ItemLead {
            outer,
            indent: found.get(1)?.as_str(),
            marker: found.get(2)?.as_str(),
            gap: found.get(3).map_or("", |gap| gap.as_str()),
            reads_code,
        })
    }

    fn indent_column(&self) -> usize {
        advance(advance(0, self.outer), self.indent)
    }

    // 同じリストの、ほかの行に書く項目の字下げ
    fn sibling_indent(&self, tabs: bool) -> String {
        if self.outer.is_empty() {
            self.indent.to_string()
        } else {
            write_indent(self.indent_column(), tabs || self.outer.contains('\t'))
        }
    }

    // 印のあとの空白の幅
    fn gap_width(&self) -> usize {
        let marker_end = advance(self.indent_column(), self.marker);
        advance(marker_end, self.gap) - marker_end
    }

    // 内容の桁の、字下げからの幅。印のあとの空白がないか、コードに読む広さなら、印の 1 つあと
    fn content_width(&self) -> usize {
        let marker_end = advance(self.indent_column(), self.marker);
        marker_end + self.content_gap() - self.indent_column()
    }

    // 印の終わりから内容の桁までの幅
    fn content_gap(&self) -> usize {
        match self.gap_width() {
            0 => 1,
            gap @ 1..=MAX_MARKER_GAP => gap,
            _ if self.reads_code => 1,
            gap => (gap - 1) % MAX_MARKER_GAP + 1,
        }
    }

    // この項目の下に入れ子で書く項目の行頭。is_bare は、この項目の行が印だけか
    fn nested(&self, is_bare: bool, indentation: &Indentation) -> LineShape {
        let tabs = self.indent.contains('\t') || self.outer.contains('\t') || indentation.tabs;
        let follows_content =
            is_bare || (!self.outer.is_empty() && indentation.width.is_none() && !tabs);
        let width = if follows_content {
            self.content_width()
        } else {
            indentation.width_under(self.content_width())
        };
        LineShape::Item {
            indent: write_indent(self.indent_column() + width, tabs),
            marker: "- ".to_string(),
            task: false,
        }
    }

    // 番号付きの印の番号 (数字の部分)。箇条の字の印は None
    fn number(&self) -> Option<&'s str> {
        self.marker.strip_suffix(['.', ')'])
    }

    // 並べる項目の印とそのあとの空白。番号付きは、numbering が Next なら原文に書いた番号 + 1、Same なら同じ番号で、
    // 区切り (. か )) を保つ
    fn marker_numbered(&self, numbering: Numbering) -> String {
        let marker = match self.number() {
            Some(number) if numbering == Numbering::Next => {
                let delimiter = &self.marker[number.len()..];
                let next = number
                    .parse::<u64>()
                    .map_or_else(|_| number.to_string(), |value| (value + 1).to_string());
                format!("{next}{delimiter}")
            }
            _ => self.marker.to_string(),
        };
        let gap = advance(0, self.gap);
        let gap = if gap == 0 || gap > MAX_MARKER_GAP {
            " "
        } else {
            self.gap
        };
        format!("{marker}{gap}")
    }
}

/// node と同じ形で次に並べる行頭 (最後の子にそろえる子の形)。sibling_shape の After
pub(super) fn next_shape(read: &ParsedSource<'_>, node: &OutlineNode) -> Option<LineShape> {
    sibling_shape(read, node, Side::After)
}

/// node の兄弟として side に並べる行頭。見出しは同じ段の ATX (下線の見出しも ATX)、項目は同じ字下げと印
/// (番号付きは After なら番号 + 1、Before なら同じ番号。node が全部同じ番号のリストの項目なら、どちらの側でも同じ番号)。
/// node の行に外側の印が並ぶとき、Before の行は外側の印を受け取る (node の行の外側の印は、呼ぶ側が inner_line で空白にする)。
/// タスクなら未着手の記号を付ける。見出しと項目のほかは None
pub(super) fn sibling_shape(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    side: Side,
) -> Option<LineShape> {
    let first = read.first_line(node)?;
    match read.tag_of(node)? {
        BlockTag::Heading(level) => Some(LineShape::Heading {
            level,
            task: first.task,
        }),
        BlockTag::Li => {
            let lead = ItemLead::of(read, &first)?;
            let same = side == Side::Before
                || read
                    .list_of(node)
                    .is_some_and(|list| same_number_list(read, list));
            let numbering = if same {
                Numbering::Same
            } else {
                Numbering::Next
            };
            let indent = match side {
                Side::Before if !first.outer.is_empty() => first.outer.to_string(),
                _ => lead.sibling_indent(uses_tabs(read)),
            };
            Some(LineShape::Item {
                indent,
                marker: lead.marker_numbered(numbering),
                task: first.task,
            })
        }
        _ => None,
    }
}

/// node の行の外側の印を、同じ桁の空白にした行 (行末の \r を含む)。外側の印がなければ None
pub(super) fn inner_line(read: &ParsedSource<'_>, node: &OutlineNode) -> Option<String> {
    let first = read.first_line(node)?;
    if first.outer.is_empty() {
        return None;
    }
    let line = read.lines.get(first.index as usize)?;
    let indent = ItemLead::of(read, &first)?.sibling_indent(uses_tabs(read));
    Some(format!("{indent}{}", line.get(first.outer.len()..)?))
}

/// リストが、2 つ以上の項目を全部同じ番号で書いた番号付きのリスト (「1. 1. 1.」「3. 3.」「1) 1)」のように
/// 番号を表示に任せる書き方) か。足す (上、下、末尾、子を足す、移す先、合流)、消す、移すのどの操作のあとも全部の項目を同じ番号で書くので、
/// 足す項目もその番号で書き、振り直さない。項目が 1 つのリストは連番として扱う
pub(super) fn same_number_list(read: &ParsedSource<'_>, list: u32) -> bool {
    let items = read.list_items(list);
    let mut numbers = items.iter().map(|item| written_number(read, item));
    let Some(Some(first)) = numbers.next() else {
        return false;
    };
    items.len() >= 2 && numbers.all(|number| number == Some(first))
}

/// 番号付きのリストの項目に書いた番号。番号付きの項目でないか、番号が読めなければ None
pub(super) fn written_number(read: &ParsedSource<'_>, item: &WrittenItem) -> Option<u64> {
    lead_of(read, item)?.number()?.parse().ok()
}

fn lead_of<'s>(read: &ParsedSource<'s>, item: &WrittenItem) -> Option<ItemLead<'s>> {
    let line = split_carriage(read.lines.get(item.marker.line as usize)?).0;
    let (outer, lead) = line.split_at_checked(item.marker.start as usize)?;
    ItemLead::read(outer, lead, !read.parsed.extracted)
}

/// 番号付きの項目のブロックを、1 行目の番号を number に書き直した行 (行末の \r は行のまま)。字下げ、区切り (. か ))、
/// 印のあとの空白と、1 行目のそのあとの字 (タスクの記号、本文、末尾の印) はそのまま残す。番号の桁が増えて、2 行目からの子と詳細の
/// 字下げが新しい本文の位置に届かない (この項目の子のままでなくなる) ときだけ、届くだけ同じ幅でずらす (孫や詳細の続きも同じだけ。
/// フェンスのコードの中の行は字のまま)。元の本文の位置より浅い行 (段落や引用の怠惰な続きの行) は、字下げによらず続きに読まれるので
/// ずらさない。届いているときと、桁が減るときは字下げを変えない。番号付きの項目でなければ None
pub(super) fn renumbered_lines(
    read: &ParsedSource<'_>,
    item: &WrittenItem,
    number: u64,
    indentation: &Indentation,
) -> Option<Vec<String>> {
    let range = item.lines.clone();
    let lines = read.lines.get(range.start as usize..range.end as usize)?;
    let lead = lead_of(read, item)?;
    let digits = lead.number()?;
    let marker = format!("{number}{}", &lead.marker[digits.len()..]);
    let renumbered = ItemLead {
        marker: &marker,
        ..lead
    };
    let (head, rest) = lines.split_first()?;
    let (content, own) = split_carriage(head);
    let tail = content.get(lead.outer.len() + lead.marker.len()..)?;
    // 行の位置を変えない書き直しなので、行末の \r は行が持つものだけ (文書の改行を足さない)
    let writer = LineWriter {
        carriage: "",
        tabs: indentation.tabs || lead.outer.contains('\t'),
    };
    let mut out = Vec::with_capacity(lines.len());
    out.push(writer.ended(&format!("{}{marker}{tail}", lead.outer), own));
    let old_column = lead.indent_column() + lead.content_width();
    let to = renumbered.indent_column() + renumbered.content_width();
    // この項目の中の行 (元の本文の位置より深い行) のうち、いちばん浅い字下げ。新しい本文の位置に届かなければ、そこから届くまでずらす
    let shallowest = rest
        .iter()
        .map(|line| split_carriage(line).0)
        .filter(|line| !is_blank(line))
        .map(indent_column)
        .filter(|&indent| indent >= old_column)
        .min();
    let from = match shallowest {
        Some(indent) if indent < to => indent,
        _ => to,
    };
    let code = inside_fences(read, range.start, lines.len());
    out.extend(
        rest.iter()
            .zip(code.get(1..).unwrap_or_default())
            .map(|(line, code)| {
                let (content, own) = split_carriage(line);
                if !is_blank(content) && indent_column(content) < old_column {
                    writer.ended(content, own)
                } else {
                    writer.shifted(line, from, to, *code)
                }
            }),
    );
    Some(out)
}

/// 子のない項目の子の行頭: 親の字下げの桁に足す幅を足した桁の `- `。足す幅は文書の入れ子の幅の最小 (なければ 4) で、
/// 親の内容の桁 (印と後ろの空白の幅) より小さければ内容の桁にそろえる (そろえないと親の段落の続きに読まれる)。
/// 親の行に外側の印が並び、文書に入れ子の幅の手がかりがないときと、親の行が印だけのとき (印のすぐ次の行の、内容の桁より深い字下げは
/// コードに読まれうる) は、内容の桁にそろえる
pub(super) fn nested_shape(
    read: &ParsedSource<'_>,
    parent: &OutlineNode,
    indentation: &Indentation,
) -> Option<LineShape> {
    let first = read.first_line(parent)?;
    let has_no_name = read.head_of(parent).name_line.is_none() && first.body.is_empty();
    let is_bare = has_no_name && !first.task;
    Some(ItemLead::of(read, &first)?.nested(is_bare, indentation))
}

/// 項目の内容の桁までの字下げ
pub(super) fn content_indent(read: &ParsedSource<'_>, node: &OutlineNode) -> Option<String> {
    let first = read.first_line(node)?;
    let lead = ItemLead::of(read, &first)?;
    let tabs = uses_tabs(read) || first.outer.contains('\t');
    Some(write_indent(
        lead.indent_column() + lead.content_width(),
        tabs,
    ))
}

/// 図に出ていない空の項目の、子の行頭 (決め方は nested_shape と同じ)
pub(super) fn nested_in_blank(
    read: &ParsedSource<'_>,
    item: &WrittenItem,
    indentation: &Indentation,
) -> Option<LineShape> {
    Some(lead_of(read, item)?.nested(true, indentation))
}

/// 図に出ていない空の項目の、次に並べる行頭
pub(super) fn next_to_blank(read: &ParsedSource<'_>, item: &WrittenItem) -> Option<LineShape> {
    let lead = lead_of(read, item)?;
    Some(LineShape::Item {
        indent: lead.sibling_indent(uses_tabs(read)),
        marker: lead.marker_numbered(Numbering::Next),
        task: false,
    })
}

/// 表、コード、画像のあとで、前のリストの項目 node と同じ種類の印の新しいリストを始める行頭。番号は 1 から。
/// 表、コード、画像を子に持つのは見出しと文書だけなので、字下げはない
pub(super) fn new_list_shape(read: &ParsedSource<'_>, node: &OutlineNode) -> Option<LineShape> {
    let first = read.first_line(node)?;
    let lead = ItemLead::of(read, &first)?;
    let marker = match lead.number() {
        Some(number) => format!("1{} ", &lead.marker[number.len()..]),
        None => format!("{} ", lead.marker),
    };
    Some(LineShape::Item {
        indent: String::new(),
        marker,
        task: false,
    })
}

/// 書く行の前と後ろに空行をはさむか。見出しと、表とコードと画像は、前の行と次の行が空でなければそれぞれはさむ。
/// 項目は、次の行が段落の行 (空でなく、項目でも見出しでもなく、字下げが書く項目の内容の桁より浅い) なら、
/// 段落が項目に吸い込まれないよう後ろにはさむ。前か次の行がない (文書の先頭か、改行で終わらない文書の末尾) ときは、
/// その側にははさまない
pub(super) fn blank_lines_around(
    spacing: &Spacing,
    previous: Option<&str>,
    next: Option<&str>,
) -> (bool, bool) {
    let filled = |line: Option<&str>| line.is_some_and(|line| !is_blank(line));
    match spacing {
        Spacing::Apart => (filled(previous), filled(next)),
        Spacing::Item(content_column) => (
            false,
            next.is_some_and(|line| is_paragraph_line(line, *content_column)),
        ),
        Spacing::NewList(content_column) => (
            previous.is_some_and(|line| !is_blank(line) && !ITEM_LINE.is_match(line)),
            next.is_some_and(|line| is_atx_line(line) || is_paragraph_line(line, *content_column)),
        ),
    }
}

/// 付け替えで動かすノードのブロックを書き直したもの
pub(super) struct MovedLines {
    pub(super) lines: Vec<String>,
    /// 動かす部分の中の見出し (動かすノード自身も) の、書いた形
    pub(super) headings: Vec<MovedHeading>,
}

/// 付け替えで動かすノードのブロックを、移す先での形 shape で書き直した行 (行末の \r を含む。\r のない行には文書の改行の \r を付ける)。
/// shape が None (表、コード、画像) は行をそのまま写す。
/// - 項目を項目で書く: 1 行目の行頭 (字下げと印) を差し替え、2 行目からは元の 1 行目の内容の桁からの相対の字下げを保って
///   新しい内容の桁に合わせる。タスクの記号と状態は行の中身として残す
/// - 項目を見出しで書く: 1 行目を ATX の見出しにし、子の行は最初の子が字下げなしになるようにずらす。
///   詳細の行は字下げなしの引用になり、見出しの詳細に読まれる (子より後ろにもあれば、書いた順に見出しのすぐ下へ集める)。
///   見出しに書けない中身を持つ項目は、呼ぶ側が見出しで書かない。name があれば、印の次の行の名前をそれに替える
/// - 見出しを書く: 配下の見出し (図に出ないものも) は相対の段を保ってずらし、6 段を超えるものと、項目で書く見出しの配下の見出しは
///   入れ子の項目にする。段の変わる見出しは ATX で書き (下線の見出しは下線の行を消す)、項目にした見出しの配下の行はその項目の
///   内容の桁だけ字下げする
pub(super) fn moved_lines(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    shape: Option<&LineShape>,
    indentation: &Indentation,
    carriage: &str,
    name: Option<&str>,
) -> Option<MovedLines> {
    let range = read.block_lines(node)?;
    let lines = read.lines.get(range.start as usize..range.end as usize)?;
    let writer = LineWriter {
        carriage,
        tabs: indentation.tabs || shape.is_some_and(|shape| shape.indent().contains('\t')),
    };
    let block = MovedBlock {
        read,
        start: range.start,
        lines,
        code: inside_fences(read, range.start, lines.len()),
        writer,
    };
    let without_headings = |lines| MovedLines {
        lines,
        headings: Vec::new(),
    };
    match (read.kind_of(node), shape) {
        (NodeKind::Block, None) => Some(without_headings(
            lines
                .iter()
                .map(|line| block.writer.shifted(line, 0, 0, None))
                .collect(),
        )),
        (NodeKind::Item, Some(LineShape::Heading { level, .. })) => block
            .item_as_heading(node, *level, name)
            .map(without_headings),
        (NodeKind::Item, Some(LineShape::Item { indent, marker, .. })) => {
            let content = shape?.content_column();
            block
                .item_as_item(node, indent, marker, content)
                .map(without_headings)
        }
        (NodeKind::Heading, Some(shape)) => block.heading(shape, indentation),
        _ => None,
    }
}

// ブロックの行ごとに、フェンスのコードの中の行 (開きと閉じの行のあいだ) なら、開きの行の字下げの桁。start はブロックの 1 行目の添字
fn inside_fences(read: &ParsedSource<'_>, start: u32, count: usize) -> Vec<Option<usize>> {
    let first = read.lines.get(start as usize);
    let content = first.map_or(0, |line| indent_column(split_carriage(line).0));
    let mut fences = Fences::new(read.parsed.extracted, content);
    let mut opened = None;
    read.lines
        .iter()
        .skip(start as usize)
        .take(count)
        .map(|line| {
            let line = fences.next(line);
            if let FenceLine::Open(column) = line {
                opened = Some(column);
            }
            opened.filter(|_| line == FenceLine::Inside)
        })
        .collect()
}

// 書き直す行の書き方: 行末の \r (行が持たなければ文書の改行の \r) と、字下げにタブを使うか
struct LineWriter<'c> {
    carriage: &'c str,
    tabs: bool,
}

impl LineWriter<'_> {
    fn ended(&self, content: &str, own: &str) -> String {
        let carriage = if own.is_empty() { self.carriage } else { own };
        format!("{content}{carriage}")
    }

    // 字下げの桁を from の桁から to の桁へずらした行 (浅くするときは 0 で止める)。空行と、ずらさない行はそのまま。
    // 書き直すのは字下げのうち from の桁までの字で、それより深い所の字 (タブと空白) は原文のまま残す (コードの中身を変えない)。
    // from の桁がタブの途中にかかる行と from の桁より浅い行は、桁で書き直す。残す字下げにタブがあり、ずれが 4 の倍数でない行も
    // (タブの幅が変わって相対の字下げが崩れるので) 桁で書き直す。フェンスのコードの中の行 (code は開きの行の字下げの桁) は、
    // 開きの行の桁より深い所の字がコードの中身なので、桁で書き直すのは開きの行の桁まで
    fn shifted(&self, line: &str, from: usize, to: usize, code: Option<usize>) -> String {
        let (content, own) = split_carriage(line);
        // 囲みのコードの中では、空白だけの行の、開きの行より深い空白も、コードの字
        let fence = code.map(|fence| fence.max(from));
        let is_ignored =
            is_blank(content) && fence.is_none_or(|fence| indent_column(content) <= fence.min(to));
        if from == to || is_ignored {
            return self.ended(content, own);
        }
        if let Some(rest) = beyond_column(content, from)
            && keeps_tab_widths(rest, from, to)
        {
            return self.ended(&format!("{}{rest}", write_indent(to, self.tabs)), own);
        }
        if let Some(fence) = fence
            && let Some(rest) = beyond_column(content, fence)
        {
            let indent = write_indent(fence - from + to, self.tabs);
            return self.ended(&format!("{indent}{rest}"), own);
        }
        let body = content.trim_start_matches([' ', '\t']);
        let column = (indent_column(content) + to).saturating_sub(from);
        self.ended(&format!("{}{body}", write_indent(column, self.tabs)), own)
    }
}

// 行の字下げの字が、ちょうど column の桁で切れるなら、そこから後ろ。column の桁がタブの途中にかかるか、字下げが column の桁より浅ければ None
fn beyond_column(content: &str, column: usize) -> Option<&str> {
    let mut at = 0;
    for (offset, c) in content.char_indices() {
        if at == column {
            return content.get(offset..);
        }
        if at > column || !matches!(c, ' ' | '\t') {
            return None;
        }
        at = advance(at, &content[offset..offset + c.len_utf8()]);
    }
    (at == column).then_some("")
}

// 字下げの残りを from の桁から to の桁へ動かしても、残りの中のタブの幅が変わらないか (タブがないか、ずれがタブ止めの倍数)
fn keeps_tab_widths(rest: &str, from: usize, to: usize) -> bool {
    let indent = &rest[..rest.len() - rest.trim_start_matches([' ', '\t']).len()];
    !indent.contains('\t') || from.abs_diff(to).is_multiple_of(TAB_STOP)
}

/// 行の頭に並ぶ字下げと、項目と引用の印を除いた字
pub(super) fn after_marks(line: &str) -> &str {
    line.trim_start_matches(|c: char| c.is_ascii_digit() || " \t-+*.)>".contains(c))
}

// 行の頭に並ぶ字下げと印の、終わりの桁
fn marks_end(line: &str) -> usize {
    advance(0, &line[..line.len() - after_marks(line).len()])
}

// 行の字下げの桁
fn indent_column(content: &str) -> usize {
    let body = content.trim_start_matches([' ', '\t']);
    advance(0, &content[..content.len() - body.len()])
}

// 動かす見出しと配下の見出しを書く形
#[derive(Debug, Clone)]
enum HeadingForm {
    /// ATX の見出しの段
    Heading(u8),
    /// 項目。字下げの字、印 (後ろの空白を含む)、字下げの桁、内容の桁
    Item {
        indent: String,
        marker: String,
        column: usize,
        content: usize,
    },
}

impl HeadingForm {
    fn of(shape: &LineShape) -> Self {
        match shape {
            LineShape::Heading { level, .. } => HeadingForm::Heading(*level),
            LineShape::Item { indent, marker, .. } => HeadingForm::Item {
                indent: indent.clone(),
                marker: marker.clone(),
                column: advance(0, indent),
                content: shape.content_column(),
            },
        }
    }

    // depth 段だけ深い見出しの形。follows_items は、間に項目が並ぶか。並ぶときは、その項目の子にならない桁 (内容の桁) に書く
    fn below(&self, depth: u8, follows_items: bool, indentation: &Indentation, tabs: bool) -> Self {
        match self {
            HeadingForm::Heading(level) => match level.checked_add(depth) {
                Some(level) if level <= 6 => HeadingForm::Heading(level),
                // 6 段の見出しの子の形 (字下げなしの項目)
                _ => HeadingForm::of(&LineShape::bullet()),
            },
            HeadingForm::Item {
                column, content, ..
            } => {
                let nested = if follows_items {
                    *content
                } else {
                    column + indentation.width_under(content - column)
                };
                HeadingForm::Item {
                    indent: write_indent(nested, tabs),
                    marker: "- ".to_string(),
                    column: nested,
                    content: nested + 2,
                }
            }
        }
    }

    fn tag(&self) -> BlockTag {
        match self {
            HeadingForm::Heading(level) => BlockTag::Heading(*level),
            HeadingForm::Item { .. } => BlockTag::Li,
        }
    }
}

// 行の添字と字と、フェンスのコードの中の行なら開きの行の字下げの桁
type BlockRow<'r> = (u32, &'r str, Option<usize>);

// 動かすノードのブロックの行
struct MovedBlock<'m, 's> {
    read: &'m ParsedSource<'s>,
    // 1 行目の行の添字
    start: u32,
    lines: &'m [&'s str],
    // 行ごとの、フェンスのコードの中の行なら、開きの行の字下げの桁
    code: Vec<Option<usize>>,
    writer: LineWriter<'m>,
}

impl MovedBlock<'_, '_> {
    // from 行目から後ろの、原文の行の添字と字と、フェンスのコードの中の行なら開きの行の字下げの桁
    fn rows(&self, from: u32) -> impl Iterator<Item = BlockRow<'_>> {
        (self.start..)
            .zip(self.lines)
            .zip(&self.code)
            .map(|((index, line), code)| (index, *line, *code))
            .skip_while(move |(index, ..)| *index < from)
    }

    // 字下げをずらした行。印のあとのタブは、行がずれると幅が変わって中身の桁が崩れるので、元の幅の空白で書く
    fn shifted(
        &self,
        index: u32,
        line: &str,
        from: usize,
        to: usize,
        code: Option<usize>,
    ) -> String {
        let (content, own) = split_carriage(line);
        // 中身より浅い桁の定義の形の行は、定義にも文字にも読まれる。どちらも、読まれているとおりに中身の桁に書く
        let column = indent_column(content);
        let body = content.trim_start_matches([' ', '\t']);
        if column < from
            && let Some(text) = definition_as_text(body)
        {
            let definitions = &self.read.body().definitions;
            let is_definition = definitions.iter().any(|found| found.lines.contains(&index));
            let text = if is_definition { body } else { &text };
            let indent = write_indent(to, self.writer.tabs);
            return self.writer.ended(&format!("{indent}{text}"), own);
        }
        let shifted = self.writer.shifted(line, from, to, code);
        if !line.contains('\t') || from.abs_diff(to).is_multiple_of(TAB_STOP) {
            return shifted;
        }
        let items = self.read.items_on_line(index);
        let (Some(first), Some(last)) = (items.first(), items.last()) else {
            return shifted;
        };
        let (start, end) = (first.marker.start as usize, last.marker.content as usize);
        let (Some(markers), Some(below)) = (line.get(start..end), line.get(end..)) else {
            return shifted;
        };
        if !markers.contains('\t') {
            return shifted;
        }
        let indent = &shifted[..shifted.len() - shifted.trim_start_matches([' ', '\t']).len()];
        let mut column = advance(0, &line[..start]);
        let mut spaced = String::new();
        for c in markers.chars() {
            let next = advance(column, c.encode_utf8(&mut [0; 4]));
            if c == '\t' {
                spaced.push_str(&" ".repeat(next - column));
            } else {
                spaced.push(c);
            }
            column = next;
        }
        let (below, own) = split_carriage(below);
        self.writer.ended(&format!("{indent}{spaced}{below}"), own)
    }

    // 項目のブロックを、別の行頭の項目で書き直す
    fn item_as_item(
        &self,
        node: &OutlineNode,
        indent: &str,
        marker: &str,
        content_column: usize,
    ) -> Option<Vec<String>> {
        let first = self.read.first_line(node)?;
        let lead = ItemLead::of(self.read, &first)?;
        let (content, own) = split_carriage(self.lines.first()?);
        // 印のあと (タスクの記号、本文、本文のあと)
        let tail = content.get(first.outer.len() + first.marker.len()..)?;
        let has_only_marks = first.body.is_empty() && !first.task && first.nested.is_empty();
        let from = if has_only_marks {
            advance(lead.indent_column(), lead.marker) + 1
        } else {
            lead.indent_column() + lead.content_width()
        };
        // 印のあとの広い空白は、内容をコードに読むか文字に読むか、`[x]` を記号に読むかを決めるので、そのまま残す
        let bare = marker.trim_end();
        let is_wide = lead.gap_width() > MAX_MARKER_GAP && !is_blank(tail);
        let gap = if is_wide {
            " ".repeat(lead.gap_width())
        } else {
            marker.get(bare.len()..)?.to_string()
        };
        // 名前のない項目では、末尾の印の前の空白も tail に入る
        let tail = if is_wide || gap.is_empty() {
            tail
        } else {
            tail.trim_start_matches([' ', '\t'])
        };
        let line = format!("{indent}{bare}{gap}{tail}");
        let marker_end = advance(advance(0, indent), bare);
        let content_column = if is_wide {
            marker_end + lead.content_gap()
        } else if has_only_marks || reads_as_break(&line) {
            // 1 行目に中身がなければ、内容は印の 1 つあとの桁から始まる
            marker_end + 1
        } else {
            content_column
        };
        let mut out = Vec::with_capacity(self.lines.len());
        if reads_as_break(&line) {
            // 印だけが並んで区切り線に読まれる行は、自分の印と、中の項目の印を 2 行に分ける
            out.push(self.writer.ended(&format!("{indent}{bare}"), own));
            let inner = write_indent(content_column, self.writer.tabs);
            out.push(self.writer.ended(&format!("{inner}{}", tail.trim()), own));
        } else {
            out.push(self.writer.ended(&first.trimmed(&line), own));
        }
        // 続きの行のうち、字下げが深いので段落の続きに読まれている印や記号の行は、移した先でも、上の行の内容より深く書く
        let mut deepest = content_column;
        for (index, line, code) in self.rows(self.start + 1) {
            if from != content_column && self.is_gap_below_marker(index) {
                continue;
            }
            let (content, own) = split_carriage(line);
            let body = content.trim_start_matches([' ', '\t']);
            if indent_column(content) < from
                && !is_blank(body)
                && line_block(body) != LineBlock::Paragraph
                && definition_as_text(body).is_none()
            {
                let indent = write_indent(deepest + TAB_STOP, self.writer.tabs);
                out.push(self.writer.ended(&format!("{indent}{body}"), own));
                continue;
            }
            let shifted = self.shifted(index, line, from, content_column, code);
            if !body.is_empty() {
                deepest = marks_end(&shifted).max(content_column);
            }
            out.push(shifted);
        }
        Some(out)
    }

    // 項目のブロックを、level の段の見出しで書き直す
    fn item_as_heading(
        &self,
        node: &OutlineNode,
        level: u8,
        name: Option<&str>,
    ) -> Option<Vec<String>> {
        let first = self.read.first_line(node)?;
        let hashes = "#".repeat(usize::from(level));
        let task = first.lead.get(first.marker.len()..)?;
        let lead = format!("{hashes} {task}");
        // 名前が印の次の行にあれば、1 行につなぐ
        let written = self.read.written_name(node)?;
        let (line, after) = if written.index == first.index {
            let body = reshaped_body(&lead, first.body, first.rest, true);
            (format!("{lead}{body}{}", first.rest), first.index + 1)
        } else {
            let rest = if first.marks.is_empty() {
                written.rest
            } else {
                first.marks
            };
            let body = heading_body(&lead, name.unwrap_or(written.body), rest);
            (format!("{lead}{body}{rest}"), written.index + 1)
        };
        let line = if first.body.is_empty() && !first.task && written.index == first.index {
            format!("{hashes} {}", first.marks.trim_start_matches([' ', '\t']))
        } else {
            line
        };
        let mut out = vec![self.writer.ended(&first.trimmed(&line), first.carriage)];
        let details = self.read.detail_ranges(node);
        let children = self.read.children_start(node);
        if details.iter().all(|lines| lines.start < children) {
            out.extend(self.without_indent(self.rows(after)));
            return Some(out);
        }
        let blank = || self.writer.carriage.to_string();
        for lines in details {
            let end = self.read.filled_end(lines.start, lines.end);
            out.push(blank());
            out.extend(
                self.without_indent(
                    self.rows(lines.start)
                        .take_while(|(index, ..)| *index < end),
                ),
            );
        }
        out.push(blank());
        let rest = self.rows(after).filter(|(index, ..)| {
            !details
                .iter()
                .any(|lines| (lines.start..lines.end).contains(index))
        });
        for line in self.without_indent(rest) {
            // 詳細を抜いた所で重なった空行は、1 つにする
            if !(is_blank(&line) && out.last().is_some_and(|last| is_blank(last))) {
                out.push(line);
            }
        }
        while out.last().is_some_and(|last| is_blank(last)) {
            out.pop();
        }
        Some(out)
    }

    // 最初の空でない行が字下げなしになるように、行をずらす
    fn without_indent<'r>(&self, rows: impl Iterator<Item = BlockRow<'r>>) -> Vec<String> {
        let rows: Vec<_> = rows.collect();
        let from = rows
            .iter()
            .find(|(_, line, _)| !is_blank(line))
            .map_or(0, |(_, line, _)| indent_column(split_carriage(line).0));
        rows.into_iter()
            .map(|(index, line, code)| self.shifted(index, line, from, 0, code))
            .collect()
    }

    // 見出しのブロックを書き直す。見出しの行は新しい形で書き、見出しでない行は、その行を配下に持つ見出し (直前の見出しの行) が
    // 項目になればその項目の内容の桁だけ字下げし、見出しのままなら変えない
    fn heading(&self, shape: &LineShape, indentation: &Indentation) -> Option<MovedLines> {
        let end = self.start + u32::try_from(self.lines.len()).ok()?;
        let mut out: Vec<String> = Vec::with_capacity(self.lines.len());
        let mut headings = Vec::new();
        // 開いている見出しの、元の段と、書く形と、すぐ下に項目を持つか。後ろほど深い
        let mut open: Vec<(u8, HeadingForm, bool)> = Vec::new();
        let mut from = self.start;
        let mut sections = self
            .read
            .headings_from(self.start)
            .take_while(|heading| heading.lines.start < end)
            .peekable();
        while let Some(heading) = sections.next() {
            while open
                .last()
                .is_some_and(|(level, ..)| *level >= heading.level)
            {
                open.pop();
            }
            let form = match open.last() {
                Some((level, form, has_items)) => form.below(
                    heading.level - level,
                    *has_items,
                    indentation,
                    self.writer.tabs,
                ),
                None => HeadingForm::of(shape),
            };
            let (written, definitions) = self.heading_lines(&heading, &form)?;
            let is_bare = written.first().is_some_and(|line| is_bare_marker(line));
            if is_bare && needs_blank_before_bare_marker(out.last().map(String::as_str)) {
                out.push(self.writer.carriage.to_string());
            }
            headings.push(MovedHeading {
                id: heading.id,
                line: u32::try_from(out.len()).ok()?,
                tag: form.tag(),
            });
            out.extend(written);
            from = heading.lines.end.max(from + 1);
            if !definitions.is_empty() {
                let to = self.below_details(&heading, &form);
                let details = self.rows(from).take_while(|(index, ..)| *index < to);
                out.extend(details.map(|(_, line, _)| line.to_string()));
                from = from.max(to);
                out.push(self.writer.carriage.to_string());
                out.extend(definitions);
                let next = self.read.lines.get(from as usize);
                if next.is_some_and(|next| !is_blank(next)) {
                    out.push(self.writer.carriage.to_string());
                }
            }
            let next = sections.peek().map_or(end, |next| next.lines.start);
            let content = match &form {
                // 印だけの行の中身は、印のあとに空白を 1 つ置いた桁から始まる
                HeadingForm::Item { indent, marker, .. } if is_bare => {
                    advance(
                        0,
                        &format!("{indent}{}", marker.trim_end_matches([' ', '\t'])),
                    ) + 1
                }
                HeadingForm::Item { content, .. } => *content,
                HeadingForm::Heading(_) => 0,
            };
            let mut below = self
                .rows(from)
                .take_while(|(index, ..)| *index < next)
                // 印だけの項目のすぐあとに空行があると、続く中身が項目から外れる
                .skip_while(|(_, line, _)| is_bare && is_blank(line))
                // 参照の定義は中身に数えられないので、定義だけの所に空行が 2 つ続くと、項目がそこで終わる
                .filter(|(index, line, _)| {
                    !(is_bare && is_blank(line) && self.is_extra_blank(*index))
                })
                .peekable();
            if matches!(form, HeadingForm::Item { .. })
                && !is_bare
                && below
                    .peek()
                    .is_some_and(|(_, line, _)| is_lost_below_a_name(split_carriage(line).0))
            {
                out.push(self.writer.carriage.to_string());
            }
            out.extend(
                below.map(|(index, line, code)| self.shifted(index, line, 0, content, code)),
            );
            open.push((heading.level, form, self.read.has_items(from..next)));
        }
        Some(MovedLines {
            lines: out,
            headings,
        })
    }

    // 見出しを新しい形で書く。下線の見出し (行の範囲が 2 行以上) は ATX にする。本文が 2 行以上なら、項目と、下線で書ける 2 段までの見出しでは
    // 行を分けたまま、それより深い見出しでは空白でつなぐ。項目にするときは ATX の閉じの記号を外す (項目では名前の一部に読まれるため)
    // 返すのは、見出しの行と、見出しの上に続けて書いてあった参照の定義の行
    fn heading_lines(
        &self,
        heading: &WrittenHeading,
        form: &HeadingForm,
    ) -> Option<(Vec<String>, Vec<String>)> {
        let range = &heading.lines;
        let first = match heading.id {
            ItemId::Node(id) => self.read.first_line(self.read.node(id)?)?,
            ItemId::Wrapper(_) => self.read.heading_line(range.start)?,
        };
        // 下線の見出しの上に参照の定義が続けて書いてあれば、見出しはその下の行から
        let start = first.index.max(range.start) as usize;
        let (content, own) = split_carriage(self.read.lines.get(start)?);
        let setext = range.end > range.start + 1;
        // 下線の見出しの 2 行目からの本文 (最後の行は下線)
        let more: Vec<&str> = self
            .read
            .lines
            .get(start + 1..(range.end as usize).saturating_sub(1))
            .unwrap_or_default()
            .iter()
            .map(|line| split_carriage(line).0)
            .collect();
        // 下線の見出しの行の終わりの、印の形の字は、名前の字
        let whole = (setext && !first.marks.is_empty() && self.read.parsed.extracted)
            .then(|| format!("{}{}", first.body, first.marks));
        let (body, marks) = match &whole {
            Some(whole) => (whole.as_str(), ""),
            None => (first.body, first.marks),
        };
        let code = code_on_one_line(body, &more);
        let (name, more) = match &code {
            Some((name, count)) => (name.as_str(), more.get(*count..)?),
            None => (body, more.as_slice()),
        };
        let task = first.lead.get(first.marker.len()..).unwrap_or_default();
        let indent = &content[..content.len() - content.trim_start_matches([' ', '\t']).len()];
        // 上の参照の定義から続く行は、定義がなくなると字下げのコードや項目に読まれることがある
        let is_continued =
            setext && (indent_column(content) >= CODE_INDENT || start > range.start as usize);
        let indent = if is_continued { "" } else { indent };
        let lines = match form {
            // 段の変わらない ATX の見出しは書き直さない
            HeadingForm::Heading(level) if !setext && *level == heading.level => {
                vec![content.to_string()]
            }
            // ATX の見出しは # の並びだけを差し替える (行頭の空白、閉じの記号、末尾の印は残す)
            HeadingForm::Heading(level) if !setext => vec![format!(
                "{indent}{}{}",
                "#".repeat(usize::from(*level)),
                content[indent.len()..].trim_start_matches('#')
            )],
            // HTML で始まる 1 行目は、下線では HTML のブロックに読まれる
            HeadingForm::Heading(level @ 1..=2)
                if !more.is_empty() && line_block(name) != LineBlock::Html =>
            {
                let underline = if *level == 1 { "===" } else { "---" };
                let first = if is_continued {
                    let text = content.trim_start_matches([' ', '\t']);
                    joined_body("", code.as_ref().map_or(text, |_| name), "")
                } else {
                    content.to_string()
                };
                let below = more.iter().copied().chain([underline]).map(str::to_string);
                std::iter::once(first).chain(below).collect()
            }
            HeadingForm::Heading(level) => {
                let rows = more.iter().map(|line| line.trim_matches([' ', '\t']));
                let body = std::iter::once(name)
                    .chain(rows)
                    .collect::<Vec<_>>()
                    .join(" ");
                let lead = format!("{indent}{} {task}", "#".repeat(usize::from(*level)));
                let body = heading_body(&lead, &body, "");
                vec![format!("{lead}{body}")]
            }
            HeadingForm::Item {
                indent,
                marker,
                content,
                ..
            } => {
                let lead = format!("{indent}{marker}{task}");
                let marks = if name.is_empty() {
                    marks.trim_start_matches([' ', '\t'])
                } else {
                    marks
                };
                // 字下げのある見出しの行の終わりの、印の形の字は、名前の字
                let has_plain_marks = self.read.parsed.extracted && marks.is_empty();
                let name = if has_plain_marks {
                    without_marks(name)
                } else {
                    name.to_string()
                };
                let body = reshaped_body(&lead, &name, marks, false);
                let line = format!("{lead}{body}{marks}");
                let below = write_indent(*content, self.writer.tabs);
                let mut rows = vec![first.trimmed(&line)];
                let mut above = name;
                for line in more {
                    let text = line.trim_matches([' ', '\t']);
                    // ブロック (上の行と合わせた表も) に読まれる字は、読まれない深さに書く
                    let is_rule = text
                        .chars()
                        .all(|c| matches!(c, '|' | '-' | ':' | ' ' | '\t'));
                    let is_table = is_rule && !continues_text(&format!("{above}\n{text}"));
                    let deep = if continues_text(text) && !is_table {
                        ""
                    } else {
                        "    "
                    };
                    rows.push(format!("{below}{deep}{text}"));
                    above = text.to_string();
                }
                rows
            }
        };
        let below = match form {
            HeadingForm::Item { content, .. } => write_indent(*content, self.writer.tabs),
            HeadingForm::Heading(_) => String::new(),
        };
        let definitions = self.read.lines.get(range.start as usize..start)?;
        let definitions = definitions.iter().enumerate().map(|(at, line)| {
            let text = split_carriage(line).0.trim_matches([' ', '\t']);
            format!("{below}{}", definition_row(text, at == 0))
        });
        let ended = |line: String| self.writer.ended(&line, own);
        Some((
            lines.into_iter().map(ended).collect(),
            definitions.map(ended).collect(),
        ))
    }

    // 印だけの行と、その項目の中身との間の、空白だけの行か。字下げがずれると、項目がこの行で終わり、中身が項目の外に出る
    fn is_gap_below_marker(&self, at: u32) -> bool {
        let line = |at: u32| self.read.lines.get(at as usize).copied();
        if !line(at).is_some_and(is_blank) {
            return false;
        }
        let mut above = (self.start..at).rev();
        above
            .find(|above| !line(*above).is_some_and(is_blank))
            .filter(|above| line(*above).is_some_and(is_bare_marker))
            .is_some_and(|above| {
                let items = self.read.items_on_line(above);
                items.last().is_some_and(|item| item.lines.end > at)
            })
    }

    // 参照の定義のすぐ下に重なる空行の、2 つ目から後ろか
    fn is_extra_blank(&self, at: u32) -> bool {
        let above = (0..at).rev().take_while(|above| {
            let line = self.read.lines.get(*above as usize);
            line.is_some_and(|line| is_blank(line))
        });
        above.last().is_some_and(|first| {
            let definitions = &self.read.body().definitions;
            definitions.iter().any(|found| found.lines.end == first)
        })
    }

    // 見出しの下の、参照の定義を書く行: 見出しのままなら、間に書くと詳細に読まれなくなる引用の下
    fn below_details(&self, heading: &WrittenHeading, form: &HeadingForm) -> u32 {
        let node = match (heading.id, form) {
            (ItemId::Node(id), HeadingForm::Heading(_)) => self.read.node(id),
            _ => None,
        };
        let details = node.and_then(|node| self.read.detail_ranges(node).last());
        details.map_or(heading.lines.end, |lines| {
            self.read.filled_end(lines.start, lines.end)
        })
    }
}

// 2 行以上に書いたインラインのコードで始まる名前の、コードの終わりまでを 1 行につないだものと、つないだ行の数。
// 1 行目が囲みの印と同じ形なので、見出しや項目の印のすぐあとに置くと、囲みのコードに読まれる
fn code_on_one_line(name: &str, more: &[&str]) -> Option<(String, usize)> {
    let count = name.len() - name.trim_start_matches('`').len();
    let (ticks, text) = name.split_at(count);
    if count < 3 || text.contains('`') {
        return None;
    }
    let count = more.iter().position(|line| line.contains(ticks))? + 1;
    let below = more.iter().take(count);
    let rows = std::iter::once(name).chain(below.map(|line| line.trim_matches([' ', '\t'])));
    Some((rows.collect::<Vec<_>>().join(" "), count))
}

// 名前の段落のすぐ下に書くと、段落の続きか下線に読まれて、もとの種類 (リスト、字下げのコード、区切り線、参照の定義) でなくなる行か
pub(super) fn is_lost_below_a_name(line: &str) -> bool {
    !is_blank(line) && joins_above("x", line) && line_block(line) != LineBlock::Paragraph
}

fn is_paragraph_line(line: &str, content_column: usize) -> bool {
    let content = split_carriage(line).0;
    if is_blank(content) || ITEM_LINE.is_match(content) || ATX_LINE.is_match(content) {
        return false;
    }
    let body = content.trim_start_matches([' ', '\t']);
    advance(0, &content[..content.len() - body.len()]) < content_column
}

// 文書の入れ子の項目の字下げの差 (すぐ外側の項目からの桁の差。図に出ない外側の項目からも数える) のうち最小のもの。
// 外側の項目と同じ行に書いた項目は、字下げの書き方を持たないので数えない
fn nesting_width(read: &ParsedSource<'_>) -> Option<usize> {
    read.parsed
        .nodes
        .iter()
        .filter_map(|node| {
            let item = read.item(ItemId::Node(node.id))?;
            let holder = read.item(read.holder_of(item.id)?)?;
            if holder.marker.line == item.marker.line {
                return None;
            }
            let column = lead_of(read, &item)?.indent_column();
            column
                .checked_sub(lead_of(read, &holder)?.indent_column())
                .filter(|width| *width > 0)
        })
        .min()
}

// 文書のリスト項目の字下げにタブがあるか
fn uses_tabs(read: &ParsedSource<'_>) -> bool {
    read.parsed.nodes.iter().any(|node| {
        read.kind_of(node) == NodeKind::Item
            && read
                .first_line(node)
                .and_then(|first| ItemLead::of(read, &first))
                .is_some_and(|lead| lead.indent.contains('\t') || lead.outer.contains('\t'))
    })
}

/// ATX の見出しの行か
pub(super) fn is_atx_line(line: &str) -> bool {
    ATX_LINE.is_match(split_carriage(line).0)
}

/// column の桁を、タブを使う文書では 4 桁ごとのタブと残りの空白で、そうでなければ空白で書く
pub(super) fn write_indent(column: usize, tabs: bool) -> String {
    if tabs {
        format!(
            "{}{}",
            "\t".repeat(column / TAB_STOP),
            " ".repeat(column % TAB_STOP)
        )
    } else {
        " ".repeat(column)
    }
}

/// start の桁から text を進めた桁 (タブは次の 4 の倍数の桁まで)
pub(super) fn advance(start: usize, text: &str) -> usize {
    text.chars().fold(start, |column, c| {
        if c == '\t' {
            column + TAB_STOP - column % TAB_STOP
        } else {
            column + 1
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_shape_regexes_compile() {
        LazyLock::force(&ITEM_LEAD);
        LazyLock::force(&ITEM_LINE);
        LazyLock::force(&ATX_LINE);
    }

    #[test]
    fn edit_shape_writes_columns_with_tabs_and_spaces() {
        assert_eq!(write_indent(5, true), "\t ");
        assert_eq!(write_indent(8, true), "\t\t");
        assert_eq!(write_indent(5, false), "     ");
        assert_eq!(advance(0, "\t "), 5);
        assert_eq!(advance(2, "\t"), 4);
    }

    #[test]
    fn edit_shape_next_marker_counts_up_and_keeps_the_delimiter() {
        let next = |lead: &str| {
            ItemLead::read("", lead, true).map(|lead| lead.marker_numbered(Numbering::Next))
        };
        assert_eq!(next("9) ").as_deref(), Some("10) "));
        assert_eq!(next("  * ").as_deref(), Some("* "));
        // 空の項目 (印で行が終わる) と、内容が字下げのコードになる広い空白は空白 1 つ
        assert_eq!(next("-").as_deref(), Some("- "));
        assert_eq!(next("1.      ").as_deref(), Some("2. "));
    }
}

#[cfg(test)]
mod nesting_tests {
    use super::*;

    fn width(source: &str) -> Option<usize> {
        nesting_width(&ParsedSource::read(source))
    }

    #[test]
    fn edit_shape_nesting_width_is_the_smallest_indent_step_of_nested_items() {
        // 字下げの差が 2 と 4 の文書は、どちらが先でも 2 (いちばん大きい差ではない)
        assert_eq!(width("# R\n- 設計\n  - 画面\n- 実装\n    - API\n"), Some(2));
        assert_eq!(width("# R\n- 実装\n    - API\n- 設計\n  - 画面\n"), Some(2));
        assert_eq!(width("# R\n- a\n  - b\n      - c\n"), Some(2));
        assert_eq!(width("# R\n- a\n    - b\n        - c\n"), Some(4));
    }

    #[test]
    fn edit_shape_nesting_width_counts_tabs_to_the_next_tab_stop_and_needs_nesting() {
        assert_eq!(width("# R\n- a\n\t- b\n"), Some(4));
        assert_eq!(width("# R\n- a\n- b\n"), None);
    }
}
