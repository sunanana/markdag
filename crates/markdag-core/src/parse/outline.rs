// Markdown の本文からアウトラインの木を組む。
// 最上位のブロックのうち見出し、リストの項目、表、コード、画像だけの段落をノードにする。見出しは直近の自分より浅い見出しの子に、
// ほかは最後に開いた見出しの子になり、入れ子のリストの項目はその項目の子になる。子は書いた順に全部並べ、リストそのものはノードにしない。
// 図に出さないのは、見出しのある文書で最初の見出しより前に書いたもの、文書の題より前にある読めない frontmatter の字、
// 名前も中身もない包み (子を持つ空の項目と空の見出し) だけで、包みの子は、包みの親に直接つなぐ。
// ルートの内容が空か詳細だけなら frontmatter の title で補う。
// ノードの内容の HTML は HTML の層が markdown-it と同じ形で書き、行の範囲 (data-lines) もその層のトークンの map から取る。
// 見出しの行のあと空行だけをはさんで続く引用ブロックは、見出しの詳細の候補として見出しの parts に足す (2026-10-04)。
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;

use comrak::arena_tree::NodeEdge;
use comrak::nodes::{AstNode, ListType, NodeValue};
use comrak::{Arena, parse_document};
use indexmap::IndexMap;

use super::definitions::{definition_lines, lower_tables, text_line};
use super::document::FRONTMATTER;
use super::html::{Kind, Tokens, magic_comment};
use super::icon_marks::{IconMark, icons_declared};
use super::inline_marks::comrak_options;
use super::leaves::{Leaf, leaves_of, place_in_source};
use super::mark_lines::{self, Filler};
use super::task_marks::{TaskMarks, WrittenMark};
use super::tree_rules::{Branch, blank_only_child, is_wrapper, lift_children, root_of};
use crate::limits::MAX_NESTING;
use crate::model::util::{JsValue, js_to_string, to_u32};
use crate::types::{LineRange, ParsedFeatures};

// 組み立てのはじめに置く 2 つの入れ物 (内容の空のノード) の添字。文書の最上位と、図に出さない、最初の見出しより前
const ROOT: usize = 0;
const BEFORE_HEADING: usize = 1;

// 折りたたみの印 (`<!-- markdag: fold -->` の中身)。両方あれば foldAll をとる
const FOLD: &str = "fold";
const FOLD_ALL: &str = "foldAll";

/// ツリーのノードになったブロックの種類。Heading は見出しの深さ (1〜6)、
/// Li は項目、Table は表、Pre はコード (フェンスと字下げ)、Img は画像だけの段落 (要素になる子が画像か生の img のタグ 1 つだけ)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BlockTag {
    Heading(u8),
    Li,
    Table,
    Pre,
    Img,
}

/// 項目の行頭の印 (`-`、`1.` など) の位置。1 行に印が 2 つ以上並ぶ形では、項目ごとに自分の印を指す
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Marker {
    /// 文書の全体での行の添字
    pub(crate) line: u32,
    /// 印の始まり (行の中のバイトの位置)
    pub(crate) start: u32,
    /// 内容の始まり (行の中のバイトの位置)。印だけの行では行末の印の始まり、何もなければ行の終わり
    pub(crate) content: u32,
}

/// 見出しと項目の 1 行目の、原文での書かれ方。書き換えの層が、行を読み直さずに使う。ほかのノードでは、どれも空
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct WrittenHead {
    /// 項目の印の位置
    pub(crate) marker: Option<Marker>,
    /// 項目の最初の段落の字が始まる行 (文書の全体での添字)。印の次の行や、参照の定義の後ろの行のこともある。
    /// 最初のブロックが段落でない項目では None
    pub(crate) name_line: Option<u32>,
    /// 項目の最初の段落の、最後の行の次の行。最初のブロックが段落でない項目では None
    pub(crate) name_end: Option<u32>,
    /// 項目の直下で最初に書いた段落の、最後の行の次の行 (子のリストの後ろの段落でもよい)。段落がなければ None
    pub(crate) text_end: Option<u32>,
    /// 項目の直下の、リストでない最後のブロックの、最後の行の次の行。なければ None
    pub(crate) body_end: Option<u32>,
    /// タスクの記号。タスクのノードだけが持つ
    pub(crate) task_mark: Option<WrittenMark>,
    /// 1 行目にタスクの記号を持てるか (見出しと、中身が段落から始まる項目)
    pub(crate) takes_mark: bool,
    /// 項目の印のすぐあとに、中の項目の印が続くか (`- 1. a` の外側)
    pub(crate) holds_item: bool,
    /// 自分の中身がないか (項目の番号、コメント、参照の定義は数えない)
    pub(crate) hollow: bool,
    /// 子があれば図に出さない包みになるか (中身のない項目と、中身も印もない見出し)
    pub(crate) wraps: bool,
}

/// 図に出さなかった、自分の中身が空の項目か見出し。子を持つ包みと、親のただ 1 つの子で書くもののないもの
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Wrapper {
    pub(crate) lines: Option<LineRange>,
    /// 見出しの段。項目なら None
    pub(crate) level: Option<u8>,
    /// 子がなく、兄弟ができれば図に出るもの
    pub(crate) blank: bool,
    /// 図に出るノードのうち、すぐ外側のもの (id)。名前のないルートの直下なら None
    pub(crate) node: Option<u32>,
    /// 見出しなら None
    pub(crate) marker: Option<Marker>,
    /// 1 つ外側の包み (包みの並びの添字)
    pub(crate) parent: Option<u32>,
    /// 包みの項目が入っていた Markdown のリスト。見出しなら None
    pub(crate) list: Option<u32>,
    /// 包みの項目の、リストの中での番号。番号付きのリストの項目だけが持つ
    pub(crate) number: Option<u64>,
}

/// 図に出ない項目が、名前も中身もない行に持つ、行末の印と折りたたみの印
#[derive(Debug, Clone, PartialEq)]
pub(super) struct UnusedMark {
    /// 文書の全体での行の添字
    pub(super) line: usize,
    /// 最初の印の始まりから最後の印の終わりまで (行の中のバイトの位置)
    pub(super) range: Range<usize>,
}

/// 行末の印を取り除いた行
#[derive(Debug, Clone, PartialEq)]
pub(super) struct LineMarks {
    /// 取り除いた印の、最初の始まりから最後の終わりまで (行の中のバイトの位置)
    pub(super) range: Range<usize>,
    /// 印のほかは項目の印だけの行か
    pub(super) alone: bool,
    /// 取り除いた字 (最初の印の前の空白から行の終わりまで)。印を数えた行が本文の行とずれる文書では空
    pub(super) cut: String,
}

/// アウトラインの木のノード。内容と子のほかに、ノードの列にするときに読む欄 (tag、lines、fold) を持つ
#[derive(Debug, Clone)]
pub(super) struct OutlineTree {
    /// ノードの内容の HTML。末尾の ASCII の空白だけを削る (NBSP や全角空白、項目の頭の改行は残る)。
    /// 見出しはその文字、項目は直下の、リストのほかのブロックの全部 (書いた順。番号付きの項目は頭に「番号. 」)、
    /// 表、コード、画像はその要素。名前のないルートは空で、ルートの内容が空なら frontmatter の title を入れる。
    /// 見出しと項目の最初の段落の頭のタスクの記号は絵にしてあり、見出しと詰まったリストの項目の直下の段落の magic comment は取り除いてある
    pub(super) content: String,
    /// 名前とマイルストーンを読む所: 段落から始まる項目の、最初の段落の中身 (番号と記号の絵を含む) か、HTML のブロックから始まり、
    /// 段落でないブロックが続く項目の、その HTML。content がそれと同じ項目と、ほかのノードでは None
    pub(super) first_text: Option<String>,
    pub(super) children: Vec<OutlineTree>,
    /// ノードになったブロックの種類。名前のないルート (最上位のノードが 0 か 2 つ以上の文書のルート) だけが None
    pub(super) tag: Option<BlockTag>,
    /// 文書の全体での行の範囲 (本文の行に frontmatter の行数を足したもの)。項目は次の項目の手前まで (最後の項目は後ろに続く空行を含む)、
    /// 字下げのコードは最後の空でない行まで。ほかはブロックの原文の行のまま
    /// (下線の見出しは下線の行まで、画像は段落の範囲)。名前のないルートは None
    pub(super) lines: Option<LineRange>,
    /// 本文の magic comment (`<!-- markdag: fold -->` か `<!-- markdag: foldAll -->`) で書いた折りたたみの指定。
    /// foldAll があれば 2、fold があれば 1、どちらもなければ 0。印を持つのは見出し (見出しの行) と項目 (直下のブロック。
    /// ゆるいリストの段落の中の印は読まない) だけで、ほかのノードは 0
    pub(super) fold: u8,
    /// 内容を、項目の直下の Markdown の引用ブロック (詳細の候補。AST の BlockQuote) の前後で分けたもの。
    /// 項目 (li) で引用ブロックがあるときだけ持ち、つなげると trimEnd の前の内容になる。
    /// 見出しは、見出しの行のあと空行だけをはさんで続く引用ブロックがあるときだけ持ち、見出しの内容のあとにその引用ブロックを並べたもの
    /// (content は見出しの内容だけのまま。詳細は markdag キーのある文書だけが読む)。それ以外は空
    pub(super) parts: Vec<ContentPart>,
    /// 名前 (refText) を持てるか。項目は最初のブロックが段落なら持ち、リストなら持たない。ほかのブロックで始まる項目は、
    /// markdag キーのある文書では 1 行目に書いたときだけ持つ (A-219)。見出しの直下の表とコードのノード (ラベルの行を持てない) は持たない
    pub(super) named: bool,
    /// 自分の始まりの行の、行末の印の持ち主か。同じ行から始まる項目が並ぶときは、いちばん深い項目だけが持ち主
    pub(super) owns_marks: bool,
    /// `ol > li` の、内容の前に付けた番号 (開始の番号 + それまでの項目の数)。ほかは None。書き換えの層が原文の番号を図にそろえるのに読む
    pub(super) list_number: Option<u64>,
    /// 項目が入っていた Markdown のリスト (文書の順の連番)。項目でなければ None。
    /// リストはノードにならないので、ツリーの形からは、隣り合う項目が同じリストのものだったかが分からない
    pub(super) list: Option<u32>,
    pub(super) written: WrittenHead,
    /// 親との間にあって図に出さなかった、いちばん内側の包み (包みの並びの添字)
    pub(super) wrapper: Option<u32>,
}

/// 項目の内容の断片。詳細の切り分け (解析の層の splitDetails) が、書き出した HTML の文字を探さずに引用ブロックの要素を扱うためのもの
#[derive(Debug, Clone, PartialEq)]
pub(super) enum ContentPart {
    /// 引用ブロックの外の HTML
    Html(String),
    /// 引用ブロック 1 つ。open は開きのタグのトークンの書き出し (前の隠れた段落のあとの改行と、needLf の改行を含む)、
    /// inner はその中のトークン、close は閉じのタグのトークン (後ろの改行を含む)、lines は原文の行の範囲
    Quote {
        open: String,
        inner: String,
        close: String,
        lines: Option<LineRange>,
    },
}

impl ContentPart {
    fn written(&self) -> String {
        match self {
            ContentPart::Html(html) => html.clone(),
            ContentPart::Quote {
                open, inner, close, ..
            } => format!("{open}{inner}{close}"),
        }
    }
}

// 引用ブロックの前後で分けた断片にする。続く HTML は 1 つにまとめる。引用ブロックがなければ空
fn split_at_quotes(head: &str, pieces: Vec<ContentPart>) -> Vec<ContentPart> {
    let is_quote = |piece: &ContentPart| matches!(piece, ContentPart::Quote { .. });
    if !pieces.iter().any(is_quote) {
        return Vec::new();
    }
    let mut parts = Vec::with_capacity(pieces.len() + 1);
    let mut outside = head.to_string();
    for piece in pieces {
        match piece {
            ContentPart::Html(html) => outside.push_str(&html),
            quote => {
                parts.push(ContentPart::Html(std::mem::take(&mut outside)));
                parts.push(quote);
            }
        }
    }
    parts.push(ContentPart::Html(outside));
    parts
}

/// 本文を解析した結果: アウトラインの木と、数式やコードを含むか
#[derive(Debug)]
pub(super) struct Outline {
    pub(super) root: OutlineTree,
    /// 図に出さなかった包みと空の子 (文書の順。最初の見出しより前のものは入れない)
    pub(super) wrappers: Vec<Wrapper>,
    /// 見出しのある文書で、最初の見出しより前に書いてあって図に出さないもの。見出しが 1 つもなくなると、この形で図に出る
    pub(super) before_heading: Vec<OutlineTree>,
    /// 図に出ない項目が持つ、効かない印 (行の順)
    pub(super) unused_marks: Vec<UnusedMark>,
    pub(super) features: ParsedFeatures,
    /// 本文から印として取り出した `:alias:` (書き出した順)。文書が markdag.icons を書いていなければ空
    pub(super) icon_marks: Vec<IconMark>,
    /// 印の形の字があっても、項目も見出しも始まらない行 (文書の全体での添字。昇順)。ここの字は印ではなく、本文のまま
    pub(super) unread_marks: Vec<usize>,
    /// 本文に書いた、字を持つブロックの並び (図に出ないものも)
    pub(super) leaves: Vec<Leaf>,
}

/// frontmatter を除いた本文を読み、アウトラインのツリーと、数式とコードの有無と、印にした `:alias:` を返す。
/// frontmatter_lines はノードの行の範囲をずらす数、frontmatter は読めた値 (読めなければ None。title でルートの空の内容を補い、
/// icons の宣言を見る)。first_line_rule は文書が markdag キーを持つかで、真のときだけ、ノードの 1 行目を文字として読み、
/// `:alias:` を印にする。marks は行末の印を取り除いた行 (文書の全体での添字)
pub(super) fn build_outline<'a>(
    arena: &'a Arena<'a>,
    body: &str,
    frontmatter_lines: usize,
    frontmatter: Option<&JsValue>,
    first_line_rule: bool,
    marks: &IndexMap<usize, LineMarks>,
) -> Outline {
    let written = body;
    let body = normalize_source(written);
    let OutlineBody {
        document,
        text,
        blocks,
        task_marks,
        unread_marks,
        ..
    } = parse_outline_body(arena, &body, first_line_rule, marks, frontmatter_lines);
    // トークンにする前に、上限を越える入れ子の節を AST から切り離す (トークンの組み立ては入れ子をたどって再帰する)。
    // 切り離した節はツリーにも features にも出ない。診断は model 層が原文から出す
    for node in too_deep_nodes(document) {
        node.detach();
    }
    let mut leaves = leaves_of(document, &text, frontmatter_lines);
    place_in_source(
        &mut leaves,
        frontmatter_lines,
        written,
        &grown_lines(&blocks, &text),
    );
    let icons = first_line_rule && icons_declared(frontmatter);
    let tokens = Tokens::build(
        document,
        &text,
        &body,
        frontmatter_lines,
        icons,
        &task_marks,
    );
    let container = || Draft {
        named: true,
        ..Draft::default()
    };
    let mut builder = Builder {
        tokens: &tokens,
        task_marks: &task_marks,
        nodes: vec![container(), container()],
        lists: 0,
        first_line_rule,
        marks,
        frontmatter_lines,
        unread_head: if frontmatter_lines == 0 {
            FRONTMATTER
                .find(&body)
                .map_or(0, |found| found.as_str().matches('\n').count())
        } else {
            0
        },
    };
    builder.read_blocks(document);
    let Built {
        mut root,
        wrappers,
        before_heading,
        unused_marks,
    } = builder.finish();
    name_root(&mut root, &title_of(frontmatter), first_line_rule);
    Outline {
        root,
        wrappers,
        before_heading,
        unused_marks,
        features: features_of(document),
        icon_marks: tokens.take_icon_marks(),
        unread_marks,
        leaves,
    }
}

// 内容が空のルートに title を入れる。詳細だけのルート (詳細を抜き出す文書のとき) には、詳細の前に入れる
fn name_root(root: &mut OutlineTree, title: &str, extracted: bool) {
    if title.is_empty() {
        return;
    }
    let is_blank = |part: &ContentPart| match part {
        ContentPart::Html(html) => html.trim().is_empty(),
        ContentPart::Quote { .. } => true,
    };
    if root.content.is_empty() {
        root.content = title.to_string();
    } else if extracted && !root.parts.is_empty() && root.parts.iter().all(is_blank) {
        root.content = format!("{title}\n{}", root.content.trim_start_matches('\n'));
    } else {
        return;
    }
    if let Some(ContentPart::Html(head)) = root.parts.first_mut() {
        *head = format!("{title}\n");
    }
}

// 行末の印のほかは項目の印だけの行 (本文の行の添字)。印の字を戻した unread の行 (文書の全体での添字) は除く
fn bare_mark_lines(
    marks: &IndexMap<usize, LineMarks>,
    unread: &[usize],
    frontmatter_lines: usize,
) -> Vec<usize> {
    marks
        .iter()
        .filter(|(line, marks)| marks.alone && unread.binary_search(line).is_err())
        .filter_map(|(line, _)| line.checked_sub(frontmatter_lines))
        .collect()
}

// 印の字を取り除いた行のうち、項目も見出しも始まらない行 (コード、HTML のブロック、段落の続きの中。文書の全体での添字。昇順)
fn unread_marks<'a>(
    document: &'a AstNode<'a>,
    marks: &IndexMap<usize, LineMarks>,
    frontmatter_lines: usize,
) -> Vec<usize> {
    if marks.is_empty() {
        return Vec::new();
    }
    let mut starts: HashSet<usize> = HashSet::new();
    let mut stack = vec![document];
    while let Some(node) = stack.pop() {
        let data = node.data();
        match &data.value {
            NodeValue::Item(_) => {
                starts.insert(data.sourcepos.start.line);
            }
            NodeValue::Heading(_) => {
                starts.insert(data.sourcepos.start.line);
                continue;
            }
            NodeValue::Document | NodeValue::List(_) | NodeValue::BlockQuote => {}
            _ => continue,
        }
        stack.extend(node.children());
    }
    let mut unread: Vec<usize> = marks
        .iter()
        .filter(|(line, marks)| {
            !marks.cut.is_empty()
                && !starts.contains(&(*line + 1).saturating_sub(frontmatter_lines))
        })
        .map(|(line, _)| *line)
        .collect();
    unread.sort_unstable();
    unread
}

// 本文の unread の行 (文書の全体での添字) に、取り除いた字を戻したもの
fn with_marks(
    body: &str,
    marks: &IndexMap<usize, LineMarks>,
    unread: &[usize],
    frontmatter_lines: usize,
) -> String {
    let mut lines: Vec<Cow<'_, str>> = body.split('\n').map(Cow::from).collect();
    for line in unread {
        let index = line.checked_sub(frontmatter_lines);
        if let Some(text) = index.and_then(|index| lines.get_mut(index))
            && let Some(marks) = marks.get(line)
        {
            text.to_mut().push_str(&marks.cut);
        }
    }
    lines.join("\n")
}

/// 本文 (normalize_source を当てたもの) を comrak で読む。アウトラインの組み立てと、model 層が原文から出す本文の診断が同じ読み方をする
pub(super) fn parse_body<'a>(arena: &'a Arena<'a>, body: &str) -> &'a AstNode<'a> {
    let document = parse_document(arena, body, &comrak_options());
    if body.contains("]:") && body.contains('|') {
        lower_tables(document);
    }
    document
}

/// 1 行の文字を本文の書き始めとして読んだときの形
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LineBlock {
    /// 段落 1 つ (文字のまま読まれる)
    Paragraph,
    /// 番号付きのリスト
    OrderedList,
    /// HTML のブロック
    Html,
    /// それ以外 (見出し、引用、印のリスト、区切り線、コード、参照の定義など)
    Other,
}

/// 文字だけを本文と同じ読み方で読み、段落 1 つになるかを返す。書き換えの層が、ノードの名前の書き始めが
/// ブロックに読まれないように逃がすかと、項目の 1 行目に記号を書けるか (段落の書き始めか) を決めるのに使う。
/// 番号だけの行は、改行で終わらないと項目に読まれないので、改行を足して読む
pub(crate) fn line_block(text: &str) -> LineBlock {
    let arena = Arena::new();
    let document = parse_body(&arena, &normalize_source(&format!("{text}\n")));
    let mut children = document.children();
    let Some(first) = children.next() else {
        return LineBlock::Other;
    };
    match &first.data().value {
        NodeValue::Paragraph if children.next().is_none() => LineBlock::Paragraph,
        NodeValue::List(list) if list.list_type == ListType::Ordered => LineBlock::OrderedList,
        NodeValue::HtmlBlock(_) => LineBlock::Html,
        _ => LineBlock::Other,
    }
}

/// 項目の中の行の並びを読んだときの、最初のブロックの形
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LeadingBlock {
    /// リンクの参照の定義
    Definition,
    /// 段落。1 行目に生の HTML があるか (項目の印の行に書くと文字になる)
    Paragraph { html: bool },
    /// それ以外 (引用、表、コード、HTML、見出し、画像だけの段落など)
    Other,
}

/// 項目の中身の行 (字下げを外したもの) の、最初のブロックの形。空行の手前までを読む
pub(crate) fn leading_block(lines: &[&str]) -> LeadingBlock {
    let blank = |line: &&&str| line.trim_matches([' ', '\t', '\r']).is_empty();
    let lines: Vec<&str> = lines
        .iter()
        .take_while(|line| !blank(line))
        .copied()
        .collect();
    if definition_lines(&lines) > 0 {
        return LeadingBlock::Definition;
    }
    let arena = Arena::new();
    let document = parse_body(&arena, &normalize_source(&lines.join("\n")));
    let Some(first) = document.first_child() else {
        return LeadingBlock::Other;
    };
    let mut inside = first.children();
    let only_image = inside
        .next()
        .is_some_and(|child| matches!(child.data().value, NodeValue::Image(_)))
        && inside.next().is_none();
    match &first.data().value {
        NodeValue::Paragraph if !only_image => LeadingBlock::Paragraph {
            html: raw_html_on_first_line(first).next().is_some(),
        },
        _ => LeadingBlock::Other,
    }
}

/// 文字参照 1 つ (`&copy;` など) の表す字。知らない名前なら、そのまま
pub(crate) fn entity_text(entity: &str) -> String {
    let arena = Arena::new();
    let document = parse_body(&arena, entity);
    let text = document
        .descendants()
        .find_map(|node| match &node.data().value {
            NodeValue::Text(text) => Some(text.to_string()),
            _ => None,
        });
    text.unwrap_or_else(|| entity.to_string())
}

/// 1 行の段落の字の中の、生の HTML 1 つ
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RawHtml {
    pub(crate) range: Range<usize>,
    /// 次の生の HTML までの、読んだ字。飾りやリンクなど字のほかのものがあるか、次がなければ None
    pub(crate) text: Option<String>,
}

/// 1 行の段落の字の中の、生の HTML (折りたたみの印を除く)
pub(crate) fn raw_html_in(text: &str) -> Vec<RawHtml> {
    if !text.contains('<') {
        return Vec::new();
    }
    // 書き始めがブロックに読まれないよう、段落の続きの行として、ブロックの始まらない深さで読む
    const DEEP: &str = "    ";
    let arena = Arena::new();
    let document = parse_body(&arena, &normalize_source(&format!("x\\\n{DEEP}{text}\n")));
    let inlines = document.descendants().filter_map(|node| {
        let data = node.data();
        let NodeValue::HtmlInline(literal) = &data.value else {
            return None;
        };
        let start = data.sourcepos.start.column.checked_sub(1 + DEEP.len())?;
        let range = start..start + literal.len();
        let is_own = data.sourcepos.start.line == 2 && magic_comment(literal).is_none();
        (is_own && text.get(range.clone()).is_some()).then(|| RawHtml {
            range,
            text: text_to_html(node),
        })
    });
    inlines.collect()
}

fn text_to_html<'a>(node: &'a AstNode<'a>) -> Option<String> {
    let mut text = String::new();
    for next in node.following_siblings().skip(1) {
        match &next.data().value {
            NodeValue::Text(part) => text.push_str(part),
            NodeValue::HtmlInline(_) => return Some(text),
            _ => return None,
        }
    }
    None
}

/// line を段落のすぐ下に書くと、段落の続きの字に読まれるか
pub(crate) fn continues_text(line: &str) -> bool {
    let arena = Arena::new();
    let document = parse_body(&arena, &normalize_source(&format!("x\n{line}\n")));
    let mut children = document.children();
    let first = children.next();
    first.is_some_and(|first| matches!(first.data().value, NodeValue::Paragraph))
        && children.next().is_none()
}

/// line を above のすぐ下に書くと、above と 1 つのブロックに読まれるか (段落の続き、下線の見出し、表など)
pub(crate) fn joins_above(above: &str, line: &str) -> bool {
    let arena = Arena::new();
    let document = parse_body(&arena, &normalize_source(&format!("{above}\n{line}\n")));
    document.children().count() == 1
}

// 入れ子の段に数える節: 子を持つ入れ物のうち、段に数えない形 (文書、リストの項目、段落、見出し、表の枠) 以外。
// リスト (項目は数えない)、引用、強調やリンクなどのインラインの入れ物が 1 段ずつになる。
// 数えない形は 1 本の道に高々 1 つずつ (項目はリストと対) なので、AST の深さは段数の 2 倍と少しに収まる
fn is_nesting<'a>(node: &'a AstNode<'a>) -> bool {
    node.first_child().is_some()
        && !matches!(
            node.data().value,
            NodeValue::Document
                | NodeValue::Item(_)
                | NodeValue::Paragraph
                | NodeValue::Heading(_)
                | NodeValue::Table(_)
                | NodeValue::TableRow(_)
                | NodeValue::TableCell
        )
}

/// 入れ子の段数が上限 (MAX_NESTING) を越える節のうち、最も外側のもの (文書順)。これらを外すと木は上限に収まる。
/// comrak の木を反復でたどる (traverse) ので、どれだけ深い木でも再帰しない
pub(super) fn too_deep_nodes<'a>(document: &'a AstNode<'a>) -> Vec<&'a AstNode<'a>> {
    let mut found = Vec::new();
    // 開いている節ごとの段数
    let mut levels: Vec<usize> = Vec::new();
    for edge in document.traverse() {
        match edge {
            NodeEdge::Start(node) => {
                let parent_level = levels.last().copied().unwrap_or(0);
                let nesting = is_nesting(node);
                if nesting && parent_level == MAX_NESTING {
                    found.push(node);
                }
                levels.push(parent_level + usize::from(nesting));
            }
            NodeEdge::End(_) => {
                levels.pop();
            }
        }
    }
    found
}

// markdown-it の core の normalize (`\r\n` と `\r` を `\n`、NUL を U+FFFD) と、StateBlock が行に数えない最後の行
// (改行で終わらず空白とタブだけの行) を除く。どちらも行の数と位置を変えないので、data-lines は原文の行のまま。
// AST の sourcepos の桁はこの本文の上の位置 (NUL のある行では原文とずれる)
pub(super) fn normalize_source(body: &str) -> String {
    let mut normalized = body
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\0', "\u{FFFD}");
    let blank_last_line = normalized
        .rsplit('\n')
        .next()
        .filter(|line| !line.is_empty() && line.chars().all(|c| matches!(c, ' ' | '\t')))
        .map(str::len);
    if let Some(len) = blank_last_line {
        normalized.truncate(normalized.len() - len);
    }
    normalized
}

const ASCII_SPACES: [char; 6] = [' ', '\t', '\n', '\u{0B}', '\u{0C}', '\r'];

// ノードの内容の末尾の ASCII の空白 (空白、タブ、LF、VT、FF、CR) を削る。NBSP や全角空白は残し、先頭は削らない
fn trim_end_ascii(html: &str) -> &str {
    html.trim_end_matches(ASCII_SPACES)
}

// ノードの印の並びの折りたたみの値: foldAll があれば 2、fold があれば 1、どちらもなければ 0 (大文字と小文字は区別する)
fn fold_of(marks: &[String]) -> u8 {
    if marks.iter().any(|mark| mark == FOLD_ALL) {
        2
    } else if marks.iter().any(|mark| mark == FOLD) {
        1
    } else {
        0
    }
}

// 文書が数式とフェンスのコードを含むか。包みがこれを見て、数式とコードの色付けのスタイルシートを足す。
// ノードにならない所 (引用の中、段落の中など) も数える。字下げのコードは数えない。
// 渡された木の中だけを見るので、木から外したノード (深すぎる入れ子) の中は数えない
fn features_of<'a>(document: &'a AstNode<'a>) -> ParsedFeatures {
    let mut features = ParsedFeatures::default();
    for node in document.descendants() {
        match &node.data().value {
            NodeValue::Math(_) => features.math = true,
            NodeValue::CodeBlock(block) if block.fenced => features.code = true,
            _ => {}
        }
        if features.math && features.code {
            break;
        }
    }
    features
}

/// 畳んだあとのルートの内容が空のときに入れる文字。frontmatter が写像で title の値が JS の真なら、その値を JS の文字列にしたもの。
/// それ以外 (title がない、偽の値、写像でない frontmatter、読めない frontmatter) は空
fn title_of(frontmatter: Option<&JsValue>) -> String {
    let Some(JsValue::Object(entries)) = frontmatter else {
        return String::new();
    };
    entries
        .get("title")
        .filter(|value| is_js_truthy(value))
        .map(js_to_string)
        .unwrap_or_default()
}

// JS の真偽。null、undefined、false、0、NaN、"" が偽で、配列と写像は空でも真
fn is_js_truthy(value: &JsValue) -> bool {
    match value {
        JsValue::Null | JsValue::Undefined => false,
        JsValue::Bool(flag) => *flag,
        JsValue::Number(number) => *number != 0.0 && !number.is_nan(),
        JsValue::String(text) => !text.is_empty(),
        JsValue::Array(_) | JsValue::Object(_) => true,
    }
}

// 組み立て中のノード。子は Builder の nodes の添字で持ち、包みを除いてから OutlineTree にする
#[derive(Debug, Default)]
struct Draft {
    // ノードの内容の HTML (末尾の空白を削ったもの)。OutlineTree の content になる
    html: String,
    first_text: Option<String>,
    tag: Option<BlockTag>,
    lines: Option<LineRange>,
    fold: u8,
    parts: Vec<ContentPart>,
    named: bool,
    owns_marks: bool,
    list_number: Option<u64>,
    list: Option<u32>,
    written: WrittenHead,
    // 1 つ外側の包みと、自分が包みになったか。どちらも全部を読んでから決める
    wrapper: Option<u32>,
    wraps: bool,
    children: Vec<usize>,
    // 自分の中身がないか (項目の番号、コメント、参照の定義は数えない)
    hollow: bool,
    // 自分の行に持つ、行末の印と折りたたみの印 (行ごと)
    marks: Vec<UnusedMark>,
}

impl Draft {
    fn into_tree(self, children: Vec<OutlineTree>) -> OutlineTree {
        let wraps = self.can_wrap();
        OutlineTree {
            content: self.html,
            first_text: self.first_text,
            children,
            tag: self.tag,
            lines: self.lines,
            fold: self.fold,
            parts: self.parts,
            named: self.named,
            owns_marks: self.owns_marks,
            list_number: self.list_number,
            list: self.list,
            written: WrittenHead {
                hollow: self.hollow,
                wraps,
                ..self.written
            },
            wrapper: self.wrapper,
        }
    }
}

impl Branch for Draft {
    fn children(&self) -> &[usize] {
        &self.children
    }

    fn children_mut(&mut self) -> &mut Vec<usize> {
        &mut self.children
    }

    // 見出しは、印か折りたたみの印を持つときは残す
    fn can_wrap(&self) -> bool {
        self.hollow
            && match self.tag {
                Some(BlockTag::Li) => true,
                Some(BlockTag::Heading(_)) => self.marks.is_empty() && self.fold == 0,
                _ => false,
            }
    }

    fn is_empty(&self) -> bool {
        self.html.is_empty()
    }
}

// 組み上げた結果
struct Built {
    root: OutlineTree,
    wrappers: Vec<Wrapper>,
    before_heading: Vec<OutlineTree>,
    unused_marks: Vec<UnusedMark>,
}

// 見出しとリストからツリーを組む状態。nodes の先頭の 2 つは、最上位と、最初の見出しより前の入れ物。
// ノードは親が子より前になる順に足す
struct Builder<'t, 'a, 's> {
    tokens: &'t Tokens<'a, 's>,
    task_marks: &'t TaskMarks,
    nodes: Vec<Draft>,
    // 読んだリストの数。項目の list の番号になる
    lists: u32,
    // ノードの 1 行目の規則で読む文書か (項目が名前を持てるかに効く)
    first_line_rule: bool,
    // 行末の印を取り除いた行 (文書の全体での添字)
    marks: &'t IndexMap<usize, LineMarks>,
    frontmatter_lines: usize,
    // 文書の頭にあって YAML として読めなかった frontmatter の行の数 (本文として読んでいる)
    unread_head: usize,
}

// リストを読む残りの仕事。深い入れ子でも再帰しないよう積んでおき、文書の順に取り出す
enum Pending<'a> {
    List {
        parent: usize,
        list: &'a AstNode<'a>,
    },
    Item {
        parent: usize,
        item: &'a AstNode<'a>,
        number: Option<u64>,
        list: u32,
    },
}

fn is_list<'a>(node: &'a AstNode<'a>) -> bool {
    matches!(node.data().value, NodeValue::List(_))
}

fn is_paragraph<'a>(node: &'a AstNode<'a>) -> bool {
    matches!(node.data().value, NodeValue::Paragraph)
}

impl<'a> Builder<'_, 'a, '_> {
    // 最上位のブロックを上から読む。見出しは開いている見出しのうち自分より浅い最後のものの子に、表、コード、画像、リストの項目は
    // 最後に開いた見出しの子にする (なければ最上位)。ほかのブロックはノードにせず、中も読まない。
    // 見出しのあと空行だけをはさんで続く引用ブロックは、その見出しの詳細にする (ノードにはしない)
    fn read_blocks(&mut self, document: &'a AstNode<'a>) {
        // 開いている見出しの (深さ, ノード)。後ろほど新しい
        let mut open: Vec<(u8, usize)> = Vec::new();
        let mut has_heading = false;
        // 詳細を受ける見出しのノードと、その見出しか直前の詳細の最後の行 (sourcepos の行)
        let mut details: Option<(usize, usize)> = None;
        for block in document.children() {
            let position = block.data().sourcepos;
            let quote = matches!(block.data().value, NodeValue::BlockQuote);
            if quote
                && let Some((heading, after)) = details
                && self.tokens.blank_between(after, position.start.line)
            {
                self.add_heading_details(heading, block);
                details = Some((heading, position.end.line));
                continue;
            }
            details = None;
            let heading_level = match &block.data().value {
                NodeValue::Heading(heading) => Some(heading.level),
                _ => None,
            };
            if let Some(level) = heading_level {
                let Some(node) = self.heading(block, level) else {
                    continue;
                };
                if !has_heading {
                    self.set_aside_before_heading();
                    has_heading = true;
                }
                while open.last().is_some_and(|&(depth, _)| depth >= level) {
                    open.pop();
                }
                let parent = open.last().map_or(ROOT, |&(_, parent)| parent);
                if parent == ROOT {
                    self.set_aside_unread_head(level);
                }
                self.attach(parent, node);
                open.push((level, node));
                details = Some((node, position.end.line));
                continue;
            }
            let parent = open.last().map_or(ROOT, |&(_, parent)| parent);
            let node = match &block.data().value {
                NodeValue::List(_) => {
                    self.add_list(parent, block);
                    None
                }
                NodeValue::Table(_) => self.whole_block(block, BlockTag::Table),
                NodeValue::CodeBlock(_) => self.whole_block(block, BlockTag::Pre),
                NodeValue::Paragraph => self.image(block),
                _ => None,
            };
            if let Some(node) = node {
                self.attach(parent, node);
            }
        }
    }

    // 最初の見出しより前に書いたものを、図に出さない側へ移す (文書の題より前に置いたロゴの画像などで、題がルートでなくなるのを避ける)
    fn set_aside_before_heading(&mut self) {
        let Some(root) = self.nodes.get_mut(ROOT) else {
            return;
        };
        let before = std::mem::take(&mut root.children);
        if let Some(aside) = self.nodes.get_mut(BEFORE_HEADING) {
            aside.children = before;
        }
    }

    // YAML として読めない frontmatter の字が見出しに読まれたものを、それより浅い見出し (文書の題) が来たら、図に出さない側へ移す。
    // 書いている途中の YAML で、題がルートでなくなるのを避ける
    fn set_aside_unread_head(&mut self, level: u8) {
        if self.unread_head == 0 {
            return;
        }
        let top = self
            .nodes
            .get_mut(ROOT)
            .map(|root| std::mem::take(&mut root.children))
            .unwrap_or_default();
        let (unread, rest): (Vec<usize>, Vec<usize>) = top.into_iter().partition(|&index| {
            self.nodes.get(index).is_some_and(|node| {
                matches!(node.tag, Some(BlockTag::Heading(own)) if own > level)
                    && node
                        .lines
                        .as_ref()
                        .is_some_and(|lines| (lines.start as usize) < self.unread_head)
            })
        });
        if let Some(root) = self.nodes.get_mut(ROOT) {
            root.children = rest;
        }
        if let Some(aside) = self.nodes.get_mut(BEFORE_HEADING) {
            aside.children.extend(unread);
        }
    }

    // 始まりの行の行末の印 (文書の全体での行の添字と、行の中の範囲)
    fn line_marks(&self, lines: Option<&LineRange>) -> Vec<UnusedMark> {
        lines
            .map(|lines| lines.start as usize)
            .and_then(|line| Some((line, self.marks.get(&line)?)))
            .map(|(line, marks)| UnusedMark {
                line,
                range: marks.range.clone(),
            })
            .into_iter()
            .collect()
    }

    // 見出しのノード。内容と印は、見出しの開きのトークンの次のインラインのトークンから取る
    fn heading(&mut self, heading: &'a AstNode<'a>, level: u8) -> Option<usize> {
        let (open, _) = self.tokens.range_of(heading)?;
        let inline = self
            .tokens
            .toks
            .get(open + 1)
            .filter(|tok| tok.kind == Kind::Inline);
        let html = inline.map_or("", |tok| trim_end_ascii(&tok.content));
        let lines = self.lines_of(heading);
        let fold = inline.map_or(0, |tok| fold_of(&tok.comments));
        let draft = Draft {
            html: html.to_string(),
            tag: Some(BlockTag::Heading(level)),
            fold,
            named: true,
            owns_marks: true,
            hollow: is_only_comments(html),
            marks: self.line_marks(lines.as_ref()),
            written: WrittenHead {
                task_mark: self.tokens.heading_mark(heading),
                takes_mark: true,
                ..WrittenHead::default()
            },
            lines,
            ..Draft::default()
        };
        Some(self.push(draft))
    }

    // 表とコードのノード。内容は要素のトークン (開きから閉じまで。コードは 1 つ) を書き出したもの。子と名前は持たない
    fn whole_block(&mut self, block: &'a AstNode<'a>, tag: BlockTag) -> Option<usize> {
        let (open, close) = self.tokens.range_of(block)?;
        let html = self.tokens.render_range(open, close + 1);
        let draft = Draft {
            html: trim_end_ascii(&html).to_string(),
            tag: Some(tag),
            lines: self.lines_of(block),
            owns_marks: true,
            ..Draft::default()
        };
        Some(self.push(draft))
    }

    // 見出しのノードの parts に、詳細にする引用ブロックを足す (最初の 1 つの前に見出しの内容を置く)。split_details が項目と同じく切り分ける
    fn add_heading_details(&mut self, heading: usize, quote: &'a AstNode<'a>) {
        // トークンの列は引用ブロックの区間を必ず持ち、heading は nodes の添字なので、どちらの else にも来ない
        let Some((open, close)) = self.tokens.range_of(quote) else {
            return;
        };
        let part = ContentPart::Quote {
            open: self.tokens.render_range(open, open + 1),
            inner: self.tokens.render_range(open + 1, close),
            close: self.tokens.render_range(close, close + 1),
            lines: self.lines_of(quote),
        };
        let Some(node) = self.nodes.get_mut(heading) else {
            return;
        };
        if node.parts.is_empty() {
            // 見出しの要素の閉じのあとの改行 (`</h2>\n`) にあたる改行で、見出しの内容と引用ブロックを分ける
            node.parts
                .push(ContentPart::Html(format!("{}\n", node.html)));
        }
        node.parts.push(part);
        node.parts.push(ContentPart::Html(String::new()));
        // 引用が詳細として図に出る文書では、見出しの中身になる
        node.hollow &= !self.first_line_rule;
    }

    // ノードを nodes に足して添字を返す
    fn push(&mut self, draft: Draft) -> usize {
        self.nodes.push(draft);
        self.nodes.len() - 1
    }

    fn lines_of(&self, block: &'a AstNode<'a>) -> Option<LineRange> {
        let (start, end) = self.tokens.map_of_node(block)?;
        Some(LineRange {
            start: to_u32(start),
            end: to_u32(end),
        })
    }

    // 親に子を足す。子は書いた順に並ぶ
    fn attach(&mut self, parent: usize, child: usize) {
        if let Some(node) = self.nodes.get_mut(parent) {
            node.children.push(child);
        }
    }

    // 画像だけの段落 (要素になる子がちょうど 1 つで、それが画像か生の img のタグ) を画像のノードにする。
    // 内容はその画像だけを書き出したもので、段落の中の文字とコメントは入らない
    fn image(&mut self, paragraph: &'a AstNode<'a>) -> Option<usize> {
        self.tokens.range_of(paragraph)?;
        let elements = self.tokens.element_children(paragraph);
        let [image] = elements.as_slice() else {
            return None;
        };
        let is_image = match &image.data().value {
            NodeValue::Image(_) => true,
            NodeValue::HtmlInline(literal) => is_img_tag(literal),
            _ => false,
        };
        if !is_image {
            return None;
        }
        let html = self.tokens.render_inline(image);
        let draft = Draft {
            html: trim_end_ascii(&html).to_string(),
            tag: Some(BlockTag::Img),
            lines: self.lines_of(paragraph),
            named: true,
            owns_marks: true,
            ..Draft::default()
        };
        Some(self.push(draft))
    }

    // リストの項目と、項目の直下の入れ子のリストの項目を、文書の順に足す。リストはノードにせず、項目を親に直接つなぐ
    fn add_list(&mut self, parent: usize, list: &'a AstNode<'a>) {
        let mut pending = vec![Pending::List { parent, list }];
        while let Some(work) = pending.pop() {
            match work {
                Pending::List { parent, list } => {
                    let NodeValue::List(info) = list.data().value else {
                        continue;
                    };
                    let index = self.lists;
                    self.lists += 1;
                    // 番号は開始の番号 (最初の項目に書いた数) + リストの中での項目の順。2 つ目からの項目に書いた数は見ない
                    let numbered = info.list_type == ListType::Ordered;
                    let items: Vec<Pending<'a>> = list
                        .children()
                        .enumerate()
                        .map(|(order, item)| Pending::Item {
                            parent,
                            item,
                            number: numbered.then(|| info.start as u64 + order as u64),
                            list: index,
                        })
                        .collect();
                    pending.extend(items.into_iter().rev());
                }
                Pending::Item {
                    parent,
                    item,
                    number,
                    list,
                } => {
                    let Some(node) = self.item(item, number, list) else {
                        continue;
                    };
                    self.attach(parent, node);
                    let nested: Vec<Pending<'a>> = item
                        .children()
                        .filter(|child| is_list(child))
                        .map(|nested| Pending::List {
                            parent: node,
                            list: nested,
                        })
                        .collect();
                    pending.extend(nested.into_iter().rev());
                }
            }
        }
    }

    // 項目のノード。番号付きの項目は、最初のブロックが段落なら段落の頭に、ほかは内容の前に「番号. 」を付ける。list は入っていたリストの番号
    fn item(&mut self, item: &'a AstNode<'a>, number: Option<u64>, list: u32) -> Option<usize> {
        self.tokens.range_of(item)?;
        let blocks: Vec<&'a AstNode<'a>> =
            item.children().filter(|child| !is_list(child)).collect();
        let number_text = number
            .map(|number| format!("{number}. "))
            .unwrap_or_default();
        let (prefix, pieces) = self.item_pieces(&blocks, &number_text);
        let body: String = pieces.iter().map(ContentPart::written).collect();
        let body = trim_end_ascii(&body);
        let comments: Vec<String> = blocks
            .iter()
            .filter_map(|block| self.tokens.range_of(block))
            .flat_map(|(open, close)| self.tokens.comments_in(open, close + 1))
            .collect();
        let lines = self.lines_of(item);
        let item_line = item.data().sourcepos.start.line;
        let starts_here = |block: &'a AstNode<'a>| block.data().sourcepos.start.line == item_line;
        // 1 行目に入れ子のリストの項目があれば、その行の印は中の項目のもの
        let owns_marks = !item
            .first_child()
            .is_some_and(|first| is_list(first) && starts_here(first));
        let first_paragraph = item.first_child().filter(|first| is_paragraph(first));
        let named = match item.first_child() {
            _ if first_paragraph.is_some() => true,
            Some(first) if is_list(first) => false,
            first => !self.first_line_rule || first.is_some_and(starts_here),
        };
        let first_text = first_paragraph
            .filter(|first| blocks.len() > 1 || self.tokens.is_wrapped(first))
            .map(|first| format!("{number_text}{}", self.tokens.inline_of(first)))
            .or_else(|| Some(format!("{number_text}{}", self.leading_html(&blocks)?)));
        let hollow = is_only_comments(body);
        let end_of = |block: Option<&&'a AstNode<'a>>| {
            block
                .and_then(|block| self.lines_of(block))
                .map(|lines| lines.end)
        };
        let mut marks = if owns_marks {
            self.line_marks(lines.as_ref())
        } else {
            Vec::new()
        };
        marks.extend(blocks.iter().filter_map(|block| self.fold_mark(block)));
        let draft = Draft {
            html: format!("{prefix}{body}"),
            first_text,
            tag: Some(BlockTag::Li),
            fold: fold_of(&comments),
            named,
            owns_marks,
            hollow,
            list_number: number,
            list: Some(list),
            written: WrittenHead {
                marker: self.marker_of(item),
                name_line: first_paragraph.map(|first| to_u32(self.tokens.text_line(first))),
                name_end: end_of(first_paragraph.as_ref()),
                text_end: end_of(blocks.iter().find(|block| is_paragraph(block))),
                body_end: end_of(blocks.last()),
                task_mark: self.task_marks.of_item(item),
                takes_mark: self.task_marks.takes_mark(item),
                holds_item: !owns_marks,
                ..WrittenHead::default()
            },
            parts: split_at_quotes(prefix, pieces),
            marks,
            lines,
            ..Draft::default()
        };
        Some(self.push(draft))
    }

    // 項目の頭に続く HTML のブロックの字。すぐ下が段落か、ブロックがそれだけなら None。コメントは中身に数えないので、コメントだけでも None
    fn leading_html(&self, blocks: &[&'a AstNode<'a>]) -> Option<String> {
        let is_html =
            |block: &&&'a AstNode<'a>| matches!(block.data().value, NodeValue::HtmlBlock(_));
        let count = blocks.iter().take_while(is_html).count();
        let below = blocks.get(count)?;
        let ranges = blocks.iter().take(count);
        let html: String = ranges
            .filter_map(|block| self.tokens.range_of(block))
            .map(|(open, close)| self.tokens.render_range(open, close + 1))
            .collect();
        (!is_paragraph(below) && !is_only_comments(&html)).then_some(html)
    }

    // 項目の直下のブロックのうち、折りたたみの印だけのもの
    fn fold_mark(&self, block: &'a AstNode<'a>) -> Option<UnusedMark> {
        let data = block.data();
        let NodeValue::HtmlBlock(html) = &data.value else {
            return None;
        };
        let mark = magic_comment(&html.literal)?;
        if fold_of(&[mark]) == 0 {
            return None;
        }
        let start = data.sourcepos.start.column.saturating_sub(1);
        let written = html.literal.lines().next().unwrap_or_default().trim_end();
        Some(UnusedMark {
            line: data.sourcepos.start.line.saturating_sub(1) + self.frontmatter_lines,
            range: start..start + written.len(),
        })
    }

    // 項目の印の位置。内容は、印のあとの空白が 5 桁以上なら字下げのコードで、印のすぐあとの空白 1 つの後ろから始まる
    fn marker_of(&self, item: &'a AstNode<'a>) -> Option<Marker> {
        let position = item.data().sourcepos.start;
        let start = position.column.saturating_sub(1);
        let text = self.tokens.line(position.line).get(start..)?;
        let digits = text.len() - text.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        let after = text.get(digits + 1..).unwrap_or_default();
        let blank = after.len() - after.trim_start_matches([' ', '\t']).len();
        let column = |text: &str| {
            text.chars().fold(0, |column, c| match c {
                '\t' => column / 4 * 4 + 4,
                _ => column + 1,
            })
        };
        let whole = self.tokens.line(position.line);
        let mark_end = start + digits + 1;
        let width = column(whole.get(..mark_end + blank).unwrap_or_default())
            - column(whole.get(..mark_end).unwrap_or_default());
        let code = blank < after.len() && width > 4;
        let line = position.line.saturating_sub(1) + self.frontmatter_lines;
        let owns_line = item.first_child().is_none_or(|first| {
            !is_list(first) || first.data().sourcepos.start.line != position.line
        });
        let content = match self.marks.get(&line) {
            Some(marks) if marks.alone && owns_line => marks.range.start,
            _ => mark_end + if code { 1 } else { blank },
        };
        Some(Marker {
            line: to_u32(line),
            start: to_u32(start),
            content: to_u32(content),
        })
    }

    // 項目の内容の断片 (書いた順)。引用ブロックは 1 つずつの断片にし、間の HTML と分ける。間にあった入れ子のリストは、なかったものとして並べる。
    // 空行のないリストの段落はタグを書かないので、リストを除いて段落が続くときは、後ろの段落にタグを書いて字がつながらないようにする。
    // DOM の `:scope > blockquote[data-lines]` にあたるのは Markdown の引用ブロックだけ (生の HTML の blockquote は data-lines を持たない)。
    // 閉じていない生の HTML (`<div>` だけの行など) のあとの引用ブロックが DOM でその要素の中に入るかは、詳細の切り分けの側が見る。
    // 最初のブロックがタグを書く段落なら、number をその開きのタグのすぐあとに入れる。ほかは、断片の前に置く字として返す
    fn item_pieces<'n>(
        &self,
        blocks: &[&'a AstNode<'a>],
        number: &'n str,
    ) -> (&'n str, Vec<ContentPart>) {
        let mut before = number;
        let mut pieces = Vec::with_capacity(blocks.len() + 1);
        let mut after_hidden = false;
        for (index, block) in blocks.iter().enumerate() {
            let Some((open, close)) = self.tokens.range_of(block) else {
                continue;
            };
            let hidden = self.tokens.is_hidden(open);
            // 項目の開きのタグのあとは、段落の字が続くときのほかは改行する
            if index == 0 && !hidden {
                pieces.push(ContentPart::Html("\n".to_string()));
            }
            pieces.push(if matches!(block.data().value, NodeValue::BlockQuote) {
                ContentPart::Quote {
                    open: self.tokens.render_after(after_hidden, open, open + 1),
                    inner: self.tokens.render_range(open + 1, close),
                    close: self.tokens.render_range(close, close + 1),
                    lines: self.lines_of(block),
                }
            } else if hidden && after_hidden {
                ContentPart::Html(self.tokens.render_shown_paragraph(open, close))
            } else if index == 0 && !hidden && matches!(block.data().value, NodeValue::Paragraph) {
                before = "";
                ContentPart::Html(format!(
                    "{}{number}{}",
                    self.tokens.render_after(false, open, open + 1),
                    self.tokens.render_range(open + 1, close + 1)
                ))
            } else {
                ContentPart::Html(self.tokens.render_after(after_hidden, open, close + 1))
            });
            after_hidden = hidden;
        }
        (before, pieces)
    }

    // 図に出さない包みを除き、ルートを決めてから、添字で持った子をたどって OutlineTree にする。子を親より先に作るので再帰しない
    fn finish(self) -> Built {
        let mut nodes = self.nodes;
        let written_parents = written_parents(&nodes);
        lift_out_of_wrappers(&mut nodes);
        let root = root_of(&nodes, ROOT);
        let aside = nodes
            .get_mut(BEFORE_HEADING)
            .map(|node| std::mem::take(&mut node.children))
            .unwrap_or_default();
        let mut unused: Vec<UnusedMark> = nodes
            .iter_mut()
            .filter(|node| node.wraps)
            .flat_map(|node| std::mem::take(&mut node.marks))
            .collect();
        let aside_order = without_blank_children(&mut nodes, &aside, &mut unused);
        for &index in &aside_order {
            if let Some(node) = nodes.get(index)
                && node.hollow
                && node.tag == Some(BlockTag::Li)
            {
                unused.extend(node.marks.iter().cloned());
            }
        }
        let root_order = without_blank_children(&mut nodes, &[root], &mut unused);
        let wrappers = number_wrappers(&mut nodes, &written_parents, &root_order);
        let mut built: Vec<Option<OutlineTree>> = nodes.iter().map(|_| None).collect();
        for index in aside_order.into_iter().chain(root_order).rev() {
            let Some(draft) = nodes.get_mut(index).map(std::mem::take) else {
                continue;
            };
            let children = draft
                .children
                .iter()
                .filter_map(|&child| built.get_mut(child).and_then(Option::take))
                .collect();
            if let Some(slot) = built.get_mut(index) {
                *slot = Some(draft.into_tree(children));
            }
        }
        let mut take = |index: usize| built.get_mut(index).and_then(Option::take);
        let before_heading = aside.into_iter().filter_map(&mut take).collect();
        Built {
            // ルートの添字はいつも nodes の中にあるので、代わりの空のノードは使われない
            root: take(root).unwrap_or_else(|| Draft::default().into_tree(Vec::new())),
            wrappers,
            before_heading,
            unused_marks: merged_by_line(unused),
        }
    }
}

// 子を持つ空の項目と空の見出しを木から外し、その子を同じ位置に並べる。nodes は親が子より前にある
fn lift_out_of_wrappers(nodes: &mut [Draft]) {
    for node in nodes.iter_mut() {
        node.wraps = is_wrapper(node);
    }
    lift_children(nodes, |node| node.wraps);
}

// 書いたとおりの親 (添字)。最上位と、最初の見出しより前の入れ物は自分自身
fn written_parents(nodes: &[Draft]) -> Vec<usize> {
    let mut parents: Vec<usize> = (0..nodes.len()).collect();
    for (index, node) in nodes.iter().enumerate() {
        for &child in &node.children {
            if let Some(parent) = parents.get_mut(child) {
                *parent = index;
            }
        }
    }
    parents
}

// 図に出さない包みと空の子を、文書の順の並びにする。ノードと包みには、1 つ外側の包みの番号を持たせる。order は図に出るノードの順
fn number_wrappers(nodes: &mut [Draft], parents: &[usize], order: &[usize]) -> Vec<Wrapper> {
    let ids: HashMap<usize, u32> = order.iter().copied().zip(1..).collect();
    let mut wrappers: Vec<Wrapper> = Vec::new();
    // 包みと空の子の番号、最上位から続いているか、すぐ外側の図に出るノード
    let mut numbers: Vec<Option<u32>> = vec![None; nodes.len()];
    let mut under_root = vec![false; nodes.len()];
    let mut holders: Vec<Option<u32>> = vec![None; nodes.len()];
    for index in 0..nodes.len() {
        let parent = parents.get(index).copied().unwrap_or(index);
        let id = ids.get(&index).copied();
        let is_under = index == ROOT || under_root.get(parent).copied().unwrap_or(false);
        let holder = holders.get(parent).copied().flatten();
        let outer = numbers.get(parent).copied().flatten();
        if let Some(slot) = under_root.get_mut(index) {
            *slot = is_under;
        }
        if let Some(slot) = holders.get_mut(index) {
            *slot = id.filter(|_| index != ROOT).or(holder);
        }
        let Some(node) = nodes.get_mut(index).filter(|_| is_under && index != ROOT) else {
            continue;
        };
        node.wrapper = outer;
        if id.is_some() {
            continue;
        }
        if let Some(slot) = numbers.get_mut(index) {
            *slot = Some(to_u32(wrappers.len()));
        }
        wrappers.push(Wrapper {
            lines: node.lines.clone(),
            level: match node.tag {
                Some(BlockTag::Heading(level)) => Some(level),
                _ => None,
            },
            blank: !node.wraps,
            node: holder,
            marker: node.written.marker,
            parent: outer,
            list: node.list,
            number: node.list_number,
        });
    }
    wrappers
}

// tops から下のノードを先行順に並べる。親のただ 1 つの子で、子も書くものもないノードは除き、持っていた印を unused に足す
fn without_blank_children(
    nodes: &mut [Draft],
    tops: &[usize],
    unused: &mut Vec<UnusedMark>,
) -> Vec<usize> {
    let mut order = Vec::new();
    let mut stack: Vec<usize> = tops.iter().rev().copied().collect();
    while let Some(index) = stack.pop() {
        order.push(index);
        if let Some(child) = blank_only_child(nodes, index).and_then(|only| nodes.get_mut(only)) {
            unused.append(&mut child.marks);
            if let Some(node) = nodes.get_mut(index) {
                node.children.clear();
            }
        }
        if let Some(node) = nodes.get(index) {
            stack.extend(node.children.iter().rev().copied());
        }
    }
    order
}

// 同じ行の印を 1 つにまとめ、行の順に並べる
fn merged_by_line(marks: Vec<UnusedMark>) -> Vec<UnusedMark> {
    let mut lines: BTreeMap<usize, Range<usize>> = BTreeMap::new();
    for UnusedMark { line, range } in marks {
        lines
            .entry(line)
            .and_modify(|known| {
                *known = known.start.min(range.start)..known.end.max(range.end);
            })
            .or_insert(range);
    }
    lines
        .into_iter()
        .map(|(line, range)| UnusedMark { line, range })
        .collect()
}

/// 書き出した HTML が、コメントと空白だけか。段落に書いたコメントは、空行のあるリストでは段落の要素に包まれるので、その要素も除いて見る
pub(crate) fn is_only_comments(html: &str) -> bool {
    let mut rest = html.trim_start_matches(ASCII_SPACES);
    let mut in_paragraph = false;
    loop {
        rest = if let Some(comment) = rest.strip_prefix("<!--") {
            // `<!-->` と `<!--->` も閉じたコメント。閉じていないコメントは、残りの全部がコメント
            [">", "->"]
                .iter()
                .find(|end| comment.starts_with(**end))
                .map(|end| end.len())
                .or_else(|| comment.find("-->").map(|at| at + "-->".len()))
                .and_then(|end| comment.get(end..))
                .unwrap_or_default()
        } else if let Some((_, inner)) = rest
            .strip_prefix("<p data-lines=")
            .and_then(|opened| opened.split_once('>'))
        {
            in_paragraph = true;
            inner
        } else if let Some(after) = rest.strip_prefix("</p>").filter(|_| in_paragraph) {
            in_paragraph = false;
            after
        } else {
            return rest.is_empty();
        }
        .trim_start_matches(ASCII_SPACES);
    }
}

/// 項目の 1 行目に書かれたブロックの書き始め (A-219)。行は本文の 1 始まり、桁と長さは文字で数える (位置の診断に使う)
#[derive(Debug, Clone, PartialEq)]
pub(super) struct FirstLineBlock {
    pub(super) line: usize,
    pub(super) column: usize,
    pub(super) length: usize,
    // 書き換える位置 (本文の行の中のバイト) と書き換え方
    byte: usize,
    kind: FirstLineKind,
    // 書き換える前の行
    written: String,
}

impl FirstLineBlock {
    // 書き換える行の添字
    fn rewritten_line(&self) -> usize {
        self.line.saturating_sub(1) + usize::from(self.kind == FirstLineKind::Table)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum FirstLineKind {
    // 表の見出しの行。次の区切りの行を文字にする
    Table,
    // 字下げのコード。前の空白を 1 つに詰めてから書き始めを文字にする
    IndentedCode,
    // それ以外のブロック。書き始めの記号を文字にする
    Other,
}

#[cfg(test)]
thread_local! {
    /// 本文の全体を読んだ回数
    pub(super) static BODY_READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// 本文を読んだもの
pub(super) struct OutlineBody<'a> {
    pub(super) document: &'a AstNode<'a>,
    /// 読んだ本文 (1 行目のブロックの書き始めを文字に書き換えたもの)
    pub(super) text: String,
    // 読むあいだ、印だけの行に置いた仮の中身 (text には残っている)
    pub(super) fillers: Vec<Filler>,
    /// 書き換えた項目の 1 行目 (block-on-first-line の診断に使う)
    pub(super) blocks: Vec<FirstLineBlock>,
    pub(super) task_marks: TaskMarks,
    /// 印の字を戻して読んだ行 (文書の全体での添字。昇順)
    pub(super) unread_marks: Vec<usize>,
}

// 印の字を戻して読み直す回数の上限。戻した字が HTML のブロックを閉じると、後ろの行が項目に変わることがある
const MARK_ROUNDS: usize = 4;

/// 本文 (normalize_source を当てたもの) を読む。ノードの項目の 1 行目がブロックの書き始めなら、その行を文字として読むよう
/// 書き換えて読み直す (A-219。2 行目以降はそれだけでブロックになるかで決まる)。読んだあと、ノードの 1 行目の生の HTML を文字にする。
/// marks は行末の印を取り除いた行 (文書の全体での添字)。項目の印だけが残る行には、仮の中身を置いて読み、読んだ木から除く。
/// 読んだ木で項目も見出しも始まらない行の印は、ただの字なので、取り除いた字を戻して読み直す。
/// rule が偽 (markdag の記法を読まない文書) なら、書き換えずに読んだまま返す
pub(super) fn parse_outline_body<'a>(
    arena: &'a Arena<'a>,
    body: &str,
    rule: bool,
    marks: &IndexMap<usize, LineMarks>,
    frontmatter_lines: usize,
) -> OutlineBody<'a> {
    let mut read = read_outline_body(arena, body, rule, marks, Vec::new(), frontmatter_lines);
    for _ in 0..MARK_ROUNDS {
        let unread = unread_marks(read.document, marks, frontmatter_lines);
        if unread == read.unread_marks {
            break;
        }
        let body = with_marks(body, marks, &unread, frontmatter_lines);
        read = read_outline_body(arena, &body, rule, marks, unread, frontmatter_lines);
    }
    read
}

fn read_outline_body<'a>(
    arena: &'a Arena<'a>,
    body: &str,
    rule: bool,
    marks: &IndexMap<usize, LineMarks>,
    unread_marks: Vec<usize>,
    frontmatter_lines: usize,
) -> OutlineBody<'a> {
    let read = |text: &str| {
        #[cfg(test)]
        BODY_READS.with(|count| count.set(count.get() + 1));
        parse_body(arena, text)
    };
    let bare = bare_mark_lines(marks, &unread_marks, frontmatter_lines);
    let (mut text, mut fillers) = mark_lines::fill(body, &bare);
    let mut document = read(&text);
    let mut task_marks = TaskMarks::new(marks, frontmatter_lines);
    task_marks.add_items(document, &text, &fillers);
    let mut found: Vec<FirstLineBlock> = Vec::new();
    if !rule {
        return OutlineBody {
            document,
            text,
            fillers,
            blocks: found,
            task_marks,
            unread_marks,
        };
    }
    // 書き換えで前のブロックが閉じると、後ろの行が新しい項目の 1 行目になりうるので、なくなるまで繰り返す。
    // 1 回ごとに、書き換えていない行か仮の中身が 1 つ以上減るので、行の数の 2 倍より多くは回らない
    for _ in 0..=text.matches('\n').count() * 2 {
        let blocks = first_line_blocks(document, &text, &fillers);
        if restore_strays(document, &mut text, &mut found) {
            // 書き換えていない形で読み直す
        } else if !blocks.is_empty() {
            text = rewrite_first_lines(&text, &blocks);
            found.extend(blocks);
        } else if !mark_lines::drop_strays(document, &mut text, &mut fillers) {
            break;
        }
        document = read(&text);
        task_marks.add_items(document, &text, &fillers);
    }
    mark_lines::clear(document, &text, &fillers);
    literal_first_lines(document, &text);
    OutlineBody {
        document,
        text,
        fillers,
        blocks: found,
        task_marks,
        unread_marks,
    }
}

// ノードになる項目 (文書の直下から、リストと項目だけを通ってたどれる項目) を文書の順に返す。引用などの中の項目はノードでない。
// 深い入れ子でも再帰しないよう、木を反復でたどる
pub(super) fn node_items<'a>(document: &'a AstNode<'a>) -> Vec<&'a AstNode<'a>> {
    let mut items = Vec::new();
    let mut inside: Vec<bool> = Vec::new();
    for edge in document.traverse() {
        match edge {
            NodeEdge::Start(node) => {
                let value = &node.data().value;
                let reachable = match value {
                    NodeValue::Document => true,
                    NodeValue::List(_) | NodeValue::Item(_) => {
                        inside.last().copied().unwrap_or(false)
                    }
                    _ => false,
                };
                if reachable && matches!(value, NodeValue::Item(_)) {
                    items.push(node);
                }
                inside.push(reachable);
            }
            NodeEdge::End(_) => {
                inside.pop();
            }
        }
    }
    items
}

// ノードの項目のうち、1 行目がブロック (表、コード、HTML のブロック、引用、ATX の見出し、区切り線) で始まるもの。
// 入れ子のリストは、その項目がノードになるので含めない。
// 下線の見出し (`- a` の次の行が `---`) は 1 行目が文字なので含めない。magic comment だけの HTML のブロックは印なので含めない
fn first_line_blocks<'a>(
    document: &'a AstNode<'a>,
    text: &str,
    fillers: &[Filler],
) -> Vec<FirstLineBlock> {
    // 当たる項目のない文書がほとんどなので、行には、当たる項目があったときだけ分ける
    let mut lines: Vec<&str> = Vec::new();
    let mut blocks = Vec::new();
    for item in node_items(document) {
        let Some(first) = item.first_child() else {
            continue;
        };
        let start = first.data().sourcepos.start;
        if start.line != item.data().sourcepos.start.line
            || mark_lines::is_filled(fillers, start.line.saturating_sub(1))
        {
            continue;
        }
        let kind = match &first.data().value {
            NodeValue::Table(_) => FirstLineKind::Table,
            NodeValue::CodeBlock(code) if !code.fenced => FirstLineKind::IndentedCode,
            NodeValue::HtmlBlock(html) if magic_comment(&html.literal).is_some() => continue,
            NodeValue::Heading(heading) if heading.setext => continue,
            NodeValue::CodeBlock(_)
            | NodeValue::HtmlBlock(_)
            | NodeValue::BlockQuote
            | NodeValue::Heading(_)
            | NodeValue::ThematicBreak => FirstLineKind::Other,
            _ => continue,
        };
        if lines.is_empty() {
            lines = text.split('\n').collect();
        }
        let line = lines
            .get(start.line.saturating_sub(1))
            .copied()
            .unwrap_or("");
        let byte = start.column.saturating_sub(1).min(line.len());
        // TODO(port): Rust 側の不到達 (comrak の桁は文字の境界)。境界でなければ行の頭から数える
        let rest = line.get(byte..).unwrap_or(line);
        // 字下げのコードの桁は、タブがあると字より前になる
        let written = rest.trim_start_matches([' ', '\t']);
        let before = line.strip_suffix(written).unwrap_or_default();
        let mut block = FirstLineBlock {
            line: start.line,
            column: before.chars().count() + 1,
            length: written.trim_end_matches([' ', '\t']).chars().count(),
            byte,
            kind,
            written: String::new(),
        };
        let written = lines.get(block.rewritten_line());
        block.written = written.copied().unwrap_or_default().to_string();
        blocks.push(block);
    }
    blocks
}

// 書き換えた行のうち、前のブロックの読み方が変わって項目の 1 行目でなくなったもの (コードの中など) を、書いたとおりに戻す。
// 1 つでも戻したら true で、呼ぶ側が読み直す。行の読み方は上の行だけで決まるので、戻すたびに、正しく読めている行が下へ延びる
fn restore_strays<'a>(
    document: &'a AstNode<'a>,
    text: &mut String,
    found: &mut Vec<FirstLineBlock>,
) -> bool {
    if found.is_empty() {
        return false;
    }
    let starts: HashSet<usize> = node_items(document)
        .into_iter()
        .map(|item| item.data().sourcepos.start.line)
        .collect();
    let strays: Vec<FirstLineBlock> = found
        .extract_if(.., |block| !starts.contains(&block.line))
        .collect();
    if strays.is_empty() {
        return false;
    }
    let mut lines: Vec<&str> = text.split('\n').collect();
    for stray in &strays {
        if let Some(line) = lines.get_mut(stray.rewritten_line()) {
            *line = &stray.written;
        }
    }
    *text = lines.join("\n");
    true
}

// 書き換えた行 (本文の添字) と、書き換えて増えたバイトの数。text は書き換えた本文
fn grown_lines(blocks: &[FirstLineBlock], text: &str) -> HashMap<usize, isize> {
    if blocks.is_empty() {
        return HashMap::new();
    }
    let lines: Vec<&str> = text.split('\n').collect();
    let grown = blocks.iter().filter_map(|block| {
        let line = block.rewritten_line();
        let grown = lines.get(line)?.len() as isize - block.written.len() as isize;
        Some((line, grown))
    });
    grown.collect()
}

// 書き換えた本文。行の数は変えない (data-lines と行番号はそのまま)。桁は書き換えた行だけで変わる
fn rewrite_first_lines(text: &str, blocks: &[FirstLineBlock]) -> String {
    let mut lines: Vec<String> = text.split('\n').map(str::to_string).collect();
    for block in blocks {
        let index = block.rewritten_line();
        match block.kind {
            // 見出しの行のすぐ下の区切りの行を文字にすると、表にならない (区切りの行はそれだけでは表にならない)
            FirstLineKind::Table => {
                if let Some(next) = lines.get_mut(index) {
                    let row = next.trim_start_matches([' ', '\t']);
                    let indent = next.strip_suffix(row).unwrap_or_default();
                    *next = format!("{indent}\\{row}");
                }
            }
            FirstLineKind::IndentedCode | FirstLineKind::Other => {
                if let Some(line) = lines.get_mut(index)
                    && let (Some(head), Some(rest)) =
                        (line.get(..block.byte), line.get(block.byte..))
                {
                    let head = if block.kind == FirstLineKind::IndentedCode {
                        format!("{} ", head.trim_end_matches([' ', '\t']))
                    } else {
                        head.to_string()
                    };
                    *line = format!("{head}{}", escape_block_start(rest));
                }
                // TODO(port): Rust 側の不到達 (block.byte は comrak の桁で、行の中の字の境界)。境界でなければ書き換えない
            }
        }
    }
    lines.join("\n")
}

// 行の頭のブロックの書き始めの記号を、バックスラッシュのエスケープで文字にする。
// フェンスと区切り線は同じ記号がほかで強調や打ち消しの対にならないよう、並んだ記号をすべてエスケープする
fn escape_block_start(rest: &str) -> String {
    let Some(first) = rest.chars().next() else {
        return String::new();
    };
    let escape = |marks: &str, mark: char| marks.replace(mark, &format!("\\{mark}"));
    if matches!(first, '`' | '~') {
        let tail = rest.trim_start_matches(first);
        let run = rest.strip_suffix(tail).unwrap_or_default();
        if run.len() >= 3 {
            return format!("{}{tail}", escape(run, first));
        }
    }
    if matches!(first, '-' | '*' | '_')
        && rest.chars().all(|c| c == first || c == ' ' || c == '\t')
        && rest.matches(first).count() >= 3
    {
        return escape(rest, first);
    }
    if first.is_ascii_digit() {
        let tail = rest.trim_start_matches(|c: char| c.is_ascii_digit());
        let digits = rest.strip_suffix(tail).unwrap_or_default();
        return match tail.chars().next() {
            Some('.' | ')') => format!("{digits}\\{tail}"),
            _ => rest.to_string(),
        };
    }
    if matches!(first, '#' | '>' | '<' | '-' | '*' | '+' | '`' | '~' | '_') {
        return format!("\\{rest}");
    }
    rest.to_string()
}

// ノードの 1 行目 (見出しと、項目の 1 行目の段落か見出し) の生の HTML を、書いたままの文字にする (A-219)。
// 1 行目は最初の改行まで。項目の印の行に参照の定義だけがあれば、字は次の行から始まるので、文字にしない。
// magic comment (`<!-- markdag: fold -->`) は折りたたみの印なので残す
fn literal_first_lines<'a>(document: &'a AstNode<'a>, text: &str) {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut blocks: Vec<&'a AstNode<'a>> = document
        .children()
        .filter(|child| matches!(child.data().value, NodeValue::Heading(_)))
        .collect();
    for item in node_items(document) {
        if let Some(first) = item.first_child()
            && matches!(
                first.data().value,
                NodeValue::Paragraph | NodeValue::Heading(_)
            )
            && text_line(first, &lines) == item.data().sourcepos.start.line
        {
            blocks.push(first);
        }
    }
    for block in blocks {
        let raw: Vec<&'a AstNode<'a>> = raw_html_on_first_line(block).collect();
        for node in raw {
            let mut data = node.data_mut();
            if let NodeValue::HtmlInline(literal) = &data.value {
                data.value = NodeValue::Text(literal.clone().into());
            }
        }
    }
}

// ブロックの最初の改行までにある、折りたたみの印のほかの生の HTML
fn raw_html_on_first_line<'a>(block: &'a AstNode<'a>) -> impl Iterator<Item = &'a AstNode<'a>> {
    let is_break = |node: &&'a AstNode<'a>| {
        matches!(
            node.data().value,
            NodeValue::SoftBreak | NodeValue::LineBreak
        )
    };
    let is_raw = |node: &&'a AstNode<'a>| {
        let NodeValue::HtmlInline(literal) = &node.data().value else {
            return false;
        };
        magic_comment(literal).is_none()
    };
    let inside = block.descendants().skip(1);
    inside
        .take_while(move |node| !is_break(node))
        .filter(is_raw)
}

// 生の HTML のインラインが img の開きのタグか。`<` のすぐ後の ASCII の英数字の並び (要素名) を、大文字と小文字を区別せずに見る
fn is_img_tag(literal: &str) -> bool {
    literal.strip_prefix('<').is_some_and(|rest| {
        rest.split(|c: char| !c.is_ascii_alphanumeric())
            .next()
            .is_some_and(|name| name.eq_ignore_ascii_case("img"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use indexmap::IndexMap;
    use serde_json::{Value, json};

    fn tag_name(tag: BlockTag) -> String {
        match tag {
            BlockTag::Heading(level) => format!("h{level}"),
            BlockTag::Li => "li".to_string(),
            BlockTag::Table => "table".to_string(),
            BlockTag::Pre => "pre".to_string(),
            BlockTag::Img => "img".to_string(),
        }
    }

    // 木を比べる JSON: content、tag、lines (「開始,終了」の文字)、fold、children
    fn shape(node: &OutlineTree) -> Value {
        json!({
            "content": node.content,
            "tag": node.tag.map(tag_name),
            "lines": node.lines.as_ref().map(|lines| format!("{},{}", lines.start, lines.end)),
            "fold": node.fold,
            "children": node.children.iter().map(shape).collect::<Vec<_>>(),
        })
    }

    fn outline_of(body: &str) -> Value {
        let arena = Arena::new();
        shape(&build_outline(&arena, body, 0, None, false, &IndexMap::new()).root)
    }

    // `---` で囲んだ `キー: 値` だけの frontmatter を切り取り、その行数と値を渡す (frontmatter の読み取りは document の仕事なので、試験では最小の形だけ)
    fn outline_with_frontmatter(source: &str) -> Value {
        let rest = source.strip_prefix("---\n").unwrap_or(source);
        let (yaml, body) = rest.split_once("\n---\n").unwrap_or(("", rest));
        let mut map = IndexMap::new();
        for line in yaml.lines() {
            if let Some((key, value)) = line.split_once(": ") {
                map.insert(key.to_string(), JsValue::String(value.to_string()));
            }
        }
        let lines = yaml.lines().count() + 2;
        let arena = Arena::new();
        shape(
            &build_outline(
                &arena,
                body,
                lines,
                Some(&JsValue::Object(map)),
                false,
                &IndexMap::new(),
            )
            .root,
        )
    }

    fn parse(expected: &str) -> Value {
        serde_json::from_str(expected).unwrap()
    }

    // 見出しは自分より浅い直近の見出しの子になる (h1 の下の h3 と h2 は兄弟)
    #[test]
    fn outline_nests_by_heading_depth() {
        let expected = r##"{"content": "", "tag": null, "lines": null, "fold": 0, "children": [{"content": "A", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "C", "tag": "h3", "lines": "2,3", "fold": 0, "children": []}, {"content": "B", "tag": "h2", "lines": "4,5", "fold": 0, "children": []}]}, {"content": "D", "tag": "h1", "lines": "6,7", "fold": 0, "children": []}]}"##;
        assert_eq!(outline_of("# A\n\n### C\n\n## B\n\n# D\n"), parse(expected));
    }

    // 内容の空のルートは、子が 1 つならその子に置き換わる
    #[test]
    fn outline_single_root_heading_replaces_empty_root() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "a", "tag": "h2", "lines": "2,3", "fold": 0, "children": [{"content": "b", "tag": "h3", "lines": "4,5", "fold": 0, "children": []}]}]}"##;
        assert_eq!(outline_of("# R\n\n## a\n\n### b\n"), parse(expected));
    }

    // 最後の項目は後に続く空行まで。項目は、リストを間に置かずに見出しと項目へつながる
    #[test]
    fn outline_nests_lists_and_counts_trailing_blank_lines() {
        let expected = r##"{"content": "A", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "a", "tag": "li", "lines": "2,3", "fold": 0, "children": []}, {"content": "b", "tag": "li", "lines": "3,7", "fold": 0, "children": [{"content": "c", "tag": "li", "lines": "4,7", "fold": 0, "children": []}]}]}"##;
        assert_eq!(
            outline_of("# A\n\n- a\n- b\n  - c\n\n\ntext"),
            parse(expected)
        );
    }

    // ゆるい項目は <li> の直後の改行と <p> ごとが内容になる
    #[test]
    fn outline_loose_item_keeps_paragraph_and_leading_newline() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "\n<p data-lines=\"2,3\">a</p>", "tag": "li", "lines": "2,4", "fold": 0, "children": []}, {"content": "\n<p data-lines=\"4,5\">b</p>", "tag": "li", "lines": "4,8", "fold": 0, "children": [{"content": "c", "tag": "li", "lines": "5,8", "fold": 0, "children": []}]}]}"##;
        assert_eq!(
            outline_of("# R\n\n- a\n\n- b\n  - c\n\n\ntext"),
            parse(expected)
        );
    }

    // li の内容は、入れ子のリストのほかの直下のブロックの全部。入れ子のリストが 2 つでも、項目は書いた順にじかに並ぶ
    #[test]
    fn outline_item_content_skips_nested_lists() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "\n<p data-lines=\"2,4\">a<br>\nline2</p>\n<p data-lines=\"7,8\">after</p>", "tag": "li", "lines": "2,9", "fold": 0, "children": [{"content": "b", "tag": "li", "lines": "4,5", "fold": 0, "children": []}, {"content": "c", "tag": "li", "lines": "5,7", "fold": 0, "children": []}, {"content": "d", "tag": "li", "lines": "8,9", "fold": 0, "children": []}]}]}"##;
        assert_eq!(
            outline_of("# R\n\n- a\n  line2\n  - b\n  - c\n\n  after\n  - d\n"),
            parse(expected)
        );
    }

    // 表、フェンス (言語なし / あり)、字下げのコード、画像だけの段落は Block のノード。引用、区切り線、文字の段落は捨てる
    #[test]
    fn outline_blocks_become_block_nodes() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "<table data-lines=\"2,5\">\n<thead data-lines=\"2,3\">\n<tr data-lines=\"2,3\">\n<th style=\"text-align:left\">a</th>\n<th style=\"text-align:right\">b</th>\n</tr>\n</thead>\n<tbody data-lines=\"4,5\">\n<tr data-lines=\"4,5\">\n<td style=\"text-align:left\">1</td>\n<td style=\"text-align:right\">2</td>\n</tr>\n</tbody>\n</table>", "tag": "table", "lines": "2,5", "fold": 0, "children": []}, {"content": "<pre data-lines=\"6,9\"><code data-lines=\"6,9\">code\n</code></pre>", "tag": "pre", "lines": "6,9", "fold": 0, "children": []}, {"content": "<pre data-lines=\"10,13\"><code class=\"language-js\">x &lt; y\n</code></pre>", "tag": "pre", "lines": "10,13", "fold": 0, "children": []}, {"content": "<pre data-lines=\"14,15\"><code>indented\n</code></pre>", "tag": "pre", "lines": "14,15", "fold": 0, "children": []}, {"content": "<img src=\"a.png\" alt=\"alt em\" title=\"t\">", "tag": "img", "lines": "16,17", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_of(
                "# R\n\n| a | b |\n|:-|-:|\n| 1 | 2 |\n\n```\ncode\n```\n\n```js\nx < y\n```\n\n    indented\n\n![alt *em*](a.png \"t\")\n\n> quote\n\n---\n\ntext only\n"
            ),
            parse(expected)
        );
    }

    // 文字は要素でないので画像は only-child。改行 (<br>) は要素なので only-child でない。生の <img> も img
    #[test]
    fn outline_image_with_text_is_only_child_but_break_is_not() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "a", "tag": "h2", "lines": "2,3", "fold": 0, "children": [{"content": "<img src=\"a.png\" alt=\"x\">", "tag": "img", "lines": "4,5", "fold": 0, "children": []}]}, {"content": "b", "tag": "h2", "lines": "6,7", "fold": 0, "children": [{"content": "<img src=\"x.png\">", "tag": "img", "lines": "11,12", "fold": 0, "children": []}]}]}"##;
        assert_eq!(
            outline_of(
                "# R\n\n## a\n\nsee ![x](a.png) here\n\n## b\n\n![x](a.png)\nnext\n\nline <img src=\"x.png\">\n"
            ),
            parse(expected)
        );
    }

    // alt は renderInlineAsText (インラインのコードは飛ばし、HTML は content を足す)
    #[test]
    fn outline_image_alt_skips_inline_code_like_markdown_it() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "<img src=\"x.png\" alt=\"a  c &lt;i&gt;d&lt;/i&gt;\" title=\"t\">", "tag": "img", "lines": "2,3", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_of("# R\n\n![a `b` *c* <i>d</i>](x.png \"t\")"),
            parse(expected)
        );
    }

    // 表、リスト、小見出しは書いた順に並ぶ。最初の見出しより前の画像は、図に出さないものとして別に残す
    #[test]
    fn outline_children_keep_the_written_order_and_blocks_before_the_first_heading_are_set_aside() {
        let arena = Arena::new();
        let outline = build_outline(
            &arena,
            "![x](a.png)\n\n# R\n\n| a |\n|---|\n| b |\n\n- item\n\n## sub\n",
            0,
            None,
            false,
            &IndexMap::new(),
        );
        let kinds = |nodes: &[OutlineTree]| -> Vec<String> {
            nodes
                .iter()
                .filter_map(|node| node.tag.map(tag_name))
                .collect()
        };
        assert_eq!(outline.root.content, "R");
        assert_eq!(kinds(&outline.root.children), ["table", "li", "h2"]);
        assert_eq!(kinds(&outline.before_heading), ["img"]);
    }

    // magic comment は見出しと、項目の最上位の段落のコメント。項目の間か中に空行があっても読む
    #[test]
    fn outline_fold_magic_comment_on_heading_and_items() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "a", "tag": "h2", "lines": "2,3", "fold": 1, "children": [{"content": "\n<p data-lines=\"4,5\">b </p>", "tag": "li", "lines": "4,5", "fold": 2, "children": []}, {"content": "\n<p data-lines=\"5,6\">c</p>", "tag": "li", "lines": "5,7", "fold": 1, "children": []}, {"content": "\n<p data-lines=\"7,8\">d</p>\n<p data-lines=\"9,10\">e </p>", "tag": "li", "lines": "7,10", "fold": 1, "children": []}]}]}"##;
        assert_eq!(
            outline_of(
                "# R\n\n## a <!-- markdag: fold -->\n\n- b <!-- markdag: foldAll -->\n- c\n  <!-- markdag: fold -->\n- d\n\n  e <!-- markdag: fold -->\n"
            ),
            parse(expected)
        );
    }

    // ol > li は開始の番号 + それまでの項目の数を、最初の段落の頭に付ける
    #[test]
    fn outline_ordered_list_numbers_from_start() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "\n<p data-lines=\"2,3\">3. a</p>", "tag": "li", "lines": "2,3", "fold": 0, "children": []}, {"content": "\n<p data-lines=\"3,4\">4. b</p>", "tag": "li", "lines": "3,7", "fold": 0, "children": [{"content": "0. c", "tag": "li", "lines": "5,6", "fold": 0, "children": []}, {"content": "1. d", "tag": "li", "lines": "6,7", "fold": 0, "children": []}]}]}"##;
        assert_eq!(
            outline_of("# R\n\n3. a\n4. b\n\n   0. c\n   1. d\n"),
            parse(expected)
        );
    }

    // data-lines に frontmatter の行数を足し、ルートの内容が空なら title で補う
    #[test]
    fn outline_lines_add_frontmatter_lines_and_title_fills_empty_root() {
        let expected = r##"{"content": "T", "tag": null, "lines": null, "fold": 0, "children": [{"content": "a", "tag": "li", "lines": "3,4", "fold": 0, "children": []}, {"content": "b", "tag": "li", "lines": "4,5", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_with_frontmatter("---\ntitle: T\n---\n- a\n- b\n"),
            parse(expected)
        );
    }

    // checkbox は原文の [ ] / [x] を見る (エスケープと大文字は絵にならない)
    #[test]
    fn outline_checkbox_follows_source_not_rendered_text() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "<svg width=\"16\" height=\"16\" viewBox=\"0 -3 24 24\"><path fill-rule=\"evenodd\" d=\"M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zm0 2a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1z\"/></svg> second", "tag": "h2", "lines": "2,3", "fold": 0, "children": []}, {"content": "[ ] escaped", "tag": "h2", "lines": "4,5", "fold": 0, "children": [{"content": "[ ] esc item", "tag": "li", "lines": "6,7", "fold": 0, "children": []}, {"content": "<svg width=\"16\" height=\"16\" viewBox=\"0 -3 24 24\"><path fill-rule=\"evenodd\" d=\"M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zm3.3 12.6 7.1-7.1-1.4-1.4-5.7 5.7-2.6-2.6-1.4 1.4z\"/></svg> done item", "tag": "li", "lines": "7,8", "fold": 0, "children": []}, {"content": "<svg width=\"16\" height=\"16\" viewBox=\"0 -3 24 24\"><path fill-rule=\"evenodd\" d=\"M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zm3.3 12.6 7.1-7.1-1.4-1.4-5.7 5.7-2.6-2.6-1.4 1.4z\"/></svg> upper", "tag": "li", "lines": "8,9", "fold": 0, "children": []}]}]}"##;
        assert_eq!(
            outline_of(
                "# R\n\n## [ ] second\n\n## \\[ ] escaped\n\n- \\[ ] esc item\n- [x] done item\n- [X] upper\n"
            ),
            parse(expected)
        );
    }

    // [x]: url の定義があっても原文の [x] は絵になる
    #[test]
    fn outline_checkbox_wins_over_link_reference() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "2,3", "fold": 0, "children": [{"content": "<svg width=\"16\" height=\"16\" viewBox=\"0 -3 24 24\"><path fill-rule=\"evenodd\" d=\"M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zm3.3 12.6 7.1-7.1-1.4-1.4-5.7 5.7-2.6-2.6-1.4 1.4z\"/></svg> linked", "tag": "li", "lines": "4,5", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_of("[x]: http://e.com\n\n# R\n\n- [x] linked\n"),
            parse(expected)
        );
    }

    // validateLink が拒む URL はリンクにならない (data: の画像は通す)
    #[test]
    fn outline_rejected_links_stay_as_text() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "[x](javascript:alert(1)) y", "tag": "li", "lines": "2,3", "fold": 0, "children": []}, {"content": "<a href=\"data:image/png;base64,AA\">z</a> w", "tag": "li", "lines": "3,4", "fold": 0, "children": []}, {"content": "[q](file:///etc) v", "tag": "li", "lines": "4,5", "fold": 0, "children": []}, {"content": "[<em>a</em>](javascript:x &quot;t&quot;) y", "tag": "li", "lines": "5,6", "fold": 0, "children": []}, {"content": "&lt;javascript:alert(1)&gt; z", "tag": "li", "lines": "6,7", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_of(
                "# R\n\n- [x](javascript:alert(1)) y\n- [z](data:image/png;base64,AA) w\n- [q](file:///etc) v\n- [*a*](javascript:x \"t\") y\n- <javascript:alert(1)> z\n"
            ),
            parse(expected)
        );
    }

    // href は normalizeLink (punycode と百分率符号化)
    #[test]
    fn outline_links_are_normalized() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "<a href=\"http://x.com\" title=\"T\">a</a> <a href=\"/rel?q=1&amp;r=2#h\">b</a> <a href=\"./a%20b.md\">c</a>", "tag": "li", "lines": "2,3", "fold": 0, "children": []}, {"content": "<img src=\"http://xn--Bcher-kva.de/x.png\" alt=\"ã\">", "tag": "li", "lines": "3,4", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_of(
                "# R\n\n- [a](http://x.com \"T\") [b](/rel?q=1&r=2#h) [c](<./a b.md>)\n- ![ã](http://Bücher.de/x.png)\n"
            ),
            parse(expected)
        );
    }

    // \r だけの改行も行の区切り (markdown-it の NEWLINES_RE)
    #[test]
    fn outline_lone_carriage_return_is_a_line_break() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "a", "tag": "li", "lines": "1,2", "fold": 0, "children": []}, {"content": "b", "tag": "li", "lines": "2,4", "fold": 0, "children": []}]}"##;
        assert_eq!(outline_of("# R\r- a\r- b\r\rtext"), parse(expected));
    }

    // 項目の中の見出しは内容の HTML に残る (ノードにならない)
    #[test]
    fn outline_item_with_heading_keeps_heading_html() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "\n<h1 data-lines=\"2,3\">H in li</h1>", "tag": "li", "lines": "2,3", "fold": 0, "children": []}, {"content": "b", "tag": "li", "lines": "3,4", "fold": 0, "children": []}]}"##;
        assert_eq!(outline_of("# R\n\n- # H in li\n- b\n"), parse(expected));
    }

    // 見出しのない文書の 2 つのリストの項目は、名前のないルートの下に並ぶ
    #[test]
    fn outline_items_of_several_lists_share_a_nameless_root() {
        let expected = r##"{"content": "", "tag": null, "lines": null, "fold": 0, "children": [{"content": "a", "tag": "li", "lines": "0,2", "fold": 0, "children": []}, {"content": "1. b", "tag": "li", "lines": "4,5", "fold": 0, "children": []}]}"##;
        assert_eq!(outline_of("- a\n\ntext\n\n1. b\n"), parse(expected));
    }

    // 引用の中のリストの最後の項目は、> だけの行を空行として含む
    #[test]
    fn outline_list_in_blockquote_counts_quoted_blank_lines() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "a\n<blockquote data-lines=\"3,6\">\n<ul data-lines=\"3,5\">\n<li data-lines=\"3,5\">q</li>\n</ul>\n<p data-lines=\"5,6\">text</p>\n</blockquote>", "tag": "li", "lines": "2,6", "fold": 0, "children": []}, {"content": "b", "tag": "li", "lines": "6,8", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_of("# R\n\n- a\n  > - q\n  >\n  > text\n- b\n\n> - x\n>\n> y\n"),
            parse(expected)
        );
    }

    // ==、++、~、^、~~ は mark / ins / sub / sup / s。改行は <br>
    #[test]
    fn outline_inline_marks_and_breaks() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "<mark>m</mark> <ins>i</ins> <sub>s</sub> <sup>p</sup> <s>d</s> <code>c&lt;</code> a&amp;b", "tag": "li", "lines": "2,3", "fold": 0, "children": []}, {"content": "x<br>\ny<br>\nz", "tag": "li", "lines": "3,6", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_of("# R\n\n- ==m== ++i++ ~s~ ^p^ ~~d~~ `c<` a&amp;b\n- x  \n  y\\\n  z\n"),
            parse(expected)
        );
    }

    // 字下げのコードの行の範囲は最後の空でない行まで
    #[test]
    fn outline_indented_code_excludes_trailing_blank_lines() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "<pre data-lines=\"2,3\"><code>code\n</code></pre>", "tag": "pre", "lines": "2,3", "fold": 0, "children": []}, {"content": "after", "tag": "li", "lines": "6,7", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_of("# R\n\n    code\n\n\n\n- after\n"),
            parse(expected)
        );
    }

    // 項目の行の範囲は、最後がコードでも、あとに空行がいくつあっても、コードの終わりとそのあとの空行まで
    #[test]
    fn outline_items_that_end_in_code_reach_the_end_of_the_code() {
        for (code, count) in [
            ("    x\n      y\n\n      z", 4),
            ("```\n  x\n\n  z", 4),
            ("```\n  x\n  ```", 3),
        ] {
            for blanks in 0..4 {
                for below in ["", "- b\n", "## H\n"] {
                    let source = format!(
                        "# R\n\n- a\n  - in\n\n    {}\n{}{below}",
                        code.replace("\n  ", "\n    "),
                        "\n".repeat(blanks)
                    );
                    let item = &outline_of(&source)["children"][0];
                    let end = 5 + count + blanks;
                    assert_eq!(item["lines"], format!("2,{end}"), "{source}");
                    assert_eq!(item["children"][0]["lines"], format!("3,{end}"), "{source}");
                }
            }
        }
    }

    // CRLF の文書の行番号と表
    #[test]
    fn outline_crlf_lines_and_table() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "a", "tag": "li", "lines": "2,3", "fold": 0, "children": []}, {"content": "b", "tag": "li", "lines": "3,5", "fold": 0, "children": []}, {"content": "<table data-lines=\"5,8\">\n<thead data-lines=\"5,6\">\n<tr data-lines=\"5,6\">\n<th>x</th>\n</tr>\n</thead>\n<tbody data-lines=\"7,8\">\n<tr data-lines=\"7,8\">\n<td>y</td>\n</tr>\n</tbody>\n</table>", "tag": "table", "lines": "5,8", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_of("# R\r\n\r\n- a\r\n- b\r\n\r\n| x |\r\n|---|\r\n| y |\r\n"),
            parse(expected)
        );
    }

    // 下線の見出しは下線の行まで
    #[test]
    fn outline_setext_headings() {
        let expected = r##"{"content": "Title", "tag": "h1", "lines": "0,2", "fold": 0, "children": [{"content": "Sub", "tag": "h2", "lines": "3,5", "fold": 0, "children": [{"content": "a", "tag": "li", "lines": "6,7", "fold": 0, "children": []}]}]}"##;
        assert_eq!(
            outline_of("Title\n=====\n\nSub\n---\n\n- a\n"),
            parse(expected)
        );
    }

    // キーのある文書として読む。行末の印は、呼ぶ側が取り除いて、その行と範囲を渡す
    fn outline_with_marks(body: &str, marks: &[(usize, Range<usize>, bool)]) -> Outline {
        let arena = Arena::new();
        let marks = marks
            .iter()
            .map(|(line, range, alone)| {
                let marks = LineMarks {
                    range: range.clone(),
                    alone: *alone,
                    cut: String::new(),
                };
                (*line, marks)
            })
            .collect();
        build_outline(&arena, body, 0, None, true, &marks)
    }

    fn marker(line: u32, start: u32, content: u32) -> Option<Marker> {
        Some(Marker {
            line,
            start,
            content,
        })
    }

    #[test]
    fn outline_wrappers_are_kept_beside_the_tree() {
        let outline = outline_with_marks("# R\n\n- - 1. A\n    2. B\n- C\n", &[]);
        let nodes: Vec<_> = outline
            .root
            .children
            .iter()
            .map(|node| {
                (
                    node.content.as_str(),
                    node.wrapper,
                    node.list,
                    node.written.marker,
                )
            })
            .collect();
        assert_eq!(
            nodes,
            [
                ("1. A", Some(1), Some(2), marker(2, 4, 7)),
                ("2. B", Some(1), Some(2), marker(3, 4, 7)),
                ("C", None, Some(0), marker(4, 0, 2)),
            ]
        );
        let wrappers: Vec<_> = outline
            .wrappers
            .iter()
            .map(|wrapper| (wrapper.parent, wrapper.list, wrapper.marker))
            .collect();
        assert_eq!(
            wrappers,
            [
                (None, Some(0), marker(2, 0, 2)),
                (Some(0), Some(1), marker(2, 2, 4)),
            ]
        );
    }

    #[test]
    fn outline_wrappers_know_their_number_and_kind() {
        let outline = outline_with_marks("# R\n\n1. A\n2. - B\n3. C\n\n##\n\n- D\n", &[]);
        let wrappers: Vec<_> = outline
            .wrappers
            .iter()
            .map(|wrapper| (wrapper.number, wrapper.marker.is_some(), wrapper.list))
            .collect();
        assert_eq!(wrappers, [(Some(2), true, Some(0)), (None, false, None)]);
        assert_eq!(
            outline.wrappers[1].lines,
            Some(LineRange { start: 6, end: 7 })
        );
    }

    #[test]
    fn outline_marker_content_follows_the_blanks_after_the_mark() {
        for (body, content) in [
            ("-   A\n", 4),
            ("-\tA\n", 2),
            ("10) A\n", 4),
            // 印のあとの空白が 5 桁以上なら、1 つ目の空白の後ろから字下げのコード
            ("-     A\n", 2),
            ("-\n", 1),
        ] {
            let outline = outline_with_marks(body, &[]);
            assert_eq!(
                outline.root.written.marker,
                marker(0, 0, content),
                "{body:?}"
            );
        }
        // 印だけの行は、行末の印の始まり (`-   %g`)
        let outline = outline_with_marks("-\n  - A\n- B\n", &[(0, 4..6, true)]);
        assert_eq!(outline.wrappers[0].marker, marker(0, 0, 4));
    }

    #[test]
    fn outline_unused_marks_cover_the_marks_of_hidden_items() {
        let unused = |body: &str, marks: &[(usize, Range<usize>, bool)]| -> Vec<_> {
            outline_with_marks(body, marks)
                .unused_marks
                .into_iter()
                .map(|mark| (mark.line, mark.range))
                .collect()
        };
        // 包み、ただ 1 つの子で消える項目、最初の見出しより前
        assert_eq!(unused("# R\n\n-\n  - A\n", &[(2, 2..7, true)]), [(2, 2..7)]);
        assert_eq!(unused("# R\n\n-\n", &[(2, 2..4, true)]), [(2, 2..4)]);
        assert_eq!(
            unused("-\n- A\n\n# R\n", &[(0, 2..4, true), (1, 4..6, false)]),
            [(0, 2..4)]
        );
        // 折りたたみの印と行末の印は、1 行に 1 つにまとめる
        assert_eq!(
            unused(
                "# R\n\n- <!-- markdag: fold -->\n  - A\n",
                &[(2, 26..28, false)]
            ),
            [(2, 2..28)]
        );
        // 図に出るもの
        assert_eq!(
            unused(
                "# R\n\n-\n- A\n\n##\n- B\n",
                &[(2, 2..4, true), (5, 3..5, false)]
            ),
            []
        );
    }

    #[test]
    fn outline_before_heading_has_the_shape_it_would_be_drawn_in() {
        let outline = outline_with_marks("- - A\n  - B\n- C\n\n# R\n", &[]);
        let names: Vec<_> = outline
            .before_heading
            .iter()
            .map(|node| node.content.as_str())
            .collect();
        assert_eq!(names, ["A", "B", "C"]);
        assert!(outline.root.children.is_empty());
    }

    #[test]
    fn outline_only_comments_are_no_content() {
        for html in [
            "",
            "<!-- a -->",
            "\n<!-- a -->\n<!---->",
            "<!-->",
            "<!--->",
            "<!-- a",
            "\n<p data-lines=\"3,5\"><!-- a --></p>\n",
        ] {
            assert!(is_only_comments(html), "{html:?}");
        }
        for html in [
            "a",
            "<!-- a --> b",
            "<br>",
            "<!-->b",
            "\u{a0}",
            "<p data-lines=\"3,5\"><!-- a -->b</p>",
            "<p></p>",
        ] {
            assert!(!is_only_comments(html), "{html:?}");
        }
    }

    #[test]
    fn outline_title_uses_js_truthiness_and_string_conversion() {
        let with_title = |value: JsValue| {
            let mut map = IndexMap::new();
            map.insert("title".to_string(), value);
            title_of(Some(&JsValue::Object(map)))
        };
        assert_eq!(with_title(JsValue::Number(12.0)), "12");
        assert_eq!(with_title(JsValue::Number(0.0)), "");
        assert_eq!(with_title(JsValue::Number(f64::NAN)), "");
        assert_eq!(with_title(JsValue::Bool(true)), "true");
        assert_eq!(with_title(JsValue::String(String::new())), "");
        assert_eq!(
            with_title(JsValue::Array(vec![
                JsValue::String("a".to_string()),
                JsValue::String("b".to_string())
            ])),
            "a,b"
        );
        assert_eq!(title_of(Some(&JsValue::String("title".to_string()))), "");
        assert_eq!(title_of(None), "");
    }

    #[test]
    fn outline_features_report_math_and_code() {
        let arena = Arena::new();
        let outline = build_outline(&arena, "# R\n\n- $x$\n", 0, None, false, &IndexMap::new());
        assert_eq!(
            outline.features,
            ParsedFeatures {
                math: true,
                code: false
            }
        );
        let arena = Arena::new();
        let outline = build_outline(
            &arena,
            "# R\n\n```\nx\n```\n",
            0,
            None,
            false,
            &IndexMap::new(),
        );
        assert_eq!(
            outline.features,
            ParsedFeatures {
                math: false,
                code: true
            }
        );
        // 字下げのコードは色付けしないので、コードの印は立たない
        let arena = Arena::new();
        let outline = build_outline(&arena, "# R\n\n    x\n", 0, None, false, &IndexMap::new());
        assert_eq!(
            outline.features,
            ParsedFeatures {
                math: false,
                code: false
            }
        );
    }

    #[test]
    fn outline_math_is_marked_not_rendered() {
        // 決定 2: 数式は KaTeX でなく印の要素にする (旧実装との決定済みの差)
        let expected = json!({ "content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [
            { "content": "a <span class=\"mdag-math\">x</span> b", "tag": "li", "lines": "2,3", "fold": 0, "children": [] }
        ]});
        assert_eq!(outline_of("# R\n\n- a $x$ b\n"), expected);
    }

    #[test]
    fn outline_empty_body_is_empty_root() {
        let expected =
            json!({ "content": "", "tag": null, "lines": null, "fold": 0, "children": [] });
        assert_eq!(outline_of(""), expected);
    }
    // markdown-it は本文の `\r\n` と `\r` を `\n` に、NUL を U+FFFD にしてから読む (コードとコードスパンの中にも `\r` が残らない)。行の範囲は変わらない
    #[test]
    fn outline_newlines_and_nul_are_normalized_like_markdown_it() {
        let expected = r##"{"content":"R","tag":"h1","lines":"0,1","fold":0,"children":[{"content":"<pre data-lines=\"2,6\"><code data-lines=\"2,6\">a\nb\n</code></pre>","tag":"pre","lines":"2,6","fold":0,"children":[]}]}"##;
        assert_eq!(
            outline_of("# R\r\n\r\n```\r\na\r\nb\r\n```\r\n"),
            parse(expected)
        );
        let expected = r##"{"content":"<pre data-lines=\"0,4\"><code data-lines=\"0,4\">x\ny\n</code></pre>","tag":"pre","lines":"0,4","fold":0,"children":[]}"##;
        assert_eq!(outline_of("```\rx\ry\r```"), parse(expected));
        let expected = r##"{"content":"","tag":null,"lines":null,"fold":0,"children":[{"content":"<code>a b</code>","tag":"li","lines":"0,2","fold":0,"children":[]},{"content":"c\u{FFFD}d","tag":"li","lines":"2,3","fold":0,"children":[]}]}"##;
        assert_eq!(
            outline_of("- `a\r\nb`\r\n- c\u{0}d"),
            parse(&expected.replace("\\u{FFFD}", "\u{FFFD}"))
        );
    }

    // 改行で終わらない最後の行が空白とタブだけなら、markdown-it はその行を数えない (項目の終わりと閉じないフェンスの中身)
    #[test]
    fn outline_blank_last_line_without_newline_is_not_a_line() {
        let expected = r##"{"content":"R","tag":"h1","lines":"0,1","fold":0,"children":[{"content":"a","tag":"li","lines":"2,3","fold":0,"children":[]},{"content":"b","tag":"li","lines":"3,4","fold":0,"children":[]}]}"##;
        assert_eq!(outline_of("# R\n\n- a\n- b\n  "), parse(expected));
        let expected = r##"{"content":"R","tag":"h1","lines":"0,1","fold":0,"children":[{"content":"<pre data-lines=\"2,4\"><code data-lines=\"2,4\">code\n</code></pre>","tag":"pre","lines":"2,4","fold":0,"children":[]}]}"##;
        assert_eq!(outline_of("# R\n\n```\ncode\n  "), parse(expected));
    }

    // trimEnd は cheerio が非 ASCII を文字参照にしたあとの HTML に当たるので、末尾の全角空白や NBSP は残る
    #[test]
    fn outline_trim_end_keeps_non_ascii_whitespace() {
        let expected = "{\"content\":\"a\u{3000}\",\"tag\":\"h1\",\"lines\":\"0,1\",\"fold\":0,\"children\":[{\"content\":\"b\u{a0}\",\"tag\":\"li\",\"lines\":\"1,2\",\"fold\":0,\"children\":[]},{\"content\":\"c\u{2003}\",\"tag\":\"li\",\"lines\":\"2,3\",\"fold\":0,\"children\":[]}]}";
        assert_eq!(
            outline_of("# a\u{3000}\n- b\u{a0} \n- c\u{2003}"),
            parse(expected)
        );
    }

    // 表のセルは JS の trim で切る (全角空白と NBSP も)。文字参照で書いた空白は切らない
    #[test]
    fn outline_table_cells_trim_js_whitespace() {
        let expected = r##"{"content":"<table data-lines=\"0,3\">\n<thead data-lines=\"0,1\">\n<tr data-lines=\"0,1\">\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody data-lines=\"2,3\">\n<tr data-lines=\"2,3\">\n<td><code>c</code></td>\n<td>NBSPdNBSP</td>\n</tr>\n</tbody>\n</table>","tag":"table","lines":"0,3","fold":0,"children":[]}"##;
        assert_eq!(
            outline_of(
                "| \u{3000}a\u{3000} | b\u{a0} |\n|---|---|\n| `c`\u{3000} | &nbsp;d&nbsp; |"
            ),
            parse(&expected.replace("NBSP", "\u{a0}"))
        );
    }

    // `[x] ` の直後が改行 (やハードブレーク) でも絵になり、絵のあとに `<br>` が続く (下線の見出しも同じ)
    #[test]
    fn outline_checkbox_before_line_break() {
        let expected = r##"{"content":"R","tag":"h1","lines":"0,1","fold":0,"children":[{"content":"<svg width=\"16\" height=\"16\" viewBox=\"0 -3 24 24\"><path fill-rule=\"evenodd\" d=\"M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zm3.3 12.6 7.1-7.1-1.4-1.4-5.7 5.7-2.6-2.6-1.4 1.4z\"/></svg><br>\nnext","tag":"li","lines":"2,4","fold":0,"children":[]}]}"##;
        assert_eq!(outline_of("# R\n\n- [x] \n  next\n"), parse(expected));
        let expected = r##"{"content":"R","tag":"h1","lines":"0,1","fold":0,"children":[{"content":"<svg width=\"16\" height=\"16\" viewBox=\"0 -3 24 24\"><path fill-rule=\"evenodd\" d=\"M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zm3.3 12.6 7.1-7.1-1.4-1.4-5.7 5.7-2.6-2.6-1.4 1.4z\"/></svg><br>\nm","tag":"h2","lines":"2,5","fold":0,"children":[{"content":"<svg width=\"16\" height=\"16\" viewBox=\"0 -3 24 24\"><path fill-rule=\"evenodd\" d=\"M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zm0 2a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1z\"/></svg><br>\nhard","tag":"li","lines":"5,7","fold":0,"children":[]}]}]}"##;
        assert_eq!(
            outline_of("# R\n\n[x] \nm\n---\n- [ ]  \n  hard"),
            parse(expected)
        );
    }
}

// PORT STATUS: confidence=medium todos=8
